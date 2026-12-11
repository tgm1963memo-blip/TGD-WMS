import { supabase } from './supabaseClient.js';
import { missingSupabaseClientResult } from './customerPortalServiceUtils.js';

// Stock count walked location by location from the Scan Center. Expected
// stock = pallet allocations minus effective picks, computed server-side
// (see supabase/migrations/20261007110000_location_stock_count.sql). A count
// never changes stock -- differences are a report for admin review.

export const LOCATION_COUNT_RESULT_LABELS = Object.freeze({
  MATCH: 'ตรง',
  SHORT: 'ขาด',
  OVER: 'เกิน',
  MISSING: 'ไม่พบ',
  UNEXPECTED: 'ไม่อยู่ในระบบ',
});

// What a counted line means to the reviewer. UNEXPECTED (counted on a row
// where the system expects nothing) splits in two: the tracking code
// matches a lot in the system (the goods exist, the location is wrong) or
// it matches nothing at all.
export const LOCATION_COUNT_OUTCOMES = Object.freeze(['MATCH', 'SHORT', 'OVER', 'MISSING', 'WRONG_LOCATION', 'NOT_IN_SYSTEM']);

export const LOCATION_COUNT_OUTCOME_LABELS = Object.freeze({
  MATCH: 'ตรง',
  SHORT: 'ขาด',
  OVER: 'เกิน',
  MISSING: 'ไม่พบ',
  WRONG_LOCATION: 'มีในระบบ · Location ไม่ตรง',
  NOT_IN_SYSTEM: 'ไม่มีในระบบ',
});

export const LOCATION_COUNT_OUTCOME_HINTS = Object.freeze({
  MATCH: 'จำนวนตรงกับระบบ',
  SHORT: 'นับได้น้อยกว่าระบบ',
  OVER: 'นับได้มากกว่าระบบ',
  MISSING: 'ระบบบอกว่ามี แต่นับไม่เจอ',
  WRONG_LOCATION: 'lot นี้มีในระบบ แต่บันทึกไว้ที่อื่น',
  NOT_IN_SYSTEM: 'รหัสนี้ไม่มีในระบบเลย ต้องตรวจสอบ',
});

// line: a count line ({ result, deposit_line_id }) or a full-report row
// ({ result, kind }).
export function locationCountOutcome(line) {
  if (line?.result !== 'UNEXPECTED') return line?.result ?? null;
  if (line.kind === 'FOUND_ELSEWHERE' || line.deposit_line_id) return 'WRONG_LOCATION';
  return 'NOT_IN_SYSTEM';
}

// Older counts saved "ในระบบอยู่ที่ null" when the lot had no location.
export function cleanLocationCountNote(note) {
  const text = String(note ?? '').trim();
  if (/^ในระบบอยู่ที่\s*(null|undefined)?$/.test(text)) return 'ในระบบยังไม่ระบุ Location';
  return text;
}

export const LOCATION_COUNT_STATUS_LABELS = Object.freeze({
  OPEN: 'กำลังนับ',
  SUBMITTED: 'รอตรวจ',
  REVIEWED: 'ตรวจแล้ว',
  CANCELLED: 'ยกเลิก',
});

export const canReviewLocationCount = (role) => ['admin', 'warehouse_admin', 'warehouse_manager'].includes(role);

export function isLocationCountVariance(line) {
  return line?.result && line.result !== 'MATCH';
}

export async function startLocationCount(actorProfileId = null) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_start_location_count', { p_actor_profile_id: actorProfileId });
  return { data: data ?? null, error };
}

export async function getLocationCountExpected(locationId) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_get_location_count_expected', { p_location_id: locationId });
  return { data: Array.isArray(data) ? data : [], error };
}

// results: [{ allocation_id?, counted_boxes, counted_weight, note?,
// tracking_code?, product_name?, customer_product_code?, lot_no? }]
// expectedVersion: the row's save version when it was opened (0 = nobody
// had saved it). A newer save by someone else makes the RPC refuse with
// code TG409 -- see parseRowSaveConflict.
export async function recordLocationCountRow(sessionId, locationId, results, actorProfileId = null, expectedVersion = null) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_record_location_count_row', {
    p_session_id: sessionId,
    p_location_id: locationId,
    p_results: results ?? [],
    p_actor_profile_id: actorProfileId,
    p_expected_version: expectedVersion,
  });
  return { data: data ?? null, error };
}

export async function setLocationCountStatus(sessionId, status, { actorProfileId = null, note = null } = {}) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_set_location_count_status', {
    p_session_id: sessionId,
    p_status: status,
    p_actor_profile_id: actorProfileId,
    p_note: note,
  });
  return { data: data ?? null, error };
}

export async function listLocationCountSessions({ limit = 100 } = {}) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase
    .from('tgd_location_count_sessions')
    .select('*, tgd_location_count_lines(location_id, result)')
    .order('started_at', { ascending: false })
    .limit(limit);
  if (error) return { data: [], error };
  const sessions = (data ?? []).map(({ tgd_location_count_lines: lines = [], ...session }) => ({
    ...session,
    locationCount: new Set(lines.filter((l) => l.location_id).map((l) => l.location_id)).size,
    lineCount: lines.length,
    varianceCount: lines.filter(isLocationCountVariance).length,
  }));
  return { data: sessions, error: null };
}

export async function getOpenLocationCountSession() {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase
    .from('tgd_location_count_sessions')
    .select('*')
    .eq('status', 'OPEN')
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return { data: data ?? null, error };
}

export async function listLocationCountLines(sessionId) {
  if (!supabase) return missingSupabaseClientResult();
  if (!sessionId) return { data: [], error: null };
  const { data, error } = await supabase
    .from('tgd_location_count_lines')
    .select('*, deposit_line:tgd_customer_deposit_request_lines!tgd_location_count_lines_deposit_line_id_fkey(weight_per_box), customer:tgd_customers!tgd_location_count_lines_customer_id_fkey(customer_name, name, customer_code)')
    .eq('session_id', sessionId)
    .order('location_code', { ascending: true })
    .order('pallet_no', { ascending: true, nullsFirst: false });
  return { data: (data ?? []).map((row) => withCustomerName(withEstimatedCountWeight(row))), error };
}

function withCustomerName(row) {
  const { customer, ...line } = row ?? {};
  return { ...line, customer_name: customer ? (customer.customer_name ?? customer.name ?? customer.customer_code ?? null) : (line.customer_name ?? null) };
}

// Customer filter key for a count line: its customer id, or NO_CUSTOMER.
export const NO_CUSTOMER = '__none__';
export const countLineCustomerKey = (line) => line?.customer_id ?? NO_CUSTOMER;

// [{ key, name, count }] most lines first; "no customer" last.
export function countLineCustomers(lines) {
  const map = new Map();
  (lines ?? []).forEach((l) => {
    const key = countLineCustomerKey(l);
    const entry = map.get(key) ?? { key, name: key === NO_CUSTOMER ? 'ไม่ทราบลูกค้า (ไม่มีในระบบ)' : (l.customer_name ?? 'ลูกค้า'), count: 0 };
    entry.count += 1;
    map.set(key, entry);
  });
  return [...map.values()].sort((a, b) => (a.key === NO_CUSTOMER) - (b.key === NO_CUSTOMER) || b.count - a.count);
}

// Counters often type boxes only for a pallet found off its row. Fill the
// weight from the lot's kg per box (boxes x weight_per_box) and flag it as
// an estimate; what the counter saved is not changed.
export function withEstimatedCountWeight(row) {
  const { deposit_line: depositLine, ...line } = row ?? {};
  const boxes = Number(line.counted_boxes ?? 0);
  const perBox = Number(depositLine?.weight_per_box ?? 0);
  if (boxes > 0 && !(Number(line.counted_weight ?? 0) > 0) && perBox > 0) {
    return { ...line, counted_weight: Math.round(boxes * perBox * 100) / 100, weight_estimated: true, weight_per_box: perBox };
  }
  return line;
}

// Pallets whose tracking code contains the query (3+ characters), in a
// room (and side) when given. Each hit carries its location and whether
// that row is already counted in the session.
export async function searchLocationCountTracking(sessionId, query, { room = null, side = null } = {}) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_location_count_search_tracking', {
    p_session_id: sessionId,
    p_query: query,
    p_room: room,
    p_side: side,
  });
  return { data: Array.isArray(data) ? data : [], error };
}

// ── Guest invite links (staff side) ──────────────────────────────────

export const LOCATION_COUNT_INVITE_EXPIRY_OPTIONS = Object.freeze([
  { value: '', label: 'จนกว่าจะปิดรอบนับ' },
  { value: '4', label: '4 ชั่วโมง' },
  { value: '8', label: '8 ชั่วโมง' },
  { value: '24', label: '24 ชั่วโมง' },
]);

export function buildLocationCountInviteUrl(token, origin = globalThis.location?.origin ?? '') {
  return `${origin}/count/${token}`;
}

export async function createLocationCountInvite(sessionId, { room, side = null, expiresHours = null }) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_create_location_count_invite', {
    p_session_id: sessionId,
    p_room: room,
    p_side: side || null,
    p_expires_hours: expiresHours ? Number(expiresHours) : null,
  });
  return { data: data ?? null, error };
}

export async function listLocationCountInvites(sessionId) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_list_location_count_invites', { p_session_id: sessionId });
  return { data: Array.isArray(data) ? data : [], error };
}

export async function revokeLocationCountInvite(inviteId) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_revoke_location_count_invite', { p_invite_id: inviteId });
  return { data: data ?? null, error };
}

// Who last saved each row of a session and its version (rows saved as
// empty included).
export async function listLocationCountRowSaves(sessionId) {
  if (!supabase) return missingSupabaseClientResult();
  if (!sessionId) return { data: [], error: null };
  const { data, error } = await supabase
    .from('tgd_location_count_row_saves')
    .select('*')
    .eq('session_id', sessionId)
    .gt('version', 0);
  return { data: data ?? [], error };
}

// The row was saved by someone else after this counter opened it:
// { version, saved_at, saved_by_name, saved_by_guest_id }, else null.
export function parseRowSaveConflict(error) {
  if (error?.code !== 'TG409') return null;
  try {
    const detail = typeof error.details === 'string' ? JSON.parse(error.details) : error.details;
    return detail && Number.isInteger(detail.version) ? detail : null;
  } catch { return null; }
}

// ── Stock with no location yet (counted per lot) ─────────────────────

// Lots with stock not on any pallet, plus what this session recorded for
// them (counted, result, version for the save lock).
export async function listUnlocatedForCount(sessionId) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_location_count_unlocated', { p_session_id: sessionId });
  return { data: Array.isArray(data) ? data : [], error };
}

export async function recordUnlocatedCount(sessionId, depositLineId, { boxes = 0, weight = 0, note = null, foundLocationId = null } = {}, actorProfileId = null, expectedVersion = null) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_record_location_count_unlocated', {
    p_session_id: sessionId,
    p_deposit_line_id: depositLineId,
    p_counted_boxes: Number(boxes) || 0,
    p_counted_weight: Number(weight) || 0,
    p_note: note || null,
    p_found_location_id: foundLocationId || null,
    p_actor_profile_id: actorProfileId,
    p_expected_version: expectedVersion,
  });
  return { data: data ?? null, error };
}

// Every counted line, every pallet not counted yet and every unlocated lot
// not counted yet for a session ({ kind, status, ... } per row).
export async function getLocationCountFullReport(sessionId) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_location_count_full_report', { p_session_id: sessionId });
  return { data: Array.isArray(data) ? data : [], error };
}

// ── Correct a counted line (mistyped tracking code etc.) ─────────────
// See supabase/migrations/20261207100000_location_count_correct_line.sql.
// Only lines the system did not expect on the row can be corrected.

export const canCorrectLocationCountLine = (role, line) =>
  canReviewLocationCount(role) && line?.result === 'UNEXPECTED' && Boolean(line?.location_id) && !line?.allocation_id;

// ── Tracking code shape ──────────────────────────────────────────────
// Every code the system makes is prefix + YYMMDD + 3-digit number, e.g.
// FR261117001 (tgd_generate_deposit_line_tracking_code). Same rules and
// messages as tgd_location_count_tracking_code_problem in
// supabase/migrations/20261208100000_location_count_tracking_code_guard.sql,
// which refuses the save when a code matches no lot and fails them.

export const TRACKING_CODE_PREFIXES = ['FR', 'FF', 'FZ', 'CH', 'AM', 'XX'];
export const TRACKING_CODE_LENGTH = 11;
const TRACKING_CODE_HINT = `รหัสต้องมี ${TRACKING_CODE_LENGTH} ตัว เช่น FR261117001`;

// Upper case, no spaces or dashes.
export const normalizeTrackingCode = (raw) => String(raw ?? '').replace(/[\s-]+/g, '').toUpperCase();

// What is wrong with a code's shape, or null when it looks right (or is empty).
export function trackingCodeProblem(raw, today = new Date()) {
  const code = normalizeTrackingCode(raw);
  if (!code) return null;
  if (/[฀-๿]/.test(code)) return 'มีตัวอักษรไทย ให้เปลี่ยนแป้นเป็นภาษาอังกฤษ';
  const prefix = code.slice(0, 2);
  if (!TRACKING_CODE_PREFIXES.some((p) => p.startsWith(prefix))) return `ต้องขึ้นต้นด้วย ${TRACKING_CODE_PREFIXES.slice(0, -1).join(', ')} หรือ ${TRACKING_CODE_PREFIXES.at(-1)}`;
  if (code.length < TRACKING_CODE_LENGTH) return `ขาด ${TRACKING_CODE_LENGTH - code.length} หลัก (${TRACKING_CODE_HINT})`;
  if (code.length > TRACKING_CODE_LENGTH) return `เกิน ${code.length - TRACKING_CODE_LENGTH} หลัก (${TRACKING_CODE_HINT})`;
  const digits = code.slice(2);
  if (!/^\d{9}$/.test(digits)) return `หลัง ${prefix} ต้องเป็นตัวเลข 9 หลัก (ระวัง O กับ 0, I กับ 1)`;
  const [yy, mm, dd] = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 6)].map(Number);
  const date = new Date(Date.UTC(2000 + yy, mm - 1, dd));
  if (mm < 1 || mm > 12 || date.getUTCMonth() !== mm - 1 || date.getUTCDate() !== dd) return `วันที่ในรหัส (${digits.slice(0, 6)}) ไม่ใช่วันที่จริง`;
  if (date.getTime() > Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() + 1)) return `วันที่ในรหัส (${digits.slice(0, 6)}) ยังมาไม่ถึง`;
  return null;
}

// Lots whose tracking code equals the query or is one typo away.
export async function suggestLocationCountTracking(code) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_location_count_suggest_tracking', { p_code: code });
  return { data: Array.isArray(data) ? data : [], error };
}

// -> { line, matched, lot_on_this_location }
export async function correctLocationCountLine(lineId, { trackingCode, boxes, weight, note, reason, productName = null, customerProductCode = null, lotNo = null }) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_location_count_correct_line', {
    p_line_id: lineId,
    p_tracking_code: trackingCode || null,
    p_counted_boxes: Number(boxes) || 0,
    p_counted_weight: Number(weight) || 0,
    p_note: note || null,
    p_reason: reason,
    p_product_name: productName || null,
    p_customer_product_code: customerProductCode || null,
    p_lot_no: lotNo || null,
  });
  return { data: data ?? null, error };
}

// ── Adjust pallets to the count ("ปรับยอดตามผลนับ") ──────────────────
// Only pallet allocations change (where a lot sits, boxes per pallet); the
// lot balance, withdrawals and billing never do. See
// supabase/migrations/20261204090000_location_count_adjust_from_count.sql.

export const canAdjustLocationCount = canReviewLocationCount;

// { session_status, items: [{ key, action, status, reason, ... }], history: [...] }
// action: SET_QTY | REMOVE | MOVE | PLACE | MANUAL
// status: READY | DONE | STALE | MANUAL
export async function getLocationCountAdjustPlan(sessionId) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_location_count_adjust_plan', { p_session_id: sessionId });
  return { data: data ?? null, error };
}

export async function applyLocationCountAdjustments(sessionId, itemKeys, reason, { markReviewed = false, actorProfileId = null } = {}) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_apply_location_count_adjustments', {
    p_session_id: sessionId,
    p_item_keys: itemKeys,
    p_reason: reason,
    p_mark_reviewed: Boolean(markReviewed),
    p_actor_profile_id: actorProfileId,
  });
  return { data: data ?? null, error };
}

export async function undoLocationCountAdjustment(adjustmentId, actorProfileId = null) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_undo_location_count_adjustment', {
    p_adjustment_id: adjustmentId,
    p_actor_profile_id: actorProfileId,
  });
  return { data: data ?? null, error };
}

// ── Put every lot where the latest count found it ("ใส่ Location ตามผลนับล่าสุด")
// Across all count sessions at once; each row's latest count decides what
// sits on it. Same rules as above: only pallet allocations change. See
// supabase/migrations/20261211100000_location_sync_from_latest_count.sql.

// { items: [{ deposit_line_id, status, reason, trimmed, current, targets, ... }], history: [...] }
// status: READY | SAME | CHANGED | MANUAL
export async function getLatestCountLocationSyncPlan() {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_location_sync_latest_plan');
  return { data: data ?? null, error };
}

// -> { adjustment: { id, adjustment_no } | null, applied, skipped, skipped_items }
// Undo with undoLocationCountAdjustment(adjustment.id).
export async function applyLatestCountLocationSync(depositLineIds, reason, actorProfileId = null) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_apply_location_sync_latest', {
    p_deposit_line_ids: depositLineIds,
    p_reason: reason,
    p_actor_profile_id: actorProfileId,
  });
  return { data: data ?? null, error };
}
