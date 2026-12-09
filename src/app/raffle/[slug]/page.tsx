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
import {
  formatAlmatyDate,
  formatFriendsCount,
  formatSpinsCount,
  formatTicketsCount,
} from '@/lib/raffle/format'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { RaffleClient } from '@/components/raffle/raffle-client'

export const dynamic = 'force-dynamic'

type PageProps = {
  params: Promise<{ slug: string }>
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params
  const campaign = await getCampaignBySlug(slug)
  if (!campaign) {
    return { title: 'Розыгрыш КудаФеста — KudaClub' }
  }
  return {
    title: `${campaign.title} — KudaClub`,
    description:
      'Крутите колесо за визиты, приглашённых друзей и отзывы с фото. Главный приз по рейтингу и случайные призы в прямом эфире.',
  }
}

export default async function RafflePage({ params }: PageProps) {
  const { slug } = await params
  const campaign = await getCampaignBySlug(slug)
  if (!campaign || campaign.status === 'draft') notFound()

  const [access, city] = await Promise.all([getGuestAccess(), getCurrentCity()])

  // Ссылка на заведения фестиваля (если кампания привязана к events) или каталог города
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

  // Гость без подтверждённого телефона — показываем промо, правила и текущий рейтинг
  if (access.kind !== 'member') {
    const leaderboard = await getLeaderboardPayload({ campaign })
    const loginHref = `/login?next=${encodeURIComponent(`/raffle/${campaign.slug}`)}`

    return (
      <div className="mx-auto max-w-2xl space-y-6 px-5 py-8">
        <div className="rounded-3xl bg-[#DC4F40] p-6 text-white shadow-sm">
          <span className="inline-flex rounded-full bg-white/15 px-3 py-1 text-xs font-semibold uppercase tracking-wide">
            Розыгрыш КудаФеста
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

        <Card padding="lg">
          <h2 className="text-lg font-semibold text-neutral-900">Как получить прокруты</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-neutral-700">
            <li>
              Показывайте QR КудаКлаба при заказе: первый визит в заведение —{' '}
              <strong>{formatSpinsCount(campaign.config.spins_first_visit)}</strong>, повторный —{' '}
              <strong>{formatSpinsCount(campaign.config.spins_repeat_visit)}</strong> (1 раз в
              сутки на заведение).
            </li>
            <li>
              Приглашайте друзей по ссылке: по{' '}
              <strong>{formatSpinsCount(campaign.config.referral_spins)}</strong> вам и другу после
              его первого визита (до {formatFriendsCount(campaign.config.referral_max_rewarded)}).
            </li>
            <li>
              Оставляйте отзыв с фото о посещённом заведении —{' '}
              <strong>+{formatSpinsCount(campaign.config.review_spins)}</strong>.
            </li>
          </ul>
          <p className="mt-3 text-sm text-neutral-600">
            Каждый прокрут колеса даёт от 1 до 5 билетиков. Главный приз — лидеру рейтинга, ещё{' '}
            {campaign.config.random_winners_count} призов разыгрываются случайно среди остальных
            участников.
          </p>
          <Button href={loginHref} className="mt-5 w-full">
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
                    {formatTicketsCount(row.tickets)}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}

        <div className="text-center text-xs text-neutral-500">
          <Link href={`/raffle/${campaign.slug}/results`} className="underline hover:text-neutral-800">
            Страница итогов и проверки честности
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
