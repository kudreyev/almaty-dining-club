import { randomInt } from 'node:crypto'
import { pluralizeRu } from './format'

export type WheelSpinOutcome = {
  sectorIndex: number
  points: number
}

export type WheelOddsItem = {
  points: number
  sectorCount: number
  percent: number
}

/**
 * Равновероятный криптостойкий выбор сектора колеса на сервере.
 * Клиент только анимирует колесо до возвращённого sectorIndex.
 */
export function pickWheelSector(
  wheelSectors: readonly number[],
  rng: (maxExclusive: number) => number = (max) => randomInt(0, max),
): WheelSpinOutcome {
  if (!wheelSectors.length) {
    throw new Error('wheel_sectors must not be empty')
  }
  const sectorIndex = rng(wheelSectors.length)
  if (!Number.isInteger(sectorIndex) || sectorIndex < 0 || sectorIndex >= wheelSectors.length) {
    throw new Error(`Invalid sectorIndex: ${sectorIndex}`)
  }
  return {
    sectorIndex,
    points: wheelSectors[sectorIndex],
  }
}

/**
 * Вычисляет вероятности (шансы) выпадения каждого номинала баллов напрямую из wheel_sectors.
 * Не хардкодит проценты.
 */
export function computeWheelOdds(wheelSectors: readonly number[]): WheelOddsItem[] {
  const total = wheelSectors.length
  if (total === 0) return []

  const counts = new Map<number, number>()
  for (const pts of wheelSectors) {
    counts.set(pts, (counts.get(pts) ?? 0) + 1)
  }

  return Array.from(counts.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([points, sectorCount]) => ({
      points,
      sectorCount,
      percent: Math.round((sectorCount / total) * 1000) / 10,
    }))
}

function formatPercent(percent: number): string {
  return Number.isInteger(percent) ? String(percent) : percent.toFixed(1).replace('.', ',')
}

/**
 * Форматирует строку шансов для экрана колеса и текста правил:
 * «1 балл — 40 %, 2 — 30 %, 3 — 15 %, 4 — 10 %, 5 — 5 %».
 */
export function formatWheelOddsText(wheelSectors: readonly number[]): string {
  const odds = computeWheelOdds(wheelSectors)
  return odds
    .map((item, idx) => {
      const label =
        idx === 0
          ? `${item.points} ${pluralizeRu(item.points, 'балл', 'балла', 'баллов')}`
          : String(item.points)
      return `${label} — ${formatPercent(item.percent)} %`
    })
    .join(', ')
}
