import { NextResponse } from 'next/server'
import { getGuestAccess } from '@/lib/guest-access'
import {
  getCampaignBySlug,
  getGuestCampaignSummary,
  submitWinnerPrizeClaim,
} from '@/lib/raffle/service'

/**
 * POST /api/campaigns/[slug]/claim
 * Экран «Получить приз»: победитель подтверждает получение приза по номеру телефона аккаунта (без ИИН).
 */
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

  let body: { full_name?: unknown } = {}
  try {
    const text = await req.text()
    if (text.trim()) {
      body = JSON.parse(text) as typeof body
    }
  } catch {
    return NextResponse.json({ error: 'Некорректный JSON.' }, { status: 400 })
  }

  const fullName = typeof body.full_name === 'string' ? body.full_name : null

  const outcome = await submitWinnerPrizeClaim({
    campaign,
    userId: access.user.id,
    fullName,
  })

  if (!outcome.ok) {
    const statusMap: Record<typeof outcome.reason, number> = {
      not_winner: 403,
      already_submitted: 409,
      deadline_expired: 409,
    }
    return NextResponse.json(
      { error: outcome.message, reason: outcome.reason },
      { status: statusMap[outcome.reason] },
    )
  }

  const summary = await getGuestCampaignSummary(campaign, access.user.id)
  return NextResponse.json({ ok: true, summary })
}
