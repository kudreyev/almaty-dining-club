import type { RaffleCampaignConfig } from './config'
import { formatAlmatyDate, formatAlmatyShortDate, formatSpinsCount } from './format'
import { formatWheelOddsText } from './wheel'

/**
 * Статические пользовательские тексты акции КудаКлаба на КудаФесте.
 * Утверждены после юридической проверки (разделы 1, 3, 7, 10 спецификации).
 */
export const CAMPAIGN_COPY = {
  screenTitle: 'Акция КудаКлаба на КудаФесте',
  resultsTitle: 'Итоги акции',
  rulesUpdatedBanner: 'Правила акции обновлены',
  reviewFormNotice:
    'Прокрут начисляется за любой честный отзыв, независимо от оценки. Публикуя фото, вы подтверждаете, что у вас есть права на него и согласие людей в кадре, и разрешаете КудаКлабу показывать отзыв и фото в приложении',
  consentAgeTemplate: (minAge: number) => `Мне исполнилось ${minAge} лет`,
  consentRulesText:
    'Принимаю правила акции и даю согласие на обработку персональных данных для участия',
  joinDisclaimerTemplate: (minAge: number) =>
    `Нажимая «Участвовать», вы подтверждаете, что вам исполнилось ${minAge} лет, принимаете правила акции и даёте согласие на обработку персональных данных для участия.`,
  consentPublicityText:
    'Можно показывать моё имя (имя и первая буква фамилии) в рейтинге и итогах',
  claimPrizeTitle: 'Получить приз',
  claimPrizeIdNotice:
    'Возраст и личность проверяются при вручении приза; связываемся с победителем по номеру телефона из аккаунта.',
  oddsButtonLabel: 'Шансы',
} as const

export function buildCampaignRulesParagraphs(args: {
  config: RaffleCampaignConfig
  spinDeadlineAt: string
  drawAt: string
}): {
  title: string
  intro: string
  howToEarn: string[]
  wheelAndOdds: string
  prizesBullets: string[]
  fairPlay: string
  organizerLine: string
} {
  const { config } = args
  const topPrizeNames = config.prizes
    .filter((p) => p.type === 'top' && p.count > 0)
    .map((p) => p.name.trim())
    .filter(Boolean)
    .join(', ')
  const randomPrizeNames = config.prizes
    .filter((p) => p.type === 'random' && p.count > 0)
    .map((p) => p.name.trim())
    .filter(Boolean)
    .join(', ')

  const oddsText = formatWheelOddsText(config.wheel_sectors)
  const dayHour = String(config.day_boundary_hour).padStart(2, '0')
  const contact = config.organizer.contact || 'поддержку КудаКлаба'
  const orgName = config.organizer.name || 'организатор акции'
  const orgBin = config.organizer.bin || 'уточняется'
  const orgAddress = config.organizer.address || 'уточняется'
  const fullRulesUrl = config.full_rules_url || 'уточняется'

  return {
    title: CAMPAIGN_COPY.screenTitle,
    intro: `Участие бесплатное, ${config.min_age}+. Цена заказа не меняется. Прокруты и баллы нельзя купить, продать или передать.`,
    howToEarn: [
      `Показывайте QR КудаКлаба при заказе в заведениях КудаФеста. Первый визит в заведение даёт ${formatSpinsCount(config.spins_first_visit)}, повторный — ${formatSpinsCount(config.spins_repeat_visit)}. В одном заведении засчитывается один визит в сутки; сутки считаются с ${dayHour}:00 до ${dayHour}:00.`,
      `Пригласите друга по своей ссылке. Когда он зарегистрируется и придёт на КудаФест, вы оба получите по ${formatSpinsCount(config.referral_spins)}. Прокруты за приглашения дают максимум за ${config.referral_max_rewarded} друзей.`,
      `Оставьте отзыв с фото о заведении, где вы были, и получите ${formatSpinsCount(config.review_spins)}. Один отзыв на заведение, оценка может быть любой.`,
    ],
    wheelAndOdds: `Каждый прокрут колеса даёт от 1 до 5 баллов. Шансы: ${oddsText}.`,
    prizesBullets: [
      `Главный приз (${topPrizeNames || 'уточняется'}) получает участник с наибольшим числом баллов. Если баллов поровну, побеждает тот, у кого последнее начисление было раньше.`,
      `Ещё ${config.random_winners_count} призов (${randomPrizeNames || 'уточняется'}) разыгрываются случайно. Каждый балл — отдельный шанс.`,
      'Один участник может выиграть только один приз.',
      `Крутите колесо до ${formatAlmatyDate(args.spinDeadlineAt)}. После этого оставшиеся прокруты мы прокрутим за вас. Розыгрыш призов пройдёт ${formatAlmatyShortDate(args.drawAt)} в прямом эфире.`,
    ],
    fairPlay: `Сотрудники организатора и заведений КудаФеста не участвуют. С акции снимают за несколько аккаунтов у одного человека, фиктивных друзей, фиктивные отзывы, сговор с персоналом и технические манипуляции. Решение можно обжаловать в течение ${config.appeal_days} дней, написав на ${contact}.`,
    organizerLine: `Организатор: ${orgName}, БИН ${orgBin}, ${orgAddress}. Полные правила: ${fullRulesUrl}.`,
  }
}
