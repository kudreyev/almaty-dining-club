import { NextResponse } from 'next/server'
import { getGuestAccess } from '@/lib/guest-access'
import { executeGuestSpin, getCampaignBySlug } from '@/lib/raffle/service'

export async function POST(
  req: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params
  const campaign = await getCampaignBySlug(slug)
  if (!campaign || campaign.status === 'draft') {
    return NextResponse.json({ error: 'Кампания не найдена.' }, { status: 404 })
  }

  if (campaign.status !== 'active') {
    return NextResponse.json(
      { error: 'Приём прокрутов завершён.', reason: 'deadline_passed' },
      { status: 409 },
    )
  }

  const access = await getGuestAccess()
  if (access.kind !== 'member') {
    return NextResponse.json(
      { error: 'Войдите и подтвердите номер телефона.' },
      { status: 401 },
    )
  }

  const idempotencyKey =
    req.headers.get('idempotency-key')?.trim() ||
    req.headers.get('x-idempotency-key')?.trim() ||
    null

  const outcome = await executeGuestSpin({
    campaign,
    userId: access.user.id,
    idempotencyKey,
  })

  if (!outcome.ok) {
    const statusMap: Record<typeof outcome.reason, number> = {
      rules_not_accepted: 403,
      disqualified: 403,
      ineligible: 403,
      deadline_passed: 409,
      no_spins: 409,
    }
    const messageMap: Record<typeof outcome.reason, string> = {
      rules_not_accepted: 'Сначала подтвердите возраст и примите правила акции.',
      disqualified: 'Участие в акции приостановлено.',
      ineligible: 'Этот аккаунт не участвует в акции.',
      deadline_passed: 'Время прокрута уже истекло.',
      no_spins: 'Нет доступных прокрутов.',
    }
    return NextResponse.json(
      { error: messageMap[outcome.reason], reason: outcome.reason },
      { status: statusMap[outcome.reason] },
    )
  }

  return NextResponse.json({
    sector_index: outcome.sectorIndex,
    points_won: outcome.pointsWon,
    points_total: outcome.pointsTotal,
    spins_available: outcome.spinsAvailable,
    idempotent: outcome.idempotent,
  })
}
