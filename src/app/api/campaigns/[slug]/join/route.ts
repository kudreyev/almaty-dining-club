import { NextResponse } from 'next/server'
import { getGuestAccess } from '@/lib/guest-access'
import { logAnalyticsEvent } from '@/lib/analytics'
import { isUserIneligibleForCampaign } from '@/lib/raffle/engine'
import { getCampaignBySlug, getGuestCampaignSummary } from '@/lib/raffle/service'
import { SupabaseRaffleStore } from '@/lib/raffle/supabase-store'

export async function POST(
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

  let displayName: string | null = null
  try {
    const body = (await req.json()) as { display_name?: unknown }
    if (typeof body?.display_name === 'string' && body.display_name.trim()) {
      displayName = body.display_name.trim().slice(0, 60)
    }
  } catch {
    // пустое тело допустимо
  }

  const store = new SupabaseRaffleStore()
  const profile = await store.getUserProfile(access.user.id)
  if (await isUserIneligibleForCampaign(store, campaign.id, profile)) {
    return NextResponse.json(
      { error: 'Этот аккаунт не участвует в розыгрыше.' },
      { status: 403 },
    )
  }

  await store.acceptRules(campaign.id, access.user.id, new Date().toISOString(), displayName)
  await logAnalyticsEvent({
    event_name: 'campaign_join',
    user_id: access.user.id,
    meta: { campaign_id: campaign.id, campaign_slug: campaign.slug },
  })

  const summary = await getGuestCampaignSummary(campaign, access.user.id)
  return NextResponse.json({ ok: true, summary })
}
