import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireAdmin } from '@/lib/admin'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { getCampaignById, loadCampaignRankedEntries } from '@/lib/raffle/service'
import { formatAlmatyDate, formatPointsCount, maskParticipantName } from '@/lib/raffle/format'
import {
  expireUnclaimedWinnersAction,
  freezeDrawAction,
  publishDrawResultsAction,
  replaceWinnerAction,
  runDrawAction,
  updateWinnerStatusAction,
} from '../../actions'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

export const dynamic = 'force-dynamic'

type PageProps = {
  params: Promise<{ id: string }>
  searchParams: Promise<{ saved?: string; error?: string }>
}

export default async function AdminRaffleDrawPage({ params, searchParams }: PageProps) {
  const { isFinance } = await requireAdmin()
  const { id } = await params
  const { saved, error } = await searchParams
  const campaign = await getCampaignById(id)
  if (!campaign) notFound()

  const admin = createSupabaseAdminClient()
  const [{ data: draw }, { count: pendingReviews }, { count: openFlags }, rankedPreview] =
    await Promise.all([
      admin
        .from('raffle_draws')
        .select('*')
        .eq('campaign_id', campaign.id)
        .maybeSingle<{
          id: string
          snapshot_csv: string
          snapshot_hash: string
          seed: string | null
          algorithm_version: string
          last_draw_index: number
          frozen_at: string
          run_at: string | null
          published_at: string | null
        }>(),
      admin
        .from('venue_reviews')
        .select('id', { count: 'exact', head: true })
        .eq('campaign_id', campaign.id)
        .eq('moderation_status', 'pending'),
      admin
        .from('raffle_flags')
        .select('id', { count: 'exact', head: true })
        .eq('campaign_id', campaign.id)
        .eq('status', 'open'),
      loadCampaignRankedEntries(campaign.id),
    ])

  let winners: Array<Record<string, unknown>> = []
  if (draw) {
    const { data: wRows } = await admin
      .from('raffle_winners')
      .select(
        'id, participant_id, prize_type, prize_name, prize_value_kzt, rank, draw_index, points, status, claim_deadline_at, claim_full_name, claim_submitted_at, awarded_at, note, raffle_participants(participant_number, publicity_consent, profiles(phone, display_name))',
      )
      .eq('draw_id', draw.id)
      .order('prize_type', { ascending: false })
      .order('rank', { ascending: true })
      .order('draw_index', { ascending: true })
    winners = (wRows ?? []) as Array<Record<string, unknown>>
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-5 py-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href={`/admin/raffle/${campaign.id}`} className="text-sm text-gray-500 hover:text-gray-900">
            ← Назад к кампании
          </Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">
            Розыгрыш призов — {campaign.title}
          </h1>
          <p className="mt-1 text-xs text-gray-500">
            Главных призов: {campaign.config.top_winners_count} · Случайных призов:{' '}
            {campaign.config.random_winners_count} · Активных участников с баллами:{' '}
            {rankedPreview.length}
          </p>
        </div>

        {isFinance ? (
          <Link
            href={`/admin/raffle/${campaign.id}/finance`}
            className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
          >
            Раздел финансов (ИИН и CSV бухгалтерии) →
          </Link>
        ) : null}
      </div>

      {saved ? (
        <div className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          Выполнено ({saved}) ✓
        </div>
      ) : null}
      {error ? (
        <div className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      ) : null}

      <Card padding="md" className="space-y-1 text-xs text-gray-700">
        <p className="font-semibold text-gray-900">Чек-лист перед заморозкой:</p>
        <p>
          • Очередь модерации отзывов:{' '}
          <strong className={pendingReviews ? 'text-amber-700' : 'text-emerald-700'}>
            {pendingReviews ?? 0} ждут проверки
          </strong>
        </p>
        <p>
          • Открытых флагов накрутки:{' '}
          <strong className={openFlags ? 'text-amber-700' : 'text-emerald-700'}>
            {openFlags ?? 0}
          </strong>
        </p>
        <p>
          • Статус кампании: <strong>{campaign.status}</strong> (рекомендуется{' '}
          <code>closed</code> после автопрокрута).
        </p>
      </Card>

      {/* Шаг 1: Заморозка снапшота */}
      <Card padding="lg" className="space-y-3">
        <h2 className="text-base font-semibold text-gray-900">1. Заморозка снапшота и SHA-256</h2>
        {draw ? (
          <div className="space-y-2 text-xs">
            <p className="text-gray-600">
              Заморожен: <strong>{formatAlmatyDate(draw.frozen_at)}</strong>
            </p>
            <p className="break-all rounded-lg bg-neutral-100 px-3 py-2 font-mono text-neutral-900">
              SHA-256: {draw.snapshot_hash}
            </p>
            <div className="flex flex-wrap gap-2">
              <a
                href={`/api/admin/raffle/${campaign.id}/export?kind=snapshot`}
                className="rounded-lg border border-gray-200 px-3 py-1.5 font-medium text-gray-800 hover:bg-gray-50"
              >
                ↓ Скачать snapshot CSV
              </a>
              {!draw.run_at ? (
                <form action={freezeDrawAction}>
                  <input type="hidden" name="campaign_id" value={campaign.id} />
                  <button
                    type="submit"
                    className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 font-medium text-amber-900 hover:bg-amber-100"
                  >
                    Перезаморозить снапшот (до эфира)
                  </button>
                </form>
              ) : null}
            </div>
          </div>
        ) : (
          <form action={freezeDrawAction}>
            <input type="hidden" name="campaign_id" value={campaign.id} />
            <button
              type="submit"
              className="rounded-xl bg-neutral-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800"
            >
              Заморозить снапшот ({rankedPreview.length} участников)
            </button>
          </form>
        )}
      </Card>

      {/* Шаг 2: Ввод сида и запуск */}
      <Card padding="lg" className="space-y-3">
        <h2 className="text-base font-semibold text-gray-900">
          2. Запуск розыгрыша призов с сидом (в прямом эфире)
        </h2>
        {!draw ? (
          <p className="text-xs text-gray-500">Сначала выполните шаг 1 — заморозьте снапшот.</p>
        ) : draw.run_at ? (
          <div className="text-sm text-gray-700">
            <p>
              Розыгрыш призов проведён {formatAlmatyDate(draw.run_at)} · Сид:{' '}
              <code className="rounded bg-neutral-100 px-2 py-0.5 font-bold">{draw.seed}</code> ·
              Последний шаг случайного выбора: <code>i = {draw.last_draw_index}</code>
            </p>
          </div>
        ) : (
          <form action={runDrawAction} className="flex flex-wrap gap-2">
            <input type="hidden" name="campaign_id" value={campaign.id} />
            <input
              name="seed"
              required
              placeholder="Например: 4-2-6-1-5 (число с кубиков в эфире)"
              className="min-w-[260px] flex-1 rounded-xl border border-gray-200 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              className="rounded-xl bg-[#DC4F40] px-5 py-2 text-sm font-semibold text-white hover:opacity-95"
            >
              Запустить розыгрыш призов
            </button>
          </form>
        )}
      </Card>

      {/* Шаг 3: Победители, проверка и замена */}
      {draw?.run_at ? (
        <Card padding="lg" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-gray-900">
              3. Победители ({winners.length})
            </h2>
            <div className="flex flex-wrap gap-2">
              <form action={expireUnclaimedWinnersAction}>
                <input type="hidden" name="campaign_id" value={campaign.id} />
                <button
                  type="submit"
                  className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100"
                >
                  Заменить просрочивших срок ({campaign.config.prize_claim_days} дн.)
                </button>
              </form>
              <form action={publishDrawResultsAction}>
                <input type="hidden" name="campaign_id" value={campaign.id} />
                <button
                  type="submit"
                  className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  {draw.published_at
                    ? 'Опубликовано (отправить пуши повторно)'
                    : 'Опубликовать итоги акции и отправить пуши'}
                </button>
              </form>
            </div>
          </div>

          <div className="space-y-3">
            {winners.map((w) => {
              const part = (
                Array.isArray(w.raffle_participants)
                  ? w.raffle_participants[0]
                  : w.raffle_participants
              ) as {
                participant_number?: number
                publicity_consent?: boolean
                profiles?:
                  | { phone?: string; display_name?: string }
                  | Array<{ phone?: string; display_name?: string }>
              } | null
              const prof = part?.profiles
                ? Array.isArray(part.profiles)
                  ? part.profiles[0]
                  : part.profiles
                : null

              return (
                <div
                  key={String(w.id)}
                  className="rounded-xl border border-gray-200 bg-white p-4 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge color={w.prize_type === 'top' ? 'accent' : 'dark'}>
                        {(w.prize_name as string | null) ||
                          (w.prize_type === 'top'
                            ? `Главный приз #${Number(w.rank ?? 1)}`
                            : `Случайный (i=${Number(w.draw_index ?? 0)})`)}
                      </Badge>
                      <span className="font-semibold text-neutral-900">
                        {maskParticipantName(
                          prof?.display_name,
                          Number(part?.participant_number ?? 0),
                          Boolean(part?.publicity_consent),
                        )}
                      </span>
                      <span className="font-mono text-xs text-gray-500">{prof?.phone ?? '—'}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold tabular-nums">
                        {formatPointsCount(Number(w.points))}
                      </span>
                      <Badge
                        color={
                          w.status === 'verified' || w.status === 'awarded'
                            ? 'green'
                            : w.status === 'disqualified'
                              ? 'accent'
                              : 'blue'
                        }
                      >
                        {String(w.status)}
                      </Badge>
                    </div>
                  </div>

                  <p className="mt-1.5 text-xs text-gray-600">
                    Данные получения приза:{' '}
                    {w.claim_submitted_at ? (
                      <span className="font-medium text-emerald-700">
                        заполнены ({String(w.claim_full_name ?? 'ФИО')},{' '}
                        {formatAlmatyDate(String(w.claim_submitted_at))}) — ИИН доступен только роли
                        финансов
                      </span>
                    ) : w.claim_deadline_at ? (
                      <span>ожидаем до {formatAlmatyDate(String(w.claim_deadline_at))}</span>
                    ) : (
                      <span>не заполнены</span>
                    )}
                  </p>

                  {w.note ? (
                    <p className="mt-1 text-xs text-gray-500">Заметка: {String(w.note)}</p>
                  ) : null}

                  {w.status !== 'disqualified' ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {w.status !== 'verified' && w.status !== 'awarded' ? (
                        <form action={updateWinnerStatusAction}>
                          <input type="hidden" name="campaign_id" value={campaign.id} />
                          <input type="hidden" name="winner_id" value={String(w.id)} />
                          <input type="hidden" name="status" value="verified" />
                          <button
                            type="submit"
                            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white"
                          >
                            Подтвердить (verified)
                          </button>
                        </form>
                      ) : null}
                      {w.status !== 'awarded' ? (
                        <form action={updateWinnerStatusAction}>
                          <input type="hidden" name="campaign_id" value={campaign.id} />
                          <input type="hidden" name="winner_id" value={String(w.id)} />
                          <input type="hidden" name="status" value="awarded" />
                          <button
                            type="submit"
                            className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50"
                          >
                            Приз вручён (awarded)
                          </button>
                        </form>
                      ) : null}
                      <form action={replaceWinnerAction} className="flex flex-wrap gap-1.5">
                        <input type="hidden" name="campaign_id" value={campaign.id} />
                        <input type="hidden" name="winner_id" value={String(w.id)} />
                        <input
                          name="note"
                          placeholder="Причина снятия"
                          className="rounded-lg border border-gray-200 px-2.5 py-1 text-xs"
                        />
                        <button
                          type="submit"
                          className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700"
                        >
                          Снять и заменить
                        </button>
                      </form>
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>

          <div className="pt-2 text-xs text-gray-500">
            Публичная страница итогов акции:{' '}
            <Link href={`/raffle/${campaign.slug}/results`} className="underline">
              /raffle/{campaign.slug}/results
            </Link>
          </div>
        </Card>
      ) : null}
    </div>
  )
}
