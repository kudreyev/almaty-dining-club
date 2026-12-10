/** Русское склонение по числу: pluralizeRu(2, 'прокрут', 'прокрута', 'прокрутов'). */
export function pluralizeRu(n: number, one: string, few: string, many: string): string {
  const abs = Math.abs(Math.trunc(n))
  const mod100 = abs % 100
  const mod10 = abs % 10
  if (mod100 >= 11 && mod100 <= 14) return many
  if (mod10 === 1) return one
  if (mod10 >= 2 && mod10 <= 4) return few
  return many
}

export function formatSpinsCount(n: number): string {
  return `${n} ${pluralizeRu(n, 'прокрут', 'прокрута', 'прокрутов')}`
}

export function formatPointsCount(n: number): string {
  return `${n} ${pluralizeRu(n, 'балл', 'балла', 'баллов')}`
}

export function formatFriendsCount(n: number): string {
  return `${n} ${pluralizeRu(n, 'друг', 'друга', 'друзей')}`
}

export function formatDaysCount(n: number): string {
  return `${n} ${pluralizeRu(n, 'день', 'дня', 'дней')}`
}

export function formatKzt(value: number): string {
  return `${new Intl.NumberFormat('ru-RU').format(Math.trunc(value))} ₸`
}

/**
 * Маскированный номер по последним 4 цифрам: «+77773077279» → «*7279».
 */
export function formatMaskedPhoneLast4(phone: string | null | undefined): string | null {
  const digits = normalizePhoneDigits(phone)
  if (digits.length < 4) return null
  return `*${digits.slice(-4)}`
}

/**
 * Отображение имени участника в рейтинге и публичных итогах (раздел 9.5):
 * - Если publicityConsent !== true → «*1234» (последние 4 цифры телефона) или «Участник {short_id}».
 * - Если publicityConsent === true:
 *   «Айгерим Касымова» → «Айгерим К.»
 *   «Айгерим» → «Айгерим»
 *   пустое имя → «*1234» или «Участник {short_id}»
 */
export function maskParticipantName(
  displayName: string | null | undefined,
  participantNumber: number,
  publicityConsent = false,
  phone?: string | null,
): string {
  const fallbackLabel = formatMaskedPhoneLast4(phone) ?? `Участник ${participantNumber}`
  if (!publicityConsent) {
    return fallbackLabel
  }
  const trimmed = (displayName ?? '').trim().replace(/\s+/g, ' ')
  if (!trimmed) return fallbackLabel
  const parts = trimmed.split(' ')
  if (parts.length === 1) return parts[0].slice(0, 24)
  const first = parts[0].slice(0, 20)
  const secondInitial = parts[1].charAt(0).toUpperCase()
  return secondInitial ? `${first} ${secondInitial}.` : first
}

/** Нормализация номера телефона к цифрам 7XXXXXXXXXX для сравнения исключённых номеров. */
export function normalizePhoneDigits(phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/\D/g, '')
  if (digits.length === 11 && digits.startsWith('8')) {
    return `7${digits.slice(1)}`
  }
  return digits
}

export function formatAlmatyDate(iso: string | Date): string {
  const d = iso instanceof Date ? iso : new Date(iso)
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'Asia/Almaty',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d)
}

export function formatAlmatyShortDate(iso: string | Date): string {
  const d = iso instanceof Date ? iso : new Date(iso)
  return new Intl.DateTimeFormat('ru-RU', {
    timeZone: 'Asia/Almaty',
    day: 'numeric',
    month: 'long',
  }).format(d)
}
