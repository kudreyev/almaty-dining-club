'use client'

import { useEffect } from 'react'
import { useFormStatus } from 'react-dom'
import { Button } from '@/components/ui/button'

export function ScrollToSetForm({ enabled }: { enabled: boolean }) {
  useEffect(() => {
    if (!enabled) return
    document.getElementById('set-form-card')?.scrollIntoView({
      behavior: 'smooth',
      block: 'start',
    })
  }, [enabled])
  return null
}

export function SaveSetSubmitButton({ editing }: { editing: boolean }) {
  const { pending } = useFormStatus()
  return (
    <Button type="submit" className="w-full" disabled={pending}>
      {pending
        ? 'Сохраняю…'
        : editing
          ? 'Сохранить изменения'
          : 'Добавить сет'}
    </Button>
  )
}
