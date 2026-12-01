'use client'

import { useState } from 'react'
import { prepareRestaurantPhotoVariants } from '@/lib/image/client-image-variants'
import { getFallbackByContext, getUserFacingError } from '@/lib/safe-errors'
import { Input } from '@/components/ui/input'

type Props = {
  restaurantId: string
  defaultUrl?: string | null
}

export function SetDishPhotoField({ restaurantId, defaultUrl }: Props) {
  const [url, setUrl] = useState(defaultUrl ?? '')
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)

  async function onFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    if (!file) return

    setUploading(true)
    setError(null)
    setStatus('Обрабатываем фото...')

    try {
      const prepared = await prepareRestaurantPhotoVariants(file)
      const formData = new FormData()
      formData.append('restaurant_id', restaurantId)
      formData.append('file', prepared.full.blob, `${file.name || 'set'}-full.webp`)

      setStatus('Загружаем...')
      const response = await fetch('/api/admin/offers/dish-photo', {
        method: 'POST',
        body: formData,
      })
      const json = (await response.json()) as { ok?: boolean; url?: string; error?: string }
      if (!response.ok || !json.ok || !json.url) {
        throw new Error(json.error || 'Не удалось загрузить фото')
      }

      setUrl(json.url)
      setStatus('Фото загружено')
    } catch (err) {
      setError(getUserFacingError(err, getFallbackByContext('photo-upload')))
      setStatus(null)
    } finally {
      setUploading(false)
      event.target.value = ''
    }
  }

  return (
    <div className="space-y-3">
      <input type="hidden" name="dish_photo_url" value={url} />

      {url ? (
        <div className="overflow-hidden rounded-xl border border-gray-200">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt="Фото сета" className="h-40 w-full object-cover" />
        </div>
      ) : null}

      <label className="block text-sm text-gray-600">
        Фото сета
        <input
          type="file"
          accept="image/*"
          onChange={onFileChange}
          disabled={uploading}
          className="mt-1 block w-full text-sm text-gray-600 file:mr-3 file:rounded-lg file:border-0 file:bg-gray-100 file:px-3 file:py-2 file:text-sm file:font-medium"
        />
      </label>

      <Input
        label="Или URL фото"
        value={url}
        onChange={(e) => {
          setUrl(e.target.value)
          setStatus(null)
          setError(null)
        }}
        placeholder="https://..."
        hint="Покажется слева в карточке сета на странице заведения."
      />

      {status ? <p className="text-sm text-emerald-700">{status}</p> : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  )
}
