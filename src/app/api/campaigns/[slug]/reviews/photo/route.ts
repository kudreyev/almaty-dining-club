import { NextResponse } from 'next/server'
import { getGuestAccess } from '@/lib/guest-access'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { logServerError } from '@/lib/safe-errors'

const PHOTO_BUCKET = 'restaurant-photos'
const MAX_FILE_BYTES = 8 * 1024 * 1024 // 8 MB
const ALLOWED_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])

function resolveImageContentType(file: File): string {
  const rawType = (file.type || '').toLowerCase().trim()
  if (rawType === 'image/jpg') return 'image/jpeg'
  if (rawType) return rawType
  const name = (file.name || '').toLowerCase()
  if (name.endsWith('.png')) return 'image/png'
  if (name.endsWith('.webp')) return 'image/webp'
  if (name.endsWith('.heic')) return 'image/heic'
  if (name.endsWith('.heif')) return 'image/heif'
  return 'image/jpeg'
}

export async function POST(
  req: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params
  const access = await getGuestAccess()
  if (access.kind !== 'member') {
    return NextResponse.json({ error: 'Требуется авторизация.' }, { status: 401 })
  }

  const formData = await req.formData()
  const file = formData.get('file')
  if (!(file instanceof File) || file.size === 0) {
    return NextResponse.json({ error: 'Файл фото не выбран.' }, { status: 400 })
  }
  if (file.size > MAX_FILE_BYTES) {
    return NextResponse.json({ error: 'Фото слишком большое (максимум 8 МБ).' }, { status: 400 })
  }
  const contentType = resolveImageContentType(file)
  if (!ALLOWED_TYPES.has(contentType)) {
    return NextResponse.json(
      { error: 'Поддерживаются только изображения (JPEG, PNG, WebP, HEIC).' },
      { status: 400 },
    )
  }

  const ext =
    contentType === 'image/png'
      ? 'png'
      : contentType === 'image/webp'
        ? 'webp'
        : contentType === 'image/heic'
          ? 'heic'
          : contentType === 'image/heif'
            ? 'heif'
            : 'jpg'
  const safeSlug = slug.replace(/[^a-z0-9-_]/gi, '') || 'raffle'
  const path = `reviews/${safeSlug}/${access.user.id}/${crypto.randomUUID()}.${ext}`

  try {
    const admin = createSupabaseAdminClient()
    const { error } = await admin.storage
      .from(PHOTO_BUCKET)
      .upload(path, await file.arrayBuffer(), {
        upsert: false,
        contentType,
      })

    if (error) {
      throw new Error(error.message)
    }

    const { data: urlData } = admin.storage.from(PHOTO_BUCKET).getPublicUrl(path)
    return NextResponse.json({ ok: true, url: urlData.publicUrl })
  } catch (error) {
    logServerError('api/campaigns/reviews/photo', error)
    return NextResponse.json({ error: 'Не удалось загрузить фото. Попробуйте ещё раз.' }, { status: 500 })
  }
}
