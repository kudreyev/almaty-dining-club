export const DISQUALIFY_REASON_CODES = [
  'multi_account',
  'fake_referral',
  'fake_review',
  'staff_collusion',
  'technical_manipulation',
  'underage',
  'excluded_person',
  'other',
] as const

export type DisqualifyReasonCode = (typeof DISQUALIFY_REASON_CODES)[number]

export const DISQUALIFY_REASON_LABELS: Record<DisqualifyReasonCode, string> = {
  multi_account: 'Несколько аккаунтов у одного человека',
  fake_referral: 'Фиктивные приглашения друзей',
  fake_review: 'Фиктивный отзыв',
  staff_collusion: 'Сговор с персоналом',
  technical_manipulation: 'Технические манипуляции',
  underage: 'Возраст меньше допустимого по правилам акции',
  excluded_person: 'Сотрудник организатора или заведения-участника',
  other: 'Другая причина',
}

export function isValidDisqualifyReasonCode(value: unknown): value is DisqualifyReasonCode {
  return (
    typeof value === 'string' &&
    (DISQUALIFY_REASON_CODES as readonly string[]).includes(value)
  )
}

export function validateDisqualifyInput(args: {
  reasonCode: unknown
  comment?: string | null
}):
  | { ok: true; reasonCode: DisqualifyReasonCode; comment: string | null }
  | { ok: false; error: string } {
  if (!isValidDisqualifyReasonCode(args.reasonCode)) {
    return { ok: false, error: 'Выберите причину снятия с акции.' }
  }
  const trimmed = (args.comment ?? '').trim()
  if (args.reasonCode === 'other' && !trimmed) {
    return { ok: false, error: 'Для причины "Другая причина" комментарий обязателен.' }
  }
  return {
    ok: true,
    reasonCode: args.reasonCode,
    comment: trimmed || null,
  }
}

export function formatDisqualifyReasonText(
  code: string | null | undefined,
  comment?: string | null,
): string {
  const label =
    code && isValidDisqualifyReasonCode(code)
      ? DISQUALIFY_REASON_LABELS[code]
      : 'Нарушение правил акции'
  const extra = (comment ?? '').trim()
  if (!extra) return label
  if (code === 'other') return extra
  return `${label}: ${extra}`
}
