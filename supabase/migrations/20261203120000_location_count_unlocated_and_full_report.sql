-- Stock count: include stock that has no location yet, and a full report.
--
-- A location count only ever covered pallets on a location
-- (tgd_customer_deposit_line_locations). Stock that was received but never
-- put on a pallet -- a sizeable share of what is in stock -- was simply
-- not part of any count.
--
-- 1. Staff can count those lots on the handheld: one count line per lot
--    (deposit line) with location_id NULL, expected = what is in stock for
--    the lot minus what sits on its pallets. Optionally where it was found.
--    Saving uses the same version lock as rows (tgd_location_count_lot_saves,
--    SQLSTATE TG409). Guests are scoped to a room, so they don't get these.
-- 2. tgd_location_count_full_report: every current pallet, every unlocated
--    lot and every counted line for a session, each marked counted or not.
--
-- Balances come from tgd_get_all_customer_stock_balances (staff roles only).

begin;

alter table public.tgd_location_count_lines alter column location_id drop not null;
alter table public.tgd_location_count_lines
  add column if not exists found_location_id uuid references public.tgd_locations(id),
  add column if not exists found_location_code text;

-- One unlocated-lot line per lot per session.
create unique index if not exists tgd_location_count_lines_unlocated_lot_idx
  on public.tgd_location_count_lines (session_id, deposit_line_id)
  where location_id is null;

create table if not exists public.tgd_location_count_lot_saves (
  session_id uuid not null references public.tgd_location_count_sessions(id) on delete cascade,
  deposit_line_id uuid not null references public.tgd_customer_deposit_request_lines(id) on delete cascade,
  version integer not null default 0,
  saved_at timestamptz,
  saved_by_profile_id uuid references public.tgd_user_profiles(id),
  saved_by_email text,
  saved_by_name text,
  primary key (session_id, deposit_line_id)
);
alter table public.tgd_location_count_lot_saves enable row level security;
revoke all on public.tgd_location_count_lot_saves from public, anon, authenticated;

-- ── Stock with no location, per lot ────────────────────────────────────

-- In stock for the lot (balance) minus what is still on its pallets.
-- Callers must be staff: the balance function checks the caller's role.
create or replace function public.tgd_location_count_unlocated_core(p_scope uuid)
returns table (
  deposit_line_id uuid, customer_id uuid, customer_name text, request_no text,
  tracking_code text, customer_product_code text, product_name text, lot_no text, exp_date date,
  received_at timestamptz, balance_boxes numeric, balance_weight numeric,
  located_boxes numeric, located_weight numeric,
  expected_boxes numeric, expected_weight numeric, kg_per_box numeric
)
language sql stable security definer
set search_path = public
as $$
  with bal as (
    select b.* from public.tgd_get_all_customer_stock_balances(current_date) b
    where (coalesce(b.balance_boxes, 0) > 0 or coalesce(b.balance_weight, 0) > 0)
      and (p_scope is null or b.customer_id = p_scope)
  ),
  located as (
    select p.deposit_line_id, sum(coalesce(p.expected_boxes, 0)) as boxes, sum(coalesce(p.expected_weight, 0)) as weight
    from public.tgd_location_count_pallets(null, p_scope, null) p
    group by p.deposit_line_id
  )
  select
    b.deposit_line_id, b.customer_id,
    coalesce(c.customer_name, c.name, c.customer_code),
    b.request_no, b.tracking_code, b.customer_product_code, b.product_name, b.lot_no, b.exp_date, b.received_at,
    coalesce(b.balance_boxes, 0), round(coalesce(b.balance_weight, 0), 2),
    coalesce(l.boxes, 0), round(coalesce(l.weight, 0), 2),
    greatest(coalesce(b.balance_boxes, 0) - coalesce(l.boxes, 0), 0),
    round(greatest(coalesce(b.balance_weight, 0) - coalesce(l.weight, 0), 0), 2),
    case when coalesce(b.balance_boxes, 0) > 0 then round(coalesce(b.balance_weight, 0) / b.balance_boxes, 4) else 0 end
  from bal b
  left join located l on l.deposit_line_id = b.deposit_line_id
  left join public.tgd_customers c on c.id = b.customer_id
  where greatest(coalesce(b.balance_boxes, 0) - coalesce(l.boxes, 0), 0) > 0
     or (coalesce(b.balance_boxes, 0) = 0 and coalesce(b.balance_weight, 0) - coalesce(l.weight, 0) > 0.01);
$$;

-- Unlocated lots for the handheld, with what this session recorded so far.
create or replace function public.tgd_location_count_unlocated(p_session_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_scope uuid;
begin
  perform public.tgd_location_count_assert_staff();
  v_scope := public.tgd_current_user_role_customer_scope();

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'deposit_line_id', coalesce(u.deposit_line_id, cl.deposit_line_id),
      'customer_name', coalesce(u.customer_name, cl.customer_name),
      'request_no', u.request_no,
      'tracking_code', coalesce(u.tracking_code, cl.tracking_code),
      'customer_product_code', coalesce(u.customer_product_code, cl.customer_product_code),
      'product_name', coalesce(u.product_name, cl.product_name),
      'lot_no', coalesce(u.lot_no, cl.lot_no),
      'exp_date', u.exp_date,
      'received_at', u.received_at,
      'balance_boxes', u.balance_boxes,
      'located_boxes', u.located_boxes,
      'expected_boxes', coalesce(u.expected_boxes, 0),
      'expected_weight', coalesce(u.expected_weight, 0),
      'kg_per_box', coalesce(u.kg_per_box, 0),
      'counted', cl.id is not null,
      'counted_boxes', cl.counted_boxes,
      'counted_weight', cl.counted_weight,
      'result', cl.result,
      'note', cl.note,
      'found_location_code', cl.found_location_code,
      'counted_at', cl.counted_at,
      'counted_by_name', coalesce(cl.counted_by_name, nullif(split_part(coalesce(cl.counted_by_email, ''), '@', 1), '')),
      'counted_by_profile_id', cl.counted_by_profile_id,
      'version', coalesce(ls.version, 0)
    ) order by coalesce(u.received_at, cl.counted_at), coalesce(u.tracking_code, cl.tracking_code))
    from public.tgd_location_count_unlocated_core(v_scope) u
    -- Lots counted this session stay listed even once they are put away.
    full join (
      select l.*, coalesce(c.customer_name, c.name, c.customer_code) as customer_name
      from public.tgd_location_count_lines l
      left join public.tgd_customers c on c.id = l.customer_id
      where l.session_id = p_session_id and l.location_id is null
        and (v_scope is null or l.customer_id = v_scope)
    ) cl on cl.deposit_line_id = u.deposit_line_id
    left join public.tgd_location_count_lot_saves ls
      on ls.session_id = p_session_id and ls.deposit_line_id = coalesce(u.deposit_line_id, cl.deposit_line_id)
  ), '[]'::jsonb);
end;
$$;

-- Save the count of one unlocated lot. Expected is re-read here.
create or replace function public.tgd_record_location_count_unlocated(
  p_session_id uuid, p_deposit_line_id uuid, p_counted_boxes numeric, p_counted_weight numeric,
  p_note text default null, p_found_location_id uuid default null,
  p_actor_profile_id uuid default null, p_expected_version integer default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_scope uuid;
  v_status text;
  v_email text;
  v_lot record;
  v_line public.tgd_customer_deposit_request_lines;
  v_customer uuid;
  v_found_code text;
  v_save public.tgd_location_count_lot_saves;
  v_boxes numeric := coalesce(p_counted_boxes, 0);
  v_weight numeric := coalesce(p_counted_weight, 0);
  v_expected_boxes numeric;
  v_expected_weight numeric;
  v_result text;
begin
  perform public.tgd_location_count_assert_staff();
  v_scope := public.tgd_current_user_role_customer_scope();

  select status into v_status from public.tgd_location_count_sessions where id = p_session_id for update;
  if not found then raise exception 'ไม่พบรอบนับ'; end if;
  if v_status <> 'OPEN' then raise exception 'รอบนับนี้ปิดแล้ว'; end if;
  if v_boxes < 0 or v_weight < 0 then raise exception 'จำนวนที่นับต้องไม่ติดลบ'; end if;

  select dl.* into v_line from public.tgd_customer_deposit_request_lines dl where dl.id = p_deposit_line_id;
  if not found then raise exception 'ไม่พบ lot นี้'; end if;
  select customer_id into v_customer from public.tgd_customer_deposit_requests where id = v_line.deposit_request_id;
  if v_scope is not null and v_customer is distinct from v_scope then raise exception 'ไม่มีสิทธิ์นับ lot นี้'; end if;

  if p_found_location_id is not null then
    select coalesce(location_code, code) into v_found_code from public.tgd_locations where id = p_found_location_id;
    if not found then raise exception 'ไม่พบ Location ที่ระบุ'; end if;
  end if;

  insert into public.tgd_location_count_lot_saves (session_id, deposit_line_id)
  values (p_session_id, p_deposit_line_id)
  on conflict (session_id, deposit_line_id) do nothing;
  select * into v_save from public.tgd_location_count_lot_saves
    where session_id = p_session_id and deposit_line_id = p_deposit_line_id
    for update;
  if p_expected_version is not null and v_save.version <> p_expected_version then
    raise exception using
      errcode = 'TG409',
      message = 'มีคนบันทึก lot นี้ไปแล้ว',
      detail = jsonb_build_object(
        'version', v_save.version,
        'saved_at', v_save.saved_at,
        'saved_by_guest_id', null,
        'saved_by_name', coalesce(v_save.saved_by_name, nullif(split_part(coalesce(v_save.saved_by_email, ''), '@', 1), ''))
      )::text;
  end if;

  select u.* into v_lot from public.tgd_location_count_unlocated_core(v_scope) u where u.deposit_line_id = p_deposit_line_id;
  -- Put away since the list was loaded: nothing is expected off-location any more.
  v_expected_boxes := coalesce(v_lot.expected_boxes, 0);
  v_expected_weight := coalesce(v_lot.expected_weight, 0);

  v_result := case
    when v_boxes = 0 and v_weight = 0 then 'MISSING'
    when v_expected_boxes > 0 and v_boxes < v_expected_boxes then 'SHORT'
    when v_expected_boxes > 0 and v_boxes > v_expected_boxes then 'OVER'
    when v_expected_boxes = 0 and v_expected_weight > 0 and v_weight < v_expected_weight - 0.01 then 'SHORT'
    when v_expected_boxes = 0 and v_expected_weight > 0 and v_weight > v_expected_weight + 0.01 then 'OVER'
    when v_expected_boxes = 0 and v_expected_weight = 0 then 'UNEXPECTED'
    else 'MATCH'
  end;

  select email into v_email from public.tgd_user_profiles where id = p_actor_profile_id;
  v_email := coalesce(v_email, auth.jwt() ->> 'email');

  delete from public.tgd_location_count_lines
    where session_id = p_session_id and location_id is null and deposit_line_id = p_deposit_line_id;

  insert into public.tgd_location_count_lines (
    session_id, location_id, location_code, allocation_id, deposit_line_id, customer_id, pallet_no,
    tracking_code, customer_product_code, product_name, lot_no,
    expected_boxes, expected_weight, counted_boxes, counted_weight, result, note,
    counted_by_profile_id, counted_by_email, found_location_id, found_location_code
  ) values (
    p_session_id, null, null, null, p_deposit_line_id, v_customer, null,
    v_line.tracking_code, v_line.customer_product_code, coalesce(v_lot.product_name, v_line.product_name), v_line.lot_no,
    v_expected_boxes, v_expected_weight, v_boxes, v_weight, v_result, nullif(btrim(p_note), ''),
    p_actor_profile_id, v_email, p_found_location_id, v_found_code
  );

  update public.tgd_location_count_lot_saves
    set version = version + 1, saved_at = now(), saved_by_profile_id = p_actor_profile_id,
        saved_by_email = v_email, saved_by_name = nullif(split_part(coalesce(v_email, ''), '@', 1), '')
    where session_id = p_session_id and deposit_line_id = p_deposit_line_id
    returning * into v_save;

  return jsonb_build_object('deposit_line_id', p_deposit_line_id, 'result', v_result,
    'expected_boxes', v_expected_boxes, 'expected_weight', v_expected_weight, 'version', v_save.version);
end;
$$;

-- ── Full report for one session ────────────────────────────────────────

-- Every counted line, every current pallet not counted yet, and every
-- unlocated lot not counted yet. kind: PALLET | UNLOCATED | UNEXPECTED.
-- status: COUNTED | NOT_COUNTED. Uncounted rows carry today's stock.
create or replace function public.tgd_location_count_full_report(p_session_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_scope uuid;
begin
  perform public.tgd_location_count_assert_staff();
  v_scope := public.tgd_current_user_role_customer_scope();

  return coalesce((
    select jsonb_agg(r order by r ->> 'sort_kind', r ->> 'location_code', (r ->> 'pallet_no')::integer, r ->> 'tracking_code')
    from (
      -- Counted lines, as recorded.
      select jsonb_build_object(
        'kind', case when cl.location_id is null then 'UNLOCATED' when cl.allocation_id is null then 'UNEXPECTED' else 'PALLET' end,
        'sort_kind', case when cl.location_id is null then '2' else '1' end,
        'status', 'COUNTED',
        'location_code', cl.location_code, 'pallet_no', cl.pallet_no,
        'customer_name', coalesce(c.customer_name, c.name, c.customer_code),
        'customer_product_code', cl.customer_product_code, 'product_name', cl.product_name,
        'lot_no', cl.lot_no, 'tracking_code', cl.tracking_code,
        'expected_boxes', cl.expected_boxes, 'expected_weight', cl.expected_weight,
        'counted_boxes', cl.counted_boxes, 'counted_weight', cl.counted_weight,
        'result', cl.result, 'note', cl.note, 'found_location_code', cl.found_location_code,
        'counted_by_guest_id', cl.counted_by_guest_id, 'counted_by_name', cl.counted_by_name,
        'counted_by_email', cl.counted_by_email, 'counted_at', cl.counted_at
      ) as r
      from public.tgd_location_count_lines cl
      left join public.tgd_customers c on c.id = cl.customer_id
      where cl.session_id = p_session_id
        and (v_scope is null or cl.customer_id is null or cl.customer_id = v_scope)

      union all

      -- Pallets on a location that this session has not counted.
      select jsonb_build_object(
        'kind', 'PALLET', 'sort_kind', '1', 'status', 'NOT_COUNTED',
        'location_code', coalesce(l.location_code, l.code), 'pallet_no', p.pallet_no,
        'customer_name', p.customer_name,
        'customer_product_code', p.customer_product_code, 'product_name', p.product_name,
        'lot_no', p.lot_no, 'tracking_code', p.tracking_code,
        'expected_boxes', p.expected_boxes, 'expected_weight', p.expected_weight
      )
      from public.tgd_location_count_pallets(null, v_scope, null) p
      join public.tgd_locations l on l.id = p.location_id
      where not exists (
        select 1 from public.tgd_location_count_lines cl
        where cl.session_id = p_session_id and cl.allocation_id = p.allocation_id
      )

      union all

      -- Stock with no location that this session has not counted.
      select jsonb_build_object(
        'kind', 'UNLOCATED', 'sort_kind', '2', 'status', 'NOT_COUNTED',
        'location_code', null, 'pallet_no', null,
        'customer_name', u.customer_name,
        'customer_product_code', u.customer_product_code, 'product_name', u.product_name,
        'lot_no', u.lot_no, 'tracking_code', u.tracking_code,
        'expected_boxes', u.expected_boxes, 'expected_weight', u.expected_weight
      )
      from public.tgd_location_count_unlocated_core(v_scope) u
      where not exists (
        select 1 from public.tgd_location_count_lines cl
        where cl.session_id = p_session_id and cl.location_id is null and cl.deposit_line_id = u.deposit_line_id
      )
    ) report_rows
  ), '[]'::jsonb);
end;
$$;

revoke all on function public.tgd_location_count_unlocated_core(uuid) from public, anon, authenticated;
revoke all on function public.tgd_location_count_unlocated(uuid) from public, anon;
revoke all on function public.tgd_record_location_count_unlocated(uuid, uuid, numeric, numeric, text, uuid, uuid, integer) from public, anon;
revoke all on function public.tgd_location_count_full_report(uuid) from public, anon;
grant execute on function public.tgd_location_count_unlocated(uuid) to authenticated;
grant execute on function public.tgd_record_location_count_unlocated(uuid, uuid, numeric, numeric, text, uuid, uuid, integer) to authenticated;
grant execute on function public.tgd_location_count_full_report(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
