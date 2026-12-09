import Link from 'next/link'
import { requireAdmin } from '@/lib/admin'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { DEFAULT_RAFFLE_CONFIG, hydrateCampaign, type RaffleCampaignRow } from '@/lib/raffle/config'
import { formatAlmatyDate } from '@/lib/raffle/format'
import { createRaffleCampaign } from './actions'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

export const dynamic = 'force-dynamic'

type PageProps = {
  searchParams: Promise<{ error?: string }>
}

const STATUS_LABELS: Record<string, { label: string; color: 'dark' | 'green' | 'accent' | 'blue' }> = {
  draft: { label: 'Черновик', color: 'dark' },
  active: { label: 'Активна', color: 'green' },
  closed: { label: 'Закрыта (ждёт эфира)', color: 'blue' },
  drawn: { label: 'Разыграна', color: 'accent' },
}

export default async function AdminRaffleListPage({ searchParams }: PageProps) {
  await requireAdmin()
  const { error } = await searchParams
  const admin = createSupabaseAdminClient()

  const [{ data: rows }, { data: events }] = await Promise.all([
    admin
      .from('raffle_campaigns')
      .select('*')
      .order('created_at', { ascending: false })
      .returns<RaffleCampaignRow[]>(),
    admin
      .from('events')
      .select('id, name, slug, city')
      .order('starts_at', { ascending: false })
      .limit(50),
  ])

  const campaigns = (rows ?? []).map(hydrateCampaign)
  const defaultConfigJson = JSON.stringify(DEFAULT_RAFFLE_CONFIG, null, 2)

  return (
    <div className="mx-auto max-w-5xl space-y-8 px-5 py-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Розыгрыши КудаФеста</h1>
        <p className="mt-1 text-sm text-gray-500">
          Кампании, параметры колеса, участники, модерация отзывов, флаги и проведение розыгрыша.
        </p>
      </div>

      {error ? (
        <div className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">Ошибка: {error}</div>
      ) : null}

      {/* Список кампаний */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-gray-800">Кампании</h2>
        {campaigns.length === 0 ? (
          <Card padding="md">
            <p className="text-sm text-gray-500">Кампаний пока нет — создайте первую ниже.</p>
          </Card>
        ) : (
          <div className="grid gap-3">
            {campaigns.map((c) => {
              const badge = STATUS_LABELS[c.status] ?? STATUS_LABELS.draft
              return (
                <Card key={c.id} padding="md">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/admin/raffle/${c.id}`}
                          className="text-lg font-semibold text-neutral-900 hover:text-[#DC4F40]"
                        >
                          {c.title}
                        </Link>
                        <Badge color={badge.color}>{badge.label}</Badge>
                      </div>
                      <p className="mt-1 text-xs text-gray-500">
                        slug: <code>{c.slug}</code> · визиты: {formatAlmatyDate(c.starts_at)} —{' '}
                        {formatAlmatyDate(c.ends_at)} · эфир: {formatAlmatyDate(c.draw_at)}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Link
                        href={`/admin/raffle/${c.id}`}
                        className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50"
                      >
                        Настройки
                      </Link>
                      <Link
                        href={`/admin/raffle/${c.id}/participants`}
                        className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50"
                      >
                        Участники
                      </Link>
                      <Link
                        href={`/admin/raffle/${c.id}/reviews`}
                        className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50"
                      >
                        Отзывы
                      </Link>
                      <Link
                        href={`/admin/raffle/${c.id}/flags`}
                        className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50"
                      >
                        Флаги
                      </Link>
                      <Link
                        href={`/admin/raffle/${c.id}/draw`}
                        className="rounded-lg bg-[#DC4F40] px-3 py-1.5 text-xs font-medium text-white hover:opacity-95"
                      >
                        Розыгрыш
                      </Link>
                    </div>
                  </div>
                </Card>
              )
            })}
          </div>
        )}
      </section>

      {/* Создание новой кампании */}
      <section>
        <Card padding="lg">
          <h2 className="text-lg font-semibold text-gray-900">Создать кампанию</h2>
          <form action={createRaffleCampaign} className="mt-4 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-gray-600">Название</label>
                <input
                  name="title"
                  required
                  placeholder="Розыгрыш КудаФеста — Декабрь 2026"
                  className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600">
                  Slug (URL: /raffle/slug)
                </label>
                <input
                  name="slug"
                  required
                  placeholder="kudafest-dec-2026"
                  className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-medium text-gray-600">
                  Начало визитов (Алматы)
                </label>
                <input
                  name="starts_at"
                  type="datetime-local"
                  required
                  className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600">
                  Конец визитов (Алматы)
                </label>
                <input
                  name="ends_at"
                  type="datetime-local"
                  required
                  className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600">
                  Эфир розыгрыша (Алматы)
                </label>
                <input
                  name="draw_at"
                  type="datetime-local"
                  required
                  className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-gray-600">
                  Привязать к фестивалю (автоимпорт заведений)
                </label>
                <select
                  name="event_id"
                  className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm"
                >
                  <option value="">— Не привязывать —</option>
                  {(events ?? []).map((ev: { id: string; name: string; city: string }) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.name} ({ev.city})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-600">
                  Ссылка на полные правила (опционально)
                </label>
                <input
                  name="rules_url"
                  type="url"
                  placeholder="https://kudaclub.kz/terms"
                  className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-600">
                Краткое описание призов (показывается в шапке розыгрыша)
              </label>
              <input
                name="prizes_summary"
                placeholder="Главный приз + 5 случайных призов в прямом эфире"
                className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-600">
                Конфиг параметров (JSON из раздела 5)
              </label>
              <textarea
                name="config_json"
                rows={12}
                defaultValue={defaultConfigJson}
                className="mt-1 w-full rounded-xl border border-gray-200 p-3 font-mono text-xs"
              />
            </div>

            <button
              type="submit"
              className="rounded-xl bg-[#DC4F40] px-5 py-2.5 text-sm font-semibold text-white hover:opacity-95"
            >
              Создать кампанию
            </button>
          </form>
        </Card>
      </section>
    </div>
  )
}
