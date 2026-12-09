'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { RaffleWheel, computeNextWheelRotation } from './raffle-wheel'
import {
  formatAlmatyDate,
  formatAlmatyShortDate,
  formatFriendsCount,
  formatSpinsCount,
  formatTicketsCount,
} from '@/lib/raffle/format'

export type RaffleMePayload = {
  campaign_slug: string
  campaign_title: string
  status: 'draft' | 'active' | 'closed' | 'drawn'
  rules_accepted: boolean
  disqualified: boolean
  display_name: string | null
  spins_available: number
  tickets: number
  rank: number | null
  tickets_to_top_n: number | null
  referral_code: string
  referral_link: string
  referrals_rewarded: number
  referrals_limit: number
  spin_deadline_at: string
  starts_at: string
  ends_at: string
  draw_at: string
  rules_url: string | null
  prizes_summary: string | null
  config: {
    spins_first_visit: number
    spins_repeat_visit: number
    referral_spins: number
    referral_max_rewarded: number
    review_spins: number
    review_min_text_length: number
    review_min_photos: number
    wheel_sectors: number[]
    top_winners_count: number
    random_winners_count: number
    leaderboard_size: number
  }
  reviewable_venues: Array<{ id: string; name: string; slug: string }>
  my_reviews: Array<{
    id: string
    restaurant_id: string
    restaurant_name: string
    rating: number
    body: string
    photo_urls: string[]
    moderation_status: string
    created_at: string
  }>
  active_redeem_path: string | null
}

export type RaffleLeaderboardPayload = {
  top: Array<{ rank: number; display_name: string; tickets: number }>
  total_participants: number
  leaderboard_size: number
  me: {
    rank: number | null
    tickets: number
    display_name: string | null
    tickets_to_top_n: number | null
  }
}

type RaffleClientProps = {
  initialMe: RaffleMePayload
  initialLeaderboard: RaffleLeaderboardPayload
  venuesHref: string
}

export function RaffleClient({
  initialMe,
  initialLeaderboard,
  venuesHref,
}: RaffleClientProps) {
  const [me, setMe] = useState<RaffleMePayload>(initialMe)
  const [leaderboard, setLeaderboard] = useState<RaffleLeaderboardPayload>(initialLeaderboard)

  // Принятие правил
  const [nameInput, setNameInput] = useState(initialMe.display_name ?? '')
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState<string | null>(null)

  // Колесо
  const [rotationDeg, setRotationDeg] = useState(0)
  const [spinning, setSpinning] = useState(false)
  const [spinBanner, setSpinBanner] = useState<string | null>(null)
  const [spinError, setSpinError] = useState<string | null>(null)
  const spinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Приглашение
  const [copied, setCopied] = useState(false)

  // Отзыв
  const [selectedVenueId, setSelectedVenueId] = useState<string>(
    initialMe.reviewable_venues[0]?.id ?? '',
  )
  const [rating, setRating] = useState(5)
  const [reviewText, setReviewText] = useState('')
  const [photoUrls, setPhotoUrls] = useState<string[]>([])
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [submittingReview, setSubmittingReview] = useState(false)
  const [reviewMessage, setReviewMessage] = useState<string | null>(null)
  const [reviewError, setReviewError] = useState<string | null>(null)

  const slug = me.campaign_slug
  const deadlinePassed =
    me.status !== 'active' || Date.now() >= new Date(me.spin_deadline_at).getTime()

  // Аналитика просмотра экрана
  useEffect(() => {
    void fetch(`/api/campaigns/${encodeURIComponent(slug)}/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'campaign_screen_view' }),
    }).catch(() => {})
    return () => {
      if (spinTimerRef.current) clearTimeout(spinTimerRef.current)
    }
  }, [slug])

  async function refreshState() {
    const [meRes, lbRes] = await Promise.all([
      fetch(`/api/campaigns/${encodeURIComponent(slug)}/me`, { cache: 'no-store' }),
      fetch(
        `/api/campaigns/${encodeURIComponent(slug)}/leaderboard?limit=${me.config.leaderboard_size}`,
        { cache: 'no-store' },
      ),
    ])
    if (meRes.ok) {
      const nextMe = (await meRes.json()) as RaffleMePayload
      setMe(nextMe)
      if (!nextMe.reviewable_venues.some((v) => v.id === selectedVenueId)) {
        setSelectedVenueId(nextMe.reviewable_venues[0]?.id ?? '')
      }
    }
    if (lbRes.ok) {
      setLeaderboard((await lbRes.json()) as RaffleLeaderboardPayload)
    }
  }

  async function handleJoin(e: React.FormEvent) {
    e.preventDefault()
    setJoining(true)
    setJoinError(null)
    try {
      const res = await fetch(`/api/campaigns/${encodeURIComponent(slug)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: nameInput.trim() || undefined }),
      })
      const data = (await res.json()) as { ok?: boolean; error?: string; summary?: RaffleMePayload }
      if (!res.ok) {
        setJoinError(data.error ?? 'Не удалось принять правила.')
        return
      }
      if (data.summary) setMe(data.summary)
      else await refreshState()
    } catch {
      setJoinError('Ошибка сети. Попробуйте ещё раз.')
    } finally {
      setJoining(false)
    }
  }

  async function handleSpin() {
    if (spinning || me.spins_available <= 0 || deadlinePassed) return
    setSpinning(true)
    setSpinError(null)
    setSpinBanner(null)

    const idempotencyKey =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`

    try {
      const res = await fetch(`/api/campaigns/${encodeURIComponent(slug)}/spin`, {
        method: 'POST',
        headers: {
          'Idempotency-Key': idempotencyKey,
        },
      })
      const data = (await res.json()) as {
        sector_index?: number
        tickets_won?: number
        tickets_total?: number
        spins_available?: number
        error?: string
      }

      if (!res.ok || data.sector_index == null || data.tickets_won == null) {
        setSpinning(false)
        setSpinError(data.error ?? 'Не удалось прокрутить колесо.')
        return
      }

      const nextDeg = computeNextWheelRotation(
        rotationDeg,
        data.sector_index,
        me.config.wheel_sectors.length,
      )
      setRotationDeg(nextDeg)

      spinTimerRef.current = setTimeout(() => {
        setSpinning(false)
        setSpinBanner(`Выпало +${formatTicketsCount(data.tickets_won!)}!`)
        setMe((prev) => ({
          ...prev,
          tickets: data.tickets_total ?? prev.tickets + data.tickets_won!,
          spins_available: data.spins_available ?? Math.max(0, prev.spins_available - 1),
        }))
        void refreshState()
      }, 4300)
    } catch {
      setSpinning(false)
      setSpinError('Ошибка сети. Попробуйте ещё раз.')
    }
  }

  async function handleShareReferral() {
    const shareText = `Участвуй в розыгрыше КудаФеста в КудаКлабе! Зарегистрируйся по моей ссылке и сходи на фест — получим по прокруту колеса:`
    void fetch(`/api/campaigns/${encodeURIComponent(slug)}/event`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event_name: 'referral_link_shared' }),
    }).catch(() => {})

    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: me.campaign_title,
          text: shareText,
          url: me.referral_link,
        })
        return
      } catch {
        // Пользователь закрыл системное окно — падаем в копирование
      }
    }

    try {
      await navigator.clipboard.writeText(me.referral_link)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      // ignore
    }
  }

  async function handlePhotoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setUploadingPhoto(true)
    setReviewError(null)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await fetch(`/api/campaigns/${encodeURIComponent(slug)}/reviews/photo`, {
        method: 'POST',
        body: fd,
      })
      const data = (await res.json()) as { ok?: boolean; url?: string; error?: string }
      if (!res.ok || !data.url) {
        setReviewError(data.error ?? 'Не удалось загрузить фото.')
        return
      }
      setPhotoUrls((prev) => [...prev, data.url!])
    } catch {
      setReviewError('Ошибка загрузки фото.')
    } finally {
      setUploadingPhoto(false)
      e.target.value = ''
    }
  }

  async function handleSubmitReview(e: React.FormEvent) {
    e.preventDefault()
    if (!selectedVenueId) return
    setSubmittingReview(true)
    setReviewError(null)
    setReviewMessage(null)

    try {
      const res = await fetch(`/api/campaigns/${encodeURIComponent(slug)}/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          restaurant_id: selectedVenueId,
          rating,
          body: reviewText,
          photo_urls: photoUrls,
        }),
      })
      const data = (await res.json()) as { ok?: boolean; spins_awarded?: number; error?: string }
      if (!res.ok) {
        setReviewError(data.error ?? 'Не удалось отправить отзыв.')
        return
      }
      setReviewText('')
      setPhotoUrls([])
      setRating(5)
      setReviewMessage(
        `Отзыв принят! Начислено +${formatSpinsCount(data.spins_awarded ?? me.config.review_spins)}.`,
      )
      await refreshState()
    } catch {
      setReviewError('Ошибка сети.')
    } finally {
      setSubmittingReview(false)
    }
  }

  async function handleDeleteReview(reviewId: string) {
    if (!window.confirm('Удалить отзыв? Прокрут и билетики за этот отзыв будут отозваны.')) return
    const res = await fetch(
      `/api/campaigns/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(reviewId)}`,
      { method: 'DELETE' },
    )
    if (res.ok) {
      setReviewMessage('Отзыв удалён, награда отозвана.')
      await refreshState()
    }
  }

  const qrHref = me.active_redeem_path ?? venuesHref

  return (
    <div className="space-y-6">
      {/* Шапка */}
      <div className="rounded-3xl bg-[#DC4F40] p-6 text-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex rounded-full bg-white/15 px-3 py-1 text-xs font-semibold uppercase tracking-wide">
            Розыгрыш КудаФеста
          </span>
          {me.status === 'drawn' ? (
            <Link
              href={`/raffle/${slug}/results`}
              className="rounded-full bg-white px-3 py-1 text-xs font-semibold text-[#DC4F40]"
            >
              Смотреть итоги →
            </Link>
          ) : null}
        </div>
        <h1 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">{me.campaign_title}</h1>
        <p className="mt-2 text-sm text-white/90">
          Крутить колесо до <strong>{formatAlmatyDate(me.spin_deadline_at)}</strong> · Эфир
          розыгрыша: <strong>{formatAlmatyDate(me.draw_at)}</strong>
        </p>
        {me.prizes_summary ? (
          <p className="mt-2 text-sm text-white/85">{me.prizes_summary}</p>
        ) : null}
      </div>

      {me.disqualified ? (
        <Card className="border-red-200 bg-red-50">
          <p className="text-sm font-medium text-red-800">
            Ваш аккаунт снят с участия в этом розыгрыше. Если вы считаете это ошибкой, напишите в
            поддержку.
          </p>
        </Card>
      ) : null}

      {/* Счётчики */}
      <div className="grid grid-cols-3 gap-3">
        <Card padding="sm" className="text-center">
          <p className="text-xs text-neutral-500">Прокруты</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-[#DC4F40]">{me.spins_available}</p>
        </Card>
        <Card padding="sm" className="text-center">
          <p className="text-xs text-neutral-500">Билетики</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-neutral-900">{me.tickets}</p>
        </Card>
        <Card padding="sm" className="text-center">
          <p className="text-xs text-neutral-500">Место</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-neutral-900">
            {me.rank ? `#${me.rank}` : '—'}
          </p>
        </Card>
      </div>

      {me.tickets_to_top_n != null && me.tickets_to_top_n > 0 && me.status === 'active' ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-center text-sm text-amber-900">
          До {me.config.leaderboard_size}-го места не хватает{' '}
          <strong>{formatTicketsCount(me.tickets_to_top_n)}</strong>
        </div>
      ) : null}

      {/* Колесо или экран принятия правил / итоги */}
      {me.status === 'drawn' ? (
        <Card padding="lg" className="text-center">
          <h2 className="text-xl font-semibold text-neutral-900">Розыгрыш проведён</h2>
          <p className="mt-2 text-sm text-neutral-600">
            Все билетики подсчитаны, победители определены детерминированным алгоритмом.
          </p>
          <Button href={`/raffle/${slug}/results`} className="mt-5 w-full sm:w-auto">
            Открыть итоги и проверку честности
          </Button>
        </Card>
      ) : !me.rules_accepted ? (
        <Card padding="lg">
          <h2 className="text-lg font-semibold text-neutral-900">
            Розыгрыш КудаФеста в КудаКлабе
          </h2>
          <div className="mt-3 space-y-2.5 text-sm leading-relaxed text-neutral-700">
            <p className="font-medium text-neutral-900">Как получить прокруты:</p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                Показывайте QR КудаКлаба при заказе в заведениях КудаФеста. Первый визит в заведение
                — {formatSpinsCount(me.config.spins_first_visit)}, повторный —{' '}
                {formatSpinsCount(me.config.spins_repeat_visit)}. В одном заведении засчитывается
                один визит в сутки.
              </li>
              <li>
                Пригласите друга по своей ссылке. Когда он зарегистрируется и придёт на КудаФест, вы
                оба получите по {formatSpinsCount(me.config.referral_spins)}. Прокруты за приглашения
                начисляются максимум за {formatFriendsCount(me.config.referral_max_rewarded)}.
              </li>
              <li>
                Оставьте отзыв с фото о заведении, где вы были, — +
                {formatSpinsCount(me.config.review_spins)}. Один отзыв на заведение, оценка может
                быть любой.
              </li>
            </ul>
            <p>Каждый прокрут колеса даёт от 1 до 5 билетиков.</p>
            <p className="font-medium text-neutral-900">Призы:</p>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                Главный приз — участнику с наибольшим числом билетиков. При равенстве побеждает тот,
                кто набрал их раньше.
              </li>
              <li>
                Ещё {me.config.random_winners_count} призов разыгрываются случайно: каждый билетик —
                отдельный шанс.
              </li>
              <li>Один участник может выиграть только один приз.</li>
              <li>
                Крутите колесо до {formatAlmatyShortDate(me.spin_deadline_at)}: после этого
                оставшиеся прокруты мы прокрутим за вас. Розыгрыш пройдёт{' '}
                {formatAlmatyShortDate(me.draw_at)} в прямом эфире.
              </li>
            </ul>
            <p className="text-xs text-neutral-500">
              Не участвуют сотрудники заведений КудаФеста и организатора. За накрутку участника
              снимают с розыгрыша.
              {me.rules_url ? (
                <>
                  {' '}
                  <a
                    href={me.rules_url}
                    target="_blank"
                    rel="noreferrer"
                    className="underline hover:text-neutral-800"
                  >
                    Полные правила
                  </a>
                </>
              ) : null}
            </p>
          </div>

          <form onSubmit={handleJoin} className="mt-5 space-y-3 border-t border-neutral-100 pt-4">
            <div>
              <label htmlFor="raffle-display-name" className="block text-sm font-medium text-neutral-700">
                Имя для рейтинга <span className="text-neutral-400">(необязательно)</span>
              </label>
              <input
                id="raffle-display-name"
                type="text"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                placeholder="Например: Айгерим К."
                maxLength={60}
                className="mt-1 w-full rounded-xl border border-neutral-200 px-3.5 py-2.5 text-sm outline-none focus:border-[#DC4F40]"
              />
              <p className="mt-1 text-xs text-neutral-400">
                В рейтинге фамилия сокращается до первой буквы. Если оставить пустым, покажем «Участник №…».
              </p>
            </div>
            {joinError ? (
              <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{joinError}</p>
            ) : null}
            <button
              type="submit"
              disabled={joining || me.disqualified}
              className="w-full rounded-xl bg-[#DC4F40] px-5 py-3 text-base font-semibold text-white transition-opacity hover:opacity-95 disabled:opacity-50"
            >
              {joining ? 'Подключаем…' : 'Участвовать'}
            </button>
          </form>
        </Card>
      ) : (
        <Card padding="lg" className="text-center">
          <RaffleWheel
            sectors={me.config.wheel_sectors}
            rotationDeg={rotationDeg}
            spinning={spinning}
          />

          {spinBanner ? (
            <div className="mt-4 rounded-xl bg-emerald-50 px-4 py-3 text-base font-semibold text-emerald-800">
              🎉 {spinBanner}
            </div>
          ) : null}

          {spinError ? (
            <div className="mt-4 rounded-xl bg-red-50 px-4 py-2.5 text-sm text-red-700">
              {spinError}
            </div>
          ) : null}

          <button
            type="button"
            onClick={handleSpin}
            disabled={spinning || me.spins_available <= 0 || deadlinePassed || me.disqualified}
            className="mt-5 w-full rounded-xl bg-[#DC4F40] px-6 py-3.5 text-base font-semibold text-white transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {spinning
              ? 'Крутим колесо…'
              : deadlinePassed
                ? 'Приём прокрутов завершён'
                : me.spins_available > 0
                  ? `Крутить (доступно: ${me.spins_available})`
                  : 'Нет прокрутов — получите ниже'}
          </button>

          <p className="mt-2.5 text-xs text-neutral-500">
            20 равных секторов: от 1 до 5 билетиков. Результат выбирается сервером честно и
            криптостойко.
          </p>
        </Card>
      )}

      {/* Как получить прокруты */}
      {me.status === 'active' ? (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold text-neutral-900">Как получить прокруты</h2>

          {/* 1. Мой QR */}
          <Card padding="md">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-neutral-900">1. Мой QR при заказе</h3>
                <p className="mt-1 text-sm text-neutral-600">
                  Первый визит в заведение — +{formatSpinsCount(me.config.spins_first_visit)},
                  повторный (в другие сутки 06:00–06:00) — +
                  {formatSpinsCount(me.config.spins_repeat_visit)}.
                </p>
              </div>
              <Button href={qrHref} size="sm" className="shrink-0">
                Мой QR
              </Button>
            </div>
          </Card>

          {/* 2. Пригласить друга */}
          <Card padding="md">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-neutral-900">2. Пригласить друга</h3>
              <Badge color="dark">
                засчитано {me.referrals_rewarded} из {me.referrals_limit}
              </Badge>
            </div>
            <p className="mt-1 text-sm text-neutral-600">
              Новый друг регистрируется по вашей ссылке и делает первый визит — вы оба получаете по{' '}
              {formatSpinsCount(me.config.referral_spins)}.
            </p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                readOnly
                value={me.referral_link}
                aria-label="Реферальная ссылка"
                className="min-w-0 flex-1 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-700"
              />
              <button
                type="button"
                onClick={handleShareReferral}
                className="shrink-0 rounded-xl bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800"
              >
                {copied ? 'Скопировано ✓' : 'Поделиться ссылкой'}
              </button>
            </div>
          </Card>

          {/* 3. Оставить отзыв */}
          <Card padding="md">
            <h3 className="text-base font-semibold text-neutral-900">3. Оставить отзыв с фото</h3>
            <p className="mt-1 text-sm text-neutral-600">
              +{formatSpinsCount(me.config.review_spins)} за отзыв о заведении, где у вас уже есть
              засчитанный визит. Минимум {me.config.review_min_text_length} символов и{' '}
              {me.config.review_min_photos} фото. Любая оценка!
            </p>

            {reviewMessage ? (
              <div className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                {reviewMessage}
              </div>
            ) : null}
            {reviewError ? (
              <div className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                {reviewError}
              </div>
            ) : null}

            {me.reviewable_venues.length === 0 ? (
              <p className="mt-3 rounded-xl bg-neutral-50 px-3.5 py-3 text-sm text-neutral-500">
                Нет доступных заведений для отзыва: сходите в заведение феста и подтвердите QR,
                после чего оно появится здесь.
              </p>
            ) : (
              <form onSubmit={handleSubmitReview} className="mt-4 space-y-3">
                <div>
                  <label className="block text-xs font-medium text-neutral-600">Заведение</label>
                  <select
                    value={selectedVenueId}
                    onChange={(e) => setSelectedVenueId(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2 text-sm"
                  >
                    {me.reviewable_venues.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-600">Оценка (любая)</label>
                  <div className="mt-1 flex gap-1.5">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        onClick={() => setRating(star)}
                        className={`rounded-lg border px-3 py-1.5 text-sm font-semibold transition-colors ${
                          rating === star
                            ? 'border-[#DC4F40] bg-[#DC4F40] text-white'
                            : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50'
                        }`}
                      >
                        {star} ★
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-600">
                    Текст отзыва ({reviewText.trim().length}/{me.config.review_min_text_length}+ символов)
                  </label>
                  <textarea
                    rows={3}
                    value={reviewText}
                    onChange={(e) => setReviewText(e.target.value)}
                    placeholder="Расскажите о впечатлениях, кухне, атмосфере…"
                    className="mt-1 w-full rounded-xl border border-neutral-200 px-3 py-2 text-sm outline-none focus:border-[#DC4F40]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-neutral-600">
                    Фото ({photoUrls.length} загружено)
                  </label>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    {photoUrls.map((url, idx) => (
                      <div key={url} className="relative h-16 w-16 overflow-hidden rounded-lg border">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={url} alt={`Фото ${idx + 1}`} className="h-full w-full object-cover" />
                        <button
                          type="button"
                          onClick={() => setPhotoUrls((prev) => prev.filter((u) => u !== url))}
                          className="absolute top-0.5 right-0.5 rounded-full bg-black/70 px-1.5 text-[10px] text-white"
                          aria-label="Удалить фото"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                    <label className="inline-flex cursor-pointer items-center rounded-xl border border-dashed border-neutral-300 px-3 py-2 text-xs font-medium text-neutral-700 hover:bg-neutral-50">
                      {uploadingPhoto ? 'Загрузка…' : '+ Добавить фото'}
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        disabled={uploadingPhoto}
                        onChange={handlePhotoUpload}
                      />
                    </label>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={
                    submittingReview ||
                    uploadingPhoto ||
                    reviewText.trim().length < me.config.review_min_text_length ||
                    photoUrls.length < me.config.review_min_photos
                  }
                  className="w-full rounded-xl bg-[#DC4F40] px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-95 disabled:opacity-45"
                >
                  {submittingReview ? 'Отправляем…' : `Отправить отзыв и получить +${formatSpinsCount(me.config.review_spins)}`}
                </button>
              </form>
            )}

            {me.my_reviews.length > 0 ? (
              <div className="mt-4 border-t border-neutral-100 pt-3">
                <p className="text-xs font-medium text-neutral-500">Ваши отзывы</p>
                <ul className="mt-2 space-y-2">
                  {me.my_reviews.map((rev) => (
                    <li
                      key={rev.id}
                      className="flex items-start justify-between gap-3 rounded-xl bg-neutral-50 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-medium text-neutral-900">
                          {rev.restaurant_name} · {rev.rating}★{' '}
                          <span className="font-normal text-neutral-500">
                            (
                            {rev.moderation_status === 'approved'
                              ? 'одобрен'
                              : rev.moderation_status === 'rejected'
                                ? 'отклонён'
                                : 'на проверке'}
                            )
                          </span>
                        </p>
                        <p className="mt-0.5 line-clamp-2 text-neutral-600">{rev.body}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteReview(rev.id)}
                        className="shrink-0 text-red-600 hover:underline"
                      >
                        Удалить
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </Card>
        </section>
      ) : null}

      {/* Рейтинг */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-neutral-900">
            Рейтинг — Топ-{leaderboard.leaderboard_size}
          </h2>
          <span className="text-xs text-neutral-500">
            Участников с билетиками: {leaderboard.total_participants}
          </span>
        </div>

        <Card padding="none" className="overflow-hidden">
          {leaderboard.top.length === 0 ? (
            <p className="px-4 py-6 text-center text-sm text-neutral-500">
              Пока никто не прокрутил колесо. Станьте первым!
            </p>
          ) : (
            <ul className="divide-y divide-neutral-100">
              {leaderboard.top.map((row) => (
                <li
                  key={row.rank}
                  className={`flex items-center justify-between px-4 py-3 text-sm ${
                    row.rank <= me.config.top_winners_count ? 'bg-amber-50/70' : ''
                  }`}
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
          )}

          {leaderboard.me.rank ? (
            <div className="border-t border-neutral-200 bg-neutral-50 px-4 py-3 text-sm font-medium text-neutral-800">
              Вы — {leaderboard.me.rank}-е место, {formatTicketsCount(leaderboard.me.tickets)}
            </div>
          ) : null}
        </Card>
      </section>

      {/* Ссылки внизу */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-neutral-100 pt-4 text-xs text-neutral-500">
        {me.rules_url ? (
          <a
            href={me.rules_url}
            target="_blank"
            rel="noreferrer"
            className="underline hover:text-neutral-800"
          >
            Полные правила акции
          </a>
        ) : (
          <span>Розыгрыш КудаФеста × КудаКлаб</span>
        )}
        <Link href={`/raffle/${slug}/results`} className="underline hover:text-neutral-800">
          Страница итогов и проверки
        </Link>
      </div>
    </div>
  )
}
