import { NextResponse } from 'next/server'
import { getGuestAccess } from '@/lib/guest-access'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { moderateOrDeleteReview } from '@/lib/raffle/service'

export async function DELETE(
  _req: Request,
  context: { params: Promise<{ slug: string; reviewId: string }> },
) {
  const { reviewId } = await context.params
  const access = await getGuestAccess()
  if (access.kind !== 'member') {
    return NextResponse.json({ error: 'Требуется авторизация.' }, { status: 401 })
  }

  const admin = createSupabaseAdminClient()
  const { data: review } = await admin
    .from('venue_reviews')
    .select('id, user_id, moderation_status')
    .eq('id', reviewId)
    .maybeSingle<{ id: string; user_id: string; moderation_status: string }>()

  if (!review || review.user_id !== access.user.id) {
    return NextResponse.json({ error: 'Отзыв не найден.' }, { status: 404 })
  }

  const res = await moderateOrDeleteReview({
    reviewId: review.id,
    action: 'delete',
    reason: 'Удалён автором',
    moderatorUserId: access.user.id,
  })

  return NextResponse.json({ ok: true, revoked_spins: res.revokedSpins })
}
