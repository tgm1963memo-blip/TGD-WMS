-- Stock count (handheld "นับสต็อก"): tracking-code search + guest invite links.
--
-- 1. Search pallets by tracking code (full or a fragment such as the last
--    digits) across a room, so a counter can find which row a pallet is on
--    and spot pallets sitting on the wrong row.
-- 2. Staff can share a link for one count session, limited to a room (and
--    optionally one side). Whoever opens it types a name and counts without
--    logging in. Every line they save records that name.
--
-- Guest access model: the link token (128-bit random) identifies the
-- invite; joining returns a per-device guest key (also 128-bit random).
-- Every guest RPC needs both, re-checks that the invite is not revoked or
-- expired and that the session is still OPEN, and only touches locations
-- inside the invite's room/side. The invite and guest tables have RLS on
-- with no policies: they are reachable only through these functions.
--
-- The pallet query and the row save move into internal *_core functions
-- (not executable by API roles) so staff and guests run the same logic.
-- tgd_get_location_count_expected / tgd_record_location_count_row keep
-- their signatures and behaviour.

begin;

-- ── Who counted: guest name on count lines ─────────────────────────────

create table if not exists public.tgd_location_count_invites (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.tgd_location_count_sessions(id) on delete cascade,
  token text not null unique default replace(gen_random_uuid()::text, '-', ''),
  room text not null,
  side text,
  expires_at timestamptz,
  created_by_profile_id uuid references public.tgd_user_profiles(id),
  created_by_email text,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by_email text,
  constraint tgd_location_count_invites_side_check check (side is null or side in ('L', 'R', 'A'))
);

create table if not exists public.tgd_location_count_guests (
  id uuid primary key default gen_random_uuid(),
  invite_id uuid not null references public.tgd_location_count_invites(id) on delete cascade,
  display_name text not null,
  team text,
  guest_key text not null unique default replace(gen_random_uuid()::text, '-', ''),
  joined_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  last_location_code text,
  constraint tgd_location_count_guests_name_check check (length(btrim(display_name)) between 1 and 60)
);

create index if not exists tgd_location_count_invites_session_idx on public.tgd_location_count_invites (session_id);
create index if not exists tgd_location_count_guests_invite_idx on public.tgd_location_count_guests (invite_id);

alter table public.tgd_location_count_invites enable row level security;
alter table public.tgd_location_count_guests enable row level security;
revoke all on public.tgd_location_count_invites from public, anon, authenticated;
revoke all on public.tgd_location_count_guests from public, anon, authenticated;

alter table public.tgd_location_count_lines
  add column if not exists counted_by_guest_id uuid references public.tgd_location_count_guests(id) on delete set null,
  add column if not exists counted_by_name text;

-- ── Helpers ────────────────────────────────────────────────────────────

-- Location codes are <room>-<side>-<row> (see parseLocationCode in
-- src/utils/locationCodeUtils.js). A null room means "anywhere".
create or replace function public.tgd_location_code_in_scope(p_code text, p_room text, p_side text)
returns boolean
language sql immutable
set search_path = public
as $$
  select p_room is null or coalesce(
    substring(p_code from '^(.+)-[LRAlra]-[0-9]+$') = p_room
    and (p_side is null or upper(substring(p_code from '^.+-([LRAlra])-[0-9]+$')) = upper(p_side)),
    false);
$$;

-- Pallets still holding stock: allocations minus effective picks. Same
-- rules as the original tgd_get_location_count_expected. p_location_id
-- null = every location; p_tracking_query filters tracking codes by
-- case-insensitive substring.
create or replace function public.tgd_location_count_pallets(
  p_location_id uuid, p_scope uuid, p_tracking_query text default null
)
returns table (
  allocation_id uuid, deposit_line_id uuid, location_id uuid, customer_id uuid, customer_name text,
  pallet_no integer, tracking_code text, customer_product_code text, product_name text, lot_no text,
  exp_date date, kg_per_box numeric, expected_boxes numeric, expected_weight numeric
)
language sql stable security definer
set search_path = public
as $$
  with pallets as (
    select
      a.id as allocation_id,
      a.line_id as deposit_line_id,
      a.location_id,
      dr.customer_id,
      coalesce(c.customer_name, c.name, c.customer_code) as customer_name,
      a.pallet_no,
      dl.tracking_code,
      dl.customer_product_code,
      dl.product_name,
      dl.lot_no,
      dl.exp_date,
      case when a.boxes is not null then greatest(a.boxes - coalesce(p.picked_boxes, 0), 0) end as remaining_boxes,
      case when a.weight is not null then greatest(a.weight - coalesce(p.picked_weight, 0), 0) end as remaining_weight,
      case
        when coalesce(dl.actual_boxes, dl.expected_boxes, 0) > 0
          then coalesce(dl.actual_weight, dl.expected_weight, 0) / coalesce(dl.actual_boxes, dl.expected_boxes)
        else dl.weight_per_box
      end as kg_per_box
    from public.tgd_customer_deposit_line_locations a
    join public.tgd_customer_deposit_request_lines dl on dl.id = a.line_id
    join public.tgd_customer_deposit_requests dr on dr.id = dl.deposit_request_id
    left join public.tgd_customers c on c.id = dr.customer_id
    left join public.tgd_deposit_line_location_picked p on p.allocation_id = a.id
    where (p_location_id is null or a.location_id = p_location_id)
      and dr.status in ('RECEIVED_CONFIRMED', 'CUSTOMER_NOTIFIED')
      and (p_scope is null or dr.customer_id = p_scope)
      and (
        nullif(btrim(p_tracking_query), '') is null
        or position(upper(btrim(p_tracking_query)) in upper(coalesce(dl.tracking_code, ''))) > 0
      )
  )
  select
    allocation_id, deposit_line_id, location_id, customer_id, customer_name,
    pallet_no::integer, tracking_code, customer_product_code, product_name, lot_no, exp_date,
    round(coalesce(kg_per_box, 0)::numeric, 4),
    remaining_boxes,
    round(coalesce(remaining_weight, coalesce(remaining_boxes, 0) * coalesce(kg_per_box, 0))::numeric, 2)
  from pallets
  where (remaining_boxes is not null and remaining_boxes > 0)
     or (remaining_boxes is null and coalesce(remaining_weight, 1) > 0);
$$;

create or replace function public.tgd_location_count_expected_core(p_location_id uuid, p_scope uuid)
returns jsonb
language sql stable security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'allocation_id', allocation_id,
      'deposit_line_id', deposit_line_id,
      'customer_id', customer_id,
      'customer_name', customer_name,
      'pallet_no', pallet_no,
      'tracking_code', tracking_code,
      'customer_product_code', customer_product_code,
      'product_name', product_name,
      'lot_no', lot_no,
      'exp_date', exp_date,
      'kg_per_box', kg_per_box,
      'expected_boxes', expected_boxes,
      'expected_weight', expected_weight
    ) order by pallet_no, tracking_code), '[]'::jsonb)
  from public.tgd_location_count_pallets(p_location_id, p_scope, null);
$$;

-- Search for the handheld. Needs at least 3 characters; at most 30 hits.
-- p_session_id marks whether each hit's row is already counted.
create or replace function public.tgd_location_count_search_core(
  p_session_id uuid, p_query text, p_room text, p_side text, p_scope uuid
)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_query text := btrim(coalesce(p_query, ''));
  v_result jsonb;
begin
  if length(v_query) < 3 then
    return '[]'::jsonb;
  end if;

  select coalesce(jsonb_agg(hit order by hit ->> 'location_code', (hit ->> 'pallet_no')::integer), '[]'::jsonb)
  into v_result
  from (
    select jsonb_build_object(
      'allocation_id', p.allocation_id,
      'location_id', p.location_id,
      'location_code', coalesce(l.location_code, l.code),
      'location_display_name', l.display_name,
      'pallet_no', p.pallet_no,
      'tracking_code', p.tracking_code,
      'customer_product_code', p.customer_product_code,
      'product_name', p.product_name,
      'lot_no', p.lot_no,
      'customer_name', p.customer_name,
      'expected_boxes', p.expected_boxes,
      'expected_weight', p.expected_weight,
      'row_counted', exists (
        select 1 from public.tgd_location_count_lines cl
        where cl.session_id = p_session_id and cl.location_id = p.location_id
      )
    ) as hit
    from public.tgd_location_count_pallets(null, p_scope, v_query) p
    join public.tgd_locations l on l.id = p.location_id
    where public.tgd_location_code_in_scope(coalesce(l.location_code, l.code), p_room, p_side)
    order by coalesce(l.location_code, l.code), p.pallet_no
    limit 30
  ) hits;

  return v_result;
end;
$$;

-- One location's count; see the original tgd_record_location_count_row
-- (20261007110000) for the rules. Adds who counted (profile or guest name).
create or replace function public.tgd_location_count_record_core(
  p_session_id uuid, p_location_id uuid, p_results jsonb,
  p_profile_id uuid, p_email text, p_scope uuid,
  p_guest_id uuid default null, p_name text default null
) returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_status text;
  v_location_code text;
  v_expected jsonb;
  v_count integer;
begin
  select status into v_status from public.tgd_location_count_sessions where id = p_session_id for update;
  if not found then raise exception 'ไม่พบรอบนับ'; end if;
  if v_status <> 'OPEN' then raise exception 'รอบนับนี้ปิดแล้ว'; end if;

  select coalesce(code, location_code) into v_location_code from public.tgd_locations where id = p_location_id;
  if not found then raise exception 'ไม่พบ Location'; end if;
  if jsonb_typeof(coalesce(p_results, '[]'::jsonb)) <> 'array' then raise exception 'ข้อมูลการนับไม่ถูกต้อง'; end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) r
    where coalesce((r ->> 'counted_boxes')::numeric, 0) < 0 or coalesce((r ->> 'counted_weight')::numeric, 0) < 0
  ) then raise exception 'จำนวนที่นับต้องไม่ติดลบ'; end if;

  v_expected := public.tgd_location_count_expected_core(p_location_id, p_scope);

  -- A customer-scoped counter only replaces lines of their own customer.
  delete from public.tgd_location_count_lines
    where session_id = p_session_id and location_id = p_location_id
      and (p_scope is null or customer_id = p_scope or customer_id is null);

  insert into public.tgd_location_count_lines (
    session_id, location_id, location_code, allocation_id, deposit_line_id, customer_id, pallet_no,
    tracking_code, customer_product_code, product_name, lot_no,
    expected_boxes, expected_weight, counted_boxes, counted_weight, result, note,
    counted_by_profile_id, counted_by_email, counted_by_guest_id, counted_by_name
  )
  select
    p_session_id, p_location_id, v_location_code,
    (e ->> 'allocation_id')::uuid, (e ->> 'deposit_line_id')::uuid, (e ->> 'customer_id')::uuid,
    (e ->> 'pallet_no')::integer, e ->> 'tracking_code', e ->> 'customer_product_code',
    e ->> 'product_name', e ->> 'lot_no',
    (e ->> 'expected_boxes')::numeric, (e ->> 'expected_weight')::numeric,
    coalesce((r ->> 'counted_boxes')::numeric, 0),
    coalesce((r ->> 'counted_weight')::numeric, 0),
    case
      when r is null or coalesce((r ->> 'counted_boxes')::numeric, 0) = 0 and coalesce((r ->> 'counted_weight')::numeric, 0) = 0 then 'MISSING'
      when (e ->> 'expected_boxes') is not null and (r ->> 'counted_boxes')::numeric < (e ->> 'expected_boxes')::numeric then 'SHORT'
      when (e ->> 'expected_boxes') is not null and (r ->> 'counted_boxes')::numeric > (e ->> 'expected_boxes')::numeric then 'OVER'
      when (e ->> 'expected_boxes') is null and coalesce((r ->> 'counted_weight')::numeric, 0) < (e ->> 'expected_weight')::numeric - 0.01 then 'SHORT'
      when (e ->> 'expected_boxes') is null and coalesce((r ->> 'counted_weight')::numeric, 0) > (e ->> 'expected_weight')::numeric + 0.01 then 'OVER'
      else 'MATCH'
    end,
    nullif(trim(r ->> 'note'), ''),
    p_profile_id, p_email, p_guest_id, p_name
  from jsonb_array_elements(v_expected) e
  left join lateral (
    select x as r from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) x
    where x ->> 'allocation_id' = e ->> 'allocation_id' limit 1
  ) rr on true;

  -- Pallets found on the location that the system doesn't expect there.
  insert into public.tgd_location_count_lines (
    session_id, location_id, location_code, deposit_line_id, customer_id,
    tracking_code, customer_product_code, product_name, lot_no,
    expected_boxes, expected_weight, counted_boxes, counted_weight, result, note,
    counted_by_profile_id, counted_by_email, counted_by_guest_id, counted_by_name
  )
  select
    p_session_id, p_location_id, v_location_code, dl.id, dr.customer_id,
    coalesce(dl.tracking_code, nullif(trim(r ->> 'tracking_code'), '')),
    coalesce(dl.customer_product_code, nullif(trim(r ->> 'customer_product_code'), '')),
    coalesce(dl.product_name, nullif(trim(r ->> 'product_name'), '')),
    coalesce(dl.lot_no, nullif(trim(r ->> 'lot_no'), '')),
    0, 0,
    coalesce((r ->> 'counted_boxes')::numeric, 0),
    coalesce((r ->> 'counted_weight')::numeric, 0),
    'UNEXPECTED',
    nullif(trim(r ->> 'note'), ''),
    p_profile_id, p_email, p_guest_id, p_name
  from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) r
  left join lateral (
    -- A tracking code can repeat across deposit lines; take one.
    select d.* from public.tgd_customer_deposit_request_lines d
    where nullif(trim(r ->> 'tracking_code'), '') is not null and d.tracking_code = trim(r ->> 'tracking_code')
    limit 1
  ) dl on true
  left join public.tgd_customer_deposit_requests dr on dr.id = dl.deposit_request_id
  where nullif(r ->> 'allocation_id', '') is null
    and (coalesce((r ->> 'counted_boxes')::numeric, 0) > 0 or coalesce((r ->> 'counted_weight')::numeric, 0) > 0)
    and (p_scope is null or dr.customer_id is null or dr.customer_id = p_scope);

  select count(*) into v_count from public.tgd_location_count_lines
    where session_id = p_session_id and location_id = p_location_id;
  return jsonb_build_object('session_id', p_session_id, 'location_id', p_location_id, 'lines', v_count);
end;
$$;

-- ── Staff RPCs (same signatures as before) ─────────────────────────────

create or replace function public.tgd_get_location_count_expected(p_location_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
begin
  perform public.tgd_location_count_assert_staff();
  return public.tgd_location_count_expected_core(p_location_id, public.tgd_current_user_role_customer_scope());
end;
$$;

create or replace function public.tgd_record_location_count_row(
  p_session_id uuid, p_location_id uuid, p_results jsonb, p_actor_profile_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_email text;
begin
  perform public.tgd_location_count_assert_staff();
  select email into v_email from public.tgd_user_profiles where id = p_actor_profile_id;
  return public.tgd_location_count_record_core(
    p_session_id, p_location_id, p_results, p_actor_profile_id,
    coalesce(v_email, auth.jwt() ->> 'email'), public.tgd_current_user_role_customer_scope()
  );
end;
$$;

create or replace function public.tgd_location_count_search_tracking(
  p_session_id uuid, p_query text, p_room text default null, p_side text default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
begin
  perform public.tgd_location_count_assert_staff();
  return public.tgd_location_count_search_core(
    p_session_id, p_query, nullif(btrim(p_room), ''), nullif(btrim(p_side), ''),
    public.tgd_current_user_role_customer_scope()
  );
end;
$$;

-- ── Staff: manage invite links ─────────────────────────────────────────

create or replace function public.tgd_location_count_invite_json(p_invite public.tgd_location_count_invites)
returns jsonb
language sql stable security definer set search_path = public
as $$
  select to_jsonb(p_invite) || jsonb_build_object(
    'active', p_invite.revoked_at is null
      and (p_invite.expires_at is null or p_invite.expires_at > now())
      and exists (select 1 from public.tgd_location_count_sessions s where s.id = p_invite.session_id and s.status = 'OPEN'),
    'guests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', g.id,
        'display_name', g.display_name,
        'team', g.team,
        'joined_at', g.joined_at,
        'last_seen_at', g.last_seen_at,
        'last_location_code', g.last_location_code,
        'rows_counted', (select count(distinct cl.location_id) from public.tgd_location_count_lines cl where cl.counted_by_guest_id = g.id)
      ) order by g.joined_at)
      from public.tgd_location_count_guests g where g.invite_id = p_invite.id
    ), '[]'::jsonb)
  );
$$;

create or replace function public.tgd_create_location_count_invite(
  p_session_id uuid, p_room text, p_side text default null, p_expires_hours integer default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_room text := nullif(btrim(p_room), '');
  v_side text := upper(nullif(btrim(p_side), ''));
  v_profile record;
  v_invite public.tgd_location_count_invites;
begin
  perform public.tgd_location_count_assert_staff();
  if public.tgd_current_user_role_customer_scope() is not null then
    raise exception 'ผู้ใช้ที่จำกัดเฉพาะลูกค้า สร้างลิงก์ชวนนับไม่ได้';
  end if;
  if v_room is null then raise exception 'กรุณาเลือกห้อง'; end if;
  if p_expires_hours is not null and (p_expires_hours < 1 or p_expires_hours > 72) then
    raise exception 'อายุลิงก์ต้องอยู่ระหว่าง 1-72 ชั่วโมง';
  end if;
  if not exists (select 1 from public.tgd_location_count_sessions where id = p_session_id and status = 'OPEN') then
    raise exception 'รอบนับนี้ปิดแล้ว';
  end if;
  if not exists (
    select 1 from public.tgd_locations l
    where public.tgd_location_code_in_scope(coalesce(l.location_code, l.code), v_room, v_side)
  ) then
    raise exception 'ไม่พบ Location ในห้อง/ฝั่งที่เลือก';
  end if;

  select p.id, p.email into v_profile
  from public.tgd_user_profiles p where p.auth_user_id = auth.uid() limit 1;

  insert into public.tgd_location_count_invites (session_id, room, side, expires_at, created_by_profile_id, created_by_email)
  values (
    p_session_id, v_room, v_side,
    case when p_expires_hours is not null then now() + make_interval(hours => p_expires_hours) end,
    v_profile.id, coalesce(v_profile.email, auth.jwt() ->> 'email')
  )
  returning * into v_invite;

  return public.tgd_location_count_invite_json(v_invite);
end;
$$;

create or replace function public.tgd_list_location_count_invites(p_session_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
begin
  perform public.tgd_location_count_assert_staff();
  if public.tgd_current_user_role_customer_scope() is not null then
    return '[]'::jsonb;
  end if;
  return coalesce((
    select jsonb_agg(public.tgd_location_count_invite_json(i) order by i.created_at desc)
    from public.tgd_location_count_invites i where i.session_id = p_session_id
  ), '[]'::jsonb);
end;
$$;

create or replace function public.tgd_revoke_location_count_invite(p_invite_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_invite public.tgd_location_count_invites;
begin
  perform public.tgd_location_count_assert_staff();
  if public.tgd_current_user_role_customer_scope() is not null then
    raise exception 'ไม่มีสิทธิ์ปิดลิงก์ชวนนับ';
  end if;
  update public.tgd_location_count_invites
    set revoked_at = coalesce(revoked_at, now()),
        revoked_by_email = coalesce(revoked_by_email, auth.jwt() ->> 'email')
    where id = p_invite_id
    returning * into v_invite;
  if not found then raise exception 'ไม่พบลิงก์'; end if;
  return public.tgd_location_count_invite_json(v_invite);
end;
$$;

-- ── Guest RPCs (no login) ──────────────────────────────────────────────

-- Why an invite can't be used, or null when it can.
create or replace function public.tgd_location_count_invite_problem(p_invite public.tgd_location_count_invites)
returns text
language sql stable security definer set search_path = public
as $$
  select case
    when p_invite.id is null then 'ไม่พบลิงก์นี้ หรือลิงก์ไม่ถูกต้อง'
    when p_invite.revoked_at is not null then 'ลิงก์นี้ถูกปิดแล้ว'
    when p_invite.expires_at is not null and p_invite.expires_at <= now() then 'ลิงก์นี้หมดอายุแล้ว'
    when not exists (select 1 from public.tgd_location_count_sessions s where s.id = p_invite.session_id and s.status = 'OPEN')
      then 'รอบนับนี้ปิดแล้ว'
  end;
$$;

create or replace function public.tgd_location_count_resolve_guest(p_token text, p_guest_key text)
returns public.tgd_location_count_guests
language plpgsql security definer set search_path = public
as $$
declare
  v_invite public.tgd_location_count_invites;
  v_guest public.tgd_location_count_guests;
  v_problem text;
begin
  select * into v_invite from public.tgd_location_count_invites where token = btrim(coalesce(p_token, ''));
  v_problem := public.tgd_location_count_invite_problem(v_invite);
  if v_problem is not null then raise exception '%', v_problem; end if;

  select * into v_guest from public.tgd_location_count_guests
    where invite_id = v_invite.id and guest_key = btrim(coalesce(p_guest_key, ''));
  if not found then raise exception 'กรุณาใส่ชื่อเพื่อเข้าร่วมใหม่'; end if;

  update public.tgd_location_count_guests set last_seen_at = now() where id = v_guest.id;
  return v_guest;
end;
$$;

create or replace function public.tgd_guest_count_invite_info(p_token text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_invite public.tgd_location_count_invites;
  v_problem text;
begin
  select * into v_invite from public.tgd_location_count_invites where token = btrim(coalesce(p_token, ''));
  v_problem := public.tgd_location_count_invite_problem(v_invite);
  if v_problem is not null then
    return jsonb_build_object('valid', false, 'reason', v_problem);
  end if;
  return jsonb_build_object(
    'valid', true,
    'count_no', (select count_no from public.tgd_location_count_sessions where id = v_invite.session_id),
    'room', v_invite.room,
    'side', v_invite.side,
    'expires_at', v_invite.expires_at,
    'invited_by', split_part(coalesce(v_invite.created_by_email, ''), '@', 1),
    'location_count', (
      select count(*) from public.tgd_locations l
      where public.tgd_location_code_in_scope(coalesce(l.location_code, l.code), v_invite.room, v_invite.side)
    )
  );
end;
$$;

create or replace function public.tgd_guest_count_join(p_token text, p_name text, p_team text default null)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_invite public.tgd_location_count_invites;
  v_problem text;
  v_name text := btrim(coalesce(p_name, ''));
  v_team text := nullif(btrim(coalesce(p_team, '')), '');
  v_guest public.tgd_location_count_guests;
begin
  select * into v_invite from public.tgd_location_count_invites where token = btrim(coalesce(p_token, '')) for update;
  v_problem := public.tgd_location_count_invite_problem(v_invite);
  if v_problem is not null then raise exception '%', v_problem; end if;
  if length(v_name) < 1 or length(v_name) > 60 then raise exception 'กรุณาใส่ชื่อ (ไม่เกิน 60 ตัวอักษร)'; end if;
  if v_team is not null and length(v_team) > 80 then raise exception 'ชื่อหน่วยงานยาวเกินไป'; end if;
  if (select count(*) from public.tgd_location_count_guests where invite_id = v_invite.id) >= 50 then
    raise exception 'ลิงก์นี้มีคนเข้าร่วมครบจำนวนแล้ว';
  end if;

  insert into public.tgd_location_count_guests (invite_id, display_name, team)
  values (v_invite.id, v_name, v_team)
  returning * into v_guest;

  return jsonb_build_object('guest_id', v_guest.id, 'guest_key', v_guest.guest_key, 'display_name', v_guest.display_name);
end;
$$;

-- Everything the guest's home screen needs: session, scope, the rows in
-- scope and what has been counted on them so far.
create or replace function public.tgd_guest_count_context(p_token text, p_guest_key text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_guest public.tgd_location_count_guests;
  v_invite public.tgd_location_count_invites;
begin
  v_guest := public.tgd_location_count_resolve_guest(p_token, p_guest_key);
  select * into v_invite from public.tgd_location_count_invites where id = v_guest.invite_id;

  return jsonb_build_object(
    'session', (select jsonb_build_object('id', s.id, 'count_no', s.count_no, 'status', s.status)
                from public.tgd_location_count_sessions s where s.id = v_invite.session_id),
    'room', v_invite.room,
    'side', v_invite.side,
    'expires_at', v_invite.expires_at,
    'guest', jsonb_build_object('id', v_guest.id, 'display_name', v_guest.display_name, 'team', v_guest.team),
    'locations', coalesce((
      select jsonb_agg(jsonb_build_object('id', l.id, 'code', coalesce(l.location_code, l.code), 'display_name', l.display_name)
             order by coalesce(l.location_code, l.code))
      from public.tgd_locations l
      where public.tgd_location_code_in_scope(coalesce(l.location_code, l.code), v_invite.room, v_invite.side)
    ), '[]'::jsonb),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', cl.id, 'location_id', cl.location_id, 'location_code', cl.location_code,
        'allocation_id', cl.allocation_id, 'pallet_no', cl.pallet_no,
        'tracking_code', cl.tracking_code, 'product_name', cl.product_name,
        'counted_boxes', cl.counted_boxes, 'counted_weight', cl.counted_weight,
        'result', cl.result, 'note', cl.note, 'counted_at', cl.counted_at,
        -- Who saved it, so a helper is warned before overwriting someone
        -- else's row. Staff show by the part before @, never the full email.
        'counted_by_guest_id', cl.counted_by_guest_id,
        'counted_by_name', coalesce(cl.counted_by_name, nullif(split_part(coalesce(cl.counted_by_email, ''), '@', 1), ''))
      ))
      from public.tgd_location_count_lines cl
      where cl.session_id = v_invite.session_id
        and public.tgd_location_code_in_scope(cl.location_code, v_invite.room, v_invite.side)
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.tgd_location_count_guest_location(p_invite_id uuid, p_location_id uuid)
returns text
language plpgsql stable security definer set search_path = public
as $$
declare
  v_invite public.tgd_location_count_invites;
  v_code text;
begin
  select * into v_invite from public.tgd_location_count_invites where id = p_invite_id;
  select coalesce(l.location_code, l.code) into v_code from public.tgd_locations l where l.id = p_location_id;
  if v_code is null or not public.tgd_location_code_in_scope(v_code, v_invite.room, v_invite.side) then
    raise exception 'Location นี้อยู่นอกพื้นที่ที่ได้รับเชิญ';
  end if;
  return v_code;
end;
$$;

create or replace function public.tgd_guest_count_expected(p_token text, p_guest_key text, p_location_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_guest public.tgd_location_count_guests;
begin
  v_guest := public.tgd_location_count_resolve_guest(p_token, p_guest_key);
  perform public.tgd_location_count_guest_location(v_guest.invite_id, p_location_id);
  return public.tgd_location_count_expected_core(p_location_id, null);
end;
$$;

create or replace function public.tgd_guest_count_record_row(
  p_token text, p_guest_key text, p_location_id uuid, p_results jsonb
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_guest public.tgd_location_count_guests;
  v_code text;
  v_session_id uuid;
  v_result jsonb;
begin
  v_guest := public.tgd_location_count_resolve_guest(p_token, p_guest_key);
  v_code := public.tgd_location_count_guest_location(v_guest.invite_id, p_location_id);
  select session_id into v_session_id from public.tgd_location_count_invites where id = v_guest.invite_id;

  v_result := public.tgd_location_count_record_core(
    v_session_id, p_location_id, p_results, null, null, null,
    v_guest.id, v_guest.display_name || coalesce(' · ' || v_guest.team, '')
  );
  update public.tgd_location_count_guests set last_location_code = v_code where id = v_guest.id;
  return v_result;
end;
$$;

create or replace function public.tgd_guest_count_search(p_token text, p_guest_key text, p_query text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_guest public.tgd_location_count_guests;
  v_invite public.tgd_location_count_invites;
begin
  v_guest := public.tgd_location_count_resolve_guest(p_token, p_guest_key);
  select * into v_invite from public.tgd_location_count_invites where id = v_guest.invite_id;
  return public.tgd_location_count_search_core(v_invite.session_id, p_query, v_invite.room, v_invite.side, null);
end;
$$;

-- ── Grants ─────────────────────────────────────────────────────────────

-- Internal: only callable from the SECURITY DEFINER functions above.
revoke all on function public.tgd_location_count_pallets(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.tgd_location_count_expected_core(uuid, uuid) from public, anon, authenticated;
revoke all on function public.tgd_location_count_search_core(uuid, text, text, text, uuid) from public, anon, authenticated;
revoke all on function public.tgd_location_count_record_core(uuid, uuid, jsonb, uuid, text, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.tgd_location_count_invite_json(public.tgd_location_count_invites) from public, anon, authenticated;
revoke all on function public.tgd_location_count_invite_problem(public.tgd_location_count_invites) from public, anon, authenticated;
revoke all on function public.tgd_location_count_resolve_guest(text, text) from public, anon, authenticated;
revoke all on function public.tgd_location_count_guest_location(uuid, uuid) from public, anon, authenticated;

-- Staff.
revoke all on function public.tgd_get_location_count_expected(uuid) from public, anon;
revoke all on function public.tgd_record_location_count_row(uuid, uuid, jsonb, uuid) from public, anon;
revoke all on function public.tgd_location_count_search_tracking(uuid, text, text, text) from public, anon;
revoke all on function public.tgd_create_location_count_invite(uuid, text, text, integer) from public, anon;
revoke all on function public.tgd_list_location_count_invites(uuid) from public, anon;
revoke all on function public.tgd_revoke_location_count_invite(uuid) from public, anon;
grant execute on function public.tgd_get_location_count_expected(uuid) to authenticated;
grant execute on function public.tgd_record_location_count_row(uuid, uuid, jsonb, uuid) to authenticated;
grant execute on function public.tgd_location_count_search_tracking(uuid, text, text, text) to authenticated;
grant execute on function public.tgd_create_location_count_invite(uuid, text, text, integer) to authenticated;
grant execute on function public.tgd_list_location_count_invites(uuid) to authenticated;
grant execute on function public.tgd_revoke_location_count_invite(uuid) to authenticated;

-- Guests: open to anyone holding the link (anon) and to a logged-in
-- device that opens the link too.
revoke all on function public.tgd_guest_count_invite_info(text) from public;
revoke all on function public.tgd_guest_count_join(text, text, text) from public;
revoke all on function public.tgd_guest_count_context(text, text) from public;
revoke all on function public.tgd_guest_count_expected(text, text, uuid) from public;
revoke all on function public.tgd_guest_count_record_row(text, text, uuid, jsonb) from public;
revoke all on function public.tgd_guest_count_search(text, text, text) from public;
grant execute on function public.tgd_guest_count_invite_info(text) to anon, authenticated;
grant execute on function public.tgd_guest_count_join(text, text, text) to anon, authenticated;
grant execute on function public.tgd_guest_count_context(text, text) to anon, authenticated;
grant execute on function public.tgd_guest_count_expected(text, text, uuid) to anon, authenticated;
grant execute on function public.tgd_guest_count_record_row(text, text, uuid, jsonb) to anon, authenticated;
grant execute on function public.tgd_guest_count_search(text, text, text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
