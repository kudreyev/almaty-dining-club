import { createSupabaseAdminClient } from '@/lib/supabase/admin'

export const RAFFLE_AUDIT_ACTIONS = [
  'participant_disqualified',
  'participant_restored',
  'visit_annulled',
  'review_approved',
  'review_rejected',
  'config_updated',
  'rules_version_updated',
  'draw_frozen',
  'draw_run',
  'winner_replaced',
  'winner_status_updated',
  'iin_viewed',
  'accounting_csv_exported',
] as const

export type RaffleAuditAction = (typeof RAFFLE_AUDIT_ACTIONS)[number]

export const RAFFLE_AUDIT_ACTION_LABELS: Record<RaffleAuditAction, string> = {
  participant_disqualified: 'Снятие участника',
  participant_restored: 'Восстановление участника',
  visit_annulled: 'Аннулирование визита',
  review_approved: 'Одобрение отзыва',
  review_rejected: 'Отклонение отзыва',
  config_updated: 'Изменение конфига кампании',
  rules_version_updated: 'Обновление версии правил',
  draw_frozen: 'Заморозка снапшота',
  draw_run: 'Запуск розыгрыша призов',
  winner_replaced: 'Замена победителя',
  winner_status_updated: 'Изменение статуса победителя',
  iin_viewed: 'Просмотр ИИН победителя',
  accounting_csv_exported: 'Выгрузка CSV для бухгалтерии',
}

export type AuditLogEntryInput = {
  campaignId: string | null
  actorUserId: string | null
  action: RaffleAuditAction
  targetType?: string | null
  targetId?: string | null
  reason?: string | null
  meta?: Record<string, unknown>
}

export interface AuditLogWriter {
  write(entry: AuditLogEntryInput): Promise<void>
}

export async function recordRaffleAudit(entry: AuditLogEntryInput): Promise<void> {
  const admin = createSupabaseAdminClient()
  const { error } = await admin.from('raffle_admin_audit').insert({
    campaign_id: entry.campaignId,
    actor_user_id: entry.actorUserId,
    action: entry.action,
    target_type: entry.targetType ?? null,
    target_id: entry.targetId ?? null,
    reason: entry.reason ?? null,
    meta: entry.meta ?? {},
  })
  if (error) {
    throw new Error(`Failed to write raffle_admin_audit: ${error.message}`)
  }
}

export class SupabaseAuditLogWriter implements AuditLogWriter {
  async write(entry: AuditLogEntryInput): Promise<void> {
    await recordRaffleAudit(entry)
  }
}
