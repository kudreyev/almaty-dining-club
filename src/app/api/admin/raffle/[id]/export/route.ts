import { NextResponse } from 'next/server'
import { assertAdminApi, assertFinanceApi } from '@/lib/admin'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import {
  buildAccountingCsvForFinance,
  getCampaignById,
  loadCampaignRankedEntries,
} from '@/lib/raffle/service'
import { maskParticipantName } from '@/lib/raffle/format'

function csvEscape(v: unknown): string {
  const s = v == null ? '' : String(v)
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

function toCsv(headers: string[], rows: unknown[][]): string {
  const lines = [
    headers.map(csvEscape).join(','),
    ...rows.map((r) => r.map(csvEscape).join(',')),
  ]
  return `\uFEFF${lines.join('\n')}\n`
}

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params
  const url = new URL(req.url)
  const kind = url.searchParams.get('kind') ?? 'participants'

  // Бухгалтерский CSV с расшифрованным ИИН — строго только роль finance!
  if (kind === 'accounting') {
    const fin = await assertFinanceApi()
    if (!fin.ok) return fin.response

    const campaign = await getCampaignById(id)
    if (!campaign) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const { csv } = await buildAccountingCsvForFinance({
      campaignId: campaign.id,
      actorUserId: fin.user.id,
    })

    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="campaign-${campaign.slug}-accounting.csv"`,
        'Cache-Control': 'no-store',
      },
    })
  }

  const auth = await assertAdminApi()
  if (!auth.ok) return auth.response

  const campaign = await getCampaignById(id)
  if (!campaign) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const admin = createSupabaseAdminClient()

  if (kind === 'snapshot') {
    const { data: draw } = await admin
      .from('raffle_draws')
      .select('snapshot_csv, snapshot_hash')
      .eq('campaign_id', campaign.id)
      .maybeSingle<{ snapshot_csv: string; snapshot_hash: string }>()
    if (!draw) {
      return NextResponse.json({ error: 'Снапшот ещё не заморожен.' }, { status: 404 })
    }
    return new NextResponse(draw.snapshot_csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="campaign-${campaign.slug}-snapshot.csv"`,
        'X-Snapshot-Sha256': draw.snapshot_hash,
      },
    })
  }

  if (kind === 'leaderboard') {
    const ranked = await loadCampaignRankedEntries(campaign.id)
    const csv = toCsv(
      [
        'rank',
        'participant_id',
        'participant_number',
        'display_name',
        'points',
        'reached_at',
        'first_action_at',
      ],
      ranked.map((r) => [
        r.rank,
        r.participantId,
        r.participantNumber,
        maskParticipantName(r.displayName, r.participantNumber, r.publicityConsent),
        r.points,
        r.reachedAt,
        r.firstActionAt,
      ]),
    )
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="campaign-${campaign.slug}-leaderboard.csv"`,
      },
    })
  }

  if (kind === 'visits') {
    const { data: visits } = await admin
      .from('raffle_visits')
      .select(
        'id, user_id, restaurant_id, staff_user_id, confirmed_at, venue_day, is_first_at_venue, spins_awarded, status, annul_reason, restaurants(restaurant_name), profiles(phone, display_name)',
      )
      .eq('campaign_id', campaign.id)
      .order('confirmed_at', { ascending: false })
      .limit(50_000)

    const rows = (visits ?? []).map((v: Record<string, unknown>) => {
      const rest = Array.isArray(v.restaurants) ? v.restaurants[0] : v.restaurants
      const prof = Array.isArray(v.profiles) ? v.profiles[0] : v.profiles
      return [
        v.id,
        v.confirmed_at,
        v.venue_day,
        (rest as { restaurant_name?: string } | null)?.restaurant_name ?? '',
        v.user_id,
        (prof as { phone?: string } | null)?.phone ?? '',
        (prof as { display_name?: string } | null)?.display_name ?? '',
        v.staff_user_id ?? '',
        v.is_first_at_venue ? 'yes' : 'no',
        v.spins_awarded,
        v.status,
        v.annul_reason ?? '',
      ]
    })

    const csv = toCsv(
      [
        'visit_id',
        'confirmed_at',
        'venue_day',
        'venue_name',
        'user_id',
        'phone',
        'display_name',
        'staff_user_id',
        'is_first',
        'spins_awarded',
        'status',
        'annul_reason',
      ],
      rows,
    )
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="campaign-${campaign.slug}-visits.csv"`,
      },
    })
  }

  // default: participants
  const [{ data: participants }, { data: spins }] = await Promise.all([
    admin
      .from('raffle_participants')
      .select(
        'id, user_id, participant_number, first_action_at, rules_version, rules_accepted_at, age_confirmed_at, publicity_consent, status, disqualify_reason_code, status_reason, profiles(phone, display_name)',
      )
      .eq('campaign_id', campaign.id)
      .order('participant_number', { ascending: true })
      .limit(50_000),
    admin
      .from('raffle_spins')
      .select('user_id, status, points')
      .eq('campaign_id', campaign.id)
      .limit(100_000),
  ])

  const stats = new Map<string, { available: number; spun: number; points: number }>()
  for (const s of (spins ?? []) as Array<{
    user_id: string
    status: string
    points: number | null
  }>) {
    const cur = stats.get(s.user_id) ?? { available: 0, spun: 0, points: 0 }
    if (s.status === 'available') cur.available += 1
    if (s.status === 'spun') {
      cur.spun += 1
      cur.points += s.points ?? 0
    }
    stats.set(s.user_id, cur)
  }

  const rows = (participants ?? []).map((p: Record<string, unknown>) => {
    const prof = Array.isArray(p.profiles) ? p.profiles[0] : p.profiles
    const st = stats.get(String(p.user_id)) ?? { available: 0, spun: 0, points: 0 }
    return [
      p.id,
      p.participant_number,
      p.user_id,
      (prof as { phone?: string } | null)?.phone ?? '',
      (prof as { display_name?: string } | null)?.display_name ?? '',
      p.status,
      p.disqualify_reason_code ?? '',
      p.status_reason ?? '',
      p.rules_version ?? '',
      p.rules_accepted_at ?? '',
      p.age_confirmed_at ?? '',
      p.publicity_consent ? 'yes' : 'no',
      p.first_action_at,
      st.available,
      st.spun,
      st.points,
    ]
  })

  const csv = toCsv(
    [
      'participant_id',
      'participant_number',
      'user_id',
      'phone',
      'display_name',
      'status',
      'disqualify_reason_code',
      'status_reason',
      'rules_version',
      'rules_accepted_at',
      'age_confirmed_at',
      'publicity_consent',
      'first_action_at',
      'spins_available',
      'spins_used',
      'points',
    ],
    rows,
  )

  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="campaign-${campaign.slug}-participants.csv"`,
    },
  })
}
