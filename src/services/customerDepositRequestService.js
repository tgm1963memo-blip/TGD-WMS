import { supabase } from './supabaseClient.js';
import {
  missingSupabaseClientResult,
  normalizeCustomerPortalRpcData,
  toNullableNumber,
  toNullableText,
} from './customerPortalServiceUtils.js';
import { chunkArray } from './billingRateEngineService.js';
import { buildDockSlotRpcParams } from './dockScheduleService.js';
import { buildPalletCode } from '../utils/locationCodeUtils.js';
import { toDepositLineUpsertPayload } from '../utils/customerDepositPackCalcUtils.js';

const DEPOSIT_REQUEST_ID_CHUNK_SIZE = 150;

const DEPOSIT_HEADER_SELECT = [
  'id',
  'request_no',
  'customer_id',
  'customer:tgd_customers(customer_code, customer_name, name, address, phone)',
  'status',
  'expected_arrival_date',
  'contact_name',
  'contact_phone',
  'note',
  'vehicle_registration',
  'declared_vehicle_registration',
  'vehicle_registration_set_by_email',
  'vehicle_registration_set_at',
  'arrival_time',
  'receiving_started_at',
  'receiving_started_by_email',
  'receiving_finished_at',
  'receiving_finished_by_email',
  'goods_temp',
  'truck_temp',
  'requires_r3_document',
  'is_overtime',
  'overtime_type',
  'overtime_note',
  'overtime_set_by_email',
  'overtime_set_at',
  'created_by_email',
  'created_by_role',
  'submitted_at',
  'reviewed_at',
  'review_comment',
  'last_action_by_email',
  'last_action_at',
  'handheld_received_by_email',
  'web_approved_by_email',
  'created_at',
  'updated_at',
  'has_receipt_variance',
].join(', ');

const DEPOSIT_LINE_SELECT = [
  'id',
  'deposit_request_id',
  'line_no',
  'customer_product_code',
  'internal_product_code',
  'product_id',
  'product_name',
  'lot_no',
  'tracking_code',
  'mfg_date',
  'exp_date',
  'expected_qty',
  'expected_boxes',
  'expected_weight',
  'weight_per_box',
  'uom',
  'temperature_type',
  'note',
  'pack_entry_mode',
  'entry_unit_code',
  'entry_unit_qty',
  'actual_boxes',
  'actual_weight',
  'actual_note',
  'location_id',
  'location:tgd_locations(location_code)',
  'created_at',
].join(', ');

// Same fix as listCustomerWithdrawalRequests (customerWithdrawalRequestService.js):
// a fixed .limit(200) would silently drop any request older than the 200
// most recent matches once volume passes that mark, with the admin review
// page's search box then unable to find something that was never fetched
// and no error shown anywhere. created_at is set once at insert and never
// mutated, so plain offset pagination is safe here.
export async function listCustomerDepositRequests(filters = {}) {
  if (!supabase) return missingSupabaseClientResult();

  const PAGE_SIZE = 1000;
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    let query = supabase
      .from('tgd_customer_deposit_requests')
      .select(DEPOSIT_HEADER_SELECT)
      .order('created_at', { ascending: false })
      .range(from, from + PAGE_SIZE - 1);

    if (filters.customerId) query = query.eq('customer_id', filters.customerId);
    if (filters.status) query = query.eq('status', filters.status);
    if (filters.statusIn?.length) query = query.in('status', filters.statusIn);

    const { data: page, error } = await query;
    if (error) return { data: null, error };
    rows.push(...(page ?? []));
    if (!page || page.length < PAGE_SIZE) break;
  }

  return { data: rows, error: null };
}

// asOfDate (YYYY-MM-DD, optional): shows the balance as it stood at the
// end of that historical day instead of the live current balance — see
// migration 20260801120000 for the exact "confirmed by then / completed
// by then" definition this switches to.
export async function getCustomerStockBalance(customerId, asOfDate = null) {
  if (!supabase) return missingSupabaseClientResult();
  if (!customerId) return { data: [], error: null };

  const { data, error } = await supabase.rpc('tgd_get_customer_stock_balance', {
    p_customer_id: customerId,
    p_as_of_date: asOfDate || null,
  });

  if (error) return { data: null, error };

  // Wrap each row so it has a `request` object matching the shape CustomerStockBalancePage expects
  const rows = (Array.isArray(data) ? data : []).map((r) => ({
    ...r,
    id: r.deposit_line_id,
    request: {
      request_no: r.request_no,
      last_action_at: r.received_at,
      expected_arrival_date: r.received_at,
    },
    // expose balance values as the display columns
    actual_boxes: r.balance_boxes,
    actual_weight: r.balance_weight,
    note: r.note,
    actual_note: r.actual_note,
  }));

  return { data: rows, error: null };
}

export async function getAllCustomerStockBalances(asOfDate = null) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_get_all_customer_stock_balances', {
    p_as_of_date: asOfDate || null,
  });
  if (error) return { data: null, error };

  const rows = (Array.isArray(data) ? data : []).map((r) => ({
    ...r,
    id: r.deposit_line_id,
    request: {
      id: r.deposit_request_id,
      request_no: r.request_no,
      customer_id: r.customer_id,
      last_action_at: r.received_at,
      expected_arrival_date: r.received_at,
    },
    actual_boxes: r.balance_boxes,
    actual_weight: r.balance_weight,
    note: r.note,
    actual_note: r.actual_note,
  }));

  return { data: rows, error: null };
}

// Per-product totals for deposit lines not yet counted in the stock balance
// (status before RECEIVED_CONFIRMED/CUSTOMER_NOTIFIED) — powers the "รอรับ"
// tile on the stock balance pages. See migration
// 20260820100000_pending_deposit_withdrawal_totals.sql.
export async function getPendingDepositTotals(customerId) {
  if (!supabase) return missingSupabaseClientResult();
  if (!customerId) return { data: [], error: null };

  const { data, error } = await supabase.rpc('tgd_get_customer_pending_deposit_totals', {
    p_customer_id: customerId,
  });
  return { data: error ? null : (data ?? []), error };
}

export async function getAllPendingDepositTotals() {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_get_all_customer_pending_deposit_totals');
  return { data: error ? null : (data ?? []), error };
}

export async function getDepositInventoryLines(filters = {}) {
  if (!supabase) return missingSupabaseClientResult();

  const RECEIVED_STATUSES = ['RECEIVED_CONFIRMED', 'CUSTOMER_NOTIFIED'];

  // Paginate by `id` (an immutable, unique key) instead of a single
  // .limit(500) ordered by last_action_at. last_action_at is mutable — any
  // admin action on ANY of the customer's other deposit requests bumps it —
  // so a fixed "top 500 by last_action_at" window shifted between calls for
  // customers with 500+ confirmed requests, silently dropping whole deposit
  // headers (and their lines) from the balance computation with no error and
  // no relation to actual stock changing. Looping until exhausted removes the
  // cap entirely rather than picking a bigger arbitrary number.
  const PAGE_SIZE = 1000;
  const headers = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    let hdrQuery = supabase
      .from('tgd_customer_deposit_requests')
      .select('id, request_no, customer_id, status, expected_arrival_date, reviewed_at, last_action_at')
      .in('status', RECEIVED_STATUSES)
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);

    if (filters.customerId) hdrQuery = hdrQuery.eq('customer_id', filters.customerId);

    const { data: page, error: hErr } = await hdrQuery;
    if (hErr) return { data: null, error: hErr };
    headers.push(...(page ?? []));
    if (!page || page.length < PAGE_SIZE) break;
  }
  if (!headers.length) return { data: [], error: null };

  const ids = headers.map((h) => h.id);

  // Same failure mode the comments above document for the claimedQuery
  // filter further down: embedding every one of a customer's confirmed
  // deposit request ids into one .in() filter produces a GET URL whose
  // length scales with the customer's history (a real customer has 400+
  // confirmed requests) and can silently fail well past typical URL/
  // header size limits, dropping the balance baseline with no error.
  // Chunk it the same way.
  //
  // Chunking the ids bounds the URL length but NOT the row count: a real
  // customer with 89 confirmed deposit requests had 1,095 lines total —
  // one .in() call for all 89 ids (well under the 150-id chunk size) asked
  // for all of them in a single unpaginated request, which PostgREST
  // silently caps at 1000 rows with no error. The ~95 lines past that cut
  // (in whatever order ties on line_no happened to land) simply vanished
  // from every withdrawal-creation balance/autocomplete lookup — reported
  // as three specific tracking codes showing "ไม่พบข้อมูล" despite having
  // a genuine, untouched deposit balance. Paginate within each id chunk
  // the same way the header loop above does. Keep line_no as the PRIMARY
  // sort (several callers — getMatchedDepositLine's tie-break,
  // CustomerWithdrawalLinesTable's dropdown/auto-fill "first match" logic
  // — depend on this array's order, not just its contents) and add the
  // line's own unique id only as a secondary tie-breaker so the range
  // boundary is stable even though line_no resets per deposit request and
  // ties constantly across a chunk.
  async function fetchAllLines() {
    const result = [];
    for (const idChunk of chunkArray(ids, DEPOSIT_REQUEST_ID_CHUNK_SIZE)) {
      for (let from = 0; ; from += PAGE_SIZE) {
        const { data: chunkLines, error: lErr } = await supabase
          .from('tgd_customer_deposit_request_lines')
          .select('id, deposit_request_id, line_no, customer_product_code, product_name, lot_no, tracking_code, mfg_date, exp_date, expected_boxes, expected_weight, actual_boxes, actual_weight, actual_note, uom, temperature_type, weight_per_box')
          .in('deposit_request_id', idChunk)
          .order('line_no', { ascending: true })
          .order('id', { ascending: true })
          .range(from, from + PAGE_SIZE - 1);

        if (lErr) return { data: null, error: lErr };
        result.push(...(chunkLines ?? []));
        if (!chunkLines || chunkLines.length < PAGE_SIZE) break;
      }
    }
    return { data: result, error: null };
  }

  // actual_boxes/actual_weight above are the RAW deposited totals, not what's
  // left after prior withdrawals. The withdrawal-request create page uses
  // this as its balance-check baseline (getWithdrawalBalanceInfo), so without
  // netting out already-claimed quantities here it silently compares a new
  // request against the full original deposit instead of the true remaining
  // balance — the same balance the server-side lock in
  // tgd_upsert_customer_withdrawal_request_line already enforces. Mirror that
  // RPC's "claimed" computation (same deposit line id OR same tracking code,
  // any non-CANCELLED withdrawal request) so the client warns before the
  // server has to reject it.
  //
  // This used to match by embedding every one of THIS batch's deposit line
  // ids + tracking codes into one .or() filter (source_line_id.in.(id1,id2,
  // ...) — for a customer with hundreds of confirmed deposit lines (a real
  // one has 430+), that produced a single GET request URL tens of thousands
  // of characters long, which silently failed (no rows, and the caller here
  // never even sees an error — see the callers' unguarded .then() with no
  // .catch()) well past typical URL/header size limits. Scoping by this
  // customer's id via the join instead avoids ever building a filter whose
  // size depends on how much history the customer has.
  function buildClaimedQuery() {
    let q = supabase
      .from('tgd_customer_withdrawal_request_lines')
      .select('source_customer_deposit_request_line_id, tracking_code, requested_boxes, requested_weight, picked_boxes, picked_weight, withdrawal_request_id, tgd_customer_withdrawal_requests!inner(status, customer_id, withdrawal_no)')
      .neq('tgd_customer_withdrawal_requests.status', 'CANCELLED')
      .order('id', { ascending: true });

    if (filters.customerId) {
      q = q.eq('tgd_customer_withdrawal_requests.customer_id', filters.customerId);
    }
    if (filters.excludeWithdrawalRequestId) {
      q = q.neq('withdrawal_request_id', filters.excludeWithdrawalRequestId);
    }
    return q;
  }

  // Same unpaginated-1000-row cap as the deposit lines fetch above — a
  // busy customer's non-cancelled withdrawal line count grows every day
  // and will silently cross this cap too (already at 979 for the customer
  // who hit the deposit-lines version of this bug). Paginate it the same
  // way, ordered by id for a stable range boundary (this query had no
  // prior order to preserve, unlike the deposit lines fetch above).
  async function fetchAllClaimedLines() {
    const result = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data: page, error: cErr } = await buildClaimedQuery().range(from, from + PAGE_SIZE - 1);
      if (cErr) return { data: null, error: cErr };
      result.push(...(page ?? []));
      if (!page || page.length < PAGE_SIZE) break;
    }
    return { data: result, error: null };
  }

  // Neither fetch depends on the other's data (only the matching loop
  // below does), so run them concurrently — the pagination this diff adds
  // to both means either can now take several round trips, and awaiting
  // them sequentially would sum instead of overlap that latency.
  const [linesResult, claimedResult] = await Promise.all([fetchAllLines(), fetchAllClaimedLines()]);
  if (linesResult.error) return { data: null, error: linesResult.error };
  if (claimedResult.error) return { data: null, error: claimedResult.error };
  const lines = linesResult.data;
  const claimedLines = claimedResult.data;

  // Real incident this guards against: a deposit line with 417 boxes had a
  // MIX of withdrawal claims against it — some rows carried this line's id
  // directly (source_customer_deposit_request_line_id), others only carried
  // its tracking_code (source id left null) — both are genuine claims
  // against the SAME physical batch. The previous version built two
  // separate totals (claimedByLineId / claimedByTrackingCode) and picked
  // "whichever bucket is non-empty" via `??`, on the assumption that a
  // deposit line would only ever show up in one bucket — false here: the
  // id-bucket had a real but PARTIAL total (195 boxes), so `??` used it
  // instead of falling through to the complete tracking-code total (347),
  // understating what was actually claimed by 152 boxes and overstating
  // this document's printed remaining balance by the same amount (CWR-
  // 20260727-0004 line 3, tracking FR260704036: printed "197 remaining"
  // when the true remaining — matching tgd_get_customer_stock_balance — was
  // 45). Attribute every claimed row to exactly ONE deposit line first
  // (same priority as resolveDepositLine and the RPC's own JOIN condition:
  // direct id, else tracking_code), THEN sum — so a line with claims split
  // across both matching styles gets the full total, not whichever bucket
  // happened to be checked first.
  const depositLineByTrackingCode = new Map();
  for (const l of lines ?? []) {
    if (l.tracking_code) depositLineByTrackingCode.set(l.tracking_code, l);
  }

  const claimedByLineId = {};
  {
    for (const cl of claimedLines ?? []) {
      // picked_boxes/weight is the CONFIRMED amount once recorded (a
      // recount/pick can find fewer than originally requested — e.g. a real
      // case this session: requested 64, picked only 58). Claiming the
      // stale requested figure after that overstates what's actually gone
      // from the batch, which could wrongly block a later withdrawal for
      // the difference that was never really taken. Fall back to requested
      // only while still in progress (picked_* not yet recorded).
      const claimedBoxes = Number(cl.picked_boxes ?? cl.requested_boxes) || 0;
      const claimedWeight = Number(cl.picked_weight ?? cl.requested_weight) || 0;

      const matchedLineId = cl.source_customer_deposit_request_line_id
        ?? (cl.tracking_code ? depositLineByTrackingCode.get(cl.tracking_code)?.id : null);
      if (!matchedLineId) continue;

      const bucket = claimedByLineId[matchedLineId] ?? { boxes: 0, weight: 0, by: [] };
      bucket.boxes += claimedBoxes;
      bucket.weight += claimedWeight;
      // Surfaced to the customer when a balance check comes back short —
      // "0 available" reads as a data error unless they can see it's their
      // OWN other pending withdrawal request holding the stock, not a
      // missing deposit.
      bucket.by.push({
        withdrawalNo: cl.tgd_customer_withdrawal_requests?.withdrawal_no ?? null,
        boxes: claimedBoxes,
        weight: claimedWeight,
      });
      claimedByLineId[matchedLineId] = bucket;
    }
  }

  const headerMap = Object.fromEntries(headers.map((h) => [h.id, h]));
  const enriched = (lines ?? []).map((l) => {
    const claimed = claimedByLineId[l.id] ?? { boxes: 0, weight: 0, by: [] };
    const rawBoxes = Number(l.actual_boxes) || 0;
    const rawWeight = Number(l.actual_weight) || 0;
    const availableBoxes = Math.max(0, rawBoxes - claimed.boxes);
    // Once every box is already claimed, any leftover weight is drift
    // between the deposit's own weighing and each claiming withdrawal's
    // (picked_weight comes from an independent scale reading) — not real
    // stock still available. Zero it too instead of showing e.g. "0 boxes
    // but 0.05kg available", the same fix applied to the Movement Ledger's
    // running balance and the withdrawal print document.
    const availableWeight = availableBoxes === 0 ? 0 : Math.max(0, rawWeight - claimed.weight);
    return {
      ...l,
      request: headerMap[l.deposit_request_id] ?? null,
      actual_boxes: availableBoxes,
      actual_weight: availableWeight,
      raw_actual_boxes: rawBoxes,
      raw_actual_weight: rawWeight,
      claimed_by: claimed.by,
    };
  });

  return { data: enriched, error: null };
}

export async function getCustomerDepositRequest(requestId) {
  if (!supabase) return missingSupabaseClientResult();

  return supabase
    .from('tgd_customer_deposit_requests')
    .select(DEPOSIT_HEADER_SELECT)
    .eq('id', requestId)
    .maybeSingle();
}

export async function listCustomerDepositRequestLines(requestId) {
  if (!supabase) return missingSupabaseClientResult();

  return supabase
    .from('tgd_customer_deposit_request_lines')
    .select(DEPOSIT_LINE_SELECT)
    .eq('deposit_request_id', requestId)
    .order('line_no', { ascending: true });
}

// Looks up which document a physical box's tracking-code sticker belongs to
// -- for the handheld "Update Location" flow's scan button, so a worker
// holding a box can jump straight to setting its location instead of
// hunting through a couple hundred pending documents by hand. Scoped to the
// same "received" statuses that flow's own document list already filters
// to, so scanning a box from an unrelated/older document reports a clean
// not-found instead of surfacing a document the flow wouldn't otherwise show.
export async function getDepositLineByTrackingCode(trackingCode) {
  if (!supabase) return missingSupabaseClientResult();
  const code = String(trackingCode ?? '').trim();
  if (!code) return { data: null, error: null };

  const { data, error } = await supabase
    .from('tgd_customer_deposit_request_lines')
    .select('id, deposit_request_id, tracking_code, tgd_customer_deposit_requests!inner(status)')
    .eq('tracking_code', code)
    .in('tgd_customer_deposit_requests.status', ['RECEIVED_CONFIRMED', 'CUSTOMER_NOTIFIED'])
    .maybeSingle();

  return { data, error };
}

// Bulk variant of listCustomerDepositRequestLines for a multi-document export
// (e.g. the receiving page's "ดาวน์โหลด Excel" button) — one .in() query for
// every requested document's lines instead of one round-trip per document,
// which stalled the browser once the filtered list ran into the hundreds
// (see the identical fix on the withdrawal side, listWithdrawalLineDetailsForDocs).
export async function listDepositLineDetailsForDocs(requestIds = []) {
  if (!supabase) return missingSupabaseClientResult();
  if (!requestIds.length) return { data: [], error: null };

  return supabase
    .from('tgd_customer_deposit_request_lines')
    .select(DEPOSIT_LINE_SELECT)
    .in('deposit_request_id', requestIds)
    .order('line_no', { ascending: true });
}

export async function listDepositLineSummariesForDocs(docIds) {
  if (!supabase || !docIds?.length) return { data: [], error: null };
  return supabase
    .from('tgd_customer_deposit_request_lines')
    .select('deposit_request_id, lot_no, exp_date')
    .in('deposit_request_id', docIds);
}

export async function createCustomerDepositRequest({
  expectedArrivalDate,
  contactName,
  contactPhone,
  note,
  vehicleRegistration,
  arrivalTime,
  requiresR3Document = false,
  customerId = null,
  dockSlot = null,
}) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_create_customer_deposit_request', {
    ...buildDockSlotRpcParams(dockSlot),
    p_expected_arrival_date: expectedArrivalDate,
    p_contact_name: contactName,
    p_contact_phone: contactPhone,
    p_note: toNullableText(note),
    p_vehicle_registration: toNullableText(vehicleRegistration),
    p_arrival_time: toNullableText(arrivalTime),
    p_requires_r3_document: Boolean(requiresR3Document),
    p_customer_id: customerId,
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

export async function updateCustomerDepositRequestDraft(requestId, {
  expectedArrivalDate,
  contactName,
  contactPhone,
  note,
  vehicleRegistration,
  arrivalTime,
  requiresR3Document = false,
  dockSlot = null,
}) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_update_customer_deposit_request_draft', {
    ...buildDockSlotRpcParams(dockSlot),
    p_request_id: requestId,
    p_expected_arrival_date: expectedArrivalDate,
    p_contact_name: contactName,
    p_contact_phone: contactPhone,
    p_note: toNullableText(note),
    p_vehicle_registration: toNullableText(vehicleRegistration),
    p_arrival_time: toNullableText(arrivalTime),
    p_requires_r3_document: Boolean(requiresR3Document),
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

export async function upsertCustomerDepositRequestLine(requestId, line = {}) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_upsert_customer_deposit_request_line', {
    p_request_id: requestId,
    p_line_id: line.lineId ?? null,
    p_line_no: line.lineNo ?? null,
    p_customer_product_code: toNullableText(line.customerProductCode),
    p_internal_product_code: toNullableText(line.internalProductCode),
    p_product_id: line.productId ?? null,
    p_product_name: toNullableText(line.productName),
    p_lot_no: toNullableText(line.lotNo),
    p_mfg_date: line.mfgDate || null,
    p_exp_date: line.expDate || null,
    p_expected_qty: toNullableNumber(line.expectedQty),
    p_expected_boxes: toNullableNumber(line.expectedBoxes),
    p_expected_weight: toNullableNumber(line.expectedWeight),
    p_weight_per_box: toNullableNumber(line.weightPerBox),
    p_uom: toNullableText(line.uom),
    p_temperature_type: toNullableText(line.temperatureType),
    p_note: toNullableText(line.note),
    p_pack_entry_mode: toNullableText(line.packEntryMode),
    p_entry_unit_code: toNullableText(line.entryUnitCode),
    p_entry_unit_qty: toNullableNumber(line.entryUnitQty),
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

// Creates one DRAFT deposit request with its lines (the Excel multi-date
// import). Not atomic: if a line fails, the draft already exists and is
// returned as `data` alongside the error so the caller can point to it.
export async function createCustomerDepositDraftWithLines({ header, lines, customerId = null }) {
  const createResult = await createCustomerDepositRequest({ ...header, customerId });
  if (createResult.error) return { data: null, error: createResult.error };

  const request = createResult.data;
  for (let index = 0; index < lines.length; index += 1) {
    const lineResult = await upsertCustomerDepositRequestLine(request.id, toDepositLineUpsertPayload(lines[index], index + 1));
    if (lineResult.error) {
      return { data: request, error: { message: `รายการที่ ${index + 1}: ${lineResult.error.message ?? ''}` } };
    }
  }
  return { data: request, error: null };
}

// Auxiliary per-request services (container reefer plug-in, overnight flat
// fee, etc.) — selected at deposit time but billed separately from the
// automatic weight-based storage engine (see billingRateCalc.js).
export async function listCustomerDepositRequestServices(requestId) {
  if (!supabase) return missingSupabaseClientResult();
  return supabase
    .from('tgd_customer_deposit_request_services')
    .select('id, deposit_request_id, service_rate_id, quantity, note')
    .eq('deposit_request_id', requestId);
}

export async function upsertCustomerDepositRequestService(requestId, { id = null, serviceRateId, quantity = 1, note = null } = {}) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_upsert_customer_deposit_request_service', {
    p_deposit_request_id: requestId,
    p_service_rate_id: serviceRateId,
    p_quantity: toNullableNumber(quantity) ?? 1,
    p_note: toNullableText(note),
    p_id: id,
  });
  return { data: normalizeCustomerPortalRpcData(data), error };
}

export async function deleteCustomerDepositRequestService(id) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_delete_customer_deposit_request_service', { p_id: id });
  return { data: normalizeCustomerPortalRpcData(data), error };
}

export async function deleteCustomerDepositRequestLine(requestId, lineId) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_delete_customer_deposit_request_line', {
    p_request_id: requestId,
    p_line_id: lineId,
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

export async function submitCustomerDepositRequest(requestId, comment = null) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_submit_customer_deposit_request', {
    p_request_id: requestId,
    p_comment: toNullableText(comment),
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

export async function reviewCustomerDepositRequest(requestId, decision, comment = null) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_review_customer_deposit_request', {
    p_request_id: requestId,
    p_decision: decision,
    p_comment: toNullableText(comment),
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

export async function cancelCustomerDepositRequest(requestId, comment = null) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_cancel_customer_deposit_request', {
    p_request_id: requestId,
    p_comment: toNullableText(comment),
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

// Pulls a submitted deposit request back to DRAFT so the customer can edit
// it — only valid while still awaiting admin review (see the RPC for the
// exact status guard); once accepted into a warehouse receiving document
// there's no going back.
export async function recallCustomerDepositRequest(requestId, comment = null) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_recall_customer_deposit_request', {
    p_request_id: requestId,
    p_comment: toNullableText(comment),
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

// Recalls a deposit request whose receipt is ALREADY confirmed, within 24
// hours of confirmation, back to WAREHOUSE_RECEIVING for correction — a
// much bigger undo than recallCustomerDepositRequest above, since
// CONFIRM_RECEIPT already created real stock movements/balances that this
// reverses too. Blocked server-side if any of the deposit's stock has
// already been withdrawn — see tgd_recall_confirmed_deposit_request.
export async function recallConfirmedDepositRequest(requestId, comment = null) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_recall_confirmed_deposit_request', {
    p_request_id: requestId,
    p_comment: toNullableText(comment),
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

export async function recordDepositLineActualReceipt(lineId, {
  actualBoxes,
  actualWeight,
  note = null,
  lotNo = null,
  mfgDate = null,
  expDate = null,
  locationId = null,
  customerProductCode = null,
  temperatureType = null,
} = {}) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_record_deposit_line_actual_receipt', {
    p_line_id: lineId,
    p_actual_boxes: toNullableNumber(actualBoxes),
    p_actual_weight: toNullableNumber(actualWeight),
    p_note: toNullableText(note),
    p_lot_no: toNullableText(lotNo),
    p_mfg_date: mfgDate || null,
    p_exp_date: expDate || null,
    p_location_id: locationId || null,
    p_customer_product_code: toNullableText(customerProductCode),
    p_temperature_type: toNullableText(temperatureType),
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

// Stamps when warehouse work on a receiving document actually started/
// finished (phase: 'START' | 'FINISH'). `at` overrides the server's `now()`
// for after-the-fact corrections; `actorProfileId` lets the Scan Center
// handheld client (a shared, PIN-identified session) attribute the stamp to
// the PIN-verified staff member instead of whoever is logged into the
// device — the RPC only trusts it after re-resolving it server-side.
export async function setDepositReceivingTime(requestId, phase, { at = null, actorProfileId = null } = {}) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_set_deposit_receiving_time', {
    p_request_id: requestId,
    p_phase: phase,
    p_at: at,
    p_actor_profile_id: actorProfileId,
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

// Records the goods/truck temperature admin reads off the thermometer when
// goods physically arrive — field is 'GOODS' | 'TRUCK', matching the two
// rows already printed on the CDR staff work order (GOODS TEMP / TRUCK / CON. TEMP).
export async function setDepositReceivingTemperature(requestId, field, value) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_set_deposit_receiving_temperature', {
    p_request_id: requestId,
    p_field: field,
    p_value: toNullableText(value),
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

// Staff correct the plate when the truck that turns up isn't the declared
// one. The first edit snapshots the customer's declared plate (= the plate on
// their ร.3) into declared_vehicle_registration so the UI can warn on a
// mismatch — see isVehicleRegistrationMismatch in vehicleRegistrationUtils.js.
export async function setDepositVehicleRegistration(requestId, vehicleRegistration, note = null) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_set_deposit_vehicle_registration', {
    p_request_id: requestId,
    p_vehicle_registration: toNullableText(vehicleRegistration),
    p_note: toNullableText(note),
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

// Marks the document as overtime work ("คิด OT") — billed by weight against
// the customer's OVERTIME PER_KG rate. Set from the admin header or the
// Scan Center handheld (actorProfileId, same as setDepositReceivingTime).
// overtimeType: 'WORKDAY' (วันทำการ) | 'HOLIDAY' (วันหยุดพิเศษ, own rate + minimum).
export async function setDepositOvertime(requestId, isOvertime, { note = null, actorProfileId = null, overtimeType = 'WORKDAY' } = {}) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_set_deposit_overtime', {
    p_request_id: requestId,
    p_is_overtime: Boolean(isOvertime),
    p_note: toNullableText(note),
    p_actor_profile_id: actorProfileId,
    p_overtime_type: overtimeType === 'HOLIDAY' ? 'HOLIDAY' : 'WORKDAY',
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

// Lets staff add a brand-new line to an already-submitted deposit request —
// for when the customer's physical delivery included an item that wasn't
// on their original declared list. Only works while the request is still
// in a receiving-phase status (before receipt is confirmed) — see
// tgd_admin_add_customer_deposit_request_line.
export async function addAdminDepositRequestLine(depositRequestId, {
  customerProductCode,
  productName = null,
  lotNo = null,
  actualBoxes = null,
  actualWeight = null,
  temperatureType = null,
  note = null,
} = {}) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_admin_add_customer_deposit_request_line', {
    p_deposit_request_id: depositRequestId,
    p_customer_product_code: toNullableText(customerProductCode),
    p_product_name: toNullableText(productName),
    p_lot_no: toNullableText(lotNo),
    p_actual_boxes: toNullableNumber(actualBoxes),
    p_actual_weight: toNullableNumber(actualWeight),
    p_temperature_type: toNullableText(temperatureType),
    p_note: toNullableText(note),
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

// "คงเหลือพร้อมเบิก" (remaining available-for-withdrawal) for ONE deposit
// line, for display on the receiving/"ระบุ Location" screens alongside the
// pallet-allocation UI -- distinct from "เหลือที่ยังไม่ระบุ location" (see
// listDepositLineLocationAllocations below), which is about STORAGE, not
// withdrawal eligibility. Reuses getDepositInventoryLines' existing, already
// battle-tested "claimed by non-cancelled withdrawals" computation (see its
// own comments for the incident history behind it) rather than
// re-implementing that logic a second time. A line that getDepositInventoryLines
// doesn't return at all (its deposit request has already reached COMPLETED)
// legitimately has 0 left to withdraw, same reasoning attachRemainingLotBalance
// in customerWithdrawalRequestService.js already applies.
export async function getDepositLineAvailableBalance(lineId, customerId) {
  if (!supabase || !lineId || !customerId) return { data: { availableBoxes: 0, availableWeight: 0 }, error: null };

  const { data, error } = await getDepositInventoryLines({ customerId });
  if (error) return { data: null, error };

  const match = (data ?? []).find((l) => l.id === lineId);
  return {
    data: {
      availableBoxes: match ? Number(match.actual_boxes) || 0 : 0,
      availableWeight: match ? Number(match.actual_weight) || 0 : 0,
    },
    error: null,
  };
}

// Every pallet a deposit line's stock has been split across so far -- the
// "already saved" list the add-storage UI shows under its form, each with a
// "ยกเลิก" button (see removeDepositLineLocationAllocation). Summing
// boxes/weight across these (allocatedBoxes/allocatedWeight) is how the UI
// derives "เหลือที่ยังไม่ระบุ location" (actual_boxes/actual_weight minus this).
export async function listDepositLineLocationAllocations(lineId) {
  if (!supabase || !lineId) return { data: [], error: null };

  const { data, error } = await supabase
    .from('tgd_customer_deposit_line_locations')
    .select('id, location_id, pallet_no, boxes, weight, created_at, tgd_locations(location_code)')
    .eq('line_id', lineId)
    .order('created_at', { ascending: true });

  if (error) return { data: [], error };

  return {
    data: (data ?? []).map((a) => ({
      id: a.id,
      locationId: a.location_id,
      locationCode: a.tgd_locations?.location_code ?? null,
      palletNo: a.pallet_no,
      boxes: a.boxes != null ? Number(a.boxes) : null,
      weight: a.weight != null ? Number(a.weight) : null,
      createdAt: a.created_at,
    })),
    error: null,
  };
}

// Saves one "add storage" action -- one pallet at a time, matching the real
// physical action of moving one pallet to one spot (see the plan's "เพิ่ม
// การจัดเก็บทีละ pallet" design). Server-side (tgd_add_deposit_line_location_allocation)
// re-validates pallet_no <= location capacity, the (location, pallet_no)
// slot isn't already taken, and the running allocation total doesn't exceed
// actual_boxes/actual_weight -- this wrapper is a thin passthrough so the
// UI can show the RPC's own error text (e.g. "เต็มแล้ว") verbatim.
// `clientActionId` lets the offline queue resend safely: the server returns
// the first result instead of saving the pallet again. `actorProfileId`
// credits the staff member picked on the shared handheld. Both need the
// 20261105120000 migration; until a database has it, the call falls back to
// the old signature so nothing breaks in between.
export async function addDepositLineLocationAllocation({ lineId, locationId, palletNo, boxes = null, weight = null, clientActionId = null, actorProfileId = null }) {
  if (!supabase) return missingSupabaseClientResult();

  const baseParams = {
    p_line_id: lineId,
    p_location_id: locationId,
    p_pallet_no: palletNo,
    p_boxes: toNullableNumber(boxes),
    p_weight: toNullableNumber(weight),
  };
  const extraParams = {
    ...(clientActionId ? { p_client_action_id: clientActionId } : {}),
    ...(actorProfileId ? { p_actor_profile_id: actorProfileId } : {}),
  };

  let { data, error } = await supabase.rpc('tgd_add_deposit_line_location_allocation', { ...baseParams, ...extraParams });
  if (error?.code === 'PGRST202' && Object.keys(extraParams).length > 0) {
    ({ data, error } = await supabase.rpc('tgd_add_deposit_line_location_allocation', baseParams));
  }

  return { data: normalizeCustomerPortalRpcData(data), error };
}

// Cancels one saved allocation (e.g. staff picked the wrong pallet) -- the
// server blocks this if any withdrawal pick already references it ("ยกเลิก
// การหยิบก่อน") rather than silently orphaning that pick row.
export async function removeDepositLineLocationAllocation(allocationId) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_remove_deposit_line_location_allocation', {
    p_allocation_id: allocationId,
  });

  return { data: normalizeCustomerPortalRpcData(data), error };
}

// Bulk variant of listDepositLineLocationAllocations for a multi-document
// Excel export (see the "ดาวน์โหลด Excel" buttons on
// CustomerDepositRequestListPage.jsx / CustomerWithdrawalRequestListPage.jsx)
// -- one .in() query for every requested line instead of one round-trip per
// line, same reasoning as listDepositLineDetailsForDocs. Returns a Map of
// line_id -> every pallet code that line's stock currently sits on (e.g.
// "42-L-01-01, 42-L-01-02"), joined ready for a single spreadsheet cell.
export async function listDepositLineLocationCodesForLines(lineIds = []) {
  const result = new Map();
  if (!supabase || !lineIds.length) return result;

  const chunkResults = await Promise.all(chunkArray(lineIds, 150).map((chunk) => supabase
    .from('tgd_customer_deposit_line_locations')
    .select('line_id, pallet_no, tgd_locations(location_code)')
    .in('line_id', chunk)
    .order('pallet_no', { ascending: true })));

  for (const { data, error } of chunkResults) {
    if (error) continue; // best-effort -- affected lines just show no storage location
    for (const a of (data ?? [])) {
      const locationCode = a.tgd_locations?.location_code;
      if (!locationCode) continue;
      const bucket = result.get(a.line_id) ?? [];
      bucket.push(buildPalletCode(locationCode, a.pallet_no));
      result.set(a.line_id, bucket);
    }
  }
  return result;
}

export async function enqueueCustomerDepositNotification(requestId, customerId, documentNo, submitterEmail = null) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_enqueue_customer_request_notifications', {
    p_document_type: 'DEPOSIT',
    p_document_id: requestId,
    p_customer_id: customerId,
    p_document_no: documentNo,
    p_submitter_email: submitterEmail ?? null,
    p_notification_event: 'DEPOSIT_CONFIRMED',
  });

  return { data, error };
}

export async function enqueueDepositRecountNotification(requestId, customerId, documentNo, requestorEmail = null) {
  if (!supabase) return missingSupabaseClientResult();

  const { data, error } = await supabase.rpc('tgd_enqueue_customer_request_notifications', {
    p_document_type: 'DEPOSIT',
    p_document_id: requestId,
    p_customer_id: customerId,
    p_document_no: documentNo,
    p_submitter_email: requestorEmail ?? null,
    p_notification_event: 'RECOUNT_REQUESTED',
  });

  return { data, error };
}

// Chunk filters to bound URL length and paginate every table to avoid the
// PostgREST row cap, including lots with many pallet allocations.
export async function listDepositLinesForLocationAssignment() {
  if (!supabase) return missingSupabaseClientResult();
  const pageSize = 1000;
  async function collect(makeQuery) {
    const rows = [];
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await makeQuery().order('id', { ascending: true }).range(from, from + pageSize - 1);
      if (error) throw error;
      rows.push(...(data ?? []));
      if (!data || data.length < pageSize) return rows;
    }
  }
  try {
    const headers = await collect(() => supabase.from('tgd_customer_deposit_requests')
      .select('id, customer_id').in('status', ['RECEIVED_CONFIRMED', 'CUSTOMER_NOTIFIED']));
    const customers = new Map(headers.map((h) => [h.id, h.customer_id]));
    const lines = [];
    for (const ids of chunkArray(headers.map((h) => h.id), DEPOSIT_REQUEST_ID_CHUNK_SIZE)) {
      lines.push(...await collect(() => supabase.from('tgd_customer_deposit_request_lines')
        .select('id, deposit_request_id, tracking_code, customer_product_code, product_name')
        .in('deposit_request_id', ids).not('tracking_code', 'is', null)));
    }
    const locations = new Map();
    for (const ids of chunkArray(lines.map((l) => l.id), 150)) {
      const allocations = await collect(() => supabase.from('tgd_customer_deposit_line_locations')
        .select('id, line_id, tgd_locations(location_code)').in('line_id', ids));
      for (const allocation of allocations) {
        const code = allocation.tgd_locations?.location_code;
        if (!code) continue;
        if (!locations.has(allocation.line_id)) locations.set(allocation.line_id, new Set());
        locations.get(allocation.line_id).add(code);
      }
    }
    return { data: lines.map((line) => ({
      id: line.id,
      customerId: customers.get(line.deposit_request_id),
      trackingCode: line.tracking_code,
      customerProductCode: line.customer_product_code,
      productName: line.product_name,
      locationCodes: [...(locations.get(line.id) ?? [])].sort(),
    })), error: null };
  } catch (error) {
    return { data: null, error };
  }
}

export async function importDepositLineLocationAssignments(rows) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_import_deposit_line_location_assignments', { p_rows: rows });
  return { data, error };
}
