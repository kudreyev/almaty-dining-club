import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireAdmin } from '@/lib/admin'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { getCampaignById } from '@/lib/raffle/service'
import { formatAlmatyDate } from '@/lib/raffle/format'
import { resolveFlagAction } from '../../actions'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

export const dynamic = 'force-dynamic'

const FLAG_TITLES: Record<string, string> = {
  same_pair_days: 'Один сотрудник подтвердил одного гостя в N разных суток',
  staff_hourly: 'Сотрудник подтвердил слишком много визитов за час',
  referrals_same_device: 'Много приглашённых друзей с одного устройства',
}

type PageProps = {
  params: Promise<{ id: string }>
}

export default async function AdminRaffleFlagsPage({ params }: PageProps) {
  await requireAdmin()
  const { id } = await params
  const campaign = await getCampaignById(id)
  if (!campaign) notFound()

  const admin = createSupabaseAdminClient()
  const { data: flags } = await admin
    .from('raffle_flags')
    .select('*, profiles(phone, display_name), staff_users(staff_name)')
    .eq('campaign_id', campaign.id)
    .order('status', { ascending: true })
    .order('created_at', { ascending: false })
    .limit(200)

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-5 py-8">
      <div>
        <Link href={`/admin/raffle/${campaign.id}`} className="text-sm text-gray-500 hover:text-gray-900">
          ← Назад к кампании
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          Флаги подозрительной активности — {campaign.title}
        </h1>
        <p className="mt-1 text-xs text-gray-500">
          Автобана нет — решение принимает админ. Пороги берутся из конфига кампании: pair_days ≥{' '}
          {campaign.config.flag_same_pair_days}, staff_hourly &gt; {campaign.config.flag_staff_hourly}
          , referrals_same_device ≥ {campaign.config.flag_referrals_same_device}.
        </p>
      </div>

      {!flags || flags.length === 0 ? (
        <Card padding="lg">
          <p className="text-center text-sm text-gray-500">Флагов пока нет.</p>
        </Card>
      ) : (
        <div className="space-y-3">
          {(flags as Array<Record<string, unknown>>).map((f) => {
            const prof = (Array.isArray(f.profiles) ? f.profiles[0] : f.profiles) as {
              phone?: string
              display_name?: string
            } | null
            const staff = (Array.isArray(f.staff_users) ? f.staff_users[0] : f.staff_users) as {
              staff_name?: string
            } | null
            return (
              <Card key={String(f.id)} padding="md">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge color={f.status === 'open' ? 'accent' : 'green'}>
                        {String(f.status)}
                      </Badge>
                      <span className="text-sm font-semibold text-neutral-900">
                        {FLAG_TITLES[String(f.type)] ?? String(f.type)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-gray-600">
                      {prof ? `Пользователь: ${prof.display_name || '—'} (${prof.phone || '—'})` : ''}
                      {prof && staff ? ' · ' : ''}
                      {staff ? `Сотрудник: ${staff.staff_name}` : ''}
                    </p>
                    <p className="mt-1 font-mono text-[11px] text-gray-500">
                      {JSON.stringify(f.details)} · {formatAlmatyDate(String(f.created_at))}
                    </p>
                  </div>
                  {f.status === 'open' ? (
                    <form action={resolveFlagAction}>
                      <input type="hidden" name="campaign_id" value={campaign.id} />
                      <input type="hidden" name="flag_id" value={String(f.id)} />
                      <button
                        type="submit"
                        className="rounded-xl border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50"
                      >
                        Отметить проверенным
                      </button>
                    </form>
                  ) : null}
                </div>
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}
