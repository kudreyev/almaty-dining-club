import type { RaffleCampaign } from './config'
import { computeVenueDay } from './venue-day'
import { pickWheelSector } from './wheel'
import { normalizePhoneDigits } from './format'
import { encryptIin, validateKazakhstanIin } from './iin'
import type { DisqualifyReasonCode } from './reasons'

/**
 * Типы записей, которыми оперирует движок акции.
 * Реализован поверх абстрактного RaffleStore, чтобы 100% правил (раздел 6 и 14)
 * покрывались детерминированными юнит/интеграционными тестами и работали с Supabase.
 */

export type UserEligibilityProfile = {
  id: string
  phone: string | null
  role: string | null
  is_finance?: boolean | null
  user_kind: string | null
  display_name: string | null
  referral_code: string | null
  device_id: string | null
}

export type ParticipantRecord = {
  id: string
  campaign_id: string
  user_id: string
  participant_number: number
  first_action_at: string
  rules_version: string | null
  rules_accepted_at: string | null
  age_confirmed_at: string | null
  publicity_consent: boolean
  publicity_consent_at: string | null
  rules_notice_seen_version: string | null
  status: 'active' | 'disqualified'
  disqualify_reason_code: DisqualifyReasonCode | null
  status_reason: string | null
  disqualified_at: string | null
}

export type VisitRecord = {
  id: string
  campaign_id: string
  user_id: string
  restaurant_id: string
  staff_user_id: string | null
  redemption_id: string | null
  confirmed_at: string
  venue_day: string
  is_first_at_venue: boolean
  spins_awarded: number
  status: 'counted' | 'rejected_cooldown' | 'rejected_ineligible' | 'annulled'
  annul_reason: string | null
}

export type ReferralRecord = {
  id: string
  campaign_id: string
  referrer_user_id: string
  referee_user_id: string
  registered_at: string
  qualified_at: string | null
  qualifying_visit_id: string | null
  status: 'pending' | 'qualified' | 'rejected'
  reject_reason: string | null
  referrer_rewarded: boolean
  device_id: string | null
}

export type ReviewRecord = {
  id: string
  user_id: string
  restaurant_id: string
  campaign_id: string | null
  rating: number
  body: string
  photo_urls: string[]
  moderation_status: 'pending' | 'approved' | 'rejected' | 'deleted'
  moderation_reason: string | null
  created_at: string
}

export type ReviewRewardRecord = {
  id: string
  campaign_id: string
  user_id: string
  restaurant_id: string
  review_id: string
  status: 'rewarded' | 'revoked'
}

export type SpinRecord = {
  id: string
  campaign_id: string
  user_id: string
  source_type: 'visit' | 'referral' | 'review'
  source_id: string
  granted_at: string
  status: 'available' | 'spun' | 'revoked'
  sector_index: number | null
  points: number | null
  spun_at: string | null
  is_auto: boolean
  idempotency_key: string | null
}

export type VisitConfirmationOutcome =
  | null
  | {
      campaignId: string
      campaignSlug: string
      status: 'counted'
      spinsAwarded: number
      isFirstAtVenue: boolean
      visitId: string
      referralQualified?: {
        referrerUserId: string
        referrerRewarded: boolean
        spins: number
      }
    }
  | {
      campaignId: string
      campaignSlug: string
      status: 'cooldown' | 'ineligible'
      spinsAwarded: 0
    }

export type SpinExecutionOutcome =
  | {
      ok: true
      idempotent: boolean
      spinId: string
      sectorIndex: number
      pointsWon: number
      pointsTotal: number
      spinsAvailable: number
    }
  | {
      ok: false
      reason: 'rules_not_accepted' | 'disqualified' | 'deadline_passed' | 'no_spins' | 'ineligible'
    }

export type ReviewSubmitOutcome =
  | { ok: true; reviewId: string; rewarded: true; spinsAwarded: number }
  | {
      ok: false
      reason:
        | 'no_visit'
        | 'too_short'
        | 'no_photos'
        | 'already_rewarded'
        | 'deadline_passed'
        | 'ineligible'
        | 'invalid_rating'
    }

export type AcceptConsentsInput = {
  campaignId: string
  userId: string
  acceptedAt: string
  rulesVersion: string
  ageConfirmed: boolean
  rulesAccepted: boolean
  publicityConsent: boolean
  displayName?: string | null
}

export interface RaffleStore {
  findActiveCampaignsForVenue(restaurantId: string, at: Date): Promise<RaffleCampaign[]>
  getCampaignById(campaignId: string): Promise<RaffleCampaign | null>
  getUserProfile(userId: string): Promise<UserEligibilityProfile | null>
  findUserByReferralCode(code: string): Promise<UserEligibilityProfile | null>
  isPhoneExcluded(campaignId: string, normalizedPhoneDigits: string): Promise<boolean>
  getParticipant(campaignId: string, userId: string): Promise<ParticipantRecord | null>
  ensureParticipant(
    campaignId: string,
    userId: string,
    firstActionAt: string,
  ): Promise<ParticipantRecord>
  acceptRules(input: AcceptConsentsInput): Promise<ParticipantRecord>
  setPublicityConsent(
    campaignId: string,
    userId: string,
    consent: boolean,
    at: string,
  ): Promise<ParticipantRecord | null>
  markRulesNoticeSeen(
    campaignId: string,
    userId: string,
    rulesVersion: string,
  ): Promise<void>
  disqualifyParticipant(args: {
    campaignId: string
    userId: string
    reasonCode: DisqualifyReasonCode
    comment: string | null
    at: string
  }): Promise<ParticipantRecord | null>
  restoreParticipant(campaignId: string, userId: string): Promise<ParticipantRecord | null>

  hasCountedVisit(
    campaignId: string,
    userId: string,
    restaurantId: string,
    venueDay?: string,
  ): Promise<boolean>
  /**
   * Вставка визита. При status='counted' обязана соблюдать уникальность
   * (campaign_id, user_id, restaurant_id, venue_day); при конфликте возвращает { conflict: true }.
   */
  insertVisit(
    visit: Omit<VisitRecord, 'id' | 'annul_reason'>,
  ): Promise<{ visit: VisitRecord; conflict?: false } | { conflict: true }>
  getVisitById(visitId: string): Promise<VisitRecord | null>
  markVisitAnnulled(visitId: string, reason: string, at: string): Promise<void>

  grantSpins(args: {
    campaignId: string
    userId: string
    sourceType: 'visit' | 'referral' | 'review'
    sourceId: string
    count: number
    grantedAt: string
  }): Promise<SpinRecord[]>
  revokeSpinsBySource(
    campaignId: string,
    sourceType: 'visit' | 'referral' | 'review',
    sourceId: string,
    revokedAt: string,
  ): Promise<number>
  executeSpinAtomic(args: {
    campaignId: string
    userId: string
    idempotencyKey: string | null
    sectorIndex: number
    points: number
    spinDeadlineAt: string
    isAuto: boolean
    now: Date
  }): Promise<SpinExecutionOutcome>

  getReferralByReferee(campaignId: string, refereeUserId: string): Promise<ReferralRecord | null>
  getReferralByQualifyingVisit(visitId: string): Promise<ReferralRecord | null>
  insertReferral(referral: Omit<ReferralRecord, 'id'>): Promise<ReferralRecord>
  countRewardedReferrals(campaignId: string, referrerUserId: string): Promise<number>
  updateReferral(
    referralId: string,
    patch: Partial<
      Pick<
        ReferralRecord,
        'status' | 'qualified_at' | 'qualifying_visit_id' | 'referrer_rewarded' | 'reject_reason'
      >
    >,
  ): Promise<void>

  hasActiveReviewReward(
    campaignId: string,
    userId: string,
    restaurantId: string,
  ): Promise<boolean>
  insertReview(
    review: Omit<ReviewRecord, 'id' | 'created_at' | 'moderation_reason'>,
  ): Promise<ReviewRecord>
  getReviewById(reviewId: string): Promise<ReviewRecord | null>
  updateReviewModeration(
    reviewId: string,
    status: 'approved' | 'rejected' | 'deleted',
    reason: string | null,
    moderatorUserId: string | null,
    at: string,
  ): Promise<void>
  insertReviewReward(
    reward: Omit<ReviewRewardRecord, 'id'>,
  ): Promise<{ reward: ReviewRewardRecord; conflict?: false } | { conflict: true }>
  getReviewRewardByReviewId(reviewId: string): Promise<ReviewRewardRecord | null>
  revokeReviewReward(rewardId: string, at: string): Promise<void>

  listAutoSpinCandidates(
    campaignId: string,
  ): Promise<Array<{ userId: string; availableCount: number }>>
  setCampaignStatus(campaignId: string, status: RaffleCampaign['status']): Promise<void>

  upsertFlag(args: {
    campaignId: string
    type: 'same_pair_days' | 'staff_hourly' | 'referrals_same_device'
    dedupeKey: string
    userId?: string | null
    staffUserId?: string | null
    details: Record<string, unknown>
  }): Promise<void>
  countDistinctVisitDaysForPair(
    campaignId: string,
    staffUserId: string,
    userId: string,
  ): Promise<number>
  countStaffVisitsSince(
    campaignId: string,
    staffUserId: string,
    sinceIso: string,
  ): Promise<number>
  countReferralsByDeviceForReferrer(
    campaignId: string,
    referrerUserId: string,
    deviceId: string,
  ): Promise<number>
}

export function hasMandatoryConsents(participant: ParticipantRecord | null | undefined): boolean {
  return Boolean(participant?.rules_accepted_at && participant?.age_confirmed_at)
}

export async function isUserIneligibleForCampaign(
  store: RaffleStore,
  campaignId: string,
  user: UserEligibilityProfile | null,
): Promise<boolean> {
  if (!user) return true
  if (!user.phone || !user.phone.trim()) return true
  if (user.role === 'admin' || user.role === 'finance' || user.is_finance) return true
  if (user.user_kind && user.user_kind !== 'customer') return true

  const phoneDigits = normalizePhoneDigits(user.phone)
  if (phoneDigits && (await store.isPhoneExcluded(campaignId, phoneDigits))) {
    return true
  }

  const participant = await store.getParticipant(campaignId, user.id)
  if (participant && participant.status === 'disqualified') {
    return true
  }
  return false
}

/**
 * 9.1 Обработка подтверждения QR/кода персоналом.
 * Возвращает статус для показа персоналу, не ломает основной флоу.
 */
export async function processQrVisitConfirmation(
  store: RaffleStore,
  args: {
    userId: string
    restaurantId: string
    staffUserId: string | null
    redemptionId: string | null
    confirmedAt: Date
  },
): Promise<VisitConfirmationOutcome> {
  const campaigns = await store.findActiveCampaignsForVenue(args.restaurantId, args.confirmedAt)
  if (campaigns.length === 0) return null

  const campaign = campaigns[0]
  const startsAt = new Date(campaign.starts_at)
  const endsAt = new Date(campaign.ends_at)
  if (args.confirmedAt < startsAt || args.confirmedAt > endsAt) {
    return null
  }

  const confirmedIso = args.confirmedAt.toISOString()
  const venueDay = computeVenueDay(
    args.confirmedAt,
    campaign.config.timezone,
    campaign.config.day_boundary_hour,
  )

  const user = await store.getUserProfile(args.userId)
  if (await isUserIneligibleForCampaign(store, campaign.id, user)) {
    await store.insertVisit({
      campaign_id: campaign.id,
      user_id: args.userId,
      restaurant_id: args.restaurantId,
      staff_user_id: args.staffUserId,
      redemption_id: args.redemptionId,
      confirmed_at: confirmedIso,
      venue_day: venueDay,
      is_first_at_venue: false,
      spins_awarded: 0,
      status: 'rejected_ineligible',
    })
    return {
      campaignId: campaign.id,
      campaignSlug: campaign.slug,
      status: 'ineligible',
      spinsAwarded: 0,
    }
  }

  const alreadyToday = await store.hasCountedVisit(
    campaign.id,
    args.userId,
    args.restaurantId,
    venueDay,
  )
  if (alreadyToday) {
    await store.insertVisit({
      campaign_id: campaign.id,
      user_id: args.userId,
      restaurant_id: args.restaurantId,
      staff_user_id: args.staffUserId,
      redemption_id: args.redemptionId,
      confirmed_at: confirmedIso,
      venue_day: venueDay,
      is_first_at_venue: false,
      spins_awarded: 0,
      status: 'rejected_cooldown',
    })
    return {
      campaignId: campaign.id,
      campaignSlug: campaign.slug,
      status: 'cooldown',
      spinsAwarded: 0,
    }
  }

  const hadPrevious = await store.hasCountedVisit(campaign.id, args.userId, args.restaurantId)
  const isFirstAtVenue = !hadPrevious
  const spinsToGrant = isFirstAtVenue
    ? campaign.config.spins_first_visit
    : campaign.config.spins_repeat_visit

  const insertResult = await store.insertVisit({
    campaign_id: campaign.id,
    user_id: args.userId,
    restaurant_id: args.restaurantId,
    staff_user_id: args.staffUserId,
    redemption_id: args.redemptionId,
    confirmed_at: confirmedIso,
    venue_day: venueDay,
    is_first_at_venue: isFirstAtVenue,
    spins_awarded: spinsToGrant,
    status: 'counted',
  })

  if (insertResult.conflict) {
    await store.insertVisit({
      campaign_id: campaign.id,
      user_id: args.userId,
      restaurant_id: args.restaurantId,
      staff_user_id: args.staffUserId,
      redemption_id: null,
      confirmed_at: confirmedIso,
      venue_day: venueDay,
      is_first_at_venue: false,
      spins_awarded: 0,
      status: 'rejected_cooldown',
    })
    return {
      campaignId: campaign.id,
      campaignSlug: campaign.slug,
      status: 'cooldown',
      spinsAwarded: 0,
    }
  }

  const visit = insertResult.visit
  await store.ensureParticipant(campaign.id, args.userId, confirmedIso)

  if (spinsToGrant > 0) {
    await store.grantSpins({
      campaignId: campaign.id,
      userId: args.userId,
      sourceType: 'visit',
      sourceId: visit.id,
      count: spinsToGrant,
      grantedAt: confirmedIso,
    })
  }

  const referralQualified = await maybeQualifyReferral(store, campaign, args.userId, visit)

  if (args.staffUserId) {
    await checkStaffVisitFlags(store, campaign, args.staffUserId, args.userId, args.confirmedAt)
  }

  return {
    campaignId: campaign.id,
    campaignSlug: campaign.slug,
    status: 'counted',
    spinsAwarded: spinsToGrant,
    isFirstAtVenue,
    visitId: visit.id,
    referralQualified,
  }
}

async function checkStaffVisitFlags(
  store: RaffleStore,
  campaign: RaffleCampaign,
  staffUserId: string,
  userId: string,
  at: Date,
) {
  const pairDays = await store.countDistinctVisitDaysForPair(campaign.id, staffUserId, userId)
  if (pairDays >= campaign.config.flag_same_pair_days) {
    await store.upsertFlag({
      campaignId: campaign.id,
      type: 'same_pair_days',
      dedupeKey: `${staffUserId}:${userId}`,
      userId,
      staffUserId,
      details: { distinct_days: pairDays, threshold: campaign.config.flag_same_pair_days },
    })
  }

  const hourAgoIso = new Date(at.getTime() - 60 * 60 * 1000).toISOString()
  const hourlyCount = await store.countStaffVisitsSince(campaign.id, staffUserId, hourAgoIso)
  if (hourlyCount > campaign.config.flag_staff_hourly) {
    const hourBucket = at.toISOString().slice(0, 13)
    await store.upsertFlag({
      campaignId: campaign.id,
      type: 'staff_hourly',
      dedupeKey: `${staffUserId}:${hourBucket}`,
      staffUserId,
      details: { visits_last_hour: hourlyCount, threshold: campaign.config.flag_staff_hourly },
    })
  }
}

/**
 * 9.2 Регистрация друга по реферальной ссылке в период кампании.
 */
export async function registerCampaignReferral(
  store: RaffleStore,
  args: {
    campaign: RaffleCampaign
    refereeUserId: string
    referralCode: string
    isNewUser: boolean
    deviceId?: string | null
    registeredAt: Date
  },
): Promise<{ status: 'pending' | 'rejected' | 'ignored'; reason?: string; referralId?: string }> {
  const { campaign } = args
  if (campaign.status !== 'active') return { status: 'ignored', reason: 'campaign_inactive' }
  if (
    args.registeredAt < new Date(campaign.starts_at) ||
    args.registeredAt > new Date(campaign.ends_at)
  ) {
    return { status: 'ignored', reason: 'outside_campaign_dates' }
  }

  if (!args.isNewUser) {
    return { status: 'rejected', reason: 'existing_user' }
  }

  const existing = await store.getReferralByReferee(campaign.id, args.refereeUserId)
  if (existing) {
    return { status: 'ignored', reason: 'already_referred' }
  }

  const referrer = await store.findUserByReferralCode(args.referralCode.trim())
  if (!referrer) {
    return { status: 'rejected', reason: 'invalid_code' }
  }

  const referee = await store.getUserProfile(args.refereeUserId)
  let rejectReason: string | null = null

  if (referrer.id === args.refereeUserId) {
    rejectReason = 'self_referral'
  } else if (await isUserIneligibleForCampaign(store, campaign.id, referee)) {
    rejectReason = 'excluded_phone'
  } else if (await isUserIneligibleForCampaign(store, campaign.id, referrer)) {
    rejectReason = 'referrer_ineligible'
  } else if (args.deviceId && referrer.device_id && args.deviceId === referrer.device_id) {
    rejectReason = 'same_device'
  }

  const rec = await store.insertReferral({
    campaign_id: campaign.id,
    referrer_user_id: referrer.id,
    referee_user_id: args.refereeUserId,
    registered_at: args.registeredAt.toISOString(),
    qualified_at: null,
    qualifying_visit_id: null,
    status: rejectReason ? 'rejected' : 'pending',
    reject_reason: rejectReason,
    referrer_rewarded: false,
    device_id: args.deviceId ?? null,
  })

  if (!rejectReason && args.deviceId) {
    const sameDeviceCount = await store.countReferralsByDeviceForReferrer(
      campaign.id,
      referrer.id,
      args.deviceId,
    )
    if (sameDeviceCount >= campaign.config.flag_referrals_same_device) {
      await store.upsertFlag({
        campaignId: campaign.id,
        type: 'referrals_same_device',
        dedupeKey: `${referrer.id}:${args.deviceId}`,
        userId: referrer.id,
        details: {
          device_id: args.deviceId,
          referrals_count: sameDeviceCount,
          threshold: campaign.config.flag_referrals_same_device,
        },
      })
    }
  }

  return rejectReason
    ? { status: 'rejected', reason: rejectReason, referralId: rec.id }
    : { status: 'pending', referralId: rec.id }
}

/**
 * 9.2 Квалификация приглашения по первому засчитанному визиту друга.
 */
export async function maybeQualifyReferral(
  store: RaffleStore,
  campaign: RaffleCampaign,
  refereeUserId: string,
  visit: VisitRecord,
): Promise<{ referrerUserId: string; referrerRewarded: boolean; spins: number } | undefined> {
  const ref = await store.getReferralByReferee(campaign.id, refereeUserId)
  if (!ref || ref.status !== 'pending') return undefined

  const referrerProfile = await store.getUserProfile(ref.referrer_user_id)
  const referrerIneligible = await isUserIneligibleForCampaign(store, campaign.id, referrerProfile)

  const rewardedCount = await store.countRewardedReferrals(campaign.id, ref.referrer_user_id)
  const canRewardReferrer =
    !referrerIneligible && rewardedCount < campaign.config.referral_max_rewarded

  const nowIso = visit.confirmed_at
  const spins = campaign.config.referral_spins

  await store.updateReferral(ref.id, {
    status: 'qualified',
    qualified_at: nowIso,
    qualifying_visit_id: visit.id,
    referrer_rewarded: canRewardReferrer,
  })

  if (spins > 0) {
    await store.grantSpins({
      campaignId: campaign.id,
      userId: refereeUserId,
      sourceType: 'referral',
      sourceId: ref.id,
      count: spins,
      grantedAt: nowIso,
    })

    if (canRewardReferrer) {
      await store.ensureParticipant(campaign.id, ref.referrer_user_id, nowIso)
      await store.grantSpins({
        campaignId: campaign.id,
        userId: ref.referrer_user_id,
        sourceType: 'referral',
        sourceId: ref.id,
        count: spins,
        grantedAt: nowIso,
      })
    }
  }

  return {
    referrerUserId: ref.referrer_user_id,
    referrerRewarded: canRewardReferrer,
    spins,
  }
}

/**
 * 9.3 Создание отзыва с фото и мгновенное начисление награды при выполнении правил.
 */
export async function submitCampaignReview(
  store: RaffleStore,
  args: {
    campaign: RaffleCampaign
    userId: string
    restaurantId: string
    rating: number
    body: string
    photoUrls: string[]
    now: Date
  },
): Promise<ReviewSubmitOutcome> {
  const { campaign } = args
  if (!Number.isInteger(args.rating) || args.rating < 1 || args.rating > 5) {
    return { ok: false, reason: 'invalid_rating' }
  }

  if (args.now > new Date(campaign.spin_deadline_at)) {
    return { ok: false, reason: 'deadline_passed' }
  }

  const user = await store.getUserProfile(args.userId)
  if (await isUserIneligibleForCampaign(store, campaign.id, user)) {
    return { ok: false, reason: 'ineligible' }
  }

  const trimmedBody = args.body.trim()
  if (trimmedBody.length < campaign.config.review_min_text_length) {
    return { ok: false, reason: 'too_short' }
  }

  const cleanPhotos = args.photoUrls.map((u) => u.trim()).filter(Boolean)
  if (cleanPhotos.length < campaign.config.review_min_photos) {
    return { ok: false, reason: 'no_photos' }
  }

  const hasVisit = await store.hasCountedVisit(campaign.id, args.userId, args.restaurantId)
  if (!hasVisit) {
    return { ok: false, reason: 'no_visit' }
  }

  const alreadyRewarded = await store.hasActiveReviewReward(
    campaign.id,
    args.userId,
    args.restaurantId,
  )
  if (alreadyRewarded) {
    return { ok: false, reason: 'already_rewarded' }
  }

  const review = await store.insertReview({
    user_id: args.userId,
    restaurant_id: args.restaurantId,
    campaign_id: campaign.id,
    rating: args.rating,
    body: trimmedBody,
    photo_urls: cleanPhotos,
    moderation_status: 'pending',
  })

  const rewardInsert = await store.insertReviewReward({
    campaign_id: campaign.id,
    user_id: args.userId,
    restaurant_id: args.restaurantId,
    review_id: review.id,
    status: 'rewarded',
  })

  if (rewardInsert.conflict) {
    return { ok: false, reason: 'already_rewarded' }
  }

  const nowIso = args.now.toISOString()
  await store.ensureParticipant(campaign.id, args.userId, nowIso)
  const spins = campaign.config.review_spins
  if (spins > 0) {
    await store.grantSpins({
      campaignId: campaign.id,
      userId: args.userId,
      sourceType: 'review',
      sourceId: review.id,
      count: spins,
      grantedAt: nowIso,
    })
  }

  return { ok: true, reviewId: review.id, rewarded: true, spinsAwarded: spins }
}

/**
 * 6.6 Отзыв награды при отклонении отзыва модератором или удалении автором.
 */
export async function revokeReviewAndReward(
  store: RaffleStore,
  args: {
    reviewId: string
    newStatus: 'rejected' | 'deleted'
    reason: string | null
    moderatorUserId: string | null
    now: Date
  },
): Promise<{ revokedSpins: number; campaignId: string | null; userId: string | null }> {
  const review = await store.getReviewById(args.reviewId)
  if (!review) return { revokedSpins: 0, campaignId: null, userId: null }

  const nowIso = args.now.toISOString()
  await store.updateReviewModeration(
    review.id,
    args.newStatus,
    args.reason,
    args.moderatorUserId,
    nowIso,
  )

  const reward = await store.getReviewRewardByReviewId(review.id)
  if (!reward || reward.status === 'revoked') {
    return { revokedSpins: 0, campaignId: review.campaign_id, userId: review.user_id }
  }

  await store.revokeReviewReward(reward.id, nowIso)
  const revokedSpins = await store.revokeSpinsBySource(
    reward.campaign_id,
    'review',
    review.id,
    nowIso,
  )

  return { revokedSpins, campaignId: reward.campaign_id, userId: review.user_id }
}

/**
 * 6.6 Аннулирование визита админом:
 * - прокруты за визит отзываются (включая уже прокрученные — их баллы перестают учитываться);
 * - если этим визитом друг квалифицировал приглашение, реферальные прокруты отзываются у обоих,
 *   а приглашение возвращается в pending и может квалифицироваться следующим визитом.
 */
export async function annulCampaignVisit(
  store: RaffleStore,
  args: {
    visitId: string
    reason: string
    now: Date
  },
): Promise<{ visitSpinsRevoked: number; referralSpinsRevoked: number; referralReset: boolean }> {
  const visit = await store.getVisitById(args.visitId)
  if (!visit || visit.status === 'annulled') {
    return { visitSpinsRevoked: 0, referralSpinsRevoked: 0, referralReset: false }
  }

  const nowIso = args.now.toISOString()
  await store.markVisitAnnulled(visit.id, args.reason, nowIso)
  const visitSpinsRevoked = await store.revokeSpinsBySource(
    visit.campaign_id,
    'visit',
    visit.id,
    nowIso,
  )

  let referralSpinsRevoked = 0
  let referralReset = false
  const ref = await store.getReferralByQualifyingVisit(visit.id)
  if (ref && ref.status === 'qualified') {
    referralSpinsRevoked = await store.revokeSpinsBySource(
      ref.campaign_id,
      'referral',
      ref.id,
      nowIso,
    )
    await store.updateReferral(ref.id, {
      status: 'pending',
      qualified_at: null,
      qualifying_visit_id: null,
      referrer_rewarded: false,
    })
    referralReset = true
  }

  return { visitSpinsRevoked, referralSpinsRevoked, referralReset }
}

/**
 * 9.4 Серверный прокрут колеса (идемпотентный по Idempotency-Key).
 */
export async function performCampaignSpin(
  store: RaffleStore,
  args: {
    campaign: RaffleCampaign
    userId: string
    idempotencyKey: string | null
    now: Date
    isAuto?: boolean
    rng?: (maxExclusive: number) => number
  },
): Promise<SpinExecutionOutcome> {
  const user = await store.getUserProfile(args.userId)
  if (await isUserIneligibleForCampaign(store, args.campaign.id, user)) {
    return { ok: false, reason: 'ineligible' }
  }

  const outcome = pickWheelSector(args.campaign.config.wheel_sectors, args.rng)
  return store.executeSpinAtomic({
    campaignId: args.campaign.id,
    userId: args.userId,
    idempotencyKey: args.idempotencyKey,
    sectorIndex: outcome.sectorIndex,
    points: outcome.points,
    spinDeadlineAt: args.campaign.spin_deadline_at,
    isAuto: Boolean(args.isAuto),
    now: args.now,
  })
}

/**
 * 9.4 Задача в spin_deadline_at:
 * прокрутить все оставшиеся прокруты участников с обоими обязательными согласиями (is_auto = true)
 * и перевести кампанию в статус closed.
 */
export async function closeCampaignAndAutoSpin(
  store: RaffleStore,
  campaign: RaffleCampaign,
  now: Date,
  rng?: (maxExclusive: number) => number,
): Promise<{ autoSpinsDone: number; usersAffected: number }> {
  const candidates = await store.listAutoSpinCandidates(campaign.id)
  let autoSpinsDone = 0
  let usersAffected = 0

  for (const c of candidates) {
    let spunForUser = 0
    for (let k = 0; k < c.availableCount; k++) {
      const res = await performCampaignSpin(store, {
        campaign,
        userId: c.userId,
        idempotencyKey: null,
        now,
        isAuto: true,
        rng,
      })
      if (res.ok && !res.idempotent) {
        autoSpinsDone += 1
        spunForUser += 1
      } else {
        break
      }
    }
    if (spunForUser > 0) usersAffected += 1
  }

  await store.setCampaignStatus(campaign.id, 'closed')
  return { autoSpinsDone, usersAffected }
}

export type WinnerClaimInput = {
  fullName: string
  iin: string
  minAge: number
  now: Date
  encryptionKey?: string
}

export type WinnerClaimEvaluation =
  | {
      outcome: 'accepted'
      fullName: string
      iinEncrypted: string
      birthDate: string
      ageYears: number
    }
  | {
      outcome: 'underage'
      birthDate: string
      ageYears: number
    }
  | {
      outcome: 'invalid'
      reason: 'invalid_name' | 'invalid_iin'
      details: string
    }

/**
 * Чистая проверка формы «Получить приз» (ФИО + ИИН):
 * - проверяет формат и контрольный разряд ИИН РК;
 * - определяет возраст по дате рождения из ИИН;
 * - если возраст < min_age → возвращает outcome = 'underage' (для автоснятия и замены по 9.6);
 * - иначе шифрует ИИН (AES-256-GCM) для сохранения в БД.
 */
export function evaluateWinnerClaim(input: WinnerClaimInput): WinnerClaimEvaluation {
  const fullName = input.fullName.trim().replace(/\s+/g, ' ')
  if (fullName.length < 4 || !fullName.includes(' ')) {
    return {
      outcome: 'invalid',
      reason: 'invalid_name',
      details: 'Укажите полностью фамилию и имя (и отчество, если есть).',
    }
  }

  const iinRes = validateKazakhstanIin(input.iin, input.now)
  if (!iinRes.valid) {
    return {
      outcome: 'invalid',
      reason: 'invalid_iin',
      details:
        iinRes.reason === 'invalid_format'
          ? 'ИИН должен состоять из 12 цифр.'
          : 'Проверьте корректность ИИН (неверный контрольный разряд или дата рождения).',
    }
  }

  if (iinRes.ageYears < input.minAge) {
    return {
      outcome: 'underage',
      birthDate: iinRes.birthDate,
      ageYears: iinRes.ageYears,
    }
  }

  const iinEncrypted = encryptIin(iinRes.iin, input.encryptionKey)
  return {
    outcome: 'accepted',
    fullName,
    iinEncrypted,
    birthDate: iinRes.birthDate,
    ageYears: iinRes.ageYears,
  }
}

export function isWinnerClaimExpired(
  winner: {
    status: string
    claim_submitted_at: string | null
    claim_deadline_at: string | null
  },
  now: Date,
): boolean {
  if (winner.status !== 'pending_verification') return false
  if (winner.claim_submitted_at) return false
  if (!winner.claim_deadline_at) return false
  return now.getTime() > new Date(winner.claim_deadline_at).getTime()
}
