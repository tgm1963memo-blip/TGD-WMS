-- Correct a counted pallet's tracking code (and boxes / kg / note) after
-- the count. Counters mistype codes (FR26117001 for FR261117001) or put a
-- value in the wrong field, so the line shows as "not in the system".
--
-- Only lines the system did not expect on the row (allocation_id is null,
-- on a location) can be corrected: their product and lot come from what was
-- typed. Pallets the system expected keep the system's tracking code.
-- Each correction re-matches the lot by tracking code and is logged with
-- the line before and after. A line already used by an applied (not undone)
-- adjustment cannot be corrected until that adjustment is undone.
--
-- Additive and idempotent: one new table, three new columns, three new
-- functions.

begin;

alter table public.tgd_location_count_lines add column if not exists edited_at timestamptz;
alter table public.tgd_location_count_lines add column if not exists edited_by_email text;
alter table public.tgd_location_count_lines add column if not exists edit_reason text;

create table if not exists public.tgd_location_count_line_edits (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.tgd_location_count_sessions(id) on delete cascade,
  line_id uuid not null references public.tgd_location_count_lines(id) on delete cascade,
  reason text not null,
  before_line jsonb not null,
  after_line jsonb not null,
  edited_by_profile_id uuid references public.tgd_user_profiles(id),
  edited_by_email text,
  edited_at timestamptz not null default now()
);
create index if not exists tgd_location_count_line_edits_line_idx
  on public.tgd_location_count_line_edits (line_id, edited_at desc);

alter table public.tgd_location_count_line_edits enable row level security;
revoke all on public.tgd_location_count_line_edits from public, anon, authenticated;

-- True when b is a one-character insert, delete or replace away from a.
create or replace function public.tgd_location_count_one_edit_apart(a text, b text)
returns boolean
language sql immutable
as $$
  select case
    when a is null or b is null or a = b then false
    when length(a) = length(b) then
      (select count(*) from generate_series(1, length(a)) i where substr(a, i, 1) <> substr(b, i, 1)) = 1
    when length(a) = length(b) + 1 then
      exists (select 1 from generate_series(1, length(a)) i where overlay(a placing '' from i for 1) = b)
    when length(b) = length(a) + 1 then
      exists (select 1 from generate_series(1, length(b)) i where overlay(b placing '' from i for 1) = a)
    else false
  end;
$$;

-- Lots whose tracking code equals the query or is one typo away from it,
-- with product, LOT, customer, received boxes and boxes on pallets now.
create or replace function public.tgd_location_count_suggest_tracking(p_code text)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_scope uuid;
begin
  perform public.tgd_location_count_assert_adjuster();
  v_scope := public.tgd_current_user_role_customer_scope();
  if length(v_code) < 4 then return '[]'::jsonb; end if;

  return coalesce((
    select jsonb_agg(r order by (r ->> 'exact')::boolean desc, r ->> 'tracking_code')
    from (
      select jsonb_build_object(
        'deposit_line_id', dl.id,
        'tracking_code', dl.tracking_code,
        'exact', upper(dl.tracking_code) = v_code,
        'product_name', dl.product_name,
        'customer_product_code', dl.customer_product_code,
        'lot_no', dl.lot_no,
        'customer_name', coalesce(c.customer_name, c.name, c.customer_code),
        'received_boxes', coalesce(dl.actual_boxes, dl.expected_boxes),
        'located_boxes', public.tgd_location_count_lot_located(dl.id),
        'weight_per_box', dl.weight_per_box
      ) as r
      from public.tgd_customer_deposit_request_lines dl
      join public.tgd_customer_deposit_requests dr on dr.id = dl.deposit_request_id
      left join public.tgd_customers c on c.id = dr.customer_id
      where dl.tracking_code is not null
        and abs(length(dl.tracking_code) - length(v_code)) <= 1
        and (upper(dl.tracking_code) = v_code or public.tgd_location_count_one_edit_apart(upper(dl.tracking_code), v_code))
        and (v_scope is null or dr.customer_id = v_scope)
      limit 30
    ) s
  ), '[]'::jsonb);
end;
$$;

create or replace function public.tgd_location_count_correct_line(
  p_line_id uuid,
  p_tracking_code text,
  p_counted_boxes numeric,
  p_counted_weight numeric,
  p_note text,
  p_reason text,
  p_product_name text default null,
  p_customer_product_code text default null,
  p_lot_no text default null,
  p_actor_profile_id uuid default null
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_line public.tgd_location_count_lines%rowtype;
  v_after public.tgd_location_count_lines%rowtype;
  v_status text;
  v_scope uuid;
  v_code text := nullif(upper(btrim(coalesce(p_tracking_code, ''))), '');
  v_dl public.tgd_customer_deposit_request_lines%rowtype;
  v_customer uuid;
  v_profile_id uuid;
  v_email text;
  v_here boolean := false;
begin
  perform public.tgd_location_count_assert_adjuster();
  v_scope := public.tgd_current_user_role_customer_scope();
  if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'กรุณาใส่เหตุผลการแก้ไข'; end if;
  if coalesce(p_counted_boxes, 0) <= 0 then raise exception 'จำนวนกล่องที่นับได้ต้องมากกว่า 0'; end if;
  if coalesce(p_counted_weight, 0) < 0 then raise exception 'น้ำหนักติดลบไม่ได้'; end if;

  select * into v_line from public.tgd_location_count_lines where id = p_line_id for update;
  if not found then raise exception 'ไม่พบรายการนับ'; end if;
  if v_scope is not null and v_line.customer_id is not null and v_line.customer_id <> v_scope then
    raise exception 'ไม่มีสิทธิ์แก้รายการนี้';
  end if;
  if v_line.allocation_id is not null or v_line.location_id is null then
    raise exception 'แก้ได้เฉพาะพาเลทที่นับเจอแต่ระบบไม่ได้คาดไว้ในแถวนั้น';
  end if;

  select status into v_status from public.tgd_location_count_sessions where id = v_line.session_id;
  if v_status = 'CANCELLED' then raise exception 'รอบนับนี้ถูกยกเลิกแล้ว'; end if;

  if exists (
    select 1 from public.tgd_location_count_adjustment_items ai
    join public.tgd_location_count_adjustments ad on ad.id = ai.adjustment_id
    where ai.status = 'APPLIED' and ad.undone_at is null
      and (ai.count_line_id = p_line_id or ai.found_line_id = p_line_id)
  ) then
    raise exception 'รายการนี้ถูกปรับยอดไปแล้ว ยกเลิกการปรับยอดนั้นก่อนจึงจะแก้ได้';
  end if;

  if v_code is not null then
    select d.* into v_dl from public.tgd_customer_deposit_request_lines d
      join public.tgd_customer_deposit_requests r on r.id = d.deposit_request_id
      where upper(d.tracking_code) = v_code and (v_scope is null or r.customer_id = v_scope)
      order by d.created_at desc nulls last
      limit 1;
    if found then
      select customer_id into v_customer from public.tgd_customer_deposit_requests where id = v_dl.deposit_request_id;
      -- The lot already has a pallet on this location: worth a warning.
      v_here := exists (
        select 1 from public.tgd_customer_deposit_line_locations a
        where a.line_id = v_dl.id and a.location_id = v_line.location_id
      );
    end if;
  end if;

  select id, email into v_profile_id, v_email from public.tgd_user_profiles
    where id = coalesce(p_actor_profile_id, (select id from public.tgd_user_profiles where auth_user_id = auth.uid() limit 1));
  v_email := coalesce(v_email, auth.jwt() ->> 'email');

  update public.tgd_location_count_lines set
    tracking_code = v_code,
    deposit_line_id = v_dl.id,
    customer_id = v_customer,
    product_name = case when v_dl.id is not null then v_dl.product_name else nullif(btrim(coalesce(p_product_name, '')), '') end,
    customer_product_code = case when v_dl.id is not null then v_dl.customer_product_code else nullif(btrim(coalesce(p_customer_product_code, '')), '') end,
    lot_no = case when v_dl.id is not null then v_dl.lot_no else nullif(btrim(coalesce(p_lot_no, '')), '') end,
    counted_boxes = p_counted_boxes,
    counted_weight = coalesce(p_counted_weight, 0),
    note = nullif(btrim(coalesce(p_note, '')), ''),
    edited_at = now(),
    edited_by_email = v_email,
    edit_reason = btrim(p_reason)
  where id = p_line_id
  returning * into v_after;

  insert into public.tgd_location_count_line_edits (session_id, line_id, reason, before_line, after_line, edited_by_profile_id, edited_by_email)
  values (v_line.session_id, p_line_id, btrim(p_reason), to_jsonb(v_line), to_jsonb(v_after), v_profile_id, v_email);

  return jsonb_build_object('line', to_jsonb(v_after), 'matched', v_dl.id is not null, 'lot_on_this_location', v_here);
end;
$$;

grant execute on function public.tgd_location_count_suggest_tracking(text) to authenticated;
grant execute on function public.tgd_location_count_correct_line(uuid, text, numeric, numeric, text, text, text, text, text, uuid) to authenticated;

commit;
