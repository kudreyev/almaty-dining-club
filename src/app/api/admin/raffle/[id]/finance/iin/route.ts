import { NextResponse } from 'next/server'
import { assertFinanceApi } from '@/lib/admin'
import { viewWinnerIinForFinance } from '@/lib/raffle/service'

/**
 * POST /api/admin/raffle/[id]/finance/iin
 * Расшифровка ИИН победителя. Доступно СТРОГО роли finance.
 * Каждый вызов записывается в неизменяемый журнал raffle_admin_audit (action = 'iin_viewed').
 */
export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const fin = await assertFinanceApi()
  if (!fin.ok) return fin.response

  const { id: campaignId } = await context.params

  let body: { winner_id?: unknown; reason?: unknown } = {}
  try {
    body = (await req.json()) as typeof body
  } catch {
    return NextResponse.json({ error: 'Некорректный JSON.' }, { status: 400 })
  }

  const winnerId = typeof body.winner_id === 'string' ? body.winner_id.trim() : ''
  const reason = typeof body.reason === 'string' ? body.reason.trim() : null
  if (!winnerId) {
    return NextResponse.json({ error: 'Укажите winner_id.' }, { status: 400 })
  }

  try {
    const data = await viewWinnerIinForFinance({
      campaignId,
      winnerId,
      actorUserId: fin.user.id,
      reason,
    })
    return NextResponse.json(
      { ok: true, full_name: data.fullName, iin: data.iin, birth_date: data.birthDate },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Ошибка расшифровки ИИН.' },
      { status: 400 },
    )
  }
}
