-- Исправление: в таблице public.raffle_spins колонка времени создания называется granted_at, а не created_at.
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
  order by granted_at asc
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
