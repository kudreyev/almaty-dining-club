import { randomBytes } from 'node:crypto'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { logAnalyticsEvent } from '@/lib/analytics'
import { logServerError } from '@/lib/safe-errors'
import { getAppSiteOrigin } from '@/lib/site-url'
import { recordRaffleAudit } from './audit'
import {
  expandPrizeSlots,
  hydrateCampaign,
  type RaffleCampaign,
  type RaffleCampaignRow,
} from './config'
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
  evaluateWinnerClaim,
  hasMandatoryConsents,
  isWinnerClaimExpired,
  performCampaignSpin,
  processQrVisitConfirmation,
  registerCampaignReferral,
  revokeReviewAndReward,
  submitCampaignReview,
  type VisitConfirmationOutcome,
} from './engine'
import { formatSpinsCount, maskParticipantName, normalizePhoneDigits } from './format'
import { decryptIin } from './iin'
import {
  pushDeadlineReminder,
  pushDrawResults,
  pushParticipantDisqualified,
  pushReferralQualified,
  pushReviewAwarded,
  pushUnacceptedRulesReminder,
  pushVisitAwarded,
  pushWinnerPrizeClaim,
} from './push'
import {
  formatDisqualifyReasonText,
  validateDisqualifyInput,
  type DisqualifyReasonCode,
} from './reasons'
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

export async function getActivePublicCampaign(
  eventId?: string | null,
): Promise<RaffleCampaign | null> {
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
 * только status = active, не исключённые номера/staff/admin/finance, points > 0.
 */
export async function loadCampaignRankedEntries(campaignId: string): Promise<RankedEntry[]> {
  const admin = createSupabaseAdminClient()

  const [{ data: participants }, { data: excludedPhones }, { data: spins }] = await Promise.all([
    admin
      .from('raffle_participants')
      .select(
        'id, user_id, participant_number, first_action_at, publicity_consent, status, profiles(phone, role, is_finance, user_kind, display_name)',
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
      .select('user_id, points, spun_at')
      .eq('campaign_id', campaignId)
      .eq('status', 'spun')
      .limit(100_000),
  ])

  const excludedSet = new Set(
    (excludedPhones ?? []).map((r: { phone: string }) => normalizePhoneDigits(r.phone)),
  )

  const pointsByUser = new Map<string, { points: number; reachedAt: string }>()
  for (const s of (spins ?? []) as Array<{
    user_id: string
    points: number | null
    spun_at: string | null
  }>) {
    const pts = s.points ?? 0
    if (pts <= 0 || !s.spun_at) continue
    const prev = pointsByUser.get(s.user_id)
    if (!prev) {
      pointsByUser.set(s.user_id, { points: pts, reachedAt: s.spun_at })
    } else {
      prev.points += pts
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
    publicity_consent: boolean | null
    status: string
    profiles:
      | {
          phone: string | null
          role: string | null
          is_finance: boolean | null
          user_kind: string | null
          display_name: string | null
        }
      | Array<{
          phone: string | null
          role: string | null
          is_finance: boolean | null
          user_kind: string | null
          display_name: string | null
        }>
      | null
  }

  const entries: SnapshotEntry[] = []
  for (const p of (participants ?? []) as ParticipantJoin[]) {
    const prof = Array.isArray(p.profiles) ? p.profiles[0] : p.profiles
    if (!prof || !prof.phone) continue
    if (prof.role === 'admin' || prof.role === 'finance' || prof.is_finance) continue
    if (prof.user_kind && prof.user_kind !== 'customer') continue
    const digits = normalizePhoneDigits(prof.phone)
    if (digits && excludedSet.has(digits)) continue

    const stats = pointsByUser.get(p.user_id)
    if (!stats || stats.points <= 0) continue

    entries.push({
      participantId: p.id,
      userId: p.user_id,
      participantNumber: Number(p.participant_number),
      displayName: prof.display_name,
      publicityConsent: Boolean(p.publicity_consent),
      points: stats.points,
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
  const limit = Math.min(Math.max(1, args.limit ?? args.campaign.config.leaderboard_size), 100)
  const ranked = await loadCampaignRankedEntries(args.campaign.id)
  const top = ranked.slice(0, limit).map((e) => ({
    rank: e.rank,
    display_name: maskParticipantName(e.displayName, e.participantNumber, e.publicityConsent),
    points: e.points,
  }))

  const meEntry = args.viewerUserId
    ? ranked.find((e) => e.userId === args.viewerUserId) ?? null
    : null

  const tenthEntry = ranked[limit - 1] ?? null
  let pointsToTopN: number | null = null
  if (meEntry && meEntry.rank > limit && tenthEntry) {
    pointsToTopN = Math.max(1, tenthEntry.points - meEntry.points + 1)
  } else if (!meEntry && tenthEntry && ranked.length >= limit) {
    pointsToTopN = tenthEntry.points + 1
  }

  return {
    top,
    total_participants: ranked.length,
    leaderboard_size: limit,
    me: meEntry
      ? {
          rank: meEntry.rank,
          points: meEntry.points,
          display_name: maskParticipantName(
            meEntry.displayName,
            meEntry.participantNumber,
            meEntry.publicityConsent,
          ),
          points_to_top_n: pointsToTopN,
        }
      : {
          rank: null,
          points: 0,
          display_name: null,
          points_to_top_n: pointsToTopN,
        },
  }
}

export async function getGuestCampaignSummary(campaign: RaffleCampaign, userId: string) {
  const admin = createSupabaseAdminClient()
  const store = new SupabaseRaffleStore(admin)

  const [
    participant,
    profile,
    referralCode,
    spinsRes,
    referralsCount,
    visitsRes,
    rewardsRes,
    leaderboard,
    winnerRes,
  ] = await Promise.all([
    store.getParticipant(campaign.id, userId),
    store.getUserProfile(userId),
    ensureUserReferralCode(userId),
    admin
      .from('raffle_spins')
      .select('status, points')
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
    admin
      .from('raffle_winners')
      .select(
        'id, prize_type, prize_name, prize_value_kzt, status, claim_deadline_at, claim_full_name, claim_submitted_at, awarded_at',
      )
      .eq('campaign_id', campaign.id)
      .eq('user_id', userId)
      .neq('status', 'disqualified')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle<{
        id: string
        prize_type: 'top' | 'random'
        prize_name: string | null
        prize_value_kzt: number
        status: string
        claim_deadline_at: string | null
        claim_full_name: string | null
        claim_submitted_at: string | null
        awarded_at: string | null
      }>(),
  ])

  let spinsAvailable = 0
  let points = 0
  for (const s of (spinsRes.data ?? []) as Array<{ status: string; points: number | null }>) {
    if (s.status === 'available') spinsAvailable += 1
    if (s.status === 'spun') points += s.points ?? 0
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

  const { data: myReviews } = await admin
    .from('venue_reviews')
    .select(
      'id, restaurant_id, rating, body, photo_urls, moderation_status, created_at, restaurants(restaurant_name)',
    )
    .eq('campaign_id', campaign.id)
    .eq('user_id', userId)
    .neq('moderation_status', 'deleted')
    .order('created_at', { ascending: false })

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

  const rulesAccepted = hasMandatoryConsents(participant)
  const rulesUpdated = Boolean(
    rulesAccepted &&
      participant?.rules_version &&
      participant.rules_version !== campaign.config.rules_version &&
      participant.rules_notice_seen_version !== campaign.config.rules_version,
  )

  const disqualifyReasonText =
    participant?.status === 'disqualified'
      ? formatDisqualifyReasonText(participant.disqualify_reason_code, participant.status_reason)
      : null

  return {
    campaign_slug: campaign.slug,
    campaign_title: campaign.title,
    status: campaign.status,
    rules_accepted: rulesAccepted,
    age_confirmed: Boolean(participant?.age_confirmed_at),
    publicity_consent: Boolean(participant?.publicity_consent),
    rules_version_accepted: participant?.rules_version ?? null,
    rules_updated: rulesUpdated,
    participant_number: participant ? Number(participant.participant_number) : null,
    disqualified: participant?.status === 'disqualified',
    disqualify_reason_code: participant?.disqualify_reason_code ?? null,
    disqualify_reason_text: disqualifyReasonText,
    display_name: profile?.display_name ?? null,
    phone: profile?.phone ?? null,
    spins_available: spinsAvailable,
    points,
    rank: leaderboard.me.rank,
    points_to_top_n: leaderboard.me.points_to_top_n,
    referral_code: referralCode,
    referral_link: buildReferralLink(campaign.slug, referralCode),
    referrals_rewarded: referralsCount,
    referrals_limit: campaign.config.referral_max_rewarded,
    spin_deadline_at: campaign.spin_deadline_at,
    starts_at: campaign.starts_at,
    ends_at: campaign.ends_at,
    draw_at: campaign.draw_at,
    rules_url: campaign.config.full_rules_url || campaign.rules_url,
    prizes_summary: campaign.prizes_summary,
    config: {
      spins_first_visit: campaign.config.spins_first_visit,
      spins_repeat_visit: campaign.config.spins_repeat_visit,
      referral_spins: campaign.config.referral_spins,
      referral_max_rewarded: campaign.config.referral_max_rewarded,
      review_spins: campaign.config.review_spins,
      review_min_text_length: campaign.config.review_min_text_length,
      review_min_photos: campaign.config.review_min_photos,
      day_boundary_hour: campaign.config.day_boundary_hour,
      wheel_sectors: campaign.config.wheel_sectors,
      top_winners_count: campaign.config.top_winners_count,
      random_winners_count: campaign.config.random_winners_count,
      leaderboard_size: campaign.config.leaderboard_size,
      min_age: campaign.config.min_age,
      rules_version: campaign.config.rules_version,
      full_rules_url: campaign.config.full_rules_url || campaign.rules_url || '',
      organizer: campaign.config.organizer,
      prizes: campaign.config.prizes,
      appeal_days: campaign.config.appeal_days,
      prize_claim_days: campaign.config.prize_claim_days,
    },
    winner_claim: winnerRes.data
      ? {
          winner_id: winnerRes.data.id,
          prize_type: winnerRes.data.prize_type,
          prize_name: winnerRes.data.prize_name,
          status: winnerRes.data.status,
          claim_deadline_at: winnerRes.data.claim_deadline_at,
          claim_full_name: winnerRes.data.claim_full_name,
          claim_submitted_at: winnerRes.data.claim_submitted_at,
          awarded_at: winnerRes.data.awarded_at,
        }
      : null,
    reviewable_venues: Array.from(reviewableMap.values()),
    my_reviews: (myReviews ?? []).map((rev) => {
      const rObj = Array.isArray(rev.restaurants) ? rev.restaurants[0] : rev.restaurants
      return {
        id: rev.id as string,
        restaurant_id: rev.restaurant_id as string,
        restaurant_name:
          (rObj as { restaurant_name?: string } | null)?.restaurant_name ?? 'Заведение',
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
  return { tone: 'warning', text: 'Гость не участвует в акции' }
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
        points: res.pointsWon,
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
  const review = await store.getReviewById(args.reviewId)

  if (args.action === 'approve') {
    await store.updateReviewModeration(
      args.reviewId,
      'approved',
      null,
      args.moderatorUserId ?? null,
      new Date().toISOString(),
    )
    if (args.moderatorUserId && review?.campaign_id) {
      await recordRaffleAudit({
        campaignId: review.campaign_id,
        actorUserId: args.moderatorUserId,
        action: 'review_approved',
        targetType: 'review',
        targetId: args.reviewId,
        reason: null,
      })
    }
    return { revokedSpins: 0 }
  }

  const res = await revokeReviewAndReward(store, {
    reviewId: args.reviewId,
    newStatus: args.action === 'delete' ? 'deleted' : 'rejected',
    reason: args.reason ?? null,
    moderatorUserId: args.moderatorUserId ?? null,
    now: new Date(),
  })

  if (args.action === 'reject' && args.moderatorUserId && res.campaignId) {
    await recordRaffleAudit({
      campaignId: res.campaignId,
      actorUserId: args.moderatorUserId,
      action: 'review_rejected',
      targetType: 'review',
      targetId: args.reviewId,
      reason: args.reason ?? null,
      meta: { revoked_spins: res.revokedSpins },
    })
  }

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

export async function adminAnnulVisit(args: {
  visitId: string
  reason: string
  actorUserId: string
}) {
  const store = new SupabaseRaffleStore()
  const visit = await store.getVisitById(args.visitId)
  const res = await annulCampaignVisit(store, {
    visitId: args.visitId,
    reason: args.reason,
    now: new Date(),
  })
  if (visit) {
    await recordRaffleAudit({
      campaignId: visit.campaign_id,
      actorUserId: args.actorUserId,
      action: 'visit_annulled',
      targetType: 'visit',
      targetId: args.visitId,
      reason: args.reason,
      meta: res,
    })
  }
  return res
}

/**
 * Снятие участника с акции (заморозка прокрутов и баллов + пуш с причиной и порядком обжалования + аудит)
 * или восстановление участника (статус active, прокруты и баллы возвращаются + аудит).
 */
export async function adminDisqualifyOrRestoreParticipant(args: {
  campaign: RaffleCampaign
  participantId: string
  disqualify: boolean
  reasonCode?: DisqualifyReasonCode
  comment?: string | null
  actorUserId: string | null
}) {
  const admin = createSupabaseAdminClient()
  const { data: part } = await admin
    .from('raffle_participants')
    .select('id, user_id, campaign_id')
    .eq('id', args.participantId)
    .eq('campaign_id', args.campaign.id)
    .maybeSingle<{ id: string; user_id: string; campaign_id: string }>()

  if (!part) throw new Error('Участник не найден.')

  if (args.disqualify) {
    const validated = validateDisqualifyInput({
      reasonCode: args.reasonCode,
      comment: args.comment,
    })
    if (!validated.ok) throw new Error(validated.error)

    const nowIso = new Date().toISOString()
    await admin
      .from('raffle_participants')
      .update({
        status: 'disqualified',
        disqualify_reason_code: validated.reasonCode,
        status_reason: validated.comment,
        disqualified_at: nowIso,
      })
      .eq('id', part.id)

    const reasonText = formatDisqualifyReasonText(validated.reasonCode, validated.comment)
    await Promise.allSettled([
      recordRaffleAudit({
        campaignId: args.campaign.id,
        actorUserId: args.actorUserId,
        action: 'participant_disqualified',
        targetType: 'participant',
        targetId: part.id,
        reason: reasonText,
        meta: { reason_code: validated.reasonCode, user_id: part.user_id },
      }),
      pushParticipantDisqualified({
        userId: part.user_id,
        campaignSlug: args.campaign.slug,
        reasonText,
        organizerContact: args.campaign.config.organizer.contact,
        appealDays: args.campaign.config.appeal_days,
      }),
    ])
    return
  }

  await admin
    .from('raffle_participants')
    .update({
      status: 'active',
      disqualify_reason_code: null,
      status_reason: null,
      disqualified_at: null,
    })
    .eq('id', part.id)

  await recordRaffleAudit({
    campaignId: args.campaign.id,
    actorUserId: args.actorUserId,
    action: 'participant_restored',
    targetType: 'participant',
    targetId: part.id,
    reason: args.comment?.trim() || 'Восстановлен администратором',
    meta: { user_id: part.user_id },
  })
}

/**
 * Заморозка снапшота (раздел 9.6 шаг 1) + запись в журнал аудита.
 */
export async function freezeCampaignDraw(campaign: RaffleCampaign, actorUserId: string) {
  const admin = createSupabaseAdminClient()
  const ranked = await loadCampaignRankedEntries(campaign.id)
  const { csv, hash, ordered } = buildSnapshotCsv(ranked)

  const { data: existing } = await admin
    .from('raffle_draws')
    .select('id, run_at')
    .eq('campaign_id', campaign.id)
    .maybeSingle<{ id: string; run_at: string | null }>()

  if (existing?.run_at) {
    throw new Error('Розыгрыш призов уже проведён — снапшот нельзя перезаписать.')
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

  await recordRaffleAudit({
    campaignId: campaign.id,
    actorUserId,
    action: 'draw_frozen',
    targetType: 'draw',
    targetId: data.id as string,
    reason: `Участников в снапшоте: ${ordered.length}`,
    meta: { snapshot_hash: hash, participants_count: ordered.length },
  })

  return { draw: data, count: ordered.length, hash }
}

/**
 * Запуск детерминированного розыгрыша призов с сидом (раздел 9.6 шаги 2–3) + запись в журнал аудита.
 */
export async function runCampaignDrawWithSeed(
  campaign: RaffleCampaign,
  seedRaw: string,
  actorUserId: string,
) {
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
    throw new Error('Розыгрыш призов уже запущен. Для замен используйте замену победителя.')
  }

  const snapshotEntries = await loadSnapshotEntriesWithUsers(campaign.id, draw.snapshot_csv)
  const result = runDeterministicDraw({
    snapshot: snapshotEntries,
    seed,
    topWinnersCount: campaign.config.top_winners_count,
    randomWinnersCount: campaign.config.random_winners_count,
  })

  const topSlots = expandPrizeSlots(campaign.config.prizes, 'top')
  const randomSlots = expandPrizeSlots(campaign.config.prizes, 'random')
  const now = new Date()
  const nowIso = now.toISOString()
  const claimDeadlineIso = new Date(
    now.getTime() + campaign.config.prize_claim_days * 24 * 60 * 60 * 1000,
  ).toISOString()

  const winnerRows = [
    ...result.topWinners.map((w, idx) => ({
      draw_id: draw.id,
      campaign_id: campaign.id,
      participant_id: w.participantId,
      user_id: w.userId,
      prize_type: 'top' as const,
      prize_name: topSlots[idx]?.name ?? 'Главный приз',
      prize_value_kzt: topSlots[idx]?.value_kzt ?? 0,
      rank: idx + 1,
      draw_index: null,
      points: w.points,
      status: 'pending_verification' as const,
      claim_deadline_at: claimDeadlineIso,
    })),
    ...result.randomWinners.map((w, idx) => ({
      draw_id: draw.id,
      campaign_id: campaign.id,
      participant_id: w.entry.participantId,
      user_id: w.entry.userId,
      prize_type: 'random' as const,
      prize_name: randomSlots[idx]?.name ?? 'Приз акции',
      prize_value_kzt: randomSlots[idx]?.value_kzt ?? 0,
      rank: null,
      draw_index: w.drawIndex,
      points: w.entry.points,
      status: 'pending_verification' as const,
      claim_deadline_at: claimDeadlineIso,
    })),
  ]

  if (winnerRows.length > 0) {
    const { error: wErr } = await admin.from('raffle_winners').insert(winnerRows)
    if (wErr) throw new Error(`Не удалось сохранить победителей: ${wErr.message}`)
  }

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
    recordRaffleAudit({
      campaignId: campaign.id,
      actorUserId,
      action: 'draw_run',
      targetType: 'draw',
      targetId: draw.id,
      reason: `Сид применён; главных призов: ${result.topWinners.length}, случайных: ${result.randomWinners.length}`,
      meta: {
        seed,
        top_count: result.topWinners.length,
        random_count: result.randomWinners.length,
        last_draw_index: result.lastDrawIndex,
      },
    }),
  ])

  // Уведомляем победителей о необходимости открыть «Получить приз» и заполнить данные.
  await Promise.allSettled(
    winnerRows.map((w) =>
      pushWinnerPrizeClaim({
        userId: w.user_id,
        campaignSlug: campaign.slug,
        prizeName: w.prize_name,
        claimDays: campaign.config.prize_claim_days,
      }),
    ),
  )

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
    const [participantId, pointsRaw, reachedAt, firstActionAt] = line.split(',')
    return {
      participantId,
      points: Number.parseInt(pointsRaw, 10),
      reachedAt,
      firstActionAt,
    }
  })

  const ids = parsed.map((p) => p.participantId)
  const { data: pRows } = await admin
    .from('raffle_participants')
    .select('id, user_id, participant_number, publicity_consent, profiles(display_name)')
    .eq('campaign_id', campaignId)
    .in('id', ids)

  const metaById = new Map<
    string,
    {
      userId: string
      participantNumber: number
      displayName: string | null
      publicityConsent: boolean
    }
  >()
  for (const r of (pRows ?? []) as Array<{
    id: string
    user_id: string
    participant_number: number
    publicity_consent: boolean | null
    profiles: { display_name: string | null } | Array<{ display_name: string | null }> | null
  }>) {
    const prof = Array.isArray(r.profiles) ? r.profiles[0] : r.profiles
    metaById.set(r.id, {
      userId: r.user_id,
      participantNumber: Number(r.participant_number),
      displayName: prof?.display_name ?? null,
      publicityConsent: Boolean(r.publicity_consent),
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
        publicityConsent: m.publicityConsent,
        points: p.points,
        reachedAt: p.reachedAt,
        firstActionAt: p.firstActionAt,
      }
    })
}

/**
 * Замена снятого или просрочившего срок победителя (раздел 9.6 шаг 5) + журнал аудита + пуш новому победителю.
 */
export async function replaceDisqualifiedWinner(args: {
  campaign: RaffleCampaign
  winnerId: string
  note?: string
  actorUserId: string | null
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
      prize_name: string | null
      prize_value_kzt: number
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

  if (!draw || !draw.seed) throw new Error('Сид розыгрыша призов не задан.')

  const now = new Date()
  const nowIso = now.toISOString()
  const claimDeadlineIso = new Date(
    now.getTime() + args.campaign.config.prize_claim_days * 24 * 60 * 60 * 1000,
  ).toISOString()

  await admin
    .from('raffle_winners')
    .update({
      status: 'disqualified',
      note: args.note?.trim() || 'Снят при проверке',
      updated_at: nowIso,
    })
    .eq('id', winner.id)

  // Исключаем всех прежних/снятых победителей + всех снятых участников кампании.
  const [{ data: allWinners }, { data: disqualifiedParts }] = await Promise.all([
    admin.from('raffle_winners').select('participant_id').eq('draw_id', draw.id),
    admin
      .from('raffle_participants')
      .select('id')
      .eq('campaign_id', args.campaign.id)
      .eq('status', 'disqualified'),
  ])

  const excludedIds = new Set([
    ...(allWinners ?? []).map((w: { participant_id: string }) => w.participant_id),
    ...(disqualifiedParts ?? []).map((p: { id: string }) => p.id),
  ])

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
      prize_name: winner.prize_name,
      prize_value_kzt: winner.prize_value_kzt,
      rank: winner.rank,
      draw_index: null,
      points: nextTop.points,
      status: 'pending_verification',
      claim_deadline_at: claimDeadlineIso,
      note: 'Замена снятого победителя',
    })

    await Promise.allSettled([
      recordRaffleAudit({
        campaignId: args.campaign.id,
        actorUserId: args.actorUserId,
        action: 'winner_replaced',
        targetType: 'winner',
        targetId: winner.id,
        reason: args.note?.trim() || 'Замена победителя главного приза',
        meta: {
          previous_participant_id: winner.participant_id,
          new_participant_id: nextTop.participantId,
        },
      }),
      pushWinnerPrizeClaim({
        userId: nextTop.userId,
        campaignSlug: args.campaign.slug,
        prizeName: winner.prize_name,
        claimDays: args.campaign.config.prize_claim_days,
      }),
    ])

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
      prize_name: winner.prize_name,
      prize_value_kzt: winner.prize_value_kzt,
      rank: null,
      draw_index: nextRandom.drawIndex,
      points: nextRandom.entry.points,
      status: 'pending_verification',
      claim_deadline_at: claimDeadlineIso,
      note: `Замена снятого победителя (шаг i=${nextRandom.drawIndex})`,
    }),
    admin
      .from('raffle_draws')
      .update({ last_draw_index: nextRandom.drawIndex })
      .eq('id', draw.id),
  ])

  await Promise.allSettled([
    recordRaffleAudit({
      campaignId: args.campaign.id,
      actorUserId: args.actorUserId,
      action: 'winner_replaced',
      targetType: 'winner',
      targetId: winner.id,
      reason: args.note?.trim() || 'Замена победителя случайного приза',
      meta: {
        previous_participant_id: winner.participant_id,
        new_participant_id: nextRandom.entry.participantId,
        draw_index: nextRandom.drawIndex,
      },
    }),
    pushWinnerPrizeClaim({
      userId: nextRandom.entry.userId,
      campaignSlug: args.campaign.slug,
      prizeName: winner.prize_name,
      claimDays: args.campaign.config.prize_claim_days,
    }),
  ])

  return {
    replacedWithParticipantId: nextRandom.entry.participantId,
    drawIndex: nextRandom.drawIndex,
  }
}

/**
 * Экран «Получить приз» (раздел 6):
 * Победитель вводит ФИО и ИИН (телефон из аккаунта).
 * - Если по дате рождения из ИИН младше min_age → автоснятие с причиной underage + замена по 9.6.
 * - Иначе ИИН шифруется (AES-256-GCM) и сохраняется в raffle_winners.
 */
export async function submitWinnerPrizeClaim(args: {
  campaign: RaffleCampaign
  userId: string
  fullName: string
  iin: string
  now?: Date
}): Promise<
  | { ok: true; status: 'verified' }
  | { ok: false; reason: 'not_winner' | 'already_submitted' | 'deadline_expired' | 'invalid_name' | 'invalid_iin' | 'underage'; message: string }
> {
  const admin = createSupabaseAdminClient()
  const now = args.now ?? new Date()

  const { data: winner } = await admin
    .from('raffle_winners')
    .select(
      'id, participant_id, status, claim_deadline_at, claim_submitted_at',
    )
    .eq('campaign_id', args.campaign.id)
    .eq('user_id', args.userId)
    .neq('status', 'disqualified')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle<{
      id: string
      participant_id: string
      status: string
      claim_deadline_at: string | null
      claim_submitted_at: string | null
    }>()

  if (!winner) {
    return { ok: false, reason: 'not_winner', message: 'Данные для получения приза запрашиваются только у победителей.' }
  }
  if (winner.claim_submitted_at) {
    return { ok: false, reason: 'already_submitted', message: 'Данные для получения приза уже отправлены.' }
  }
  if (isWinnerClaimExpired(winner, now)) {
    return { ok: false, reason: 'deadline_expired', message: 'Срок заполнения данных для получения приза истёк.' }
  }

  const evaluation = evaluateWinnerClaim({
    fullName: args.fullName,
    iin: args.iin,
    minAge: args.campaign.config.min_age,
    now,
  })

  if (evaluation.outcome === 'invalid') {
    return { ok: false, reason: evaluation.reason, message: evaluation.details }
  }

  if (evaluation.outcome === 'underage') {
    // Автоматически снимаем участника с причиной underage и заменяем победителя по 9.6.
    await adminDisqualifyOrRestoreParticipant({
      campaign: args.campaign,
      participantId: winner.participant_id,
      disqualify: true,
      reasonCode: 'underage',
      comment: `По ИИН возраст на дату проверки — ${evaluation.ageYears} (требуется ${args.campaign.config.min_age}+)`,
      actorUserId: null,
    })

    try {
      await replaceDisqualifiedWinner({
        campaign: args.campaign,
        winnerId: winner.id,
        note: `Автоснятие по причине underage (${evaluation.ageYears} < ${args.campaign.config.min_age})`,
        actorUserId: null,
      })
    } catch (err) {
      logServerError('raffle:replaceUnderageWinner', err)
    }

    return {
      ok: false,
      reason: 'underage',
      message: `Участие в акции доступно с ${args.campaign.config.min_age} лет. По данным ИИН вы не соответствуете возрастному ограничению.`,
    }
  }

  const nowIso = now.toISOString()
  const { error } = await admin
    .from('raffle_winners')
    .update({
      claim_full_name: evaluation.fullName,
      claim_iin_encrypted: evaluation.iinEncrypted,
      claim_birth_date: evaluation.birthDate,
      claim_submitted_at: nowIso,
      status: 'verified',
      updated_at: nowIso,
    })
    .eq('id', winner.id)

  if (error) {
    throw new Error(`Не удалось сохранить данные победителя: ${error.message}`)
  }

  return { ok: true, status: 'verified' }
}

/**
 * Автоматическая замена победителей, которые не заполнили данные за prize_claim_days дней.
 */
export async function expireUnclaimedWinnersForCampaign(
  campaign: RaffleCampaign,
  now: Date = new Date(),
  actorUserId: string | null = null,
): Promise<{ replaced: number }> {
  const admin = createSupabaseAdminClient()
  const { data: pendingWinners } = await admin
    .from('raffle_winners')
    .select('id, status, claim_submitted_at, claim_deadline_at')
    .eq('campaign_id', campaign.id)
    .eq('status', 'pending_verification')
    .is('claim_submitted_at', null)

  let replaced = 0
  for (const w of (pendingWinners ?? []) as Array<{
    id: string
    status: string
    claim_submitted_at: string | null
    claim_deadline_at: string | null
  }>) {
    if (!isWinnerClaimExpired(w, now)) continue
    try {
      await replaceDisqualifiedWinner({
        campaign,
        winnerId: w.id,
        note: `Истёк срок заполнения данных (${campaign.config.prize_claim_days} дн.)`,
        actorUserId,
      })
      replaced += 1
    } catch (err) {
      logServerError('raffle:expireUnclaimedWinner', err)
    }
  }
  return { replaced }
}

/**
 * Просмотр расшифрованного ИИН победителя — строго для роли finance с обязательной записью в аудит.
 */
export async function viewWinnerIinForFinance(args: {
  campaignId: string
  winnerId: string
  actorUserId: string
  reason?: string | null
}): Promise<{ fullName: string | null; iin: string; birthDate: string | null }> {
  const admin = createSupabaseAdminClient()
  const { data: winner } = await admin
    .from('raffle_winners')
    .select('id, campaign_id, claim_full_name, claim_iin_encrypted, claim_birth_date')
    .eq('id', args.winnerId)
    .eq('campaign_id', args.campaignId)
    .maybeSingle<{
      id: string
      campaign_id: string
      claim_full_name: string | null
      claim_iin_encrypted: string | null
      claim_birth_date: string | null
    }>()

  if (!winner || !winner.claim_iin_encrypted) {
    throw new Error('ИИН победителя ещё не заполнен.')
  }

  const iin = decryptIin(winner.claim_iin_encrypted)

  await recordRaffleAudit({
    campaignId: args.campaignId,
    actorUserId: args.actorUserId,
    action: 'iin_viewed',
    targetType: 'winner',
    targetId: winner.id,
    reason: args.reason?.trim() || 'Просмотр ИИН в разделе финансов',
  })

  return {
    fullName: winner.claim_full_name,
    iin,
    birthDate: winner.claim_birth_date,
  }
}

/**
 * Выгрузка CSV для бухгалтерии (только роль finance):
 * ФИО, ИИН, приз, стоимость (value_kzt), дата вручения.
 * Налоги не рассчитываются. Каждый просмотр ИИН фиксируется в журнале аудита.
 */
export async function buildAccountingCsvForFinance(args: {
  campaignId: string
  actorUserId: string
}): Promise<{ csv: string; count: number }> {
  const admin = createSupabaseAdminClient()
  const { data: winners } = await admin
    .from('raffle_winners')
    .select(
      'id, prize_name, prize_value_kzt, status, claim_full_name, claim_iin_encrypted, awarded_at',
    )
    .eq('campaign_id', args.campaignId)
    .in('status', ['verified', 'awarded'])
    .order('created_at', { ascending: true })

  const rows = (winners ?? []) as Array<{
    id: string
    prize_name: string | null
    prize_value_kzt: number
    status: string
    claim_full_name: string | null
    claim_iin_encrypted: string | null
    awarded_at: string | null
  }>

  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const lines = ['ФИО,ИИН,Приз,Стоимость (KZT),Дата вручения']
  const viewedWinnerIds: string[] = []

  for (const w of rows) {
    let iinPlain = ''
    if (w.claim_iin_encrypted) {
      iinPlain = decryptIin(w.claim_iin_encrypted)
      viewedWinnerIds.push(w.id)
    }
    const awardedDate = w.awarded_at ? w.awarded_at.slice(0, 10) : ''
    lines.push(
      [
        esc(w.claim_full_name ?? ''),
        esc(iinPlain),
        esc(w.prize_name ?? ''),
        esc(w.prize_value_kzt ?? 0),
        esc(awardedDate),
      ].join(','),
    )
  }

  await recordRaffleAudit({
    campaignId: args.campaignId,
    actorUserId: args.actorUserId,
    action: 'accounting_csv_exported',
    targetType: 'campaign',
    targetId: args.campaignId,
    reason: `Выгрузка CSV для бухгалтерии (${rows.length} строк, расшифровано ИИН: ${viewedWinnerIds.length})`,
    meta: { winner_ids: viewedWinnerIds },
  })

  for (const winnerId of viewedWinnerIds) {
    await recordRaffleAudit({
      campaignId: args.campaignId,
      actorUserId: args.actorUserId,
      action: 'iin_viewed',
      targetType: 'winner',
      targetId: winnerId,
      reason: 'Просмотр ИИН при выгрузке CSV для бухгалтерии',
    })
  }

  return { csv: `\uFEFF${lines.join('\n')}\n`, count: rows.length }
}

/**
 * Публикация итогов акции и отправка финальных пушей участникам и победителям.
 */
export async function publishDrawResults(campaign: RaffleCampaign) {
  const admin = createSupabaseAdminClient()
  const { data: draw } = await admin
    .from('raffle_draws')
    .select('id, published_at')
    .eq('campaign_id', campaign.id)
    .maybeSingle<{ id: string; published_at: string | null }>()

  if (!draw) throw new Error('Розыгрыш призов не найден.')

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
      .in('status', ['pending_verification', 'verified', 'awarded']),
  ])

  await pushDrawResults({
    campaignSlug: campaign.slug,
    participantUserIds: (participants ?? []).map((p: { user_id: string }) => p.user_id),
    winnerUserIds: (winners ?? []).map((w: { user_id: string }) => w.user_id),
    claimDays: campaign.config.prize_claim_days,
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
      'id, participant_id, prize_type, prize_name, rank, draw_index, points, status, raffle_participants(participant_number, publicity_consent, profiles(display_name))',
    )
    .eq('draw_id', draw.id)
    .in('status', ['verified', 'awarded'])
    .order('prize_type', { ascending: false })
    .order('rank', { ascending: true })
    .order('draw_index', { ascending: true })

  type WinnerJoin = {
    id: string
    participant_id: string
    prize_type: 'top' | 'random'
    prize_name: string | null
    rank: number | null
    draw_index: number | null
    points: number
    status: string
    raffle_participants:
      | {
          participant_number: number
          publicity_consent: boolean | null
          profiles: { display_name: string | null } | Array<{ display_name: string | null }> | null
        }
      | Array<{
          participant_number: number
          publicity_consent: boolean | null
          profiles: { display_name: string | null } | Array<{ display_name: string | null }> | null
        }>
      | null
  }

  const mappedWinners = ((winners ?? []) as WinnerJoin[]).map((w) => {
    const part = Array.isArray(w.raffle_participants)
      ? w.raffle_participants[0]
      : w.raffle_participants
    const prof = part ? (Array.isArray(part.profiles) ? part.profiles[0] : part.profiles) : null
    return {
      id: w.id,
      participant_id: w.participant_id,
      prize_type: w.prize_type,
      prize_name: w.prize_name,
      rank: w.rank,
      draw_index: w.draw_index,
      points: w.points,
      status: w.status,
      display_name: maskParticipantName(
        prof?.display_name,
        Number(part?.participant_number ?? 0),
        Boolean(part?.publicity_consent),
      ),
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
 * 1) Одноразовый пуш участникам с прокрутами, но без обязательных согласий.
 * 2) Напоминание за reminder_before_deadline_hours до spin_deadline_at.
 * 3) Автопрокрут и закрытие кампании после spin_deadline_at.
 * 4) Автозамена победителей, не заполнивших данные за prize_claim_days дней.
 */
export async function runRaffleCronTick(now = new Date()) {
  const admin = createSupabaseAdminClient()
  const store = new SupabaseRaffleStore(admin)

  const [{ data: activeRows }, { data: drawnRows }] = await Promise.all([
    admin.from('raffle_campaigns').select('*').eq('status', 'active').returns<RaffleCampaignRow[]>(),
    admin.from('raffle_campaigns').select('*').eq('status', 'drawn').returns<RaffleCampaignRow[]>(),
  ])

  const summary = {
    campaignsChecked: (activeRows ?? []).length,
    unacceptedPushes: 0,
    deadlinePushes: 0,
    campaignsClosed: 0,
    autoSpinsDone: 0,
    expiredWinnersReplaced: 0,
  }

  for (const row of activeRows ?? []) {
    const campaign = hydrateCampaign(row)
    const deadline = new Date(campaign.spin_deadline_at)

    if (now >= deadline) {
      const res = await closeCampaignAndAutoSpin(store, campaign, now)
      summary.campaignsClosed += 1
      summary.autoSpinsDone += res.autoSpinsDone
      continue
    }

    const { data: unaccepted } = await admin
      .from('raffle_participants')
      .select('id, user_id')
      .eq('campaign_id', campaign.id)
      .eq('status', 'active')
      .or('rules_accepted_at.is.null,age_confirmed_at.is.null')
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

    const hoursLeft = (deadline.getTime() - now.getTime()) / (1000 * 60 * 60)
    if (hoursLeft <= campaign.config.reminder_before_deadline_hours && hoursLeft > 0) {
      const { data: accepted } = await admin
        .from('raffle_participants')
        .select('id, user_id')
        .eq('campaign_id', campaign.id)
        .eq('status', 'active')
        .not('rules_accepted_at', 'is', null)
        .not('age_confirmed_at', 'is', null)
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

  for (const row of drawnRows ?? []) {
    const campaign = hydrateCampaign(row)
    const exp = await expireUnclaimedWinnersForCampaign(campaign, now, null)
    summary.expiredWinnersReplaced += exp.replaced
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
