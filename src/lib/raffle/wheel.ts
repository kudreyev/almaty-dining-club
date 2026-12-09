import { randomInt } from 'node:crypto'

export type WheelSpinOutcome = {
  sectorIndex: number
  tickets: number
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
    tickets: wheelSectors[sectorIndex],
  }
}
