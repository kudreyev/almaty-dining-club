import { describe, expect, it } from 'vitest'
import { hydrateCampaign, type RaffleCampaign, type RaffleCampaignConfig } from './config'
import {
  annulCampaignVisit,
  closeCampaignAndAutoSpin,
  hasMandatoryConsents,
  performCampaignSpin,
  processQrVisitConfirmation,
  registerCampaignReferral,
  revokeReviewAndReward,
  submitCampaignReview,
  type AcceptConsentsInput,
  type ParticipantRecord,
  type RaffleStore,
  type ReferralRecord,
  type ReviewRecord,
  type ReviewRewardRecord,
  type SpinExecutionOutcome,
  type SpinRecord,
  type UserEligibilityProfile,
  type VisitRecord,
} from './engine'
import { sortLeaderboardEntries, type SnapshotEntry } from './draw'
import { maskParticipantName, normalizePhoneDigits } from './format'
import type { DisqualifyReasonCode } from './reasons'

/**
 * In-memory реализация RaffleStore для точной проверки всех критериев приёмки из раздела 14
 * (включая уникальные ограничения, конкурентные подтверждения, идемпотентность, согласия и отзыв наград).
 */
export class MemoryRaffleStore implements RaffleStore {
  campaigns = new Map<string, RaffleCampaign>()
  campaignVenues = new Map<string, Set<string>>()
  users = new Map<string, UserEligibilityProfile>()
  excludedPhones = new Map<string, Set<string>>()
  participants = new Map<string, ParticipantRecord>()
  visits: VisitRecord[] = []
  referrals: ReferralRecord[] = []
  reviews: ReviewRecord[] = []
  reviewRewards: ReviewRewardRecord[] = []
  spins: SpinRecord[] = []
  flags: Array<{
    campaignId: string
    type: string
    dedupeKey: string
    userId?: string | null
    staffUserId?: string | null
    details: Record<string, unknown>
  }> = []
  private seq = 0

  private nextId(prefix: string): string {
    this.seq += 1
    return `${prefix}-${this.seq}`
  }

  addCampaign(
    overrides: {
      id?: string
      starts_at?: string
      ends_at?: string
      draw_at?: string
      config?: Partial<RaffleCampaignConfig>
      venues?: string[]
    } = {},
  ): RaffleCampaign {
    const id = overrides.id ?? this.nextId('camp')
    const camp = hydrateCampaign({
      id,
      slug: `slug-${id}`,
      title: 'Акция КудаКлаба на КудаФесте',
      event_id: null,
      starts_at: overrides.starts_at ?? '2026-12-01T00:00:00+05:00',
      ends_at: overrides.ends_at ?? '2026-12-20T23:59:59+05:00',
      draw_at: overrides.draw_at ?? '2026-12-30T19:00:00+05:00',
      rules_url: null,
      prizes_summary: null,
      config: overrides.config ?? {},
      status: 'active',
    })
    this.campaigns.set(id, camp)
    this.campaignVenues.set(id, new Set(overrides.venues ?? ['venue-1', 'venue-2']))
    this.excludedPhones.set(id, new Set())
    return camp
  }

  addUser(user: Partial<UserEligibilityProfile> & { id: string }): UserEligibilityProfile {
    const profile: UserEligibilityProfile = {
      id: user.id,
      phone:
        user.phone !== undefined ? user.phone : `+7701${String(this.seq + 1000000).slice(0, 7)}`,
      role: user.role ?? 'user',
      user_kind: user.user_kind ?? 'customer',
      display_name: user.display_name ?? null,
      referral_code: user.referral_code ?? `ref-${user.id}`,
      device_id: user.device_id ?? null,
    }
    this.users.set(profile.id, profile)
    return profile
  }

  excludePhone(campaignId: string, phone: string) {
    const set = this.excludedPhones.get(campaignId) ?? new Set<string>()
    set.add(normalizePhoneDigits(phone))
    this.excludedPhones.set(campaignId, set)
  }

  getUserPoints(campaignId: string, userId: string): number {
    return this.spins
      .filter((s) => s.campaign_id === campaignId && s.user_id === userId && s.status === 'spun')
      .reduce((acc, s) => acc + (s.points ?? 0), 0)
  }

  getUserAvailableSpins(campaignId: string, userId: string): number {
    return this.spins.filter(
      (s) => s.campaign_id === campaignId && s.user_id === userId && s.status === 'available',
    ).length
  }

  buildLeaderboard(campaignId: string): SnapshotEntry[] {
    const excluded = this.excludedPhones.get(campaignId) ?? new Set<string>()
    const entries: SnapshotEntry[] = []
    for (const p of this.participants.values()) {
      if (p.campaign_id !== campaignId || p.status !== 'active') continue
      const u = this.users.get(p.user_id)
      if (
        !u ||
        !u.phone ||
        u.role === 'admin' ||
        (u.user_kind && u.user_kind !== 'customer')
      ) {
        continue
      }
      if (excluded.has(normalizePhoneDigits(u.phone))) continue

      const spun = this.spins.filter(
        (s) => s.campaign_id === campaignId && s.user_id === p.user_id && s.status === 'spun',
      )
      const points = spun.reduce((acc, s) => acc + (s.points ?? 0), 0)
      if (points <= 0) continue
      const reachedAt = spun.reduce(
        (max, s) => (s.spun_at && s.spun_at > max ? s.spun_at : max),
        spun[0].spun_at!,
      )
      entries.push({
        participantId: p.id,
        userId: p.user_id,
        participantNumber: p.participant_number,
        displayName: u.display_name,
        publicityConsent: p.publicity_consent,
        points,
        reachedAt,
        firstActionAt: p.first_action_at,
      })
    }
    return sortLeaderboardEntries(entries)
  }

  async findActiveCampaignsForVenue(restaurantId: string, at: Date): Promise<RaffleCampaign[]> {
    const out: RaffleCampaign[] = []
    for (const c of this.campaigns.values()) {
      if (c.status !== 'active') continue
      if (!this.campaignVenues.get(c.id)?.has(restaurantId)) continue
      if (at >= new Date(c.starts_at) && at <= new Date(c.ends_at)) out.push(c)
    }
    return out
  }

  async getCampaignById(campaignId: string) {
    return this.campaigns.get(campaignId) ?? null
  }

  async getUserProfile(userId: string) {
    return this.users.get(userId) ?? null
  }

  async findUserByReferralCode(code: string) {
    const lower = code.toLowerCase()
    for (const u of this.users.values()) {
      if (u.referral_code?.toLowerCase() === lower) return u
    }
    return null
  }

  async isPhoneExcluded(campaignId: string, digits: string) {
    return this.excludedPhones.get(campaignId)?.has(digits) ?? false
  }

  async getParticipant(campaignId: string, userId: string) {
    return this.participants.get(`${campaignId}:${userId}`) ?? null
  }

  async ensureParticipant(campaignId: string, userId: string, firstActionAt: string) {
    const key = `${campaignId}:${userId}`
    const existing = this.participants.get(key)
    if (existing) return existing
    const rec: ParticipantRecord = {
      id: this.nextId('part'),
      campaign_id: campaignId,
      user_id: userId,
      participant_number: this.seq,
      first_action_at: firstActionAt,
      rules_version: null,
      rules_accepted_at: null,
      age_confirmed_at: null,
      publicity_consent: false,
      publicity_consent_at: null,
      rules_notice_seen_version: null,
      status: 'active',
      disqualify_reason_code: null,
      status_reason: null,
      disqualified_at: null,
    }
    this.participants.set(key, rec)
    return rec
  }

  async acceptRules(input: AcceptConsentsInput) {
    if (!input.ageConfirmed || !input.rulesAccepted) {
      throw new Error('Mandatory consents required')
    }
    if (input.displayName) {
      const u = this.users.get(input.userId)
      if (u) u.display_name = input.displayName
    }
    const p = await this.ensureParticipant(input.campaignId, input.userId, input.acceptedAt)
    p.rules_version = input.rulesVersion
    p.rules_accepted_at = p.rules_accepted_at ?? input.acceptedAt
    p.age_confirmed_at = p.age_confirmed_at ?? input.acceptedAt
    p.publicity_consent = input.publicityConsent
    p.publicity_consent_at = input.acceptedAt
    p.rules_notice_seen_version = input.rulesVersion
    return p
  }

  async setPublicityConsent(campaignId: string, userId: string, consent: boolean, at: string) {
    const p = await this.getParticipant(campaignId, userId)
    if (!p) return null
    p.publicity_consent = consent
    p.publicity_consent_at = at
    return p
  }

  async markRulesNoticeSeen(campaignId: string, userId: string, rulesVersion: string) {
    const p = await this.getParticipant(campaignId, userId)
    if (p) p.rules_notice_seen_version = rulesVersion
  }

  async disqualifyParticipant(args: {
    campaignId: string
    userId: string
    reasonCode: DisqualifyReasonCode
    comment: string | null
    at: string
  }) {
    const p = await this.getParticipant(args.campaignId, args.userId)
    if (!p) return null
    p.status = 'disqualified'
    p.disqualify_reason_code = args.reasonCode
    p.status_reason = args.comment
    p.disqualified_at = args.at
    return p
  }

  async restoreParticipant(campaignId: string, userId: string) {
    const p = await this.getParticipant(campaignId, userId)
    if (!p) return null
    p.status = 'active'
    p.disqualify_reason_code = null
    p.status_reason = null
    p.disqualified_at = null
    return p
  }

  async hasCountedVisit(campaignId: string, userId: string, restaurantId: string, venueDay?: string) {
    return this.visits.some(
      (v) =>
        v.campaign_id === campaignId &&
        v.user_id === userId &&
        v.restaurant_id === restaurantId &&
        v.status === 'counted' &&
        (venueDay ? v.venue_day === venueDay : true),
    )
  }

  async insertVisit(visit: Omit<VisitRecord, 'id' | 'annul_reason'>) {
    if (visit.status === 'counted') {
      const dup = this.visits.some(
        (v) =>
          v.campaign_id === visit.campaign_id &&
          v.user_id === visit.user_id &&
          v.restaurant_id === visit.restaurant_id &&
          v.venue_day === visit.venue_day &&
          v.status === 'counted',
      )
      if (dup) return { conflict: true as const }
    }
    const rec: VisitRecord = { ...visit, id: this.nextId('visit'), annul_reason: null }
    this.visits.push(rec)
    return { visit: rec }
  }

  async getVisitById(visitId: string) {
    return this.visits.find((v) => v.id === visitId) ?? null
  }

  async markVisitAnnulled(visitId: string, reason: string) {
    const v = this.visits.find((x) => x.id === visitId)
    if (v) {
      v.status = 'annulled'
      v.annul_reason = reason
    }
  }

  async grantSpins(args: {
    campaignId: string
    userId: string
    sourceType: 'visit' | 'referral' | 'review'
    sourceId: string
    count: number
    grantedAt: string
  }) {
    const created: SpinRecord[] = []
    for (let i = 0; i < args.count; i++) {
      const rec: SpinRecord = {
        id: this.nextId('spin'),
        campaign_id: args.campaignId,
        user_id: args.userId,
        source_type: args.sourceType,
        source_id: args.sourceId,
        granted_at: args.grantedAt,
        status: 'available',
        sector_index: null,
        points: null,
        spun_at: null,
        is_auto: false,
        idempotency_key: null,
      }
      this.spins.push(rec)
      created.push(rec)
    }
    return created
  }

  async revokeSpinsBySource(
    campaignId: string,
    sourceType: 'visit' | 'referral' | 'review',
    sourceId: string,
  ) {
    let count = 0
    for (const s of this.spins) {
      if (
        s.campaign_id === campaignId &&
        s.source_type === sourceType &&
        s.source_id === sourceId &&
        s.status !== 'revoked'
      ) {
        s.status = 'revoked'
        count += 1
      }
    }
    return count
  }

  async executeSpinAtomic(args: {
    campaignId: string
    userId: string
    idempotencyKey: string | null
    sectorIndex: number
    points: number
    spinDeadlineAt: string
    isAuto: boolean
    now: Date
  }): Promise<SpinExecutionOutcome> {
    if (args.idempotencyKey) {
      const existing = this.spins.find(
        (s) =>
          s.campaign_id === args.campaignId &&
          s.user_id === args.userId &&
          s.idempotency_key === args.idempotencyKey,
      )
      if (existing) {
        return {
          ok: true,
          idempotent: true,
          spinId: existing.id,
          sectorIndex: existing.sector_index!,
          pointsWon: existing.points!,
          pointsTotal: this.getUserPoints(args.campaignId, args.userId),
          spinsAvailable: this.getUserAvailableSpins(args.campaignId, args.userId),
        }
      }
    }

    const p = await this.getParticipant(args.campaignId, args.userId)
    if (!hasMandatoryConsents(p)) return { ok: false, reason: 'rules_not_accepted' }
    if (p!.status !== 'active') return { ok: false, reason: 'disqualified' }
    if (!args.isAuto && args.now >= new Date(args.spinDeadlineAt)) {
      return { ok: false, reason: 'deadline_passed' }
    }

    const next = this.spins.find(
      (s) => s.campaign_id === args.campaignId && s.user_id === args.userId && s.status === 'available',
    )
    if (!next) return { ok: false, reason: 'no_spins' }

    next.status = 'spun'
    next.sector_index = args.sectorIndex
    next.points = args.points
    next.spun_at = args.now.toISOString()
    next.is_auto = args.isAuto
    next.idempotency_key = args.idempotencyKey

    return {
      ok: true,
      idempotent: false,
      spinId: next.id,
      sectorIndex: args.sectorIndex,
      pointsWon: args.points,
      pointsTotal: this.getUserPoints(args.campaignId, args.userId),
      spinsAvailable: this.getUserAvailableSpins(args.campaignId, args.userId),
    }
  }

  async getReferralByReferee(campaignId: string, refereeUserId: string) {
    return (
      this.referrals.find(
        (r) => r.campaign_id === campaignId && r.referee_user_id === refereeUserId,
      ) ?? null
    )
  }

  async getReferralByQualifyingVisit(visitId: string) {
    return this.referrals.find((r) => r.qualifying_visit_id === visitId) ?? null
  }

  async insertReferral(referral: Omit<ReferralRecord, 'id'>) {
    const rec: ReferralRecord = { ...referral, id: this.nextId('ref') }
    this.referrals.push(rec)
    return rec
  }

  async countRewardedReferrals(campaignId: string, referrerUserId: string) {
    return this.referrals.filter(
      (r) =>
        r.campaign_id === campaignId &&
        r.referrer_user_id === referrerUserId &&
        r.status === 'qualified' &&
        r.referrer_rewarded,
    ).length
  }

  async updateReferral(referralId: string, patch: Partial<ReferralRecord>) {
    const r = this.referrals.find((x) => x.id === referralId)
    if (r) Object.assign(r, patch)
  }

  async hasActiveReviewReward(campaignId: string, userId: string, restaurantId: string) {
    return this.reviewRewards.some(
      (r) =>
        r.campaign_id === campaignId &&
        r.user_id === userId &&
        r.restaurant_id === restaurantId &&
        r.status === 'rewarded',
    )
  }

  async insertReview(review: Omit<ReviewRecord, 'id' | 'created_at' | 'moderation_reason'>) {
    const rec: ReviewRecord = {
      ...review,
      id: this.nextId('rev'),
      moderation_reason: null,
      created_at: new Date().toISOString(),
    }
    this.reviews.push(rec)
    return rec
  }

  async getReviewById(reviewId: string) {
    return this.reviews.find((r) => r.id === reviewId) ?? null
  }

  async updateReviewModeration(
    reviewId: string,
    status: 'approved' | 'rejected' | 'deleted',
    reason: string | null,
  ) {
    const r = this.reviews.find((x) => x.id === reviewId)
    if (r) {
      r.moderation_status = status
      r.moderation_reason = reason
    }
  }

  async insertReviewReward(reward: Omit<ReviewRewardRecord, 'id'>) {
    const dup = this.reviewRewards.some(
      (r) =>
        r.campaign_id === reward.campaign_id &&
        r.user_id === reward.user_id &&
        r.restaurant_id === reward.restaurant_id &&
        r.status === 'rewarded',
    )
    if (dup) return { conflict: true as const }
    const rec: ReviewRewardRecord = { ...reward, id: this.nextId('rr') }
    this.reviewRewards.push(rec)
    return { reward: rec }
  }

  async getReviewRewardByReviewId(reviewId: string) {
    return this.reviewRewards.find((r) => r.review_id === reviewId) ?? null
  }

  async revokeReviewReward(rewardId: string) {
    const r = this.reviewRewards.find((x) => x.id === rewardId)
    if (r) r.status = 'revoked'
  }

  async listAutoSpinCandidates(campaignId: string) {
    const map = new Map<string, number>()
    for (const p of this.participants.values()) {
      if (p.campaign_id !== campaignId || p.status !== 'active' || !hasMandatoryConsents(p)) continue
      const avail = this.getUserAvailableSpins(campaignId, p.user_id)
      if (avail > 0) map.set(p.user_id, avail)
    }
    return Array.from(map.entries()).map(([userId, availableCount]) => ({ userId, availableCount }))
  }

  async setCampaignStatus(campaignId: string, status: RaffleCampaign['status']) {
    const c = this.campaigns.get(campaignId)
    if (c) c.status = status
  }

  async upsertFlag(args: {
    campaignId: string
    type: 'same_pair_days' | 'staff_hourly' | 'referrals_same_device'
    dedupeKey: string
    userId?: string | null
    staffUserId?: string | null
    details: Record<string, unknown>
  }) {
    const idx = this.flags.findIndex(
      (f) => f.campaignId === args.campaignId && f.type === args.type && f.dedupeKey === args.dedupeKey,
    )
    if (idx >= 0) this.flags[idx] = args
    else this.flags.push(args)
  }

  async countDistinctVisitDaysForPair(campaignId: string, staffUserId: string, userId: string) {
    const days = new Set(
      this.visits
        .filter(
          (v) =>
            v.campaign_id === campaignId &&
            v.staff_user_id === staffUserId &&
            v.user_id === userId &&
            v.status === 'counted',
        )
        .map((v) => v.venue_day),
    )
    return days.size
  }

  async countStaffVisitsSince(campaignId: string, staffUserId: string, sinceIso: string) {
    const since = new Date(sinceIso).getTime()
    return this.visits.filter(
      (v) =>
        v.campaign_id === campaignId &&
        v.staff_user_id === staffUserId &&
        v.status === 'counted' &&
        new Date(v.confirmed_at).getTime() >= since,
    ).length
  }

  async countReferralsByDeviceForReferrer(
    campaignId: string,
    referrerUserId: string,
    deviceId: string,
  ) {
    return this.referrals.filter(
      (r) =>
        r.campaign_id === campaignId &&
        r.referrer_user_id === referrerUserId &&
        r.device_id === deviceId,
    ).length
  }
}

describe('campaign engine — acceptance criteria (section 14)', () => {
  describe('Visits', () => {
    it('awards 2 spins on first visit and 1 on repeat visit; blocks same venue_day; allows another venue same day', async () => {
      const store = new MemoryRaffleStore()
      const camp = store.addCampaign()
      const u = store.addUser({ id: 'u1' })

      const r1 = await processQrVisitConfirmation(store, {
        userId: u.id,
        restaurantId: 'venue-1',
        staffUserId: 'staff-1',
        redemptionId: 'red-1',
        confirmedAt: new Date('2026-12-10T23:30:00+05:00'),
      })
      expect(r1).toMatchObject({ status: 'counted', spinsAwarded: 2, isFirstAtVenue: true })

      const r2 = await processQrVisitConfirmation(store, {
        userId: u.id,
        restaurantId: 'venue-1',
        staffUserId: 'staff-1',
        redemptionId: 'red-2',
        confirmedAt: new Date('2026-12-11T00:30:00+05:00'),
      })
      expect(r2).toMatchObject({ status: 'cooldown', spinsAwarded: 0 })

      const r2b = await processQrVisitConfirmation(store, {
        userId: u.id,
        restaurantId: 'venue-1',
        staffUserId: 'staff-1',
        redemptionId: 'red-2b',
        confirmedAt: new Date('2026-12-11T05:59:00+05:00'),
      })
      expect(r2b).toMatchObject({ status: 'cooldown', spinsAwarded: 0 })

      const rOther = await processQrVisitConfirmation(store, {
        userId: u.id,
        restaurantId: 'venue-2',
        staffUserId: 'staff-2',
        redemptionId: 'red-3',
        confirmedAt: new Date('2026-12-11T01:00:00+05:00'),
      })
      expect(rOther).toMatchObject({ status: 'counted', spinsAwarded: 2, isFirstAtVenue: true })

      const r3 = await processQrVisitConfirmation(store, {
        userId: u.id,
        restaurantId: 'venue-1',
        staffUserId: 'staff-1',
        redemptionId: 'red-4',
        confirmedAt: new Date('2026-12-11T06:00:00+05:00'),
      })
      expect(r3).toMatchObject({ status: 'counted', spinsAwarded: 1, isFirstAtVenue: false })
      expect(store.getUserAvailableSpins(camp.id, u.id)).toBe(5)
    })

    it('prevents double award on concurrent confirmations', async () => {
      const store = new MemoryRaffleStore()
      const camp = store.addCampaign()
      const u = store.addUser({ id: 'u-conc' })
      const ts = new Date('2026-12-12T15:00:00+05:00')

      const [a, b] = await Promise.all([
        processQrVisitConfirmation(store, {
          userId: u.id,
          restaurantId: 'venue-1',
          staffUserId: 'staff-1',
          redemptionId: 'red-a',
          confirmedAt: ts,
        }),
        processQrVisitConfirmation(store, {
          userId: u.id,
          restaurantId: 'venue-1',
          staffUserId: 'staff-1',
          redemptionId: 'red-b',
          confirmedAt: ts,
        }),
      ])

      const counted = [a, b].filter((r) => r?.status === 'counted')
      expect(counted).toHaveLength(1)
      expect(store.getUserAvailableSpins(camp.id, u.id)).toBe(2)
    })

    it('ignores visits before starts_at and after ends_at', async () => {
      const store = new MemoryRaffleStore()
      store.addCampaign({
        starts_at: '2026-12-10T00:00:00+05:00',
        ends_at: '2026-12-12T23:59:59+05:00',
      })
      const u = store.addUser({ id: 'u-dates' })

      const before = await processQrVisitConfirmation(store, {
        userId: u.id,
        restaurantId: 'venue-1',
        staffUserId: 'staff-1',
        redemptionId: 'r-before',
        confirmedAt: new Date('2026-12-09T23:59:00+05:00'),
      })
      const after = await processQrVisitConfirmation(store, {
        userId: u.id,
        restaurantId: 'venue-1',
        staffUserId: 'staff-1',
        redemptionId: 'r-after',
        confirmedAt: new Date('2026-12-13T00:00:01+05:00'),
      })
      expect(before).toBeNull()
      expect(after).toBeNull()
    })

    it('rejects excluded phone, staff account, admin role, and disqualified participant as ineligible', async () => {
      const store = new MemoryRaffleStore()
      const camp = store.addCampaign()
      const excludedUser = store.addUser({ id: 'u-excl', phone: '+77019998877' })
      const staffUser = store.addUser({ id: 'u-staff', user_kind: 'staff' })
      const adminUser = store.addUser({ id: 'u-admin', role: 'admin' })
      const disqUser = store.addUser({ id: 'u-disq' })

      store.excludePhone(camp.id, '8 (701) 999-88-77')
      const p = await store.ensureParticipant(camp.id, disqUser.id, '2026-12-05T10:00:00Z')
      p.status = 'disqualified'

      const ts = new Date('2026-12-10T12:00:00+05:00')
      for (const uid of [excludedUser.id, staffUser.id, adminUser.id, disqUser.id]) {
        const res = await processQrVisitConfirmation(store, {
          userId: uid,
          restaurantId: 'venue-1',
          staffUserId: 'staff-1',
          redemptionId: `red-${uid}`,
          confirmedAt: ts,
        })
        expect(res).toMatchObject({ status: 'ineligible', spinsAwarded: 0 })
        expect(store.getUserAvailableSpins(camp.id, uid)).toBe(0)
      }
    })
  })

  describe('Referrals', () => {
    it('awards referrer & referee after first visit, enforces cap 5 for referrer while 6th friend still gets spin, blocks self/existing', async () => {
      const store = new MemoryRaffleStore()
      const camp = store.addCampaign()
      const referrer = store.addUser({ id: 'ref-owner', referral_code: 'INVITE1' })

      const selfRes = await registerCampaignReferral(store, {
        campaign: camp,
        refereeUserId: referrer.id,
        referralCode: 'INVITE1',
        isNewUser: true,
        registeredAt: new Date('2026-12-05T10:00:00+05:00'),
      })
      expect(selfRes.status).toBe('rejected')
      expect(selfRes.reason).toBe('self_referral')

      const oldUser = store.addUser({ id: 'old-user' })
      const oldRes = await registerCampaignReferral(store, {
        campaign: camp,
        refereeUserId: oldUser.id,
        referralCode: 'INVITE1',
        isNewUser: false,
        registeredAt: new Date('2026-12-05T10:00:00+05:00'),
      })
      expect(oldRes.status).toBe('rejected')
      expect(oldRes.reason).toBe('existing_user')

      for (let i = 1; i <= 6; i++) {
        const friend = store.addUser({ id: `friend-${i}`, device_id: `dev-${i}` })
        const reg = await registerCampaignReferral(store, {
          campaign: camp,
          refereeUserId: friend.id,
          referralCode: 'INVITE1',
          isNewUser: true,
          deviceId: friend.device_id,
          registeredAt: new Date('2026-12-05T10:00:00+05:00'),
        })
        expect(reg.status).toBe('pending')
        expect(store.getUserAvailableSpins(camp.id, friend.id)).toBe(0)

        const visit = await processQrVisitConfirmation(store, {
          userId: friend.id,
          restaurantId: 'venue-1',
          staffUserId: 'staff-1',
          redemptionId: `red-f-${i}`,
          confirmedAt: new Date('2026-12-06T12:00:00+05:00'),
        })
        expect(visit?.status).toBe('counted')
        expect(store.getUserAvailableSpins(camp.id, friend.id)).toBe(
          camp.config.spins_first_visit + camp.config.referral_spins,
        )
      }

      expect(store.getUserAvailableSpins(camp.id, referrer.id)).toBe(
        camp.config.referral_max_rewarded * camp.config.referral_spins,
      )
    })

    it('annulling qualifying visit revokes referral spins for both and returns referral to pending', async () => {
      const store = new MemoryRaffleStore()
      const camp = store.addCampaign()
      const referrer = store.addUser({ id: 'r1', referral_code: 'CODE1' })
      const friend = store.addUser({ id: 'f1' })

      await registerCampaignReferral(store, {
        campaign: camp,
        refereeUserId: friend.id,
        referralCode: 'CODE1',
        isNewUser: true,
        registeredAt: new Date('2026-12-05T10:00:00+05:00'),
      })

      const v1 = await processQrVisitConfirmation(store, {
        userId: friend.id,
        restaurantId: 'venue-1',
        staffUserId: 'staff-1',
        redemptionId: 'red-v1',
        confirmedAt: new Date('2026-12-06T12:00:00+05:00'),
      })
      expect(v1 && v1.status === 'counted').toBe(true)
      expect(store.getUserAvailableSpins(camp.id, referrer.id)).toBe(camp.config.referral_spins)
      expect(store.getUserAvailableSpins(camp.id, friend.id)).toBe(
        camp.config.spins_first_visit + camp.config.referral_spins,
      )

      const annulRes = await annulCampaignVisit(store, {
        visitId: v1!.status === 'counted' ? v1!.visitId : '',
        reason: 'Фейковый визит',
        now: new Date('2026-12-06T14:00:00+05:00'),
      })
      expect(annulRes.referralReset).toBe(true)
      expect(store.getUserAvailableSpins(camp.id, referrer.id)).toBe(0)
      expect(store.getUserAvailableSpins(camp.id, friend.id)).toBe(0)

      await processQrVisitConfirmation(store, {
        userId: friend.id,
        restaurantId: 'venue-2',
        staffUserId: 'staff-2',
        redemptionId: 'red-v2',
        confirmedAt: new Date('2026-12-07T12:00:00+05:00'),
      })
      expect(store.getUserAvailableSpins(camp.id, referrer.id)).toBe(camp.config.referral_spins)
      expect(store.getUserAvailableSpins(camp.id, friend.id)).toBe(
        camp.config.spins_first_visit + camp.config.referral_spins,
      )
    })
  })

  describe('Reviews', () => {
    it('enforces visit, length, photo, 1 per venue, rating 1==5, deadline, and revokes spun points on reject/delete', async () => {
      const store = new MemoryRaffleStore()
      const camp = store.addCampaign({
        starts_at: '2026-12-01T00:00:00+05:00',
        ends_at: '2026-12-10T23:59:59+05:00',
      })
      const u = store.addUser({ id: 'u-rev' })
      const now = new Date('2026-12-05T15:00:00+05:00')

      expect(
        await submitCampaignReview(store, {
          campaign: camp,
          userId: u.id,
          restaurantId: 'venue-1',
          rating: 5,
          body: 'Очень вкусный сет, всё понравилось!',
          photoUrls: ['https://cdn.example/1.jpg'],
          now,
        }),
      ).toEqual({ ok: false, reason: 'no_visit' })

      await processQrVisitConfirmation(store, {
        userId: u.id,
        restaurantId: 'venue-1',
        staffUserId: 'staff-1',
        redemptionId: 'rv-1',
        confirmedAt: now,
      })
      await processQrVisitConfirmation(store, {
        userId: u.id,
        restaurantId: 'venue-2',
        staffUserId: 'staff-2',
        redemptionId: 'rv-2',
        confirmedAt: now,
      })

      expect(
        await submitCampaignReview(store, {
          campaign: camp,
          userId: u.id,
          restaurantId: 'venue-1',
          rating: 5,
          body: 'Ок',
          photoUrls: ['https://cdn.example/1.jpg'],
          now,
        }),
      ).toEqual({ ok: false, reason: 'too_short' })

      expect(
        await submitCampaignReview(store, {
          campaign: camp,
          userId: u.id,
          restaurantId: 'venue-1',
          rating: 5,
          body: 'Очень вкусный сет, всё понравилось!',
          photoUrls: [],
          now,
        }),
      ).toEqual({ ok: false, reason: 'no_photos' })

      const okLow = await submitCampaignReview(store, {
        campaign: camp,
        userId: u.id,
        restaurantId: 'venue-1',
        rating: 1,
        body: 'Долго ждали подачу и еда была холодной.',
        photoUrls: ['https://cdn.example/low.jpg'],
        now,
      })
      expect(okLow.ok).toBe(true)

      expect(
        await submitCampaignReview(store, {
          campaign: camp,
          userId: u.id,
          restaurantId: 'venue-1',
          rating: 5,
          body: 'Второй раз пришёл и стало лучше гораздо.',
          photoUrls: ['https://cdn.example/2.jpg'],
          now,
        }),
      ).toEqual({ ok: false, reason: 'already_rewarded' })

      await store.acceptRules({
        campaignId: camp.id,
        userId: u.id,
        acceptedAt: now.toISOString(),
        rulesVersion: camp.config.rules_version,
        ageConfirmed: true,
        rulesAccepted: true,
        publicityConsent: false,
      })

      const availableBefore = store.getUserAvailableSpins(camp.id, u.id)
      for (let i = 0; i < availableBefore; i++) {
        await performCampaignSpin(store, {
          campaign: camp,
          userId: u.id,
          idempotencyKey: `key-${i}`,
          now,
          rng: () => 10, // сектор с 5 баллами
        })
      }
      const pointsBeforeReject = store.getUserPoints(camp.id, u.id)
      expect(pointsBeforeReject).toBe(availableBefore * 5)

      await revokeReviewAndReward(store, {
        reviewId: okLow.ok ? okLow.reviewId : '',
        newStatus: 'rejected',
        reason: 'Чужое фото',
        moderatorUserId: 'admin-1',
        now,
      })
      expect(store.getUserPoints(camp.id, u.id)).toBe(
        pointsBeforeReject - camp.config.review_spins * 5,
      )

      const afterDeadline = new Date(new Date(camp.spin_deadline_at).getTime() + 60_000)
      expect(
        await submitCampaignReview(store, {
          campaign: camp,
          userId: u.id,
          restaurantId: 'venue-2',
          rating: 5,
          body: 'Отличное заведение, но уже поздно.',
          photoUrls: ['https://cdn.example/late.jpg'],
          now: afterDeadline,
        }),
      ).toEqual({ ok: false, reason: 'deadline_passed' })
    })
  })

  describe('Consents, Wheel, Idempotency, Auto-spin, Disqualification & Restore', () => {
    it('accumulates spins before mandatory consents, blocks spin without both, stores consent timestamps & version, supports publicity revoke and restore', async () => {
      const store = new MemoryRaffleStore()
      const camp = store.addCampaign({
        starts_at: '2026-12-01T00:00:00+05:00',
        ends_at: '2026-12-10T23:59:59+05:00',
        config: {
          spins_first_visit: 3,
          review_window_days: 2,
          rules_version: '1.0',
        },
      })
      const u1 = store.addUser({ id: 'u-accepted', display_name: 'Айгерим Касымова' })
      const u2 = store.addUser({ id: 'u-not-accepted' })
      const now = new Date('2026-12-05T12:00:00+05:00')

      await processQrVisitConfirmation(store, {
        userId: u1.id,
        restaurantId: 'venue-1',
        staffUserId: 'staff-1',
        redemptionId: 'r-u1',
        confirmedAt: now,
      })
      await processQrVisitConfirmation(store, {
        userId: u2.id,
        restaurantId: 'venue-1',
        staffUserId: 'staff-1',
        redemptionId: 'r-u2',
        confirmedAt: now,
      })

      // Прокруты копятся без согласий
      expect(store.getUserAvailableSpins(camp.id, u1.id)).toBe(3)

      // Без двух обязательных согласий крутить нельзя
      const blocked = await performCampaignSpin(store, {
        campaign: camp,
        userId: u1.id,
        idempotencyKey: 'k-before-join',
        now,
      })
      expect(blocked).toEqual({ ok: false, reason: 'rules_not_accepted' })

      // Только одно согласие (без возраста) тоже не проходит
      const pPartial = await store.getParticipant(camp.id, u1.id)
      pPartial!.rules_accepted_at = now.toISOString()
      pPartial!.age_confirmed_at = null
      expect(
        await performCampaignSpin(store, {
          campaign: camp,
          userId: u1.id,
          idempotencyKey: 'k-only-rules',
          now,
        }),
      ).toEqual({ ok: false, reason: 'rules_not_accepted' })
      pPartial!.rules_accepted_at = null

      // Принимаем оба обязательных согласия + согласие на публикацию имени
      const acceptedPart = await store.acceptRules({
        campaignId: camp.id,
        userId: u1.id,
        acceptedAt: now.toISOString(),
        rulesVersion: camp.config.rules_version,
        ageConfirmed: true,
        rulesAccepted: true,
        publicityConsent: true,
      })
      expect(acceptedPart.rules_version).toBe('1.0')
      expect(acceptedPart.rules_accepted_at).toBe(now.toISOString())
      expect(acceptedPart.age_confirmed_at).toBe(now.toISOString())
      expect(acceptedPart.publicity_consent).toBe(true)
      expect(acceptedPart.publicity_consent_at).toBe(now.toISOString())

      // Идемпотентный прокрут
      const s1 = await performCampaignSpin(store, {
        campaign: camp,
        userId: u1.id,
        idempotencyKey: 'idem-1',
        now,
        rng: () => 7, // 4 балла
      })
      const s1Repeat = await performCampaignSpin(store, {
        campaign: camp,
        userId: u1.id,
        idempotencyKey: 'idem-1',
        now,
        rng: () => 0,
      })
      expect(s1).toMatchObject({
        ok: true,
        idempotent: false,
        sectorIndex: 7,
        pointsWon: 4,
        spinsAvailable: 2,
      })
      expect(s1Repeat).toMatchObject({
        ok: true,
        idempotent: true,
        sectorIndex: 7,
        pointsWon: 4,
        spinsAvailable: 2,
      })

      // Имя видно в рейтинге с publicity_consent = true
      let lb = store.buildLeaderboard(camp.id)
      expect(maskParticipantName(lb[0].displayName, lb[0].participantNumber, lb[0].publicityConsent)).toBe(
        'Айгерим К.',
      )

      // Отзываем publicity_consent → имя сразу скрывается на «Участник {short_id}»
      await store.setPublicityConsent(camp.id, u1.id, false, '2026-12-05T13:00:00+05:00')
      lb = store.buildLeaderboard(camp.id)
      expect(maskParticipantName(lb[0].displayName, lb[0].participantNumber, lb[0].publicityConsent)).toBe(
        `Участник ${acceptedPart.participant_number}`,
      )

      // Снятие участника: прокруты и баллы замораживаются, но НЕ удаляются; после восстановления возвращаются!
      await store.disqualifyParticipant({
        campaignId: camp.id,
        userId: u1.id,
        reasonCode: 'multi_account',
        comment: 'Проверка',
        at: '2026-12-05T14:00:00+05:00',
      })
      expect(store.buildLeaderboard(camp.id)).toHaveLength(0)
      expect(store.getUserPoints(camp.id, u1.id)).toBe(4) // баллы не удалены
      expect(store.getUserAvailableSpins(camp.id, u1.id)).toBe(2) // прокруты не удалены

      await store.restoreParticipant(camp.id, u1.id)
      expect(store.buildLeaderboard(camp.id)).toHaveLength(1)
      expect(store.buildLeaderboard(camp.id)[0].points).toBe(4)

      // Дедлайн: автопрокрут у u1 (2 прокрута), у u2 (согласия не приняты) — 0
      const deadline = new Date(camp.spin_deadline_at)
      const closed = await closeCampaignAndAutoSpin(store, camp, deadline, () => 1) // 2 балла
      expect(closed).toEqual({ autoSpinsDone: 2, usersAffected: 1 })
      expect(store.getUserAvailableSpins(camp.id, u1.id)).toBe(0)
      expect(store.getUserPoints(camp.id, u1.id)).toBe(4 + 2 + 2)
      expect(store.getUserPoints(camp.id, u2.id)).toBe(0)
      expect(camp.status).toBe('closed')

      const afterDeadline = await performCampaignSpin(store, {
        campaign: camp,
        userId: u1.id,
        idempotencyKey: 'after-deadline',
        now: new Date(deadline.getTime() + 1000),
      })
      expect(afterDeadline).toEqual({ ok: false, reason: 'deadline_passed' })
    })

    it('raises P1 anti-fraud flags based on campaign config thresholds', async () => {
      const store = new MemoryRaffleStore()
      const camp = store.addCampaign({
        config: {
          flag_same_pair_days: 3,
          flag_staff_hourly: 2,
          flag_referrals_same_device: 2,
        },
      })
      const guest = store.addUser({ id: 'g-flag' })

      for (let d = 2; d <= 4; d++) {
        await processQrVisitConfirmation(store, {
          userId: guest.id,
          restaurantId: 'venue-1',
          staffUserId: 'staff-x',
          redemptionId: `r-d-${d}`,
          confirmedAt: new Date(`2026-12-0${d}T12:00:00+05:00`),
        })
      }
      expect(store.flags.some((f) => f.type === 'same_pair_days')).toBe(true)

      for (let k = 1; k <= 3; k++) {
        const u = store.addUser({ id: `g-hr-${k}` })
        await processQrVisitConfirmation(store, {
          userId: u.id,
          restaurantId: 'venue-1',
          staffUserId: 'staff-fast',
          redemptionId: `r-hr-${k}`,
          confirmedAt: new Date(`2026-12-05T12:0${k}:00+05:00`),
        })
      }
      expect(store.flags.some((f) => f.type === 'staff_hourly')).toBe(true)

      const refOwner = store.addUser({
        id: 'ref-flag',
        referral_code: 'FLAGCODE',
        device_id: 'owner-dev',
      })
      for (let k = 1; k <= 2; k++) {
        const friend = store.addUser({ id: `ref-f-${k}`, device_id: 'shared-friend-dev' })
        await registerCampaignReferral(store, {
          campaign: camp,
          refereeUserId: friend.id,
          referralCode: refOwner.referral_code!,
          isNewUser: true,
          deviceId: 'shared-friend-dev',
          registeredAt: new Date('2026-12-05T10:00:00+05:00'),
        })
      }
      expect(store.flags.some((f) => f.type === 'referrals_same_device')).toBe(true)
    })
  })
})
