export type RaffleCampaignStatus = 'draft' | 'active' | 'closed' | 'drawn'

export type RaffleOrganizerConfig = {
  name: string
  bin: string
  address: string
  contact: string
}

export type RafflePrizeType = 'top' | 'random'

export type RafflePrizeConfig = {
  type: RafflePrizeType
  name: string
  value_kzt: number
  count: number
}

export type RaffleCampaignConfig = {
  timezone: string
  day_boundary_hour: number
  spins_first_visit: number
  spins_repeat_visit: number
  referral_spins: number
  referral_max_rewarded: number
  review_spins: number
  review_min_text_length: number
  review_min_photos: number
  review_window_days: number
  wheel_sectors: number[]
  top_winners_count: number
  random_winners_count: number
  leaderboard_size: number
  reminder_before_deadline_hours: number
  qr_token_ttl_seconds: number
  flag_same_pair_days: number
  flag_staff_hourly: number
  flag_referrals_same_device: number
  // Юридические параметры акции (v1.1)
  min_age: number
  rules_version: string
  full_rules_url: string
  organizer: RaffleOrganizerConfig
  prizes: RafflePrizeConfig[]
  appeal_days: number
  prize_claim_days: number
}

export const DEFAULT_RAFFLE_CONFIG: RaffleCampaignConfig = {
  timezone: 'Asia/Almaty',
  day_boundary_hour: 6,
  spins_first_visit: 2,
  spins_repeat_visit: 1,
  referral_spins: 2,
  referral_max_rewarded: 5,
  review_spins: 2,
  review_min_text_length: 20,
  review_min_photos: 1,
  review_window_days: 3,
  wheel_sectors: [1, 2, 1, 3, 1, 2, 1, 4, 1, 2, 5, 1, 2, 3, 1, 2, 4, 1, 2, 3],
  top_winners_count: 1,
  random_winners_count: 5,
  leaderboard_size: 10,
  reminder_before_deadline_hours: 24,
  qr_token_ttl_seconds: 60,
  flag_same_pair_days: 5,
  flag_staff_hourly: 30,
  flag_referrals_same_device: 3,
  min_age: 18,
  rules_version: '1.0',
  full_rules_url: '',
  organizer: {
    name: '',
    bin: '',
    address: '',
    contact: '',
  },
  prizes: [
    { type: 'top', name: 'Главный приз', value_kzt: 0, count: 1 },
    { type: 'random', name: 'Приз акции', value_kzt: 0, count: 5 },
  ],
  appeal_days: 3,
  prize_claim_days: 14,
}

export type RaffleCampaignRow = {
  id: string
  slug: string
  title: string
  event_id: string | null
  starts_at: string
  ends_at: string
  draw_at: string
  rules_url: string | null
  prizes_summary: string | null
  config: Partial<RaffleCampaignConfig> | null
  status: RaffleCampaignStatus
  created_at?: string
  updated_at?: string
}

export type RaffleCampaign = Omit<RaffleCampaignRow, 'config'> & {
  config: RaffleCampaignConfig
  spin_deadline_at: string
}

function asInt(value: unknown, fallback: number, min: number, max = 100_000): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(n)) return fallback
  const int = Math.trunc(n)
  if (int < min || int > max) return fallback
  return int
}

function asSectors(value: unknown, fallback: number[]): number[] {
  if (!Array.isArray(value) || value.length === 0) return [...fallback]
  const cleaned = value
    .map((v) => (typeof v === 'number' ? Math.trunc(v) : Number.parseInt(String(v), 10)))
    .filter((v) => Number.isFinite(v) && v >= 1 && v <= 100)
  return cleaned.length > 0 ? cleaned : [...fallback]
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback
}

function asOrganizer(value: unknown): RaffleOrganizerConfig {
  const obj = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  return {
    name: asString(obj.name, DEFAULT_RAFFLE_CONFIG.organizer.name),
    bin: asString(obj.bin, DEFAULT_RAFFLE_CONFIG.organizer.bin),
    address: asString(obj.address, DEFAULT_RAFFLE_CONFIG.organizer.address),
    contact: asString(obj.contact, DEFAULT_RAFFLE_CONFIG.organizer.contact),
  }
}

function asPrizes(
  value: unknown,
  topWinnersCount: number,
  randomWinnersCount: number,
): RafflePrizeConfig[] {
  if (!Array.isArray(value)) {
    const defaults: RafflePrizeConfig[] = []
    if (topWinnersCount > 0) {
      defaults.push({ type: 'top', name: 'Главный приз', value_kzt: 0, count: topWinnersCount })
    }
    if (randomWinnersCount > 0) {
      defaults.push({ type: 'random', name: 'Приз акции', value_kzt: 0, count: randomWinnersCount })
    }
    return defaults
  }

  return value
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      type: item.type === 'top' ? ('top' as const) : ('random' as const),
      name: asString(item.name, ''),
      value_kzt: asInt(item.value_kzt, 0, 0, 1_000_000_000),
      count: asInt(item.count, 0, 0, 10_000),
    }))
}

export function resolveRaffleConfig(
  raw?: Partial<RaffleCampaignConfig> | Record<string, unknown> | null,
): RaffleCampaignConfig {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const tz =
    typeof obj.timezone === 'string' && obj.timezone.trim().length > 0
      ? obj.timezone.trim()
      : DEFAULT_RAFFLE_CONFIG.timezone

  const topWinnersCount = asInt(
    obj.top_winners_count,
    DEFAULT_RAFFLE_CONFIG.top_winners_count,
    0,
    100,
  )
  const randomWinnersCount = asInt(
    obj.random_winners_count,
    DEFAULT_RAFFLE_CONFIG.random_winners_count,
    0,
    500,
  )

  return {
    timezone: tz,
    day_boundary_hour: asInt(obj.day_boundary_hour, DEFAULT_RAFFLE_CONFIG.day_boundary_hour, 0, 23),
    spins_first_visit: asInt(obj.spins_first_visit, DEFAULT_RAFFLE_CONFIG.spins_first_visit, 0, 100),
    spins_repeat_visit: asInt(obj.spins_repeat_visit, DEFAULT_RAFFLE_CONFIG.spins_repeat_visit, 0, 100),
    referral_spins: asInt(obj.referral_spins, DEFAULT_RAFFLE_CONFIG.referral_spins, 0, 100),
    referral_max_rewarded: asInt(
      obj.referral_max_rewarded,
      DEFAULT_RAFFLE_CONFIG.referral_max_rewarded,
      0,
      1000,
    ),
    review_spins: asInt(obj.review_spins, DEFAULT_RAFFLE_CONFIG.review_spins, 0, 100),
    review_min_text_length: asInt(
      obj.review_min_text_length,
      DEFAULT_RAFFLE_CONFIG.review_min_text_length,
      0,
      5000,
    ),
    review_min_photos: asInt(obj.review_min_photos, DEFAULT_RAFFLE_CONFIG.review_min_photos, 0, 10),
    review_window_days: asInt(obj.review_window_days, DEFAULT_RAFFLE_CONFIG.review_window_days, 0, 60),
    wheel_sectors: asSectors(obj.wheel_sectors, DEFAULT_RAFFLE_CONFIG.wheel_sectors),
    top_winners_count: topWinnersCount,
    random_winners_count: randomWinnersCount,
    leaderboard_size: asInt(obj.leaderboard_size, DEFAULT_RAFFLE_CONFIG.leaderboard_size, 1, 200),
    reminder_before_deadline_hours: asInt(
      obj.reminder_before_deadline_hours,
      DEFAULT_RAFFLE_CONFIG.reminder_before_deadline_hours,
      1,
      240,
    ),
    qr_token_ttl_seconds: asInt(
      obj.qr_token_ttl_seconds,
      DEFAULT_RAFFLE_CONFIG.qr_token_ttl_seconds,
      10,
      3600,
    ),
    flag_same_pair_days: asInt(
      obj.flag_same_pair_days,
      DEFAULT_RAFFLE_CONFIG.flag_same_pair_days,
      2,
      100,
    ),
    flag_staff_hourly: asInt(obj.flag_staff_hourly, DEFAULT_RAFFLE_CONFIG.flag_staff_hourly, 2, 1000),
    flag_referrals_same_device: asInt(
      obj.flag_referrals_same_device,
      DEFAULT_RAFFLE_CONFIG.flag_referrals_same_device,
      2,
      100,
    ),
    min_age: asInt(obj.min_age, DEFAULT_RAFFLE_CONFIG.min_age, 1, 99),
    rules_version: asString(obj.rules_version, DEFAULT_RAFFLE_CONFIG.rules_version) || '1.0',
    full_rules_url: asString(obj.full_rules_url, DEFAULT_RAFFLE_CONFIG.full_rules_url),
    organizer: asOrganizer(obj.organizer),
    prizes: asPrizes(obj.prizes, topWinnersCount, randomWinnersCount),
    appeal_days: asInt(obj.appeal_days, DEFAULT_RAFFLE_CONFIG.appeal_days, 1, 60),
    prize_claim_days: asInt(obj.prize_claim_days, DEFAULT_RAFFLE_CONFIG.prize_claim_days, 1, 90),
  }
}

export type ConfigValidationResult =
  | { ok: true }
  | { ok: false; errors: string[] }

/**
 * Обязательная проверка конфига перед сохранением кампании:
 * количество призов в prizes должно точно совпадать с top_winners_count и random_winners_count.
 */
export function validateRaffleConfig(config: RaffleCampaignConfig): ConfigValidationResult {
  const errors: string[] = []

  if (!Array.isArray(config.wheel_sectors) || config.wheel_sectors.length === 0) {
    errors.push('wheel_sectors не может быть пустым.')
  }

  if (!config.rules_version || !config.rules_version.trim()) {
    errors.push('Укажите версию правил (rules_version).')
  }

  if (config.min_age < 1 || config.min_age > 99) {
    errors.push('min_age должен быть от 1 до 99.')
  }

  if (config.appeal_days < 1) {
    errors.push('appeal_days должен быть не меньше 1 дня.')
  }

  if (config.prize_claim_days < 1) {
    errors.push('prize_claim_days должен быть не меньше 1 дня.')
  }

  if (!Array.isArray(config.prizes)) {
    errors.push('prizes должен быть массивом.')
  } else {
    let topSum = 0
    let randomSum = 0
    for (const p of config.prizes) {
      if (p.type !== 'top' && p.type !== 'random') {
        errors.push(`Неизвестный тип приза: ${String(p.type)}.`)
        continue
      }
      if (!Number.isInteger(p.count) || p.count < 0) {
        errors.push(`Некорректное количество для приза "${p.name}".`)
        continue
      }
      if (!Number.isFinite(p.value_kzt) || p.value_kzt < 0) {
        errors.push(`Некорректная стоимость для приза "${p.name}".`)
      }
      if (p.type === 'top') topSum += p.count
      else randomSum += p.count
    }

    if (topSum !== config.top_winners_count) {
      errors.push(
        `Сумма призов типа "top" в prizes (${topSum}) не совпадает с top_winners_count (${config.top_winners_count}).`,
      )
    }
    if (randomSum !== config.random_winners_count) {
      errors.push(
        `Сумма призов типа "random" в prizes (${randomSum}) не совпадает с random_winners_count (${config.random_winners_count}).`,
      )
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors }
}

/** Разворачивает массив prizes указанного типа в массив отдельных слотов призов (по count). */
export function expandPrizeSlots(
  prizes: readonly RafflePrizeConfig[],
  type: RafflePrizeType,
): Array<{ name: string; value_kzt: number }> {
  const slots: Array<{ name: string; value_kzt: number }> = []
  for (const prize of prizes) {
    if (prize.type !== type) continue
    for (let i = 0; i < prize.count; i++) {
      slots.push({
        name: prize.name.trim() || (type === 'top' ? 'Главный приз' : 'Приз акции'),
        value_kzt: prize.value_kzt,
      })
    }
  }
  return slots
}

export function computeSpinDeadline(endsAt: string | Date, reviewWindowDays: number): Date {
  const end = endsAt instanceof Date ? new Date(endsAt.getTime()) : new Date(endsAt)
  end.setTime(end.getTime() + reviewWindowDays * 24 * 60 * 60 * 1000)
  return end
}

export function hydrateCampaign(row: RaffleCampaignRow): RaffleCampaign {
  const config = resolveRaffleConfig(row.config)
  if (!config.full_rules_url && row.rules_url) {
    config.full_rules_url = row.rules_url
  }
  const spinDeadline = computeSpinDeadline(row.ends_at, config.review_window_days)
  return {
    ...row,
    config,
    spin_deadline_at: spinDeadline.toISOString(),
  }
}
