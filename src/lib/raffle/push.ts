import { sendPush } from '@/lib/messaging/push-messaging'
import { formatAlmatyDate, formatDaysCount, formatSpinsCount } from './format'

/**
 * Уведомления акции КудаКлаба на КудаФесте (раздел 12 спецификации).
 * Поверх существующего Web Push (VAPID) из push-messaging.ts.
 * Best-effort: ошибки пушей никогда не ломают основной сценарий.
 */

export async function pushVisitAwarded(args: {
  userId: string
  campaignSlug: string
  venueName: string
  isFirst: boolean
  spinsAwarded: number
}) {
  const spinsText = formatSpinsCount(args.spinsAwarded)
  const body = args.isFirst
    ? `+${spinsText} за первый визит в ${args.venueName}. Крутите колесо!`
    : `+${spinsText} за визит в ${args.venueName}`

  await sendPush(
    args.userId,
    {
      title: 'Акция КудаКлаба на КудаФесте',
      body,
      url: `/raffle/${args.campaignSlug}`,
      tag: `raffle-visit:${args.campaignSlug}`,
      campaign: `raffle_visit:${args.campaignSlug}`,
    },
    { bypassLimits: true },
  )
}

export async function pushReferralQualified(args: {
  referrerUserId: string
  refereeUserId: string
  refereeDisplayName: string
  campaignSlug: string
  referrerRewarded: boolean
  spins: number
}) {
  const name = args.refereeDisplayName.trim() || 'Ваш друг'
  const tasks: Promise<unknown>[] = []

  if (args.referrerRewarded && args.spins > 0) {
    tasks.push(
      sendPush(
        args.referrerUserId,
        {
          title: 'Друг пришёл на КудаФест',
          body: `${name} пришёл на КудаФест — вам обоим по ${formatSpinsCount(args.spins)}`,
          url: `/raffle/${args.campaignSlug}`,
          tag: `raffle-ref:${args.campaignSlug}`,
          campaign: `raffle_ref:${args.campaignSlug}`,
        },
        { bypassLimits: true },
      ),
    )
  }

  if (args.spins > 0) {
    tasks.push(
      sendPush(
        args.refereeUserId,
        {
          title: 'Бонус за приглашение',
          body: `+${formatSpinsCount(args.spins)} за первый визит по приглашению друга`,
          url: `/raffle/${args.campaignSlug}`,
          tag: `raffle-ref:${args.campaignSlug}`,
          campaign: `raffle_ref:${args.campaignSlug}`,
        },
        { bypassLimits: true },
      ),
    )
  }

  await Promise.allSettled(tasks)
}

export async function pushReviewAwarded(args: {
  userId: string
  campaignSlug: string
  venueName: string
  spins: number
}) {
  await sendPush(
    args.userId,
    {
      title: 'Отзыв засчитан',
      body: `+${formatSpinsCount(args.spins)} за отзыв о ${args.venueName}`,
      url: `/raffle/${args.campaignSlug}`,
      tag: `raffle-review:${args.campaignSlug}`,
      campaign: `raffle_review:${args.campaignSlug}`,
    },
    { bypassLimits: true },
  )
}

export async function pushUnacceptedRulesReminder(args: {
  userId: string
  campaignSlug: string
}) {
  await sendPush(
    args.userId,
    {
      title: 'У вас есть прокруты',
      body: 'У вас есть прокруты в акции КудаКлаба на КудаФесте. Откройте и крутите!',
      url: `/raffle/${args.campaignSlug}`,
      tag: `raffle-join:${args.campaignSlug}`,
      campaign: `raffle_join:${args.campaignSlug}`,
    },
    { bypassLimits: true },
  )
}

export async function pushDeadlineReminder(args: {
  userId: string
  campaignSlug: string
  spinsAvailable: number
  spinDeadlineAt: string
}) {
  await sendPush(
    args.userId,
    {
      title: 'Скоро закрытие колеса',
      body: `Осталось неиспользованных прокрутов: ${args.spinsAvailable}. Крутите до ${formatAlmatyDate(args.spinDeadlineAt)}`,
      url: `/raffle/${args.campaignSlug}`,
      tag: `raffle-deadline:${args.campaignSlug}`,
      campaign: `raffle_deadline:${args.campaignSlug}`,
    },
    { bypassLimits: true },
  )
}

export async function pushParticipantDisqualified(args: {
  userId: string
  campaignSlug: string
  reasonText: string
  organizerContact: string
  appealDays: number
}) {
  const contact = args.organizerContact.trim() || 'поддержку КудаКлаба'
  await sendPush(
    args.userId,
    {
      title: 'Участие в акции приостановлено',
      body: `Причина: ${args.reasonText}. Вы можете обжаловать решение в течение ${formatDaysCount(args.appealDays)}: ${contact}`,
      url: `/raffle/${args.campaignSlug}`,
      tag: `raffle-disq:${args.campaignSlug}`,
      campaign: `raffle_disq:${args.campaignSlug}`,
    },
    { bypassLimits: true },
  )
}

export async function pushWinnerPrizeClaim(args: {
  userId: string
  campaignSlug: string
  prizeName?: string | null
  claimDays: number
}) {
  const prizePart = args.prizeName ? ` (${args.prizeName})` : ''
  await sendPush(
    args.userId,
    {
      title: 'Вы победили в акции КудаКлаба!',
      body: `Откройте экран «Получить приз»${prizePart} и подтвердите получение в течение ${formatDaysCount(args.claimDays)}.`,
      url: `/raffle/${args.campaignSlug}`,
      tag: `raffle-win:${args.campaignSlug}`,
      campaign: `raffle_win:${args.campaignSlug}`,
    },
    { bypassLimits: true },
  )
}

export async function pushDrawResults(args: {
  campaignSlug: string
  participantUserIds: string[]
  winnerUserIds: string[]
  claimDays: number
}) {
  const winnerSet = new Set(args.winnerUserIds)
  for (const userId of args.winnerUserIds) {
    await pushWinnerPrizeClaim({
      userId,
      campaignSlug: args.campaignSlug,
      claimDays: args.claimDays,
    })
  }

  for (const userId of args.participantUserIds) {
    if (winnerSet.has(userId)) continue
    await sendPush(
      userId,
      {
        title: 'Итоги акции КудаКлаба на КудаФесте',
        body: 'Победители определены. Откройте итоги акции и проверьте снапшот.',
        url: `/raffle/${args.campaignSlug}/results`,
        tag: `raffle-results:${args.campaignSlug}`,
        campaign: `raffle_results:${args.campaignSlug}`,
      },
      { bypassLimits: true },
    )
  }
}
