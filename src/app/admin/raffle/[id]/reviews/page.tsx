import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireAdmin } from '@/lib/admin'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { getCampaignById } from '@/lib/raffle/service'
import { formatAlmatyDate } from '@/lib/raffle/format'
import { moderateReviewAction } from '../../actions'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

export const dynamic = 'force-dynamic'

type PageProps = {
  params: Promise<{ id: string }>
  searchParams: Promise<{ status?: string }>
}

export default async function AdminRaffleReviewsPage({ params, searchParams }: PageProps) {
  await requireAdmin()
  const { id } = await params
  const { status = 'pending' } = await searchParams
  const campaign = await getCampaignById(id)
  if (!campaign) notFound()

  const admin = createSupabaseAdminClient()
  let q = admin
    .from('venue_reviews')
    .select('*, restaurants(restaurant_name), profiles(phone, display_name)')
    .eq('campaign_id', campaign.id)
    .order('created_at', { ascending: false })
    .limit(200)

  if (status !== 'all') {
    q = q.eq('moderation_status', status)
  }

  const { data: reviews } = await q

  const tabs = [
    { key: 'pending', label: 'На проверке' },
    { key: 'approved', label: 'Одобренные' },
    { key: 'rejected', label: 'Отклонённые' },
    { key: 'all', label: 'Все' },
  ]

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-5 py-8">
      <div>
        <Link href={`/admin/raffle/${campaign.id}`} className="text-sm text-gray-500 hover:text-gray-900">
          ← Назад к кампании
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">
          Модерация отзывов — {campaign.title}
        </h1>
        <p className="mt-1 text-xs text-gray-500">
          Отклоняем только отзывы не о заведении, с чужими/неуместными фото, оскорблениями, спамом
          или копии. Низкая оценка — не причина для отклонения! При отклонении прокрут и билетики
          автоматически отзываются.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={`/admin/raffle/${campaign.id}/reviews?status=${t.key}`}
            className={`rounded-xl px-3.5 py-2 text-xs font-medium ${
              status === t.key
                ? 'bg-neutral-900 text-white'
                : 'border border-gray-200 bg-white text-gray-700 hover:bg-gray-50'
            }`}
          >
            {t.label}
          </Link>
        ))}
      </div>

      {!reviews || reviews.length === 0 ? (
        <Card padding="lg">
          <p className="text-center text-sm text-gray-500">Отзывов в этой категории нет.</p>
        </Card>
      ) : (
        <div className="space-y-4">
          {(reviews as Array<Record<string, unknown>>).map((rev) => {
            const rest = (Array.isArray(rev.restaurants) ? rev.restaurants[0] : rev.restaurants) as {
              restaurant_name?: string
            } | null
            const prof = (Array.isArray(rev.profiles) ? rev.profiles[0] : rev.profiles) as {
              phone?: string
              display_name?: string
            } | null
            const photos = (rev.photo_urls as string[]) ?? []

            return (
              <Card key={String(rev.id)} padding="md" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-neutral-900">
                      {rest?.restaurant_name ?? 'Заведение'} · {Number(rev.rating)} ★
                    </p>
                    <p className="text-xs text-gray-500">
                      {prof?.display_name || 'Без имени'} ({prof?.phone || '—'}) ·{' '}
                      {formatAlmatyDate(String(rev.created_at))}
                    </p>
                  </div>
                  <Badge
                    color={
                      rev.moderation_status === 'approved'
                        ? 'green'
                        : rev.moderation_status === 'rejected'
                          ? 'accent'
                          : 'dark'
                    }
                  >
                    {String(rev.moderation_status)}
                  </Badge>
                </div>

                <p className="whitespace-pre-wrap text-sm text-neutral-800">{String(rev.body)}</p>

                {photos.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {photos.map((url) => (
                      <a key={url} href={url} target="_blank" rel="noreferrer">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={url}
                          alt="Фото из отзыва"
                          className="h-24 w-24 rounded-lg border object-cover"
                        />
                      </a>
                    ))}
                  </div>
                ) : null}

                {rev.moderation_reason ? (
                  <p className="text-xs text-red-700">Причина: {String(rev.moderation_reason)}</p>
                ) : null}

                {rev.moderation_status === 'pending' || rev.moderation_status === 'approved' ? (
                  <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 pt-3">
                    {rev.moderation_status === 'pending' ? (
                      <form action={moderateReviewAction}>
                        <input type="hidden" name="campaign_id" value={campaign.id} />
                        <input type="hidden" name="review_id" value={String(rev.id)} />
                        <input type="hidden" name="decision" value="approve" />
                        <button
                          type="submit"
                          className="rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                        >
                          Одобрить
                        </button>
                      </form>
                    ) : null}

                    <form action={moderateReviewAction} className="flex flex-1 flex-wrap gap-2">
                      <input type="hidden" name="campaign_id" value={campaign.id} />
                      <input type="hidden" name="review_id" value={String(rev.id)} />
                      <input type="hidden" name="decision" value="reject" />
                      <input
                        name="reason"
                        required
                        placeholder="Причина отклонения (чужое фото / спам / не о заведении)"
                        className="min-w-[200px] flex-1 rounded-xl border border-gray-200 px-3 py-2 text-xs"
                      />
                      <button
                        type="submit"
                        className="rounded-xl bg-red-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-red-700"
                      >
                        Отклонить и отозвать прокрут
                      </button>
                    </form>
                  </div>
                ) : null}
              </Card>
            )
          })}
        </div>
      )}
    </div>
  )
}
