-- Stock count: put every lot where the latest count found it
-- ("ใส่ Location ตามผลนับล่าสุด"), across all count sessions, in one action.
--
-- "ปรับยอดตามผลนับ" (20261204090000) works one session at a time and skips
-- anything that moved since the count. This one looks at stock as it is
-- now and, per lot:
--
--   * Each row's latest count decides what sits on that row: the row's most
--     recent SUBMITTED/REVIEWED session that has lines on it. A lot counted
--     on the row gets those pallets there; a lot not counted on it is taken
--     off it. Rows never counted are left exactly as they are.
--   * A lot counted with no location but "found at" a row is placed there.
--   * Pallets picked from after the count are lowered by those picks. If the
--     lot now holds less than was counted (withdrawn since), the excess is
--     trimmed from the pallets counted last. If it holds more, the rest stays
--     "no location yet".
--   * Skipped: a lot with a pallet added, moved or edited after its row was
--     counted (newer than the count; changes made by a count adjustment or its
--     undo don't count), a pallet with no box count, or a row without a free
--     slot.
--
-- Like the per-session adjustment, only pallet allocations change; lot
-- balances, withdrawals and billing never do. Every change is logged in the
-- same tables (kind 'SYNC_LATEST', no session) and undone the same way.
--
-- tgd_customer_deposit_line_locations gains updated_at (set by trigger on any
-- change of location, slot, boxes or weight) so later moves are recognised.

begin;

-- ── Pallet change time ─────────────────────────────────────────────────

alter table public.tgd_customer_deposit_line_locations
  add column if not exists updated_at timestamptz;

create or replace function public.tgd_deposit_line_location_touch()
returns trigger
language plpgsql set search_path = public
as $$
begin
  if new.location_id is distinct from old.location_id or new.pallet_no is distinct from old.pallet_no
    or new.boxes is distinct from old.boxes or new.weight is distinct from old.weight then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists tgd_deposit_line_location_touch on public.tgd_customer_deposit_line_locations;
create trigger tgd_deposit_line_location_touch
  before update on public.tgd_customer_deposit_line_locations
  for each row execute function public.tgd_deposit_line_location_touch();

-- ── Adjustment log: allow a run that isn't tied to one session ─────────

alter table public.tgd_location_count_adjustments alter column session_id drop not null;
alter table public.tgd_location_count_adjustments
  add column if not exists kind text not null default 'SESSION';
alter table public.tgd_location_count_adjustments
  drop constraint if exists tgd_location_count_adjustments_kind_check;
alter table public.tgd_location_count_adjustments
  add constraint tgd_location_count_adjustments_kind_check check (kind in ('SESSION', 'SYNC_LATEST'));
create index if not exists tgd_location_count_adjustments_kind_idx
  on public.tgd_location_count_adjustments (kind, created_at desc);

alter table public.tgd_location_count_adjustment_items alter column count_line_id drop not null;
alter table public.tgd_location_count_adjustment_items
  drop constraint if exists tgd_location_count_adjustment_items_action_check;
alter table public.tgd_location_count_adjustment_items
  add constraint tgd_location_count_adjustment_items_action_check
  check (action in ('SET_QTY', 'REMOVE', 'MOVE', 'PLACE', 'SYNC'));

-- ── Helpers ────────────────────────────────────────────────────────────

-- Free pallet slots on a row. A slot is taken while a pallet on it still
-- shows stock (effective picks, as the warehouse map and the "add storage"
-- dropdown see it). tgd_location_count_free_slot only subtracts direct
-- pallet picks, so a pallet emptied by an unattributed withdrawal keeps its
-- slot there: on real data whole rows look full that way.
create or replace function public.tgd_location_sync_free_slot_list(p_location_id uuid)
returns setof integer
language sql stable security definer set search_path = public
as $$
  select n::integer
  from public.tgd_locations l
  cross join lateral generate_series(1, coalesce(l.capacity, 0)) n
  where l.id = p_location_id
    and not exists (
      select 1 from public.tgd_customer_deposit_line_locations a
      left join public.tgd_deposit_line_location_picked p on p.allocation_id = a.id
      where a.location_id = p_location_id and a.pallet_no = n
        and (a.boxes is null or a.boxes - coalesce(p.picked_boxes, 0) > 0)
    )
  order by n;
$$;

create or replace function public.tgd_location_sync_free_slots(p_location_id uuid)
returns integer
language sql stable security definer set search_path = public
as $$
  select count(*)::integer from public.tgd_location_sync_free_slot_list(p_location_id);
$$;

create or replace function public.tgd_location_sync_free_slot(p_location_id uuid)
returns integer
language sql stable security definer set search_path = public
as $$
  select min(s) from public.tgd_location_sync_free_slot_list(p_location_id) s;
$$;

-- "A01-03×20, B02-01×10" for the log.
create or replace function public.tgd_location_sync_summary(p_pallets jsonb)
returns text
language sql immutable
as $$
  select nullif(string_agg(
    coalesce(e ->> 'location_code', '?')
      || case when e ->> 'pallet_no' is not null then '-' || lpad(e ->> 'pallet_no', 2, '0') else '' end
      || '×' || trim_scale((e ->> 'boxes')::numeric)::text,
    ', ' order by e ->> 'location_code', (e ->> 'pallet_no')::integer), '')
  from jsonb_array_elements(coalesce(p_pallets, '[]'::jsonb)) e
  where coalesce((e ->> 'boxes')::numeric, 0) > 0;
$$;

-- Order-free fingerprint of a lot's layout: location + boxes per pallet.
create or replace function public.tgd_location_sync_layout_key(p_pallets jsonb)
returns text
language sql immutable
as $$
  select coalesce(string_agg((e ->> 'location_id') || ':' || trim_scale((e ->> 'boxes')::numeric)::text, '|'
    order by e ->> 'location_id', (e ->> 'boxes')::numeric), '')
  from jsonb_array_elements(coalesce(p_pallets, '[]'::jsonb)) e
  where coalesce((e ->> 'boxes')::numeric, 0) > 0;
$$;

-- ── Evaluate ───────────────────────────────────────────────────────────

-- Every lot in stock whose location a count decides, with what it would
-- become. p_only limits the lots (null = all). Statuses:
--   READY   will change   SAME   already as counted
--   CHANGED moved/edited after the count   MANUAL needs a person
create or replace function public.tgd_location_sync_latest_evaluate(p_scope uuid, p_only uuid[] default null)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_items jsonb := '[]'::jsonb;
  r record;
  v_targets jsonb;
  v_status text;
  v_reason text;
  v_excess numeric;
  v_take numeric;
  v_trimmed boolean;
  v_target_total numeric;
  v_row record;
  v_freeable jsonb;
  v_free integer;
begin
  -- Per row: pallets the row's latest count didn't find (MISSING) that still
  -- show stock. Their lots' sync takes them off, freeing the slot.
  with sess as (
    select id from public.tgd_location_count_sessions where status in ('SUBMITTED', 'REVIEWED')
  ),
  row_latest as (
    select distinct on (l.location_id) l.location_id, l.session_id
    from public.tgd_location_count_lines l join sess on sess.id = l.session_id
    where l.location_id is not null
    group by l.location_id, l.session_id
    order by l.location_id, max(l.counted_at) desc nulls last, l.session_id
  )
  select coalesce(jsonb_object_agg(x.location_id::text, x.n), '{}'::jsonb) into v_freeable
  from (
    select a.location_id, count(*) as n
    from public.tgd_location_count_lines l
    join row_latest rl on rl.session_id = l.session_id and rl.location_id = l.location_id
    join public.tgd_customer_deposit_line_locations a on a.id = l.allocation_id and a.location_id = l.location_id
    left join public.tgd_deposit_line_location_picked p on p.allocation_id = a.id
    where l.result = 'MISSING' and a.boxes is not null and a.boxes - coalesce(p.picked_boxes, 0) > 0
    group by a.location_id
  ) x;

  for r in
    with sess as (
      select id, count_no from public.tgd_location_count_sessions where status in ('SUBMITTED', 'REVIEWED')
    ),
    row_sess as (
      select l.location_id, l.session_id, max(l.counted_at) as obs_at
      from public.tgd_location_count_lines l join sess on sess.id = l.session_id
      where l.location_id is not null
      group by l.location_id, l.session_id
    ),
    row_latest as (
      select distinct on (rs.location_id) rs.location_id, rs.session_id, rs.obs_at, s.count_no
      from row_sess rs join sess s on s.id = rs.session_id
      order by rs.location_id, rs.obs_at desc nulls last, rs.session_id
    ),
    bal as (
      select b.deposit_line_id, b.customer_id, b.tracking_code, b.customer_product_code, b.product_name, b.lot_no,
        coalesce(b.balance_boxes, 0) as balance_boxes
      from public.tgd_get_all_customer_stock_balances(current_date) b
      where coalesce(b.balance_boxes, 0) > 0
        and (p_scope is null or b.customer_id = p_scope)
        and (p_only is null or b.deposit_line_id = any(p_only))
    ),
    -- Pallets counted on a row at its latest count.
    row_target as (
      select l.deposit_line_id, l.location_id, coalesce(loc.code, loc.location_code) as location_code,
        rl.obs_at, rl.count_no, l.id as line_id, l.allocation_id, l.counted_boxes, l.counted_at
      from public.tgd_location_count_lines l
      join row_latest rl on rl.session_id = l.session_id and rl.location_id = l.location_id
      join bal on bal.deposit_line_id = l.deposit_line_id
      join public.tgd_locations loc on loc.id = l.location_id
      where coalesce(l.counted_boxes, 0) > 0 and l.result <> 'MISSING'
    ),
    -- Lots counted with no location but found on a row (latest per lot),
    -- unless that row was counted again afterwards.
    found_target as (
      select distinct on (l.deposit_line_id) l.deposit_line_id, l.found_location_id as location_id,
        coalesce(loc.code, loc.location_code) as location_code,
        l.counted_at as obs_at, s.count_no, l.id as line_id, null::uuid as allocation_id, l.counted_boxes, l.counted_at
      from public.tgd_location_count_lines l
      join sess s on s.id = l.session_id
      join bal on bal.deposit_line_id = l.deposit_line_id
      join public.tgd_locations loc on loc.id = l.found_location_id
      left join row_latest rl on rl.location_id = l.found_location_id
      where l.location_id is null and l.found_location_id is not null and coalesce(l.counted_boxes, 0) > 0
        and (rl.obs_at is null or l.counted_at >= rl.obs_at)
      order by l.deposit_line_id, l.counted_at desc
    ),
    targets as (
      select * from row_target union all select * from found_target
    ),
    cur as (
      select a.id, a.line_id, a.location_id, coalesce(loc.code, loc.location_code) as location_code, a.pallet_no,
        a.boxes, a.created_at, a.updated_at,
        case when a.boxes is null then null else greatest(a.boxes - coalesce(p.picked_boxes, 0), 0) end as remaining
      from public.tgd_customer_deposit_line_locations a
      join bal on bal.deposit_line_id = a.line_id
      join public.tgd_locations loc on loc.id = a.location_id
      left join public.tgd_deposit_line_location_picked p on p.allocation_id = a.id
    ),
    -- Rows whose latest count decides what of the lot sits there, and when.
    -- A row only "found at" for unlocated stock isn't one: what the lot
    -- already has there stays, the found boxes are added.
    lot_rows as (
      select deposit_line_id, location_id, max(obs_at) as obs_at
      from (
        select t.deposit_line_id, t.location_id, t.obs_at
        from targets t join row_latest rl on rl.location_id = t.location_id
        union all
        select c.line_id, c.location_id, rl.obs_at
        from cur c join row_latest rl on rl.location_id = c.location_id
        where c.boxes is null or c.remaining > 0
      ) x
      group by deposit_line_id, location_id
    )
    select bal.*, coalesce(c.customer_name, c.name, c.customer_code) as customer_name,
      (select array_agg(lr.location_id) from lot_rows lr where lr.deposit_line_id = bal.deposit_line_id) as row_ids,
      (select string_agg(distinct t.count_no, ', ') from targets t where t.deposit_line_id = bal.deposit_line_id) as count_nos,
      greatest(
        (select max(lr.obs_at) from lot_rows lr where lr.deposit_line_id = bal.deposit_line_id),
        (select max(t.counted_at) from targets t where t.deposit_line_id = bal.deposit_line_id)
      ) as counted_at,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'line_id', t.line_id, 'location_id', t.location_id, 'location_code', t.location_code,
          'allocation_id', case when a.location_id = t.location_id then t.allocation_id end,
          'counted_boxes', t.counted_boxes, 'later_picks', coalesce(lp.boxes, 0),
          'boxes', greatest(t.counted_boxes - coalesce(lp.boxes, 0), 0),
          'counted_at', t.counted_at
        ) order by t.counted_at, t.line_id)
        from targets t
        left join public.tgd_customer_deposit_line_locations a on a.id = t.allocation_id
        left join lateral (
          select sum(coalesce(pk.boxes, 0)) as boxes from public.tgd_customer_withdrawal_line_pallet_picks pk
          where a.location_id = t.location_id and pk.deposit_line_location_id = t.allocation_id
            and pk.picked_at > t.counted_at
        ) lp on true
        where t.deposit_line_id = bal.deposit_line_id
      ), '[]'::jsonb) as targets,
      coalesce((
        select jsonb_agg(jsonb_build_object(
          'allocation_id', cu.id, 'location_id', cu.location_id, 'location_code', cu.location_code,
          'pallet_no', cu.pallet_no, 'boxes', cu.remaining
        ) order by cu.location_code, cu.pallet_no)
        from cur cu join lot_rows lr on lr.deposit_line_id = cu.line_id and lr.location_id = cu.location_id
        where cu.line_id = bal.deposit_line_id and (cu.boxes is null or cu.remaining > 0)
      ), '[]'::jsonb) as current,
      coalesce((
        select sum(cu.remaining) from cur cu
        where cu.line_id = bal.deposit_line_id and cu.remaining > 0
          and not exists (select 1 from lot_rows lr where lr.deposit_line_id = cu.line_id and lr.location_id = cu.location_id)
      ), 0) as kept_boxes,
      coalesce((
        select jsonb_agg(jsonb_build_object('location_code', cu.location_code, 'pallet_no', cu.pallet_no, 'boxes', cu.remaining)
          order by cu.location_code, cu.pallet_no)
        from cur cu
        where cu.line_id = bal.deposit_line_id and cu.remaining > 0
          and not exists (select 1 from lot_rows lr where lr.deposit_line_id = cu.line_id and lr.location_id = cu.location_id)
      ), '[]'::jsonb) as kept,
      exists (
        select 1 from cur cu where cu.line_id = bal.deposit_line_id and cu.boxes is null
          and exists (select 1 from lot_rows lr where lr.deposit_line_id = cu.line_id and lr.location_id = cu.location_id)
      ) as has_unsized,
      -- Added / moved / edited after its row was counted, not by a count adjustment.
      exists (
        select 1 from cur cu join lot_rows lr on lr.deposit_line_id = cu.line_id and lr.location_id = cu.location_id
        where cu.line_id = bal.deposit_line_id and (cu.boxes is null or cu.remaining > 0)
          and (cu.created_at > lr.obs_at or cu.updated_at > lr.obs_at)
          and not exists (
            select 1 from public.tgd_location_count_adjustment_changes ch
            join public.tgd_location_count_adjustments ad on ad.id = ch.adjustment_id
            where ch.allocation_id = cu.id
              and (ad.created_at = greatest(cu.created_at, coalesce(cu.updated_at, cu.created_at))
                or ad.undone_at = greatest(cu.created_at, coalesce(cu.updated_at, cu.created_at)))
          )
      )
      -- A counted pallet that sits on another row now.
      or exists (
        select 1 from targets t join public.tgd_customer_deposit_line_locations a on a.id = t.allocation_id
        where t.deposit_line_id = bal.deposit_line_id and a.location_id <> t.location_id
          and not exists (select 1 from public.tgd_location_count_adjustment_changes ch where ch.allocation_id = a.id)
      ) as changed
    from bal
    left join public.tgd_customers c on c.id = bal.customer_id
    where exists (select 1 from lot_rows lr where lr.deposit_line_id = bal.deposit_line_id)
       or exists (select 1 from targets t where t.deposit_line_id = bal.deposit_line_id)
    order by bal.tracking_code
  loop
    v_status := 'READY';
    v_reason := null;
    v_trimmed := false;
    v_targets := r.targets;

    -- Not more on pallets than the lot holds: trim the pallets counted last.
    select coalesce(sum((e ->> 'boxes')::numeric), 0) into v_target_total from jsonb_array_elements(v_targets) e;
    v_excess := v_target_total + r.kept_boxes - r.balance_boxes;
    if v_excess > 0 then
      v_trimmed := true;
      select coalesce(jsonb_agg(x order by ord), '[]'::jsonb) into v_targets
      from (
        select ord, case when v_excess - coalesce(sum((e ->> 'boxes')::numeric) over (order by ord desc rows between unbounded preceding and 1 preceding), 0) <= 0
                      then e
                      else jsonb_set(e, '{boxes}', to_jsonb(greatest((e ->> 'boxes')::numeric
                        - (v_excess - coalesce(sum((e ->> 'boxes')::numeric) over (order by ord desc rows between unbounded preceding and 1 preceding), 0)), 0)))
                    end as x
        from jsonb_array_elements(v_targets) with ordinality as a(e, ord)
      ) s;
      select coalesce(sum((e ->> 'boxes')::numeric), 0) into v_target_total from jsonb_array_elements(v_targets) e;
    end if;

    if r.kept_boxes > r.balance_boxes then
      v_status := 'MANUAL';
      v_reason := format('ยอดบนแถวที่ยังไม่ได้นับ (%s กล่อง) เกินยอดคงเหลือของ lot (%s กล่อง)', trim_scale(r.kept_boxes), trim_scale(r.balance_boxes));
    elsif public.tgd_location_sync_layout_key(r.current) = public.tgd_location_sync_layout_key(v_targets) and not r.has_unsized then
      v_status := 'SAME';
    elsif r.changed then
      v_status := 'CHANGED';
      v_reason := 'มีการวาง/ย้าย/แก้พาเลทของ lot นี้หลังนับ — ระบบไม่ทับข้อมูลที่ใหม่กว่า';
    elsif r.has_unsized then
      v_status := 'MANUAL';
      v_reason := 'มีพาเลทที่ไม่ได้ระบุจำนวนกล่อง';
    else
      -- Enough free slots for the pallets this lot needs on each row.
      for v_row in
        select tg.location_id, tg.location_code, tg.n - coalesce(cu.n, 0) as needed, coalesce(cu.n, 0) as own
        from (
          select e ->> 'location_id' as location_id, max(e ->> 'location_code') as location_code, count(*) as n
          from jsonb_array_elements(v_targets) e where (e ->> 'boxes')::numeric > 0 group by 1
        ) tg
        left join (
          select e ->> 'location_id' as location_id, count(*) as n from jsonb_array_elements(r.current) e group by 1
        ) cu on cu.location_id = tg.location_id
      loop
        continue when v_row.needed <= 0;
        v_free := public.tgd_location_sync_free_slots(v_row.location_id::uuid);
        if v_row.needed > v_free + coalesce((v_freeable ->> v_row.location_id)::integer, 0) then
          v_status := 'MANUAL';
          v_reason := format('แถว %s ไม่มีช่องพาเลทว่างพอ (ต้องใช้ %s ว่าง %s)', v_row.location_code, v_row.needed, v_free);
          exit;
        elsif v_row.needed > v_free then
          v_reason := format('แถว %s รอช่องว่างจากพาเลทที่นับไม่พบ', v_row.location_code);
        end if;
      end loop;
    end if;

    v_items := v_items || jsonb_build_object(
      'deposit_line_id', r.deposit_line_id, 'customer_id', r.customer_id, 'customer_name', r.customer_name,
      'tracking_code', r.tracking_code, 'customer_product_code', r.customer_product_code,
      'product_name', r.product_name, 'lot_no', r.lot_no,
      'status', v_status, 'reason', v_reason, 'trimmed', v_trimmed,
      'count_nos', r.count_nos, 'counted_at', r.counted_at,
      'balance_boxes', r.balance_boxes, 'kept_boxes', r.kept_boxes, 'kept', r.kept,
      'rows', coalesce(to_jsonb(r.row_ids), '[]'::jsonb),
      'current', r.current, 'targets', v_targets,
      'current_boxes', (select coalesce(sum((e ->> 'boxes')::numeric), 0) from jsonb_array_elements(r.current) e),
      'target_boxes', v_target_total,
      'unlocated_after', greatest(r.balance_boxes - r.kept_boxes - v_target_total, 0)
    );
  end loop;

  return v_items;
end;
$$;

-- ── Plan (read-only) ───────────────────────────────────────────────────

create or replace function public.tgd_location_sync_latest_plan()
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_scope uuid;
begin
  perform public.tgd_location_count_assert_adjuster();
  v_scope := public.tgd_current_user_role_customer_scope();

  return jsonb_build_object(
    'items', public.tgd_location_sync_latest_evaluate(v_scope, null),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', ad.id, 'adjustment_no', ad.adjustment_no, 'reason', ad.reason,
        'created_at', ad.created_at,
        'created_by', coalesce(nullif(split_part(coalesce(ad.created_by_email, ''), '@', 1), ''), '-'),
        'undone_at', ad.undone_at,
        'undone_by', nullif(split_part(coalesce(ad.undone_by_email, ''), '@', 1), ''),
        'applied', (select count(*) from public.tgd_location_count_adjustment_items ai where ai.adjustment_id = ad.id and ai.status = 'APPLIED'),
        'skipped', (select count(*) from public.tgd_location_count_adjustment_items ai where ai.adjustment_id = ad.id and ai.status = 'SKIPPED'),
        'items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'action', ai.action, 'status', ai.status, 'message', ai.message, 'tracking_code', ai.tracking_code,
            'from_location_code', ai.from_location_code, 'to_location_code', ai.to_location_code,
            'before_boxes', ai.before_boxes, 'after_boxes', ai.after_boxes
          ) order by ai.status, ai.tracking_code)
          from public.tgd_location_count_adjustment_items ai where ai.adjustment_id = ad.id
        ), '[]'::jsonb)
      ) order by ad.created_at desc)
      from (
        select * from public.tgd_location_count_adjustments
        where kind = 'SYNC_LATEST' order by created_at desc limit 20
      ) ad
    ), '[]'::jsonb)
  );
end;
$$;

-- ── Apply ──────────────────────────────────────────────────────────────

-- Each lot runs in its own sub-transaction: one that can't be done exactly
-- is rolled back and reported, the rest go on.
create or replace function public.tgd_apply_location_sync_latest(
  p_deposit_line_ids uuid[], p_reason text, p_actor_profile_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_scope uuid;
  v_email text;
  v_profile_id uuid;
  v_eval jsonb;
  v_adjustment public.tgd_location_count_adjustments;
  v_prefix text;
  v_seq integer;
  it jsonb;
  t jsonb;
  v_lot uuid;
  v_rows uuid[];
  v_used uuid[];
  v_pairs jsonb;
  v_new jsonb;
  v_alloc public.tgd_customer_deposit_line_locations;
  v_alloc_id uuid;
  v_direct record;
  v_before jsonb;
  v_kg numeric;
  v_slot integer;
  v_after numeric;
  v_applied integer := 0;
  v_skipped integer := 0;
  v_message text;
  v_touched uuid[] := '{}';
  v_balances jsonb := '{}'::jsonb;
  v_pass integer;
  v_retry uuid[] := '{}';
  v_state text;
begin
  perform public.tgd_location_count_assert_adjuster();
  v_scope := public.tgd_current_user_role_customer_scope();
  if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'กรุณาใส่เหตุผล'; end if;
  if coalesce(array_length(p_deposit_line_ids, 1), 0) = 0 then raise exception 'ไม่มีรายการที่จะปรับ'; end if;

  select id, email into v_profile_id, v_email from public.tgd_user_profiles
    where id = coalesce(p_actor_profile_id, (select id from public.tgd_user_profiles where auth_user_id = auth.uid() limit 1));
  v_email := coalesce(v_email, auth.jwt() ->> 'email');

  -- Same lock order as the pallet editor: deposit lines, then locations.
  perform 1 from public.tgd_customer_deposit_request_lines dl
    where dl.id = any(p_deposit_line_ids) order by dl.id for update;

  v_eval := public.tgd_location_sync_latest_evaluate(v_scope, p_deposit_line_ids);

  perform 1 from public.tgd_locations loc
    where loc.id in (
      select (x)::uuid from jsonb_array_elements(v_eval) i, jsonb_array_elements_text(i -> 'rows') x
      where i ->> 'status' = 'READY'
      union
      select (e ->> 'location_id')::uuid from jsonb_array_elements(v_eval) i, jsonb_array_elements(i -> 'targets') e
      where i ->> 'status' = 'READY'
    )
    order by loc.id for update;

  perform pg_advisory_xact_lock(hashtext('tgd_location_count_adjustments'));
  v_prefix := 'SYNC-' || to_char(now() at time zone 'Asia/Bangkok', 'YYYYMMDD') || '-';
  select coalesce(max(substring(adjustment_no from length(v_prefix) + 1)::integer), 0) + 1 into v_seq
    from public.tgd_location_count_adjustments where adjustment_no like v_prefix || '%';
  insert into public.tgd_location_count_adjustments (adjustment_no, session_id, kind, reason, created_by_profile_id, created_by_email)
  values (v_prefix || lpad(v_seq::text, 4, '0'), null, 'SYNC_LATEST', btrim(p_reason), v_profile_id, v_email)
  returning * into v_adjustment;

  -- Two passes: a lot that found no free slot is tried again once every other
  -- lot has taken its pallets off the rows the count didn't find them on.
  for v_pass in 1..2 loop
  for it in
    select i from jsonb_array_elements(v_eval) i
    where i ->> 'status' = 'READY'
      and (v_pass = 1 or (i ->> 'deposit_line_id')::uuid = any(v_retry))
  loop
    v_lot := (it ->> 'deposit_line_id')::uuid;
    v_message := null;
    begin
      select array_agg((x)::uuid) into v_rows from jsonb_array_elements_text(it -> 'rows') x;
      v_kg := coalesce(public.tgd_location_count_kg_per_box(v_lot), 0);

      perform public.tgd_location_count_adjust_normalize(v_adjustment.id, v_lot);

      -- Match counted pallets to the lot's pallets on the same row: the
      -- pallet the count saw first, then any other of the lot on that row.
      v_used := '{}';
      v_pairs := '[]'::jsonb;
      v_new := '[]'::jsonb;
      for t in
        select e from jsonb_array_elements(it -> 'targets') e
        where (e ->> 'boxes')::numeric > 0
        order by (e ->> 'allocation_id') is null, e ->> 'counted_at'
      loop
        v_alloc_id := null;
        if t ->> 'allocation_id' is not null then
          select a.id into v_alloc_id from public.tgd_customer_deposit_line_locations a
          where a.id = (t ->> 'allocation_id')::uuid and a.line_id = v_lot
            and a.location_id = (t ->> 'location_id')::uuid and a.boxes is not null and not (a.id = any(v_used));
        end if;
        if v_alloc_id is null then
          select a.id into v_alloc_id from public.tgd_customer_deposit_line_locations a
          where a.line_id = v_lot and a.location_id = (t ->> 'location_id')::uuid and a.boxes is not null
            and a.location_id = any(coalesce(v_rows, '{}'))
            and public.tgd_location_count_alloc_remaining(a.id) > 0 and not (a.id = any(v_used))
          order by a.pallet_no, a.id limit 1;
        end if;
        if v_alloc_id is not null then
          v_used := v_used || v_alloc_id;
          v_pairs := v_pairs || jsonb_build_object('id', v_alloc_id, 'boxes', t -> 'boxes');
        else
          v_new := v_new || t;
        end if;
      end loop;

      -- Take the lot off what the count didn't see on those rows.
      for v_alloc in
        select a.* from public.tgd_customer_deposit_line_locations a
        where a.line_id = v_lot and a.location_id = any(v_rows) and a.boxes is not null
          and not (a.id = any(v_used)) and public.tgd_location_count_alloc_remaining(a.id) > 0
        order by a.id
      loop
        select * into v_direct from public.tgd_location_count_direct_picked(v_alloc.id);
        v_before := to_jsonb(v_alloc);
        if v_direct.picks = 0 then
          delete from public.tgd_customer_deposit_line_locations where id = v_alloc.id;
          insert into public.tgd_location_count_adjustment_changes (adjustment_id, allocation_id, op, before_row, after_row, direct_picked_boxes)
          values (v_adjustment.id, v_alloc.id, 'DELETE', v_before, null, 0);
        else
          update public.tgd_customer_deposit_line_locations
            set boxes = v_direct.boxes, weight = case when weight is null then null else v_direct.weight end
            where id = v_alloc.id;
          perform public.tgd_location_count_adjust_log(v_adjustment.id, v_alloc.id, 'UPDATE', v_before);
        end if;
      end loop;

      -- Set the matched pallets to what was counted.
      for t in select e from jsonb_array_elements(v_pairs) e loop
        v_alloc_id := (t ->> 'id')::uuid;
        if public.tgd_location_count_alloc_remaining(v_alloc_id) is distinct from (t ->> 'boxes')::numeric then
          select * into v_direct from public.tgd_location_count_direct_picked(v_alloc_id);
          select to_jsonb(a) into v_before from public.tgd_customer_deposit_line_locations a where a.id = v_alloc_id;
          update public.tgd_customer_deposit_line_locations
            set boxes = v_direct.boxes + (t ->> 'boxes')::numeric,
                weight = case when weight is null then null else round(v_direct.weight + (t ->> 'boxes')::numeric * v_kg, 2) end
            where id = v_alloc_id;
          perform public.tgd_location_count_adjust_log(v_adjustment.id, v_alloc_id, 'UPDATE', v_before);
        end if;
      end loop;

      -- New pallets where the lot was found.
      for t in select e from jsonb_array_elements(v_new) e loop
        v_slot := public.tgd_location_sync_free_slot((t ->> 'location_id')::uuid);
        if v_slot is null then
          raise exception using errcode = 'TG001', message = format('แถว %s ไม่มีช่องพาเลทว่าง', t ->> 'location_code');
        end if;
        insert into public.tgd_customer_deposit_line_locations (line_id, location_id, pallet_no, boxes, weight, created_by_email)
        values (v_lot, (t ->> 'location_id')::uuid, v_slot, (t ->> 'boxes')::numeric,
                round((t ->> 'boxes')::numeric * v_kg, 2), v_email)
        returning id into v_alloc_id;
        perform public.tgd_location_count_adjust_log(v_adjustment.id, v_alloc_id, 'INSERT', null);
        v_pairs := v_pairs || jsonb_build_object('id', v_alloc_id, 'boxes', t -> 'boxes');
      end loop;

      -- Verify: every pallet shows exactly what was counted, the lot's rows
      -- hold exactly the target, and never more than the lot holds.
      for t in select e from jsonb_array_elements(v_pairs) e loop
        v_after := public.tgd_location_count_alloc_remaining((t ->> 'id')::uuid);
        if v_after is distinct from (t ->> 'boxes')::numeric then
          raise exception 'ยอดบนพาเลทหลังปรับไม่ตรง (ได้ % กล่อง ต้องได้ %)', v_after, t ->> 'boxes';
        end if;
      end loop;
      if public.tgd_location_count_lot_located(v_lot) > (it ->> 'balance_boxes')::numeric + 0.0001 then
        raise exception 'ยอดบนพาเลทจะเกินยอดคงเหลือของ lot';
      end if;

      insert into public.tgd_location_count_adjustment_items (
        adjustment_id, count_line_id, action, status, deposit_line_id, tracking_code,
        from_location_code, to_location_code, before_boxes, after_boxes
      ) values (
        v_adjustment.id, null, 'SYNC', 'APPLIED', v_lot, it ->> 'tracking_code',
        public.tgd_location_sync_summary(it -> 'current'), public.tgd_location_sync_summary(it -> 'targets'),
        (it ->> 'current_boxes')::numeric, (it ->> 'target_boxes')::numeric
      );
      v_applied := v_applied + 1;
      v_touched := v_touched || v_lot;
      v_balances := v_balances || jsonb_build_object(v_lot::text, (it ->> 'balance_boxes')::numeric);
    exception when others then
      get stacked diagnostics v_message = message_text, v_state = returned_sqlstate;
      if v_pass = 1 and v_state = 'TG001' then
        v_retry := v_retry || v_lot;
      else
        v_skipped := v_skipped + 1;
        insert into public.tgd_location_count_adjustment_items (
          adjustment_id, count_line_id, action, status, message, deposit_line_id, tracking_code,
          from_location_code, to_location_code, before_boxes
        ) values (
          v_adjustment.id, null, 'SYNC', 'SKIPPED', v_message, v_lot, it ->> 'tracking_code',
          public.tgd_location_sync_summary(it -> 'current'), public.tgd_location_sync_summary(it -> 'targets'),
          (it ->> 'current_boxes')::numeric
        );
      end if;
    end;
  end loop;
  exit when coalesce(array_length(v_retry, 1), 0) = 0;
  end loop;

  if v_applied = 0 then
    v_eval := coalesce((
      select jsonb_agg(jsonb_build_object('deposit_line_id', ai.deposit_line_id, 'tracking_code', ai.tracking_code, 'message', ai.message))
      from public.tgd_location_count_adjustment_items ai where ai.adjustment_id = v_adjustment.id
    ), '[]'::jsonb);
    delete from public.tgd_location_count_adjustments where id = v_adjustment.id;
    return jsonb_build_object('adjustment', null, 'applied', 0, 'skipped', v_skipped, 'skipped_items', v_eval);
  end if;

  -- The deposit line's "latest location" pointer, as the pallet editor keeps it.
  update public.tgd_customer_deposit_request_lines dl
    set location_id = (select a.location_id from public.tgd_customer_deposit_line_locations a
                       where a.line_id = dl.id order by a.created_at desc limit 1)
    where dl.id = any(v_touched);

  update public.tgd_location_count_adjustments set lot_balances = v_balances
    where id = v_adjustment.id returning * into v_adjustment;

  return jsonb_build_object(
    'adjustment', jsonb_build_object('id', v_adjustment.id, 'adjustment_no', v_adjustment.adjustment_no),
    'applied', v_applied, 'skipped', v_skipped,
    'skipped_items', coalesce((
      select jsonb_agg(jsonb_build_object('deposit_line_id', ai.deposit_line_id, 'tracking_code', ai.tracking_code, 'message', ai.message))
      from public.tgd_location_count_adjustment_items ai where ai.adjustment_id = v_adjustment.id and ai.status = 'SKIPPED'
    ), '[]'::jsonb)
  );
end;
$$;

-- Internal helpers: not callable from the API.
revoke all on function public.tgd_deposit_line_location_touch() from public, anon, authenticated;
revoke all on function public.tgd_location_sync_free_slot_list(uuid) from public, anon, authenticated;
revoke all on function public.tgd_location_sync_free_slots(uuid) from public, anon, authenticated;
revoke all on function public.tgd_location_sync_free_slot(uuid) from public, anon, authenticated;
revoke all on function public.tgd_location_sync_summary(jsonb) from public, anon, authenticated;
revoke all on function public.tgd_location_sync_layout_key(jsonb) from public, anon, authenticated;
revoke all on function public.tgd_location_sync_latest_evaluate(uuid, uuid[]) from public, anon, authenticated;

-- Staff entry points (role checked inside: admin / warehouse_admin / warehouse_manager).
-- Undo is the existing tgd_undo_location_count_adjustment.
revoke all on function public.tgd_location_sync_latest_plan() from public, anon;
revoke all on function public.tgd_apply_location_sync_latest(uuid[], text, uuid) from public, anon;
grant execute on function public.tgd_location_sync_latest_plan() to authenticated;
grant execute on function public.tgd_apply_location_sync_latest(uuid[], text, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
