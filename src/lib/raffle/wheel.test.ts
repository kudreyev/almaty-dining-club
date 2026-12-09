import { describe, expect, it } from 'vitest'
import { DEFAULT_RAFFLE_CONFIG } from './config'
import { pickWheelSector } from './wheel'

describe('wheel server-side distribution', () => {
  it('matches 40 / 30 / 15 / 10 / 5 % distribution within 1 pp over 100,000 spins', () => {
    const N = 100_000
    const counts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }
    const sectors = DEFAULT_RAFFLE_CONFIG.wheel_sectors

    for (let i = 0; i < N; i++) {
      const outcome = pickWheelSector(sectors)
      expect(outcome.sectorIndex).toBeGreaterThanOrEqual(0)
      expect(outcome.sectorIndex).toBeLessThan(sectors.length)
      expect(outcome.tickets).toBe(sectors[outcome.sectorIndex])
      counts[outcome.tickets] = (counts[outcome.tickets] ?? 0) + 1
    }

    const expectedPct: Record<number, number> = {
      1: 40,
      2: 30,
      3: 15,
      4: 10,
      5: 5,
    }

    for (const [ticketsStr, expected] of Object.entries(expectedPct)) {
      const tickets = Number(ticketsStr)
      const actualPct = (counts[tickets] / N) * 100
      expect(Math.abs(actualPct - expected)).toBeLessThanOrEqual(1.0)
    }
  })

  it('uses custom wheel_sectors from campaign config', () => {
    const custom = [10, 20, 30]
    const outcome = pickWheelSector(custom, () => 2)
    expect(outcome).toEqual({ sectorIndex: 2, tickets: 30 })
  })
})
