import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { getGuestAccess } from '@/lib/guest-access'
import { getCurrentCity } from '@/lib/current-city'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import {
  getCampaignBySlug,
  getGuestCampaignSummary,
  getLeaderboardPayload,
} from '@/lib/raffle/service'
import { formatAlmatyDate, formatPointsCount } from '@/lib/raffle/format'
import { buildCampaignRulesParagraphs, CAMPAIGN_COPY } from '@/lib/raffle/copy'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { RaffleClient } from '@/components/raffle/raffle-client'

export const dynamic = 'force-dynamic'

type PageProps = {
  params: Promise<{ slug: string }>
  searchParams: Promise<{ ref?: string; ref_code?: string }>
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params
  const campaign = await getCampaignBySlug(slug)
  if (!campaign) {
    return { title: `${CAMPAIGN_COPY.screenTitle} — KudaClub` }
  }
  return {
    title: `${campaign.title} — KudaClub`,
    description:
      'Крутите колесо за визиты, приглашённых друзей и отзывы с фото. Набирайте баллы и участвуйте в акции КудаКлаба на КудаФесте.',
  }
}

export default async function RafflePage({ params, searchParams }: PageProps) {
  const [{ slug }, sp] = await Promise.all([params, searchParams])
  const campaign = await getCampaignBySlug(slug)
  if (!campaign || campaign.status === 'draft') notFound()

  const refFromUrl = (sp.ref_code ?? sp.ref ?? '').trim().slice(0, 128) || null
  const [access, city] = await Promise.all([getGuestAccess(), getCurrentCity()])

  let venuesHref = `/${city}`
  if (campaign.event_id) {
    const admin = createSupabaseAdminClient()
    const { data: ev } = await admin
      .from('events')
      .select('slug, city')
      .eq('id', campaign.event_id)
      .maybeSingle<{ slug: string; city: string }>()
    if (ev) {
      venuesHref = `/${ev.city}/${ev.slug}`
    }
  }

  // Гость без подтверждённого телефона — показываем промо, призы, правила и текущий рейтинг
  if (access.kind !== 'member') {
    const leaderboard = await getLeaderboardPayload({ campaign })
    const loginParams = new URLSearchParams({ next: `/raffle/${campaign.slug}` })
    if (refFromUrl) loginParams.set('ref', refFromUrl)
    const loginHref = `/login?${loginParams.toString()}`
    const rules = buildCampaignRulesParagraphs({
      config: campaign.config,
      spinDeadlineAt: campaign.spin_deadline_at,
      drawAt: campaign.draw_at,
    })

    return (
      <div className="mx-auto max-w-2xl space-y-6 px-5 py-8">
        <div className="rounded-3xl bg-[#DC4F40] p-6 text-white shadow-sm">
          <span className="inline-flex rounded-full bg-white/15 px-3 py-1 text-xs font-semibold uppercase tracking-wide">
            {CAMPAIGN_COPY.screenTitle}
          </span>
          <h1 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">{campaign.title}</h1>
          <p className="mt-2 text-sm text-white/90">
            Крутить колесо до <strong>{formatAlmatyDate(campaign.spin_deadline_at)}</strong> · Эфир:{' '}
            <strong>{formatAlmatyDate(campaign.draw_at)}</strong>
          </p>
          {campaign.prizes_summary ? (
            <p className="mt-2 text-sm text-white/85">{campaign.prizes_summary}</p>
          ) : null}
          <div className="mt-5 flex flex-wrap gap-3">
            <Link
              href={loginHref}
              className="inline-flex items-center justify-center rounded-xl bg-white px-5 py-3 text-sm font-semibold text-[#DC4F40] transition-opacity hover:opacity-95"
            >
              Войти и участвовать
            </Link>
            <Link
              href={venuesHref}
              className="inline-flex items-center justify-center rounded-xl bg-white/15 px-4 py-3 text-sm font-medium text-white hover:bg-white/20"
            >
              Заведения КудаФеста
            </Link>
          </div>
        </div>

        {/* Список призов из config.prizes */}
        {campaign.config.prizes.length > 0 ? (
          <Card padding="md">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">
              Призы акции
            </h2>
            <ul className="mt-2.5 divide-y divide-neutral-100">
              {campaign.config.prizes
                .filter((p) => p.count > 0)
                .map((prize, idx) => (
                  <li key={`${prize.type}-${idx}`} className="flex items-center justify-between py-2 text-sm">
                    <div className="flex items-center gap-2">
                      <Badge color={prize.type === 'top' ? 'accent' : 'default'}>
                        {prize.type === 'top' ? 'Лидеру по баллам' : 'Случайный выбор'}
                      </Badge>
                      <span className="font-medium text-neutral-900">
                        {prize.name || (prize.type === 'top' ? 'Главный приз' : 'Приз акции')}
                      </span>
                    </div>
                    <span className="shrink-0 font-semibold tabular-nums text-neutral-700">
                      {prize.count} шт.
                    </span>
                  </li>
                ))}
            </ul>
          </Card>
        ) : null}

        {/* Правила акции (раздел 16.1) + реквизиты организатора */}
        <Card padding="lg" className="space-y-3 text-sm leading-relaxed text-neutral-700">
          <h2 className="text-lg font-semibold text-neutral-900">{rules.title}</h2>
          <p className="font-medium text-neutral-900">{rules.intro}</p>
          <div>
            <p className="font-semibold text-neutral-900">Как получить прокруты:</p>
            <ul className="mt-1 list-disc space-y-1.5 pl-5">
              {rules.howToEarn.map((line, idx) => (
                <li key={idx}>{line}</li>
              ))}
            </ul>
          </div>
          <p>{rules.wheelAndOdds}</p>
          <div>
            <p className="font-semibold text-neutral-900">Призы:</p>
            <ul className="mt-1 list-disc space-y-1.5 pl-5">
              {rules.prizesBullets.map((line, idx) => (
                <li key={idx}>{line}</li>
              ))}
            </ul>
          </div>
          <p className="text-xs text-neutral-600">{rules.fairPlay}</p>
          <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3 text-xs text-neutral-700">
            <p>
              <strong>Организатор:</strong> {campaign.config.organizer.name || 'уточняется'}, БИН{' '}
              {campaign.config.organizer.bin || 'уточняется'},{' '}
              {campaign.config.organizer.address || 'уточняется'}
            </p>
            <p className="mt-1">
              <strong>Контакт для вопросов и жалоб:</strong>{' '}
              {campaign.config.organizer.contact || 'уточняется'}
            </p>
          </div>
          <Button href={loginHref} className="mt-2 w-full">
            Зарегистрироваться за 30 секунд
          </Button>
        </Card>

        {leaderboard.top.length > 0 ? (
          <Card padding="none" className="overflow-hidden">
            <div className="border-b border-neutral-100 px-4 py-3">
              <h2 className="text-base font-semibold text-neutral-900">
                Текущий Топ-{leaderboard.leaderboard_size}
              </h2>
            </div>
            <ul className="divide-y divide-neutral-100">
              {leaderboard.top.map((row) => (
                <li
                  key={row.rank}
                  className="flex items-center justify-between px-4 py-3 text-sm"
                >
                  <div className="flex items-center gap-3">
                    <span className="w-6 text-center font-semibold text-neutral-500">
                      {row.rank === 1 ? '🏆' : `${row.rank}.`}
                    </span>
                    <span className="font-medium text-neutral-900">{row.display_name}</span>
                  </div>
                  <span className="font-semibold tabular-nums text-neutral-900">
                    {formatPointsCount(row.points)}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}

        <div className="text-center text-xs text-neutral-500">
          <Link href={`/raffle/${campaign.slug}/results`} className="underline hover:text-neutral-800">
            {CAMPAIGN_COPY.resultsTitle} и проверка честности
          </Link>
        </div>
      </div>
    )
  }

  const [summary, leaderboard] = await Promise.all([
    getGuestCampaignSummary(campaign, access.user.id),
    getLeaderboardPayload({ campaign, viewerUserId: access.user.id }),
  ])

  return (
    <div className="mx-auto max-w-2xl px-5 py-8">
      <RaffleClient
        initialMe={summary}
        initialLeaderboard={leaderboard}
        venuesHref={venuesHref}
      />
    </div>
  )
}
