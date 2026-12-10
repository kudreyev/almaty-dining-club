import type { SupabaseClient } from '@supabase/supabase-js'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { hydrateCampaign, type RaffleCampaign, type RaffleCampaignRow } from './config'
import type {
  AcceptConsentsInput,
  ParticipantRecord,
  RaffleStore,
  ReferralRecord,
  ReviewRecord,
  ReviewRewardRecord,
  SpinExecutionOutcome,
  SpinRecord,
  UserEligibilityProfile,
  VisitRecord,
} from './engine'
import type { DisqualifyReasonCode } from './reasons'

export class SupabaseRaffleStore implements RaffleStore {
  private readonly db: SupabaseClient

  constructor(db?: SupabaseClient) {
    this.db = db ?? createSupabaseAdminClient()
  }

  async findActiveCampaignsForVenue(restaurantId: string, at: Date): Promise<RaffleCampaign[]> {
    const { data: venueLinks } = await this.db
      .from('raffle_campaign_venues')
      .select('campaign_id')
      .eq('restaurant_id', restaurantId)

    const campaignIds = (venueLinks ?? []).map((r: { campaign_id: string }) => r.campaign_id)
    if (campaignIds.length === 0) return []

    const atIso = at.toISOString()
    const { data: rows } = await this.db
      .from('raffle_campaigns')
      .select('*')
      .in('id', campaignIds)
      .eq('status', 'active')
      .lte('starts_at', atIso)
      .gte('ends_at', atIso)
      .order('starts_at', { ascending: false })
      .returns<RaffleCampaignRow[]>()

    return (rows ?? []).map(hydrateCampaign)
  }

  async getCampaignById(campaignId: string): Promise<RaffleCampaign | null> {
    const { data } = await this.db
      .from('raffle_campaigns')
      .select('*')
      .eq('id', campaignId)
      .maybeSingle<RaffleCampaignRow>()
    return data ? hydrateCampaign(data) : null
  }

  async getUserProfile(userId: string): Promise<UserEligibilityProfile | null> {
    const { data } = await this.db
      .from('profiles')
      .select('id, phone, role, user_kind, display_name, referral_code, device_id')
      .eq('id', userId)
      .maybeSingle<UserEligibilityProfile>()
    return data ?? null
  }

  async findUserByReferralCode(code: string): Promise<UserEligibilityProfile | null> {
    const { data } = await this.db
      .from('profiles')
      .select('id, phone, role, user_kind, display_name, referral_code, device_id')
      .ilike('referral_code', code)
      .maybeSingle<UserEligibilityProfile>()
    return data ?? null
  }

  async isPhoneExcluded(campaignId: string, normalizedPhoneDigits: string): Promise<boolean> {
    const { data } = await this.db
      .from('raffle_excluded_phones')
      .select('id')
      .eq('campaign_id', campaignId)
      .eq('phone', normalizedPhoneDigits)
      .maybeSingle<{ id: string }>()
    return Boolean(data)
  }

  async getParticipant(campaignId: string, userId: string): Promise<ParticipantRecord | null> {
    const { data } = await this.db
      .from('raffle_participants')
      .select('*')
      .eq('campaign_id', campaignId)
      .eq('user_id', userId)
      .maybeSingle<ParticipantRecord>()
    return data ?? null
  }

  async ensureParticipant(
    campaignId: string,
    userId: string,
    firstActionAt: string,
  ): Promise<ParticipantRecord> {
    const existing = await this.getParticipant(campaignId, userId)
    if (existing) return existing

    const { data, error } = await this.db
      .from('raffle_participants')
      .upsert(
        {
          campaign_id: campaignId,
          user_id: userId,
          first_action_at: firstActionAt,
          status: 'active',
        },
        { onConflict: 'campaign_id,user_id', ignoreDuplicates: true },
      )
      .select('*')
      .maybeSingle<ParticipantRecord>()

    if (data) return data
    const reloaded = await this.getParticipant(campaignId, userId)
    if (!reloaded) {
      throw new Error(`Failed to ensure participant: ${error?.message ?? 'unknown'}`)
    }
    return reloaded
  }

  async acceptRules(input: AcceptConsentsInput): Promise<ParticipantRecord> {
    if (!input.ageConfirmed || !input.rulesAccepted) {
      throw new Error('Mandatory consents (age and rules) are required')
    }

    if (input.displayName && input.displayName.trim()) {
      await this.db
        .from('profiles')
        .update({ display_name: input.displayName.trim().slice(0, 60) })
        .eq('id', input.userId)
    }

    const participant = await this.ensureParticipant(
      input.campaignId,
      input.userId,
      input.acceptedAt,
    )

    const patch: Record<string, unknown> = {
      rules_version: input.rulesVersion,
      rules_accepted_at: participant.rules_accepted_at ?? input.acceptedAt,
      age_confirmed_at: participant.age_confirmed_at ?? input.acceptedAt,
      publicity_consent: input.publicityConsent,
      publicity_consent_at: input.acceptedAt,
      rules_notice_seen_version: input.rulesVersion,
    }

    const { data, error } = await this.db
      .from('raffle_participants')
      .update(patch)
      .eq('id', participant.id)
      .select('*')
      .single<ParticipantRecord>()

    if (error || !data) {
      throw new Error(`Failed to accept rules: ${error?.message ?? 'unknown'}`)
    }
    return data
  }

  async setPublicityConsent(
    campaignId: string,
    userId: string,
    consent: boolean,
    at: string,
  ): Promise<ParticipantRecord | null> {
    const participant = await this.getParticipant(campaignId, userId)
    if (!participant) return null

    const { data, error } = await this.db
      .from('raffle_participants')
      .update({
        publicity_consent: consent,
        publicity_consent_at: at,
      })
      .eq('id', participant.id)
      .select('*')
      .single<ParticipantRecord>()

    if (error) throw new Error(`Failed to update publicity_consent: ${error.message}`)
    return data
  }

  async markRulesNoticeSeen(
    campaignId: string,
    userId: string,
    rulesVersion: string,
  ): Promise<void> {
    await this.db
      .from('raffle_participants')
      .update({ rules_notice_seen_version: rulesVersion })
      .eq('campaign_id', campaignId)
      .eq('user_id', userId)
  }

  async disqualifyParticipant(args: {
    campaignId: string
    userId: string
    reasonCode: DisqualifyReasonCode
    comment: string | null
    at: string
  }): Promise<ParticipantRecord | null> {
    const { data, error } = await this.db
      .from('raffle_participants')
      .update({
        status: 'disqualified',
        disqualify_reason_code: args.reasonCode,
        status_reason: args.comment,
        disqualified_at: args.at,
      })
      .eq('campaign_id', args.campaignId)
      .eq('user_id', args.userId)
      .select('*')
      .maybeSingle<ParticipantRecord>()

    if (error) throw new Error(`Failed to disqualify participant: ${error.message}`)
    return data ?? null
  }

  async restoreParticipant(
    campaignId: string,
    userId: string,
  ): Promise<ParticipantRecord | null> {
    const { data, error } = await this.db
      .from('raffle_participants')
      .update({
        status: 'active',
        disqualify_reason_code: null,
        status_reason: null,
        disqualified_at: null,
      })
      .eq('campaign_id', campaignId)
      .eq('user_id', userId)
      .select('*')
      .maybeSingle<ParticipantRecord>()

    if (error) throw new Error(`Failed to restore participant: ${error.message}`)
    return data ?? null
  }

  async hasCountedVisit(
    campaignId: string,
    userId: string,
    restaurantId: string,
    venueDay?: string,
  ): Promise<boolean> {
    let q = this.db
      .from('raffle_visits')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaignId)
      .eq('user_id', userId)
      .eq('restaurant_id', restaurantId)
      .eq('status', 'counted')

    if (venueDay) {
      q = q.eq('venue_day', venueDay)
    }

    const { count } = await q
    return (count ?? 0) > 0
  }

  async insertVisit(
    visit: Omit<VisitRecord, 'id' | 'annul_reason'>,
  ): Promise<{ visit: VisitRecord; conflict?: false } | { conflict: true }> {
    const { data, error } = await this.db
      .from('raffle_visits')
      .insert(visit)
      .select('*')
      .single<VisitRecord>()

    if (error) {
      if (error.code === '23505') {
        return { conflict: true }
      }
      throw new Error(`Failed to insert visit: ${error.message}`)
    }
    return { visit: data }
  }

  async getVisitById(visitId: string): Promise<VisitRecord | null> {
    const { data } = await this.db
      .from('raffle_visits')
      .select('*')
      .eq('id', visitId)
      .maybeSingle<VisitRecord>()
    return data ?? null
  }

  async markVisitAnnulled(visitId: string, reason: string, at: string): Promise<void> {
    await this.db
      .from('raffle_visits')
      .update({ status: 'annulled', annul_reason: reason, annulled_at: at })
      .eq('id', visitId)
  }

  async grantSpins(args: {
    campaignId: string
    userId: string
    sourceType: 'visit' | 'referral' | 'review'
    sourceId: string
    count: number
    grantedAt: string
  }): Promise<SpinRecord[]> {
    if (args.count <= 0) return []
    const rows = Array.from({ length: args.count }, () => ({
      campaign_id: args.campaignId,
      user_id: args.userId,
      source_type: args.sourceType,
      source_id: args.sourceId,
      granted_at: args.grantedAt,
      status: 'available' as const,
    }))
    const { data, error } = await this.db
      .from('raffle_spins')
      .insert(rows)
      .select('*')
      .returns<SpinRecord[]>()
    if (error) throw new Error(`Failed to grant spins: ${error.message}`)
    return data ?? []
  }

  async revokeSpinsBySource(
    campaignId: string,
    sourceType: 'visit' | 'referral' | 'review',
    sourceId: string,
    revokedAt: string,
  ): Promise<number> {
    const { data, error } = await this.db
      .from('raffle_spins')
      .update({ status: 'revoked', revoked_at: revokedAt })
      .eq('campaign_id', campaignId)
      .eq('source_type', sourceType)
      .eq('source_id', sourceId)
      .neq('status', 'revoked')
      .select('id')
    if (error) throw new Error(`Failed to revoke spins: ${error.message}`)
    return (data ?? []).length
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
    const { data, error } = await this.db.rpc('raffle_spin_atomic', {
      p_campaign_id: args.campaignId,
      p_user_id: args.userId,
      p_idempotency_key: args.idempotencyKey,
      p_sector_index: args.sectorIndex,
      p_points: args.points,
      p_spin_deadline_at: args.spinDeadlineAt,
      p_is_auto: args.isAuto,
    })

    if (error) {
      throw new Error(`raffle_spin_atomic failed: ${error.message}`)
    }

    const res = data as {
      ok: boolean
      reason?: string
      idempotent?: boolean
      spin_id?: string
      sector_index?: number
      points_won?: number
      points_total?: number
      spins_available?: number
    }

    if (!res?.ok) {
      const reasonMap: Record<
        string,
        Extract<SpinExecutionOutcome, { ok: false }>['reason']
      > = {
        rules_not_accepted: 'rules_not_accepted',
        disqualified: 'disqualified',
        ineligible: 'ineligible',
        spin_deadline_passed: 'deadline_passed',
        deadline_passed: 'deadline_passed',
        no_spins_available: 'no_spins',
        no_spins: 'no_spins',
      }
      const reason = reasonMap[res?.reason ?? ''] ?? 'no_spins'
      return { ok: false, reason }
    }

    return {
      ok: true,
      idempotent: Boolean(res.idempotent),
      spinId: res.spin_id!,
      sectorIndex: res.sector_index!,
      pointsWon: res.points_won!,
      pointsTotal: res.points_total!,
      spinsAvailable: res.spins_available!,
    }
  }

  async getReferralByReferee(
    campaignId: string,
    refereeUserId: string,
  ): Promise<ReferralRecord | null> {
    const { data } = await this.db
      .from('raffle_referrals')
      .select('*')
      .eq('campaign_id', campaignId)
      .eq('referee_user_id', refereeUserId)
      .maybeSingle<ReferralRecord>()
    return data ?? null
  }

  async getReferralByQualifyingVisit(visitId: string): Promise<ReferralRecord | null> {
    const { data } = await this.db
      .from('raffle_referrals')
      .select('*')
      .eq('qualifying_visit_id', visitId)
      .maybeSingle<ReferralRecord>()
    return data ?? null
  }

  async insertReferral(referral: Omit<ReferralRecord, 'id'>): Promise<ReferralRecord> {
    const { data, error } = await this.db
      .from('raffle_referrals')
      .insert(referral)
      .select('*')
      .single<ReferralRecord>()
    if (error) throw new Error(`Failed to insert referral: ${error.message}`)
    return data
  }

  async countRewardedReferrals(campaignId: string, referrerUserId: string): Promise<number> {
    const { count } = await this.db
      .from('raffle_referrals')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaignId)
      .eq('referrer_user_id', referrerUserId)
      .eq('status', 'qualified')
      .eq('referrer_rewarded', true)
    return count ?? 0
  }

  async updateReferral(
    referralId: string,
    patch: Partial<
      Pick<
        ReferralRecord,
        'status' | 'qualified_at' | 'qualifying_visit_id' | 'referrer_rewarded' | 'reject_reason'
      >
    >,
  ): Promise<void> {
    await this.db.from('raffle_referrals').update(patch).eq('id', referralId)
  }

  async hasActiveReviewReward(
    campaignId: string,
    userId: string,
    restaurantId: string,
  ): Promise<boolean> {
    const { count } = await this.db
      .from('raffle_review_rewards')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaignId)
      .eq('user_id', userId)
      .eq('restaurant_id', restaurantId)
      .eq('status', 'rewarded')
    return (count ?? 0) > 0
  }

  async insertReview(
    review: Omit<ReviewRecord, 'id' | 'created_at' | 'moderation_reason'>,
  ): Promise<ReviewRecord> {
    const { data, error } = await this.db
      .from('venue_reviews')
      .insert(review)
      .select('*')
      .single<ReviewRecord>()
    if (error) throw new Error(`Failed to insert review: ${error.message}`)
    return data
  }

  async getReviewById(reviewId: string): Promise<ReviewRecord | null> {
    const { data } = await this.db
      .from('venue_reviews')
      .select('*')
      .eq('id', reviewId)
      .maybeSingle<ReviewRecord>()
    return data ?? null
  }

  async updateReviewModeration(
    reviewId: string,
    status: 'approved' | 'rejected' | 'deleted',
    reason: string | null,
    moderatorUserId: string | null,
    at: string,
  ): Promise<void> {
    const patch: Record<string, unknown> = {
      moderation_status: status,
      moderation_reason: reason,
    }
    if (status === 'deleted') {
      patch.deleted_at = at
    } else {
      patch.moderated_by = moderatorUserId
      patch.moderated_at = at
    }
    await this.db.from('venue_reviews').update(patch).eq('id', reviewId)
  }

  async insertReviewReward(
    reward: Omit<ReviewRewardRecord, 'id'>,
  ): Promise<{ reward: ReviewRewardRecord; conflict?: false } | { conflict: true }> {
    const { data, error } = await this.db
      .from('raffle_review_rewards')
      .insert(reward)
      .select('*')
      .single<ReviewRewardRecord>()
    if (error) {
      if (error.code === '23505') return { conflict: true }
      throw new Error(`Failed to insert review reward: ${error.message}`)
    }
    return { reward: data }
  }

  async getReviewRewardByReviewId(reviewId: string): Promise<ReviewRewardRecord | null> {
    const { data } = await this.db
      .from('raffle_review_rewards')
      .select('*')
      .eq('review_id', reviewId)
      .maybeSingle<ReviewRewardRecord>()
    return data ?? null
  }

  async revokeReviewReward(rewardId: string, at: string): Promise<void> {
    await this.db
      .from('raffle_review_rewards')
      .update({ status: 'revoked', revoked_at: at })
      .eq('id', rewardId)
  }

  async listAutoSpinCandidates(
    campaignId: string,
  ): Promise<Array<{ userId: string; availableCount: number }>> {
    const [{ data: participants }, { data: spins }] = await Promise.all([
      this.db
        .from('raffle_participants')
        .select('user_id')
        .eq('campaign_id', campaignId)
        .eq('status', 'active')
        .not('rules_accepted_at', 'is', null)
        .not('age_confirmed_at', 'is', null),
      this.db
        .from('raffle_spins')
        .select('user_id')
        .eq('campaign_id', campaignId)
        .eq('status', 'available'),
    ])

    const acceptedUsers = new Set((participants ?? []).map((p: { user_id: string }) => p.user_id))
    const counts = new Map<string, number>()
    for (const s of (spins ?? []) as Array<{ user_id: string }>) {
      if (!acceptedUsers.has(s.user_id)) continue
      counts.set(s.user_id, (counts.get(s.user_id) ?? 0) + 1)
    }

    return Array.from(counts.entries()).map(([userId, availableCount]) => ({
      userId,
      availableCount,
    }))
  }

  async setCampaignStatus(campaignId: string, status: RaffleCampaign['status']): Promise<void> {
    await this.db
      .from('raffle_campaigns')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', campaignId)
  }

  async upsertFlag(args: {
    campaignId: string
    type: 'same_pair_days' | 'staff_hourly' | 'referrals_same_device'
    dedupeKey: string
    userId?: string | null
    staffUserId?: string | null
    details: Record<string, unknown>
  }): Promise<void> {
    await this.db.from('raffle_flags').upsert(
      {
        campaign_id: args.campaignId,
        type: args.type,
        dedupe_key: args.dedupeKey,
        user_id: args.userId ?? null,
        staff_user_id: args.staffUserId ?? null,
        details: args.details,
        status: 'open',
      },
      { onConflict: 'campaign_id,type,dedupe_key' },
    )
  }

  async countDistinctVisitDaysForPair(
    campaignId: string,
    staffUserId: string,
    userId: string,
  ): Promise<number> {
    const { data } = await this.db
      .from('raffle_visits')
      .select('venue_day')
      .eq('campaign_id', campaignId)
      .eq('staff_user_id', staffUserId)
      .eq('user_id', userId)
      .eq('status', 'counted')
    return new Set((data ?? []).map((r: { venue_day: string }) => r.venue_day)).size
  }

  async countStaffVisitsSince(
    campaignId: string,
    staffUserId: string,
    sinceIso: string,
  ): Promise<number> {
    const { count } = await this.db
      .from('raffle_visits')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaignId)
      .eq('staff_user_id', staffUserId)
      .eq('status', 'counted')
      .gte('confirmed_at', sinceIso)
    return count ?? 0
  }

  async countReferralsByDeviceForReferrer(
    campaignId: string,
    referrerUserId: string,
    deviceId: string,
  ): Promise<number> {
    const { count } = await this.db
      .from('raffle_referrals')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaignId)
      .eq('referrer_user_id', referrerUserId)
      .eq('device_id', deviceId)
    return count ?? 0
  }
}
