'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { RaffleWheel, computeNextWheelRotation } from './raffle-wheel'
import {
  formatAlmatyDate,
  formatDaysCount,
  formatPointsCount,
  formatSpinsCount,
} from '@/lib/raffle/format'
import { computeWheelOdds, formatWheelOddsText } from '@/lib/raffle/wheel'
import { buildCampaignRulesParagraphs, CAMPAIGN_COPY } from '@/lib/raffle/copy'
import type { RaffleCampaignConfig } from '@/lib/raffle/config'

export type GuestCampaignSummary = {
  campaign_slug: string
  campaign_title: string
  status: 'draft' | 'active' | 'closed' | 'drawn'
  rules_accepted: boolean
  age_confirmed: boolean
  publicity_consent: boolean
  rules_version_accepted: string | null
  rules_updated: boolean
  participant_number: number | null
  disqualified: boolean
  disqualify_reason_code: string | null
  disqualify_reason_text: string | null
  display_name: string | null
  phone: string | null
  spins_available: number
  points: number
  rank: number | null
  points_to_top_n: number | null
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
  config: Pick<
    RaffleCampaignConfig,
    | 'spins_first_visit'
    | 'spins_repeat_visit'
    | 'referral_spins'
    | 'referral_max_rewarded'
    | 'review_spins'
    | 'review_min_text_length'
    | 'review_min_photos'
    | 'day_boundary_hour'
    | 'wheel_sectors'
    | 'top_winners_count'
    | 'random_winners_count'
    | 'leaderboard_size'
    | 'min_age'
    | 'rules_version'
    | 'full_rules_url'
    | 'organizer'
    | 'prizes'
    | 'appeal_days'
    | 'prize_claim_days'
  >
  winner_claim: {
    winner_id: string
    prize_type: 'top' | 'random'
    prize_name: string | null
    status: string
    claim_deadline_at: string | null
    claim_full_name: string | null
    claim_submitted_at: string | null
    awarded_at: string | null
  } | null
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

export type LeaderboardPayload = {
  top: Array<{ rank: number; display_name: string; points: number }>
  total_participants: number
  leaderboard_size: number
  me: {
    rank: number | null
    points: number
    display_name: string | null
    points_to_top_n: number | null
  }
}

type Props = {
  initialMe: GuestCampaignSummary
  initialLeaderboard: LeaderboardPayload
  venuesHref: string
}

type TabKey = 'wheel' | 'earn' | 'review' | 'leaderboard' | 'rules'

export function RaffleClient({ initialMe, initialLeaderboard, venuesHref }: Props) {
  const [me, setMe] = useState<GuestCampaignSummary>(initialMe)
  const [leaderboard, setLeaderboard] = useState<LeaderboardPayload>(initialLeaderboard)
  const [tab, setTab] = useState<TabKey>('wheel')

  // Экран «Участвовать» (3 чекбокса — все по умолчанию false!)
  const [ageConfirmed, setAgeConfirmed] = useState(false)
  const [rulesAccepted, setRulesAccepted] = useState(false)
  const [publicityConsent, setPublicityConsent] = useState(false)
  const [displayNameInput, setDisplayNameInput] = useState(initialMe.display_name ?? '')
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState<string | null>(null)

  // Настройки согласий и баннер обновления правил
  const [savingConsent, setSavingConsent] = useState(false)
  const [dismissingNotice, setDismissingNotice] = useState(false)

  // Колесо + иконка «Шансы»
  const [rotationDeg, setRotationDeg] = useState(0)
  const [spinning, setSpinning] = useState(false)
  const [spinBanner, setSpinBanner] = useState<string | null>(null)
  const [spinError, setSpinError] = useState<string | null>(null)
  const [showOdds, setShowOdds] = useState(false)
  const spinTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Приглашение друга
  const [copied, setCopied] = useState(false)

  // Экран «Получить приз» (ФИО + ИИН)
  const [claimFullName, setClaimFullName] = useState(initialMe.winner_claim?.claim_full_name ?? '')
  const [claimIin, setClaimIin] = useState('')
  const [claimBusy, setClaimBusy] = useState(false)
  const [claimError, setClaimError] = useState<string | null>(null)
  const [claimSuccess, setClaimSuccess] = useState<string | null>(null)

  // Форма отзыва с фото
  const [selectedVenueId, setSelectedVenueId] = useState(
    initialMe.reviewable_venues[0]?.id ?? '',
  )
  const [rating, setRating] = useState(5)
  const [reviewBody, setReviewBody] = useState('')
  const [photoUrls, setPhotoUrls] = useState<string[]>([])
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [submittingReview, setSubmittingReview] = useState(false)
  const [reviewError, setReviewError] = useState<string | null>(null)
  const [reviewSuccess, setReviewSuccess] = useState<string | null>(null)

  const slug = me.campaign_slug

  const wheelOdds = useMemo(
    () => computeWheelOdds(me.config.wheel_sectors),
    [me.config.wheel_sectors],
  )
  const wheelOddsText = useMemo(
    () => formatWheelOddsText(me.config.wheel_sectors),
    [me.config.wheel_sectors],
  )
  const rulesBlocks = useMemo(
    () =>
      buildCampaignRulesParagraphs({
        config: {
          ...me.config,
          timezone: 'Asia/Almaty',
          review_window_days: 3,
          reminder_before_deadline_hours: 24,
          qr_token_ttl_seconds: 60,
          flag_same_pair_days: 5,
          flag_staff_hourly: 30,
          flag_referrals_same_device: 3,
        },
        spinDeadlineAt: me.spin_deadline_at,
        drawAt: me.draw_at,
      }),
    [me.config, me.spin_deadline_at, me.draw_at],
  )

  const sendEvent = useCallback(
    async (eventName: 'campaign_screen_view' | 'referral_link_shared' | 'leaderboard_view') => {
      try {
        await fetch(`/api/campaigns/${encodeURIComponent(slug)}/event`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ event_name: eventName }),
        })
      } catch {
        // best-effort
      }
    },
    [slug],
  )

  useEffect(() => {
    void sendEvent('campaign_screen_view')
    return () => {
      if (spinTimeoutRef.current) clearTimeout(spinTimeoutRef.current)
    }
  }, [sendEvent])

  const refreshData = useCallback(async () => {
    try {
      const [meRes, lbRes] = await Promise.all([
        fetch(`/api/campaigns/${encodeURIComponent(slug)}/me`, { cache: 'no-store' }),
        fetch(`/api/campaigns/${encodeURIComponent(slug)}/leaderboard`, { cache: 'no-store' }),
      ])
      if (meRes.ok) {
        const nextMe = (await meRes.json()) as GuestCampaignSummary
        setMe(nextMe)
        setSelectedVenueId((prev) =>
          prev && nextMe.reviewable_venues.some((v) => v.id === prev)
            ? prev
            : nextMe.reviewable_venues[0]?.id ?? '',
        )
      }
      if (lbRes.ok) {
        setLeaderboard((await lbRes.json()) as LeaderboardPayload)
      }
    } catch {
      // silent
    }
  }, [slug])

  async function handleJoin() {
    if (!ageConfirmed || !rulesAccepted) {
      setJoinError(`Отметьте оба обязательных согласия (возраст ${me.config.min_age}+ и правила акции).`)
      return
    }
    setJoining(true)
    setJoinError(null)
    try {
      const res = await fetch(`/api/campaigns/${encodeURIComponent(slug)}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          age_confirmed: ageConfirmed,
          rules_accepted: rulesAccepted,
          publicity_consent: publicityConsent,
          display_name: displayNameInput.trim() || undefined,
        }),
      })
      const data = (await res.json()) as { ok?: boolean; summary?: GuestCampaignSummary; error?: string }
      if (!res.ok) {
        setJoinError(data.error ?? 'Не удалось сохранить согласие.')
        return
      }
      if (data.summary) setMe(data.summary)
      void refreshData()
    } catch {
      setJoinError('Ошибка сети. Попробуйте ещё раз.')
    } finally {
      setJoining(false)
    }
  }

  async function handleTogglePublicityConsent(nextValue: boolean) {
    setSavingConsent(true)
    try {
      const res = await fetch(`/api/campaigns/${encodeURIComponent(slug)}/consent`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ publicity_consent: nextValue }),
      })
      if (res.ok) {
        const data = (await res.json()) as { summary?: GuestCampaignSummary }
        if (data.summary) setMe(data.summary)
        await refreshData()
      }
    } finally {
      setSavingConsent(false)
    }
  }

  async function handleDismissRulesUpdatedBanner() {
    setDismissingNotice(true)
    try {
      const res = await fetch(`/api/campaigns/${encodeURIComponent(slug)}/consent`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mark_rules_seen: true }),
      })
      if (res.ok) {
        const data = (await res.json()) as { summary?: GuestCampaignSummary }
        if (data.summary) setMe(data.summary)
      }
    } finally {
      setDismissingNotice(false)
    }
  }

  async function handleSpin() {
    if (spinning || me.spins_available <= 0 || me.status !== 'active' || !me.rules_accepted) return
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
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
      })
      const data = (await res.json()) as {
        sector_index?: number
        points_won?: number
        points_total?: number
        spins_available?: number
        error?: string
      }

      if (!res.ok || data.sector_index == null || data.points_won == null) {
        setSpinError(data.error ?? 'Не удалось прокрутить колесо.')
        setSpinning(false)
        return
      }

      const nextDeg = computeNextWheelRotation(
        rotationDeg,
        data.sector_index,
        me.config.wheel_sectors.length,
      )
      setRotationDeg(nextDeg)

      spinTimeoutRef.current = setTimeout(() => {
        setSpinning(false)
        setSpinBanner(`Выпало +${formatPointsCount(data.points_won!)}!`)
        setMe((prev) => ({
          ...prev,
          points: data.points_total ?? prev.points + data.points_won!,
          spins_available: data.spins_available ?? Math.max(0, prev.spins_available - 1),
        }))
        void refreshData()
      }, 4350)
    } catch {
      setSpinError('Ошибка сети. Попробуйте ещё раз.')
      setSpinning(false)
    }
  }

  async function handleSubmitClaim(e: React.FormEvent) {
    e.preventDefault()
    setClaimBusy(true)
    setClaimError(null)
    setClaimSuccess(null)
    try {
      const res = await fetch(`/api/campaigns/${encodeURIComponent(slug)}/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: claimFullName,
          iin: claimIin,
        }),
      })
      const data = (await res.json()) as {
        ok?: boolean
        summary?: GuestCampaignSummary
        error?: string
      }
      if (!res.ok) {
        setClaimError(data.error ?? 'Не удалось отправить данные.')
        void refreshData()
        return
      }
      setClaimSuccess('Данные приняты! Мы свяжемся с вами по телефону для вручения приза.')
      setClaimIin('')
      if (data.summary) setMe(data.summary)
    } catch {
      setClaimError('Ошибка сети при отправке данных.')
    } finally {
      setClaimBusy(false)
    }
  }

  async function handleShareReferral() {
    const shareText =
      'Участвуй в акции КудаКлаба на КудаФесте! Зарегистрируйся по моей ссылке и сходи на фест — получим по прокруту колеса:'
    void sendEvent('referral_link_shared')

    if (typeof navigator !== 'undefined' && navigator.share) {
      try {
        await navigator.share({
          title: CAMPAIGN_COPY.screenTitle,
          text: shareText,
          url: me.referral_link,
        })
        return
      } catch {
        // fallback на копирование
      }
    }

    try {
      await navigator.clipboard.writeText(me.referral_link)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      // fallback
    }
  }

  async function handlePhotoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0) return
    setUploadingPhoto(true)
    setReviewError(null)
    try {
      const uploaded: string[] = []
      for (const file of Array.from(files).slice(0, 3 - photoUrls.length)) {
        const fd = new FormData()
        fd.append('file', file)
        const res = await fetch(`/api/campaigns/${encodeURIComponent(slug)}/reviews/photo`, {
          method: 'POST',
          body: fd,
        })
        const data = (await res.json()) as { url?: string; error?: string }
        if (!res.ok || !data.url) {
          setReviewError(data.error ?? 'Не удалось загрузить фото.')
          continue
        }
        uploaded.push(data.url)
      }
      if (uploaded.length > 0) {
        setPhotoUrls((prev) => [...prev, ...uploaded].slice(0, 3))
      }
    } catch {
      setReviewError('Ошибка сети при загрузке фото.')
    } finally {
      setUploadingPhoto(false)
      e.target.value = ''
    }
  }

  async function handleSubmitReview(e: React.FormEvent) {
    e.preventDefault()
    if (!selectedVenueId) {
      setReviewError('Выберите заведение.')
      return
    }
    setSubmittingReview(true)
    setReviewError(null)
    setReviewSuccess(null)

    try {
      const res = await fetch(`/api/campaigns/${encodeURIComponent(slug)}/reviews`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          restaurant_id: selectedVenueId,
          rating,
          body: reviewBody,
          photo_urls: photoUrls,
        }),
      })
      const data = (await res.json()) as { ok?: boolean; spins_awarded?: number; error?: string }
      if (!res.ok) {
        setReviewError(data.error ?? 'Не удалось отправить отзыв.')
        return
      }
      setReviewSuccess(`Отзыв сохранён! Начислено +${formatSpinsCount(data.spins_awarded ?? 1)}.`)
      setReviewBody('')
      setPhotoUrls([])
      await refreshData()
    } catch {
      setReviewError('Ошибка сети при отправке отзыва.')
    } finally {
      setSubmittingReview(false)
    }
  }

  async function handleDeleteReview(reviewId: string) {
    if (!window.confirm('Удалить отзыв? Прокрут и баллы за этот отзыв будут отозваны.')) return
    const res = await fetch(
      `/api/campaigns/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(reviewId)}`,
      { method: 'DELETE' },
    )
    if (res.ok) {
      await refreshData()
    }
  }

  const fullRulesHref = me.config.full_rules_url || me.rules_url || ''
  const deadlinePassed = new Date() >= new Date(me.spin_deadline_at) || me.status !== 'active'
  const canSubmitJoin = ageConfirmed && rulesAccepted && !joining

  return (
    <div className="space-y-6">
      {/* Шапка кампании */}
      <div className="rounded-3xl bg-[#DC4F40] p-6 text-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex rounded-full bg-white/15 px-3 py-1 text-xs font-semibold uppercase tracking-wide">
            {CAMPAIGN_COPY.screenTitle}
          </span>
          <span className="text-xs text-white/85">
            {me.status === 'active'
              ? 'Идёт приём прокрутов'
              : me.status === 'closed'
                ? 'Приём прокрутов закрыт'
                : 'Итоги акции подведены'}
          </span>
        </div>
        <h1 className="mt-3 text-2xl font-bold tracking-tight sm:text-3xl">
          {me.campaign_title}
        </h1>
        <p className="mt-1.5 text-sm text-white/90">
          Крутить до <strong>{formatAlmatyDate(me.spin_deadline_at)}</strong> · Эфир:{' '}
          <strong>{formatAlmatyDate(me.draw_at)}</strong>
        </p>
        {me.prizes_summary ? (
          <p className="mt-2 text-sm text-white/85">{me.prizes_summary}</p>
        ) : null}
      </div>

      {/* Баннер «Правила акции обновлены» при изменении rules_version */}
      {me.rules_updated ? (
        <div className="flex flex-col gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-semibold">
              {CAMPAIGN_COPY.rulesUpdatedBanner} (версия {me.config.rules_version})
            </p>
            <p className="mt-0.5 text-xs text-amber-900">
              Уже начисленные прокруты и баллы сохраняются.{' '}
              {fullRulesHref ? (
                <a
                  href={fullRulesHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold underline"
                >
                  Открыть полные правила
                </a>
              ) : (
                <button
                  type="button"
                  onClick={() => setTab('rules')}
                  className="font-semibold underline"
                >
                  Посмотреть правила
                </button>
              )}
            </p>
          </div>
          <Button
            size="sm"
            variant="secondary"
            disabled={dismissingNotice}
            onClick={handleDismissRulesUpdatedBanner}
          >
            Понятно
          </Button>
        </div>
      ) : null}

      {/* Статус снятия с акции и порядок обжалования */}
      {me.disqualified ? (
        <div className="space-y-2 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-900">
          <p className="font-semibold">Ваше участие в акции приостановлено</p>
          <p>
            <strong>Причина:</strong> {me.disqualify_reason_text ?? 'Нарушение правил акции'}
          </p>
          <p className="text-xs text-red-800">
            Ваши прокруты и баллы заморожены. Вы можете обжаловать решение в течение{' '}
            <strong>{formatDaysCount(me.config.appeal_days)}</strong>, написав на{' '}
            <strong>{me.config.organizer.contact || 'поддержку КудаКлаба'}</strong>. При
            восстановлении все прокруты и баллы вернутся.
          </p>
        </div>
      ) : null}

      {/* Экран «Получить приз» — виден ТОЛЬКО победителю */}
      {me.winner_claim ? (
        <Card padding="lg" className="border-2 border-[#DC4F40]/30 bg-[#FFF9F8]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-neutral-900">{CAMPAIGN_COPY.claimPrizeTitle}</h2>
            <Badge color="accent">
              {me.winner_claim.prize_name ||
                (me.winner_claim.prize_type === 'top' ? 'Главный приз' : 'Приз акции')}
            </Badge>
          </div>

          {me.winner_claim.claim_submitted_at ? (
            <div className="mt-3 space-y-1 text-sm text-emerald-800">
              <p className="font-semibold">Данные для получения приза приняты.</p>
              <p className="text-xs text-neutral-600">
                ФИО: {me.winner_claim.claim_full_name} · Телефон из аккаунта: {me.phone ?? '—'}
              </p>
              <p className="text-xs text-neutral-500">{CAMPAIGN_COPY.claimPrizeIdNotice}</p>
            </div>
          ) : (
            <form onSubmit={handleSubmitClaim} className="mt-3 space-y-3">
              <p className="text-sm text-neutral-700">
                Поздравляем! Чтобы получить приз, укажите ФИО и ИИН
                {me.winner_claim.claim_deadline_at
                  ? ` до ${formatAlmatyDate(me.winner_claim.claim_deadline_at)}`
                  : ` в течение ${formatDaysCount(me.config.prize_claim_days)}`}
                . Телефон берётся автоматически из вашего аккаунта ({me.phone ?? '—'}).
              </p>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-medium text-neutral-700">
                    ФИО (как в удостоверении)
                  </label>
                  <input
                    type="text"
                    required
                    value={claimFullName}
                    onChange={(e) => setClaimFullName(e.target.value)}
                    placeholder="Иванов Иван Иванович"
                    className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3.5 py-2.5 text-sm outline-none focus:border-neutral-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-700">
                    ИИН (12 цифр)
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    pattern="\d{12}"
                    maxLength={12}
                    required
                    value={claimIin}
                    onChange={(e) => setClaimIin(e.target.value.replace(/\D/g, '').slice(0, 12))}
                    placeholder="000000000000"
                    className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3.5 py-2.5 font-mono text-sm outline-none focus:border-neutral-900"
                  />
                </div>
              </div>

              <p className="text-xs text-neutral-500">{CAMPAIGN_COPY.claimPrizeIdNotice}</p>

              {claimError ? <p className="text-sm font-medium text-red-600">{claimError}</p> : null}
              {claimSuccess ? (
                <p className="text-sm font-medium text-emerald-700">{claimSuccess}</p>
              ) : null}

              <Button type="submit" disabled={claimBusy} className="w-full sm:w-auto">
                {claimBusy ? 'Отправляем…' : 'Отправить данные для получения приза'}
              </Button>
            </form>
          )}
        </Card>
      ) : null}

      {/* Список призов из config.prizes (Прозрачность — раздел 4) */}
      {me.config.prizes.length > 0 ? (
        <Card padding="md">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-neutral-500">
            Призы акции
          </h2>
          <ul className="mt-2.5 divide-y divide-neutral-100">
            {me.config.prizes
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

      {/* Главные метрики */}
      <div className="grid grid-cols-3 gap-3">
        <Card padding="md" className="text-center">
          <p className="text-xs text-neutral-500">Прокруты</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-[#DC4F40]">
            {me.spins_available}
          </p>
        </Card>
        <Card padding="md" className="text-center">
          <p className="text-xs text-neutral-500">Баллы</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-neutral-900">{me.points}</p>
        </Card>
        <Card padding="md" className="text-center">
          <p className="text-xs text-neutral-500">Место</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-neutral-900">
            {me.rank ? `#${me.rank}` : '—'}
          </p>
        </Card>
      </div>

      {me.points_to_top_n != null && me.points_to_top_n > 0 && me.status === 'active' ? (
        <div className="rounded-2xl bg-neutral-100 px-4 py-3 text-center text-sm text-neutral-700">
          До Топ-{me.config.leaderboard_size} осталось{' '}
          <strong>{formatPointsCount(me.points_to_top_n)}</strong>
        </div>
      ) : null}

      {/* Итоги акции, если кампания уже завершена */}
      {me.status === 'drawn' ? (
        <Card padding="lg" className="text-center">
          <h2 className="text-xl font-semibold text-neutral-900">{CAMPAIGN_COPY.resultsTitle}</h2>
          <p className="mt-2 text-sm text-neutral-600">
            Все баллы подсчитаны, победители определены детерминированным алгоритмом.
          </p>
          <Button href={`/raffle/${slug}/results`} className="mt-4">
            Смотреть итоги акции
          </Button>
        </Card>
      ) : null}

      {/* Экран «Участвовать» (3 чекбокса согласий — по умолчанию не отмечены) */}
      {!me.rules_accepted && !me.disqualified ? (
        <Card padding="lg" className="space-y-4">
          <h2 className="text-lg font-semibold text-neutral-900">{rulesBlocks.title}</h2>

          {me.spins_available > 0 ? (
            <div className="rounded-xl bg-[#FFF3F1] px-4 py-3 text-sm text-[#991B1B]">
              У вас уже накоплено <strong>{formatSpinsCount(me.spins_available)}</strong>. Отметьте
              два обязательных согласия ниже, чтобы открыть колесо и крутить!
            </div>
          ) : (
            <p className="text-xs text-neutral-500">
              Прокруты за визиты, друзей и отзывы начисляются автоматически, а чтобы крутить колесо,
              нужно принять условия участия.
            </p>
          )}

          {/* Полный утверждённый текст правил (раздел 16.1) */}
          <div className="space-y-3 rounded-2xl bg-neutral-50 p-4 text-sm leading-relaxed text-neutral-700">
            <p className="font-medium text-neutral-900">{rulesBlocks.intro}</p>
            <div>
              <p className="font-semibold text-neutral-900">Как получить прокруты:</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {rulesBlocks.howToEarn.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>
            <p>{rulesBlocks.wheelAndOdds}</p>
            <div>
              <p className="font-semibold text-neutral-900">Призы:</p>
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {rulesBlocks.prizesBullets.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>
            <p className="text-xs text-neutral-600">{rulesBlocks.fairPlay}</p>
            <div className="border-t border-neutral-200 pt-2 text-xs text-neutral-600">
              <p>{rulesBlocks.organizerLine}</p>
            </div>
          </div>

          {/* 3 чекбокса согласий (по умолчанию не отмечены) */}
          <div className="space-y-3 pt-1">
            <label className="flex cursor-pointer items-start gap-3 text-sm text-neutral-800">
              <input
                type="checkbox"
                checked={ageConfirmed}
                onChange={(e) => setAgeConfirmed(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-neutral-300 accent-[#DC4F40]"
              />
              <span>
                {CAMPAIGN_COPY.consentAgeTemplate(me.config.min_age)}{' '}
                <span className="text-red-600">*</span>
              </span>
            </label>

            <label className="flex cursor-pointer items-start gap-3 text-sm text-neutral-800">
              <input
                type="checkbox"
                checked={rulesAccepted}
                onChange={(e) => setRulesAccepted(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-neutral-300 accent-[#DC4F40]"
              />
              <span>
                {CAMPAIGN_COPY.consentRulesText}{' '}
                {fullRulesHref ? (
                  <a
                    href={fullRulesHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-[#DC4F40] underline"
                  >
                    (полные правила)
                  </a>
                ) : null}{' '}
                <span className="text-red-600">*</span>
              </span>
            </label>

            <label className="flex cursor-pointer items-start gap-3 text-sm text-neutral-700">
              <input
                type="checkbox"
                checked={publicityConsent}
                onChange={(e) => setPublicityConsent(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 rounded border-neutral-300 accent-[#DC4F40]"
              />
              <span>
                {CAMPAIGN_COPY.consentPublicityText} (необязательно; без согласия будет отображаться
                «Участник {me.participant_number ?? 'XXXX'}»)
              </span>
            </label>
          </div>

          {publicityConsent ? (
            <div>
              <label className="block text-xs font-medium text-neutral-600">
                Имя для рейтинга и итогов (покажем имя и первую букву фамилии)
              </label>
              <input
                type="text"
                value={displayNameInput}
                onChange={(e) => setDisplayNameInput(e.target.value)}
                placeholder="Например, Айгерим Касымова"
                maxLength={60}
                className="mt-1.5 w-full rounded-xl border border-neutral-200 px-3.5 py-2.5 text-sm outline-none focus:border-neutral-900"
              />
            </div>
          ) : null}

          {joinError ? <p className="text-sm text-red-600">{joinError}</p> : null}

          <Button onClick={handleJoin} disabled={!canSubmitJoin} className="w-full" size="lg">
            {joining ? 'Сохраняем…' : 'Участвовать и открыть колесо'}
          </Button>
        </Card>
      ) : null}

      {/* Вкладки основного экрана */}
      {me.rules_accepted ? (
        <>
          <div className="grid grid-cols-5 gap-1 rounded-2xl bg-neutral-100 p-1">
            {(
              [
                ['wheel', 'Колесо'],
                ['earn', 'Прокруты'],
                ['review', 'Отзыв'],
                ['leaderboard', 'Рейтинг'],
                ['rules', 'Правила'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setTab(key)
                  if (key === 'leaderboard') void sendEvent('leaderboard_view')
                }}
                className={`rounded-xl px-1.5 py-2 text-xs font-medium transition-colors sm:text-sm ${
                  tab === key
                    ? 'bg-white text-neutral-900 shadow-xs'
                    : 'text-neutral-600 hover:text-neutral-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Вкладка 1: Колесо + кнопка «Шансы» */}
          {tab === 'wheel' ? (
            <Card padding="lg" className="space-y-5 text-center">
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => setShowOdds((v) => !v)}
                  aria-expanded={showOdds}
                  className="inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-neutral-50 px-3 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-100"
                >
                  <span
                    aria-hidden="true"
                    className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-neutral-800 text-[10px] font-bold text-white"
                  >
                    i
                  </span>
                  {CAMPAIGN_COPY.oddsButtonLabel}
                </button>
              </div>

              {showOdds ? (
                <div className="rounded-2xl border border-neutral-200 bg-neutral-50 p-4 text-left text-xs text-neutral-700">
                  <p className="font-semibold text-neutral-900">
                    Шансы выпадения баллов ({me.config.wheel_sectors.length} равных секторов):
                  </p>
                  <p className="mt-1 text-sm font-medium text-neutral-900">{wheelOddsText}</p>
                  <div className="mt-2 grid grid-cols-5 gap-1.5 text-center">
                    {wheelOdds.map((o) => (
                      <div key={o.points} className="rounded-lg bg-white p-1.5 shadow-2xs">
                        <div className="font-bold text-neutral-900">{o.points}</div>
                        <div className="text-[11px] text-neutral-500">{o.percent}%</div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              <RaffleWheel
                sectors={me.config.wheel_sectors}
                rotationDeg={rotationDeg}
                spinning={spinning}
              />

              {spinBanner ? (
                <div className="rounded-2xl bg-emerald-50 px-4 py-3 text-base font-semibold text-emerald-800">
                  {spinBanner}
                </div>
              ) : null}

              {spinError ? (
                <div className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-700">
                  {spinError}
                </div>
              ) : null}

              <Button
                size="lg"
                className="w-full"
                disabled={spinning || me.spins_available <= 0 || deadlinePassed || me.disqualified}
                onClick={handleSpin}
              >
                {spinning
                  ? 'Колесо крутится…'
                  : deadlinePassed
                    ? 'Приём прокрутов завершён'
                    : me.spins_available > 0
                      ? `Крутить колесо (доступно: ${me.spins_available})`
                      : 'Нет доступных прокрутов'}
              </Button>

              {me.spins_available === 0 && !deadlinePassed ? (
                <div className="flex flex-wrap justify-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    href={me.active_redeem_path ?? venuesHref}
                  >
                    {me.active_redeem_path ? 'Мой QR' : 'Заведения КудаФеста'}
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setTab('earn')}>
                    Пригласить друга
                  </Button>
                  {me.reviewable_venues.length > 0 ? (
                    <Button variant="secondary" size="sm" onClick={() => setTab('review')}>
                      Оставить отзыв (+{me.config.review_spins})
                    </Button>
                  ) : null}
                </div>
              ) : null}

              <p className="text-xs text-neutral-500">
                {me.config.wheel_sectors.length} равных секторов: от 1 до 5 баллов. Результат
                выбирается сервером случайно и честно.
              </p>
            </Card>
          ) : null}

          {/* Вкладка 2: Как получить прокруты + рефералка */}
          {tab === 'earn' ? (
            <div className="space-y-4">
              <Card padding="lg" className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-semibold text-neutral-900">
                    1. Визиты в заведения КудаФеста
                  </h2>
                  <Badge color="accent">
                    +{me.config.spins_first_visit} / +{me.config.spins_repeat_visit}
                  </Badge>
                </div>
                <p className="text-sm text-neutral-600">
                  Показывайте QR КудаКлаба при заказе. Первый визит в новое заведение даёт{' '}
                  <strong>{formatSpinsCount(me.config.spins_first_visit)}</strong>, повторный —{' '}
                  <strong>{formatSpinsCount(me.config.spins_repeat_visit)}</strong> (1 раз в сутки на
                  заведение, сутки с {String(me.config.day_boundary_hour).padStart(2, '0')}:00 до{' '}
                  {String(me.config.day_boundary_hour).padStart(2, '0')}:00).
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" href={venuesHref}>
                    Заведения КудаФеста
                  </Button>
                  {me.active_redeem_path ? (
                    <Button size="sm" variant="secondary" href={me.active_redeem_path}>
                      Мой активный QR
                    </Button>
                  ) : null}
                </div>
              </Card>

              <Card padding="lg" className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-semibold text-neutral-900">2. Пригласите друга</h2>
                  <Badge color="dark">
                    {me.referrals_rewarded} / {me.referrals_limit} друзей
                  </Badge>
                </div>
                <p className="text-sm text-neutral-600">
                  Отправьте другу вашу ссылку. Когда он зарегистрируется и подтвердит свой первый
                  визит на КудаФесте, вы оба получите по{' '}
                  <strong>{formatSpinsCount(me.config.referral_spins)}</strong>.
                </p>
                <div className="rounded-xl bg-neutral-100 px-3 py-2 font-mono text-xs break-all text-neutral-700">
                  {me.referral_link}
                </div>
                <Button size="sm" onClick={handleShareReferral} className="w-full sm:w-auto">
                  {copied ? 'Ссылка скопирована ✓' : 'Поделиться ссылкой'}
                </Button>
                {me.referrals_rewarded >= me.referrals_limit ? (
                  <p className="text-xs text-neutral-500">
                    Лимит награждаемых друзей достигнут, но приглашённые друзья всё равно получат
                    свой прокрут за первый визит.
                  </p>
                ) : null}
              </Card>

              <Card padding="lg" className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-semibold text-neutral-900">3. Отзыв с фото</h2>
                  <Badge color="default">+{formatSpinsCount(me.config.review_spins)}</Badge>
                </div>
                <p className="text-sm text-neutral-600">
                  Напишите честный отзыв от {me.config.review_min_text_length} символов с фото о
                  заведении, где вы уже были. Оценка может быть любой — она не влияет на награду.
                </p>
                <Button size="sm" variant="secondary" onClick={() => setTab('review')}>
                  Перейти к отзывам
                </Button>
              </Card>
            </div>
          ) : null}

          {/* Вкладка 3: Отзыв с фото */}
          {tab === 'review' ? (
            <div className="space-y-4">
              <Card padding="lg">
                <h2 className="text-lg font-semibold text-neutral-900">
                  Оставить отзыв за +{formatSpinsCount(me.config.review_spins)}
                </h2>

                {/* Обязательный дисклеймер над формой отзыва (раздел 7) */}
                <p className="mt-2 rounded-xl bg-neutral-50 p-3 text-xs leading-relaxed text-neutral-700">
                  {CAMPAIGN_COPY.reviewFormNotice}
                </p>

                {me.reviewable_venues.length === 0 ? (
                  <p className="mt-3 text-sm text-neutral-600">
                    Нет доступных заведений для нового отзыва. Сначала посетите заведение КудаФеста
                    по QR — после этого оно появится здесь.
                  </p>
                ) : (
                  <form onSubmit={handleSubmitReview} className="mt-4 space-y-4">
                    <div>
                      <label className="block text-xs font-medium text-neutral-600">
                        Заведение
                      </label>
                      <select
                        value={selectedVenueId}
                        onChange={(e) => setSelectedVenueId(e.target.value)}
                        className="mt-1 w-full rounded-xl border border-neutral-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-neutral-900"
                      >
                        {me.reviewable_venues.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-neutral-600">Оценка</label>
                      <div className="mt-1.5 flex gap-2">
                        {[1, 2, 3, 4, 5].map((star) => (
                          <button
                            key={star}
                            type="button"
                            onClick={() => setRating(star)}
                            className={`flex h-10 w-10 items-center justify-center rounded-xl border text-base font-semibold transition-colors ${
                              star <= rating
                                ? 'border-[#DC4F40] bg-[#DC4F40] text-white'
                                : 'border-neutral-200 bg-white text-neutral-400'
                            }`}
                            aria-label={`Оценка ${star}`}
                          >
                            ★
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-neutral-600">
                        Текст отзыва (от {me.config.review_min_text_length} символов)
                      </label>
                      <textarea
                        rows={4}
                        value={reviewBody}
                        onChange={(e) => setReviewBody(e.target.value)}
                        placeholder="Что понравилось, что стоит улучшить?"
                        className="mt-1 w-full rounded-xl border border-neutral-200 px-3.5 py-2.5 text-sm outline-none focus:border-neutral-900"
                      />
                      <p className="mt-1 text-xs text-neutral-400">
                        Символов: {reviewBody.trim().length} / {me.config.review_min_text_length}
                      </p>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-neutral-600">
                        Фото (минимум {me.config.review_min_photos}, максимум 3)
                      </label>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        multiple
                        disabled={uploadingPhoto || photoUrls.length >= 3}
                        onChange={handlePhotoUpload}
                        className="mt-1.5 block w-full text-xs text-neutral-600 file:mr-3 file:rounded-lg file:border-0 file:bg-neutral-900 file:px-3 file:py-2 file:text-xs file:font-medium file:text-white"
                      />
                      {uploadingPhoto ? (
                        <p className="mt-1 text-xs text-neutral-500">Загружаем фото…</p>
                      ) : null}
                      {photoUrls.length > 0 ? (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {photoUrls.map((url, idx) => (
                            <div key={url} className="relative h-20 w-20 overflow-hidden rounded-xl border">
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={url} alt="" className="h-full w-full object-cover" />
                              <button
                                type="button"
                                onClick={() =>
                                  setPhotoUrls((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="absolute top-1 right-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/70 text-[10px] text-white"
                                aria-label="Удалить фото"
                              >
                                ✕
                              </button>
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </div>

                    {reviewError ? <p className="text-sm text-red-600">{reviewError}</p> : null}
                    {reviewSuccess ? (
                      <p className="text-sm font-medium text-emerald-700">{reviewSuccess}</p>
                    ) : null}

                    <Button
                      type="submit"
                      disabled={submittingReview || uploadingPhoto}
                      className="w-full"
                    >
                      {submittingReview ? 'Отправляем…' : 'Опубликовать отзыв'}
                    </Button>
                  </form>
                )}
              </Card>

              {me.my_reviews.length > 0 ? (
                <Card padding="lg" className="space-y-3">
                  <h3 className="text-base font-semibold text-neutral-900">Мои отзывы</h3>
                  <div className="space-y-3">
                    {me.my_reviews.map((rev) => (
                      <div key={rev.id} className="rounded-xl border border-neutral-100 p-3 text-sm">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-neutral-900">
                            {rev.restaurant_name} · {'★'.repeat(rev.rating)}
                          </span>
                          <Badge
                            color={
                              rev.moderation_status === 'approved'
                                ? 'dark'
                                : rev.moderation_status === 'rejected'
                                  ? 'accent'
                                  : 'default'
                            }
                          >
                            {rev.moderation_status === 'approved'
                              ? 'Одобрен'
                              : rev.moderation_status === 'rejected'
                                ? 'Отклонён'
                                : 'На проверке'}
                          </Badge>
                        </div>
                        <p className="mt-1.5 text-neutral-700">{rev.body}</p>
                        <div className="mt-2 flex items-center justify-between">
                          <span className="text-xs text-neutral-400">
                            {formatAlmatyDate(rev.created_at)}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleDeleteReview(rev.id)}
                            className="text-xs font-medium text-red-600 hover:underline"
                          >
                            Удалить
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </Card>
              ) : null}
            </div>
          ) : null}

          {/* Вкладка 4: Рейтинг */}
          {tab === 'leaderboard' ? (
            <Card padding="none" className="overflow-hidden">
              <div className="flex items-center justify-between border-b border-neutral-100 px-4 py-3">
                <h2 className="text-base font-semibold text-neutral-900">
                  Топ-{leaderboard.leaderboard_size}
                </h2>
                <span className="text-xs text-neutral-500">
                  Участников с баллами: {leaderboard.total_participants}
                </span>
              </div>

              {leaderboard.top.length === 0 ? (
                <div className="p-6 text-center text-sm text-neutral-500">
                  Пока никто не набрал баллов. Станьте первым!
                </div>
              ) : (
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
              )}

              {leaderboard.me.rank ? (
                <div className="border-t border-neutral-200 bg-neutral-50 px-4 py-3 text-sm">
                  Вы — <strong>{leaderboard.me.rank}-е место</strong>,{' '}
                  <strong>{formatPointsCount(leaderboard.me.points)}</strong> (в списке:{' '}
                  <strong>{leaderboard.me.display_name}</strong>)
                </div>
              ) : null}
            </Card>
          ) : null}

          {/* Вкладка 5: Правила, организатор и настройки согласий */}
          {tab === 'rules' ? (
            <div className="space-y-4">
              {/* Настройка отзыва/выдачи publicity_consent */}
              <Card padding="lg" className="space-y-2">
                <h2 className="text-base font-semibold text-neutral-900">Настройки участия</h2>
                <label className="flex cursor-pointer items-start gap-3 text-sm text-neutral-800">
                  <input
                    type="checkbox"
                    checked={me.publicity_consent}
                    disabled={savingConsent}
                    onChange={(e) => handleTogglePublicityConsent(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-neutral-300 accent-[#DC4F40]"
                  />
                  <span>
                    {CAMPAIGN_COPY.consentPublicityText}
                    <span className="mt-0.5 block text-xs text-neutral-500">
                      Если снять галочку, имя сразу скрывается и в рейтинге/итогах показывается
                      «Участник {me.participant_number ?? 'XXXX'}».
                    </span>
                  </span>
                </label>
              </Card>

              {/* Текст правил (раздел 16.1) и реквизиты организатора (раздел 4) */}
              <Card padding="lg" className="space-y-3 text-sm leading-relaxed text-neutral-700">
                <h2 className="text-lg font-semibold text-neutral-900">{rulesBlocks.title}</h2>
                <p className="font-medium text-neutral-900">{rulesBlocks.intro}</p>

                <div>
                  <p className="font-semibold text-neutral-900">Как получить прокруты:</p>
                  <ul className="mt-1 list-disc space-y-1.5 pl-5">
                    {rulesBlocks.howToEarn.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>

                <p>{rulesBlocks.wheelAndOdds}</p>

                <div>
                  <p className="font-semibold text-neutral-900">Призы:</p>
                  <ul className="mt-1 list-disc space-y-1.5 pl-5">
                    {rulesBlocks.prizesBullets.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>

                <p className="text-xs text-neutral-600">{rulesBlocks.fairPlay}</p>

                {/* Организатор внизу экрана правил (раздел 4) */}
                <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-3 text-xs text-neutral-700">
                  <p className="font-semibold text-neutral-900">Организатор акции</p>
                  <p className="mt-1">
                    Название: <strong>{me.config.organizer.name || 'уточняется'}</strong>
                  </p>
                  <p>
                    БИН: <strong>{me.config.organizer.bin || 'уточняется'}</strong>
                  </p>
                  <p>
                    Адрес: <strong>{me.config.organizer.address || 'уточняется'}</strong>
                  </p>
                  <p>
                    Контакт для вопросов и жалоб:{' '}
                    <strong>{me.config.organizer.contact || 'уточняется'}</strong>
                  </p>
                  {fullRulesHref ? (
                    <p className="mt-1.5">
                      <a
                        href={fullRulesHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-[#DC4F40] underline"
                      >
                        Полные правила акции (версия {me.config.rules_version})
                      </a>
                    </p>
                  ) : null}
                </div>
              </Card>
            </div>
          ) : null}
        </>
      ) : null}

      {/* Ссылка на итоги и проверку честности */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-100 pt-4 text-xs text-neutral-500">
        <span>{CAMPAIGN_COPY.screenTitle}</span>
        <div className="flex gap-4">
          <Link href={`/raffle/${slug}/results`} className="underline hover:text-neutral-900">
            {CAMPAIGN_COPY.resultsTitle} и проверка честности
          </Link>
          {fullRulesHref ? (
            <a
              href={fullRulesHref}
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-neutral-900"
            >
              Полные правила
            </a>
          ) : null}
        </div>
      </div>
    </div>
  )
}
