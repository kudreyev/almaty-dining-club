import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getCampaignBySlug, loadPublicResults } from '@/lib/raffle/service'
import { formatAlmatyDate, formatPointsCount } from '@/lib/raffle/format'
import { CAMPAIGN_COPY } from '@/lib/raffle/copy'
import { logAnalyticsEvent } from '@/lib/analytics'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

export const dynamic = 'force-dynamic'

type PageProps = {
  params: Promise<{ slug: string }>
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params
  const campaign = await getCampaignBySlug(slug)
  return {
    title: campaign
      ? `${CAMPAIGN_COPY.resultsTitle}: ${campaign.title} — KudaClub`
      : `${CAMPAIGN_COPY.resultsTitle} — KudaClub`,
  }
}

export default async function RaffleResultsPage({ params }: PageProps) {
  const { slug } = await params
  const campaign = await getCampaignBySlug(slug)
  if (!campaign || campaign.status === 'draft') notFound()

  void logAnalyticsEvent({
    event_name: 'results_view',
    meta: { campaign_id: campaign.id, campaign_slug: campaign.slug },
  })

  const results = await loadPublicResults(campaign)

  return (
    <div className="mx-auto max-w-2xl space-y-6 px-5 py-8">
      <div>
        <Link
          href={`/raffle/${campaign.slug}`}
          className="text-sm font-medium text-neutral-500 hover:text-neutral-900"
        >
          ← Назад к акции
        </Link>
        <h1 className="mt-2 text-2xl font-bold tracking-tight text-neutral-900 sm:text-3xl">
          {CAMPAIGN_COPY.resultsTitle}: {campaign.title}
        </h1>
        <p className="mt-1 text-sm text-neutral-500">
          Прямой эфир: {formatAlmatyDate(campaign.draw_at)}
        </p>
      </div>

      {!results ? (
        <Card padding="lg">
          <h2 className="text-lg font-semibold text-neutral-900">Итоги ещё не подведены</h2>
          <p className="mt-2 text-sm text-neutral-600">
            Перед прямым эфиром здесь появится SHA-256 хэш замороженного снапшота участников, а
            после эфира — победители, сид и обезличенный снапшот для независимой проверки.
          </p>
        </Card>
      ) : (
        <>
          <Card padding="lg">
            <h2 className="text-lg font-semibold text-neutral-900">Победители</h2>
            {results.winners.length === 0 ? (
              <p className="mt-2 text-sm text-neutral-600">
                {results.draw.run_at
                  ? 'Идёт проверка победителей перед публикацией.'
                  : 'Снапшот заморожен, ждём прямой эфир для ввода сида.'}
              </p>
            ) : (
              <ul className="mt-4 divide-y divide-neutral-100">
                {results.winners.map((w) => (
                  <li key={w.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge color={w.prize_type === 'top' ? 'accent' : 'dark'}>
                          {w.prize_name ||
                            (w.prize_type === 'top'
                              ? `Главный приз #${w.rank ?? 1}`
                              : `Случайный приз (шаг i=${w.draw_index})`)}
                        </Badge>
                        <span className="font-semibold text-neutral-900">{w.display_name}</span>
                      </div>
                      <p className="mt-0.5 font-mono text-[11px] text-neutral-400">
                        id: {w.participant_id}
                      </p>
                    </div>
                    <span className="shrink-0 font-semibold tabular-nums text-neutral-800">
                      {formatPointsCount(w.points)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card padding="lg" className="space-y-4">
            <h2 className="text-lg font-semibold text-neutral-900">Проверка честности</h2>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-neutral-500">
                SHA-256 хэш снапшота (заморожен {formatAlmatyDate(results.draw.frozen_at)})
              </p>
              <p className="mt-1 break-all rounded-lg bg-neutral-100 px-3 py-2 font-mono text-xs text-neutral-900">
                {results.draw.snapshot_hash}
              </p>
            </div>

            {results.draw.seed ? (
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-neutral-500">
                  Сид из прямого эфира
                </p>
                <p className="mt-1 rounded-lg bg-neutral-100 px-3 py-2 font-mono text-sm font-semibold text-neutral-900">
                  {results.draw.seed}
                </p>
              </div>
            ) : null}

            <div className="text-xs leading-relaxed text-neutral-600">
              <p className="font-semibold text-neutral-800">
                Алгоритм ({results.draw.algorithm_version}):
              </p>
              <ol className="mt-1.5 list-decimal space-y-1 pl-4">
                <li>
                  Снапшот содержит всех активных участников с баллами &gt; 0 в формате{' '}
                  <code>participant_id,points,reached_at,first_action_at</code>, отсортированных по
                  возрастанию <code>participant_id</code>.
                </li>
                <li>
                  Главный приз ({campaign.config.top_winners_count}) — лидер(ы) по{' '}
                  <code>points DESC, reached_at ASC, first_action_at ASC, participant_id ASC</code>.
                </li>
                <li>
                  Случайные призы ({campaign.config.random_winners_count}) — выбор без возвращения
                  из остальных участников: на шаге <code>i = 1, 2, …</code> вычисляется{' '}
                  <code>r = int(sha256(&quot;{'{seed}:{i}'}&quot;), 16) % sum(points)</code> и
                  выбирается участник, в диапазон баллов которого попал <code>r</code>.
                </li>
                <li>
                  При замене снятого случайного победителя последовательность продолжается с{' '}
                  <code>i + 1</code> по тому же сиду (прежние победители исключены из пула).
                </li>
              </ol>
            </div>

            {results.draw.snapshot_csv ? (
              <details className="rounded-xl border border-neutral-200 p-3">
                <summary className="cursor-pointer text-sm font-medium text-neutral-800">
                  Обезличенный снапшот CSV (для перепроверки SHA-256 и сида)
                </summary>
                <pre className="mt-3 max-h-80 overflow-auto rounded-lg bg-neutral-900 p-3 font-mono text-[11px] leading-relaxed text-neutral-100">
                  {results.draw.snapshot_csv}
                </pre>
              </details>
            ) : null}
          </Card>
        </>
      )}
    </div>
  )
}
