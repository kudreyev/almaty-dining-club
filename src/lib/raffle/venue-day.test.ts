import { describe, expect, it } from 'vitest'
import { computeVenueDay } from './venue-day'

describe('venue_day boundaries (Asia/Almaty, 06:00)', () => {
  it('puts 23:30 and 00:30 of the same night into the same venue_day', () => {
    const lateEvening = new Date('2026-12-10T23:30:00+05:00')
    const afterMidnight = new Date('2026-12-11T00:30:00+05:00')

    expect(computeVenueDay(lateEvening, 'Asia/Almaty', 6)).toBe('2026-12-10')
    expect(computeVenueDay(afterMidnight, 'Asia/Almaty', 6)).toBe('2026-12-10')
  })

  it('splits 05:59 and 06:00 into different venue days', () => {
    const beforeBoundary = new Date('2026-12-11T05:59:59+05:00')
    const atBoundary = new Date('2026-12-11T06:00:00+05:00')

    expect(computeVenueDay(beforeBoundary, 'Asia/Almaty', 6)).toBe('2026-12-10')
    expect(computeVenueDay(atBoundary, 'Asia/Almaty', 6)).toBe('2026-12-11')
  })

  it('respects configurable day_boundary_hour without code changes', () => {
    const ts = new Date('2026-12-11T03:30:00+05:00')
    expect(computeVenueDay(ts, 'Asia/Almaty', 4)).toBe('2026-12-10')
    expect(computeVenueDay(ts, 'Asia/Almaty', 3)).toBe('2026-12-11')
  })
})
