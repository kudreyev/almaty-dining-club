import { describe, expect, it } from 'vitest'
import { DEFAULT_RAFFLE_CONFIG } from './config'
import { computeWheelOdds, formatWheelOddsText, pickWheelSector } from './wheel'

describe('wheel server-side distribution and odds', () => {
  it('matches 40 / 30 / 15 / 10 / 5 % distribution within 1 pp over 100,000 spins', () => {
    const N = 100_000
    const counts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }
    const sectors = DEFAULT_RAFFLE_CONFIG.wheel_sectors

    for (let i = 0; i < N; i++) {
      const outcome = pickWheelSector(sectors)
      expect(outcome.sectorIndex).toBeGreaterThanOrEqual(0)
      expect(outcome.sectorIndex).toBeLessThan(sectors.length)
      expect(outcome.points).toBe(sectors[outcome.sectorIndex])
      counts[outcome.points] = (counts[outcome.points] ?? 0) + 1
    }

    const expectedPct: Record<number, number> = {
      1: 40,
      2: 30,
      3: 15,
      4: 10,
      5: 5,
    }

    for (const [pointsStr, expected] of Object.entries(expectedPct)) {
      const points = Number(pointsStr)
      const actualPct = (counts[points] / N) * 100
      expect(Math.abs(actualPct - expected)).toBeLessThanOrEqual(1.0)
    }
  })

  it('computes wheel odds dynamically from wheel_sectors without hardcoding', () => {
    const defaultOdds = computeWheelOdds(DEFAULT_RAFFLE_CONFIG.wheel_sectors)
    expect(defaultOdds).toEqual([
      { points: 1, sectorCount: 8, percent: 40 },
      { points: 2, sectorCount: 6, percent: 30 },
      { points: 3, sectorCount: 3, percent: 15 },
      { points: 4, sectorCount: 2, percent: 10 },
      { points: 5, sectorCount: 1, percent: 5 },
    ])
    expect(formatWheelOddsText(DEFAULT_RAFFLE_CONFIG.wheel_sectors)).toBe(
      '1 балл — 40 %, 2 — 30 %, 3 — 15 %, 4 — 10 %, 5 — 5 %',
    )

    // Нестандартная конфигурация секторов — проценты пересчитываются автоматически
    const customSectors = [1, 1, 2, 5]
    expect(computeWheelOdds(customSectors)).toEqual([
      { points: 1, sectorCount: 2, percent: 50 },
      { points: 2, sectorCount: 1, percent: 25 },
      { points: 5, sectorCount: 1, percent: 25 },
    ])
    expect(formatWheelOddsText(customSectors)).toBe('1 балл — 50 %, 2 — 25 %, 5 — 25 %')
  })

  it('uses custom wheel_sectors from campaign config', () => {
    const custom = [10, 20, 30]
    const outcome = pickWheelSector(custom, () => 2)
    expect(outcome).toEqual({ sectorIndex: 2, points: 30 })
  })
})
