import { NextResponse } from 'next/server'
import { getCampaignBySlug, loadPublicResults } from '@/lib/raffle/service'

export async function GET(
  _req: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params
  const campaign = await getCampaignBySlug(slug)
  if (!campaign || campaign.status === 'draft') {
    return NextResponse.json({ error: 'Кампания не найдена.' }, { status: 404 })
  }

  const results = await loadPublicResults(campaign)
  if (!results) {
    return NextResponse.json(
      { error: 'Итоги ещё не подведены.', status: campaign.status },
      { status: 404 },
    )
  }

  return NextResponse.json({
    campaign: {
      slug: campaign.slug,
      title: campaign.title,
      status: campaign.status,
      draw_at: campaign.draw_at,
      top_winners_count: campaign.config.top_winners_count,
      random_winners_count: campaign.config.random_winners_count,
    },
    ...results,
  })
}
