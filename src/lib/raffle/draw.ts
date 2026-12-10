import { createHash } from 'node:crypto'

export type SnapshotEntry = {
  /** Идентификатор участника (стабильный ключ для сортировки и CSV). */
  participantId: string
  userId: string
  participantNumber: number
  displayName?: string | null
  phone?: string | null
  publicityConsent?: boolean
  points: number
  /** Время последнего засчитанного (status = spun) прокрута. */
  reachedAt: string
  firstActionAt: string
}

export type RankedEntry = SnapshotEntry & {
  rank: number
}

export type RandomWinnerPick = {
  drawIndex: number
  entry: SnapshotEntry
}

export type DrawExecutionResult = {
  topWinners: RankedEntry[]
  randomWinners: RandomWinnerPick[]
  lastDrawIndex: number
}

function compareIsoAsc(a: string, b: string): number {
  const ta = new Date(a).getTime()
  const tb = new Date(b).getTime()
  if (ta !== tb) return ta - tb
  return a.localeCompare(b)
}

function compareParticipantIdAsc(a: SnapshotEntry, b: SnapshotEntry): number {
  if (a.participantNumber !== b.participantNumber) {
    return a.participantNumber - b.participantNumber
  }
  return a.participantId.localeCompare(b.participantId)
}

/**
 * Сортировка рейтинга по спецификации (раздел 6.5 и 9.5):
 * 1) points по убыванию
 * 2) reached_at по возрастанию
 * 3) first_action_at по возрастанию
 * 4) participant_id по возрастанию
 */
export function sortLeaderboardEntries(entries: readonly SnapshotEntry[]): RankedEntry[] {
  const filtered = entries.filter((e) => e.points > 0)
  const sorted = [...filtered].sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points
    const byReached = compareIsoAsc(a.reachedAt, b.reachedAt)
    if (byReached !== 0) return byReached
    const byFirst = compareIsoAsc(a.firstActionAt, b.firstActionAt)
    if (byFirst !== 0) return byFirst
    return compareParticipantIdAsc(a, b)
  })
  return sorted.map((entry, idx) => ({ ...entry, rank: idx + 1 }))
}

/**
 * Снапшот участников (status = active, points > 0) по возрастанию participant_id.
 * Формат CSV: participant_id,points,reached_at,first_action_at
 */
export function buildSnapshotCsv(entries: readonly SnapshotEntry[]): {
  ordered: SnapshotEntry[]
  csv: string
  hash: string
} {
  const ordered = entries
    .filter((e) => e.points > 0)
    .sort((a, b) => a.participantId.localeCompare(b.participantId))

  const lines = [
    'participant_id,points,reached_at,first_action_at',
    ...ordered.map(
      (e) =>
        `${e.participantId},${e.points},${new Date(e.reachedAt).toISOString()},${new Date(e.firstActionAt).toISOString()}`,
    ),
  ]
  const csv = `${lines.join('\n')}\n`
  const hash = hashSnapshotCsv(csv)
  return { ordered, csv, hash }
}

export function hashSnapshotCsv(csv: string): string {
  return createHash('sha256').update(csv, 'utf8').digest('hex')
}

export function parseSnapshotCsv(csv: string): Array<{
  participantId: string
  points: number
  reachedAt: string
  firstActionAt: string
}> {
  const lines = csv
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  if (lines.length <= 1) return []
  return lines.slice(1).map((line) => {
    const [participantId, pointsRaw, reachedAt, firstActionAt] = line.split(',')
    return {
      participantId,
      points: Number.parseInt(pointsRaw, 10),
      reachedAt,
      firstActionAt,
    }
  })
}

/**
 * Взвешенный детерминированный выбор одного участника из пула по sha256("{seed}:{index}") % total.
 * Полностью совпадает с алгоритмом в разделе 9.6 спецификации.
 */
export function pickSingleWeightedWinner(
  pool: readonly SnapshotEntry[],
  seed: string,
  drawIndex: number,
): SnapshotEntry | null {
  if (pool.length === 0) return null
  const total = pool.reduce((sum, p) => sum + p.points, 0)
  if (total <= 0) return null

  const digestHex = createHash('sha256').update(`${seed}:${drawIndex}`, 'utf8').digest('hex')
  const r = Number(BigInt(`0x${digestHex}`) % BigInt(total))

  let acc = 0
  for (const p of pool) {
    acc += p.points
    if (r < acc) return p
  }
  return pool[pool.length - 1]
}

/**
 * Полный детерминированный розыгрыш призов по замороженному снапшоту и сиду:
 * 1) Главные призы — первые topWinnersCount по рейтингу.
 * 2) Случайные призы — выбор без возвращения из остальных (порядок пула по participantId).
 */
export function runDeterministicDraw(args: {
  snapshot: readonly SnapshotEntry[]
  seed: string
  topWinnersCount: number
  randomWinnersCount: number
  excludedParticipantIds?: ReadonlySet<string>
}): DrawExecutionResult {
  const excluded = args.excludedParticipantIds ?? new Set<string>()
  const eligible = args.snapshot.filter(
    (e) => e.points > 0 && !excluded.has(e.participantId),
  )

  const ranked = sortLeaderboardEntries(eligible)
  const topWinners = ranked.slice(0, Math.max(0, args.topWinnersCount))
  const topIds = new Set(topWinners.map((w) => w.participantId))

  const pool = eligible
    .filter((p) => !topIds.has(p.participantId))
    .sort((a, b) => a.participantId.localeCompare(b.participantId))

  const randomWinners: RandomWinnerPick[] = []
  let i = 0
  while (randomWinners.length < args.randomWinnersCount && pool.length > 0) {
    i += 1
    const picked = pickSingleWeightedWinner(pool, args.seed, i)
    if (!picked) break
    randomWinners.push({ drawIndex: i, entry: picked })
    const idx = pool.findIndex((p) => p.participantId === picked.participantId)
    if (idx >= 0) pool.splice(idx, 1)
  }

  return {
    topWinners,
    randomWinners,
    lastDrawIndex: i,
  }
}

/**
 * Замена снятого победителя главного приза:
 * следующий по рейтингу, кто ещё не выиграл и не снят.
 */
export function pickReplacementTopWinner(args: {
  snapshot: readonly SnapshotEntry[]
  alreadyWinnerOrDisqualifiedIds: ReadonlySet<string>
}): RankedEntry | null {
  const ranked = sortLeaderboardEntries(args.snapshot)
  return ranked.find((e) => !args.alreadyWinnerOrDisqualifiedIds.has(e.participantId)) ?? null
}

/**
 * Замена снятого случайного победителя:
 * продолжаем ту же последовательность с lastDrawIndex + 1 по тому же сиду,
 * исключив всех прежних (и снятых) победителей из пула.
 */
export function pickReplacementRandomWinner(args: {
  snapshot: readonly SnapshotEntry[]
  seed: string
  lastDrawIndex: number
  alreadyWinnerOrDisqualifiedIds: ReadonlySet<string>
}): RandomWinnerPick | null {
  const pool = args.snapshot
    .filter((p) => p.points > 0 && !args.alreadyWinnerOrDisqualifiedIds.has(p.participantId))
    .sort((a, b) => a.participantId.localeCompare(b.participantId))

  if (pool.length === 0) return null
  const nextIndex = args.lastDrawIndex + 1
  const picked = pickSingleWeightedWinner(pool, args.seed, nextIndex)
  if (!picked) return null
  return { drawIndex: nextIndex, entry: picked }
}
