'use client'

import { useState } from 'react'

type Props = {
  campaignId: string
  winnerId: string
  hasIin: boolean
}

export function FinanceIinViewer({ campaignId, winnerId, hasIin }: Props) {
  const [iin, setIin] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!hasIin) {
    return <span className="text-xs text-gray-400">Не заполнен</span>
  }

  if (iin) {
    return (
      <span className="inline-flex items-center gap-2 font-mono text-xs font-semibold text-neutral-900">
        {iin}
        <button
          type="button"
          onClick={() => setIin(null)}
          className="font-sans text-[11px] font-normal text-gray-500 underline"
        >
          Скрыть
        </button>
      </span>
    )
  }

  async function reveal() {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/admin/raffle/${encodeURIComponent(campaignId)}/finance/iin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ winner_id: winnerId }),
      })
      const data = (await res.json()) as { iin?: string; error?: string }
      if (!res.ok || !data.iin) {
        setError(data.error ?? 'Нет доступа')
        return
      }
      setIin(data.iin)
    } catch {
      setError('Ошибка сети')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={reveal}
        disabled={loading}
        className="rounded-lg border border-gray-300 bg-white px-2.5 py-1 text-xs font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50"
      >
        {loading ? 'Загружаем…' : 'Показать ИИН'}
      </button>
      {error ? <span className="text-[11px] text-red-600">{error}</span> : null}
    </div>
  )
}
