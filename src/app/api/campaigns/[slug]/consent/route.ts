import { NextResponse } from 'next/server'
import { getGuestAccess } from '@/lib/guest-access'
import { getCampaignBySlug, getGuestCampaignSummary } from '@/lib/raffle/service'
import { SupabaseRaffleStore } from '@/lib/raffle/supabase-store'

/**
 * PATCH /api/campaigns/[slug]/consent
 * - отзыв/включение согласия на показ имени в рейтинге и итогах (`publicity_consent`)
 * - фиксация просмотра баннера об обновлении правил (`mark_rules_seen: true`)
 */
export async function PATCH(
  req: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params
  const campaign = await getCampaignBySlug(slug)
  if (!campaign || campaign.status === 'draft') {
    return NextResponse.json({ error: 'Кампания не найдена.' }, { status: 404 })
  }

  const access = await getGuestAccess()
  if (access.kind !== 'member') {
    return NextResponse.json(
      { error: 'Войдите и подтвердите номер телефона.' },
      { status: 401 },
    )
  }

  let body: { publicity_consent?: unknown; mark_rules_seen?: unknown } = {}
  try {
    body = (await req.json()) as typeof body
  } catch {
    return NextResponse.json({ error: 'Некорректный JSON.' }, { status: 400 })
  }

  const store = new SupabaseRaffleStore()
  const nowIso = new Date().toISOString()

  if (typeof body.publicity_consent === 'boolean') {
    await store.setPublicityConsent(campaign.id, access.user.id, body.publicity_consent, nowIso)
  }

  if (body.mark_rules_seen === true) {
    await store.markRulesNoticeSeen(campaign.id, access.user.id, campaign.config.rules_version)
  }

  const summary = await getGuestCampaignSummary(campaign, access.user.id)
  return NextResponse.json({ ok: true, summary })
}
