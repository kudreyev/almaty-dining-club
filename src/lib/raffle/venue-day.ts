/**
 * Сутки заведения (venue_day): интервал [boundaryHour:00 .. nextDay boundaryHour:00)
 * в указанном часовом поясе.
 *
 * Пример для boundaryHour = 6, timezone = Asia/Almaty:
 * - 2026-12-10 23:30 +05:00 → 2026-12-10
 * - 2026-12-11 00:30 +05:00 → 2026-12-10 (та же ночь!)
 * - 2026-12-11 05:59 +05:00 → 2026-12-10
 * - 2026-12-11 06:00 +05:00 → 2026-12-11 (новые сутки заведения)
 */
export function computeVenueDay(
  timestamp: Date | string,
  timezone = 'Asia/Almaty',
  dayBoundaryHour = 6,
): string {
  const ts = timestamp instanceof Date ? timestamp : new Date(timestamp)
  const shifted = new Date(ts.getTime() - dayBoundaryHour * 60 * 60 * 1000)

  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(shifted)

  const year = parts.find((p) => p.type === 'year')?.value ?? '1970'
  const month = parts.find((p) => p.type === 'month')?.value ?? '01'
  const day = parts.find((p) => p.type === 'day')?.value ?? '01'
  return `${year}-${month}-${day}`
}
