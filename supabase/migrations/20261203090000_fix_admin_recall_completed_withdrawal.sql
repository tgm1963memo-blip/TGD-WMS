-- Fixes tgd_admin_recall_completed_withdrawal_request (COMPLETED ->
-- WAREHOUSE_PICKING) so the web "ถอยสถานะ" button can use it. Until now it
-- had no UI and was done directly in the database (CWR-20261130-0006 on
-- 2026-12-02).
--
-- Changes from 20260801090000:
--   * the timeline insert read v_profile.customer_id, which the profile
--     select did not fetch, so every call raised "record v_profile has no
--     field customer_id" -> customer_id is now selected
--   * refuses when an APPROVED invoice draft already bills the document
--     (OT lines carry the withdrawal_no as source_document_no), so a billed
--     dispatch cannot be reopened and changed underneath the invoice
--
-- Still no stock-ledger side effect: picks, dispatch times, vehicle/seal and
-- temperatures stay on the document; balances are computed from the lines.

begin;

create or replace function public.tgd_admin_recall_completed_withdrawal_request(
  p_request_id uuid,
  p_comment text default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_auth_user_id uuid := auth.uid();
  v_profile record;
  v_document record;
  v_count integer;
begin
  if v_auth_user_id is null or not public.tgd_current_user_is_active() then
    raise exception 'Active authenticated user required';
  end if;

  select p.id, p.email, p.role, p.customer_id into v_profile
  from public.tgd_user_profiles p
  where p.auth_user_id = v_auth_user_id and p.is_active = true
  limit 1;
  if not found then
    raise exception 'User profile not found';
  end if;

  if v_profile.role not in ('admin', 'accounting', 'warehouse_admin', 'warehouse_manager', 'warehouse_staff') then
    raise exception 'ไม่มีสิทธิ์ถอยสถานะใบเบิกที่เสร็จสิ้นแล้ว';
  end if;

  select w.id, w.customer_id, w.status, w.withdrawal_no
  into v_document
  from public.tgd_customer_withdrawal_requests w
  where w.id = p_request_id
  for update;

  if not found then
    raise exception 'Customer withdrawal request not found';
  end if;

  if v_document.status <> 'COMPLETED' then
    raise exception 'ถอยสถานะได้เฉพาะใบที่เสร็จสิ้นแล้ว (สถานะปัจจุบัน: %)', v_document.status;
  end if;

  select count(*) into v_count
  from public.tgd_billing_invoice_draft_lines l
  join public.tgd_billing_invoice_drafts d on d.id = l.invoice_draft_id
  where l.source_document_no = v_document.withdrawal_no
    and d.status = 'APPROVED';
  if v_count > 0 then
    raise exception 'ถอยสถานะไม่ได้: ใบเบิกนี้ถูกออกบิลที่อนุมัติแล้ว';
  end if;

  update public.tgd_customer_withdrawal_requests
  set status = 'WAREHOUSE_PICKING',
      last_action_by_user_id = v_profile.id,
      last_action_by_email = v_profile.email,
      last_action_at = now()
  where id = v_document.id;

  insert into public.tgd_customer_document_timeline_events (
    document_type, document_id, customer_id, action, from_status, to_status,
    actor_user_id, actor_email, actor_role, actor_customer_id, comment
  ) values (
    'CUSTOMER_WITHDRAWAL_REQUEST', v_document.id, v_document.customer_id,
    'ADMIN_RECALL_COMPLETED', v_document.status, 'WAREHOUSE_PICKING',
    v_profile.id, v_profile.email, v_profile.role, v_profile.customer_id,
    nullif(btrim(p_comment), '')
  );

  return jsonb_build_object(
    'id', v_document.id,
    'customer_id', v_document.customer_id,
    'withdrawal_no', v_document.withdrawal_no,
    'status', 'WAREHOUSE_PICKING',
    'action', 'ADMIN_RECALL_COMPLETED'
  );
end;
$$;

revoke all on function public.tgd_admin_recall_completed_withdrawal_request(uuid, text) from public, anon;
grant execute on function public.tgd_admin_recall_completed_withdrawal_request(uuid, text) to authenticated;

commit;
