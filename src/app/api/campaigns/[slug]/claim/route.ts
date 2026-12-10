import { NextResponse } from 'next/server'
import { getGuestAccess } from '@/lib/guest-access'
import {
  getCampaignBySlug,
  getGuestCampaignSummary,
  submitWinnerPrizeClaim,
} from '@/lib/raffle/service'

/**
 * POST /api/campaigns/[slug]/claim
 * Экран «Получить приз»: победитель отправляет ФИО и ИИН (телефон берётся из аккаунта).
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

  let body: { full_name?: unknown; iin?: unknown } = {}
  try {
    body = (await req.json()) as typeof body
  } catch {
    return NextResponse.json({ error: 'Некорректный JSON.' }, { status: 400 })
  }

  const fullName = typeof body.full_name === 'string' ? body.full_name : ''
  const iin = typeof body.iin === 'string' ? body.iin : ''

  const outcome = await submitWinnerPrizeClaim({
    campaign,
    userId: access.user.id,
    fullName,
    iin,
  })

  if (!outcome.ok) {
    const statusMap: Record<typeof outcome.reason, number> = {
      not_winner: 403,
      already_submitted: 409,
      deadline_expired: 409,
      invalid_name: 400,
      invalid_iin: 400,
      underage: 403,
    }
    return NextResponse.json(
      { error: outcome.message, reason: outcome.reason },
      { status: statusMap[outcome.reason] },
    )
  }

  const summary = await getGuestCampaignSummary(campaign, access.user.id)
  return NextResponse.json({ ok: true, summary })
}
