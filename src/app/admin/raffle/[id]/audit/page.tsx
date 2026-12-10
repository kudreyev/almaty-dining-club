import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireAdmin } from '@/lib/admin'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { getCampaignById } from '@/lib/raffle/service'
import { RAFFLE_AUDIT_ACTION_LABELS, type RaffleAuditAction } from '@/lib/raffle/audit'
import { formatAlmatyDate } from '@/lib/raffle/format'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

export const dynamic = 'force-dynamic'

type PageProps = {
  params: Promise<{ id: string }>
}

export default async function AdminRaffleAuditPage({ params }: PageProps) {
  await requireAdmin()
  const { id } = await params
  const campaign = await getCampaignById(id)
  if (!campaign) notFound()

  const admin = createSupabaseAdminClient()
  const { data: logs } = await admin
    .from('raffle_admin_audit')
    .select('*, profiles(phone, display_name)')
    .eq('campaign_id', campaign.id)
    .order('created_at', { ascending: false })
    .limit(500)

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-5 py-8">
      <div>
        <Link href={`/admin/raffle/${campaign.id}`} className="text-sm text-gray-500 hover:text-gray-900">
          ← Назад к кампании
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          Журнал действий — {campaign.title}
        </h1>
        <p className="mt-1 text-xs text-gray-500">
          Записи журнала неизменяемы (append-only). Фиксируются: снятие/восстановление участников,
          аннулирование визитов, решения модерации, изменения конфига и версии правил, заморозка и
          запуск розыгрыша призов, замены победителей и каждый просмотр ИИН.
        </p>
      </div>

      <Card padding="none" className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-gray-100 bg-gray-50 text-gray-500">
            <tr>
              <th className="px-4 py-3">Когда</th>
              <th className="px-4 py-3">Кто</th>
              <th className="px-4 py-3">Действие</th>
              <th className="px-4 py-3">Объект</th>
              <th className="px-4 py-3">Причина / Детали</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {((logs ?? []) as Array<Record<string, unknown>>).map((row) => {
              const prof = (Array.isArray(row.profiles) ? row.profiles[0] : row.profiles) as {
                phone?: string | null
                display_name?: string | null
              } | null
              const action = String(row.action) as RaffleAuditAction
              const label = RAFFLE_AUDIT_ACTION_LABELS[action] ?? action
              return (
                <tr key={String(row.id)}>
                  <td className="whitespace-nowrap px-4 py-3 text-gray-600">
                    {formatAlmatyDate(String(row.created_at))}
                  </td>
                  <td className="px-4 py-3 text-neutral-900">
                    {prof ? (
                      <>
                        <div className="font-medium">{prof.display_name || 'Сотрудник'}</div>
                        <div className="font-mono text-[11px] text-gray-500">{prof.phone}</div>
                      </>
                    ) : (
                      <span className="text-gray-400">Система (авто)</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <Badge color={action === 'iin_viewed' ? 'accent' : 'dark'}>{label}</Badge>
                  </td>
                  <td className="px-4 py-3 font-mono text-[11px] text-gray-500">
                    {row.target_type ? `${String(row.target_type)}:` : ''}
                    {row.target_id ? String(row.target_id).slice(0, 8) : '—'}
                  </td>
                  <td className="px-4 py-3 text-neutral-700">
                    {(row.reason as string | null) ?? '—'}
                  </td>
                </tr>
              )
            })}
            {!logs || logs.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-sm text-gray-400">
                  Записей пока нет.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </Card>
    </div>
  )
}
