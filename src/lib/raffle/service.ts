import { randomBytes } from 'node:crypto'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { logAnalyticsEvent } from '@/lib/analytics'
import { logServerError } from '@/lib/safe-errors'
import { getAppSiteOrigin } from '@/lib/site-url'
import { hydrateCampaign, type RaffleCampaign, type RaffleCampaignRow } from './config'
import {
  buildSnapshotCsv,
  pickReplacementRandomWinner,
  pickReplacementTopWinner,
  runDeterministicDraw,
  sortLeaderboardEntries,
  type RankedEntry,
  type SnapshotEntry,
} from './draw'
import {
  annulCampaignVisit,
  closeCampaignAndAutoSpin,
  performCampaignSpin,
  processQrVisitConfirmation,
  registerCampaignReferral,
  revokeReviewAndReward,
  submitCampaignReview,
  type VisitConfirmationOutcome,
} from './engine'
import { formatSpinsCount, maskParticipantName, normalizePhoneDigits } from './format'
import {
  pushDeadlineReminder,
  pushDrawResults,
  pushReferralQualified,
  pushReviewAwarded,
  pushUnacceptedRulesReminder,
  pushVisitAwarded,
} from './push'
import { SupabaseRaffleStore } from './supabase-store'

export async function getCampaignBySlug(slug: string): Promise<RaffleCampaign | null> {
  const admin = createSupabaseAdminClient()
  const { data } = await admin
    .from('raffle_campaigns')
    .select('*')
    .eq('slug', slug)
    .maybeSingle<RaffleCampaignRow>()
  return data ? hydrateCampaign(data) : null
}

export async function getCampaignById(id: string): Promise<RaffleCampaign | null> {
  const admin = createSupabaseAdminClient()
  const { data } = await admin
    .from('raffle_campaigns')
    .select('*')
    .eq('id', id)
    .maybeSingle<RaffleCampaignRow>()
  return data ? hydrateCampaign(data) : null
}

export async function getActivePublicCampaign(eventId?: string | null): Promise<RaffleCampaign | null> {
  const admin = createSupabaseAdminClient()
  let q = admin
    .from('raffle_campaigns')
    .select('*')
    .in('status', ['active', 'closed', 'drawn'])
    .order('created_at', { ascending: false })
    .limit(1)
  if (eventId) {
    q = q.eq('event_id', eventId)
  }
  const { data } = await q.maybeSingle<RaffleCampaignRow>()
  return data ? hydrateCampaign(data) : null
}

/** Гарантирует уникальный referral_code у пользователя. */
export async function ensureUserReferralCode(userId: string): Promise<string> {
  const admin = createSupabaseAdminClient()
  const { data: profile } = await admin
    .from('profiles')
    .select('referral_code')
    .eq('id', userId)
    .maybeSingle<{ referral_code: string | null }>()

  if (profile?.referral_code) return profile.referral_code

  for (let attempt = 0; attempt < 10; attempt++) {
    const code = `kf${randomBytes(4).toString('hex')}`
    const { data, error } = await admin
      .from('profiles')
      .update({ referral_code: code })
      .eq('id', userId)
      .is('referral_code', null)
      .select('referral_code')
      .maybeSingle<{ referral_code: string | null }>()

    if (!error && data?.referral_code) return data.referral_code
    const { data: recheck } = await admin
      .from('profiles')
      .select('referral_code')
      .eq('id', userId)
      .maybeSingle<{ referral_code: string | null }>()
    if (recheck?.referral_code) return recheck.referral_code
  }

  throw new Error('Failed to generate unique referral_code')
}

export function buildReferralLink(campaignSlug: string, referralCode: string): string {
  const origin = getAppSiteOrigin().replace(/\/$/, '')
  return `${origin}/raffle/${encodeURIComponent(campaignSlug)}?ref=${encodeURIComponent(referralCode)}`
}

/**
 * Собирает актуальный рейтинг кампании:
 * только status = active, не исключённые номера/staff/admin, tickets > 0.
 */
export async function loadCampaignRankedEntries(campaignId: string): Promise<RankedEntry[]> {
  const admin = createSupabaseAdminClient()

  const [{ data: participants }, { data: excludedPhones }, { data: spins }] = await Promise.all([
    admin
      .from('raffle_participants')
      .select(
        'id, user_id, participant_number, first_action_at, status, profiles(phone, role, user_kind, display_name)',
      )
      .eq('campaign_id', campaignId)
      .eq('status', 'active')
      .limit(50_000),
    admin
      .from('raffle_excluded_phones')
      .select('phone')
      .eq('campaign_id', campaignId)
      .limit(10_000),
    admin
      .from('raffle_spins')
      .select('user_id, tickets, spun_at')
      .eq('campaign_id', campaignId)
      .eq('status', 'spun')
      .limit(100_000),
  ])

  const excludedSet = new Set(
    (excludedPhones ?? []).map((r: { phone: string }) => normalizePhoneDigits(r.phone)),
  )

  const ticketsByUser = new Map<string, { tickets: number; reachedAt: string }>()
  for (const s of (spins ?? []) as Array<{
    user_id: string
    tickets: number | null
    spun_at: string | null
  }>) {
    const t = s.tickets ?? 0
    if (t <= 0 || !s.spun_at) continue
    const prev = ticketsByUser.get(s.user_id)
    if (!prev) {
      ticketsByUser.set(s.user_id, { tickets: t, reachedAt: s.spun_at })
    } else {
      prev.tickets += t
      if (new Date(s.spun_at).getTime() > new Date(prev.reachedAt).getTime()) {
        prev.reachedAt = s.spun_at
      }
    }
  }

  type ParticipantJoin = {
    id: string
    user_id: string
    participant_number: number
    first_action_at: string
    status: string
    profiles:
      | {
          phone: string | null
          role: string | null
          user_kind: string | null
          display_name: string | null
        }
      | Array<{
          phone: string | null
          role: string | null
          user_kind: string | null
          display_name: string | null
        }>
      | null
  }

  const entries: SnapshotEntry[] = []
  for (const p of (participants ?? []) as ParticipantJoin[]) {
    const prof = Array.isArray(p.profiles) ? p.profiles[0] : p.profiles
    if (!prof || !prof.phone) continue
    if (prof.role === 'admin') continue
    if (prof.user_kind && prof.user_kind !== 'customer') continue
    const digits = normalizePhoneDigits(prof.phone)
    if (digits && excludedSet.has(digits)) continue

    const stats = ticketsByUser.get(p.user_id)
    if (!stats || stats.tickets <= 0) continue

    entries.push({
      participantId: p.id,
      userId: p.user_id,
      participantNumber: Number(p.participant_number),
      displayName: prof.display_name,
      tickets: stats.tickets,
      reachedAt: stats.reachedAt,
      firstActionAt: p.first_action_at,
    })
  }

  return sortLeaderboardEntries(entries)
}

export async function getLeaderboardPayload(args: {
  campaign: RaffleCampaign
  viewerUserId?: string | null
  limit?: number
}) {
  const limit = Math.min(
    Math.max(1, args.limit ?? args.campaign.config.leaderboard_size),
    100,
  )
  const ranked = await loadCampaignRankedEntries(args.campaign.id)
  const top = ranked.slice(0, limit).map((e) => ({
    rank: e.rank,
    display_name: maskParticipantName(e.displayName, e.participantNumber),
    tickets: e.tickets,
  }))

  const meEntry = args.viewerUserId
    ? ranked.find((e) => e.userId === args.viewerUserId) ?? null
    : null

  const tenthEntry = ranked[limit - 1] ?? null
  let ticketsToTopN: number | null = null
  if (meEntry && meEntry.rank > limit && tenthEntry) {
    ticketsToTopN = Math.max(1, tenthEntry.tickets - meEntry.tickets + 1)
  } else if (!meEntry && tenthEntry && ranked.length >= limit) {
    ticketsToTopN = tenthEntry.tickets + 1
  }

  return {
    top,
    total_participants: ranked.length,
    leaderboard_size: limit,
    me: meEntry
      ? {
          rank: meEntry.rank,
          tickets: meEntry.tickets,
          display_name: maskParticipantName(meEntry.displayName, meEntry.participantNumber),
          tickets_to_top_n: ticketsToTopN,
        }
      : {
          rank: null,
          tickets: 0,
          display_name: null,
          tickets_to_top_n: ticketsToTopN,
        },
  }
}

export async function getGuestCampaignSummary(campaign: RaffleCampaign, userId: string) {
  const admin = createSupabaseAdminClient()
  const store = new SupabaseRaffleStore(admin)

  const [participant, profile, referralCode, spinsRes, referralsCount, visitsRes, rewardsRes, leaderboard] =
    await Promise.all([
      store.getParticipant(campaign.id, userId),
      store.getUserProfile(userId),
      ensureUserReferralCode(userId),
      admin
        .from('raffle_spins')
        .select('status, tickets')
        .eq('campaign_id', campaign.id)
        .eq('user_id', userId),
      store.countRewardedReferrals(campaign.id, userId),
      admin
        .from('raffle_visits')
        .select('restaurant_id, restaurants(id, restaurant_name, slug)')
        .eq('campaign_id', campaign.id)
        .eq('user_id', userId)
        .eq('status', 'counted'),
      admin
        .from('raffle_review_rewards')
        .select('restaurant_id')
        .eq('campaign_id', campaign.id)
        .eq('user_id', userId)
        .eq('status', 'rewarded'),
      getLeaderboardPayload({ campaign, viewerUserId: userId }),
    ])

  let spinsAvailable = 0
  let tickets = 0
  for (const s of (spinsRes.data ?? []) as Array<{ status: string; tickets: number | null }>) {
    if (s.status === 'available') spinsAvailable += 1
    if (s.status === 'spun') tickets += s.tickets ?? 0
  }

  const rewardedRestaurants = new Set(
    (rewardsRes.data ?? []).map((r: { restaurant_id: string }) => r.restaurant_id),
  )

  type VisitRestaurantJoin = {
    restaurant_id: string
    restaurants:
      | { id: string; restaurant_name: string; slug: string }
      | Array<{ id: string; restaurant_name: string; slug: string }>
      | null
  }

  const reviewableMap = new Map<string, { id: string; name: string; slug: string }>()
  for (const v of (visitsRes.data ?? []) as VisitRestaurantJoin[]) {
    if (rewardedRestaurants.has(v.restaurant_id)) continue
    const r = Array.isArray(v.restaurants) ? v.restaurants[0] : v.restaurants
    if (r && !reviewableMap.has(r.id)) {
      reviewableMap.set(r.id, { id: r.id, name: r.restaurant_name, slug: r.slug })
    }
  }

  // Пользовательские отзывы в этой кампании (для просмотра и возможности удалить)
  const { data: myReviews } = await admin
    .from('venue_reviews')
    .select('id, restaurant_id, rating, body, photo_urls, moderation_status, created_at, restaurants(restaurant_name)')
    .eq('campaign_id', campaign.id)
    .eq('user_id', userId)
    .neq('moderation_status', 'deleted')
    .order('created_at', { ascending: false })

  // Активный код гостя (если уже есть — кнопка «Мой QR» откроет его напрямую)
  const { data: activeToken } = await admin
    .from('redeem_tokens')
    .select('restaurant_id, offer_id')
    .eq('user_id', userId)
    .eq('status', 'active')
    .is('used_at', null)
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle<{ restaurant_id: string; offer_id: string }>()

  return {
    campaign_slug: campaign.slug,
    campaign_title: campaign.title,
    status: campaign.status,
    rules_accepted: Boolean(participant?.rules_accepted_at),
    disqualified: participant?.status === 'disqualified',
    display_name: profile?.display_name ?? null,
    spins_available: spinsAvailable,
    tickets,
    rank: leaderboard.me.rank,
    tickets_to_top_n: leaderboard.me.tickets_to_top_n,
    referral_code: referralCode,
    referral_link: buildReferralLink(campaign.slug, referralCode),
    referrals_rewarded: referralsCount,
    referrals_limit: campaign.config.referral_max_rewarded,
    spin_deadline_at: campaign.spin_deadline_at,
    starts_at: campaign.starts_at,
    ends_at: campaign.ends_at,
    draw_at: campaign.draw_at,
    rules_url: campaign.rules_url,
    prizes_summary: campaign.prizes_summary,
    config: {
      spins_first_visit: campaign.config.spins_first_visit,
      spins_repeat_visit: campaign.config.spins_repeat_visit,
      referral_spins: campaign.config.referral_spins,
      referral_max_rewarded: campaign.config.referral_max_rewarded,
      review_spins: campaign.config.review_spins,
      review_min_text_length: campaign.config.review_min_text_length,
      review_min_photos: campaign.config.review_min_photos,
      wheel_sectors: campaign.config.wheel_sectors,
      top_winners_count: campaign.config.top_winners_count,
      random_winners_count: campaign.config.random_winners_count,
      leaderboard_size: campaign.config.leaderboard_size,
    },
    reviewable_venues: Array.from(reviewableMap.values()),
    my_reviews: (myReviews ?? []).map((rev) => {
      const rObj = Array.isArray(rev.restaurants) ? rev.restaurants[0] : rev.restaurants
      return {
        id: rev.id as string,
        restaurant_id: rev.restaurant_id as string,
        restaurant_name: (rObj as { restaurant_name?: string } | null)?.restaurant_name ?? 'Заведение',
        rating: rev.rating as number,
        body: rev.body as string,
        photo_urls: (rev.photo_urls as string[]) ?? [],
        moderation_status: rev.moderation_status as string,
        created_at: rev.created_at as string,
      }
    }),
    active_redeem_path: activeToken
      ? `/app/redeem/${activeToken.restaurant_id}/${activeToken.offer_id}`
      : null,
  }
}

/**
 * Вызывается после успешного redeem_token_atomic на /staff/redeem.
 * Никогда не бросает исключение наружу, чтобы основной флоу QR работал как раньше.
 */
export async function handleStaffRedemptionForRaffle(args: {
  userId: string
  restaurantId: string
  restaurantName: string
  staffUserId: string | null
  redemptionId: string | null
  confirmedAt?: Date
}): Promise<VisitConfirmationOutcome> {
  try {
    const store = new SupabaseRaffleStore()
    const outcome = await processQrVisitConfirmation(store, {
      userId: args.userId,
      restaurantId: args.restaurantId,
      staffUserId: args.staffUserId,
      redemptionId: args.redemptionId,
      confirmedAt: args.confirmedAt ?? new Date(),
    })

    if (!outcome) return null

    if (outcome.status === 'counted') {
      await Promise.allSettled([
        logAnalyticsEvent({
          event_name: 'visit_confirmed',
          user_id: args.userId,
          meta: {
            campaign_id: outcome.campaignId,
            venue_id: args.restaurantId,
            is_first: outcome.isFirstAtVenue,
            spins: outcome.spinsAwarded,
          },
        }),
        logAnalyticsEvent({
          event_name: 'spin_granted',
          user_id: args.userId,
          meta: {
            campaign_id: outcome.campaignId,
            source: 'visit',
            spins: outcome.spinsAwarded,
          },
        }),
        pushVisitAwarded({
          userId: args.userId,
          campaignSlug: outcome.campaignSlug,
          venueName: args.restaurantName,
          isFirst: outcome.isFirstAtVenue,
          spinsAwarded: outcome.spinsAwarded,
        }),
      ])

      if (outcome.referralQualified) {
        const refereeProfile = await store.getUserProfile(args.userId)
        await Promise.allSettled([
          logAnalyticsEvent({
            event_name: 'referral_qualified',
            user_id: args.userId,
            meta: {
              campaign_id: outcome.campaignId,
              referrer_user_id: outcome.referralQualified.referrerUserId,
              referrer_rewarded: outcome.referralQualified.referrerRewarded,
            },
          }),
          logAnalyticsEvent({
            event_name: 'spin_granted',
            user_id: args.userId,
            meta: {
              campaign_id: outcome.campaignId,
              source: 'referral',
              spins: outcome.referralQualified.spins,
            },
          }),
          ...(outcome.referralQualified.referrerRewarded
            ? [
                logAnalyticsEvent({
                  event_name: 'spin_granted',
                  user_id: outcome.referralQualified.referrerUserId,
                  meta: {
                    campaign_id: outcome.campaignId,
                    source: 'referral',
                    spins: outcome.referralQualified.spins,
                  },
                }),
              ]
            : []),
          pushReferralQualified({
            referrerUserId: outcome.referralQualified.referrerUserId,
            refereeUserId: args.userId,
            refereeDisplayName: refereeProfile?.display_name ?? '',
            campaignSlug: outcome.campaignSlug,
            referrerRewarded: outcome.referralQualified.referrerRewarded,
            spins: outcome.referralQualified.spins,
          }),
        ])
      }
    } else {
      await logAnalyticsEvent({
        event_name: 'visit_rejected',
        user_id: args.userId,
        meta: {
          campaign_id: outcome.campaignId,
          venue_id: args.restaurantId,
          reason: outcome.status,
        },
      })
    }

    return outcome
  } catch (error) {
    logServerError('raffle:handleStaffRedemption', error)
    return null
  }
}

export function formatStaffVisitBanner(outcome: VisitConfirmationOutcome): {
  tone: 'success' | 'info' | 'warning'
  text: string
} | null {
  if (!outcome) return null
  if (outcome.status === 'counted') {
    return {
      tone: 'success',
      text: `Засчитано: +${formatSpinsCount(outcome.spinsAwarded)}`,
    }
  }
  if (outcome.status === 'cooldown') {
    return { tone: 'info', text: 'Уже засчитано сегодня' }
  }
  return { tone: 'warning', text: 'Гость не участвует в розыгрыше' }
}

/**
 * Вызывается после подтверждения WhatsApp OTP в login/actions.ts.
 */
export async function handleSignupReferralForActiveCampaigns(args: {
  userId: string
  refCode: string | null | undefined
  isNewUser: boolean
  deviceId?: string | null
}) {
  if (!args.refCode?.trim()) return
  try {
    const admin = createSupabaseAdminClient()
    const now = new Date()
    const { data: campaigns } = await admin
      .from('raffle_campaigns')
      .select('*')
      .eq('status', 'active')
      .lte('starts_at', now.toISOString())
      .gte('ends_at', now.toISOString())
      .returns<RaffleCampaignRow[]>()

    const store = new SupabaseRaffleStore(admin)
    for (const row of campaigns ?? []) {
      const campaign = hydrateCampaign(row)
      const res = await registerCampaignReferral(store, {
        campaign,
        refereeUserId: args.userId,
        referralCode: args.refCode.trim(),
        isNewUser: args.isNewUser,
        deviceId: args.deviceId ?? null,
        registeredAt: now,
      })

      if (res.status === 'pending') {
        await logAnalyticsEvent({
          event_name: 'referral_registered',
          user_id: args.userId,
          meta: { campaign_id: campaign.id, ref_code: args.refCode.trim() },
        })
      } else if (res.status === 'rejected') {
        await logAnalyticsEvent({
          event_name: 'referral_rejected',
          user_id: args.userId,
          meta: { campaign_id: campaign.id, reason: res.reason },
        })
      }
    }
  } catch (error) {
    logServerError('raffle:handleSignupReferral', error)
  }
}

export async function executeGuestSpin(args: {
  campaign: RaffleCampaign
  userId: string
  idempotencyKey: string | null
}) {
  const store = new SupabaseRaffleStore()
  const res = await performCampaignSpin(store, {
    campaign: args.campaign,
    userId: args.userId,
    idempotencyKey: args.idempotencyKey,
    now: new Date(),
  })

  if (res.ok && !res.idempotent) {
    await logAnalyticsEvent({
      event_name: 'spin_used',
      user_id: args.userId,
      meta: {
        campaign_id: args.campaign.id,
        tickets: res.ticketsWon,
        sector_index: res.sectorIndex,
        is_auto: false,
      },
    })
  }
  return res
}

export async function createGuestReview(args: {
  campaign: RaffleCampaign
  userId: string
  restaurantId: string
  rating: number
  body: string
  photoUrls: string[]
}) {
  const admin = createSupabaseAdminClient()
  const store = new SupabaseRaffleStore(admin)
  const outcome = await submitCampaignReview(store, {
    campaign: args.campaign,
    userId: args.userId,
    restaurantId: args.restaurantId,
    rating: args.rating,
    body: args.body,
    photoUrls: args.photoUrls,
    now: new Date(),
  })

  if (outcome.ok) {
    const { data: venue } = await admin
      .from('restaurants')
      .select('restaurant_name')
      .eq('id', args.restaurantId)
      .maybeSingle<{ restaurant_name: string }>()

    await Promise.allSettled([
      logAnalyticsEvent({
        event_name: 'review_rewarded',
        user_id: args.userId,
        meta: {
          campaign_id: args.campaign.id,
          restaurant_id: args.restaurantId,
          review_id: outcome.reviewId,
          spins: outcome.spinsAwarded,
        },
      }),
      logAnalyticsEvent({
        event_name: 'spin_granted',
        user_id: args.userId,
        meta: {
          campaign_id: args.campaign.id,
          source: 'review',
          spins: outcome.spinsAwarded,
        },
      }),
      pushReviewAwarded({
        userId: args.userId,
        campaignSlug: args.campaign.slug,
        venueName: venue?.restaurant_name ?? 'заведении',
        spins: outcome.spinsAwarded,
      }),
    ])
  }

  return outcome
}

export async function moderateOrDeleteReview(args: {
  reviewId: string
  action: 'approve' | 'reject' | 'delete'
  reason?: string | null
  moderatorUserId?: string | null
}) {
  const admin = createSupabaseAdminClient()
  const store = new SupabaseRaffleStore(admin)

  if (args.action === 'approve') {
    await store.updateReviewModeration(
      args.reviewId,
      'approved',
      null,
      args.moderatorUserId ?? null,
      new Date().toISOString(),
    )
    return { revokedSpins: 0 }
  }

  const res = await revokeReviewAndReward(store, {
    reviewId: args.reviewId,
    newStatus: args.action === 'delete' ? 'deleted' : 'rejected',
    reason: args.reason ?? null,
    moderatorUserId: args.moderatorUserId ?? null,
    now: new Date(),
  })

  if (res.revokedSpins > 0 && res.userId) {
    await logAnalyticsEvent({
      event_name: 'review_reward_revoked',
      user_id: res.userId,
      meta: {
        campaign_id: res.campaignId,
        review_id: args.reviewId,
        action: args.action,
        revoked_spins: res.revokedSpins,
      },
    })
  }
  return res
}

export async function adminAnnulVisit(visitId: string, reason: string) {
  const store = new SupabaseRaffleStore()
  return annulCampaignVisit(store, {
    visitId,
    reason,
    now: new Date(),
  })
}

export async function adminDisqualifyParticipant(
  participantId: string,
  reason: string,
  disqualify: boolean,
) {
  const admin = createSupabaseAdminClient()
  await admin
    .from('raffle_participants')
    .update({
      status: disqualify ? 'disqualified' : 'active',
      status_reason: disqualify ? reason.trim() || 'Снят администратором' : null,
    })
    .eq('id', participantId)
}

/**
 * Заморозка снапшота (раздел 9.6 шаг 1).
 */
export async function freezeCampaignDraw(campaign: RaffleCampaign) {
  const admin = createSupabaseAdminClient()
  const ranked = await loadCampaignRankedEntries(campaign.id)
  const { csv, hash, ordered } = buildSnapshotCsv(ranked)

  const { data: existing } = await admin
    .from('raffle_draws')
    .select('id, run_at')
    .eq('campaign_id', campaign.id)
    .maybeSingle<{ id: string; run_at: string | null }>()

  if (existing?.run_at) {
    throw new Error('Розыгрыш уже проведён — снапшот нельзя перезаписать.')
  }

  const { data, error } = await admin
    .from('raffle_draws')
    .upsert(
      {
        campaign_id: campaign.id,
        snapshot_csv: csv,
        snapshot_hash: hash,
        algorithm_version: 'sha256-v1',
        frozen_at: new Date().toISOString(),
        last_draw_index: 0,
      },
      { onConflict: 'campaign_id' },
    )
    .select('*')
    .single()

  if (error) throw new Error(`Не удалось заморозить снапшот: ${error.message}`)
  return { draw: data, count: ordered.length, hash }
}

/**
 * Запуск детерминированного розыгрыша с сидом (раздел 9.6 шаги 2–3).
 */
export async function runCampaignDrawWithSeed(campaign: RaffleCampaign, seedRaw: string) {
  const seed = seedRaw.trim()
  if (!seed) throw new Error('Введите сид.')

  const admin = createSupabaseAdminClient()
  const { data: draw } = await admin
    .from('raffle_draws')
    .select('*')
    .eq('campaign_id', campaign.id)
    .maybeSingle<{
      id: string
      snapshot_csv: string
      snapshot_hash: string
      run_at: string | null
    }>()

  if (!draw) {
    throw new Error('Сначала заморозьте снапшот участников.')
  }
  if (draw.run_at) {
    throw new Error('Розыгрыш уже запущен. Для замен используйте замену победителя.')
  }

  const snapshotEntries = await loadSnapshotEntriesWithUsers(campaign.id, draw.snapshot_csv)
  const result = runDeterministicDraw({
    snapshot: snapshotEntries,
    seed,
    topWinnersCount: campaign.config.top_winners_count,
    randomWinnersCount: campaign.config.random_winners_count,
  })

  const winnerRows = [
    ...result.topWinners.map((w, idx) => ({
      draw_id: draw.id,
      campaign_id: campaign.id,
      participant_id: w.participantId,
      user_id: w.userId,
      prize_type: 'top' as const,
      rank: idx + 1,
      draw_index: null,
      tickets: w.tickets,
      status: 'pending_verification' as const,
    })),
    ...result.randomWinners.map((w) => ({
      draw_id: draw.id,
      campaign_id: campaign.id,
      participant_id: w.entry.participantId,
      user_id: w.entry.userId,
      prize_type: 'random' as const,
      rank: null,
      draw_index: w.drawIndex,
      tickets: w.entry.tickets,
      status: 'pending_verification' as const,
    })),
  ]

  if (winnerRows.length > 0) {
    const { error: wErr } = await admin.from('raffle_winners').insert(winnerRows)
    if (wErr) throw new Error(`Не удалось сохранить победителей: ${wErr.message}`)
  }

  const nowIso = new Date().toISOString()
  await Promise.all([
    admin
      .from('raffle_draws')
      .update({
        seed,
        last_draw_index: result.lastDrawIndex,
        run_at: nowIso,
      })
      .eq('id', draw.id),
    admin
      .from('raffle_campaigns')
      .update({ status: 'drawn', updated_at: nowIso })
      .eq('id', campaign.id),
  ])

  return {
    topCount: result.topWinners.length,
    randomCount: result.randomWinners.length,
    lastDrawIndex: result.lastDrawIndex,
  }
}

async function loadSnapshotEntriesWithUsers(
  campaignId: string,
  snapshotCsv: string,
): Promise<SnapshotEntry[]> {
  const admin = createSupabaseAdminClient()
  const lines = snapshotCsv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length <= 1) return []

  const parsed = lines.slice(1).map((line) => {
    const [participantId, ticketsRaw, reachedAt, firstActionAt] = line.split(',')
    return {
      participantId,
      tickets: Number.parseInt(ticketsRaw, 10),
      reachedAt,
      firstActionAt,
    }
  })

  const ids = parsed.map((p) => p.participantId)
  const { data: pRows } = await admin
    .from('raffle_participants')
    .select('id, user_id, participant_number, profiles(display_name)')
    .eq('campaign_id', campaignId)
    .in('id', ids)

  const metaById = new Map<
    string,
    { userId: string; participantNumber: number; displayName: string | null }
  >()
  for (const r of (pRows ?? []) as Array<{
    id: string
    user_id: string
    participant_number: number
    profiles: { display_name: string | null } | Array<{ display_name: string | null }> | null
  }>) {
    const prof = Array.isArray(r.profiles) ? r.profiles[0] : r.profiles
    metaById.set(r.id, {
      userId: r.user_id,
      participantNumber: Number(r.participant_number),
      displayName: prof?.display_name ?? null,
    })
  }

  return parsed
    .filter((p) => metaById.has(p.participantId))
    .map((p) => {
      const m = metaById.get(p.participantId)!
      return {
        participantId: p.participantId,
        userId: m.userId,
        participantNumber: m.participantNumber,
        displayName: m.displayName,
        tickets: p.tickets,
        reachedAt: p.reachedAt,
        firstActionAt: p.firstActionAt,
      }
    })
}

/**
 * Замена снятого победителя (раздел 9.6 шаг 5).
 */
export async function replaceDisqualifiedWinner(args: {
  campaign: RaffleCampaign
  winnerId: string
  note?: string
}) {
  const admin = createSupabaseAdminClient()
  const { data: winner } = await admin
    .from('raffle_winners')
    .select('*')
    .eq('id', args.winnerId)
    .eq('campaign_id', args.campaign.id)
    .maybeSingle<{
      id: string
      draw_id: string
      participant_id: string
      prize_type: 'top' | 'random'
      rank: number | null
      status: string
    }>()

  if (!winner) throw new Error('Победитель не найден.')

  const { data: draw } = await admin
    .from('raffle_draws')
    .select('*')
    .eq('id', winner.draw_id)
    .single<{
      id: string
      snapshot_csv: string
      seed: string | null
      last_draw_index: number
    }>()

  if (!draw || !draw.seed) throw new Error('Сид розыгрыша не задан.')

  // Отмечаем текущего победителя как disqualified
  await admin
    .from('raffle_winners')
    .update({
      status: 'disqualified',
      note: args.note?.trim() || 'Снят при проверке',
      updated_at: new Date().toISOString(),
    })
    .eq('id', winner.id)

  const { data: allWinners } = await admin
    .from('raffle_winners')
    .select('participant_id')
    .eq('draw_id', draw.id)

  const excludedIds = new Set(
    (allWinners ?? []).map((w: { participant_id: string }) => w.participant_id),
  )

  const snapshotEntries = await loadSnapshotEntriesWithUsers(args.campaign.id, draw.snapshot_csv)

  if (winner.prize_type === 'top') {
    const nextTop = pickReplacementTopWinner({
      snapshot: snapshotEntries,
      alreadyWinnerOrDisqualifiedIds: excludedIds,
    })
    if (!nextTop) throw new Error('Нет подходящих участников для замены главного приза.')

    await admin.from('raffle_winners').insert({
      draw_id: draw.id,
      campaign_id: args.campaign.id,
      participant_id: nextTop.participantId,
      user_id: nextTop.userId,
      prize_type: 'top',
      rank: winner.rank,
      draw_index: null,
      tickets: nextTop.tickets,
      status: 'pending_verification',
      note: 'Замена снятого победителя',
    })
    return { replacedWithParticipantId: nextTop.participantId }
  }

  const nextRandom = pickReplacementRandomWinner({
    snapshot: snapshotEntries,
    seed: draw.seed,
    lastDrawIndex: draw.last_draw_index,
    alreadyWinnerOrDisqualifiedIds: excludedIds,
  })
  if (!nextRandom) throw new Error('Нет оставшихся участников для замены случайного приза.')

  await Promise.all([
    admin.from('raffle_winners').insert({
      draw_id: draw.id,
      campaign_id: args.campaign.id,
      participant_id: nextRandom.entry.participantId,
      user_id: nextRandom.entry.userId,
      prize_type: 'random',
      rank: null,
      draw_index: nextRandom.drawIndex,
      tickets: nextRandom.entry.tickets,
      status: 'pending_verification',
      note: `Замена снятого победителя (шаг i=${nextRandom.drawIndex})`,
    }),
    admin
      .from('raffle_draws')
      .update({ last_draw_index: nextRandom.drawIndex })
      .eq('id', draw.id),
  ])

  return { replacedWithParticipantId: nextRandom.entry.participantId, drawIndex: nextRandom.drawIndex }
}

/**
 * Публикация итогов и отправка финальных пушей участникам и победителям.
 */
export async function publishDrawResults(campaign: RaffleCampaign) {
  const admin = createSupabaseAdminClient()
  const { data: draw } = await admin
    .from('raffle_draws')
    .select('id, published_at')
    .eq('campaign_id', campaign.id)
    .maybeSingle<{ id: string; published_at: string | null }>()

  if (!draw) throw new Error('Розыгрыш не найден.')

  const nowIso = new Date().toISOString()
  await admin.from('raffle_draws').update({ published_at: nowIso }).eq('id', draw.id)

  const [{ data: participants }, { data: winners }] = await Promise.all([
    admin
      .from('raffle_participants')
      .select('user_id')
      .eq('campaign_id', campaign.id)
      .eq('status', 'active'),
    admin
      .from('raffle_winners')
      .select('user_id')
      .eq('draw_id', draw.id)
      .in('status', ['verified', 'awarded']),
  ])

  await pushDrawResults({
    campaignSlug: campaign.slug,
    participantUserIds: (participants ?? []).map((p: { user_id: string }) => p.user_id),
    winnerUserIds: (winners ?? []).map((w: { user_id: string }) => w.user_id),
  })
}

export async function loadPublicResults(campaign: RaffleCampaign) {
  const admin = createSupabaseAdminClient()
  const { data: draw } = await admin
    .from('raffle_draws')
    .select('*')
    .eq('campaign_id', campaign.id)
    .maybeSingle<{
      id: string
      snapshot_csv: string
      snapshot_hash: string
      seed: string | null
      algorithm_version: string
      frozen_at: string
      run_at: string | null
      published_at: string | null
    }>()

  if (!draw) return null

  const { data: winners } = await admin
    .from('raffle_winners')
    .select(
      'id, participant_id, prize_type, rank, draw_index, tickets, status, raffle_participants(participant_number, profiles(display_name))',
    )
    .eq('draw_id', draw.id)
    .in('status', ['verified', 'awarded', 'pending_verification'])
    .order('prize_type', { ascending: false })
    .order('rank', { ascending: true })
    .order('draw_index', { ascending: true })

  type WinnerJoin = {
    id: string
    participant_id: string
    prize_type: 'top' | 'random'
    rank: number | null
    draw_index: number | null
    tickets: number
    status: string
    raffle_participants:
      | {
          participant_number: number
          profiles: { display_name: string | null } | Array<{ display_name: string | null }> | null
        }
      | Array<{
          participant_number: number
          profiles: { display_name: string | null } | Array<{ display_name: string | null }> | null
        }>
      | null
  }

  const mappedWinners = ((winners ?? []) as WinnerJoin[])
    .filter((w) => w.status === 'verified' || w.status === 'awarded')
    .map((w) => {
      const part = Array.isArray(w.raffle_participants)
        ? w.raffle_participants[0]
        : w.raffle_participants
      const prof = part ? (Array.isArray(part.profiles) ? part.profiles[0] : part.profiles) : null
      return {
        id: w.id,
        participant_id: w.participant_id,
        prize_type: w.prize_type,
        rank: w.rank,
        draw_index: w.draw_index,
        tickets: w.tickets,
        status: w.status,
        display_name: maskParticipantName(prof?.display_name, Number(part?.participant_number ?? 0)),
      }
    })

  return {
    draw: {
      snapshot_hash: draw.snapshot_hash,
      seed: draw.published_at || draw.run_at ? draw.seed : null,
      algorithm_version: draw.algorithm_version,
      frozen_at: draw.frozen_at,
      run_at: draw.run_at,
      published_at: draw.published_at,
      snapshot_csv: draw.published_at ? draw.snapshot_csv : null,
    },
    winners: mappedWinners,
  }
}

/**
 * Фоновый тик (Vercel Cron):
 * 1) Одноразовый пуш участникам с прокрутами, но без принятых правил.
 * 2) Напоминание за reminder_before_deadline_hours до spin_deadline_at.
 * 3) Автопрокрут и закрытие кампании после spin_deadline_at.
 */
export async function runRaffleCronTick(now = new Date()) {
  const admin = createSupabaseAdminClient()
  const store = new SupabaseRaffleStore(admin)

  const { data: activeRows } = await admin
    .from('raffle_campaigns')
    .select('*')
    .eq('status', 'active')
    .returns<RaffleCampaignRow[]>()

  const summary = {
    campaignsChecked: (activeRows ?? []).length,
    unacceptedPushes: 0,
    deadlinePushes: 0,
    campaignsClosed: 0,
    autoSpinsDone: 0,
  }

  for (const row of activeRows ?? []) {
    const campaign = hydrateCampaign(row)
    const deadline = new Date(campaign.spin_deadline_at)

    // 3) Дедлайн наступил — автопрокрут и закрытие
    if (now >= deadline) {
      const res = await closeCampaignAndAutoSpin(store, campaign, now)
      summary.campaignsClosed += 1
      summary.autoSpinsDone += res.autoSpinsDone
      continue
    }

    // 1) Участники с прокрутами, не принявшие правила (один раз)
    const { data: unaccepted } = await admin
      .from('raffle_participants')
      .select('id, user_id')
      .eq('campaign_id', campaign.id)
      .eq('status', 'active')
      .is('rules_accepted_at', null)
      .is('notified_unaccepted_at', null)
      .limit(200)

    for (const p of (unaccepted ?? []) as Array<{ id: string; user_id: string }>) {
      const { count } = await admin
        .from('raffle_spins')
        .select('id', { count: 'exact', head: true })
        .eq('campaign_id', campaign.id)
        .eq('user_id', p.user_id)
        .eq('status', 'available')

      if ((count ?? 0) > 0) {
        await pushUnacceptedRulesReminder({
          userId: p.user_id,
          campaignSlug: campaign.slug,
        })
        await admin
          .from('raffle_participants')
          .update({ notified_unaccepted_at: now.toISOString() })
          .eq('id', p.id)
        summary.unacceptedPushes += 1
      }
    }

    // 2) Напоминание за reminder_before_deadline_hours часов до дедлайна
    const hoursLeft = (deadline.getTime() - now.getTime()) / (1000 * 60 * 60)
    if (hoursLeft <= campaign.config.reminder_before_deadline_hours && hoursLeft > 0) {
      const { data: accepted } = await admin
        .from('raffle_participants')
        .select('id, user_id')
        .eq('campaign_id', campaign.id)
        .eq('status', 'active')
        .not('rules_accepted_at', 'is', null)
        .is('notified_deadline_at', null)
        .limit(300)

      for (const p of (accepted ?? []) as Array<{ id: string; user_id: string }>) {
        const { count } = await admin
          .from('raffle_spins')
          .select('id', { count: 'exact', head: true })
          .eq('campaign_id', campaign.id)
          .eq('user_id', p.user_id)
          .eq('status', 'available')

        if ((count ?? 0) > 0) {
          await pushDeadlineReminder({
            userId: p.user_id,
            campaignSlug: campaign.slug,
            spinsAvailable: count!,
            spinDeadlineAt: campaign.spin_deadline_at,
          })
          await admin
            .from('raffle_participants')
            .update({ notified_deadline_at: now.toISOString() })
            .eq('id', p.id)
          summary.deadlinePushes += 1
        }
      }
    }
  }

  return summary
}

/**
 * Принудительный запуск автопрокрута из админки (или ручного закрытия).
 */
export async function adminRunAutoSpinAndClose(campaign: RaffleCampaign) {
  const store = new SupabaseRaffleStore()
  return closeCampaignAndAutoSpin(store, campaign, new Date())
}
