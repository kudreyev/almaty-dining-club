-- Акция КудаКлаба на КудаФесте: обновление схемы до v1.1 (после юридической проверки).
-- Безопасная идемпотентная delta-миграция поверх 20261209120000_kudafest_raffle.sql:
--   • добавляет роль finance (profiles.is_finance, profiles.role = 'finance', is_profile_finance);
--   • переименовывает tickets -> points в raffle_spins и raffle_winners;
--   • добавляет поля согласий, версии правил и коды причин снятия в raffle_participants;
--   • добавляет поля призов и шифрованного ИИН в raffle_winners;
--   • обновляет RLS-политики (включая доступ finance и скрытие чужих строк в raffle_winners);
--   • создаёт неизменяемый журнал raffle_admin_audit (append-only);
--   • пересоздаёт RPC raffle_spin_atomic с параметром p_points и проверкой age_confirmed_at.

-- ---------------------------------------------------------------------------
-- 1) Роль finance в profiles
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column if not exists is_finance boolean not null default false;

alter table public.profiles
  drop constraint if exists profiles_role_check;
alter table public.profiles
  add constraint profiles_role_check
  check (role in ('user', 'admin', 'finance'));

create or replace function public.is_profile_finance(p_uid uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles
    where id = p_uid
      and (role = 'finance' or is_finance = true)
  );
$$;

-- ---------------------------------------------------------------------------
-- 2) RLS-политика для raffle_campaigns (доступ finance на чтение)
-- ---------------------------------------------------------------------------
drop policy if exists "raffle_campaigns_admin_all" on public.raffle_campaigns;
create policy "raffle_campaigns_admin_all"
  on public.raffle_campaigns
  for all
  using (public.is_profile_admin(auth.uid()) or public.is_profile_finance(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

-- ---------------------------------------------------------------------------
-- 3) Расширение raffle_participants: согласия, версия правил, причины снятия
-- ---------------------------------------------------------------------------
alter table public.raffle_participants
  add column if not exists rules_version text,
  add column if not exists age_confirmed_at timestamptz,
  add column if not exists publicity_consent boolean not null default false,
  add column if not exists publicity_consent_at timestamptz,
  add column if not exists rules_notice_seen_version text,
  add column if not exists disqualify_reason_code text,
  add column if not exists disqualified_at timestamptz;

alter table public.raffle_participants
  drop constraint if exists raffle_participants_disqualify_reason_code_check;
alter table public.raffle_participants
  add constraint raffle_participants_disqualify_reason_code_check
  check (
    disqualify_reason_code is null
    or disqualify_reason_code in (
      'multi_account',
      'fake_referral',
      'fake_review',
      'staff_collusion',
      'technical_manipulation',
      'underage',
      'excluded_person',
      'other'
    )
  );

drop policy if exists "raffle_participants_own_read" on public.raffle_participants;
create policy "raffle_participants_own_read"
  on public.raffle_participants
  for select
  using (
    auth.uid() = user_id
    or public.is_profile_admin(auth.uid())
    or public.is_profile_finance(auth.uid())
  );

-- ---------------------------------------------------------------------------
-- 4) Переименование tickets -> points в raffle_spins и raffle_winners
-- ---------------------------------------------------------------------------
do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'raffle_spins'
      and column_name = 'tickets'
  ) and not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'raffle_spins'
      and column_name = 'points'
  ) then
    alter table public.raffle_spins rename column tickets to points;
  end if;

  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'raffle_winners'
      and column_name = 'tickets'
  ) and not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'raffle_winners'
      and column_name = 'points'
  ) then
    alter table public.raffle_winners rename column tickets to points;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 5) Расширение raffle_winners и обновление RLS для draws/winners
-- ---------------------------------------------------------------------------
drop policy if exists "raffle_draws_admin_all" on public.raffle_draws;
create policy "raffle_draws_admin_all"
  on public.raffle_draws
  for all
  using (public.is_profile_admin(auth.uid()) or public.is_profile_finance(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

alter table public.raffle_winners
  add column if not exists prize_name text,
  add column if not exists prize_value_kzt integer not null default 0,
  add column if not exists claim_deadline_at timestamptz,
  add column if not exists claim_full_name text,
  add column if not exists claim_iin_encrypted text,
  add column if not exists claim_birth_date date,
  add column if not exists claim_submitted_at timestamptz,
  add column if not exists awarded_at timestamptz;

drop policy if exists "raffle_winners_public_read" on public.raffle_winners;
create policy "raffle_winners_public_read"
  on public.raffle_winners
  for select
  using (
    auth.uid() = user_id
    or public.is_profile_admin(auth.uid())
    or public.is_profile_finance(auth.uid())
  );

-- ---------------------------------------------------------------------------
-- 6) Неизменяемый журнал действий админов (append-only)
-- ---------------------------------------------------------------------------
create table if not exists public.raffle_admin_audit (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid references public.raffle_campaigns (id) on delete set null,
  actor_user_id uuid references public.profiles (id) on delete set null,
  action text not null,
  target_type text,
  target_id text,
  reason text,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists raffle_admin_audit_campaign_idx
  on public.raffle_admin_audit (campaign_id, created_at desc);

alter table public.raffle_admin_audit enable row level security;

drop policy if exists "raffle_admin_audit_read" on public.raffle_admin_audit;
create policy "raffle_admin_audit_read"
  on public.raffle_admin_audit
  for select
  using (public.is_profile_admin(auth.uid()) or public.is_profile_finance(auth.uid()));

create or replace function public.prevent_raffle_audit_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'raffle_admin_audit records are immutable and cannot be updated or deleted';
end;
$$;

drop trigger if exists raffle_admin_audit_no_update on public.raffle_admin_audit;
create trigger raffle_admin_audit_no_update
  before update or delete on public.raffle_admin_audit
  for each row execute function public.prevent_raffle_audit_mutation();

-- ---------------------------------------------------------------------------
-- 7) Пересоздание RPC raffle_spin_atomic (p_tickets -> p_points + age_confirmed_at)
-- ---------------------------------------------------------------------------
drop function if exists public.raffle_spin_atomic(
  uuid,
  uuid,
  text,
  smallint,
  integer,
  timestamptz,
  boolean
);

create or replace function public.raffle_spin_atomic(
  p_campaign_id uuid,
  p_user_id uuid,
  p_idempotency_key text,
  p_sector_index smallint,
  p_points integer,
  p_spin_deadline_at timestamptz,
  p_is_auto boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_participant record;
  v_existing record;
  v_spin record;
  v_points_total integer;
  v_spins_available integer;
begin
  perform pg_advisory_xact_lock(
    hashtextextended('kuda_raffle_spin:' || p_campaign_id::text || ':' || p_user_id::text, 0)
  );

  if p_idempotency_key is not null and btrim(p_idempotency_key) <> '' then
    select id, sector_index, points, spun_at
    into v_existing
    from public.raffle_spins
    where campaign_id = p_campaign_id
      and user_id = p_user_id
      and idempotency_key = p_idempotency_key
    limit 1;

    if found then
      select coalesce(sum(points), 0)::int
      into v_points_total
      from public.raffle_spins
      where campaign_id = p_campaign_id
        and user_id = p_user_id
        and status = 'spun';

      select count(*)::int
      into v_spins_available
      from public.raffle_spins
      where campaign_id = p_campaign_id
        and user_id = p_user_id
        and status = 'available';

      return jsonb_build_object(
        'ok', true,
        'idempotent', true,
        'spin_id', v_existing.id,
        'sector_index', v_existing.sector_index,
        'points_won', v_existing.points,
        'points_total', v_points_total,
        'spins_available', v_spins_available
      );
    end if;
  end if;

  select id, status, rules_accepted_at, age_confirmed_at
  into v_participant
  from public.raffle_participants
  where campaign_id = p_campaign_id
    and user_id = p_user_id;

  -- Оба обязательных согласия должны быть приняты (возраст + правила/ПДн).
  if not found
     or v_participant.rules_accepted_at is null
     or v_participant.age_confirmed_at is null then
    return jsonb_build_object('ok', false, 'reason', 'rules_not_accepted');
  end if;

  if v_participant.status = 'disqualified' then
    return jsonb_build_object('ok', false, 'reason', 'disqualified');
  end if;

  if not p_is_auto and p_spin_deadline_at is not null and v_now > p_spin_deadline_at then
    return jsonb_build_object('ok', false, 'reason', 'spin_deadline_passed');
  end if;

  select *
  into v_spin
  from public.raffle_spins
  where campaign_id = p_campaign_id
    and user_id = p_user_id
    and status = 'available'
  order by created_at asc
  limit 1
  for update skip locked;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_spins_available');
  end if;

  update public.raffle_spins
  set
    status = 'spun',
    sector_index = p_sector_index,
    points = p_points,
    spun_at = v_now,
    is_auto = p_is_auto,
    idempotency_key = nullif(btrim(coalesce(p_idempotency_key, '')), '')
  where id = v_spin.id;

  select coalesce(sum(points), 0)::int
  into v_points_total
  from public.raffle_spins
  where campaign_id = p_campaign_id
    and user_id = p_user_id
    and status = 'spun';

  select count(*)::int
  into v_spins_available
  from public.raffle_spins
  where campaign_id = p_campaign_id
    and user_id = p_user_id
    and status = 'available';

  return jsonb_build_object(
    'ok', true,
    'idempotent', false,
    'spin_id', v_spin.id,
    'sector_index', p_sector_index,
    'points_won', p_points,
    'points_total', v_points_total,
    'spins_available', v_spins_available
  );
end;
$$;

revoke all on function public.raffle_spin_atomic(uuid, uuid, text, smallint, integer, timestamptz, boolean) from public;
grant execute on function public.raffle_spin_atomic(uuid, uuid, text, smallint, integer, timestamptz, boolean) to service_role;
