import type { Metadata } from 'next'
import { LoginForm } from './login-form'
import { normalizeKZPhone } from '@/lib/kz-phone'
import { tryOptionalNext } from '@/lib/sanitize-next-redirect'
import { getCurrentCity } from '@/lib/current-city'

export const metadata: Metadata = {
  title: 'Вход и регистрация — KudaClub',
  description: 'Регистрация по номеру телефона за 30 секунд. Бесплатно, без подписки.',
}

function sanitizePhone(phone: string | undefined): string | undefined {
  if (!phone || typeof phone !== 'string') return undefined
  return normalizeKZPhone(phone) ?? undefined
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; phone?: string; ref?: string; ref_code?: string }>
}) {
  const { next, phone, ref, ref_code } = await searchParams
  const city = await getCurrentCity()
  const refCode = (ref_code ?? ref ?? '').trim().slice(0, 128) || undefined

  return (
    <LoginForm
      safeNext={tryOptionalNext(next)}
      defaultNext={`/${city}`}
      presetPhone={sanitizePhone(phone)}
      refCode={refCode}
    />
  )
}
