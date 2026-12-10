import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { createSupabasePublicClient } from '@/lib/supabase/public'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { isCity, CITY_LABELS } from '@/lib/cities'
import { pageMetadata } from '@/lib/seo'
import { DEFAULT_TZ } from '@/lib/opening-hours'
import {
  formatEventEndsLabel,
  formatSetPrice,
  getSetServingStatus,
  isEventActiveNow,
  resolveSetSchedule,
  type EventVenueScheduleRow,
  type FestivalEvent,
} from '@/lib/events'
import { restaurant_is_club_partner_client } from '@/lib/events-catalog'
import { canViewFestivals, isFestivalAdminOnly } from '@/lib/festival-access'
import { FestivalVenuesClient } from '@/components/festival/festival-venues-client'
import { getActivePublicCampaign } from '@/lib/raffle/service'

type PageProps = {
  params: Promise<{ city: string; eventSlug: string }>
}

const RESERVED = new Set(['map'])

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { city, eventSlug } = await params
  if (!isCity(city) || RESERVED.has(eventSlug)) return {}
  if (!(await canViewFestivals())) return {}

  const supabase = createSupabasePublicClient()
  const { data: event } = await supabase
    .from('events')
    .select('name, set_price_kzt, ends_at, is_published, starts_at')
    .eq('slug', eventSlug)
    .eq('city', city)
    .eq('is_published', true)
    .maybeSingle()

  if (!event) return { title: 'Фестиваль — KudaClub' }

  return pageMetadata({
    title: `${event.name} · сеты ${formatSetPrice(event.set_price_kzt)} | KudaClub`,
    description: `${event.name} в ${CITY_LABELS[city]}: сеты за ${formatSetPrice(event.set_price_kzt)} до ${formatEventEndsLabel(event.ends_at)}.`,
    path: `/${city}/${eventSlug}`,
  })
}

export default async function FestivalPage({ params }: PageProps) {
  const { city, eventSlug } = await params
  if (!isCity(city) || RESERVED.has(eventSlug)) notFound()
  if (!(await canViewFestivals())) notFound()

  // Server client: админ видит и скрытые (is_active=false) тестовые точки.
  const supabase = isFestivalAdminOnly()
    ? await createSupabaseServerClient()
    : createSupabasePublicClient()
  const now = new Date()

  const { data: event } = await supabase
    .from('events')
    .select(
      'id, slug, name, city, starts_at, ends_at, set_price_kzt, logo_url, accent_color, is_published',
    )
    .eq('slug', eventSlug)
    .eq('city', city)
    .eq('is_published', true)
    .maybeSingle<FestivalEvent>()

  if (!event || !isEventActiveNow(event, now, DEFAULT_TZ)) notFound()

  type RestaurantInfo = {
    id: string
    restaurant_name: string
    slug: string
    address: string
    cuisine: string
    is_active: boolean
  }

  type OfferRow = {
    id: string
    restaurant_id: string
    offer_title: string
    price_kzt: number | null
    dish_photo_url: string | null
    restaurants: RestaurantInfo | RestaurantInfo[] | null
  }

  // Площадки фестиваля + активные сеты. Берём оба источника, чтобы не терять
  // ни membership в event_venues, ни сеты без строки venue.
  let venueLinksQuery = supabase
    .from('event_venues')
    .select(
      `
      restaurant_id,
      restaurants!inner (
        id,
        restaurant_name,
        slug,
        address,
        cuisine,
        is_active
      )
    `,
    )
    .eq('event_id', event.id)

  let setOffersQuery = supabase
    .from('offers')
    .select(
      `
      id,
      restaurant_id,
      offer_title,
      price_kzt,
      dish_photo_url,
      restaurants!inner (
        id,
        restaurant_name,
        slug,
        address,
        cuisine,
        is_active
      )
    `,
    )
    .eq('event_id', event.id)
    .eq('offer_type', 'set')
    .eq('is_active', true)
    .order('created_at', { ascending: true })
    .limit(500)

  if (!isFestivalAdminOnly()) {
    venueLinksQuery = venueLinksQuery.eq('restaurants.is_active', true)
    setOffersQuery = setOffersQuery.eq('restaurants.is_active', true)
  }

  const [{ data: venueLinks }, { data: setOffers }] = await Promise.all([
    venueLinksQuery,
    setOffersQuery,
  ])

  const unwrapRestaurant = (
    value: RestaurantInfo | RestaurantInfo[] | null | undefined,
  ): RestaurantInfo | null => {
    if (!value) return null
    return Array.isArray(value) ? value[0] ?? null : value
  }

  const allOfferRows = (setOffers ?? []) as unknown as OfferRow[]

  const firstSetByRestaurant = new Map<string, OfferRow>()
  const photosByRestaurant = new Map<string, string[]>()
  for (const row of allOfferRows) {
    if (!firstSetByRestaurant.has(row.restaurant_id)) {
      firstSetByRestaurant.set(row.restaurant_id, row)
    }
    if (row.dish_photo_url) {
      const list = photosByRestaurant.get(row.restaurant_id) ?? []
      list.push(row.dish_photo_url)
      photosByRestaurant.set(row.restaurant_id, list)
    }
  }

  const restaurantsById = new Map<string, RestaurantInfo>()
  for (const link of venueLinks ?? []) {
    const restaurant = unwrapRestaurant(
      link.restaurants as RestaurantInfo | RestaurantInfo[] | null,
    )
    if (restaurant) restaurantsById.set(restaurant.id, restaurant)
  }
  for (const offer of firstSetByRestaurant.values()) {
    const restaurant = unwrapRestaurant(offer.restaurants)
    if (restaurant) restaurantsById.set(restaurant.id, restaurant)
  }

  // Карточка только если есть активный сет (гостю незачем площадка «без сета»).
  const restaurantIds = [...restaurantsById.keys()].filter((id) =>
    firstSetByRestaurant.has(id),
  )

  const [{ data: schedule }, clubPartnerIds] = await Promise.all([
    restaurantIds.length
      ? supabase
          .from('event_venue_schedule')
          .select('restaurant_id, offer_id, weekday, open_time, close_time')
          .eq('event_id', event.id)
          .in('restaurant_id', restaurantIds)
      : Promise.resolve({
          data: [] as Array<{
            restaurant_id: string
            offer_id: string | null
            weekday: number
            open_time: string
            close_time: string
          }>,
        }),
    restaurant_is_club_partner_client(supabase, restaurantIds),
  ])

  const scheduleByRestaurant = new Map<string, EventVenueScheduleRow[]>()
  for (const row of schedule ?? []) {
    const list = scheduleByRestaurant.get(row.restaurant_id) ?? []
    list.push({
      weekday: row.weekday,
      open_time: row.open_time,
      close_time: row.close_time,
      offer_id: row.offer_id,
    })
    scheduleByRestaurant.set(row.restaurant_id, list)
  }

  const venues = restaurantIds.map((restaurantId) => {
    const restaurant = restaurantsById.get(restaurantId)!
    const offer = firstSetByRestaurant.get(restaurantId)!
    const scheduleRows = resolveSetSchedule(
      scheduleByRestaurant.get(restaurantId) ?? [],
      null,
    )
    const status = getSetServingStatus(scheduleRows, now, DEFAULT_TZ)
    return {
      restaurantId,
      slug: restaurant.slug,
      name: restaurant.restaurant_name,
      address: restaurant.address,
      cuisine: restaurant.cuisine,
      offerTitle: offer.offer_title,
      priceKzt: offer.price_kzt ?? event.set_price_kzt,
      isClubPartner: clubPartnerIds.has(restaurantId),
      isServing: status.isServing,
      statusLabel: status.badgeLabel,
      nextOpenSortKey: status.nextOpenSortKey,
      photos: photosByRestaurant.get(restaurantId) ?? [],
    }
  })

  venues.sort((a, b) => {
    if (a.isServing !== b.isServing) return a.isServing ? -1 : 1
    return a.nextOpenSortKey - b.nextOpenSortKey
  })

  const raffleCampaign = await getActivePublicCampaign(event.id)

  return (
    <div className="mx-auto max-w-6xl px-5 py-8 md:py-12">
      <Link href={`/${city}`} className="text-sm text-neutral-500 hover:text-neutral-800">
        ← Каталог {CITY_LABELS[city]}
      </Link>

      <header className="mt-4">
        {isFestivalAdminOnly() ? (
          <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            Превью для админов — обычные гости эту страницу не видят.
          </p>
        ) : null}
        <p
          className="inline-block rounded-md px-2.5 py-1 text-xs font-medium text-white"
          style={{ backgroundColor: event.accent_color }}
        >
          Сеты {formatSetPrice(event.set_price_kzt)}
        </p>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight text-neutral-900">
          {event.name}
        </h1>
        <p className="mt-2 text-sm text-neutral-600">
          до {formatEventEndsLabel(event.ends_at)} · {venues.length} заведений
        </p>
      </header>

      {raffleCampaign ? (
        <Link
          href={`/raffle/${raffleCampaign.slug}`}
          className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#DC4F40] px-5 py-4 text-white transition-opacity hover:opacity-95"
        >
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-white/80">
              Акция КудаКлаба на КудаФесте
            </p>
            <p className="mt-0.5 text-base font-semibold">{raffleCampaign.title}</p>
            <p className="mt-0.5 text-xs text-white/85">
              Показывайте QR при заказе, крутите колесо и набирайте баллы
            </p>
          </div>
          <span className="rounded-xl bg-white px-4 py-2 text-sm font-semibold text-[#DC4F40]">
            {raffleCampaign.status === 'drawn' ? 'Итоги акции →' : 'Крутить колесо →'}
          </span>
        </Link>
      ) : null}

      <FestivalVenuesClient
        venues={venues}
        accentColor={event.accent_color}
        eventName={event.name}
      />
    </div>
  )
}
