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

  let body: {
    display_name?: unknown
    age_confirmed?: unknown
    rules_accepted?: unknown
    publicity_consent?: unknown
  } = {}
  try {
    body = (await req.json()) as typeof body
  } catch {
    return NextResponse.json({ error: 'Некорректные данные формы.' }, { status: 400 })
  }

  const ageConfirmed = body.age_confirmed === true
  const rulesAccepted = body.rules_accepted === true
  const publicityConsent = body.publicity_consent === true

  if (!ageConfirmed || !rulesAccepted) {
    return NextResponse.json(
      {
        error: `Чтобы участвовать, подтвердите возраст (${campaign.config.min_age}+) и примите правила акции.`,
        reason: 'mandatory_consents_required',
      },
      { status: 400 },
    )
  }

  const displayName =
    typeof body.display_name === 'string' && body.display_name.trim()
      ? body.display_name.trim().slice(0, 60)
      : null

  const store = new SupabaseRaffleStore()
  const profile = await store.getUserProfile(access.user.id)
  if (await isUserIneligibleForCampaign(store, campaign.id, profile)) {
    return NextResponse.json(
      { error: 'Этот аккаунт не участвует в акции.' },
      { status: 403 },
    )
  }

  await store.acceptRules({
    campaignId: campaign.id,
    userId: access.user.id,
    acceptedAt: new Date().toISOString(),
    rulesVersion: campaign.config.rules_version,
    ageConfirmed,
    rulesAccepted,
    publicityConsent,
    displayName,
  })

  await logAnalyticsEvent({
    event_name: 'campaign_join',
    user_id: access.user.id,
    meta: {
      campaign_id: campaign.id,
      campaign_slug: campaign.slug,
      rules_version: campaign.config.rules_version,
      publicity_consent: publicityConsent,
    },
  })

  const summary = await getGuestCampaignSummary(campaign, access.user.id)
  return NextResponse.json({ ok: true, summary })
}
