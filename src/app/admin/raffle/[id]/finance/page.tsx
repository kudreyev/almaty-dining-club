import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireFinance } from '@/lib/admin'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { getCampaignById } from '@/lib/raffle/service'
import { formatAlmatyDate, formatKzt } from '@/lib/raffle/format'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { FinanceIinViewer } from '@/components/raffle/finance-iin-viewer'

export const dynamic = 'force-dynamic'

type PageProps = {
  params: Promise<{ id: string }>
}

export default async function AdminRaffleFinancePage({ params }: PageProps) {
  await requireFinance()
  const { id } = await params
  const campaign = await getCampaignById(id)
  if (!campaign) notFound()

  const admin = createSupabaseAdminClient()
  const { data: winners } = await admin
    .from('raffle_winners')
    .select(
      'id, prize_type, prize_name, prize_value_kzt, status, claim_full_name, claim_iin_encrypted, claim_submitted_at, awarded_at, profiles(phone)',
    )
    .eq('campaign_id', campaign.id)
    .in('status', ['pending_verification', 'verified', 'awarded'])
    .order('created_at', { ascending: true })

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-5 py-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href={`/admin/raffle/${campaign.id}`} className="text-sm text-gray-500 hover:text-gray-900">
            ← Назад к кампании
          </Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">
            Финансы и бухгалтерия — {campaign.title}
          </h1>
          <p className="mt-1 text-xs text-gray-500">
            Доступ только для роли финансов. Каждый просмотр ИИН и выгрузка CSV записываются в
            неизменяемый журнал аудита. Налоги рассчитываются бухгалтером вручную.
          </p>
        </div>

        <a
          href={`/api/admin/raffle/${campaign.id}/export?kind=accounting`}
          className="rounded-xl bg-[#DC4F40] px-4 py-2 text-xs font-semibold text-white hover:opacity-95"
        >
          ↓ Скачать CSV для бухгалтерии
        </a>
      </div>

      <Card padding="none" className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-gray-100 bg-gray-50 text-xs text-gray-500">
            <tr>
              <th className="px-4 py-3">ФИО</th>
              <th className="px-4 py-3">Телефон</th>
              <th className="px-4 py-3">ИИН</th>
              <th className="px-4 py-3">Приз</th>
              <th className="px-4 py-3">Стоимость</th>
              <th className="px-4 py-3">Статус / Дата вручения</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {((winners ?? []) as Array<Record<string, unknown>>).map((w) => {
              const prof = (Array.isArray(w.profiles) ? w.profiles[0] : w.profiles) as {
                phone?: string | null
              } | null
              return (
                <tr key={String(w.id)}>
                  <td className="px-4 py-3 font-medium text-neutral-900">
                    {(w.claim_full_name as string | null) ?? (
                      <span className="text-xs text-gray-400">Ожидает заполнения</span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-gray-600">
                    {prof?.phone ?? '—'}
                  </td>
                  <td className="px-4 py-3">
                    <FinanceIinViewer
                      campaignId={campaign.id}
                      winnerId={String(w.id)}
                      hasIin={Boolean(w.claim_iin_encrypted)}
                    />
                  </td>
                  <td className="px-4 py-3 text-xs text-neutral-800">
                    {(w.prize_name as string | null) ?? String(w.prize_type)}
                  </td>
                  <td className="px-4 py-3 font-medium tabular-nums">
                    {formatKzt(Number(w.prize_value_kzt ?? 0))}
                  </td>
                  <td className="px-4 py-3 text-xs">
                    <Badge color={w.status === 'awarded' ? 'green' : 'blue'}>
                      {String(w.status)}
                    </Badge>
                    {w.awarded_at ? (
                      <div className="mt-1 text-gray-500">
                        {formatAlmatyDate(String(w.awarded_at))}
                      </div>
                    ) : null}
                  </td>
                </tr>
              )
            })}
            {!winners || winners.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-sm text-gray-400">
                  Победителей пока нет.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Card>
    </div>
  )
}
