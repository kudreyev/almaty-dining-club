import { NextResponse } from 'next/server'
import { getGuestAccess } from '@/lib/guest-access'
import { getCampaignBySlug, getGuestCampaignSummary } from '@/lib/raffle/service'

export async function GET(
  _req: Request,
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

  const summary = await getGuestCampaignSummary(campaign, access.user.id)
  return NextResponse.json(summary)
}
