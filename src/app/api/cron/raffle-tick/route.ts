import { NextResponse } from 'next/server'
import { isCronAuthorized } from '@/lib/cron-auth'
import { runRaffleCronTick } from '@/lib/raffle/service'
import { logServerError } from '@/lib/safe-errors'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  if (!isCronAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const summary = await runRaffleCronTick(new Date())
    return NextResponse.json({ ok: true, ...summary })
  } catch (error) {
    logServerError('cron/raffle-tick', error)
    return NextResponse.json({ ok: false, error: 'Cron failed' }, { status: 500 })
  }
}
