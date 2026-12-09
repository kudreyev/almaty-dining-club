import { sendPush } from '@/lib/messaging/push-messaging'
import { formatAlmatyDate, formatSpinsCount } from './format'

/**
 * Уведомления розыгрыша КудаФеста (раздел 12 спецификации).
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
      title: 'Розыгрыш КудаФеста',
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
          body: `${name} пришёл на КудаФест — вам обоим по прокруту`,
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
      body: 'У вас есть прокруты в розыгрыше КудаФеста. Откройте и крутите!',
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

export async function pushDrawResults(args: {
  campaignSlug: string
  participantUserIds: string[]
  winnerUserIds: string[]
}) {
  const winnerSet = new Set(args.winnerUserIds)
  for (const userId of args.winnerUserIds) {
    await sendPush(
      userId,
      {
        title: 'Вы выиграли в розыгрыше КудаФеста!',
        body: 'Поздравляем! Откройте итоги — скоро мы свяжемся с вами для вручения приза.',
        url: `/raffle/${args.campaignSlug}/results`,
        tag: `raffle-win:${args.campaignSlug}`,
        campaign: `raffle_win:${args.campaignSlug}`,
      },
      { bypassLimits: true },
    )
  }

  for (const userId of args.participantUserIds) {
    if (winnerSet.has(userId)) continue
    await sendPush(
      userId,
      {
        title: 'Итоги розыгрыша КудаФеста',
        body: 'Победители определены. Проверьте итоги и снапшот розыгрыша.',
        url: `/raffle/${args.campaignSlug}/results`,
        tag: `raffle-results:${args.campaignSlug}`,
        campaign: `raffle_results:${args.campaignSlug}`,
      },
      { bypassLimits: true },
    )
  }
}
