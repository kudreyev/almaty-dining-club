import { NextResponse } from 'next/server'
import { getGuestAccess } from '@/lib/guest-access'
import { createGuestReview, getCampaignBySlug } from '@/lib/raffle/service'

export async function POST(
  req: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params
  const campaign = await getCampaignBySlug(slug)
  if (!campaign || campaign.status === 'draft') {
    return NextResponse.json({ error: 'Кампания не найдена.' }, { status: 404 })
  }

  const access = await getGuestAccess()
  if (access.kind !== 'member') {
    return NextResponse.json(
      { error: 'Войдите и подтвердите номер телефона.' },
      { status: 401 },
    )
  }

  let bodyJson: {
    restaurant_id?: string
    rating?: number
    body?: string
    photo_urls?: string[]
  }
  try {
    bodyJson = (await req.json()) as typeof bodyJson
  } catch {
    return NextResponse.json({ error: 'Некорректный JSON.' }, { status: 400 })
  }

  const restaurantId = String(bodyJson.restaurant_id ?? '').trim()
  const rating = Number(bodyJson.rating)
  const text = String(bodyJson.body ?? '')
  const photoUrls = Array.isArray(bodyJson.photo_urls)
    ? bodyJson.photo_urls.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
    : []

  if (!restaurantId) {
    return NextResponse.json({ error: 'Выберите заведение.' }, { status: 400 })
  }

  const outcome = await createGuestReview({
    campaign,
    userId: access.user.id,
    restaurantId,
    rating,
    body: text,
    photoUrls,
  })

  if (!outcome.ok) {
    const messages: Record<typeof outcome.reason, string> = {
      invalid_rating: 'Выберите оценку от 1 до 5.',
      deadline_passed: 'Приём отзывов для этого розыгрыша уже завершён.',
      ineligible: 'Этот аккаунт не участвует в розыгрыше.',
      too_short: `Текст отзыва должен быть не короче ${campaign.config.review_min_text_length} символов.`,
      no_photos: `Прикрепите не меньше ${campaign.config.review_min_photos} фото.`,
      no_visit: 'Отзыв можно оставить только о заведении, где у вас есть засчитанный визит.',
      already_rewarded: 'Вы уже получили прокрут за отзыв об этом заведении.',
    }
    return NextResponse.json(
      { error: messages[outcome.reason], reason: outcome.reason },
      { status: 400 },
    )
  }

  return NextResponse.json({
    ok: true,
    review_id: outcome.reviewId,
    spins_awarded: outcome.spinsAwarded,
  })
}
