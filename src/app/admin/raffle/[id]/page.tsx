import Link from 'next/link'
import { notFound } from 'next/navigation'
import { requireAdmin } from '@/lib/admin'
import { createSupabaseAdminClient } from '@/lib/supabase/admin'
import { getCampaignById } from '@/lib/raffle/service'
import { formatAlmatyDate } from '@/lib/raffle/format'
import {
  addCampaignVenue,
  addExcludedPhone,
  importVenuesFromEvent,
  removeCampaignVenue,
  removeExcludedPhone,
  triggerAutoSpinNow,
  updateRaffleCampaign,
} from '../actions'
import { Card } from '@/components/ui/card'

export const dynamic = 'force-dynamic'

function toAlmatyDateTimeLocal(iso: string): string {
  const d = new Date(iso)
  const shifted = new Date(d.getTime() + 5 * 60 * 60 * 1000)
  return shifted.toISOString().slice(0, 16)
}

type PageProps = {
  params: Promise<{ id: string }>
  searchParams: Promise<{ saved?: string; error?: string }>
}

export default async function AdminRaffleCampaignPage({ params, searchParams }: PageProps) {
  const { isFinance } = await requireAdmin()
  const { id } = await params
  const { saved, error } = await searchParams
  const campaign = await getCampaignById(id)
  if (!campaign) notFound()

  const admin = createSupabaseAdminClient()
  const [
    { data: venues },
    { data: allRestaurants },
    { data: excludedPhones },
    { data: events },
    { count: participantsCount },
    { count: pendingReviewsCount },
    { count: openFlagsCount },
  ] = await Promise.all([
    admin
      .from('raffle_campaign_venues')
      .select('restaurant_id, restaurants(id, restaurant_name, city)')
      .eq('campaign_id', campaign.id),
    admin
      .from('restaurants')
      .select('id, restaurant_name, city')
      .eq('is_active', true)
      .order('restaurant_name', { ascending: true }),
    admin
      .from('raffle_excluded_phones')
      .select('*')
      .eq('campaign_id', campaign.id)
      .order('created_at', { ascending: false }),
    admin
      .from('events')
      .select('id, name, city')
      .order('starts_at', { ascending: false })
      .limit(50),
    admin
      .from('raffle_participants')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaign.id),
    admin
      .from('venue_reviews')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaign.id)
      .eq('moderation_status', 'pending'),
    admin
      .from('raffle_flags')
      .select('id', { count: 'exact', head: true })
      .eq('campaign_id', campaign.id)
      .eq('status', 'open'),
  ])

  const linkedIds = new Set(
    (venues ?? []).map((v: { restaurant_id: string }) => v.restaurant_id),
  )

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-5 py-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/admin/raffle" className="text-sm text-gray-500 hover:text-gray-900">
            ← Все кампании акции
          </Link>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{campaign.title}</h1>
          <p className="mt-1 text-xs text-gray-500">
            Публичная ссылка:{' '}
            <Link href={`/raffle/${campaign.slug}`} className="underline">
              /raffle/{campaign.slug}
            </Link>{' '}
            · Версия правил: <strong>{campaign.config.rules_version}</strong> · Дедлайн прокрута:{' '}
            {formatAlmatyDate(campaign.spin_deadline_at)}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Link
            href={`/admin/raffle/${campaign.id}/participants`}
            className="rounded-xl border border-gray-200 bg-white px-3.5 py-2 text-xs font-medium text-gray-800 hover:bg-gray-50"
          >
            Участники ({participantsCount ?? 0})
          </Link>
          <Link
            href={`/admin/raffle/${campaign.id}/reviews`}
            className="rounded-xl border border-gray-200 bg-white px-3.5 py-2 text-xs font-medium text-gray-800 hover:bg-gray-50"
          >
            Отзывы ({pendingReviewsCount ?? 0} ждут)
          </Link>
          <Link
            href={`/admin/raffle/${campaign.id}/flags`}
            className="rounded-xl border border-gray-200 bg-white px-3.5 py-2 text-xs font-medium text-gray-800 hover:bg-gray-50"
          >
            Флаги ({openFlagsCount ?? 0})
          </Link>
          <Link
            href={`/admin/raffle/${campaign.id}/audit`}
            className="rounded-xl border border-gray-200 bg-white px-3.5 py-2 text-xs font-medium text-gray-800 hover:bg-gray-50"
          >
            Журнал действий
          </Link>
          {isFinance ? (
            <Link
              href={`/admin/raffle/${campaign.id}/finance`}
              className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
            >
              Финансы / ИИН
            </Link>
          ) : null}
          <Link
            href={`/admin/raffle/${campaign.id}/draw`}
            className="rounded-xl bg-[#DC4F40] px-3.5 py-2 text-xs font-semibold text-white hover:opacity-95"
          >
            Розыгрыш призов →
          </Link>
        </div>
      </div>

      {saved ? (
        <div className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          Сохранено ({saved}) ✓
        </div>
      ) : null}
      {error ? (
        <div className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700">Ошибка: {error}</div>
      ) : null}

      {/* Выгрузки CSV */}
      <Card padding="md">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-gray-900">Выгрузки CSV</h2>
            <p className="text-xs text-gray-500">
              Участники (с согласиями и баллами), актуальный рейтинг и журнал визитов. Выгрузка для
              бухгалтерии с ИИН доступна только роли финансов.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <a
              href={`/api/admin/raffle/${campaign.id}/export?kind=participants`}
              className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50"
            >
              ↓ Участники CSV
            </a>
            <a
              href={`/api/admin/raffle/${campaign.id}/export?kind=leaderboard`}
              className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50"
            >
              ↓ Рейтинг CSV
            </a>
            <a
              href={`/api/admin/raffle/${campaign.id}/export?kind=visits`}
              className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50"
            >
              ↓ Визиты CSV
            </a>
            {isFinance ? (
              <a
                href={`/api/admin/raffle/${campaign.id}/export?kind=accounting`}
                className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900 hover:bg-emerald-100"
              >
                ↓ Бухгалтерия CSV
              </a>
            ) : null}
          </div>
        </div>
      </Card>

      {/* Настройки кампании */}
      <Card padding="lg">
        <h2 className="text-base font-semibold text-gray-900">Параметры кампании</h2>
        <form action={updateRaffleCampaign} className="mt-4 space-y-4">
          <input type="hidden" name="id" value={campaign.id} />

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-gray-600">Название</label>
              <input
                name="title"
                required
                defaultValue={campaign.title}
                className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600">Статус</label>
              <select
                name="status"
                defaultValue={campaign.status}
                className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm"
              >
                <option value="draft">draft (черновик — скрыт от гостей)</option>
                <option value="active">active (идёт акция)</option>
                <option value="closed">closed (прокрут закрыт, ждём эфира)</option>
                <option value="drawn">drawn (итоги акции подведены)</option>
              </select>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-gray-600">Начало (Алматы)</label>
              <input
                name="starts_at"
                type="datetime-local"
                required
                defaultValue={toAlmatyDateTimeLocal(campaign.starts_at)}
                className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600">Конец визитов (Алматы)</label>
              <input
                name="ends_at"
                type="datetime-local"
                required
                defaultValue={toAlmatyDateTimeLocal(campaign.ends_at)}
                className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600">Эфир (Алматы)</label>
              <input
                name="draw_at"
                type="datetime-local"
                required
                defaultValue={toAlmatyDateTimeLocal(campaign.draw_at)}
                className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-gray-600">Связанный фестиваль</label>
              <select
                name="event_id"
                defaultValue={campaign.event_id ?? ''}
                className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm"
              >
                <option value="">— Нет —</option>
                {(events ?? []).map((ev: { id: string; name: string; city: string }) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.name} ({ev.city})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600">
                Ссылка на полные правила (full_rules_url)
              </label>
              <input
                name="rules_url"
                type="url"
                defaultValue={campaign.config.full_rules_url || campaign.rules_url || ''}
                className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-600">Описание призов</label>
            <input
              name="prizes_summary"
              defaultValue={campaign.prizes_summary ?? ''}
              className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-600">
              Конфиг параметров (JSON — включает organizer, prizes, min_age, rules_version,
              appeal_days, prize_claim_days; не сохранится при несовпадении количества в prizes с
              top_winners_count / random_winners_count)
            </label>
            <textarea
              name="config_json"
              rows={18}
              defaultValue={JSON.stringify(campaign.config, null, 2)}
              className="mt-1 w-full rounded-xl border border-gray-200 p-3 font-mono text-xs"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="submit"
              className="rounded-xl bg-[#DC4F40] px-5 py-2.5 text-sm font-semibold text-white hover:opacity-95"
            >
              Сохранить настройки
            </button>
          </div>
        </form>

        {campaign.status === 'active' ? (
          <form action={triggerAutoSpinNow} className="mt-4 border-t border-gray-100 pt-4">
            <input type="hidden" name="campaign_id" value={campaign.id} />
            <button
              type="submit"
              className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100"
            >
              Закрыть кампанию и выполнить автопрокрут оставшихся прокрутов сейчас
            </button>
          </form>
        ) : null}
      </Card>

      {/* Заведения кампании */}
      <Card padding="lg" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-gray-900">
            Заведения кампании ({venues?.length ?? 0})
          </h2>
          {campaign.event_id ? (
            <form action={importVenuesFromEvent}>
              <input type="hidden" name="campaign_id" value={campaign.id} />
              <input type="hidden" name="event_id" value={campaign.event_id} />
              <button
                type="submit"
                className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-800 hover:bg-gray-50"
              >
                Импортировать из фестиваля
              </button>
            </form>
          ) : null}
        </div>

        <form action={addCampaignVenue} className="flex flex-wrap gap-2">
          <input type="hidden" name="campaign_id" value={campaign.id} />
          <select
            name="restaurant_id"
            required
            className="min-w-[240px] flex-1 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm"
          >
            <option value="">Выберите заведение…</option>
            {(allRestaurants ?? [])
              .filter((r: { id: string }) => !linkedIds.has(r.id))
              .map((r: { id: string; restaurant_name: string; city: string }) => (
                <option key={r.id} value={r.id}>
                  {r.restaurant_name} ({r.city})
                </option>
              ))}
          </select>
          <button
            type="submit"
            className="rounded-xl bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800"
          >
            Добавить
          </button>
        </form>

        <div className="divide-y divide-gray-100">
          {(venues ?? []).map((v: Record<string, unknown>) => {
            const rest = Array.isArray(v.restaurants) ? v.restaurants[0] : v.restaurants
            const r = rest as { id: string; restaurant_name: string; city: string } | null
            if (!r) return null
            return (
              <div key={r.id} className="flex items-center justify-between py-2 text-sm">
                <span>
                  {r.restaurant_name}{' '}
                  <span className="text-xs text-gray-400">({r.city})</span>
                </span>
                <form action={removeCampaignVenue}>
                  <input type="hidden" name="campaign_id" value={campaign.id} />
                  <input type="hidden" name="restaurant_id" value={r.id} />
                  <button type="submit" className="text-xs text-red-600 hover:underline">
                    Убрать
                  </button>
                </form>
              </div>
            )
          })}
        </div>
      </Card>

      {/* Исключённые номера */}
      <Card padding="lg" className="space-y-4">
        <div>
          <h2 className="text-base font-semibold text-gray-900">
            Исключённые номера ({excludedPhones?.length ?? 0})
          </h2>
          <p className="text-xs text-gray-500">
            Сотрудники (user_kind=staff), админы и роль финансов исключаются автоматически. Сюда
            добавляйте телефоны персонала заведений и организаторов.
          </p>
        </div>

        <form action={addExcludedPhone} className="flex flex-wrap gap-2">
          <input type="hidden" name="campaign_id" value={campaign.id} />
          <input
            name="phone"
            required
            placeholder="+7 701 123 45 67"
            className="w-48 rounded-xl border border-gray-200 px-3 py-2 text-sm"
          />
          <select
            name="reason"
            className="rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm"
          >
            <option value="staff">staff (сотрудник заведения)</option>
            <option value="organizer">organizer (организатор)</option>
          </select>
          <input
            name="note"
            placeholder="Комментарий (опционально)"
            className="min-w-[180px] flex-1 rounded-xl border border-gray-200 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            className="rounded-xl bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800"
          >
            Исключить
          </button>
        </form>

        <div className="divide-y divide-gray-100">
          {(excludedPhones ?? []).map(
            (e: { id: string; phone: string; reason: string; note: string | null }) => (
              <div key={e.id} className="flex items-center justify-between py-2 text-sm">
                <div>
                  <span className="font-mono font-medium">+{e.phone}</span>{' '}
                  <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">
                    {e.reason}
                  </span>
                  {e.note ? <span className="ml-2 text-xs text-gray-500">{e.note}</span> : null}
                </div>
                <form action={removeExcludedPhone}>
                  <input type="hidden" name="campaign_id" value={campaign.id} />
                  <input type="hidden" name="excluded_id" value={e.id} />
                  <button type="submit" className="text-xs text-red-600 hover:underline">
                    Удалить
                  </button>
                </form>
              </div>
            ),
          )}
        </div>
      </Card>
    </div>
  )
}
