import type { OpenStatus, RestaurantHour } from '@/lib/opening-hours'
import type { OfferType, OfferUsableHour } from '@/lib/offers'

export type { OfferType }

export type Offer = {
  offer_type: OfferType
  offer_title: string
  offer_terms_short?: string
  estimated_value?: number | null
  dish_photo_url?: string | null
  end_date?: string | null
  offer_usable_hours?: OfferUsableHour[]
  takeaway_only?: boolean
  is_active: boolean
  event_id?: string | null
  price_kzt?: number | null
  items?: unknown
  menu_value_kzt?: number | null
}

export type ActiveSetBadge = {
  eventName: string
  eventSlug: string
  accentColor: string
  priceKzt: number
  statusLabel: string
  isServing: boolean
  /** Все сеты площадки (№1, №2…), не только первый. */
  sets: Array<{ label: string; priceKzt: number }>
}

export type RestaurantLocation = {
  lat: number | null
  lng: number | null
  is_active: boolean
  sort_order: number
}

export type Restaurant = {
  id: string
  restaurant_name: string
  slug: string
  address: string
  cuisine: string
  cuisine_2: string | null
  cuisine_3: string | null
  brand?: string | null
  cover_photo_url?: string | null
  combine_set_with_club_offer?: boolean
  offers: Offer[]
  restaurant_hours?: RestaurantHour[]
  restaurant_locations?: RestaurantLocation[]
  activeSetBadge?: ActiveSetBadge | null
}

export type RestaurantWithStatus = Restaurant & {
  openStatus: OpenStatus
}

export type FilterState = {
  openNow: boolean
  nearby: boolean
  offers: Set<OfferType>
  cuisines: Set<string>
}

export const EMPTY_FILTER_STATE: FilterState = {
  openNow: false,
  nearby: false,
  offers: new Set<OfferType>(),
  cuisines: new Set<string>(),
}

export function hasAnyActiveFilter(filters: FilterState): boolean {
  return (
    filters.openNow
    || filters.nearby
    || filters.offers.size > 0
    || filters.cuisines.size > 0
  )
}

export type CardStatus = {
  isOpen: boolean
  label: 'Открыто' | 'Закрыто'
  detail: string | null
}
