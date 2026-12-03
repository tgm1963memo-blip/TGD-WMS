-- Stock count: adjust pallets to what was counted ("ปรับยอดตามผลนับ").
--
-- Until now a count never changed stock; an admin fixed differences by hand
-- in the inventory pallet editor. This adds an explicit, logged action that
-- does it from the count result. It only changes pallet allocations
-- (tgd_customer_deposit_line_locations): where a lot sits and how many boxes
-- each pallet holds. The lot balance, withdrawals and billing never change --
-- a shortfall goes back to "no location yet" for the lot, an increase must
-- come out of the lot's stock that has no location.
--
-- Per count line:
--   SHORT / OVER pallet          -> SET_QTY  pallet remaining = counted
--   MISSING pallet               -> REMOVE   pallet emptied (deleted if never picked)
--   MISSING pallet + same lot found on another row -> MOVE to that row
--   lot found on a row (extra line, known tracking code) -> PLACE new pallet
--   unlocated lot counted with "found at"               -> PLACE new pallet
--   unknown pallet / unlocated lot that doesn't match   -> MANUAL (not adjusted)
--
-- Remaining on a pallet is derived (tgd_deposit_line_location_picked):
-- withdrawals without a pallet pick come out of the lot's unassigned
-- quantity first, then off the pallets. Lowering a pallet's stored boxes
-- therefore would not lower what it shows. Before touching a lot, every
-- pallet of that lot is rewritten to its direct picks + what it shows now
-- (a no-op for lots whose pallets carry no unattributed withdrawal); after
-- that, stored boxes and shown remaining move together. Every step is
-- verified against the view; anything that doesn't come out exactly is
-- rolled back for that item and reported as skipped.
--
-- Every change is logged (before/after row) so an adjustment can be undone
-- while its pallets and lots are unchanged since.

begin;

create table if not exists public.tgd_location_count_adjustments (
  id uuid primary key default gen_random_uuid(),
  adjustment_no text not null unique,
  session_id uuid not null references public.tgd_location_count_sessions(id) on delete cascade,
  reason text not null,
  lot_balances jsonb not null default '{}'::jsonb,
  created_by_profile_id uuid references public.tgd_user_profiles(id),
  created_by_email text,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by_profile_id uuid references public.tgd_user_profiles(id),
  undone_by_email text
);
create index if not exists tgd_location_count_adjustments_session_idx
  on public.tgd_location_count_adjustments (session_id, created_at desc);

-- One row per count item handled (applied or skipped).
create table if not exists public.tgd_location_count_adjustment_items (
  id uuid primary key default gen_random_uuid(),
  adjustment_id uuid not null references public.tgd_location_count_adjustments(id) on delete cascade,
  count_line_id uuid not null,
  found_line_id uuid,
  action text not null check (action in ('SET_QTY', 'REMOVE', 'MOVE', 'PLACE')),
  status text not null check (status in ('APPLIED', 'SKIPPED')),
  message text,
  deposit_line_id uuid,
  allocation_id uuid,
  tracking_code text,
  from_location_code text,
  from_pallet_no integer,
  to_location_code text,
  to_pallet_no integer,
  before_boxes numeric,
  after_boxes numeric
);
create index if not exists tgd_location_count_adjustment_items_adj_idx
  on public.tgd_location_count_adjustment_items (adjustment_id);
create index if not exists tgd_location_count_adjustment_items_line_idx
  on public.tgd_location_count_adjustment_items (count_line_id);

-- Row-level change log for undo, in the order applied.
create table if not exists public.tgd_location_count_adjustment_changes (
  seq bigserial primary key,
  adjustment_id uuid not null references public.tgd_location_count_adjustments(id) on delete cascade,
  allocation_id uuid not null,
  op text not null check (op in ('INSERT', 'UPDATE', 'DELETE')),
  before_row jsonb,
  after_row jsonb,
  direct_picked_boxes numeric not null default 0
);
create index if not exists tgd_location_count_adjustment_changes_adj_idx
  on public.tgd_location_count_adjustment_changes (adjustment_id, seq);

alter table public.tgd_location_count_adjustments enable row level security;
alter table public.tgd_location_count_adjustment_items enable row level security;
alter table public.tgd_location_count_adjustment_changes enable row level security;
revoke all on public.tgd_location_count_adjustments from public, anon, authenticated;
revoke all on public.tgd_location_count_adjustment_items from public, anon, authenticated;
revoke all on public.tgd_location_count_adjustment_changes from public, anon, authenticated;
revoke all on sequence public.tgd_location_count_adjustment_changes_seq_seq from public, anon, authenticated;

-- Same roles as the inventory pallet editor and "reviewed".
create or replace function public.tgd_location_count_assert_adjuster()
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null or not public.tgd_current_user_is_active()
    or public.tgd_current_user_role() not in ('admin', 'warehouse_admin', 'warehouse_manager') then
    raise exception 'เฉพาะแอดมิน/หัวหน้าคลังเท่านั้นที่ปรับยอดตามผลนับได้';
  end if;
end;
$$;

-- Boxes picked straight off a pallet (withdrawal pallet picks).
create or replace function public.tgd_location_count_direct_picked(p_allocation_id uuid)
returns table (boxes numeric, weight numeric, picks integer)
language sql stable security definer set search_path = public
as $$
  select coalesce(sum(coalesce(boxes, 0)), 0), coalesce(sum(coalesce(weight, 0)), 0), count(*)::integer
  from public.tgd_customer_withdrawal_line_pallet_picks where deposit_line_location_id = p_allocation_id;
$$;

-- What a pallet shows as remaining right now (null when it has no box count).
create or replace function public.tgd_location_count_alloc_remaining(p_allocation_id uuid)
returns numeric
language sql stable security definer set search_path = public
as $$
  select case when a.boxes is null then null else greatest(a.boxes - coalesce(p.picked_boxes, 0), 0) end
  from public.tgd_customer_deposit_line_locations a
  left join public.tgd_deposit_line_location_picked p on p.allocation_id = a.id
  where a.id = p_allocation_id;
$$;

-- Boxes still on all pallets of a lot.
create or replace function public.tgd_location_count_lot_located(p_deposit_line_id uuid)
returns numeric
language sql stable security definer set search_path = public
as $$
  select coalesce(sum(greatest(a.boxes - coalesce(p.picked_boxes, 0), 0)), 0)
  from public.tgd_customer_deposit_line_locations a
  left join public.tgd_deposit_line_location_picked p on p.allocation_id = a.id
  where a.line_id = p_deposit_line_id and a.boxes is not null;
$$;

-- Lowest free pallet slot on a row (same "occupied" rule as the pallet editor).
create or replace function public.tgd_location_count_free_slot(p_location_id uuid)
returns integer
language sql stable security definer set search_path = public
as $$
  select min(n)::integer
  from public.tgd_locations l
  cross join lateral generate_series(1, coalesce(l.capacity, 0)) n
  where l.id = p_location_id
    and not exists (
      select 1 from public.tgd_customer_deposit_line_locations a
      where a.location_id = p_location_id and a.pallet_no = n
        and (a.boxes is null or a.boxes > coalesce((select sum(pk.boxes)
          from public.tgd_customer_withdrawal_line_pallet_picks pk where pk.deposit_line_location_id = a.id), 0))
    );
$$;

create or replace function public.tgd_location_count_kg_per_box(p_deposit_line_id uuid)
returns numeric
language sql stable security definer set search_path = public
as $$
  select case
    when coalesce(dl.actual_boxes, dl.expected_boxes, 0) > 0
      then coalesce(dl.actual_weight, dl.expected_weight, 0) / coalesce(dl.actual_boxes, dl.expected_boxes)
    else coalesce(dl.weight_per_box, 0)
  end
  from public.tgd_customer_deposit_request_lines dl where dl.id = p_deposit_line_id;
$$;

create or replace function public.tgd_location_count_adjust_log(
  p_adjustment_id uuid, p_allocation_id uuid, p_op text, p_before jsonb
) returns void
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.tgd_location_count_adjustment_changes (adjustment_id, allocation_id, op, before_row, after_row, direct_picked_boxes)
  values (
    p_adjustment_id, p_allocation_id, p_op, p_before,
    (select to_jsonb(a) from public.tgd_customer_deposit_line_locations a where a.id = p_allocation_id),
    (select d.boxes from public.tgd_location_count_direct_picked(p_allocation_id) d)
  );
end;
$$;

-- Evaluate every adjustable item of a session against stock right now.
-- p_selected: the item keys that will be applied (null = every READY item);
-- only those draw on / give back the lot's stock with no location.
-- Returns { items: [...], balances: { deposit_line_id: balance_boxes } }.
create or replace function public.tgd_location_count_adjust_evaluate(
  p_session_id uuid, p_scope uuid, p_selected uuid[] default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_balances jsonb := '{}'::jsonb;
  v_avail jsonb := '{}'::jsonb;
  v_items jsonb := '[]'::jsonb;
  r record;
  v_alloc public.tgd_customer_deposit_line_locations;
  v_direct record;
  v_current numeric;
  v_status text;
  v_reason text;
  v_delta numeric;
  v_free numeric;
  v_lot text;
  v_selected boolean;
begin
  with lots as (
    select distinct deposit_line_id from public.tgd_location_count_lines
    where session_id = p_session_id and deposit_line_id is not null
  )
  select coalesce(jsonb_object_agg(b.deposit_line_id::text, coalesce(b.balance_boxes, 0)), '{}'::jsonb)
  into v_balances
  from public.tgd_get_all_customer_stock_balances(current_date) b
  join lots on lots.deposit_line_id = b.deposit_line_id;

  select coalesce(jsonb_object_agg(k, greatest((v)::numeric - public.tgd_location_count_lot_located(k::uuid), 0)), '{}'::jsonb)
  into v_avail
  from jsonb_each_text(v_balances) as t(k, v);

  for r in
    with lines as (
      select l.*, coalesce(c.customer_name, c.name, c.customer_code) as customer_name
      from public.tgd_location_count_lines l
      left join public.tgd_customers c on c.id = l.customer_id
      where l.session_id = p_session_id
        and (p_scope is null or l.customer_id is null or l.customer_id = p_scope)
    ),
    missing as (
      select l.id, l.deposit_line_id,
        row_number() over (partition by l.deposit_line_id order by l.location_code, l.pallet_no, l.id) as rn
      from lines l join public.tgd_customer_deposit_line_locations a on a.id = l.allocation_id
      where l.result = 'MISSING' and a.boxes is not null and l.deposit_line_id is not null
    ),
    found as (
      select l.id, l.deposit_line_id,
        row_number() over (partition by l.deposit_line_id order by l.counted_at, l.id) as rn
      from lines l
      where l.result = 'UNEXPECTED' and l.location_id is not null and l.deposit_line_id is not null
        and coalesce(l.counted_boxes, 0) > 0
    ),
    pairs as (
      select m.id as missing_id, f.id as found_id
      from missing m join found f on f.deposit_line_id = m.deposit_line_id and f.rn = m.rn
    ),
    items as (
      -- Pallets the system expected on the row.
      select l.id as item_key, f.id as found_line_id,
        case when f.id is not null then 'MOVE' when l.result = 'MISSING' then 'REMOVE' else 'SET_QTY' end as action,
        l.result, l.deposit_line_id, l.allocation_id, l.tracking_code, l.product_name, l.customer_product_code,
        l.lot_no, l.customer_name,
        l.location_id as from_location_id, l.location_code as from_location_code, l.pallet_no as from_pallet_no,
        f.location_id as to_location_id, f.location_code as to_location_code,
        l.expected_boxes,
        case when f.id is not null then f.counted_boxes when l.result = 'MISSING' then 0 else l.counted_boxes end as target_boxes,
        l.counted_boxes, coalesce(f.counted_at, l.counted_at) as counted_at,
        null::text as manual_reason
      from lines l
      left join pairs p on p.missing_id = l.id
      left join lines f on f.id = p.found_id
      where l.location_id is not null and l.result in ('SHORT', 'OVER', 'MISSING')

      union all
      -- A known lot found on a row it isn't recorded on.
      select l.id, null, 'PLACE', l.result, l.deposit_line_id, null, l.tracking_code, l.product_name,
        l.customer_product_code, l.lot_no, l.customer_name,
        null, null, null, l.location_id, l.location_code,
        0, l.counted_boxes, l.counted_boxes, l.counted_at,
        case when coalesce(l.counted_boxes, 0) <= 0 then 'ไม่มีจำนวนกล่องที่นับได้' end
      from lines l
      where l.result = 'UNEXPECTED' and l.location_id is not null and l.deposit_line_id is not null
        and not exists (select 1 from pairs p where p.found_id = l.id)

      union all
      -- A pallet the system doesn't know.
      select l.id, null, 'MANUAL', l.result, null, null, l.tracking_code, l.product_name,
        l.customer_product_code, l.lot_no, l.customer_name,
        null, null, null, l.location_id, l.location_code,
        0, null, l.counted_boxes, l.counted_at,
        'ไม่อยู่ในระบบ — ไม่รู้ว่าเป็นของ lot ไหน ต้องตรวจสอบเอง'
      from lines l
      where l.result = 'UNEXPECTED' and l.location_id is not null and l.deposit_line_id is null

      union all
      -- Stock with no location: placed where it was found, else only reported.
      select l.id, null,
        case when l.found_location_id is not null and coalesce(l.counted_boxes, 0) > 0 then 'PLACE' else 'MANUAL' end,
        l.result, l.deposit_line_id, null, l.tracking_code, l.product_name,
        l.customer_product_code, l.lot_no, l.customer_name,
        null, null, null, l.found_location_id, l.found_location_code,
        l.expected_boxes,
        case when l.found_location_id is not null and coalesce(l.counted_boxes, 0) > 0 then l.counted_boxes end,
        l.counted_boxes, l.counted_at,
        case when l.found_location_id is not null and coalesce(l.counted_boxes, 0) > 0 then null
          else 'ยอดที่ยังไม่มี Location ไม่ตรง — ตรวจใบรับเข้า/ใบเบิก' end
      from lines l
      where l.location_id is null and l.deposit_line_id is not null
        and ((l.found_location_id is not null and coalesce(l.counted_boxes, 0) > 0) or l.result <> 'MATCH')
    )
    select i.*,
      -- Increases draw on the lot's stock with no location: give back first.
      (i.action = 'PLACE' or (i.action in ('SET_QTY', 'MOVE') and coalesce(i.target_boxes, 0) > coalesce(i.expected_boxes, 0))) as is_increase,
      exists (
        select 1 from public.tgd_location_count_adjustment_items ai
        join public.tgd_location_count_adjustments ad on ad.id = ai.adjustment_id
        where ai.count_line_id = i.item_key and ai.status = 'APPLIED' and ad.undone_at is null
      ) as done
    from items i
    order by is_increase, counted_at, item_key
  loop
    v_status := 'READY';
    v_reason := null;
    v_delta := 0;
    v_current := null;
    v_lot := r.deposit_line_id::text;
    v_selected := p_selected is null or r.item_key = any(p_selected);

    if r.done then
      v_status := 'DONE';
    elsif r.action = 'MANUAL' or r.manual_reason is not null then
      v_status := 'MANUAL';
      v_reason := coalesce(r.manual_reason, 'ต้องตรวจสอบเอง');
    elsif r.action in ('SET_QTY', 'REMOVE', 'MOVE') then
      select * into v_alloc from public.tgd_customer_deposit_line_locations where id = r.allocation_id;
      if r.allocation_id is null or not found then
        v_status := 'STALE'; v_reason := 'พาเลทถูกลบหลังนับ';
      elsif v_alloc.location_id is distinct from r.from_location_id or v_alloc.pallet_no is distinct from r.from_pallet_no then
        v_status := 'STALE'; v_reason := 'พาเลทถูกย้ายหลังนับ';
      elsif v_alloc.boxes is null then
        select * into v_direct from public.tgd_location_count_direct_picked(v_alloc.id);
        if r.action <> 'REMOVE' or v_direct.picks > 0 then
          v_status := 'MANUAL'; v_reason := 'พาเลทนี้ไม่ได้ระบุจำนวนกล่อง';
        end if;
      else
        v_current := public.tgd_location_count_alloc_remaining(v_alloc.id);
        if v_current is distinct from r.expected_boxes then
          v_status := 'STALE';
          v_reason := format('ยอดบนพาเลทเปลี่ยนหลังนับ (ตอนนี้ %s กล่อง)', v_current);
        else
          v_delta := coalesce(r.target_boxes, 0) - v_current;
        end if;
      end if;
    else -- PLACE
      v_delta := coalesce(r.target_boxes, 0);
    end if;

    if v_status = 'READY' and r.action in ('MOVE', 'PLACE') and public.tgd_location_count_free_slot(r.to_location_id) is null then
      v_status := 'MANUAL'; v_reason := format('แถว %s ไม่มีช่องพาเลทว่าง', r.to_location_code);
    end if;

    if v_status = 'READY' and v_delta > 0 and v_lot is not null then
      v_free := coalesce((v_avail ->> v_lot)::numeric, 0);
      if v_delta > v_free then
        v_status := 'MANUAL';
        v_reason := format('นับได้เกินยอดคงเหลือที่ยังไม่มี Location ของ lot นี้ (มี %s กล่อง) — ตรวจใบรับเข้า/ใบเบิก', v_free);
      elsif v_selected then
        v_avail := jsonb_set(v_avail, array[v_lot], to_jsonb(v_free - v_delta));
      end if;
    elsif v_status = 'READY' and v_delta < 0 and v_selected and v_lot is not null then
      v_avail := jsonb_set(v_avail, array[v_lot], to_jsonb(coalesce((v_avail ->> v_lot)::numeric, 0) - v_delta));
    end if;

    v_items := v_items || jsonb_build_object(
      'key', r.item_key, 'found_line_id', r.found_line_id, 'action', r.action, 'result', r.result,
      'status', v_status, 'reason', v_reason,
      'deposit_line_id', r.deposit_line_id, 'allocation_id', r.allocation_id,
      'tracking_code', r.tracking_code, 'product_name', r.product_name,
      'customer_product_code', r.customer_product_code, 'lot_no', r.lot_no, 'customer_name', r.customer_name,
      'from_location_code', r.from_location_code, 'from_pallet_no', r.from_pallet_no,
      'to_location_id', r.to_location_id, 'to_location_code', r.to_location_code,
      'expected_boxes', r.expected_boxes, 'counted_boxes', r.counted_boxes,
      'current_boxes', v_current, 'target_boxes', r.target_boxes, 'delta_boxes', v_delta,
      'is_increase', r.is_increase
    );
  end loop;

  return jsonb_build_object('items', v_items, 'balances', v_balances);
end;
$$;

-- Rewrite a lot's pallets so stored boxes = direct picks + what each shows
-- now (see header). Verified: nothing a pallet shows may change.
create or replace function public.tgd_location_count_adjust_normalize(p_adjustment_id uuid, p_deposit_line_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  a record;
  v_before jsonb;
  v_new_boxes numeric;
  v_new_weight numeric;
  v_shown jsonb := '{}'::jsonb;
begin
  for a in
    select al.*, coalesce(p.picked_boxes, 0) as eff_boxes, coalesce(p.picked_weight, 0) as eff_weight,
      d.boxes as dir_boxes, d.weight as dir_weight
    from public.tgd_customer_deposit_line_locations al
    left join public.tgd_deposit_line_location_picked p on p.allocation_id = al.id
    cross join lateral public.tgd_location_count_direct_picked(al.id) d
    where al.line_id = p_deposit_line_id and al.boxes is not null
    order by al.id
  loop
    v_shown := v_shown || jsonb_build_object(a.id::text, greatest(a.boxes - a.eff_boxes, 0));
    v_new_boxes := a.dir_boxes + greatest(a.boxes - a.eff_boxes, 0);
    v_new_weight := case when a.weight is null then null else a.dir_weight + greatest(a.weight - a.eff_weight, 0) end;
    if v_new_boxes is distinct from a.boxes or v_new_weight is distinct from a.weight then
      select to_jsonb(x) into v_before from public.tgd_customer_deposit_line_locations x where x.id = a.id;
      update public.tgd_customer_deposit_line_locations set boxes = v_new_boxes, weight = v_new_weight where id = a.id;
      perform public.tgd_location_count_adjust_log(p_adjustment_id, a.id, 'UPDATE', v_before);
    end if;
  end loop;

  if exists (
    select 1 from jsonb_each_text(v_shown) s(k, v)
    where public.tgd_location_count_alloc_remaining(s.k::uuid) is distinct from s.v::numeric
  ) then
    raise exception 'คำนวณยอดพาเลทของ lot นี้ใหม่ไม่ได้ — ต้องแก้เอง';
  end if;
end;
$$;

-- Read-only: what "adjust" would do for a session right now, plus history.
create or replace function public.tgd_location_count_adjust_plan(p_session_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_scope uuid;
  v_session public.tgd_location_count_sessions;
begin
  perform public.tgd_location_count_assert_adjuster();
  v_scope := public.tgd_current_user_role_customer_scope();
  select * into v_session from public.tgd_location_count_sessions where id = p_session_id;
  if not found then raise exception 'ไม่พบรอบนับ'; end if;

  return jsonb_build_object(
    'session_status', v_session.status,
    'items', (public.tgd_location_count_adjust_evaluate(p_session_id, v_scope, null)) -> 'items',
    'history', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', ad.id, 'adjustment_no', ad.adjustment_no, 'reason', ad.reason,
        'created_at', ad.created_at,
        'created_by', coalesce(nullif(split_part(coalesce(ad.created_by_email, ''), '@', 1), ''), '-'),
        'undone_at', ad.undone_at,
        'undone_by', nullif(split_part(coalesce(ad.undone_by_email, ''), '@', 1), ''),
        'items', coalesce((
          select jsonb_agg(jsonb_build_object(
            'count_line_id', ai.count_line_id, 'action', ai.action, 'status', ai.status, 'message', ai.message,
            'tracking_code', ai.tracking_code,
            'from_location_code', ai.from_location_code, 'from_pallet_no', ai.from_pallet_no,
            'to_location_code', ai.to_location_code, 'to_pallet_no', ai.to_pallet_no,
            'before_boxes', ai.before_boxes, 'after_boxes', ai.after_boxes
          ) order by ai.status, ai.tracking_code)
          from public.tgd_location_count_adjustment_items ai where ai.adjustment_id = ad.id
        ), '[]'::jsonb)
      ) order by ad.created_at desc)
      from public.tgd_location_count_adjustments ad where ad.session_id = p_session_id
    ), '[]'::jsonb)
  );
end;
$$;

-- Apply the chosen items. Each item runs in its own sub-transaction: one
-- that can't be done exactly is rolled back and reported, the rest go on.
create or replace function public.tgd_apply_location_count_adjustments(
  p_session_id uuid, p_item_keys uuid[], p_reason text,
  p_mark_reviewed boolean default false, p_actor_profile_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_scope uuid;
  v_session public.tgd_location_count_sessions;
  v_email text;
  v_profile_id uuid;
  v_eval jsonb;
  v_balances jsonb;
  v_adjustment public.tgd_location_count_adjustments;
  v_prefix text;
  v_seq integer;
  it jsonb;
  v_lot uuid;
  v_bad_lots uuid[] := '{}';
  v_alloc public.tgd_customer_deposit_line_locations;
  v_direct record;
  v_before jsonb;
  v_target numeric;
  v_kg numeric;
  v_slot integer;
  v_alloc_id uuid;
  v_to_pallet integer;
  v_after numeric;
  v_applied integer := 0;
  v_skipped integer := 0;
  v_message text;
  v_touched uuid[] := '{}';
begin
  perform public.tgd_location_count_assert_adjuster();
  v_scope := public.tgd_current_user_role_customer_scope();
  if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'กรุณาใส่เหตุผลการปรับ'; end if;
  if coalesce(array_length(p_item_keys, 1), 0) = 0 then raise exception 'กรุณาเลือกรายการที่จะปรับ'; end if;

  select * into v_session from public.tgd_location_count_sessions where id = p_session_id for update;
  if not found then raise exception 'ไม่พบรอบนับ'; end if;
  if v_session.status = 'CANCELLED' then raise exception 'รอบนับนี้ถูกยกเลิกแล้ว'; end if;

  select id, email into v_profile_id, v_email from public.tgd_user_profiles
    where id = coalesce(p_actor_profile_id, (select id from public.tgd_user_profiles where auth_user_id = auth.uid() limit 1));
  v_email := coalesce(v_email, auth.jwt() ->> 'email');

  -- Same lock order as the pallet editor: deposit lines, then locations.
  perform 1 from public.tgd_customer_deposit_request_lines dl
    where dl.id in (select l.deposit_line_id from public.tgd_location_count_lines l
                    where l.session_id = p_session_id and l.id = any(p_item_keys))
    order by dl.id for update;
  perform 1 from public.tgd_locations loc
    where loc.id in (
      select x from public.tgd_location_count_lines l,
        lateral unnest(array[l.location_id, l.found_location_id]) x
      where l.session_id = p_session_id and l.deposit_line_id in (
        select l2.deposit_line_id from public.tgd_location_count_lines l2
        where l2.session_id = p_session_id and l2.id = any(p_item_keys))
    )
    order by loc.id for update;

  v_eval := public.tgd_location_count_adjust_evaluate(p_session_id, v_scope, p_item_keys);
  v_balances := v_eval -> 'balances';

  perform pg_advisory_xact_lock(hashtext('tgd_location_count_adjustments'));
  v_prefix := 'ADJ-' || to_char(now() at time zone 'Asia/Bangkok', 'YYYYMMDD') || '-';
  select coalesce(max(substring(adjustment_no from length(v_prefix) + 1)::integer), 0) + 1 into v_seq
    from public.tgd_location_count_adjustments where adjustment_no like v_prefix || '%';
  insert into public.tgd_location_count_adjustments (adjustment_no, session_id, reason, created_by_profile_id, created_by_email)
  values (v_prefix || lpad(v_seq::text, 4, '0'), p_session_id, btrim(p_reason), v_profile_id, v_email)
  returning * into v_adjustment;

  -- Rewrite each lot's pallets once, before any item of that lot.
  for v_lot in
    select distinct (i ->> 'deposit_line_id')::uuid
    from jsonb_array_elements(v_eval -> 'items') i
    where i ->> 'status' = 'READY' and (i ->> 'key')::uuid = any(p_item_keys) and i ->> 'deposit_line_id' is not null
  loop
    begin
      perform public.tgd_location_count_adjust_normalize(v_adjustment.id, v_lot);
    exception when others then
      v_bad_lots := v_bad_lots || v_lot;
    end;
  end loop;

  -- Items come ordered: everything that gives stock back first.
  for it in
    select i from jsonb_array_elements(v_eval -> 'items') i
    where (i ->> 'key')::uuid = any(p_item_keys)
  loop
    if it ->> 'status' <> 'READY' then
      continue;
    end if;
    v_lot := (it ->> 'deposit_line_id')::uuid;
    v_target := (it ->> 'target_boxes')::numeric;
    v_alloc_id := (it ->> 'allocation_id')::uuid;
    v_to_pallet := null;
    v_after := null;
    v_message := null;

    begin
      if v_lot = any(v_bad_lots) then
        raise exception 'คำนวณยอดพาเลทของ lot นี้ใหม่ไม่ได้ — ต้องแก้เอง';
      end if;
      v_kg := coalesce(public.tgd_location_count_kg_per_box(v_lot), 0);

      if it ->> 'action' in ('SET_QTY', 'REMOVE', 'MOVE') then
        select * into v_alloc from public.tgd_customer_deposit_line_locations where id = v_alloc_id for update;
        if not found then raise exception 'ไม่พบพาเลท'; end if;
        select * into v_direct from public.tgd_location_count_direct_picked(v_alloc_id);
        v_before := to_jsonb(v_alloc);

        if it ->> 'action' = 'REMOVE' and v_direct.picks = 0 then
          delete from public.tgd_customer_deposit_line_locations where id = v_alloc_id;
          insert into public.tgd_location_count_adjustment_changes (adjustment_id, allocation_id, op, before_row, after_row, direct_picked_boxes)
          values (v_adjustment.id, v_alloc_id, 'DELETE', v_before, null, 0);
          v_after := 0;
        else
          if it ->> 'action' = 'MOVE' then
            v_slot := public.tgd_location_count_free_slot((it ->> 'to_location_id')::uuid);
            if v_slot is null then raise exception 'แถว % ไม่มีช่องพาเลทว่าง', it ->> 'to_location_code'; end if;
            update public.tgd_customer_deposit_line_locations
              set location_id = (it ->> 'to_location_id')::uuid, pallet_no = v_slot
              where id = v_alloc_id;
            v_to_pallet := v_slot;
          end if;
          update public.tgd_customer_deposit_line_locations
            set boxes = v_direct.boxes + coalesce(v_target, 0),
                weight = case when weight is null then null else round(v_direct.weight + coalesce(v_target, 0) * v_kg, 2) end
            where id = v_alloc_id;
          perform public.tgd_location_count_adjust_log(v_adjustment.id, v_alloc_id, 'UPDATE', v_before);
          v_after := public.tgd_location_count_alloc_remaining(v_alloc_id);
          if v_after is distinct from coalesce(v_target, 0) then
            raise exception 'ยอดบนพาเลทหลังปรับไม่ตรง (ได้ % กล่อง)', v_after;
          end if;
        end if;
      else -- PLACE
        v_slot := public.tgd_location_count_free_slot((it ->> 'to_location_id')::uuid);
        if v_slot is null then raise exception 'แถว % ไม่มีช่องพาเลทว่าง', it ->> 'to_location_code'; end if;
        insert into public.tgd_customer_deposit_line_locations (line_id, location_id, pallet_no, boxes, weight, created_by_email)
        values (v_lot, (it ->> 'to_location_id')::uuid, v_slot, v_target, round(v_target * v_kg, 2), v_email)
        returning id into v_alloc_id;
        perform public.tgd_location_count_adjust_log(v_adjustment.id, v_alloc_id, 'INSERT', null);
        v_to_pallet := v_slot;
        v_after := public.tgd_location_count_alloc_remaining(v_alloc_id);
        if v_after is distinct from v_target then
          raise exception 'ยอดบนพาเลทหลังปรับไม่ตรง (ได้ % กล่อง)', v_after;
        end if;
      end if;

      -- Never more on pallets than the lot holds.
      if public.tgd_location_count_lot_located(v_lot) > coalesce((v_balances ->> v_lot::text)::numeric, 0) + 0.0001 then
        raise exception 'ยอดบนพาเลทจะเกินยอดคงเหลือของ lot';
      end if;

      insert into public.tgd_location_count_adjustment_items (
        adjustment_id, count_line_id, found_line_id, action, status, deposit_line_id, allocation_id, tracking_code,
        from_location_code, from_pallet_no, to_location_code, to_pallet_no, before_boxes, after_boxes
      ) values (
        v_adjustment.id, (it ->> 'key')::uuid, (it ->> 'found_line_id')::uuid, it ->> 'action', 'APPLIED',
        v_lot, v_alloc_id, it ->> 'tracking_code',
        it ->> 'from_location_code', (it ->> 'from_pallet_no')::integer, it ->> 'to_location_code', v_to_pallet,
        coalesce((it ->> 'current_boxes')::numeric, (it ->> 'expected_boxes')::numeric), v_after
      );
      v_applied := v_applied + 1;
      v_touched := v_touched || v_lot;
    exception when others then
      get stacked diagnostics v_message = message_text;
      v_skipped := v_skipped + 1;
      insert into public.tgd_location_count_adjustment_items (
        adjustment_id, count_line_id, found_line_id, action, status, message, deposit_line_id, allocation_id,
        tracking_code, from_location_code, from_pallet_no, to_location_code, before_boxes
      ) values (
        v_adjustment.id, (it ->> 'key')::uuid, (it ->> 'found_line_id')::uuid, it ->> 'action', 'SKIPPED', v_message,
        v_lot, (it ->> 'allocation_id')::uuid, it ->> 'tracking_code',
        it ->> 'from_location_code', (it ->> 'from_pallet_no')::integer, it ->> 'to_location_code',
        coalesce((it ->> 'current_boxes')::numeric, (it ->> 'expected_boxes')::numeric)
      );
    end;
  end loop;

  if v_applied = 0 then
    -- Nothing changed: keep no adjustment, report why.
    v_eval := coalesce((
      select jsonb_agg(jsonb_build_object('key', ai.count_line_id, 'tracking_code', ai.tracking_code, 'message', ai.message))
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

  update public.tgd_location_count_adjustments
    set lot_balances = (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(v_balances) e(k, v)
                        where k::uuid = any(v_touched))
    where id = v_adjustment.id
    returning * into v_adjustment;

  if p_mark_reviewed and v_session.status = 'SUBMITTED' then
    update public.tgd_location_count_sessions
      set status = 'REVIEWED', reviewed_at = now(), reviewed_by_profile_id = v_profile_id,
          review_note = coalesce(nullif(btrim(review_note), ''), v_adjustment.adjustment_no || ': ' || btrim(p_reason))
      where id = p_session_id;
  end if;

  return jsonb_build_object(
    'adjustment', jsonb_build_object('id', v_adjustment.id, 'adjustment_no', v_adjustment.adjustment_no),
    'applied', v_applied, 'skipped', v_skipped,
    'skipped_items', coalesce((
      select jsonb_agg(jsonb_build_object('key', ai.count_line_id, 'tracking_code', ai.tracking_code, 'message', ai.message))
      from public.tgd_location_count_adjustment_items ai where ai.adjustment_id = v_adjustment.id and ai.status = 'SKIPPED'
    ), '[]'::jsonb)
  );
end;
$$;

-- Undo an adjustment: only while every pallet it touched is exactly as it
-- left it and its lots' balances haven't moved (no withdrawal since).
create or replace function public.tgd_undo_location_count_adjustment(
  p_adjustment_id uuid, p_actor_profile_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_adjustment public.tgd_location_count_adjustments;
  v_profile_id uuid;
  v_email text;
  c record;
  v_current public.tgd_customer_deposit_line_locations;
  v_lots uuid[];
  v_changed text;
begin
  perform public.tgd_location_count_assert_adjuster();
  select * into v_adjustment from public.tgd_location_count_adjustments where id = p_adjustment_id for update;
  if not found then raise exception 'ไม่พบรายการปรับ'; end if;
  if v_adjustment.undone_at is not null then raise exception 'รายการปรับนี้ถูกย้อนไปแล้ว'; end if;

  select id, email into v_profile_id, v_email from public.tgd_user_profiles
    where id = coalesce(p_actor_profile_id, (select id from public.tgd_user_profiles where auth_user_id = auth.uid() limit 1));
  v_email := coalesce(v_email, auth.jwt() ->> 'email');

  select array_agg(k::uuid) into v_lots from jsonb_object_keys(v_adjustment.lot_balances) k;
  perform 1 from public.tgd_customer_deposit_request_lines where id = any(v_lots) order by id for update;

  select string_agg(dl.tracking_code, ', ') into v_changed
  from jsonb_each_text(v_adjustment.lot_balances) e(k, v)
  join public.tgd_customer_deposit_request_lines dl on dl.id = e.k::uuid
  left join public.tgd_get_all_customer_stock_balances(current_date) b on b.deposit_line_id = e.k::uuid
  where coalesce(b.balance_boxes, 0) is distinct from e.v::numeric;
  if v_changed is not null then
    raise exception 'ย้อนไม่ได้: มีการรับเข้า/เบิก lot % หลังปรับ', v_changed;
  end if;

  for c in select * from public.tgd_location_count_adjustment_changes where adjustment_id = p_adjustment_id order by seq desc loop
    select * into v_current from public.tgd_customer_deposit_line_locations where id = c.allocation_id for update;
    if c.op = 'DELETE' then
      if found then raise exception 'ย้อนไม่ได้: พาเลทถูกสร้างใหม่หลังปรับ'; end if;
      insert into public.tgd_customer_deposit_line_locations
        select * from jsonb_populate_record(null::public.tgd_customer_deposit_line_locations, c.before_row);
    else
      if not found
        or v_current.location_id is distinct from (c.after_row ->> 'location_id')::uuid
        or v_current.pallet_no is distinct from (c.after_row ->> 'pallet_no')::integer
        or v_current.boxes is distinct from (c.after_row ->> 'boxes')::numeric
        or v_current.weight is distinct from (c.after_row ->> 'weight')::numeric
        or (select d.boxes from public.tgd_location_count_direct_picked(c.allocation_id) d) is distinct from c.direct_picked_boxes
      then
        raise exception 'ย้อนไม่ได้: พาเลท % ถูกแก้ไขหรือเบิกหลังปรับ',
          coalesce((select coalesce(l.code, l.location_code) || '-' || lpad(coalesce(v_current.pallet_no, (c.after_row ->> 'pallet_no')::integer)::text, 2, '0')
                    from public.tgd_locations l where l.id = coalesce(v_current.location_id, (c.after_row ->> 'location_id')::uuid)), '');
      end if;
      if c.op = 'INSERT' then
        if exists (select 1 from public.tgd_customer_withdrawal_line_pallet_picks where deposit_line_location_id = c.allocation_id) then
          raise exception 'ย้อนไม่ได้: มีการเบิกจากพาเลทที่วางใหม่แล้ว';
        end if;
        delete from public.tgd_customer_deposit_line_locations where id = c.allocation_id;
      else
        update public.tgd_customer_deposit_line_locations
          set location_id = (c.before_row ->> 'location_id')::uuid,
              pallet_no = (c.before_row ->> 'pallet_no')::integer,
              boxes = (c.before_row ->> 'boxes')::numeric,
              weight = (c.before_row ->> 'weight')::numeric
          where id = c.allocation_id;
      end if;
    end if;
  end loop;

  update public.tgd_customer_deposit_request_lines dl
    set location_id = (select a.location_id from public.tgd_customer_deposit_line_locations a
                       where a.line_id = dl.id order by a.created_at desc limit 1)
    where dl.id = any(v_lots);

  update public.tgd_location_count_adjustments
    set undone_at = now(), undone_by_profile_id = v_profile_id, undone_by_email = v_email
    where id = p_adjustment_id;

  return jsonb_build_object('id', p_adjustment_id, 'adjustment_no', v_adjustment.adjustment_no, 'undone', true);
end;
$$;

-- Internal helpers: not callable from the API.
revoke all on function public.tgd_location_count_direct_picked(uuid) from public, anon, authenticated;
revoke all on function public.tgd_location_count_alloc_remaining(uuid) from public, anon, authenticated;
revoke all on function public.tgd_location_count_lot_located(uuid) from public, anon, authenticated;
revoke all on function public.tgd_location_count_free_slot(uuid) from public, anon, authenticated;
revoke all on function public.tgd_location_count_kg_per_box(uuid) from public, anon, authenticated;
revoke all on function public.tgd_location_count_adjust_log(uuid, uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.tgd_location_count_adjust_evaluate(uuid, uuid, uuid[]) from public, anon, authenticated;
revoke all on function public.tgd_location_count_adjust_normalize(uuid, uuid) from public, anon, authenticated;

-- Staff entry points (role checked inside: admin / warehouse_admin / warehouse_manager).
revoke all on function public.tgd_location_count_assert_adjuster() from public, anon;
revoke all on function public.tgd_location_count_adjust_plan(uuid) from public, anon;
revoke all on function public.tgd_apply_location_count_adjustments(uuid, uuid[], text, boolean, uuid) from public, anon;
revoke all on function public.tgd_undo_location_count_adjustment(uuid, uuid) from public, anon;
grant execute on function public.tgd_location_count_assert_adjuster() to authenticated;
grant execute on function public.tgd_location_count_adjust_plan(uuid) to authenticated;
grant execute on function public.tgd_apply_location_count_adjustments(uuid, uuid[], text, boolean, uuid) to authenticated;
grant execute on function public.tgd_undo_location_count_adjustment(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
