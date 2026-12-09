import { NextResponse } from 'next/server'
import { getGuestAccess } from '@/lib/guest-access'
import { getCampaignBySlug, getLeaderboardPayload } from '@/lib/raffle/service'

export async function GET(
  req: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params
  const campaign = await getCampaignBySlug(slug)
  if (!campaign || campaign.status === 'draft') {
    return NextResponse.json({ error: 'Кампания не найдена.' }, { status: 404 })
  }

  const url = new URL(req.url)
  const limitRaw = url.searchParams.get('limit')
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : campaign.config.leaderboard_size

  const access = await getGuestAccess()
  const viewerUserId = access.kind === 'member' ? access.user.id : null

  const payload = await getLeaderboardPayload({
    campaign,
    viewerUserId,
    limit: Number.isFinite(limit) ? limit : campaign.config.leaderboard_size,
  })

  return NextResponse.json(payload, {
    headers: {
      'Cache-Control': 'private, max-age=30',
    },
  })
}
