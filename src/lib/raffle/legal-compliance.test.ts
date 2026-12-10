import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RAFFLE_AUDIT_ACTIONS } from './audit'
import { DEFAULT_RAFFLE_CONFIG, resolveRaffleConfig, validateRaffleConfig } from './config'
import { buildCampaignRulesParagraphs, CAMPAIGN_COPY } from './copy'
import { pickReplacementRandomWinner, pickReplacementTopWinner, type SnapshotEntry } from './draw'
import { isWinnerClaimExpired } from './engine'
import { formatPointsCount, maskParticipantName } from './format'
import { DISQUALIFY_REASON_CODES, validateDisqualifyInput } from './reasons'

function collectSourceFiles(dir: string): string[] {
  const out: string[] = []
  let entries: string[] = []
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of entries) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) {
      out.push(...collectSourceFiles(full))
    } else if (/\.(ts|tsx)$/.test(name) && !name.endsWith('.test.ts')) {
      out.push(full)
    }
  }
  return out
}

describe('legal compliance — acceptance criteria (v1.1)', () => {
  it('contains zero prohibited words across all static campaign strings and UI/domain files', () => {
    const root = resolve(process.cwd())
    const dirsToScan = [
      join(root, 'src/lib/raffle'),
      join(root, 'src/components/raffle'),
      join(root, 'src/app/raffle'),
      join(root, 'src/app/admin/raffle'),
      join(root, 'src/app/api/campaigns'),
      join(root, 'src/app/api/admin/raffle'),
    ]

    // Запрещённые слова из раздела 1 спецификации (без проверки названий заведений)
    const prohibitedPatterns: Array<{ label: string; regex: RegExp }> = [
      { label: 'лотерея', regex: /лотере[яюейи]/i },
      { label: 'билет', regex: /билет/i },
      { label: 'ставка', regex: /(?:^|[^а-яёa-z])ставк[аиуео]/i },
      { label: 'джекпот', regex: /джекпот/i },
      { label: 'казино', regex: /казино/i },
      { label: 'гарантированный выигрыш', regex: /гарантированн[а-яё]*\s+выигрыш/i },
      { label: 'алкоголь', regex: /алкогол|спиртн/i },
      {
        label: 'упоминание алкоголя',
        regex:
          /(?:^|[^а-яёa-z])(пив[оауе]|вин[оауе]|водк[аиуе]|коктейл[ьяей]|виски|шампанск[а-яё]+|коньяк[а-яё]*|текил[а-яё]+|лик[её]р[а-яё]*|бар[ауеом]?)(?:$|[^а-яёa-z])/i,
      },
    ]

    const files = dirsToScan.flatMap(collectSourceFiles)
    expect(files.length).toBeGreaterThan(10)

    const violations: string[] = []
    for (const file of files) {
      const content = readFileSync(file, 'utf8')
      for (const { label, regex } of prohibitedPatterns) {
        const match = content.match(regex)
        if (match) {
          violations.push(`${file.replace(root, '')}: matched "${label}" → "${match[0]}"`)
        }
      }
    }

    // Дополнительно проверяем сгенерированный текст правил и все константы CAMPAIGN_COPY
    const rules = buildCampaignRulesParagraphs({
      config: DEFAULT_RAFFLE_CONFIG,
      spinDeadlineAt: '2026-12-23T23:59:00+05:00',
      drawAt: '2026-12-25T19:00:00+05:00',
    })
    const allStaticStrings = [
      CAMPAIGN_COPY.screenTitle,
      CAMPAIGN_COPY.resultsTitle,
      CAMPAIGN_COPY.rulesUpdatedBanner,
      CAMPAIGN_COPY.reviewFormNotice,
      CAMPAIGN_COPY.consentAgeTemplate(18),
      CAMPAIGN_COPY.consentRulesText,
      CAMPAIGN_COPY.joinDisclaimerTemplate(18),
      CAMPAIGN_COPY.consentPublicityText,
      CAMPAIGN_COPY.claimPrizeTitle,
      CAMPAIGN_COPY.claimPrizeIdNotice,
      CAMPAIGN_COPY.oddsButtonLabel,
      rules.title,
      rules.intro,
      ...rules.howToEarn,
      rules.wheelAndOdds,
      ...rules.prizesBullets,
      rules.fairPlay,
      rules.organizerLine,
      formatPointsCount(1),
      formatPointsCount(2),
      formatPointsCount(5),
    ]

    for (const s of allStaticStrings) {
      for (const { label, regex } of prohibitedPatterns) {
        if (regex.test(s)) {
          violations.push(`static copy matched "${label}": ${s}`)
        }
      }
    }

    expect(violations).toEqual([])
  })

  it('rejects saving campaign config when prizes counts do not match top_winners_count and random_winners_count', () => {
    const valid = resolveRaffleConfig(DEFAULT_RAFFLE_CONFIG)
    expect(validateRaffleConfig(valid)).toEqual({ ok: true })

    // Несоответствие random_winners_count (в prizes 3 вместо 5)
    const badRandom = resolveRaffleConfig({
      ...DEFAULT_RAFFLE_CONFIG,
      top_winners_count: 1,
      random_winners_count: 5,
      prizes: [
        { type: 'top', name: 'Приз 1', value_kzt: 500000, count: 1 },
        { type: 'random', name: 'Приз 2', value_kzt: 50000, count: 3 },
      ],
    })
    const resRandom = validateRaffleConfig(badRandom)
    expect(resRandom.ok).toBe(false)

    // Несоответствие top_winners_count (в prizes 2 вместо 1)
    const badTop = resolveRaffleConfig({
      ...DEFAULT_RAFFLE_CONFIG,
      top_winners_count: 1,
      random_winners_count: 5,
      prizes: [
        { type: 'top', name: 'Приз 1', value_kzt: 500000, count: 2 },
        { type: 'random', name: 'Приз 2', value_kzt: 50000, count: 5 },
      ],
    })
    const resTop = validateRaffleConfig(badTop)
    expect(resTop.ok).toBe(false)

    // Сумма нескольких записей одного типа допустима, если итог совпадает
    const multiGroupValid = resolveRaffleConfig({
      ...DEFAULT_RAFFLE_CONFIG,
      top_winners_count: 1,
      random_winners_count: 5,
      prizes: [
        { type: 'top', name: 'Главный приз', value_kzt: 500000, count: 1 },
        { type: 'random', name: 'Сертификат A', value_kzt: 50000, count: 2 },
        { type: 'random', name: 'Сертификат B', value_kzt: 30000, count: 3 },
      ],
    })
    expect(validateRaffleConfig(multiGroupValid)).toEqual({ ok: true })
  })

  it('masks participant name strictly based on publicity_consent', () => {
    expect(maskParticipantName('Айгерим Касымова', 4821, false)).toBe('Участник 4821')
    expect(maskParticipantName('Айгерим Касымова', 4821, false, '+77773071234')).toBe('*1234')
    expect(maskParticipantName('Айгерим Касымова', 4821, true)).toBe('Айгерим К.')
    expect(maskParticipantName('Айгерим', 4821, true)).toBe('Айгерим')
    expect(maskParticipantName('', 4821, true)).toBe('Участник 4821')
    expect(maskParticipantName('', 4821, true, '+77066679432')).toBe('*9432')
  })

  it('validates disqualify reason codes and requires comment for "other"', () => {
    expect(DISQUALIFY_REASON_CODES).toContain('multi_account')
    expect(DISQUALIFY_REASON_CODES).toContain('underage')
    expect(DISQUALIFY_REASON_CODES).toContain('other')

    expect(validateDisqualifyInput({ reasonCode: 'multi_account', comment: '' }).ok).toBe(true)
    expect(validateDisqualifyInput({ reasonCode: 'other', comment: '   ' }).ok).toBe(false)
    expect(
      validateDisqualifyInput({ reasonCode: 'other', comment: 'Повторное нарушение' }).ok,
    ).toBe(true)
    expect(validateDisqualifyInput({ reasonCode: 'unknown_code', comment: 'x' }).ok).toBe(false)
  })

  it('supports deterministic replacement of disqualified top and random winners under section 9.6 rules', () => {
    const snapshot: SnapshotEntry[] = [
      {
        participantId: 'p-1',
        userId: 'u-1',
        participantNumber: 1,
        points: 50,
        reachedAt: '2026-12-10T10:00:00Z',
        firstActionAt: '2026-12-01T10:00:00Z',
      },
      {
        participantId: 'p-2',
        userId: 'u-2',
        participantNumber: 2,
        points: 40,
        reachedAt: '2026-12-10T10:00:00Z',
        firstActionAt: '2026-12-01T10:00:00Z',
      },
      {
        participantId: 'p-3',
        userId: 'u-3',
        participantNumber: 3,
        points: 30,
        reachedAt: '2026-12-10T10:00:00Z',
        firstActionAt: '2026-12-01T10:00:00Z',
      },
    ]

    const nextTop = pickReplacementTopWinner({
      snapshot,
      alreadyWinnerOrDisqualifiedIds: new Set(['p-1']),
    })
    expect(nextTop?.participantId).toBe('p-2')

    const nextRandom = pickReplacementRandomWinner({
      snapshot,
      seed: 'seed-99',
      lastDrawIndex: 5,
      alreadyWinnerOrDisqualifiedIds: new Set(['p-1', 'p-2']),
    })
    expect(nextRandom?.entry.participantId).toBe('p-3')
    expect(nextRandom?.drawIndex).toBe(6)
  })

  it('detects expired prize claim deadline after prize_claim_days', () => {
    const deadline = '2026-12-29T12:00:00.000Z'
    expect(
      isWinnerClaimExpired(
        { status: 'pending_verification', claim_submitted_at: null, claim_deadline_at: deadline },
        new Date('2026-12-29T11:59:59.000Z'),
      ),
    ).toBe(false)

    expect(
      isWinnerClaimExpired(
        { status: 'pending_verification', claim_submitted_at: null, claim_deadline_at: deadline },
        new Date('2026-12-29T12:00:01.000Z'),
      ),
    ).toBe(true)

    // Если получение уже подтверждено — не просрочен
    expect(
      isWinnerClaimExpired(
        {
          status: 'pending_verification',
          claim_submitted_at: '2026-12-20T10:00:00.000Z',
          claim_deadline_at: deadline,
        },
        new Date('2027-01-10T12:00:00.000Z'),
      ),
    ).toBe(false)
  })

  it('includes all required admin audit actions', () => {
    const requiredAuditActions = [
      'participant_disqualified',
      'participant_restored',
      'visit_annulled',
      'review_approved',
      'review_rejected',
      'config_updated',
      'rules_version_updated',
      'draw_frozen',
      'draw_run',
      'winner_replaced',
      'winner_status_updated',
    ] as const
    for (const action of requiredAuditActions) {
      expect(RAFFLE_AUDIT_ACTIONS).toContain(action)
    }
  })
})
