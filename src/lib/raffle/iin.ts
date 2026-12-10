import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

export type IinValidationResult =
  | {
      valid: true
      iin: string
      birthDate: string // YYYY-MM-DD
      ageYears: number
    }
  | {
      valid: false
      reason: 'invalid_format' | 'invalid_checksum' | 'invalid_century_digit' | 'invalid_birth_date'
    }

const WEIGHTS_PASS_1 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const
const WEIGHTS_PASS_2 = [3, 4, 5, 6, 7, 8, 9, 10, 11, 1, 2] as const

/** Вычисляет 12-й контрольный разряд ИИН РК по первым 11 цифрам (или null, если комбинация недопустима). */
export function computeIinCheckDigit(firstElevenDigits: string): number | null {
  if (!/^\d{11}$/.test(firstElevenDigits)) return null
  const digits = firstElevenDigits.split('').map((c) => Number.parseInt(c, 10))

  let sum1 = 0
  for (let i = 0; i < 11; i++) {
    sum1 += digits[i] * WEIGHTS_PASS_1[i]
  }
  const rem1 = sum1 % 11
  if (rem1 < 10) return rem1

  let sum2 = 0
  for (let i = 0; i < 11; i++) {
    sum2 += digits[i] * WEIGHTS_PASS_2[i]
  }
  const rem2 = sum2 % 11
  if (rem2 < 10) return rem2
  return null
}

function resolveCentury(seventhDigit: number): number | null {
  if (seventhDigit === 1 || seventhDigit === 2) return 1800
  if (seventhDigit === 3 || seventhDigit === 4) return 1900
  if (seventhDigit === 5 || seventhDigit === 6) return 2000
  return null
}

function getAlmatyDateParts(date: Date): { year: number; month: number; day: number } {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Almaty',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
  const parts = formatter.formatToParts(date)
  const year = Number(parts.find((p) => p.type === 'year')?.value ?? date.getUTCFullYear())
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? date.getUTCMonth() + 1)
  const day = Number(parts.find((p) => p.type === 'day')?.value ?? date.getUTCDate())
  return { year, month, day }
}

/**
 * Проверка ИИН Республики Казахстан:
 * - 12 цифр
 * - контрольный разряд (проход 1 + резервный проход 2)
 * - корректная дата рождения по цифрам 1–6 и 7-й цифре (век/пол)
 * - вычисление точного возраста в полных годах на дату referenceDate (в часовом поясе Алматы).
 */
export function validateKazakhstanIin(
  raw: string,
  referenceDate: Date = new Date(),
): IinValidationResult {
  const cleaned = raw.replace(/\s+/g, '')
  if (!/^\d{12}$/.test(cleaned)) {
    return { valid: false, reason: 'invalid_format' }
  }

  const expectedCheck = computeIinCheckDigit(cleaned.slice(0, 11))
  const actualCheck = Number.parseInt(cleaned[11], 10)
  if (expectedCheck === null || expectedCheck !== actualCheck) {
    return { valid: false, reason: 'invalid_checksum' }
  }

  const seventh = Number.parseInt(cleaned[6], 10)
  const century = resolveCentury(seventh)
  if (century === null) {
    return { valid: false, reason: 'invalid_century_digit' }
  }

  const yy = Number.parseInt(cleaned.slice(0, 2), 10)
  const mm = Number.parseInt(cleaned.slice(2, 4), 10)
  const dd = Number.parseInt(cleaned.slice(4, 6), 10)
  const year = century + yy

  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) {
    return { valid: false, reason: 'invalid_birth_date' }
  }

  const checkDate = new Date(Date.UTC(year, mm - 1, dd))
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== mm - 1 ||
    checkDate.getUTCDate() !== dd
  ) {
    return { valid: false, reason: 'invalid_birth_date' }
  }

  const ref = getAlmatyDateParts(referenceDate)
  if (
    year > ref.year ||
    (year === ref.year && mm > ref.month) ||
    (year === ref.year && mm === ref.month && dd > ref.day)
  ) {
    return { valid: false, reason: 'invalid_birth_date' }
  }

  let ageYears = ref.year - year
  if (ref.month < mm || (ref.month === mm && ref.day < dd)) {
    ageYears -= 1
  }

  const birthDate = `${String(year).padStart(4, '0')}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`
  return {
    valid: true,
    iin: cleaned,
    birthDate,
    ageYears,
  }
}

function resolveEncryptionKey(explicitKey?: string): Buffer {
  const raw = (explicitKey ?? process.env.RAFFLE_IIN_ENCRYPTION_KEY ?? '').trim()
  if (!raw) {
    throw new Error('RAFFLE_IIN_ENCRYPTION_KEY is not configured')
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex')
  }
  try {
    const b64 = Buffer.from(raw, 'base64')
    if (b64.length === 32) return b64
  } catch {
    // fallback to sha256 derivation below
  }
  if (raw.length < 16) {
    throw new Error('RAFFLE_IIN_ENCRYPTION_KEY must be at least 16 characters (recommended: 32-byte hex)')
  }
  return createHash('sha256').update(raw, 'utf8').digest()
}

/** Шифрование ИИН через AES-256-GCM. Возвращает строку формата `v1:<iv>:<tag>:<ciphertext>`. */
export function encryptIin(iin: string, secretKey?: string): string {
  const key = resolveEncryptionKey(secretKey)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(iin, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`
}

/** Расшифровка ИИН, зашифрованного через encryptIin. Вызывается только для роли finance. */
export function decryptIin(payload: string, secretKey?: string): string {
  const parts = payload.split(':')
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Invalid encrypted IIN payload format')
  }
  const key = resolveEncryptionKey(secretKey)
  const iv = Buffer.from(parts[1], 'base64')
  const tag = Buffer.from(parts[2], 'base64')
  const ciphertext = Buffer.from(parts[3], 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAuthTag(tag)
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  return decrypted.toString('utf8')
}

export function maskIin(iin: string): string {
  if (iin.length !== 12) return '************'
  return `${iin.slice(0, 2)}********${iin.slice(10)}`
}
