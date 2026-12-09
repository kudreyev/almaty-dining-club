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

export function formatTicketsCount(n: number): string {
  return `${n} ${pluralizeRu(n, 'билетик', 'билетика', 'билетиков')}`
}

export function formatFriendsCount(n: number): string {
  return `${n} ${pluralizeRu(n, 'друг', 'друга', 'друзей')}`
}

/**
 * Маскировка имени для рейтинга и публичных итогов (раздел 9.5):
 * «Айгерим Касымова» → «Айгерим К.»
 * «Айгерим» → «Айгерим»
 * без имени → «Участник 4821»
 */
export function maskParticipantName(
  displayName: string | null | undefined,
  participantNumber: number,
): string {
  const trimmed = (displayName ?? '').trim().replace(/\s+/g, ' ')
  if (!trimmed) return `Участник ${participantNumber}`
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
