import { describe, expect, it } from 'vitest'
import {
  buildSnapshotCsv,
  hashSnapshotCsv,
  pickReplacementRandomWinner,
  pickReplacementTopWinner,
  runDeterministicDraw,
  sortLeaderboardEntries,
  type SnapshotEntry,
} from './draw'

function makeEntry(
  overrides: Partial<SnapshotEntry> & { participantId: string; participantNumber: number },
): SnapshotEntry {
  return {
    userId: `user-${overrides.participantNumber}`,
    points: 10,
    reachedAt: '2026-12-15T10:00:00.000Z',
    firstActionAt: '2026-12-10T10:00:00.000Z',
    ...overrides,
  }
}

describe('leaderboard sorting and deterministic draw', () => {
  it('sorts by points DESC, reachedAt ASC, firstActionAt ASC, participantId ASC', () => {
    const entries: SnapshotEntry[] = [
      makeEntry({
        participantId: 'p-3',
        participantNumber: 3,
        points: 20,
        reachedAt: '2026-12-15T12:00:00.000Z',
        firstActionAt: '2026-12-10T09:00:00.000Z',
      }),
      makeEntry({
        participantId: 'p-1',
        participantNumber: 1,
        points: 20,
        reachedAt: '2026-12-15T11:00:00.000Z',
        firstActionAt: '2026-12-10T10:00:00.000Z',
      }),
      makeEntry({
        participantId: 'p-2',
        participantNumber: 2,
        points: 20,
        reachedAt: '2026-12-15T11:00:00.000Z',
        firstActionAt: '2026-12-10T08:00:00.000Z',
      }),
      makeEntry({
        participantId: 'p-4',
        participantNumber: 4,
        points: 25,
        reachedAt: '2026-12-16T10:00:00.000Z',
      }),
      makeEntry({
        participantId: 'p-zero',
        participantNumber: 5,
        points: 0,
      }),
    ]

    const ranked = sortLeaderboardEntries(entries)
    expect(ranked.map((r) => r.participantId)).toEqual(['p-4', 'p-2', 'p-1', 'p-3'])
    expect(ranked.map((r) => r.rank)).toEqual([1, 2, 3, 4])
  })

  it('produces identical winners for the same snapshot and seed, excludes top winner from random pool, max 1 prize per participant', () => {
    const snapshot: SnapshotEntry[] = Array.from({ length: 12 }, (_, idx) =>
      makeEntry({
        participantId: `p-${String(idx + 1).padStart(2, '0')}`,
        participantNumber: idx + 1,
        points: (idx + 1) * 3,
        reachedAt: `2026-12-15T10:${String(idx).padStart(2, '0')}:00.000Z`,
      }),
    )

    const { csv, hash } = buildSnapshotCsv(snapshot)
    expect(csv.startsWith('participant_id,points,reached_at,first_action_at\n')).toBe(true)
    expect(hash).toBe(hashSnapshotCsv(csv))

    const runA = runDeterministicDraw({
      snapshot,
      seed: 'dice-4-2-6-1-5',
      topWinnersCount: 1,
      randomWinnersCount: 5,
    })
    const runB = runDeterministicDraw({
      snapshot,
      seed: 'dice-4-2-6-1-5',
      topWinnersCount: 1,
      randomWinnersCount: 5,
    })

    expect(runA).toEqual(runB)
    expect(runA.topWinners.map((w) => w.participantId)).toEqual(['p-12'])
    expect(runA.randomWinners).toHaveLength(5)
    expect(runA.lastDrawIndex).toBe(5)

    const allWinnerIds = [
      ...runA.topWinners.map((w) => w.participantId),
      ...runA.randomWinners.map((w) => w.entry.participantId),
    ]
    expect(new Set(allWinnerIds).size).toBe(6)
    expect(runA.randomWinners.some((w) => w.entry.participantId === 'p-12')).toBe(false)
  })

  it('replaces disqualified random winner continuing sequence from i + 1 and top winner with next ranked', () => {
    const snapshot: SnapshotEntry[] = Array.from({ length: 10 }, (_, idx) =>
      makeEntry({
        participantId: `p-${String(idx + 1).padStart(2, '0')}`,
        participantNumber: idx + 1,
        points: (idx + 1) * 2,
      }),
    )

    const initial = runDeterministicDraw({
      snapshot,
      seed: 'live-seed-777',
      topWinnersCount: 1,
      randomWinnersCount: 5,
    })

    const usedIds = new Set<string>([
      ...initial.topWinners.map((w) => w.participantId),
      ...initial.randomWinners.map((w) => w.entry.participantId),
    ])

    const replacementRandom = pickReplacementRandomWinner({
      snapshot,
      seed: 'live-seed-777',
      lastDrawIndex: initial.lastDrawIndex,
      alreadyWinnerOrDisqualifiedIds: usedIds,
    })
    expect(replacementRandom).not.toBeNull()
    expect(replacementRandom!.drawIndex).toBe(6)
    expect(usedIds.has(replacementRandom!.entry.participantId)).toBe(false)

    const replacementRandomAgain = pickReplacementRandomWinner({
      snapshot,
      seed: 'live-seed-777',
      lastDrawIndex: initial.lastDrawIndex,
      alreadyWinnerOrDisqualifiedIds: usedIds,
    })
    expect(replacementRandomAgain).toEqual(replacementRandom)

    usedIds.add(replacementRandom!.entry.participantId)
    const replacementTop = pickReplacementTopWinner({
      snapshot,
      alreadyWinnerOrDisqualifiedIds: usedIds,
    })
    expect(replacementTop).not.toBeNull()
    expect(usedIds.has(replacementTop!.participantId)).toBe(false)
  })
})
