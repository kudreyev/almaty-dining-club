import { NextResponse } from 'next/server'
import { createSupabaseServerClient } from '@/lib/supabase/server'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import {
  getFallbackByContext,
  getUserFacingError,
  logServerError,
} from '@/lib/safe-errors'

const RESTAURANT_PHOTO_BUCKET = 'restaurant-photos'

function jsonError(message: string, status = 400) {
  return NextResponse.json({ ok: false, error: message }, { status })
}

async function ensureAdmin() {
  const supabase = await createSupabaseServerClient()
  const { data: authData, error: authError } = await supabase.auth.getUser()
  if (authError || !authData.user) {
    return { ok: false as const, response: jsonError('Требуется авторизация.', 401) }
  }

  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', authData.user.id)
    .maybeSingle<{ role: string | null }>()

  if (profileError) {
    logServerError('api/admin/offers/dish-photo/ensureAdmin', profileError)
    return { ok: false as const, response: jsonError(getFallbackByContext('auth'), 500) }
  }

  if (!profile || profile.role !== 'admin') {
    return { ok: false as const, response: jsonError('Недостаточно прав.', 403) }
  }

  return { ok: true as const }
}

export async function POST(request: Request) {
  const auth = await ensureAdmin()
  if (!auth.ok) return auth.response

  const formData = await request.formData()
  const restaurantId = String(formData.get('restaurant_id') || '').trim()
  const file = formData.get('file')

  if (!restaurantId) return jsonError('Не передан restaurant_id.')
  if (!(file instanceof File) || file.size === 0) {
    return jsonError('Не получен файл фото.')
  }

  const admin = createSupabaseAdminClient()
  const path = `offers/${restaurantId}/${crypto.randomUUID()}-full.webp`

  try {
    const { error: uploadError } = await admin.storage
      .from(RESTAURANT_PHOTO_BUCKET)
      .upload(path, await file.arrayBuffer(), {
        upsert: false,
        contentType: file.type || 'image/webp',
      })

    if (uploadError) {
      throw new Error(`Не удалось загрузить фото: ${uploadError.message}`)
    }

    const { data: urlData } = admin.storage.from(RESTAURANT_PHOTO_BUCKET).getPublicUrl(path)
    return NextResponse.json({ ok: true, url: urlData.publicUrl })
  } catch (error) {
    logServerError('api/admin/offers/dish-photo/POST', error)
    return jsonError(
      getUserFacingError(error, getFallbackByContext('photo-upload')),
      500,
    )
  }
}
