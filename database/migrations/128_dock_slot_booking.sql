-- Dock slot booking: customers pick a loading door + time slot when they
-- file a deposit (แจ้งฝาก) or withdrawal (แจ้งเบิก) request.
--
-- * tgd_dock_schedule_settings  single row: working hours, break, working days,
--                               master on/off switch (booking_enabled)
-- * tgd_dock_doors              one row per door; each door has its own slot
--                               length and says which request types it takes.
--                               display_name is what customers see, so it can
--                               be a vehicle type ("รถ 10 ล้อ").
-- * tgd_dock_bookings           one ACTIVE row per booked slot. An exclusion
--                               constraint makes double-booking a door
--                               impossible, even after a door's slot length
--                               is changed.
--
-- Slots are generated per door from two segments: day_start..break_start and
-- break_end..day_end (or one segment when there is no break), stepping by the
-- door's slot_minutes. A slot never crosses the break or the end of day.
--
-- The four create/update-draft RPCs gain p_dock_door_id + p_slot_start so the
-- request and its slot are saved in one transaction: if someone else took the
-- slot first, the request is not saved and the caller gets DOCK_SLOT_TAKEN.

begin;

create extension if not exists btree_gist;

-- ── 1. Settings ─────────────────────────────────────────────────────────
create table if not exists public.tgd_dock_schedule_settings (
  id integer primary key default 1 check (id = 1),
  booking_enabled boolean not null default false,
  day_start time not null default '08:00',
  day_end time not null default '17:00',
  break_start time default '12:00',
  break_end time default '13:00',
  -- ISO day of week: 1 = Monday … 7 = Sunday
  working_days integer[] not null default array[1,2,3,4,5,6],
  updated_at timestamptz not null default now(),
  updated_by_user_id uuid references public.tgd_user_profiles(id),
  constraint tgd_dock_schedule_settings_day_check check (day_start < day_end),
  constraint tgd_dock_schedule_settings_break_check check (
    (break_start is null and break_end is null)
    or (
      break_start is not null and break_end is not null
      and break_start < break_end
      and break_start >= day_start
      and break_end <= day_end
    )
  ),
  constraint tgd_dock_schedule_settings_days_check check (
    working_days <@ array[1,2,3,4,5,6,7]
  )
);

insert into public.tgd_dock_schedule_settings (id) values (1)
on conflict (id) do nothing;

-- ── 2. Doors ────────────────────────────────────────────────────────────
create table if not exists public.tgd_dock_doors (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  display_name text not null,
  slot_minutes integer not null default 60 check (slot_minutes between 15 and 480),
  allow_deposit boolean not null default true,
  allow_withdrawal boolean not null default true,
  is_active boolean not null default true,
  sort_order integer not null default 0,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by_user_id uuid references public.tgd_user_profiles(id)
);

insert into public.tgd_dock_doors (code, display_name, slot_minutes, sort_order)
values
  ('D1', 'ประตู 1', 60, 1),
  ('D2', 'ประตู 2', 90, 2),
  ('D3', 'ประตู 3', 120, 3)
on conflict (code) do nothing;

-- ── 3. Bookings ─────────────────────────────────────────────────────────
create table if not exists public.tgd_dock_bookings (
  id uuid primary key default gen_random_uuid(),
  door_id uuid not null references public.tgd_dock_doors(id),
  booking_date date not null,
  start_time time not null,
  end_time time not null,
  booking_type text not null check (booking_type in ('DEPOSIT', 'WITHDRAWAL', 'BLOCKED')),
  deposit_request_id uuid references public.tgd_customer_deposit_requests(id) on delete cascade,
  withdrawal_request_id uuid references public.tgd_customer_withdrawal_requests(id) on delete cascade,
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'RELEASED')),
  note text,
  created_by_user_id uuid references public.tgd_user_profiles(id),
  created_at timestamptz not null default now(),
  released_at timestamptz,
  released_by_user_id uuid references public.tgd_user_profiles(id),
  constraint tgd_dock_bookings_time_check check (start_time < end_time),
  constraint tgd_dock_bookings_link_check check (
    (booking_type = 'DEPOSIT' and deposit_request_id is not null and withdrawal_request_id is null)
    or (booking_type = 'WITHDRAWAL' and withdrawal_request_id is not null and deposit_request_id is null)
    or (booking_type = 'BLOCKED' and deposit_request_id is null and withdrawal_request_id is null)
  ),
  constraint tgd_dock_bookings_no_overlap exclude using gist (
    door_id with =,
    tsrange(booking_date + start_time, booking_date + end_time, '[)') with &&
  ) where (status = 'ACTIVE')
);

create unique index if not exists tgd_dock_bookings_one_active_deposit
  on public.tgd_dock_bookings (deposit_request_id)
  where status = 'ACTIVE' and deposit_request_id is not null;

create unique index if not exists tgd_dock_bookings_one_active_withdrawal
  on public.tgd_dock_bookings (withdrawal_request_id)
  where status = 'ACTIVE' and withdrawal_request_id is not null;

create index if not exists tgd_dock_bookings_date_idx
  on public.tgd_dock_bookings (booking_date)
  where status = 'ACTIVE';

-- ── 4. RLS: reads only; every write goes through the RPCs below ─────────
alter table public.tgd_dock_schedule_settings enable row level security;
alter table public.tgd_dock_doors enable row level security;
alter table public.tgd_dock_bookings enable row level security;

drop policy if exists tgd_dock_schedule_settings_read on public.tgd_dock_schedule_settings;
create policy tgd_dock_schedule_settings_read on public.tgd_dock_schedule_settings
  for select to authenticated using (true);

drop policy if exists tgd_dock_doors_read on public.tgd_dock_doors;
create policy tgd_dock_doors_read on public.tgd_dock_doors
  for select to authenticated using (true);

-- Staff see bookings of the customers their role covers; customers see only
-- the bookings of their own requests (never who holds the other slots).
drop policy if exists tgd_dock_bookings_read on public.tgd_dock_bookings;
create policy tgd_dock_bookings_read on public.tgd_dock_bookings
  for select to authenticated
  using (
    (
      public.tgd_current_user_role() in (
        'admin', 'warehouse_manager', 'warehouse_admin', 'warehouse_staff', 'accounting', 'viewer'
      )
      and (
        public.tgd_current_user_role_customer_scope() is null
        or exists (
          select 1 from public.tgd_customer_deposit_requests d
          where d.id = deposit_request_id
            and d.customer_id = public.tgd_current_user_role_customer_scope()
        )
        or exists (
          select 1 from public.tgd_customer_withdrawal_requests w
          where w.id = withdrawal_request_id
            and w.customer_id = public.tgd_current_user_role_customer_scope()
        )
      )
    )
    or exists (
      select 1 from public.tgd_customer_deposit_requests d
      where d.id = deposit_request_id
        and d.customer_id = public.tgd_current_user_customer_id()
    )
    or exists (
      select 1 from public.tgd_customer_withdrawal_requests w
      where w.id = withdrawal_request_id
        and w.customer_id = public.tgd_current_user_customer_id()
    )
  );

-- ── 5. Helpers ──────────────────────────────────────────────────────────
create or replace function public.tgd_dock_is_manager_role(p_role text)
returns boolean
language sql
immutable
as $$
  select coalesce(p_role in ('admin', 'warehouse_manager', 'warehouse_admin'), false);
$$;

create or replace function public.tgd_dock_local_now()
returns timestamp
language sql
stable
as $$
  select timezone('Asia/Bangkok', now());
$$;

-- Slot grid for a given slot length, using the current settings.
create or replace function public.tgd_dock_slot_grid(p_slot_minutes integer)
returns table (start_time time, end_time time)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_s record;
  v_segments time[][];
  v_seg_start integer;
  v_seg_end integer;
  v_m integer;
  i integer;
begin
  if p_slot_minutes is null or p_slot_minutes <= 0 then
    return;
  end if;

  select * into v_s from public.tgd_dock_schedule_settings where id = 1;
  if not found then
    return;
  end if;

  if v_s.break_start is null then
    v_segments := array[array[v_s.day_start, v_s.day_end]];
  else
    v_segments := array[
      array[v_s.day_start, v_s.break_start],
      array[v_s.break_end, v_s.day_end]
    ];
  end if;

  for i in 1 .. array_length(v_segments, 1) loop
    v_seg_start := (extract(epoch from v_segments[i][1]) / 60)::integer;
    v_seg_end := (extract(epoch from v_segments[i][2]) / 60)::integer;
    v_m := v_seg_start;
    while v_m + p_slot_minutes <= v_seg_end loop
      start_time := time '00:00' + make_interval(mins => v_m);
      end_time := time '00:00' + make_interval(mins => v_m + p_slot_minutes);
      return next;
      v_m := v_m + p_slot_minutes;
    end loop;
  end loop;
end;
$$;

create or replace function public.tgd_dock_is_working_day(p_date date)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (select extract(isodow from p_date)::integer = any (s.working_days)
     from public.tgd_dock_schedule_settings s where s.id = 1),
    false
  );
$$;

-- Assign (or move, or clear) the dock slot of a request. Internal: called by
-- the request RPCs and the admin RPC, never granted to clients directly.
--   p_door_id null  → release the request's current slot.
--   p_strict true   → customer rules: working day, not in the past.
create or replace function public.tgd_assign_dock_booking(
  p_type text,
  p_request_id uuid,
  p_door_id uuid,
  p_date date,
  p_start time,
  p_actor_profile_id uuid,
  p_strict boolean default true
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_door record;
  v_end time;
  v_existing record;
  v_booking_id uuid;
begin
  if p_type not in ('DEPOSIT', 'WITHDRAWAL') then
    raise exception 'DOCK_INVALID_TYPE';
  end if;

  select b.id, b.door_id, b.booking_date, b.start_time
  into v_existing
  from public.tgd_dock_bookings b
  where b.status = 'ACTIVE'
    and (
      (p_type = 'DEPOSIT' and b.deposit_request_id = p_request_id)
      or (p_type = 'WITHDRAWAL' and b.withdrawal_request_id = p_request_id)
    )
  for update;

  if p_door_id is null then
    if v_existing.id is not null then
      update public.tgd_dock_bookings
      set status = 'RELEASED', released_at = now(), released_by_user_id = p_actor_profile_id
      where id = v_existing.id;
    end if;
    return null;
  end if;

  if p_date is null or p_start is null then
    raise exception 'DOCK_SLOT_REQUIRED';
  end if;

  -- Same slot as before: nothing to do.
  if v_existing.id is not null
     and v_existing.door_id = p_door_id
     and v_existing.booking_date = p_date
     and v_existing.start_time = p_start then
    return v_existing.id;
  end if;

  select d.* into v_door from public.tgd_dock_doors d where d.id = p_door_id;
  if not found or not v_door.is_active then
    raise exception 'DOCK_DOOR_UNAVAILABLE';
  end if;
  if (p_type = 'DEPOSIT' and not v_door.allow_deposit)
     or (p_type = 'WITHDRAWAL' and not v_door.allow_withdrawal) then
    raise exception 'DOCK_DOOR_WRONG_TYPE';
  end if;

  select g.end_time into v_end
  from public.tgd_dock_slot_grid(v_door.slot_minutes) g
  where g.start_time = p_start;
  if v_end is null then
    raise exception 'DOCK_SLOT_INVALID';
  end if;

  if p_strict then
    if not public.tgd_dock_is_working_day(p_date) then
      raise exception 'DOCK_NOT_WORKING_DAY';
    end if;
    if (p_date + p_start) <= public.tgd_dock_local_now() then
      raise exception 'DOCK_SLOT_PAST';
    end if;
  end if;

  if v_existing.id is not null then
    update public.tgd_dock_bookings
    set status = 'RELEASED', released_at = now(), released_by_user_id = p_actor_profile_id
    where id = v_existing.id;
  end if;

  begin
    insert into public.tgd_dock_bookings (
      door_id, booking_date, start_time, end_time, booking_type,
      deposit_request_id, withdrawal_request_id, created_by_user_id
    ) values (
      p_door_id, p_date, p_start, v_end, p_type,
      case when p_type = 'DEPOSIT' then p_request_id end,
      case when p_type = 'WITHDRAWAL' then p_request_id end,
      p_actor_profile_id
    )
    returning id into v_booking_id;
  exception when exclusion_violation then
    raise exception 'DOCK_SLOT_TAKEN';
  end;

  return v_booking_id;
end;
$$;

revoke all on function public.tgd_assign_dock_booking(text, uuid, uuid, date, time, uuid, boolean) from public, anon, authenticated;

-- Shared check used by the four request RPCs.
create or replace function public.tgd_dock_apply_request_slot(
  p_type text,
  p_request_id uuid,
  p_role text,
  p_profile_id uuid,
  p_date date,
  p_door_id uuid,
  p_slot_start time
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_enabled boolean;
  v_is_customer boolean := p_role in ('customer_admin', 'customer_user');
begin
  select s.booking_enabled into v_enabled
  from public.tgd_dock_schedule_settings s where s.id = 1;
  v_enabled := coalesce(v_enabled, false);

  if not v_enabled and p_door_id is null then
    -- Booking switched off and nothing picked: leave any existing slot alone.
    return;
  end if;

  if v_enabled and v_is_customer and p_door_id is null then
    raise exception 'DOCK_SLOT_REQUIRED';
  end if;

  perform public.tgd_assign_dock_booking(
    p_type, p_request_id, p_door_id, p_date, p_slot_start, p_profile_id, v_is_customer
  );
end;
$$;

revoke all on function public.tgd_dock_apply_request_slot(text, uuid, text, uuid, date, uuid, time) from public, anon, authenticated;

-- ── 6. Settings / doors RPCs ───────────────────────────────────────────
create or replace function public.tgd_get_dock_schedule_config()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_s record;
begin
  if auth.uid() is null or not public.tgd_current_user_is_active() then
    raise exception 'Active authenticated user required';
  end if;

  select * into v_s from public.tgd_dock_schedule_settings where id = 1;

  return jsonb_build_object(
    'booking_enabled', coalesce(v_s.booking_enabled, false),
    'day_start', to_char(coalesce(v_s.day_start, '08:00'), 'HH24:MI'),
    'day_end', to_char(coalesce(v_s.day_end, '17:00'), 'HH24:MI'),
    'break_start', to_char(v_s.break_start, 'HH24:MI'),
    'break_end', to_char(v_s.break_end, 'HH24:MI'),
    'working_days', to_jsonb(coalesce(v_s.working_days, array[1,2,3,4,5,6])),
    'updated_at', v_s.updated_at,
    'doors', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id, 'code', d.code, 'display_name', d.display_name,
        'slot_minutes', d.slot_minutes,
        'allow_deposit', d.allow_deposit, 'allow_withdrawal', d.allow_withdrawal,
        'is_active', d.is_active, 'sort_order', d.sort_order, 'note', d.note
      ) order by d.sort_order, d.code)
      from public.tgd_dock_doors d
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.tgd_update_dock_schedule_config(
  p_booking_enabled boolean,
  p_day_start time,
  p_day_end time,
  p_break_start time,
  p_break_end time,
  p_working_days integer[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile_id uuid;
begin
  if auth.uid() is null or not public.tgd_current_user_is_active() then
    raise exception 'Active authenticated user required';
  end if;
  if not public.tgd_dock_is_manager_role(public.tgd_current_user_role()) then
    raise exception 'Only admin or warehouse manager can change the dock schedule';
  end if;

  select p.id into v_profile_id from public.tgd_user_profiles p
  where p.auth_user_id = auth.uid() and p.is_active = true limit 1;

  update public.tgd_dock_schedule_settings
  set booking_enabled = coalesce(p_booking_enabled, false),
      day_start = p_day_start,
      day_end = p_day_end,
      break_start = p_break_start,
      break_end = p_break_end,
      working_days = coalesce(p_working_days, array[]::integer[]),
      updated_at = now(),
      updated_by_user_id = v_profile_id
  where id = 1;

  return public.tgd_get_dock_schedule_config();
end;
$$;

create or replace function public.tgd_upsert_dock_door(
  p_id uuid,
  p_code text,
  p_display_name text,
  p_slot_minutes integer,
  p_allow_deposit boolean,
  p_allow_withdrawal boolean,
  p_is_active boolean,
  p_sort_order integer,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile_id uuid;
  v_id uuid;
begin
  if auth.uid() is null or not public.tgd_current_user_is_active() then
    raise exception 'Active authenticated user required';
  end if;
  if not public.tgd_dock_is_manager_role(public.tgd_current_user_role()) then
    raise exception 'Only admin or warehouse manager can change dock doors';
  end if;
  if nullif(btrim(p_code), '') is null or nullif(btrim(p_display_name), '') is null then
    raise exception 'Door code and name are required';
  end if;

  select p.id into v_profile_id from public.tgd_user_profiles p
  where p.auth_user_id = auth.uid() and p.is_active = true limit 1;

  if p_id is null then
    insert into public.tgd_dock_doors (
      code, display_name, slot_minutes, allow_deposit, allow_withdrawal,
      is_active, sort_order, note, updated_by_user_id
    ) values (
      upper(btrim(p_code)), btrim(p_display_name), p_slot_minutes,
      coalesce(p_allow_deposit, true), coalesce(p_allow_withdrawal, true),
      coalesce(p_is_active, true), coalesce(p_sort_order, 0),
      nullif(btrim(p_note), ''), v_profile_id
    )
    returning id into v_id;
  else
    update public.tgd_dock_doors
    set code = upper(btrim(p_code)),
        display_name = btrim(p_display_name),
        slot_minutes = p_slot_minutes,
        allow_deposit = coalesce(p_allow_deposit, true),
        allow_withdrawal = coalesce(p_allow_withdrawal, true),
        is_active = coalesce(p_is_active, true),
        sort_order = coalesce(p_sort_order, 0),
        note = nullif(btrim(p_note), ''),
        updated_at = now(),
        updated_by_user_id = v_profile_id
    where id = p_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Dock door not found';
    end if;
  end if;

  return public.tgd_get_dock_schedule_config();
end;
$$;

-- ── 7. Availability (what the picker shows) ────────────────────────────
-- Never reveals who holds a slot. p_exclude_request_id lets a request being
-- edited see its own slot as free.
create or replace function public.tgd_get_dock_availability(
  p_date date,
  p_type text,
  p_exclude_request_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_s record;
  v_now timestamp := public.tgd_dock_local_now();
  v_working boolean;
begin
  if auth.uid() is null or not public.tgd_current_user_is_active() then
    raise exception 'Active authenticated user required';
  end if;
  if p_type not in ('DEPOSIT', 'WITHDRAWAL') then
    raise exception 'DOCK_INVALID_TYPE';
  end if;

  select * into v_s from public.tgd_dock_schedule_settings where id = 1;
  v_working := p_date is not null and public.tgd_dock_is_working_day(p_date);

  return jsonb_build_object(
    'date', p_date,
    'booking_enabled', coalesce(v_s.booking_enabled, false),
    'working_day', v_working,
    'doors', case when not v_working then '[]'::jsonb else coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id,
        'code', d.code,
        'display_name', d.display_name,
        'slot_minutes', d.slot_minutes,
        'slots', coalesce((
          select jsonb_agg(jsonb_build_object(
            'start', to_char(g.start_time, 'HH24:MI'),
            'end', to_char(g.end_time, 'HH24:MI'),
            'past', (p_date + g.start_time) <= v_now,
            'available', (p_date + g.start_time) > v_now and not exists (
              select 1 from public.tgd_dock_bookings b
              where b.door_id = d.id
                and b.status = 'ACTIVE'
                and b.booking_date = p_date
                and b.start_time < g.end_time
                and b.end_time > g.start_time
                and (
                  p_exclude_request_id is null
                  or coalesce(b.deposit_request_id, b.withdrawal_request_id) is distinct from p_exclude_request_id
                )
            )
          ) order by g.start_time)
          from public.tgd_dock_slot_grid(d.slot_minutes) g
        ), '[]'::jsonb)
      ) order by d.sort_order, d.code)
      from public.tgd_dock_doors d
      where d.is_active
        and ((p_type = 'DEPOSIT' and d.allow_deposit) or (p_type = 'WITHDRAWAL' and d.allow_withdrawal))
    ), '[]'::jsonb) end
  );
end;
$$;

-- ── 8. Staff board + admin actions ─────────────────────────────────────
create or replace function public.tgd_get_dock_board(p_date date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_role text := public.tgd_current_user_role();
  v_scope uuid := public.tgd_current_user_role_customer_scope();
begin
  if auth.uid() is null or not public.tgd_current_user_is_active() then
    raise exception 'Active authenticated user required';
  end if;
  if v_role not in ('admin', 'warehouse_manager', 'warehouse_admin', 'warehouse_staff', 'accounting', 'viewer') then
    raise exception 'Staff role required';
  end if;

  return jsonb_build_object(
    'date', p_date,
    'working_day', public.tgd_dock_is_working_day(p_date),
    'doors', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id, 'code', d.code, 'display_name', d.display_name,
        'slot_minutes', d.slot_minutes, 'is_active', d.is_active,
        'allow_deposit', d.allow_deposit, 'allow_withdrawal', d.allow_withdrawal,
        'slots', coalesce((
          select jsonb_agg(jsonb_build_object(
            'start', to_char(g.start_time, 'HH24:MI'),
            'end', to_char(g.end_time, 'HH24:MI')
          ) order by g.start_time)
          from public.tgd_dock_slot_grid(d.slot_minutes) g
        ), '[]'::jsonb)
      ) order by d.sort_order, d.code)
      from public.tgd_dock_doors d
      where d.is_active
         or exists (select 1 from public.tgd_dock_bookings b
                    where b.door_id = d.id and b.status = 'ACTIVE' and b.booking_date = p_date)
    ), '[]'::jsonb),
    'bookings', coalesce((
      select jsonb_agg(row_to_json(x)::jsonb order by x.start_time)
      from (
        select
          b.id, b.door_id, b.booking_type, b.note,
          to_char(b.start_time, 'HH24:MI') as start_time,
          to_char(b.end_time, 'HH24:MI') as end_time,
          coalesce(b.deposit_request_id, b.withdrawal_request_id) as request_id,
          coalesce(dr.request_no, wr.withdrawal_no) as request_no,
          coalesce(dr.status, wr.status) as request_status,
          coalesce(dr.vehicle_registration, wr.vehicle_registration) as vehicle_registration,
          c.id as customer_id,
          c.name as customer_name
        from public.tgd_dock_bookings b
        left join public.tgd_customer_deposit_requests dr on dr.id = b.deposit_request_id
        left join public.tgd_customer_withdrawal_requests wr on wr.id = b.withdrawal_request_id
        left join public.tgd_customers c on c.id = coalesce(dr.customer_id, wr.customer_id)
        where b.status = 'ACTIVE'
          and b.booking_date = p_date
          and (
            v_scope is null
            or b.booking_type = 'BLOCKED'
            or coalesce(dr.customer_id, wr.customer_id) = v_scope
          )
      ) x
    ), '[]'::jsonb)
  );
end;
$$;

-- Staff move/clear the slot of a request (no working-day / past checks).
create or replace function public.tgd_admin_set_dock_booking(
  p_type text,
  p_request_id uuid,
  p_door_id uuid,
  p_date date,
  p_start time
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile_id uuid;
  v_booking_id uuid;
begin
  if auth.uid() is null or not public.tgd_current_user_is_active() then
    raise exception 'Active authenticated user required';
  end if;
  if not public.tgd_dock_is_manager_role(public.tgd_current_user_role()) then
    raise exception 'Only admin or warehouse manager can move dock bookings';
  end if;

  select p.id into v_profile_id from public.tgd_user_profiles p
  where p.auth_user_id = auth.uid() and p.is_active = true limit 1;

  if p_type = 'DEPOSIT' and not exists (select 1 from public.tgd_customer_deposit_requests where id = p_request_id) then
    raise exception 'Customer deposit request not found';
  end if;
  if p_type = 'WITHDRAWAL' and not exists (select 1 from public.tgd_customer_withdrawal_requests where id = p_request_id) then
    raise exception 'Customer withdrawal request not found';
  end if;

  v_booking_id := public.tgd_assign_dock_booking(
    p_type, p_request_id, p_door_id, p_date, p_start, v_profile_id, false
  );

  return jsonb_build_object('booking_id', v_booking_id);
end;
$$;

create or replace function public.tgd_admin_block_dock_slot(
  p_door_id uuid,
  p_date date,
  p_start time,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile_id uuid;
  v_door record;
  v_end time;
  v_id uuid;
begin
  if auth.uid() is null or not public.tgd_current_user_is_active() then
    raise exception 'Active authenticated user required';
  end if;
  if not public.tgd_dock_is_manager_role(public.tgd_current_user_role()) then
    raise exception 'Only admin or warehouse manager can block dock slots';
  end if;

  select p.id into v_profile_id from public.tgd_user_profiles p
  where p.auth_user_id = auth.uid() and p.is_active = true limit 1;

  select d.* into v_door from public.tgd_dock_doors d where d.id = p_door_id;
  if not found then raise exception 'DOCK_DOOR_UNAVAILABLE'; end if;

  select g.end_time into v_end
  from public.tgd_dock_slot_grid(v_door.slot_minutes) g where g.start_time = p_start;
  if v_end is null then raise exception 'DOCK_SLOT_INVALID'; end if;

  begin
    insert into public.tgd_dock_bookings (
      door_id, booking_date, start_time, end_time, booking_type, note, created_by_user_id
    ) values (
      p_door_id, p_date, p_start, v_end, 'BLOCKED', nullif(btrim(p_note), ''), v_profile_id
    )
    returning id into v_id;
  exception when exclusion_violation then
    raise exception 'DOCK_SLOT_TAKEN';
  end;

  return jsonb_build_object('booking_id', v_id);
end;
$$;

create or replace function public.tgd_admin_release_dock_booking(p_booking_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_profile_id uuid;
begin
  if auth.uid() is null or not public.tgd_current_user_is_active() then
    raise exception 'Active authenticated user required';
  end if;
  if not public.tgd_dock_is_manager_role(public.tgd_current_user_role()) then
    raise exception 'Only admin or warehouse manager can release dock bookings';
  end if;

  select p.id into v_profile_id from public.tgd_user_profiles p
  where p.auth_user_id = auth.uid() and p.is_active = true limit 1;

  update public.tgd_dock_bookings
  set status = 'RELEASED', released_at = now(), released_by_user_id = v_profile_id
  where id = p_booking_id and status = 'ACTIVE';

  return jsonb_build_object('booking_id', p_booking_id, 'released', found);
end;
$$;

-- ── 9. Free the slot when a request is cancelled or rejected ───────────
create or replace function public.tgd_dock_release_on_request_close()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status in ('CANCELLED', 'ADMIN_REJECTED')
     and old.status is distinct from new.status then
    update public.tgd_dock_bookings
    set status = 'RELEASED', released_at = now()
    where status = 'ACTIVE'
      and (
        (tg_table_name = 'tgd_customer_deposit_requests' and deposit_request_id = new.id)
        or (tg_table_name = 'tgd_customer_withdrawal_requests' and withdrawal_request_id = new.id)
      );
  end if;
  return new;
end;
$$;

drop trigger if exists tgd_dock_release_on_deposit_close on public.tgd_customer_deposit_requests;
create trigger tgd_dock_release_on_deposit_close
  after update of status on public.tgd_customer_deposit_requests
  for each row execute function public.tgd_dock_release_on_request_close();

drop trigger if exists tgd_dock_release_on_withdrawal_close on public.tgd_customer_withdrawal_requests;
create trigger tgd_dock_release_on_withdrawal_close
  after update of status on public.tgd_customer_withdrawal_requests
  for each row execute function public.tgd_dock_release_on_request_close();

-- ── 10. Request RPCs: add p_dock_door_id + p_slot_start ────────────────
drop function if exists public.tgd_create_customer_deposit_request(date, text, text, text, uuid, text, text, boolean);
drop function if exists public.tgd_update_customer_deposit_request_draft(uuid, date, text, text, text, text, text, boolean);
drop function if exists public.tgd_create_customer_withdrawal_request(date, text, text, text, text, uuid, text, boolean);
drop function if exists public.tgd_update_customer_withdrawal_request_draft(uuid, date, text, text, text, text, text, boolean);

create or replace function public.tgd_create_customer_deposit_request(
  p_expected_arrival_date date,
  p_contact_name text,
  p_contact_phone text,
  p_note text default null,
  p_customer_id uuid default null,
  p_vehicle_registration text default null,
  p_arrival_time text default null,
  p_requires_r3_document boolean default false,
  p_dock_door_id uuid default null,
  p_slot_start time default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auth_user_id uuid := auth.uid();
  v_profile record;
  v_target_customer_id uuid;
  v_day text := to_char(timezone('utc', now()), 'YYYYMMDD');
  v_seq integer;
  v_request_no text;
  v_request_id uuid;
  v_arrival_time text := nullif(btrim(p_arrival_time), '');
begin
  if v_auth_user_id is null or not public.tgd_current_user_is_active() then
    raise exception 'Active authenticated user required';
  end if;

  select p.id, p.email, p.role, p.customer_id
  into v_profile
  from public.tgd_user_profiles p
  where p.auth_user_id = v_auth_user_id and p.is_active = true
  limit 1;

  if not found then raise exception 'Active profile required'; end if;

  v_target_customer_id := public.tgd_resolve_customer_request_target_id(
    v_profile.role, v_profile.customer_id, p_customer_id
  );

  perform pg_advisory_xact_lock(hashtext('cdr:' || v_target_customer_id::text || ':' || v_day));

  select coalesce(max(nullif(regexp_replace(d.request_no, '^CDR-' || v_day || '-', ''), '')::integer), 0) + 1
  into v_seq
  from public.tgd_customer_deposit_requests d
  where d.request_no like 'CDR-' || v_day || '-%';

  v_request_no := format('CDR-%s-%s', v_day, lpad(v_seq::text, 4, '0'));

  if p_dock_door_id is not null and p_slot_start is not null then
    v_arrival_time := to_char(p_slot_start, 'HH24:MI');
  end if;

  insert into public.tgd_customer_deposit_requests (
    request_no, customer_id, status,
    expected_arrival_date, contact_name, contact_phone, note,
    vehicle_registration, arrival_time, requires_r3_document,
    created_by_user_id, created_by_email, created_by_display_name, created_by_role,
    last_action_by_user_id, last_action_by_email, last_action_at
  ) values (
    v_request_no, v_target_customer_id, 'DRAFT',
    p_expected_arrival_date,
    nullif(btrim(p_contact_name), ''),
    nullif(btrim(p_contact_phone), ''),
    nullif(btrim(p_note), ''),
    nullif(btrim(p_vehicle_registration), ''),
    v_arrival_time,
    coalesce(p_requires_r3_document, false),
    v_profile.id, v_profile.email, null, v_profile.role,
    v_profile.id, v_profile.email, now()
  )
  returning id into v_request_id;

  perform public.tgd_dock_apply_request_slot(
    'DEPOSIT', v_request_id, v_profile.role, v_profile.id,
    p_expected_arrival_date, p_dock_door_id, p_slot_start
  );

  insert into public.tgd_customer_document_timeline_events (
    document_type, document_id, customer_id, action, from_status, to_status,
    actor_user_id, actor_email, actor_role, actor_customer_id, comment
  ) values (
    'CUSTOMER_DEPOSIT_REQUEST', v_request_id, v_target_customer_id,
    'CREATE_DRAFT', null, 'DRAFT',
    v_profile.id, v_profile.email, v_profile.role, v_profile.customer_id, null
  );

  return jsonb_build_object(
    'id', v_request_id, 'request_no', v_request_no,
    'customer_id', v_target_customer_id, 'status', 'DRAFT', 'action', 'CREATE_DRAFT'
  );
end;
$$;

create or replace function public.tgd_update_customer_deposit_request_draft(
  p_request_id uuid,
  p_expected_arrival_date date,
  p_contact_name text,
  p_contact_phone text,
  p_note text default null,
  p_vehicle_registration text default null,
  p_arrival_time text default null,
  p_requires_r3_document boolean default false,
  p_dock_door_id uuid default null,
  p_slot_start time default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auth_user_id uuid := auth.uid();
  v_profile record;
  v_document record;
  v_arrival_time text := nullif(btrim(p_arrival_time), '');
begin
  if v_auth_user_id is null or not public.tgd_current_user_is_active() then
    raise exception 'Active authenticated user required';
  end if;

  select p.id, p.email, p.role, p.customer_id
  into v_profile
  from public.tgd_user_profiles p
  where p.auth_user_id = v_auth_user_id and p.is_active = true
  limit 1;

  if not found then raise exception 'Active profile required'; end if;

  perform public.tgd_assert_customer_request_actor(v_profile.role, v_profile.customer_id);

  select d.id, d.customer_id, d.status
  into v_document
  from public.tgd_customer_deposit_requests d
  where d.id = p_request_id
  for update;

  if not found then raise exception 'Customer deposit request not found'; end if;

  perform public.tgd_assert_customer_request_document_scope(
    v_profile.role, v_profile.customer_id, v_document.customer_id
  );

  if v_document.status <> 'DRAFT' then
    raise exception 'Deposit request must be DRAFT before update';
  end if;

  if p_dock_door_id is not null and p_slot_start is not null then
    v_arrival_time := to_char(p_slot_start, 'HH24:MI');
  end if;

  update public.tgd_customer_deposit_requests
  set expected_arrival_date = p_expected_arrival_date,
      contact_name = nullif(btrim(p_contact_name), ''),
      contact_phone = nullif(btrim(p_contact_phone), ''),
      note = nullif(btrim(p_note), ''),
      vehicle_registration = nullif(btrim(p_vehicle_registration), ''),
      arrival_time = v_arrival_time,
      requires_r3_document = coalesce(p_requires_r3_document, false),
      last_action_by_user_id = v_profile.id,
      last_action_by_email = v_profile.email,
      last_action_at = now()
  where id = v_document.id;

  perform public.tgd_dock_apply_request_slot(
    'DEPOSIT', v_document.id, v_profile.role, v_profile.id,
    p_expected_arrival_date, p_dock_door_id, p_slot_start
  );

  insert into public.tgd_customer_document_timeline_events (
    document_type, document_id, customer_id, action, from_status, to_status,
    actor_user_id, actor_email, actor_role, actor_customer_id, comment
  ) values (
    'CUSTOMER_DEPOSIT_REQUEST', v_document.id, v_document.customer_id,
    'UPDATE_DRAFT', v_document.status, v_document.status,
    v_profile.id, v_profile.email, v_profile.role, v_profile.customer_id, null
  );

  return jsonb_build_object(
    'id', v_document.id,
    'customer_id', v_document.customer_id,
    'status', v_document.status,
    'action', 'UPDATE_DRAFT'
  );
end;
$$;

create or replace function public.tgd_create_customer_withdrawal_request(
  p_requested_dispatch_date date,
  p_delivery_type text,
  p_pickup_contact text,
  p_destination text,
  p_note text default null,
  p_customer_id uuid default null,
  p_vehicle_registration text default null,
  p_requires_r3_document boolean default false,
  p_dock_door_id uuid default null,
  p_slot_start time default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auth_user_id uuid := auth.uid();
  v_profile record;
  v_target_customer_id uuid;
  v_day text := to_char(timezone('utc', now()), 'YYYYMMDD');
  v_seq integer;
  v_withdrawal_no text;
  v_request_id uuid;
begin
  if v_auth_user_id is null or not public.tgd_current_user_is_active() then
    raise exception 'Active authenticated user required';
  end if;

  select p.id, p.email, p.role, p.customer_id
  into v_profile
  from public.tgd_user_profiles p
  where p.auth_user_id = v_auth_user_id
    and p.is_active = true
  limit 1;

  if not found then
    raise exception 'Active profile required';
  end if;

  v_target_customer_id := public.tgd_resolve_customer_request_target_id(
    v_profile.role, v_profile.customer_id, p_customer_id
  );

  perform pg_advisory_xact_lock(hashtext('cwr:' || v_target_customer_id::text || ':' || v_day));

  select coalesce(max(
    nullif(regexp_replace(w.withdrawal_no, '^CWR-' || v_day || '-', ''), '')::integer
  ), 0) + 1
  into v_seq
  from public.tgd_customer_withdrawal_requests w
  where w.withdrawal_no like 'CWR-' || v_day || '-%';

  v_withdrawal_no := format('CWR-%s-%s', v_day, lpad(v_seq::text, 4, '0'));

  insert into public.tgd_customer_withdrawal_requests (
    withdrawal_no, customer_id, status,
    requested_dispatch_date, delivery_type, pickup_contact, destination, note,
    vehicle_registration, requires_r3_document,
    created_by_user_id, created_by_email, created_by_display_name, created_by_role,
    last_action_by_user_id, last_action_by_email, last_action_at
  ) values (
    v_withdrawal_no, v_target_customer_id, 'WITHDRAWAL_DRAFT',
    p_requested_dispatch_date, nullif(btrim(p_delivery_type), ''),
    nullif(btrim(p_pickup_contact), ''), nullif(btrim(p_destination), ''),
    nullif(btrim(p_note), ''),
    nullif(btrim(p_vehicle_registration), ''),
    coalesce(p_requires_r3_document, false),
    v_profile.id, v_profile.email, null, v_profile.role,
    v_profile.id, v_profile.email, now()
  )
  returning id into v_request_id;

  perform public.tgd_dock_apply_request_slot(
    'WITHDRAWAL', v_request_id, v_profile.role, v_profile.id,
    p_requested_dispatch_date, p_dock_door_id, p_slot_start
  );

  insert into public.tgd_customer_document_timeline_events (
    document_type, document_id, customer_id, action, from_status, to_status,
    actor_user_id, actor_email, actor_role, actor_customer_id, comment
  ) values (
    'CUSTOMER_WITHDRAWAL_REQUEST', v_request_id, v_target_customer_id,
    'CREATE_DRAFT', null, 'WITHDRAWAL_DRAFT',
    v_profile.id, v_profile.email, v_profile.role, v_profile.customer_id,
    null
  );

  return jsonb_build_object(
    'id', v_request_id,
    'withdrawal_no', v_withdrawal_no,
    'customer_id', v_target_customer_id,
    'status', 'WITHDRAWAL_DRAFT',
    'action', 'CREATE_DRAFT'
  );
end;
$$;

create or replace function public.tgd_update_customer_withdrawal_request_draft(
  p_request_id uuid,
  p_requested_dispatch_date date,
  p_delivery_type text,
  p_pickup_contact text,
  p_destination text,
  p_note text default null,
  p_vehicle_registration text default null,
  p_requires_r3_document boolean default false,
  p_dock_door_id uuid default null,
  p_slot_start time default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_auth_user_id uuid := auth.uid();
  v_profile record;
  v_document record;
begin
  if v_auth_user_id is null or not public.tgd_current_user_is_active() then
    raise exception 'Active authenticated user required';
  end if;

  select p.id, p.email, p.role, p.customer_id
  into v_profile
  from public.tgd_user_profiles p
  where p.auth_user_id = v_auth_user_id
    and p.is_active = true
  limit 1;

  if not found then
    raise exception 'Active profile required';
  end if;

  perform public.tgd_assert_customer_request_actor(v_profile.role, v_profile.customer_id);

  select w.id, w.customer_id, w.status, w.withdrawal_no
  into v_document
  from public.tgd_customer_withdrawal_requests w
  where w.id = p_request_id
  for update;

  if not found then
    raise exception 'Customer withdrawal request not found';
  end if;

  perform public.tgd_assert_customer_request_document_scope(
    v_profile.role, v_profile.customer_id, v_document.customer_id
  );

  if v_document.status <> 'WITHDRAWAL_DRAFT' then
    raise exception 'Withdrawal request must be WITHDRAWAL_DRAFT before update';
  end if;

  update public.tgd_customer_withdrawal_requests
  set requested_dispatch_date = p_requested_dispatch_date,
      delivery_type = nullif(btrim(p_delivery_type), ''),
      pickup_contact = nullif(btrim(p_pickup_contact), ''),
      destination = nullif(btrim(p_destination), ''),
      note = nullif(btrim(p_note), ''),
      vehicle_registration = nullif(btrim(p_vehicle_registration), ''),
      requires_r3_document = coalesce(p_requires_r3_document, false),
      last_action_by_user_id = v_profile.id,
      last_action_by_email = v_profile.email,
      last_action_at = now()
  where id = v_document.id;

  perform public.tgd_dock_apply_request_slot(
    'WITHDRAWAL', v_document.id, v_profile.role, v_profile.id,
    p_requested_dispatch_date, p_dock_door_id, p_slot_start
  );

  insert into public.tgd_customer_document_timeline_events (
    document_type, document_id, customer_id, action, from_status, to_status,
    actor_user_id, actor_email, actor_role, actor_customer_id, comment
  ) values (
    'CUSTOMER_WITHDRAWAL_REQUEST', v_document.id, v_document.customer_id,
    'UPDATE_DRAFT', v_document.status, v_document.status,
    v_profile.id, v_profile.email, v_profile.role, v_profile.customer_id,
    null
  );

  return jsonb_build_object(
    'id', v_document.id,
    'withdrawal_no', v_document.withdrawal_no,
    'customer_id', v_document.customer_id,
    'status', v_document.status,
    'action', 'UPDATE_DRAFT'
  );
end;
$$;

-- ── 11. Grants ──────────────────────────────────────────────────────────
revoke all on function public.tgd_create_customer_deposit_request(date, text, text, text, uuid, text, text, boolean, uuid, time) from public, anon;
grant execute on function public.tgd_create_customer_deposit_request(date, text, text, text, uuid, text, text, boolean, uuid, time) to authenticated;
revoke all on function public.tgd_update_customer_deposit_request_draft(uuid, date, text, text, text, text, text, boolean, uuid, time) from public, anon;
grant execute on function public.tgd_update_customer_deposit_request_draft(uuid, date, text, text, text, text, text, boolean, uuid, time) to authenticated;
revoke all on function public.tgd_create_customer_withdrawal_request(date, text, text, text, text, uuid, text, boolean, uuid, time) from public, anon;
grant execute on function public.tgd_create_customer_withdrawal_request(date, text, text, text, text, uuid, text, boolean, uuid, time) to authenticated;
revoke all on function public.tgd_update_customer_withdrawal_request_draft(uuid, date, text, text, text, text, text, boolean, uuid, time) from public, anon;
grant execute on function public.tgd_update_customer_withdrawal_request_draft(uuid, date, text, text, text, text, text, boolean, uuid, time) to authenticated;

revoke all on function public.tgd_get_dock_schedule_config() from public, anon;
grant execute on function public.tgd_get_dock_schedule_config() to authenticated;
revoke all on function public.tgd_update_dock_schedule_config(boolean, time, time, time, time, integer[]) from public, anon;
grant execute on function public.tgd_update_dock_schedule_config(boolean, time, time, time, time, integer[]) to authenticated;
revoke all on function public.tgd_upsert_dock_door(uuid, text, text, integer, boolean, boolean, boolean, integer, text) from public, anon;
grant execute on function public.tgd_upsert_dock_door(uuid, text, text, integer, boolean, boolean, boolean, integer, text) to authenticated;
revoke all on function public.tgd_get_dock_availability(date, text, uuid) from public, anon;
grant execute on function public.tgd_get_dock_availability(date, text, uuid) to authenticated;
revoke all on function public.tgd_get_dock_board(date) from public, anon;
grant execute on function public.tgd_get_dock_board(date) to authenticated;
revoke all on function public.tgd_admin_set_dock_booking(text, uuid, uuid, date, time) from public, anon;
grant execute on function public.tgd_admin_set_dock_booking(text, uuid, uuid, date, time) to authenticated;
revoke all on function public.tgd_admin_block_dock_slot(uuid, date, time, text) from public, anon;
grant execute on function public.tgd_admin_block_dock_slot(uuid, date, time, text) to authenticated;
revoke all on function public.tgd_admin_release_dock_booking(uuid) from public, anon;
grant execute on function public.tgd_admin_release_dock_booking(uuid) to authenticated;

grant select on public.tgd_dock_schedule_settings to authenticated;
grant select on public.tgd_dock_doors to authenticated;
grant select on public.tgd_dock_bookings to authenticated;

notify pgrst, 'reload schema';

commit;
