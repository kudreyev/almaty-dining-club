import { NextResponse } from 'next/server'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { getCampaignById, loadCampaignRankedEntries } from '@/lib/raffle/service'
import { maskParticipantName } from '@/lib/raffle/format'

async function ensureAdmin() {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return false
  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .maybeSingle<{ role: string | null }>()
  return profile?.role === 'admin'
}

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
  if (!(await ensureAdmin())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { id } = await context.params
  const campaign = await getCampaignById(id)
  if (!campaign) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const url = new URL(req.url)
  const kind = url.searchParams.get('kind') ?? 'participants'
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
        'Content-Disposition': `attachment; filename="raffle-${campaign.slug}-snapshot.csv"`,
        'X-Snapshot-Sha256': draw.snapshot_hash,
      },
    })
  }

  if (kind === 'leaderboard') {
    const ranked = await loadCampaignRankedEntries(campaign.id)
    const csv = toCsv(
      ['rank', 'participant_id', 'participant_number', 'display_name', 'tickets', 'reached_at', 'first_action_at'],
      ranked.map((r) => [
        r.rank,
        r.participantId,
        r.participantNumber,
        maskParticipantName(r.displayName, r.participantNumber),
        r.tickets,
        r.reachedAt,
        r.firstActionAt,
      ]),
    )
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="raffle-${campaign.slug}-leaderboard.csv"`,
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
        'Content-Disposition': `attachment; filename="raffle-${campaign.slug}-visits.csv"`,
      },
    })
  }

  // default: participants
  const [{ data: participants }, { data: spins }] = await Promise.all([
    admin
      .from('raffle_participants')
      .select(
        'id, user_id, participant_number, first_action_at, rules_accepted_at, status, status_reason, profiles(phone, display_name)',
      )
      .eq('campaign_id', campaign.id)
      .order('participant_number', { ascending: true })
      .limit(50_000),
    admin
      .from('raffle_spins')
      .select('user_id, status, tickets')
      .eq('campaign_id', campaign.id)
      .limit(100_000),
  ])

  const stats = new Map<string, { available: number; spun: number; tickets: number }>()
  for (const s of (spins ?? []) as Array<{ user_id: string; status: string; tickets: number | null }>) {
    const cur = stats.get(s.user_id) ?? { available: 0, spun: 0, tickets: 0 }
    if (s.status === 'available') cur.available += 1
    if (s.status === 'spun') {
      cur.spun += 1
      cur.tickets += s.tickets ?? 0
    }
    stats.set(s.user_id, cur)
  }

  const rows = (participants ?? []).map((p: Record<string, unknown>) => {
    const prof = Array.isArray(p.profiles) ? p.profiles[0] : p.profiles
    const st = stats.get(String(p.user_id)) ?? { available: 0, spun: 0, tickets: 0 }
    return [
      p.id,
      p.participant_number,
      p.user_id,
      (prof as { phone?: string } | null)?.phone ?? '',
      (prof as { display_name?: string } | null)?.display_name ?? '',
      p.status,
      p.status_reason ?? '',
      p.rules_accepted_at ?? '',
      p.first_action_at,
      st.available,
      st.spun,
      st.tickets,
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
      'status_reason',
      'rules_accepted_at',
      'first_action_at',
      'spins_available',
      'spins_used',
      'tickets',
    ],
    rows,
  )

  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="raffle-${campaign.slug}-participants.csv"`,
    },
  })
}
