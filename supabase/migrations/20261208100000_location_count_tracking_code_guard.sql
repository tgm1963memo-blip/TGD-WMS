-- Refuse mistyped tracking codes when a count row is saved.
--
-- Count CNT-20261203-0002 had 26 pallets "not in the system", nearly all
-- with a code of the wrong length (FR26117001 for FR261117001 on 18
-- pallets). Every code the system makes has one shape (see
-- tgd_generate_deposit_line_tracking_code): a prefix FR/FF/FZ/CH/AM/XX,
-- the date as YYMMDD and a 3-digit running number, 11 characters in all.
-- All 3,784 codes in the system had that shape when this was written.
--
-- record_core now checks each pallet the system did not expect on the row:
--   * the code is matched to a lot ignoring case, spaces and dashes (a
--     lowercase code used to be saved as "not in the system");
--   * a code that matches no lot must have the right shape, else the save
--     is refused with the reason (e.g. "ขาด 1 หลัก");
--   * a well-shaped code that matches no lot needs a note: the counter has
--     checked the sticker and says why.
-- A pallet with no code at all is still allowed (no sticker).
--
-- The near-code lookup used by admins (suggest_tracking) is opened to
-- counters, and to invited helpers with less detail, so the handheld can
-- offer "did you mean FR261117001?". correct_line applies the same shape
-- check. Existing lines are not touched.

begin;

create index if not exists tgd_deposit_lines_upper_tracking_code_idx
  on public.tgd_customer_deposit_request_lines (upper(tracking_code));

-- ── Shape check ────────────────────────────────────────────────────────

-- Upper case, no spaces or dashes; null when empty.
create or replace function public.tgd_location_count_normalize_tracking(p_code text)
returns text
language sql immutable
as $$
  select nullif(upper(regexp_replace(coalesce(p_code, ''), '[[:space:]-]+', '', 'g')), '');
$$;

-- What is wrong with a code's shape (Thai text for the counter), or null.
-- Keep in step with trackingCodeProblem in src/services/locationCountService.js.
create or replace function public.tgd_location_count_tracking_code_problem(p_code text)
returns text
language plpgsql stable
set search_path = public
as $$
declare
  v_code text := public.tgd_location_count_normalize_tracking(p_code);
  v_prefix text;
  v_digits text;
  v_len integer;
  v_date date;
begin
  if v_code is null then return null; end if;
  if v_code ~ '[ก-๛]' then return 'มีตัวอักษรไทย ให้เปลี่ยนแป้นเป็นภาษาอังกฤษ'; end if;

  v_prefix := left(v_code, 2);
  if not exists (
    select 1 from unnest(array['FR', 'FF', 'FZ', 'CH', 'AM', 'XX']) p
    where left(p, length(v_prefix)) = v_prefix
  ) then
    return 'ต้องขึ้นต้นด้วย FR, FF, FZ, CH, AM หรือ XX';
  end if;

  v_len := length(v_code);
  if v_len < 11 then return format('ขาด %s หลัก (รหัสต้องมี 11 ตัว เช่น FR261117001)', 11 - v_len); end if;
  if v_len > 11 then return format('เกิน %s หลัก (รหัสต้องมี 11 ตัว เช่น FR261117001)', v_len - 11); end if;

  v_digits := substr(v_code, 3);
  if v_digits !~ '^[0-9]{9}$' then
    return format('หลัง %s ต้องเป็นตัวเลข 9 หลัก (ระวัง O กับ 0, I กับ 1)', v_prefix);
  end if;

  begin
    v_date := make_date(2000 + substr(v_digits, 1, 2)::integer, substr(v_digits, 3, 2)::integer, substr(v_digits, 5, 2)::integer);
  exception when others then
    return format('วันที่ในรหัส (%s) ไม่ใช่วันที่จริง', substr(v_digits, 1, 6));
  end;
  if v_date > (now() at time zone 'Asia/Bangkok')::date + 1 then
    return format('วันที่ในรหัส (%s) ยังมาไม่ถึง', substr(v_digits, 1, 6));
  end if;
  return null;
end;
$$;

-- ── Row save: same as 20261203110000 plus the code checks ──────────────

create or replace function public.tgd_location_count_record_core(
  p_session_id uuid, p_location_id uuid, p_results jsonb,
  p_profile_id uuid, p_email text, p_scope uuid,
  p_guest_id uuid default null, p_name text default null,
  p_expected_version integer default null
) returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_status text;
  v_location_code text;
  v_expected jsonb;
  v_count integer;
  v_save public.tgd_location_count_row_saves;
  v_r jsonb;
  v_code text;
  v_problem text;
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

  -- Pallets the system did not expect here: a code must match a lot, or
  -- have the right shape and come with a note.
  for v_r in
    select r from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) r
    where nullif(r ->> 'allocation_id', '') is null
      and (coalesce((r ->> 'counted_boxes')::numeric, 0) > 0 or coalesce((r ->> 'counted_weight')::numeric, 0) > 0)
  loop
    v_code := public.tgd_location_count_normalize_tracking(v_r ->> 'tracking_code');
    continue when v_code is null;
    continue when exists (
      select 1 from public.tgd_customer_deposit_request_lines d where upper(d.tracking_code) = v_code
    );
    v_problem := public.tgd_location_count_tracking_code_problem(v_code);
    if v_problem is not null then
      raise exception 'รหัสติดตาม % ไม่ถูกต้อง: %', v_code, v_problem;
    end if;
    if nullif(btrim(coalesce(v_r ->> 'note', '')), '') is null then
      raise exception 'รหัส % ไม่มีในระบบ: ตรวจรหัสบนสติกเกอร์อีกครั้ง ถ้าถูกต้องให้ใส่หมายเหตุ', v_code;
    end if;
  end loop;

  -- One save of a row at a time; refuse if it changed since the client read it.
  insert into public.tgd_location_count_row_saves (session_id, location_id)
  values (p_session_id, p_location_id)
  on conflict (session_id, location_id) do nothing;
  select * into v_save from public.tgd_location_count_row_saves
    where session_id = p_session_id and location_id = p_location_id
    for update;
  if p_expected_version is not null and v_save.version <> p_expected_version then
    raise exception using
      errcode = 'TG409',
      message = 'มีคนบันทึกแถวนี้ไปแล้ว',
      detail = jsonb_build_object(
        'version', v_save.version,
        'saved_at', v_save.saved_at,
        'saved_by_guest_id', v_save.saved_by_guest_id,
        'saved_by_name', coalesce(v_save.saved_by_name, nullif(split_part(coalesce(v_save.saved_by_email, ''), '@', 1), ''))
      )::text;
  end if;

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
    coalesce(dl.tracking_code, n.code),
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
  cross join lateral (select public.tgd_location_count_normalize_tracking(r ->> 'tracking_code') as code) n
  left join lateral (
    -- A tracking code can repeat across deposit lines; take one.
    select d.* from public.tgd_customer_deposit_request_lines d
    where n.code is not null and upper(d.tracking_code) = n.code
    limit 1
  ) dl on true
  left join public.tgd_customer_deposit_requests dr on dr.id = dl.deposit_request_id
  where nullif(r ->> 'allocation_id', '') is null
    and (coalesce((r ->> 'counted_boxes')::numeric, 0) > 0 or coalesce((r ->> 'counted_weight')::numeric, 0) > 0)
    and (p_scope is null or dr.customer_id is null or dr.customer_id = p_scope);

  update public.tgd_location_count_row_saves
    set version = version + 1,
        saved_at = now(),
        saved_by_profile_id = p_profile_id,
        saved_by_email = p_email,
        saved_by_guest_id = p_guest_id,
        saved_by_name = coalesce(p_name, nullif(split_part(coalesce(p_email, ''), '@', 1), ''))
    where session_id = p_session_id and location_id = p_location_id
    returning * into v_save;

  select count(*) into v_count from public.tgd_location_count_lines
    where session_id = p_session_id and location_id = p_location_id;
  return jsonb_build_object('session_id', p_session_id, 'location_id', p_location_id, 'lines', v_count, 'version', v_save.version);
end;
$$;

-- ── Near codes: counters and invited helpers too ───────────────────────

-- Lots whose code equals the query or is one typo away. p_detail adds the
-- customer and box figures (not for invited helpers).
create or replace function public.tgd_location_count_suggest_core(p_code text, p_scope uuid, p_detail boolean)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_code text := coalesce(public.tgd_location_count_normalize_tracking(p_code), '');
begin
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
        'lot_no', dl.lot_no
      ) || case when p_detail then jsonb_build_object(
        'customer_name', coalesce(c.customer_name, c.name, c.customer_code),
        'received_boxes', coalesce(dl.actual_boxes, dl.expected_boxes),
        'located_boxes', public.tgd_location_count_lot_located(dl.id),
        'weight_per_box', dl.weight_per_box
      ) else '{}'::jsonb end as r
      from public.tgd_customer_deposit_request_lines dl
      join public.tgd_customer_deposit_requests dr on dr.id = dl.deposit_request_id
      left join public.tgd_customers c on c.id = dr.customer_id
      where dl.tracking_code is not null
        and abs(length(dl.tracking_code) - length(v_code)) <= 1
        and (upper(dl.tracking_code) = v_code or public.tgd_location_count_one_edit_apart(upper(dl.tracking_code), v_code))
        and (p_scope is null or dr.customer_id = p_scope)
      limit 30
    ) s
  ), '[]'::jsonb);
end;
$$;

create or replace function public.tgd_location_count_suggest_tracking(p_code text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
begin
  perform public.tgd_location_count_assert_staff();
  return public.tgd_location_count_suggest_core(p_code, public.tgd_current_user_role_customer_scope(), true);
end;
$$;

create or replace function public.tgd_guest_count_suggest(p_token text, p_guest_key text, p_code text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
begin
  perform public.tgd_location_count_resolve_guest(p_token, p_guest_key);
  return public.tgd_location_count_suggest_core(p_code, null, false);
end;
$$;

-- ── Admin correction: same as 20261207100000 plus the shape check ──────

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
) returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_line public.tgd_location_count_lines%rowtype;
  v_after public.tgd_location_count_lines%rowtype;
  v_status text;
  v_scope uuid;
  v_code text := public.tgd_location_count_normalize_tracking(p_tracking_code);
  v_dl public.tgd_customer_deposit_request_lines%rowtype;
  v_customer uuid;
  v_profile_id uuid;
  v_email text;
  v_here boolean := false;
  v_problem text;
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
    else
      v_problem := public.tgd_location_count_tracking_code_problem(v_code);
      if v_problem is not null then
        raise exception 'รหัสติดตาม % ไม่ถูกต้อง: %', v_code, v_problem;
      end if;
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

-- ── Grants ─────────────────────────────────────────────────────────────

revoke all on function public.tgd_location_count_record_core(uuid, uuid, jsonb, uuid, text, uuid, uuid, text, integer) from public, anon, authenticated;
revoke all on function public.tgd_location_count_suggest_core(text, uuid, boolean) from public, anon, authenticated;
revoke all on function public.tgd_location_count_normalize_tracking(text) from public, anon;
revoke all on function public.tgd_location_count_tracking_code_problem(text) from public, anon;
grant execute on function public.tgd_location_count_normalize_tracking(text) to authenticated;
grant execute on function public.tgd_location_count_tracking_code_problem(text) to authenticated;

revoke all on function public.tgd_location_count_suggest_tracking(text) from public, anon;
grant execute on function public.tgd_location_count_suggest_tracking(text) to authenticated;
revoke all on function public.tgd_guest_count_suggest(text, text, text) from public;
grant execute on function public.tgd_guest_count_suggest(text, text, text) to anon, authenticated;
grant execute on function public.tgd_location_count_correct_line(uuid, text, numeric, numeric, text, text, text, text, text, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
