'use server'

import { redirect } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { requireAdmin } from '@/lib/admin'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { DEFAULT_RAFFLE_CONFIG, resolveRaffleConfig, type RaffleCampaignStatus } from '@/lib/raffle/config'
import { normalizePhoneDigits } from '@/lib/raffle/format'
import {
  adminAnnulVisit,
  adminDisqualifyParticipant,
  adminRunAutoSpinAndClose,
  freezeCampaignDraw,
  getCampaignById,
  moderateOrDeleteReview,
  publishDrawResults,
  replaceDisqualifiedWinner,
  runCampaignDrawWithSeed,
} from '@/lib/raffle/service'

function slugify(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function parseAlmatyDateTime(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) throw new Error('Укажите дату и время.')
  // Если пришёл формат из <input type="datetime-local"> (YYYY-MM-DDTHH:mm), трактуем как Asia/Almaty (+05:00).
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    return new Date(`${trimmed}:00+05:00`).toISOString()
  }
  const d = new Date(trimmed)
  if (Number.isNaN(d.getTime())) throw new Error(`Некорректная дата: ${trimmed}`)
  return d.toISOString()
}

function parseConfigJson(raw: string): Record<string, unknown> {
  const trimmed = raw.trim()
  if (!trimmed) return { ...DEFAULT_RAFFLE_CONFIG }
  const parsed = JSON.parse(trimmed) as Record<string, unknown>
  return resolveRaffleConfig(parsed)
}

export async function createRaffleCampaign(formData: FormData) {
  await requireAdmin()
  const admin = createSupabaseAdminClient()

  const title = String(formData.get('title') ?? '').trim()
  const slug = slugify(String(formData.get('slug') ?? ''))
  const eventIdRaw = String(formData.get('event_id') ?? '').trim()
  const startsAt = parseAlmatyDateTime(String(formData.get('starts_at') ?? ''))
  const endsAt = parseAlmatyDateTime(String(formData.get('ends_at') ?? ''))
  const drawAt = parseAlmatyDateTime(String(formData.get('draw_at') ?? ''))
  const rulesUrl = String(formData.get('rules_url') ?? '').trim() || null
  const prizesSummary = String(formData.get('prizes_summary') ?? '').trim() || null
  const config = parseConfigJson(String(formData.get('config_json') ?? ''))

  if (!title || !slug) {
    redirect('/admin/raffle?error=invalid_fields')
  }

  const { data, error } = await admin
    .from('raffle_campaigns')
    .insert({
      title,
      slug,
      event_id: eventIdRaw || null,
      starts_at: startsAt,
      ends_at: endsAt,
      draw_at: drawAt,
      rules_url: rulesUrl,
      prizes_summary: prizesSummary,
      config,
      status: 'draft',
    })
    .select('id')
    .single<{ id: string }>()

  if (error || !data) {
    redirect(`/admin/raffle?error=${encodeURIComponent(error?.message ?? 'create_failed')}`)
  }

  // Если выбрали фестиваль, автоматически подтянем его заведения
  if (eventIdRaw) {
    const { data: evVenues } = await admin
      .from('event_venues')
      .select('restaurant_id')
      .eq('event_id', eventIdRaw)
    if (evVenues && evVenues.length > 0) {
      await admin.from('raffle_campaign_venues').upsert(
        evVenues.map((v: { restaurant_id: string }) => ({
          campaign_id: data.id,
          restaurant_id: v.restaurant_id,
        })),
        { onConflict: 'campaign_id,restaurant_id' },
      )
    }
  }

  revalidatePath('/admin/raffle')
  redirect(`/admin/raffle/${data.id}?saved=created`)
}

export async function updateRaffleCampaign(formData: FormData) {
  await requireAdmin()
  const admin = createSupabaseAdminClient()

  const id = String(formData.get('id') ?? '').trim()
  const title = String(formData.get('title') ?? '').trim()
  const status = String(formData.get('status') ?? 'draft') as RaffleCampaignStatus
  const eventIdRaw = String(formData.get('event_id') ?? '').trim()
  const startsAt = parseAlmatyDateTime(String(formData.get('starts_at') ?? ''))
  const endsAt = parseAlmatyDateTime(String(formData.get('ends_at') ?? ''))
  const drawAt = parseAlmatyDateTime(String(formData.get('draw_at') ?? ''))
  const rulesUrl = String(formData.get('rules_url') ?? '').trim() || null
  const prizesSummary = String(formData.get('prizes_summary') ?? '').trim() || null

  let config: Record<string, unknown>
  try {
    config = parseConfigJson(String(formData.get('config_json') ?? ''))
  } catch {
    redirect(`/admin/raffle/${id}?error=invalid_json`)
  }

  const { error } = await admin
    .from('raffle_campaigns')
    .update({
      title,
      status,
      event_id: eventIdRaw || null,
      starts_at: startsAt,
      ends_at: endsAt,
      draw_at: drawAt,
      rules_url: rulesUrl,
      prizes_summary: prizesSummary,
      config,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)

  if (error) {
    redirect(`/admin/raffle/${id}?error=${encodeURIComponent(error.message)}`)
  }

  revalidatePath(`/admin/raffle/${id}`)
  revalidatePath('/admin/raffle')
  redirect(`/admin/raffle/${id}?saved=settings`)
}

export async function addCampaignVenue(formData: FormData) {
  await requireAdmin()
  const admin = createSupabaseAdminClient()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const restaurantId = String(formData.get('restaurant_id') ?? '').trim()

  if (campaignId && restaurantId) {
    await admin
      .from('raffle_campaign_venues')
      .upsert(
        { campaign_id: campaignId, restaurant_id: restaurantId },
        { onConflict: 'campaign_id,restaurant_id' },
      )
  }

  revalidatePath(`/admin/raffle/${campaignId}`)
  redirect(`/admin/raffle/${campaignId}?saved=venue`)
}

export async function importVenuesFromEvent(formData: FormData) {
  await requireAdmin()
  const admin = createSupabaseAdminClient()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const eventId = String(formData.get('event_id') ?? '').trim()

  if (campaignId && eventId) {
    const [{ data: evVenues }, { data: setOffers }] = await Promise.all([
      admin.from('event_venues').select('restaurant_id').eq('event_id', eventId),
      admin
        .from('offers')
        .select('restaurant_id')
        .eq('event_id', eventId)
        .eq('offer_type', 'set')
        .eq('is_active', true),
    ])

    const ids = new Set<string>()
    for (const r of evVenues ?? []) ids.add((r as { restaurant_id: string }).restaurant_id)
    for (const r of setOffers ?? []) ids.add((r as { restaurant_id: string }).restaurant_id)

    if (ids.size > 0) {
      await admin.from('raffle_campaign_venues').upsert(
        Array.from(ids).map((restaurant_id) => ({
          campaign_id: campaignId,
          restaurant_id,
        })),
        { onConflict: 'campaign_id,restaurant_id' },
      )
    }
  }

  revalidatePath(`/admin/raffle/${campaignId}`)
  redirect(`/admin/raffle/${campaignId}?saved=venues_imported`)
}

export async function removeCampaignVenue(formData: FormData) {
  await requireAdmin()
  const admin = createSupabaseAdminClient()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const restaurantId = String(formData.get('restaurant_id') ?? '').trim()

  await admin
    .from('raffle_campaign_venues')
    .delete()
    .eq('campaign_id', campaignId)
    .eq('restaurant_id', restaurantId)

  revalidatePath(`/admin/raffle/${campaignId}`)
  redirect(`/admin/raffle/${campaignId}?saved=venue_removed`)
}

export async function addExcludedPhone(formData: FormData) {
  await requireAdmin()
  const admin = createSupabaseAdminClient()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const phoneRaw = String(formData.get('phone') ?? '').trim()
  const reason = String(formData.get('reason') ?? 'staff') === 'organizer' ? 'organizer' : 'staff'
  const note = String(formData.get('note') ?? '').trim() || null
  const normalized = normalizePhoneDigits(phoneRaw)

  if (campaignId && normalized) {
    await admin.from('raffle_excluded_phones').upsert(
      {
        campaign_id: campaignId,
        phone: normalized,
        reason,
        note,
      },
      { onConflict: 'campaign_id,phone' },
    )
  }

  revalidatePath(`/admin/raffle/${campaignId}`)
  redirect(`/admin/raffle/${campaignId}?saved=excluded`)
}

export async function removeExcludedPhone(formData: FormData) {
  await requireAdmin()
  const admin = createSupabaseAdminClient()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const excludedId = String(formData.get('excluded_id') ?? '').trim()

  await admin.from('raffle_excluded_phones').delete().eq('id', excludedId)
  revalidatePath(`/admin/raffle/${campaignId}`)
  redirect(`/admin/raffle/${campaignId}?saved=excluded_removed`)
}

export async function triggerAutoSpinNow(formData: FormData) {
  await requireAdmin()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const campaign = await getCampaignById(campaignId)
  if (!campaign) redirect('/admin/raffle')

  const res = await adminRunAutoSpinAndClose(campaign)
  revalidatePath(`/admin/raffle/${campaignId}`)
  redirect(
    `/admin/raffle/${campaignId}?saved=${encodeURIComponent(`autospin_${res.autoSpinsDone}`)}`,
  )
}

export async function toggleDisqualifyParticipant(formData: FormData) {
  await requireAdmin()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const participantId = String(formData.get('participant_id') ?? '').trim()
  const disqualify = String(formData.get('disqualify') ?? '') === 'true'
  const reason = String(formData.get('reason') ?? '').trim()

  await adminDisqualifyParticipant(participantId, reason, disqualify)
  revalidatePath(`/admin/raffle/${campaignId}/participants`)
  redirect(`/admin/raffle/${campaignId}/participants?selected=${encodeURIComponent(participantId)}`)
}

export async function annulVisitAction(formData: FormData) {
  await requireAdmin()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const participantId = String(formData.get('participant_id') ?? '').trim()
  const visitId = String(formData.get('visit_id') ?? '').trim()
  const reason = String(formData.get('reason') ?? '').trim() || 'Аннулировано администратором'

  await adminAnnulVisit(visitId, reason)
  revalidatePath(`/admin/raffle/${campaignId}/participants`)
  redirect(`/admin/raffle/${campaignId}/participants?selected=${encodeURIComponent(participantId)}`)
}

export async function moderateReviewAction(formData: FormData) {
  const { user } = await requireAdmin()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const reviewId = String(formData.get('review_id') ?? '').trim()
  const decision = String(formData.get('decision') ?? '') === 'approve' ? 'approve' : 'reject'
  const reason = String(formData.get('reason') ?? '').trim() || null

  await moderateOrDeleteReview({
    reviewId,
    action: decision,
    reason,
    moderatorUserId: user.id,
  })

  revalidatePath(`/admin/raffle/${campaignId}/reviews`)
  redirect(`/admin/raffle/${campaignId}/reviews`)
}

export async function resolveFlagAction(formData: FormData) {
  await requireAdmin()
  const admin = createSupabaseAdminClient()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const flagId = String(formData.get('flag_id') ?? '').trim()

  await admin
    .from('raffle_flags')
    .update({ status: 'resolved', resolved_at: new Date().toISOString() })
    .eq('id', flagId)

  revalidatePath(`/admin/raffle/${campaignId}/flags`)
  redirect(`/admin/raffle/${campaignId}/flags`)
}

export async function freezeDrawAction(formData: FormData) {
  await requireAdmin()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const campaign = await getCampaignById(campaignId)
  if (!campaign) redirect('/admin/raffle')

  try {
    await freezeCampaignDraw(campaign)
  } catch (err) {
    redirect(
      `/admin/raffle/${campaignId}/draw?error=${encodeURIComponent(err instanceof Error ? err.message : 'Ошибка заморозки')}`,
    )
  }

  revalidatePath(`/admin/raffle/${campaignId}/draw`)
  redirect(`/admin/raffle/${campaignId}/draw?saved=frozen`)
}

export async function runDrawAction(formData: FormData) {
  await requireAdmin()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const seed = String(formData.get('seed') ?? '').trim()
  const campaign = await getCampaignById(campaignId)
  if (!campaign) redirect('/admin/raffle')

  try {
    await runCampaignDrawWithSeed(campaign, seed)
  } catch (err) {
    redirect(
      `/admin/raffle/${campaignId}/draw?error=${encodeURIComponent(err instanceof Error ? err.message : 'Ошибка запуска')}`,
    )
  }

  revalidatePath(`/admin/raffle/${campaignId}/draw`)
  redirect(`/admin/raffle/${campaignId}/draw?saved=drawn`)
}

export async function updateWinnerStatusAction(formData: FormData) {
  await requireAdmin()
  const admin = createSupabaseAdminClient()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const winnerId = String(formData.get('winner_id') ?? '').trim()
  const status = String(formData.get('status') ?? 'verified')
  const note = String(formData.get('note') ?? '').trim() || null

  await admin
    .from('raffle_winners')
    .update({ status, note, updated_at: new Date().toISOString() })
    .eq('id', winnerId)

  revalidatePath(`/admin/raffle/${campaignId}/draw`)
  redirect(`/admin/raffle/${campaignId}/draw`)
}

export async function replaceWinnerAction(formData: FormData) {
  await requireAdmin()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const winnerId = String(formData.get('winner_id') ?? '').trim()
  const note = String(formData.get('note') ?? '').trim()
  const campaign = await getCampaignById(campaignId)
  if (!campaign) redirect('/admin/raffle')

  try {
    await replaceDisqualifiedWinner({ campaign, winnerId, note })
  } catch (err) {
    redirect(
      `/admin/raffle/${campaignId}/draw?error=${encodeURIComponent(err instanceof Error ? err.message : 'Ошибка замены')}`,
    )
  }

  revalidatePath(`/admin/raffle/${campaignId}/draw`)
  redirect(`/admin/raffle/${campaignId}/draw?saved=replaced`)
}

export async function publishDrawResultsAction(formData: FormData) {
  await requireAdmin()
  const campaignId = String(formData.get('campaign_id') ?? '').trim()
  const campaign = await getCampaignById(campaignId)
  if (!campaign) redirect('/admin/raffle')

  try {
    await publishDrawResults(campaign)
  } catch (err) {
    redirect(
      `/admin/raffle/${campaignId}/draw?error=${encodeURIComponent(err instanceof Error ? err.message : 'Ошибка публикации')}`,
    )
  }

  revalidatePath(`/admin/raffle/${campaignId}/draw`)
  redirect(`/admin/raffle/${campaignId}/draw?saved=published`)
}
