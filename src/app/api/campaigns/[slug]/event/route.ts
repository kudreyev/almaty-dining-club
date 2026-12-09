import { NextResponse } from 'next/server'
import { getGuestAccess } from '@/lib/guest-access'
import { logAnalyticsEvent, type AnalyticsEventName } from '@/lib/analytics'
import { getCampaignBySlug } from '@/lib/raffle/service'

const ALLOWED_CLIENT_EVENTS = new Set<AnalyticsEventName>([
  'campaign_screen_view',
  'referral_link_shared',
  'leaderboard_view',
  'results_view',
])

export async function POST(
  req: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params
  const campaign = await getCampaignBySlug(slug)
  if (!campaign) {
    return NextResponse.json({ ok: false }, { status: 404 })
  }

  let eventName: AnalyticsEventName | null = null
  try {
    const body = (await req.json()) as { event_name?: string }
    if (body.event_name && ALLOWED_CLIENT_EVENTS.has(body.event_name as AnalyticsEventName)) {
      eventName = body.event_name as AnalyticsEventName
    }
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 })
  }

  if (!eventName) {
    return NextResponse.json({ ok: false }, { status: 400 })
  }

  const access = await getGuestAccess()
  const userId = access.kind === 'member' ? access.user.id : null
  await logAnalyticsEvent({
    event_name: eventName,
    user_id: userId,
    meta: { campaign_id: campaign.id, campaign_slug: campaign.slug },
  })

  return NextResponse.json({ ok: true })
}
