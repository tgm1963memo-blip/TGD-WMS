-- Stock count: stop one counter's row save from silently replacing another's.
--
-- Several people count one session at once (staff + invited helpers). A
-- row save replaces that location's lines, so two saves of the same row
-- meant the later one won without anyone knowing. The app already warns
-- from what it last read, but two saves within the same moment, or a row
-- saved as empty (which leaves no lines), slipped through.
--
-- Each (session, location) now has a save record with a version number.
-- The client sends the version it saw when it opened the row; the save
-- locks the record (SELECT ... FOR UPDATE, so concurrent saves of one row
-- run one at a time) and refuses with SQLSTATE TG409 when the version has
-- moved on. The error DETAIL is JSON with who saved it and when, so the
-- app can ask "บันทึกทับไหม?" and retry with the new version.
--
-- p_expected_version: 0 = "nobody had saved this row"; NULL = no check
-- (the app version deployed before this change keeps working as before).

begin;

create table if not exists public.tgd_location_count_row_saves (
  session_id uuid not null references public.tgd_location_count_sessions(id) on delete cascade,
  location_id uuid not null references public.tgd_locations(id),
  version integer not null default 0,
  saved_at timestamptz,
  saved_by_profile_id uuid references public.tgd_user_profiles(id),
  saved_by_email text,
  saved_by_guest_id uuid references public.tgd_location_count_guests(id) on delete set null,
  saved_by_name text,
  primary key (session_id, location_id)
);

alter table public.tgd_location_count_row_saves enable row level security;
revoke all on public.tgd_location_count_row_saves from public, anon, authenticated;
grant select on public.tgd_location_count_row_saves to authenticated;

drop policy if exists rls_location_count_row_saves_select on public.tgd_location_count_row_saves;
create policy rls_location_count_row_saves_select
on public.tgd_location_count_row_saves for select to authenticated
using (
  public.tgd_current_user_is_active()
  and public.tgd_current_user_role() in ('admin', 'warehouse_admin', 'warehouse_manager', 'warehouse_staff', 'accounting')
);

-- Rows already saved before this change start at version 1, attributed to
-- whoever saved their latest line.
insert into public.tgd_location_count_row_saves (
  session_id, location_id, version, saved_at, saved_by_profile_id, saved_by_email, saved_by_guest_id, saved_by_name
)
select distinct on (cl.session_id, cl.location_id)
  cl.session_id, cl.location_id, 1, cl.counted_at, cl.counted_by_profile_id, cl.counted_by_email,
  cl.counted_by_guest_id, coalesce(cl.counted_by_name, nullif(split_part(coalesce(cl.counted_by_email, ''), '@', 1), ''))
from public.tgd_location_count_lines cl
order by cl.session_id, cl.location_id, cl.counted_at desc
on conflict (session_id, location_id) do nothing;

-- ── Row save with a version check ──────────────────────────────────────

drop function if exists public.tgd_location_count_record_core(uuid, uuid, jsonb, uuid, text, uuid, uuid, text);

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

revoke all on function public.tgd_location_count_record_core(uuid, uuid, jsonb, uuid, text, uuid, uuid, text, integer) from public, anon, authenticated;

-- ── Staff save: same call as before plus the optional version ──────────

drop function if exists public.tgd_record_location_count_row(uuid, uuid, jsonb, uuid);

create or replace function public.tgd_record_location_count_row(
  p_session_id uuid, p_location_id uuid, p_results jsonb, p_actor_profile_id uuid default null,
  p_expected_version integer default null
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
    coalesce(v_email, auth.jwt() ->> 'email'), public.tgd_current_user_role_customer_scope(),
    null, null, p_expected_version
  );
end;
$$;

revoke all on function public.tgd_record_location_count_row(uuid, uuid, jsonb, uuid, integer) from public, anon;
grant execute on function public.tgd_record_location_count_row(uuid, uuid, jsonb, uuid, integer) to authenticated;

-- ── Guest save + context ───────────────────────────────────────────────

drop function if exists public.tgd_guest_count_record_row(text, text, uuid, jsonb);

create or replace function public.tgd_guest_count_record_row(
  p_token text, p_guest_key text, p_location_id uuid, p_results jsonb,
  p_expected_version integer default null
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
    v_guest.id, v_guest.display_name || coalesce(' · ' || v_guest.team, ''),
    p_expected_version
  );
  update public.tgd_location_count_guests set last_location_code = v_code where id = v_guest.id;
  return v_result;
end;
$$;

revoke all on function public.tgd_guest_count_record_row(text, text, uuid, jsonb, integer) from public;
grant execute on function public.tgd_guest_count_record_row(text, text, uuid, jsonb, integer) to anon, authenticated;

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
        'counted_by_guest_id', cl.counted_by_guest_id,
        'counted_by_name', coalesce(cl.counted_by_name, nullif(split_part(coalesce(cl.counted_by_email, ''), '@', 1), ''))
      ))
      from public.tgd_location_count_lines cl
      where cl.session_id = v_invite.session_id
        and public.tgd_location_code_in_scope(cl.location_code, v_invite.room, v_invite.side)
    ), '[]'::jsonb),
    -- Save version per row (also covers rows saved as empty). Staff are
    -- named by the part before @, never the full email.
    'row_saves', coalesce((
      select jsonb_agg(jsonb_build_object(
        'location_id', rs.location_id, 'version', rs.version, 'saved_at', rs.saved_at,
        'saved_by_guest_id', rs.saved_by_guest_id,
        'saved_by_name', coalesce(rs.saved_by_name, nullif(split_part(coalesce(rs.saved_by_email, ''), '@', 1), ''))
      ))
      from public.tgd_location_count_row_saves rs
      join public.tgd_locations l on l.id = rs.location_id
      where rs.session_id = v_invite.session_id and rs.version > 0
        and public.tgd_location_code_in_scope(coalesce(l.location_code, l.code), v_invite.room, v_invite.side)
    ), '[]'::jsonb)
  );
end;
$$;

notify pgrst, 'reload schema';
commit;
