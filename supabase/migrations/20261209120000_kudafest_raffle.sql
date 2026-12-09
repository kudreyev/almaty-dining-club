-- КудаФест × КудаКлаб: розыгрыш за прокруты (P0 + P1).
-- Все числовые параметры хранятся в raffle_campaigns.config (JSONB).
-- Существующий флоу подтверждения QR (/staff/redeem → redemptions) работает как раньше.

-- ---------------------------------------------------------------------------
-- 1) Расширение profiles: display_name, referral_code, device_id
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column if not exists display_name text,
  add column if not exists referral_code text,
  add column if not exists device_id text;

create unique index if not exists profiles_referral_code_uidx
  on public.profiles (referral_code)
  where referral_code is not null;

create index if not exists profiles_device_id_idx
  on public.profiles (device_id)
  where device_id is not null;

-- ---------------------------------------------------------------------------
-- 2) Кампании розыгрыша
-- ---------------------------------------------------------------------------
create table if not exists public.raffle_campaigns (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  title text not null,
  event_id uuid references public.events (id) on delete set null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  draw_at timestamptz not null,
  rules_url text,
  prizes_summary text,
  config jsonb not null default '{}'::jsonb,
  status text not null default 'draft'
    check (status in ('draft', 'active', 'closed', 'drawn')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint raffle_campaigns_dates_check check (ends_at >= starts_at)
);

create index if not exists raffle_campaigns_status_dates_idx
  on public.raffle_campaigns (status, starts_at, ends_at);

alter table public.raffle_campaigns enable row level security;

drop policy if exists "raffle_campaigns_public_read" on public.raffle_campaigns;
create policy "raffle_campaigns_public_read"
  on public.raffle_campaigns
  for select
  using (status in ('active', 'closed', 'drawn'));

drop policy if exists "raffle_campaigns_admin_all" on public.raffle_campaigns;
create policy "raffle_campaigns_admin_all"
  on public.raffle_campaigns
  for all
  using (public.is_profile_admin(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

-- ---------------------------------------------------------------------------
-- 3) Заведения кампании
-- ---------------------------------------------------------------------------
create table if not exists public.raffle_campaign_venues (
  campaign_id uuid not null references public.raffle_campaigns (id) on delete cascade,
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (campaign_id, restaurant_id)
);

create index if not exists raffle_campaign_venues_restaurant_idx
  on public.raffle_campaign_venues (restaurant_id);

alter table public.raffle_campaign_venues enable row level security;

drop policy if exists "raffle_campaign_venues_public_read" on public.raffle_campaign_venues;
create policy "raffle_campaign_venues_public_read"
  on public.raffle_campaign_venues
  for select
  using (true);

drop policy if exists "raffle_campaign_venues_admin_all" on public.raffle_campaign_venues;
create policy "raffle_campaign_venues_admin_all"
  on public.raffle_campaign_venues
  for all
  using (public.is_profile_admin(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

-- ---------------------------------------------------------------------------
-- 4) Исключённые номера (сотрудники / организаторы)
-- ---------------------------------------------------------------------------
create table if not exists public.raffle_excluded_phones (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.raffle_campaigns (id) on delete cascade,
  phone text not null,
  reason text not null default 'staff'
    check (reason in ('staff', 'organizer')),
  note text,
  created_at timestamptz not null default now(),
  unique (campaign_id, phone)
);

alter table public.raffle_excluded_phones enable row level security;

drop policy if exists "raffle_excluded_phones_admin_all" on public.raffle_excluded_phones;
create policy "raffle_excluded_phones_admin_all"
  on public.raffle_excluded_phones
  for all
  using (public.is_profile_admin(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

-- ---------------------------------------------------------------------------
-- 5) Участники кампании
-- ---------------------------------------------------------------------------
create table if not exists public.raffle_participants (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.raffle_campaigns (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  participant_number bigint generated by default as identity,
  first_action_at timestamptz not null default now(),
  rules_accepted_at timestamptz,
  notified_unaccepted_at timestamptz,
  notified_deadline_at timestamptz,
  status text not null default 'active'
    check (status in ('active', 'disqualified')),
  status_reason text,
  created_at timestamptz not null default now(),
  unique (campaign_id, user_id)
);

create index if not exists raffle_participants_campaign_status_idx
  on public.raffle_participants (campaign_id, status);

alter table public.raffle_participants enable row level security;

drop policy if exists "raffle_participants_own_read" on public.raffle_participants;
create policy "raffle_participants_own_read"
  on public.raffle_participants
  for select
  using (auth.uid() = user_id or public.is_profile_admin(auth.uid()));

drop policy if exists "raffle_participants_admin_all" on public.raffle_participants;
create policy "raffle_participants_admin_all"
  on public.raffle_participants
  for all
  using (public.is_profile_admin(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

-- ---------------------------------------------------------------------------
-- 6) Визиты кампании (надстройка над redemptions)
-- ---------------------------------------------------------------------------
create table if not exists public.raffle_visits (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.raffle_campaigns (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  staff_user_id uuid references public.staff_users (id) on delete set null,
  redemption_id uuid references public.redemptions (id) on delete set null,
  confirmed_at timestamptz not null default now(),
  venue_day date not null,
  is_first_at_venue boolean not null default false,
  spins_awarded integer not null default 0,
  status text not null
    check (status in ('counted', 'rejected_cooldown', 'rejected_ineligible', 'annulled')),
  annul_reason text,
  annulled_at timestamptz,
  created_at timestamptz not null default now()
);

-- Защита от двойного начисления в одни сутки заведения (включая одновременные подтверждения).
create unique index if not exists raffle_visits_counted_day_uidx
  on public.raffle_visits (campaign_id, user_id, restaurant_id, venue_day)
  where status = 'counted';

create unique index if not exists raffle_visits_campaign_redemption_uidx
  on public.raffle_visits (campaign_id, redemption_id)
  where redemption_id is not null;

create index if not exists raffle_visits_campaign_user_idx
  on public.raffle_visits (campaign_id, user_id, confirmed_at desc);

create index if not exists raffle_visits_staff_confirmed_idx
  on public.raffle_visits (campaign_id, staff_user_id, confirmed_at desc);

alter table public.raffle_visits enable row level security;

drop policy if exists "raffle_visits_own_read" on public.raffle_visits;
create policy "raffle_visits_own_read"
  on public.raffle_visits
  for select
  using (auth.uid() = user_id or public.is_profile_admin(auth.uid()));

drop policy if exists "raffle_visits_admin_all" on public.raffle_visits;
create policy "raffle_visits_admin_all"
  on public.raffle_visits
  for all
  using (public.is_profile_admin(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

-- ---------------------------------------------------------------------------
-- 7) Приглашения (рефералы)
-- ---------------------------------------------------------------------------
create table if not exists public.raffle_referrals (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.raffle_campaigns (id) on delete cascade,
  referrer_user_id uuid not null references public.profiles (id) on delete cascade,
  referee_user_id uuid not null references public.profiles (id) on delete cascade,
  registered_at timestamptz not null default now(),
  qualified_at timestamptz,
  qualifying_visit_id uuid references public.raffle_visits (id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending', 'qualified', 'rejected')),
  reject_reason text,
  referrer_rewarded boolean not null default false,
  device_id text,
  created_at timestamptz not null default now(),
  unique (campaign_id, referee_user_id)
);

create index if not exists raffle_referrals_referrer_idx
  on public.raffle_referrals (campaign_id, referrer_user_id, status);

alter table public.raffle_referrals enable row level security;

drop policy if exists "raffle_referrals_own_read" on public.raffle_referrals;
create policy "raffle_referrals_own_read"
  on public.raffle_referrals
  for select
  using (
    auth.uid() = referrer_user_id
    or auth.uid() = referee_user_id
    or public.is_profile_admin(auth.uid())
  );

drop policy if exists "raffle_referrals_admin_all" on public.raffle_referrals;
create policy "raffle_referrals_admin_all"
  on public.raffle_referrals
  for all
  using (public.is_profile_admin(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

-- ---------------------------------------------------------------------------
-- 8) Отзывы с фото и награды за отзывы
-- ---------------------------------------------------------------------------
create table if not exists public.venue_reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  campaign_id uuid references public.raffle_campaigns (id) on delete set null,
  rating smallint not null check (rating between 1 and 5),
  body text not null,
  photo_urls text[] not null default '{}',
  moderation_status text not null default 'pending'
    check (moderation_status in ('pending', 'approved', 'rejected', 'deleted')),
  moderation_reason text,
  moderated_by uuid references public.profiles (id) on delete set null,
  moderated_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists venue_reviews_campaign_status_idx
  on public.venue_reviews (campaign_id, moderation_status, created_at desc);

create index if not exists venue_reviews_user_restaurant_idx
  on public.venue_reviews (user_id, restaurant_id);

alter table public.venue_reviews enable row level security;

drop policy if exists "venue_reviews_read" on public.venue_reviews;
create policy "venue_reviews_read"
  on public.venue_reviews
  for select
  using (
    moderation_status = 'approved'
    or auth.uid() = user_id
    or public.is_profile_admin(auth.uid())
  );

drop policy if exists "venue_reviews_admin_all" on public.venue_reviews;
create policy "venue_reviews_admin_all"
  on public.venue_reviews
  for all
  using (public.is_profile_admin(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

create table if not exists public.raffle_review_rewards (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.raffle_campaigns (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  restaurant_id uuid not null references public.restaurants (id) on delete cascade,
  review_id uuid not null references public.venue_reviews (id) on delete cascade,
  status text not null default 'rewarded'
    check (status in ('rewarded', 'revoked')),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create unique index if not exists raffle_review_rewards_active_uidx
  on public.raffle_review_rewards (campaign_id, user_id, restaurant_id)
  where status = 'rewarded';

alter table public.raffle_review_rewards enable row level security;

drop policy if exists "raffle_review_rewards_own_read" on public.raffle_review_rewards;
create policy "raffle_review_rewards_own_read"
  on public.raffle_review_rewards
  for select
  using (auth.uid() = user_id or public.is_profile_admin(auth.uid()));

drop policy if exists "raffle_review_rewards_admin_all" on public.raffle_review_rewards;
create policy "raffle_review_rewards_admin_all"
  on public.raffle_review_rewards
  for all
  using (public.is_profile_admin(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

-- ---------------------------------------------------------------------------
-- 9) Прокруты и билетики
-- ---------------------------------------------------------------------------
create table if not exists public.raffle_spins (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.raffle_campaigns (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  source_type text not null check (source_type in ('visit', 'referral', 'review')),
  source_id uuid not null,
  granted_at timestamptz not null default now(),
  status text not null default 'available'
    check (status in ('available', 'spun', 'revoked')),
  sector_index smallint,
  tickets integer check (tickets is null or tickets > 0),
  spun_at timestamptz,
  is_auto boolean not null default false,
  idempotency_key text,
  revoked_at timestamptz
);

create index if not exists raffle_spins_user_status_idx
  on public.raffle_spins (campaign_id, user_id, status, granted_at asc);

create index if not exists raffle_spins_source_idx
  on public.raffle_spins (campaign_id, source_type, source_id);

create unique index if not exists raffle_spins_idempotency_uidx
  on public.raffle_spins (campaign_id, user_id, idempotency_key)
  where idempotency_key is not null;

alter table public.raffle_spins enable row level security;

drop policy if exists "raffle_spins_own_read" on public.raffle_spins;
create policy "raffle_spins_own_read"
  on public.raffle_spins
  for select
  using (auth.uid() = user_id or public.is_profile_admin(auth.uid()));

drop policy if exists "raffle_spins_admin_all" on public.raffle_spins;
create policy "raffle_spins_admin_all"
  on public.raffle_spins
  for all
  using (public.is_profile_admin(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

-- ---------------------------------------------------------------------------
-- 10) Розыгрыш, снапшот и победители
-- ---------------------------------------------------------------------------
create table if not exists public.raffle_draws (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null unique references public.raffle_campaigns (id) on delete cascade,
  snapshot_csv text not null,
  snapshot_hash text not null,
  seed text,
  algorithm_version text not null default 'sha256-v1',
  last_draw_index integer not null default 0,
  frozen_at timestamptz not null default now(),
  run_at timestamptz,
  published_at timestamptz
);

alter table public.raffle_draws enable row level security;

drop policy if exists "raffle_draws_public_read" on public.raffle_draws;
create policy "raffle_draws_public_read"
  on public.raffle_draws
  for select
  using (true);

drop policy if exists "raffle_draws_admin_all" on public.raffle_draws;
create policy "raffle_draws_admin_all"
  on public.raffle_draws
  for all
  using (public.is_profile_admin(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

create table if not exists public.raffle_winners (
  id uuid primary key default gen_random_uuid(),
  draw_id uuid not null references public.raffle_draws (id) on delete cascade,
  campaign_id uuid not null references public.raffle_campaigns (id) on delete cascade,
  participant_id uuid not null references public.raffle_participants (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  prize_type text not null check (prize_type in ('top', 'random')),
  rank integer,
  draw_index integer,
  tickets integer not null,
  status text not null default 'pending_verification'
    check (status in ('pending_verification', 'verified', 'disqualified', 'awarded')),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists raffle_winners_draw_idx
  on public.raffle_winners (draw_id, prize_type, rank, draw_index);

alter table public.raffle_winners enable row level security;

drop policy if exists "raffle_winners_public_read" on public.raffle_winners;
create policy "raffle_winners_public_read"
  on public.raffle_winners
  for select
  using (
    status in ('verified', 'awarded')
    or public.is_profile_admin(auth.uid())
  );

drop policy if exists "raffle_winners_admin_all" on public.raffle_winners;
create policy "raffle_winners_admin_all"
  on public.raffle_winners
  for all
  using (public.is_profile_admin(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

-- ---------------------------------------------------------------------------
-- 11) Автоматические флаги подозрительной активности (P1)
-- ---------------------------------------------------------------------------
create table if not exists public.raffle_flags (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.raffle_campaigns (id) on delete cascade,
  type text not null check (type in ('same_pair_days', 'staff_hourly', 'referrals_same_device')),
  dedupe_key text not null,
  user_id uuid references public.profiles (id) on delete set null,
  staff_user_id uuid references public.staff_users (id) on delete set null,
  details jsonb not null default '{}'::jsonb,
  status text not null default 'open' check (status in ('open', 'resolved')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (campaign_id, type, dedupe_key)
);

create index if not exists raffle_flags_campaign_status_idx
  on public.raffle_flags (campaign_id, status, created_at desc);

alter table public.raffle_flags enable row level security;

drop policy if exists "raffle_flags_admin_all" on public.raffle_flags;
create policy "raffle_flags_admin_all"
  on public.raffle_flags
  for all
  using (public.is_profile_admin(auth.uid()))
  with check (public.is_profile_admin(auth.uid()));

-- ---------------------------------------------------------------------------
-- 12) Атомарный идемпотентный прокрут колеса (серверный RPC)
-- ---------------------------------------------------------------------------
create or replace function public.raffle_spin_atomic(
  p_campaign_id uuid,
  p_user_id uuid,
  p_idempotency_key text,
  p_sector_index smallint,
  p_tickets integer,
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
  v_tickets_total integer;
  v_spins_available integer;
begin
  perform pg_advisory_xact_lock(
    hashtextextended('kuda_raffle_spin:' || p_campaign_id::text || ':' || p_user_id::text, 0)
  );

  -- Повтор с тем же Idempotency-Key возвращает прежний результат и не тратит новый прокрут.
  if p_idempotency_key is not null and btrim(p_idempotency_key) <> '' then
    select id, sector_index, tickets, spun_at
    into v_existing
    from public.raffle_spins
    where campaign_id = p_campaign_id
      and user_id = p_user_id
      and idempotency_key = p_idempotency_key
    limit 1;

    if found then
      select coalesce(sum(tickets), 0)::int
      into v_tickets_total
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
        'tickets_won', v_existing.tickets,
        'tickets_total', v_tickets_total,
        'spins_available', v_spins_available
      );
    end if;
  end if;

  select id, status, rules_accepted_at
  into v_participant
  from public.raffle_participants
  where campaign_id = p_campaign_id
    and user_id = p_user_id;

  if not found or v_participant.rules_accepted_at is null then
    return jsonb_build_object('ok', false, 'reason', 'rules_not_accepted');
  end if;

  if v_participant.status <> 'active' then
    return jsonb_build_object('ok', false, 'reason', 'disqualified');
  end if;

  if not p_is_auto and v_now >= p_spin_deadline_at then
    return jsonb_build_object('ok', false, 'reason', 'deadline_passed');
  end if;

  select id
  into v_spin
  from public.raffle_spins
  where campaign_id = p_campaign_id
    and user_id = p_user_id
    and status = 'available'
  order by granted_at asc, id asc
  limit 1
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_spins');
  end if;

  update public.raffle_spins
  set
    status = 'spun',
    sector_index = p_sector_index,
    tickets = p_tickets,
    spun_at = v_now,
    is_auto = p_is_auto,
    idempotency_key = nullif(btrim(coalesce(p_idempotency_key, '')), '')
  where id = v_spin.id;

  select coalesce(sum(tickets), 0)::int
  into v_tickets_total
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
    'tickets_won', p_tickets,
    'tickets_total', v_tickets_total,
    'spins_available', v_spins_available
  );
end;
$$;

revoke all on function public.raffle_spin_atomic(uuid, uuid, text, smallint, integer, timestamptz, boolean) from public;
grant execute on function public.raffle_spin_atomic(uuid, uuid, text, smallint, integer, timestamptz, boolean) to service_role;
