'use client'

/**
 * Первый заход с utm_* / ref / promo_code → cookie kc_utm (30 дней).
 * Если ранее в kc_utm не было ref_code, а пользователь пришёл по реферальной ссылке (?ref=),
 * дописываем ref_code, сохраняя остальные utm-поля.
 * Также выставляет стабильный kc_device_id (для антифрода рефералов P1).
 */

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import {
  hasAnyUtm,
  parseUtmCookieValue,
  parseUtmFromSearchParams,
  REF_COOKIE_NAME,
  serializeUtmCookie,
  UTM_COOKIE_MAX_AGE_SEC,
  UTM_COOKIE_NAME,
} from '@/lib/utm'

export const DEVICE_ID_COOKIE_NAME = 'kc_device_id'

function getCookieRaw(name: string): string | null {
  const prefix = `${name}=`
  const match = document.cookie.split('; ').find((item) => item.startsWith(prefix))
  return match ? match.slice(prefix.length) : null
}

export function UtmCapture() {
  const pathname = usePathname()

  useEffect(() => {
    try {
      const secure = window.location.protocol === 'https:' ? '; Secure' : ''

      // Стабильный идентификатор устройства (1 год)
      if (!getCookieRaw(DEVICE_ID_COOKIE_NAME)) {
        const deviceId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
        document.cookie = `${DEVICE_ID_COOKIE_NAME}=${encodeURIComponent(deviceId)}; Path=/; Max-Age=${365 * 24 * 60 * 60}; SameSite=Lax${secure}`
      }

      const params = new URLSearchParams(window.location.search)
      const fromUrl = parseUtmFromSearchParams(params)
      if (!hasAnyUtm(fromUrl)) return

      if (fromUrl.ref_code) {
        document.cookie = `${REF_COOKIE_NAME}=${encodeURIComponent(fromUrl.ref_code)}; Path=/; Max-Age=${UTM_COOKIE_MAX_AGE_SEC}; SameSite=Lax${secure}`
      }

      const existingRaw = getCookieRaw(UTM_COOKIE_NAME)
      if (existingRaw) {
        const existing = parseUtmCookieValue(existingRaw)
        if (!fromUrl.ref_code || existing.ref_code === fromUrl.ref_code) return
        const merged = { ...existing, ref_code: fromUrl.ref_code }
        const value = encodeURIComponent(serializeUtmCookie(merged))
        document.cookie = `${UTM_COOKIE_NAME}=${value}; Path=/; Max-Age=${UTM_COOKIE_MAX_AGE_SEC}; SameSite=Lax${secure}`
        return
      }

      const value = encodeURIComponent(serializeUtmCookie(fromUrl))
      document.cookie = `${UTM_COOKIE_NAME}=${value}; Path=/; Max-Age=${UTM_COOKIE_MAX_AGE_SEC}; SameSite=Lax${secure}`
    } catch {
      // ignore
    }
  }, [pathname])

  return null
}

/** Читает атрибуцию из cookie на клиенте. */
export function readUtmFromCookie(): {
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  promo_code?: string
  ref_code?: string
} {
  if (typeof document === 'undefined') return {}
  const raw = getCookieRaw(UTM_COOKIE_NAME)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(decodeURIComponent(raw)) as Record<string, unknown>
    const out: Record<string, string> = {}
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'promo_code', 'ref_code'] as const) {
      const v = parsed[key]
      if (typeof v === 'string' && v.trim()) out[key] = v.trim().slice(0, 128)
    }
    return out
  } catch {
    return {}
  }
}
