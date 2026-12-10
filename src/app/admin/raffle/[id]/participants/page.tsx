import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireAdmin } from '@/lib/admin'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { getCampaignById } from '@/lib/raffle/service'
import { formatAlmatyDate, formatPointsCount, maskParticipantName } from '@/lib/raffle/format'
import {
  DISQUALIFY_REASON_CODES,
  DISQUALIFY_REASON_LABELS,
  formatDisqualifyReasonText,
} from '@/lib/raffle/reasons'
import { annulVisitAction, toggleDisqualifyParticipant } from '../../actions'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

export const dynamic = 'force-dynamic'

type PageProps = {
  params: Promise<{ id: string }>
  searchParams: Promise<{ q?: string; selected?: string; error?: string }>
}

export default async function AdminRaffleParticipantsPage({ params, searchParams }: PageProps) {
  await requireAdmin()
  const { id } = await params
  const { q, selected, error } = await searchParams
  const campaign = await getCampaignById(id)
  if (!campaign) notFound()

  const admin = createSupabaseAdminClient()
  const [{ data: participants }, { data: spins }, { data: openFlags }] = await Promise.all([
    admin
      .from('raffle_participants')
      .select(
        'id, user_id, participant_number, first_action_at, rules_version, rules_accepted_at, age_confirmed_at, publicity_consent, publicity_consent_at, status, disqualify_reason_code, status_reason, profiles(phone, display_name)',
      )
      .eq('campaign_id', campaign.id)
      .order('participant_number', { ascending: true })
      .limit(2000),
    admin
      .from('raffle_spins')
      .select('user_id, status, points')
      .eq('campaign_id', campaign.id)
      .limit(50_000),
    admin
      .from('raffle_flags')
      .select('user_id')
      .eq('campaign_id', campaign.id)
      .eq('status', 'open'),
  ])

  const statsByUser = new Map<string, { available: number; spun: number; points: number }>()
  for (const s of (spins ?? []) as Array<{
    user_id: string
    status: string
    points: number | null
  }>) {
    const cur = statsByUser.get(s.user_id) ?? { available: 0, spun: 0, points: 0 }
    if (s.status === 'available') cur.available += 1
    if (s.status === 'spun') {
      cur.spun += 1
      cur.points += s.points ?? 0
    }
    statsByUser.set(s.user_id, cur)
  }

  const flaggedUsers = new Set(
    (openFlags ?? [])
      .map((f: { user_id: string | null }) => f.user_id)
      .filter((x): x is string => Boolean(x)),
  )

  const query = (q ?? '').trim().toLowerCase()
  const rows = ((participants ?? []) as Array<Record<string, unknown>>)
    .map((p) => {
      const prof = (Array.isArray(p.profiles) ? p.profiles[0] : p.profiles) as {
        phone?: string | null
        display_name?: string | null
      } | null
      const st = statsByUser.get(String(p.user_id)) ?? { available: 0, spun: 0, points: 0 }
      const pubConsent = Boolean(p.publicity_consent)
      return {
        id: String(p.id),
        user_id: String(p.user_id),
        participant_number: Number(p.participant_number),
        phone: prof?.phone ?? '',
        display_name: prof?.display_name ?? null,
        masked_name: maskParticipantName(
          prof?.display_name,
          Number(p.participant_number),
          pubConsent,
          prof?.phone,
        ),
        publicity_consent: pubConsent,
        rules_version: (p.rules_version as string | null) ?? null,
        rules_accepted_at: (p.rules_accepted_at as string | null) ?? null,
        age_confirmed_at: (p.age_confirmed_at as string | null) ?? null,
        status: String(p.status) as 'active' | 'disqualified',
        disqualify_reason_code: (p.disqualify_reason_code as string | null) ?? null,
        status_reason: (p.status_reason as string | null) ?? null,
        first_action_at: String(p.first_action_at),
        hasFlag: flaggedUsers.has(String(p.user_id)),
        ...st,
      }
    })
    .filter((r) => {
      if (!query) return true
      return (
        r.phone.toLowerCase().includes(query) ||
        (r.display_name ?? '').toLowerCase().includes(query) ||
        String(r.participant_number).includes(query) ||
        r.user_id.toLowerCase().includes(query)
      )
    })
    .sort((a, b) => b.points - a.points || a.participant_number - b.participant_number)

  const selectedParticipant = selected ? rows.find((r) => r.id === selected) ?? null : null

  let detailVisits: Array<Record<string, unknown>> = []
  let detailReferrals: Array<Record<string, unknown>> = []
  let detailReviews: Array<Record<string, unknown>> = []
  let detailFlags: Array<Record<string, unknown>> = []

  if (selectedParticipant) {
    const [vRes, rRes, revRes, fRes] = await Promise.all([
      admin
        .from('raffle_visits')
        .select('*, restaurants(restaurant_name), staff_users(staff_name)')
        .eq('campaign_id', campaign.id)
        .eq('user_id', selectedParticipant.user_id)
        .order('confirmed_at', { ascending: false }),
      admin
        .from('raffle_referrals')
        .select('*, profiles!raffle_referrals_referee_user_id_fkey(phone, display_name)')
        .eq('campaign_id', campaign.id)
        .eq('referrer_user_id', selectedParticipant.user_id)
        .order('registered_at', { ascending: false }),
      admin
        .from('venue_reviews')
        .select('*, restaurants(restaurant_name)')
        .eq('campaign_id', campaign.id)
        .eq('user_id', selectedParticipant.user_id)
        .order('created_at', { ascending: false }),
      admin
        .from('raffle_flags')
        .select('*')
        .eq('campaign_id', campaign.id)
        .eq('user_id', selectedParticipant.user_id)
        .order('created_at', { ascending: false }),
    ])
    detailVisits = (vRes.data ?? []) as Array<Record<string, unknown>>
    detailReferrals = (rRes.data ?? []) as Array<Record<string, unknown>>
    detailReviews = (revRes.data ?? []) as Array<Record<string, unknown>>
    detailFlags = (fRes.data ?? []) as Array<Record<string, unknown>>
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-5 py-8">
      <div>
        <Link href={`/admin/raffle/${campaign.id}`} className="text-sm text-gray-500 hover:text-gray-900">
          ← Назад к кампании
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          Участники ({rows.length}) — {campaign.title}
        </h1>
      </div>

      {error ? (
        <div className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      ) : null}

      <form className="flex gap-2">
        <input
          name="q"
          defaultValue={q ?? ''}
          placeholder="Поиск по телефону, имени, номеру участника или user_id…"
          className="flex-1 rounded-xl border border-gray-200 bg-white px-4 py-2 text-sm"
        />
        <button
          type="submit"
          className="rounded-xl bg-neutral-900 px-4 py-2 text-sm font-medium text-white"
        >
          Найти
        </button>
      </form>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="lg:col-span-6">
          <Card padding="none" className="overflow-hidden">
            <ul className="divide-y divide-gray-100">
              {rows.slice(0, 100).map((r) => (
                <li key={r.id}>
                  <Link
                    href={`/admin/raffle/${campaign.id}/participants?${new URLSearchParams({
                      ...(q ? { q } : {}),
                      selected: r.id,
                    }).toString()}`}
                    className={`flex items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-gray-50 ${
                      selected === r.id ? 'bg-amber-50/70' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-neutral-900">
                          #{r.participant_number} {r.display_name || r.masked_name}
                        </span>
                        {r.status === 'disqualified' ? <Badge color="accent">снят</Badge> : null}
                        {r.hasFlag ? <Badge color="blue">флаг</Badge> : null}
                      </div>
                      <p className="mt-0.5 font-mono text-xs text-gray-500">{r.phone}</p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="font-semibold tabular-nums text-neutral-900">
                        {formatPointsCount(r.points)}
                      </p>
                      <p className="text-xs text-gray-500">
                        прокр: {r.available} / {r.spun}
                      </p>
                    </div>
                  </Link>
                </li>
              ))}
              {rows.length === 0 ? (
                <li className="px-4 py-8 text-center text-sm text-gray-500">Участники не найдены.</li>
              ) : null}
            </ul>
          </Card>
        </div>

        <div className="lg:col-span-6">
          {!selectedParticipant ? (
            <Card padding="lg">
              <p className="text-sm text-gray-500">
                Выберите участника слева, чтобы посмотреть его согласия, визиты, приглашения,
                отзывы, флаги и действия.
              </p>
            </Card>
          ) : (
            <div className="space-y-4">
              <Card padding="lg">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-semibold text-neutral-900">
                      Участник #{selectedParticipant.participant_number}{' '}
                      {selectedParticipant.display_name ? `(${selectedParticipant.display_name})` : ''}
                    </h2>
                    <p className="mt-0.5 font-mono text-sm text-gray-600">
                      {selectedParticipant.phone}
                    </p>
                    <p className="mt-1 text-xs text-gray-500">
                      Баллов: <strong>{selectedParticipant.points}</strong> · Доступно прокрутов:{' '}
                      <strong>{selectedParticipant.available}</strong> · Использовано:{' '}
                      <strong>{selectedParticipant.spun}</strong>
                    </p>
                    <p className="mt-0.5 text-xs text-gray-500">
                      Правила (v{selectedParticipant.rules_version ?? '—'}):{' '}
                      {selectedParticipant.rules_accepted_at
                        ? `приняты ${formatAlmatyDate(selectedParticipant.rules_accepted_at)}`
                        : 'не приняты'}{' '}
                      · Возраст:{' '}
                      {selectedParticipant.age_confirmed_at ? 'подтверждён' : 'не подтверждён'} ·
                      Публикация имени: {selectedParticipant.publicity_consent ? 'да' : 'нет'}
                    </p>
                  </div>
                  <Badge color={selectedParticipant.status === 'active' ? 'green' : 'accent'}>
                    {selectedParticipant.status}
                  </Badge>
                </div>

                {selectedParticipant.status === 'disqualified' ? (
                  <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
                    Причина снятия:{' '}
                    {formatDisqualifyReasonText(
                      selectedParticipant.disqualify_reason_code,
                      selectedParticipant.status_reason,
                    )}{' '}
                    (прокруты и баллы заморожены и вернутся при восстановлении).
                  </p>
                ) : null}

                <form action={toggleDisqualifyParticipant} className="mt-4 space-y-2">
                  <input type="hidden" name="campaign_id" value={campaign.id} />
                  <input type="hidden" name="participant_id" value={selectedParticipant.id} />
                  <input
                    type="hidden"
                    name="disqualify"
                    value={selectedParticipant.status === 'active' ? 'true' : 'false'}
                  />
                  {selectedParticipant.status === 'active' ? (
                    <>
                      <select
                        name="reason_code"
                        required
                        defaultValue="multi_account"
                        className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs"
                      >
                        {DISQUALIFY_REASON_CODES.map((code) => (
                          <option key={code} value={code}>
                            {code} — {DISQUALIFY_REASON_LABELS[code]}
                          </option>
                        ))}
                      </select>
                      <div className="flex flex-wrap gap-2">
                        <input
                          name="comment"
                          placeholder="Комментарий (обязателен для other)"
                          className="min-w-[200px] flex-1 rounded-xl border border-gray-200 px-3 py-2 text-xs"
                        />
                        <button
                          type="submit"
                          className="rounded-xl bg-red-600 px-4 py-2 text-xs font-semibold text-white hover:bg-red-700"
                        >
                          Снять с акции
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="flex flex-wrap gap-2">
                      <input
                        name="comment"
                        placeholder="Причина восстановления (опционально)"
                        className="min-w-[200px] flex-1 rounded-xl border border-gray-200 px-3 py-2 text-xs"
                      />
                      <button
                        type="submit"
                        className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
                      >
                        Восстановить участие
                      </button>
                    </div>
                  )}
                </form>
              </Card>

              <Card padding="md">
                <h3 className="text-sm font-semibold text-gray-900">
                  Визиты ({detailVisits.length})
                </h3>
                <div className="mt-3 space-y-2">
                  {detailVisits.map((v) => {
                    const rest = (Array.isArray(v.restaurants) ? v.restaurants[0] : v.restaurants) as {
                      restaurant_name?: string
                    } | null
                    const staff = (Array.isArray(v.staff_users) ? v.staff_users[0] : v.staff_users) as {
                      staff_name?: string
                    } | null
                    return (
                      <div
                        key={String(v.id)}
                        className="rounded-xl border border-gray-100 bg-gray-50/70 p-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-gray-900">
                            {rest?.restaurant_name ?? 'Заведение'} · {String(v.venue_day)}
                          </span>
                          <Badge color={v.status === 'counted' ? 'green' : 'dark'}>
                            {String(v.status)} (+{Number(v.spins_awarded)})
                          </Badge>
                        </div>
                        <p className="mt-1 text-gray-500">
                          {formatAlmatyDate(String(v.confirmed_at))} · сотрудник:{' '}
                          {staff?.staff_name ?? String(v.staff_user_id ?? '—')}
                        </p>
                        {v.status === 'counted' ? (
                          <form action={annulVisitAction} className="mt-2 flex gap-2">
                            <input type="hidden" name="campaign_id" value={campaign.id} />
                            <input
                              type="hidden"
                              name="participant_id"
                              value={selectedParticipant.id}
                            />
                            <input type="hidden" name="visit_id" value={String(v.id)} />
                            <input
                              name="reason"
                              placeholder="Причина аннулирования"
                              className="flex-1 rounded-lg border border-gray-200 bg-white px-2 py-1 text-xs"
                            />
                            <button
                              type="submit"
                              className="rounded-lg bg-red-600 px-2.5 py-1 text-xs font-medium text-white"
                            >
                              Аннулировать визит
                            </button>
                          </form>
                        ) : null}
                      </div>
                    )
                  })}
                  {detailVisits.length === 0 ? (
                    <p className="text-xs text-gray-400">Визитов нет.</p>
                  ) : null}
                </div>
              </Card>

              <Card padding="md">
                <h3 className="text-sm font-semibold text-gray-900">
                  Приглашённые друзья ({detailReferrals.length})
                </h3>
                <ul className="mt-2 space-y-1.5 text-xs">
                  {detailReferrals.map((ref) => (
                    <li key={String(ref.id)} className="flex items-center justify-between">
                      <span>
                        {String(ref.referee_user_id).slice(0, 8)}… · статус:{' '}
                        <b>{String(ref.status)}</b>
                        {ref.referrer_rewarded ? ' (награждён)' : ''}
                      </span>
                      <span className="text-gray-400">
                        {formatAlmatyDate(String(ref.registered_at))}
                      </span>
                    </li>
                  ))}
                  {detailReferrals.length === 0 ? (
                    <li className="text-gray-400">Приглашений нет.</li>
                  ) : null}
                </ul>
              </Card>

              <Card padding="md">
                <h3 className="text-sm font-semibold text-gray-900">
                  Отзывы ({detailReviews.length})
                </h3>
                <ul className="mt-2 space-y-1.5 text-xs">
                  {detailReviews.map((rev) => {
                    const rest = (Array.isArray(rev.restaurants) ? rev.restaurants[0] : rev.restaurants) as {
                      restaurant_name?: string
                    } | null
                    return (
                      <li key={String(rev.id)} className="rounded-lg bg-gray-50 p-2">
                        <p className="font-medium">
                          {rest?.restaurant_name ?? 'Заведение'} · {Number(rev.rating)}★ ·{' '}
                          {String(rev.moderation_status)}
                        </p>
                        <p className="mt-0.5 text-gray-600">{String(rev.body)}</p>
                      </li>
                    )
                  })}
                  {detailReviews.length === 0 ? (
                    <li className="text-gray-400">Отзывов нет.</li>
                  ) : null}
                </ul>
              </Card>

              {detailFlags.length > 0 ? (
                <Card padding="md" className="border-amber-200 bg-amber-50/40">
                  <h3 className="text-sm font-semibold text-amber-900">
                    Флаги ({detailFlags.length})
                  </h3>
                  <ul className="mt-2 space-y-1 text-xs text-amber-900">
                    {detailFlags.map((f) => (
                      <li key={String(f.id)}>
                        <b>{String(f.type)}</b> ({String(f.status)}) — {JSON.stringify(f.details)}
                      </li>
                    ))}
                  </ul>
                </Card>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
