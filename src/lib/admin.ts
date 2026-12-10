import { redirect } from 'next/navigation'
import { NextResponse } from 'next/server'
import { createSupabaseServerClient } from '@/lib/supabase/server'

export interface UserAccessFlags {
  isAdmin: boolean
  isFinance: boolean
}

export function resolveAccessFlags(
  profile: { role?: string | null; is_finance?: boolean | null } | null | undefined,
): UserAccessFlags {
  const role = profile?.role ?? null
  return {
    isAdmin: role === 'admin',
    isFinance: role === 'finance' || profile?.is_finance === true,
  }
}

export async function requireAdmin(returnTo?: string) {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    const loginUrl =
      returnTo && returnTo.startsWith('/')
        ? `/login?next=${encodeURIComponent(returnTo)}`
        : '/login'
    redirect(loginUrl)
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_finance')
    .eq('id', user.id)
    .single()

  const flags = resolveAccessFlags(profile)
  if (!flags.isAdmin) redirect('/app/me')

  return { supabase, user, ...flags }
}

/**
 * Доступ только для роли финансов (просмотр ИИН победителей и выгрузка для бухгалтерии).
 * Обычный admin без роли finance НЕ получает доступ.
 */
export async function requireFinance(returnTo?: string) {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    const loginUrl =
      returnTo && returnTo.startsWith('/')
        ? `/login?next=${encodeURIComponent(returnTo)}`
        : '/login'
    redirect(loginUrl)
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_finance')
    .eq('id', user.id)
    .single()

  const flags = resolveAccessFlags(profile)
  if (!flags.isFinance) redirect('/app/me')

  return { supabase, user, ...flags }
}

/** Admin API: 401/403 JSON вместо redirect. */
export async function assertAdminApi() {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: 'unauthorized' }, { status: 401 }),
    }
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_finance')
    .eq('id', user.id)
    .maybeSingle()

  const flags = resolveAccessFlags(profile)
  if (!flags.isAdmin) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: 'forbidden' }, { status: 403 }),
    }
  }

  return { ok: true as const, supabase, user, ...flags }
}

/** Finance API: строго только роль finance (is_finance = true или role = 'finance'). */
export async function assertFinanceApi() {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: 'unauthorized' }, { status: 401 }),
    }
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, is_finance')
    .eq('id', user.id)
    .maybeSingle()

  const flags = resolveAccessFlags(profile)
  if (!flags.isFinance) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: 'finance_role_required' }, { status: 403 }),
    }
  }

  return { ok: true as const, supabase, user, ...flags }
}
