import { NextResponse, type NextRequest } from 'next/server'
import { createServerClient, type CookieOptions } from '@supabase/ssr'
import {
  CITY_COOKIE,
  CITY_COOKIE_MAX_AGE,
  CITY_HINT_COOKIE,
  CITY_HINT_SEEN_COOKIE,
  CITY_REQUEST_HEADER,
  DEFAULT_CITY,
  LEGACY_CITY_COOKIE,
  cityFromGeo,
  cityFromPathname,
  isBotUserAgent,
  isCity,
  type City,
} from '@/lib/cities'
import { resolveFreeCity } from '@/lib/free-city'
import { supabaseAuthCookieOptions } from '@/lib/supabase/auth-cookie-options'
import {
  REF_COOKIE_NAME,
  UTM_COOKIE_MAX_AGE_SEC,
  UTM_COOKIE_NAME,
  hasAnyUtm,
  parseUtmCookieValue,
  parseUtmFromSearchParams,
  serializeUtmCookie,
} from '@/lib/utm'

type PendingCookie = { name: string; value: string; options: CookieOptions }

const CITY_COOKIE_OPTIONS = {
  path: '/',
  maxAge: CITY_COOKIE_MAX_AGE,
  sameSite: 'lax' as const,
}

function geoCity(request: NextRequest): City | null {
  const h = request.headers
  return cityFromGeo({
    city: h.get('x-vercel-ip-city') ?? h.get('cf-ipcity'),
    region: h.get('x-vercel-ip-country-region'),
    country: h.get('x-vercel-ip-country') ?? h.get('cf-ipcountry'),
  })
}

export async function middleware(request: NextRequest) {
  const authCookies: PendingCookie[] = []

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookieOptions: supabaseAuthCookieOptions,
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => {
            request.cookies.set(name, value)
            authCookies.push({
              name,
              value,
              options: {
                ...supabaseAuthCookieOptions,
                ...options,
                maxAge: options.maxAge ?? supabaseAuthCookieOptions.maxAge,
              },
            })
          })
        },
      },
    },
  )

  // Обновляет access/refresh cookie на каждом заходе (критично для PWA после простоя).
  await supabase.auth.getUser()

  const { pathname } = request.nextUrl
  const savedCity = request.cookies.get(CITY_COOKIE)?.value
  const legacyCity = request.cookies.get(LEGACY_CITY_COOKIE)?.value
  const manualCity: City | null = isCity(savedCity)
    ? savedCity
    : isCity(legacyCity)
      ? legacyCity
      : null

  const urlUtm = parseUtmFromSearchParams(request.nextUrl.searchParams)
  const urlRefCode = urlUtm.ref_code
  const existingRefCookie = request.cookies.get(REF_COOKIE_NAME)?.value ?? null
  const existingUtmRaw = request.cookies.get(UTM_COOKIE_NAME)?.value ?? null
  const existingDeviceId = request.cookies.get('kc_device_id')?.value ?? null
  const isHttps =
    request.nextUrl.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https'

  const withCookies = (response: NextResponse) => {
    for (const { name, value, options } of authCookies) {
      response.cookies.set(name, value, options)
    }
    if (manualCity && savedCity !== manualCity) {
      response.cookies.set(CITY_COOKIE, manualCity, CITY_COOKIE_OPTIONS)
    }
    // Серверный захват реферального кода и UTM (не зависит от клиентского JS/WebView).
    if (urlRefCode) {
      response.cookies.set(REF_COOKIE_NAME, urlRefCode, {
        path: '/',
        maxAge: UTM_COOKIE_MAX_AGE_SEC,
        sameSite: 'lax',
        secure: isHttps,
      })
    }
    if (hasAnyUtm(urlUtm)) {
      const existing = parseUtmCookieValue(existingUtmRaw)
      const merged = {
        utm_source: existing.utm_source ?? urlUtm.utm_source,
        utm_medium: existing.utm_medium ?? urlUtm.utm_medium,
        utm_campaign: existing.utm_campaign ?? urlUtm.utm_campaign,
        promo_code: existing.promo_code ?? urlUtm.promo_code,
        ref_code: urlRefCode ?? existing.ref_code ?? existingRefCookie,
      }
      response.cookies.set(UTM_COOKIE_NAME, serializeUtmCookie(merged), {
        path: '/',
        maxAge: UTM_COOKIE_MAX_AGE_SEC,
        sameSite: 'lax',
        secure: isHttps,
      })
    }
    if (!existingDeviceId && typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      response.cookies.set('kc_device_id', crypto.randomUUID(), {
        path: '/',
        maxAge: 365 * 24 * 60 * 60,
        sameSite: 'lax',
        secure: isHttps,
      })
    }
    return response
  }

  const redirectTo = (city: City, status: 301 | 302 | 307) => {
    const url = request.nextUrl.clone()
    url.pathname = `/${city}`
    return withCookies(NextResponse.redirect(url, status))
  }

  // Старый QR-лендинг /free (напечатан в заведениях): город из utm_source / ?city=,
  // затем каталог города с теми же utm.
  if (pathname === '/free') {
    const city = resolveFreeCity(
      request.nextUrl.searchParams.get('city'),
      request.nextUrl.searchParams.get('utm_source'),
    )
    const url = request.nextUrl.clone()
    url.pathname = `/${city}`
    url.searchParams.delete('city')
    const redirect = withCookies(NextResponse.redirect(url))
    redirect.cookies.set(CITY_COOKIE, city, CITY_COOKIE_OPTIONS)
    return redirect
  }

  if (pathname === '/pricing') {
    return redirectTo(manualCity ?? geoCity(request) ?? DEFAULT_CITY, 301)
  }

  // «/» ведём сразу в город: выбранный вручную → по IP → Алматы.
  // Роботам оставляем «/» как индексируемую страницу со ссылками на все города.
  if (pathname === '/' && !isBotUserAgent(request.headers.get('user-agent'))) {
    if (manualCity) return redirectTo(manualCity, 302)

    const city = geoCity(request) ?? DEFAULT_CITY
    const redirect = redirectTo(city, 302)
    // Подсказку «Ваш город …?» показываем один раз: час или до ответа.
    if (!request.cookies.has(CITY_HINT_SEEN_COOKIE)) {
      redirect.cookies.set(CITY_HINT_COOKIE, city, { path: '/', maxAge: 60 * 60, sameSite: 'lax' })
      redirect.cookies.set(CITY_HINT_SEEN_COOKIE, '1', CITY_COOKIE_OPTIONS)
    }
    return redirect
  }

  const requestHeaders = new Headers(request.headers)
  requestHeaders.set(
    CITY_REQUEST_HEADER,
    cityFromPathname(pathname) ?? manualCity ?? geoCity(request) ?? DEFAULT_CITY,
  )
  return withCookies(NextResponse.next({ request: { headers: requestHeaders } }))
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|sw\\.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
