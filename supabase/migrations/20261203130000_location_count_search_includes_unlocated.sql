-- Stock count: find stock with no location from the handheld search.
--
-- The tracking-code search only looked at pallets on a location, so a lot
-- received but never put away was reported as "not in stock" when a
-- counter found its boxes on a row. Staff search now also returns such lots
-- (kind 'UNLOCATED', no location); the app offers to add it to the row
-- being counted, which records an extra (UNEXPECTED) line linked to the lot.
--
-- A lot counted that way -- found on a row -- now also counts as counted
-- in the unlocated list and in the full report, with "found at" = that row.
-- Guest search is unchanged (helpers are scoped to a room).

begin;

create or replace function public.tgd_location_count_search_tracking(
  p_session_id uuid, p_query text, p_room text default null, p_side text default null
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_scope uuid;
  v_query text := btrim(coalesce(p_query, ''));
  v_unlocated jsonb := '[]'::jsonb;
begin
  perform public.tgd_location_count_assert_staff();
  v_scope := public.tgd_current_user_role_customer_scope();

  if length(v_query) >= 3 then
    select coalesce(jsonb_agg(jsonb_build_object(
        'kind', 'UNLOCATED',
        'allocation_id', null,
        'deposit_line_id', u.deposit_line_id,
        'location_id', null,
        'location_code', null,
        'pallet_no', null,
        'tracking_code', u.tracking_code,
        'customer_product_code', u.customer_product_code,
        'product_name', u.product_name,
        'lot_no', u.lot_no,
        'customer_name', u.customer_name,
        'expected_boxes', u.expected_boxes,
        'expected_weight', u.expected_weight,
        'row_counted', exists (
          select 1 from public.tgd_location_count_lines cl
          where cl.session_id = p_session_id and cl.deposit_line_id = u.deposit_line_id and cl.allocation_id is null
        )
      ) order by u.tracking_code), '[]'::jsonb)
    into v_unlocated
    from (
      select * from public.tgd_location_count_unlocated_core(v_scope) x
      where position(upper(v_query) in upper(coalesce(x.tracking_code, ''))) > 0
      order by x.tracking_code
      limit 30
    ) u;
  end if;

  return public.tgd_location_count_search_core(
    p_session_id, v_query, nullif(btrim(p_room), ''), nullif(btrim(p_side), ''), v_scope
  ) || v_unlocated;
end;
$$;

-- Unlocated lots: also counted when found on a row (extra line on that row).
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
      -- Found on a row: judge it against what was off-location for the lot.
      'result', case
        when cl.location_id is not null and u.deposit_line_id is not null then
          case when coalesce(cl.counted_boxes, 0) = coalesce(u.expected_boxes, 0) then 'MATCH'
               when coalesce(cl.counted_boxes, 0) < coalesce(u.expected_boxes, 0) then 'SHORT'
               else 'OVER' end
        else cl.result end,
      'note', cl.note,
      'found_location_code', coalesce(cl.found_location_code, cl.location_code),
      'counted_at', cl.counted_at,
      'counted_by_name', coalesce(cl.counted_by_name, nullif(split_part(coalesce(cl.counted_by_email, ''), '@', 1), '')),
      'counted_by_profile_id', cl.counted_by_profile_id,
      'version', coalesce(ls.version, 0)
    ) order by coalesce(u.received_at, cl.counted_at), coalesce(u.tracking_code, cl.tracking_code))
    from public.tgd_location_count_unlocated_core(v_scope) u
    full join (
      -- One line per lot: its own unlocated-count line first, else the
      -- latest row it was found on.
      select distinct on (l.deposit_line_id) l.*, coalesce(c.customer_name, c.name, c.customer_code) as customer_name
      from public.tgd_location_count_lines l
      left join public.tgd_customers c on c.id = l.customer_id
      where l.session_id = p_session_id and l.allocation_id is null and l.deposit_line_id is not null
        and (v_scope is null or l.customer_id = v_scope)
      order by l.deposit_line_id, (l.location_id is null) desc, l.counted_at desc
    ) cl on cl.deposit_line_id = u.deposit_line_id
    left join public.tgd_location_count_lot_saves ls
      on ls.session_id = p_session_id and ls.deposit_line_id = coalesce(u.deposit_line_id, cl.deposit_line_id)
    -- A lot found on a row but never unlocated (an ordinary misplaced
    -- pallet) is not part of this list.
    where u.deposit_line_id is not null or cl.location_id is null
  ), '[]'::jsonb);
end;
$$;

-- Full report: an unlocated lot found on a row is counted, not "not counted".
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
      select jsonb_build_object(
        'kind', case
          when cl.location_id is null then 'UNLOCATED'
          -- An extra pallet on a row that the system knows (by tracking code).
          when cl.allocation_id is null and cl.deposit_line_id is not null then 'FOUND_ELSEWHERE'
          when cl.allocation_id is null then 'UNEXPECTED'
          else 'PALLET' end,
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
        -- Counted on its own, or found on a row as an extra pallet.
        select 1 from public.tgd_location_count_lines cl
        where cl.session_id = p_session_id and cl.allocation_id is null and cl.deposit_line_id = u.deposit_line_id
      )
    ) report_rows
  ), '[]'::jsonb);
end;
$$;

notify pgrst, 'reload schema';
commit;
