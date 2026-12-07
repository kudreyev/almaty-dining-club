'use client'

import { useRef, useState, type MouseEvent } from 'react'
import Link from 'next/link'
import { formatSetPrice } from '@/lib/events'
import { formatSetOfferTitle } from '@/lib/offers'

export type FestivalVenueCard = {
  restaurantId: string
  slug: string
  name: string
  address: string
  cuisine: string
  offerTitle: string
  priceKzt: number
  isClubPartner: boolean
  isServing: boolean
  statusLabel: string
  nextOpenSortKey: number
  photos: string[]
}

type Props = {
  venues: FestivalVenueCard[]
  accentColor: string
  eventName: string
}

export function FestivalVenuesClient({ venues, accentColor, eventName }: Props) {
  const [servingNow, setServingNow] = useState(false)

  const visible = servingNow ? venues.filter((v) => v.isServing) : venues

  return (
    <div className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="inline-flex items-center gap-2 text-sm text-neutral-700">
          <input
            type="checkbox"
            checked={servingNow}
            onChange={(e) => setServingNow(e.target.checked)}
            className="h-4 w-4 rounded border-neutral-300"
          />
          Только подают сейчас
        </label>
        <p className="text-xs text-neutral-500">
          {servingNow
            ? `Показано ${visible.length} из ${venues.length}`
            : `${venues.length} заведений`}
        </p>
      </div>

      {visible.length === 0 ? (
        <p className="mt-6 text-sm text-neutral-500">
          {servingNow
            ? 'Сейчас ни одно заведение не подаёт сет. Снимите фильтр, чтобы увидеть все.'
            : 'Пока нет заведений с активным сетом.'}
        </p>
      ) : (
        <ul className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visible.map((venue) => (
            <li key={venue.restaurantId}>
              <Link
                href={`/r/${venue.slug}`}
                className="block overflow-hidden rounded-2xl border border-neutral-200 bg-white transition-shadow hover:shadow-md"
              >
                {venue.photos.length > 0 ? (
                  <PhotoCarousel photos={venue.photos} name={venue.name} />
                ) : null}

                <div className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="text-[15px] font-medium text-neutral-900">
                      {venue.name}
                    </h2>
                    {venue.isClubPartner ? (
                      <span className="shrink-0 rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] font-medium text-neutral-600">
                        + 1+1 KudaClub
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 text-xs text-neutral-500">
                    {venue.cuisine}
                    {venue.address ? ` · ${venue.address}` : ''}
                  </p>
                  <p
                    className="mt-3 text-sm font-medium"
                    style={{ color: accentColor }}
                  >
                    {formatSetOfferTitle(eventName)} ·{' '}
                    {formatSetPrice(venue.priceKzt)}
                  </p>
                  <p className="mt-1 text-xs text-neutral-500">
                    {eventName}: {venue.statusLabel}
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/* ─── горизонтальный карусель фото сетов ─── */

function PhotoCarousel({
  photos,
  name,
}: {
  photos: string[]
  name: string
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [current, setCurrent] = useState(0)
  const dragRef = useRef({ down: false, startX: 0, scrollL: 0, moved: false })

  function onScroll() {
    const el = scrollRef.current
    if (!el) return
    const idx = Math.round(el.scrollLeft / el.clientWidth)
    setCurrent(Math.min(idx, photos.length - 1))
  }

  function onDown(e: MouseEvent) {
    const el = scrollRef.current
    if (!el || e.button !== 0) return
    dragRef.current = {
      down: true,
      startX: e.pageX,
      scrollL: el.scrollLeft,
      moved: false,
    }
  }
  function onMove(e: MouseEvent) {
    const d = dragRef.current
    if (!d.down || !scrollRef.current) return
    const dx = e.pageX - d.startX
    if (Math.abs(dx) > 4) d.moved = true
    if (d.moved) {
      e.preventDefault()
      scrollRef.current.scrollLeft = d.scrollL - dx
    }
  }
  function onUp() {
    dragRef.current.down = false
  }
  function onClickCapture(e: MouseEvent) {
    if (dragRef.current.moved) {
      e.preventDefault()
      e.stopPropagation()
      dragRef.current.moved = false
    }
  }

  return (
    <div className="relative">
      <div
        ref={scrollRef}
        className="scrollbar-hide flex snap-x snap-mandatory overflow-x-auto"
        onScroll={onScroll}
        onMouseDown={onDown}
        onMouseMove={onMove}
        onMouseUp={onUp}
        onMouseLeave={onUp}
        onClickCapture={onClickCapture}
      >
        {photos.map((url, i) => (
          <div
            key={url}
            className="relative h-[160px] w-full shrink-0 snap-center bg-neutral-100"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={url}
              alt={`${name} — сет ${i + 1}`}
              className="h-full w-full object-cover"
              loading={i === 0 ? 'eager' : 'lazy'}
            />
          </div>
        ))}
      </div>

      {photos.length > 1 ? (
        <div className="pointer-events-none absolute bottom-2 left-0 flex w-full justify-center gap-1">
          {photos.map((_, i) => (
            <span
              key={i}
              className={`h-1.5 w-1.5 rounded-full transition-colors ${
                i === current ? 'bg-white' : 'bg-white/50'
              }`}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}
