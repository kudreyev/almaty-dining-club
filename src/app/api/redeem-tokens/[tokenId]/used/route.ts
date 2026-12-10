import { NextResponse } from 'next/server'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'

type RaffleVisitFeedback = {
  campaignSlug: string
  campaignTitle: string
  prizesSummary: string | null
  status: 'counted' | 'cooldown' | 'ineligible'
  spinsAwarded: number
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ tokenId: string }> },
) {
  const { tokenId } = await context.params
  if (!tokenId) {
    return NextResponse.json({ error: 'missing_token' }, { status: 400 })
  }

  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  const { data, error } = await supabase
    .from('redeem_tokens')
    .select('used_at')
    .eq('id', tokenId)
    .eq('user_id', user.id)
    .maybeSingle<{ used_at: string | null }>()

  if (error || !data) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 })
  }

  let raffle: RaffleVisitFeedback | null = null

  if (data.used_at) {
    try {
      const admin = createSupabaseAdminClient()
      const { data: redemption } = await admin
        .from('redemptions')
        .select('id')
        .eq('redeem_token_id', tokenId)
        .eq('user_id', user.id)
        .order('redeemed_at', { ascending: false })
        .limit(1)
        .maybeSingle<{ id: string }>()

      if (redemption?.id) {
        const { data: visit } = await admin
          .from('raffle_visits')
          .select(
            'status, spins_awarded, raffle_campaigns(slug, title, prizes_summary)',
          )
          .eq('redemption_id', redemption.id)
          .eq('user_id', user.id)
          .order('confirmed_at', { ascending: false })
          .limit(1)
          .maybeSingle<{
            status: string
            spins_awarded: number | null
            raffle_campaigns:
              | { slug: string; title: string; prizes_summary: string | null }
              | Array<{ slug: string; title: string; prizes_summary: string | null }>
              | null
          }>()

        if (visit) {
          const camp = Array.isArray(visit.raffle_campaigns)
            ? visit.raffle_campaigns[0]
            : visit.raffle_campaigns
          if (camp?.slug) {
            const mappedStatus: RaffleVisitFeedback['status'] =
              visit.status === 'counted'
                ? 'counted'
                : visit.status === 'rejected_cooldown'
                  ? 'cooldown'
                  : 'ineligible'

            raffle = {
              campaignSlug: camp.slug,
              campaignTitle: camp.title,
              prizesSummary: camp.prizes_summary ?? null,
              status: mappedStatus,
              spinsAwarded: Number(visit.spins_awarded ?? 0),
            }
          }
        }
      }
    } catch {
      // best-effort: never block token redemption status check
    }
  }

  return NextResponse.json({ usedAt: data.used_at, raffle })
}
