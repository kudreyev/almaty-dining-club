import { cache } from 'react'
import { createSupabasePublicClient } from '@/lib/supabase/public'
import {
  DEFAULT_TZ,
  computeOpenStatus,
  type RestaurantHour,
} from '@/lib/opening-hours'
import {
  filterCatalogActiveOffers,
  formatSetOfferTitle,
  getTodayDateStringInTz,
  pickClubOffers,
  pickSetOffers,
} from '@/lib/offers'
import {
  formatSetPrice,
  getSetServingStatus,
  isEventActiveNow,
  resolveSetSchedule,
  type EventVenueScheduleRow,
  type FestivalEvent,
} from '@/lib/events'
import type { City } from '@/lib/cities'
import type { ActiveSetBadge, Offer, RestaurantWithStatus } from '@/lib/types'
import { canViewFestivals, isFestivalPreviewVenueSlug } from '@/lib/festival-access'

type SupabaseRow = {
  id: string
  restaurant_name: string
  slug: string
  address: string
  cuisine: string
  cuisine_2: string | null
  cuisine_3: string | null
  brand: string | null
  combine_set_with_club_offer?: boolean
  offers: Offer[]
  restaurant_hours?: RestaurantHour[]
  restaurant_locations?: {
    lat: number | null
    lng: number | null
    is_active: boolean
    sort_order: number
  }[]
}

export type HomeRestaurantsResult = {
  /** Каталог клуба (как раньше): только партнёры с 1+1 / подарком. */
  restaurantsWithStatus: RestaurantWithStatus[]
  /** Все площадки активного фестиваля с активным сетом (вкл. set-only). */
  festivalRestaurantsWithStatus: RestaurantWithStatus[]
  cuisineOptions: string[]
  activeEvent: FestivalEvent | null
}

/**
 * Загружает каталог активных ресторанов-партнёров клуба заданного города.
 * Заведения только с сетами фестиваля в основной каталог не входят.
 */
export const loadHomeRestaurants = cache(loadHomeRestaurantsUncached)

async function loadHomeRestaurantsUncached(city: City): Promise<HomeRestaurantsResult> {
  const supabase = createSupabasePublicClient()
  const now = new Date()
  const today = getTodayDateStringInTz(now, DEFAULT_TZ)
  const showFestivals = await canViewFestivals()

  const restaurantsQuery = supabase
    .from('restaurants')
    .select(`
      id,
      restaurant_name,
      slug,
      address,
      cuisine,
      cuisine_2,
      cuisine_3,
      brand,
      combine_set_with_club_offer,
      offers (
        offer_type,
        offer_title,
        offer_terms_short,
        estimated_value,
        dish_photo_url,
        end_date,
        is_active,
        event_id,
        price_kzt
      ),
      restaurant_hours (
        day_of_week,
        is_closed,
        open_time,
        close_time,
        close_next_day
      ),
      restaurant_locations (
        lat,
        lng,
        is_active,
        sort_order
      )
    `)
    .eq('city', city)
    .eq('is_active', true)
    .order('restaurant_name', { ascending: true })
    .returns<SupabaseRow[]>()

  const eventsQuery = showFestivals
    ? supabase
        .from('events')
        .select(
          'id, slug, name, city, starts_at, ends_at, set_price_kzt, logo_url, accent_color, is_published, max_sets_per_venue_per_day',
        )
        .eq('city', city)
        .eq('is_published', true)
        .lte('starts_at', today)
        .gte('ends_at', today)
        .order('starts_at', { ascending: false })
        .returns<FestivalEvent[]>()
    : Promise.resolve({ data: [] as FestivalEvent[] })

  const [{ data: restaurants }, { data: events }] = await Promise.all([
    restaurantsQuery,
    eventsQuery,
  ])

  const activeEvents = showFestivals
    ? (events ?? []).filter((event) => isEventActiveNow(event, now, DEFAULT_TZ))
    : []
  // Плашка каталога: реальный фестиваль (KudaFest и т.п.), не сид testfest-*.
  const activeEvent =
    activeEvents.find((event) => !event.slug.startsWith('testfest-'))
    ?? activeEvents[0]
    ?? null
  const eventsById = new Map(activeEvents.map((event) => [event.id, event]))

  const allActive: SupabaseRow[] = (restaurants ?? [])
    .map((r) => ({
      ...r,
      offers: filterCatalogActiveOffers(r.offers ?? [], today),
      restaurant_hours: r.restaurant_hours ?? [],
    }))
    // Сид TestFest не показываем гостям.
    .filter((r) => showFestivals || !isFestivalPreviewVenueSlug(r.slug))

  // Каталог клуба — как раньше: только партнёры с клубным оффером.
  const clubRestaurants = allActive.filter((r) => pickClubOffers(r.offers).length > 0)

  // Вкладка фестиваля — все с активным сетом текущего события (вкл. set-only).
  const festivalRestaurants = activeEvent
    ? allActive.filter((r) =>
        pickSetOffers(r.offers).some((o) => o.event_id === activeEvent.id),
      )
    : []

  const scheduleRestaurantIds = [
    ...new Set([
      ...clubRestaurants.map((item) => item.id),
      ...festivalRestaurants.map((item) => item.id),
    ]),
  ]

  // schedule keyed by `${eventId}:${restaurantId}`
  const scheduleByEventRestaurant = new Map<string, EventVenueScheduleRow[]>()
  if (activeEvents.length > 0 && scheduleRestaurantIds.length > 0) {
    const eventIds = activeEvents.map((event) => event.id)
    const { data: scheduleRows } = await supabase
      .from('event_venue_schedule')
      .select('event_id, restaurant_id, offer_id, weekday, open_time, close_time')
      .in('event_id', eventIds)
      .in('restaurant_id', scheduleRestaurantIds)
      .returns<
        Array<{
          event_id: string
          restaurant_id: string
          offer_id: string | null
          weekday: number
          open_time: string
          close_time: string
        }>
      >()

    for (const row of scheduleRows ?? []) {
      const key = `${row.event_id}:${row.restaurant_id}`
      const list = scheduleByEventRestaurant.get(key) ?? []
      list.push({
        weekday: row.weekday,
        open_time: row.open_time,
        close_time: row.close_time,
        offer_id: row.offer_id,
      })
      scheduleByEventRestaurant.set(key, list)
    }
  }

  const photoByRestaurantId = new Map<string, string>()
  if (scheduleRestaurantIds.length > 0) {
    const { data: photos } = await supabase
      .from('restaurant_photos')
      .select('restaurant_id, thumb_url, sort_order')
      .in('restaurant_id', scheduleRestaurantIds)
      .eq('is_active', true)
      .order('restaurant_id', { ascending: true })
      .order('sort_order', { ascending: true })

    for (const photo of photos ?? []) {
      if (!photoByRestaurantId.has(photo.restaurant_id)) {
        photoByRestaurantId.set(photo.restaurant_id, photo.thumb_url)
      }
    }
  }

  function buildSetBadge(restaurant: SupabaseRow): ActiveSetBadge | null {
    const setOffers = pickSetOffers(restaurant.offers).filter(
      (o) => o.event_id && eventsById.has(o.event_id),
    )
    if (setOffers.length === 0) return null
    const preferredEventId =
      (activeEvent && setOffers.some((o) => o.event_id === activeEvent.id)
        ? activeEvent.id
        : null) ?? setOffers[0].event_id!
    const eventSets = setOffers.filter((o) => o.event_id === preferredEventId)
    const event = eventsById.get(preferredEventId)!
    const schedule = resolveSetSchedule(
      scheduleByEventRestaurant.get(`${event.id}:${restaurant.id}`) ?? [],
      null,
    )
    const status = getSetServingStatus(schedule, now, DEFAULT_TZ)
    const showNumber = eventSets.length > 1
    const sets = eventSets.map((offer, index) => ({
      label: formatSetOfferTitle(event.name, {
        showNumber,
        offerTitle: offer.offer_title,
        index,
      }),
      priceKzt: offer.price_kzt ?? event.set_price_kzt,
    }))
    return {
      eventName: event.name,
      eventSlug: event.slug,
      accentColor: event.accent_color,
      priceKzt: sets[0]?.priceKzt ?? event.set_price_kzt,
      statusLabel: status.badgeLabel,
      isServing: status.isServing,
      sets,
    }
  }

  function toWithStatus(
    restaurant: SupabaseRow,
    offersMode: 'club' | 'festival',
  ): RestaurantWithStatus {
    return {
      ...restaurant,
      cover_photo_url: photoByRestaurantId.get(restaurant.id) ?? null,
      openStatus: computeOpenStatus(restaurant.restaurant_hours ?? [], now, DEFAULT_TZ),
      activeSetBadge: buildSetBadge(restaurant),
      // Каталог: клубные офферы. Фестиваль: сеты (бейдж уже есть).
      offers:
        offersMode === 'club'
          ? pickClubOffers(restaurant.offers)
          : pickSetOffers(restaurant.offers).filter(
              (o) => !activeEvent || o.event_id === activeEvent.id,
            ),
    }
  }

  const restaurantsWithStatus = clubRestaurants.map((r) => toWithStatus(r, 'club'))
  const festivalRestaurantsWithStatus = festivalRestaurants.map((r) =>
    toWithStatus(r, 'festival'),
  )

  const cuisineFrequency = new Map<string, number>()
  for (const r of clubRestaurants) {
    for (const c of [r.cuisine, r.cuisine_2, r.cuisine_3]) {
      const trimmed = (c ?? '').trim()
      if (!trimmed) continue
      cuisineFrequency.set(trimmed, (cuisineFrequency.get(trimmed) ?? 0) + 1)
    }
  }
  const cuisineOptions = Array.from(cuisineFrequency.entries())
    .sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1]
      return a[0].localeCompare(b[0], 'ru')
    })
    .map(([name]) => name)

  return {
    restaurantsWithStatus,
    festivalRestaurantsWithStatus,
    cuisineOptions,
    activeEvent,
  }
}

export function formatActiveEventBanner(event: FestivalEvent): string {
  const ends = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
  }).format(
    (() => {
      const [y, m, d] = event.ends_at.split('-').map(Number)
      return new Date(y, m - 1, d)
    })(),
  )
  return `${event.name} · сеты ${formatSetPrice(event.set_price_kzt)} · до ${ends}`
}
