import { ArrowLeft, Check, PartyPopper, Search, SlidersHorizontal, UserPlus } from 'lucide-react';
import { IconLabel } from '../../components/ui/IconLabel.jsx';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { LoadingState } from '../../components/ui/LoadingState.jsx';
import { getPageShellClassName } from '../../config/pageShellPresentation.js';
import { useUserRole } from '../auth/UserRoleProvider.jsx';
import { listCustomerProducts } from '../../services/customerProductCatalogService.js';
import { resolveCountPhotoUrls } from '../../services/customerDocumentAttachmentService.js';
import {
  LOCATION_COUNT_OUTCOMES,
  LOCATION_COUNT_OUTCOME_HINTS,
  LOCATION_COUNT_OUTCOME_LABELS,
  LOCATION_COUNT_STATUS_LABELS,
  canAdjustLocationCount,
  canCorrectLocationCountLine,
  cleanLocationCountNote,
  countLineCustomerKey,
  countLineCustomers,
  locationCountOutcome,
  canReviewLocationCount,
  isLocationCountVariance,
  listLocationCountLines,
  listLocationCountSessions,
  searchLocationCountTracking,
  setLocationCountStatus,
} from '../../services/locationCountService.js';
import { getActiveLocations } from '../../services/warehouseLayoutService.js';
import { StockCountInviteSheet } from '../handheld/StockCountInviteSheet.jsx';
import { StockCountFullReport } from './StockCountFullReport.jsx';
import { StockCountAdjustView } from './StockCountAdjustView.jsx';
import { StockCountSyncLatestView } from './StockCountSyncLatestView.jsx';
import { StockCountBulkCorrectSheet, StockCountCorrectLineSheet } from './StockCountCorrectLineSheet.jsx';
import { downloadExcelWorkbookMultiSheet } from '../../utils/excelFileUtils.js';
import { formatFixed2, round2 } from '../../utils/numberFormat.js';
import { buildPalletCode, parseLocationCode, sortSides } from '../../utils/locationCodeUtils.js';
import { useAllLocationGroups } from '../../components/location/ZonePicker.jsx';
import { zoneNamesForLocationText } from '../../utils/locationGroupUtils.js';

const OUTCOME_COLORS = {
  MATCH: '#059669', SHORT: '#d97706', OVER: '#2563eb', MISSING: '#dc2626', WRONG_LOCATION: '#7c3aed', NOT_IN_SYSTEM: '#475569',
};
const STATUS_COLORS = { OPEN: '#2563eb', SUBMITTED: '#d97706', REVIEWED: '#059669', CANCELLED: '#94a3b8' };

export const EXPORT_HEADERS = [
  'ผล', 'คำอธิบาย', 'Location ที่นับ', 'พาเลท', 'Zone', 'ในระบบอยู่ที่', 'ลูกค้า', 'รหัสสินค้า', 'ชื่อสินค้า', 'LOT', 'รหัสติดตาม',
  'ในระบบ (กล่อง)', 'นับได้ (กล่อง)', 'ต่าง (กล่อง)', 'ในระบบ (กก.)', 'นับได้ (กก.)', 'ต่าง (กก.)',
  'กก. นับได้เป็นค่าประมาณ', 'หมายเหตุ', 'พบที่', 'ผู้นับ', 'เวลานับ',
];
const EXPORT_WIDTHS = [26, 32, 16, 18, 14, 24, 30, 14, 36, 14, 18, 12, 12, 12, 12, 12, 12, 30, 32, 16, 28, 18];
const SUMMARY_HEADERS = ['ผล', 'คำอธิบาย', 'จำนวนรายการ', 'นับได้ (กล่อง)', 'นับได้ (กก.)'];

function Badge({ label, color }) {
  return (
    <span style={{ display: 'inline-block', background: `${color}1a`, color, border: `1px solid ${color}55`, borderRadius: 999, padding: '2px 10px', fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap' }}>
      {label}
    </span>
  );
}

function formatDateTime(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch { return iso; }
}

function palletLabel(line) {
  if (!line.location_id && !line.location_code) return 'ยังไม่ระบุ Location';
  return line.pallet_no != null && line.location_code ? buildPalletCode(line.location_code, line.pallet_no) : (line.location_code ?? '-');
}

function diff(counted, expected) {
  return round2(Number(counted ?? 0) - Number(expected ?? 0));
}

const signed = (text, value) => (value > 0 ? `+${text}` : text);

// "A, B, C, D, E" -> "A, B, C และอีก 2 พาเลท" (the cell's title keeps all).
export function shortPalletList(text, keep = 3) {
  const parts = String(text ?? '').split(', ');
  return parts.length > keep ? `${parts.slice(0, keep).join(', ')} และอีก ${parts.length - keep} พาเลท` : text;
}

// The note under the kg total: what was estimated, what is still missing.
function weightHint({ estimatedWeight, boxesWithoutWeight }) {
  const parts = [];
  if (estimatedWeight) parts.push(`${estimatedWeight.toLocaleString()} รายการคิด กก. จาก กก./กล่อง ของ lot`);
  if (boxesWithoutWeight) parts.push(`${boxesWithoutWeight.toLocaleString()} รายการไม่มี กก. และไม่รู้ lot`);
  return parts.length ? parts.join(' · ') : 'รวมทุกผล (นับได้ − ในระบบ)';
}

// Column widths for the line table (fixed layout; the product name takes
// what is left). Wider than a laptop screen = the wrapper scrolls.
const LINE_COLUMNS = [
  ['photo', 72], ['location', 112], ['zone', 80], ['product', null], ['lot', 128],
  ['expected', 92], ['counted', 92], ['diff', 64], ['result', 212], ['note', 240],
];
const NUM_CELL = { textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' };

// A helper who joined through an invite link has a name but no login.
export function countedByLabel(line) {
  if (line?.counted_by_guest_id || (!line?.counted_by_email && line?.counted_by_name)) return `${line.counted_by_name ?? 'ผู้ช่วย'} (ผู้ช่วย)`;
  return line?.counted_by_email ?? '';
}

// Roles that may count, and so share a helper link (tgd_location_count_assert_staff).
const COUNT_STAFF_ROLES = ['admin', 'warehouse_admin', 'warehouse_manager', 'warehouse_staff'];
const SEARCH_MIN_CHARS = 3;

// Short customer name for a file name: drops the branch in brackets, the
// company form (บริษัท / จำกัด / Co.,Ltd. ...) and punctuation.
export function customerFileSlug(name) {
  return String(name ?? '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/บริษัท|จำกัด|มหาชน|ห้างหุ้นส่วน(สามัญ)?(นิติบุคคล)?/g, ' ')
    .replace(/\b(co\.?\s*,?\s*ltd|company\s+limited|limited|ltd|inc|corp(oration)?|pcl|plc|llc)\b\.?/gi, ' ')
    .replace(/[\\/:*?"<>|,.()&'+]/g, ' ')
    .replace(/[\s-]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 30)
    .replace(/-$/, '');
}

// Count lines whose tracking code, product, LOT or location contains the query.
export function filterCountLines(lines, query) {
  const q = String(query ?? '').trim().toUpperCase();
  if (!q) return lines;
  return lines.filter((l) => [l.tracking_code, l.product_name, l.customer_product_code, l.lot_no, l.location_code]
    .some((v) => String(v ?? '').toUpperCase().includes(q)));
}

// Where the system records each lot, from the session's own lines: the
// pallets it expected stock on (deposit_line_id -> ['31-L-14-03', ...]).
export function systemLocationsByLot(lines) {
  const map = new Map();
  lines.forEach((l) => {
    if (!l.deposit_line_id || !l.allocation_id || !l.location_code) return;
    if (!(Number(l.expected_boxes ?? 0) > 0 || Number(l.expected_weight ?? 0) > 0)) return;
    const label = palletLabel(l);
    const list = map.get(l.deposit_line_id) ?? [];
    if (!list.includes(label)) list.push(label);
    map.set(l.deposit_line_id, list);
  });
  return map;
}

// The system location shown for a "wrong location" line; '' for others.
export function systemLocationText(line, lotLocations) {
  if (locationCountOutcome(line) !== 'WRONG_LOCATION') return '';
  const known = lotLocations.get(line.deposit_line_id);
  if (known?.length) return known.join(', ');
  const note = cleanLocationCountNote(line.note);
  if (note.startsWith('ในระบบอยู่ที่ ')) return note.slice('ในระบบอยู่ที่ '.length);
  if (note === 'ในระบบยังไม่ระบุ Location') return 'ยังไม่ระบุ Location';
  return '';
}

// One workbook: a summary tab, every line, then the two "not on this row"
// cases on their own tabs so nobody mixes them up.
export function buildCountExportSheets(lines, zoneGroups = []) {
  const lotLocations = systemLocationsByLot(lines);
  const toRow = (l) => {
    const outcome = locationCountOutcome(l);
    return {
      'ผล': LOCATION_COUNT_OUTCOME_LABELS[outcome] ?? l.result,
      'คำอธิบาย': LOCATION_COUNT_OUTCOME_HINTS[outcome] ?? '',
      'Location ที่นับ': l.location_code ?? (l.location_id ? '-' : 'ยังไม่ระบุ Location'),
      'พาเลท': l.pallet_no != null ? palletLabel(l) : '',
      'Zone': zoneNamesForLocationText(zoneGroups, l.location_code) || '-',
      'ในระบบอยู่ที่': systemLocationText(l, lotLocations),
      'ลูกค้า': l.customer_name ?? '',
      'รหัสสินค้า': l.customer_product_code ?? '-',
      'ชื่อสินค้า': l.product_name ?? '-',
      'LOT': l.lot_no ?? '-',
      'รหัสติดตาม': l.tracking_code ?? '-',
      'ในระบบ (กล่อง)': Number(l.expected_boxes ?? 0),
      'นับได้ (กล่อง)': Number(l.counted_boxes ?? 0),
      'ต่าง (กล่อง)': diff(l.counted_boxes, l.expected_boxes),
      'ในระบบ (กก.)': Number(l.expected_weight ?? 0),
      'นับได้ (กก.)': Number(l.counted_weight ?? 0),
      'กก. นับได้เป็นค่าประมาณ': l.weight_estimated ? `ใช่ (${Number(l.counted_boxes ?? 0).toLocaleString()} กล่อง × ${l.weight_per_box} กก.)` : '',
      'ต่าง (กก.)': diff(l.counted_weight, l.expected_weight),
      'หมายเหตุ': cleanLocationCountNote(l.note),
      'พบที่': l.found_location_code ?? '',
      'ผู้นับ': countedByLabel(l),
      'เวลานับ': formatDateTime(l.counted_at),
    };
  };
  const ofOutcome = (o) => lines.filter((l) => locationCountOutcome(l) === o);
  const summaryRows = LOCATION_COUNT_OUTCOMES.map((o) => {
    const list = ofOutcome(o);
    return {
      'ผล': LOCATION_COUNT_OUTCOME_LABELS[o],
      'คำอธิบาย': LOCATION_COUNT_OUTCOME_HINTS[o],
      'จำนวนรายการ': list.length,
      'นับได้ (กล่อง)': round2(list.reduce((s, l) => s + Number(l.counted_boxes ?? 0), 0)),
      'นับได้ (กก.)': round2(list.reduce((s, l) => s + Number(l.counted_weight ?? 0), 0)),
    };
  });
  return [
    { name: 'สรุป', rows: summaryRows, headers: SUMMARY_HEADERS, columnWidths: [26, 36, 14, 14, 14] },
    { name: 'ผลการนับทั้งหมด', rows: lines.map(toRow), headers: EXPORT_HEADERS, columnWidths: EXPORT_WIDTHS },
    { name: 'มีในระบบ-Location ไม่ตรง', rows: ofOutcome('WRONG_LOCATION').map(toRow), headers: EXPORT_HEADERS, columnWidths: EXPORT_WIDTHS },
    { name: 'ไม่มีในระบบ', rows: ofOutcome('NOT_IN_SYSTEM').map(toRow), headers: EXPORT_HEADERS, columnWidths: EXPORT_WIDTHS },
  ];
}

export function StockCountReviewPage() {
  const { role } = useUserRole();
  const canReview = canReviewLocationCount(role);
  const canAdjust = canAdjustLocationCount(role);
  const zoneGroups = useAllLocationGroups();
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [lines, setLines] = useState([]);
  const [linesLoading, setLinesLoading] = useState(false);
  const [varianceOnly, setVarianceOnly] = useState(true);
  // A result card picked as a filter (null = all / variances).
  const [outcomeFilter, setOutcomeFilter] = useState(null);
  // '' = every customer; a customer id; or NO_CUSTOMER.
  const [customerFilter, setCustomerFilter] = useState('');
  const [photos, setPhotos] = useState({});
  const [reviewNote, setReviewNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [stockHits, setStockHits] = useState({ query: '', hits: [], loading: false });
  const [inviteOpen, setInviteOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  // Rows ticked for a bulk tracking-code correction.
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [savedMessage, setSavedMessage] = useState('');
  // 'lines' = what was counted; 'full' = whole warehouse incl. not counted / no location;
  // 'adjust' = fix pallets to the count.
  const [view, setView] = useState('lines');
  // "ใส่ Location ตามผลนับล่าสุด" across all sessions, opened from the session list.
  const [syncOpen, setSyncOpen] = useState(false);
  const [locations, setLocations] = useState([]);
  const canInvite = COUNT_STAFF_ROLES.includes(role);

  // Rooms/sides for the invite sheet.
  useEffect(() => {
    if (!canInvite) return;
    getActiveLocations().then(({ data }) => setLocations(data ?? []));
  }, [canInvite]);
  const parsedLocations = useMemo(() => locations.map((l) => parseLocationCode(l.code)).filter(Boolean), [locations]);
  const rooms = useMemo(() => [...new Set(parsedLocations.map((p) => p.room))].sort((a, b) => a.localeCompare(b, 'th', { numeric: true })), [parsedLocations]);
  const sidesForRoom = (room) => sortSides(new Set(parsedLocations.filter((p) => p.room === room).map((p) => p.side)));

  // While a count is open, also show where a pallet sits right now (counted or not).
  useEffect(() => {
    const q = query.trim();
    if (!selected?.id || selected.status !== 'OPEN' || q.length < SEARCH_MIN_CHARS) {
      setStockHits({ query: '', hits: [], loading: false });
      return undefined;
    }
    let alive = true;
    setStockHits((prev) => ({ ...prev, loading: true }));
    const timer = setTimeout(async () => {
      const { data } = await searchLocationCountTracking(selected.id, q);
      if (alive) setStockHits({ query: q, hits: data ?? [], loading: false });
    }, 350);
    return () => { alive = false; clearTimeout(timer); };
  }, [query, selected?.id, selected?.status]);

  async function loadSessions() {
    setLoading(true);
    const result = await listLocationCountSessions();
    setSessions(result.data ?? []);
    setError(result.error?.message ?? '');
    setLoading(false);
    return result.data ?? [];
  }

  useEffect(() => { loadSessions(); }, []);

  async function openSession(session) {
    setSelected(session);
    setQuery('');
    setOutcomeFilter(null);
    setCustomerFilter('');
    setSelectedIds(new Set());
    setSavedMessage('');
    setView('lines');
    setLines([]); setPhotos({}); setReviewNote(session.review_note ?? ''); setError('');
    setLinesLoading(true);
    const result = await listLocationCountLines(session.id);
    setLinesLoading(false);
    if (result.error) { setError(result.error.message ?? 'โหลดผลการนับไม่สำเร็จ'); return; }
    const loaded = result.data ?? [];
    setLines(loaded);
    const withLine = loaded.filter((l) => l.deposit_line_id);
    if (withLine.length) {
      const { data: products } = await listCustomerProducts({});
      const { data: resolved } = await resolveCountPhotoUrls(withLine, products ?? []);
      setPhotos(resolved ?? {});
    }
  }

  // After an adjustment: status may now be REVIEWED; lines stay as counted.
  // After a correction: reload the lines (the lot match and kg estimate
  // come from the server), keep the filters as they are.
  async function handleCorrected(result) {
    const code = result?.line?.tracking_code ?? '';
    setEditing(null);
    setSavedMessage(result?.matched
      ? `แก้ไขแล้ว: ${code} ตรงกับ lot ในระบบ${result.lot_on_this_location ? ' (lot นี้มีพาเลทที่ Location นี้อยู่แล้ว ตรวจรายการ "ไม่พบ" ของแถวนี้ด้วย)' : ''}`
      : `แก้ไขแล้ว: ${code || 'ไม่มีรหัส'} ยังไม่ตรงกับ lot ในระบบ`);
    const reloaded = await listLocationCountLines(selected.id);
    if (reloaded.error) { setError(reloaded.error.message ?? 'โหลดผลการนับไม่สำเร็จ'); return; }
    setLines(reloaded.data ?? []);
  }

  // Bulk correction: rows that failed stay selected (and the sheet stays
  // open to list them); the rest are reloaded as corrected.
  async function handleBulkCorrected({ saved, failed, code }, allOk) {
    setSavedMessage(`แก้รหัสเป็น ${code} แล้ว ${saved} แถว${failed.length ? ` · ไม่สำเร็จ ${failed.length} แถว` : ''}`);
    setSelectedIds(new Set(failed.map((f) => f.line.id)));
    if (allOk) setBulkOpen(false);
    const reloaded = await listLocationCountLines(selected.id);
    if (reloaded.error) { setError(reloaded.error.message ?? 'โหลดผลการนับไม่สำเร็จ'); return; }
    setLines(reloaded.data ?? []);
  }

  async function refreshSelected() {
    if (!selected) return;
    const refreshed = await loadSessions();
    const next = refreshed.find((s) => s.id === selected.id);
    if (next) setSelected(next);
  }

  async function changeStatus(status) {
    if (!selected) return;
    const confirmText = status === 'CANCELLED' ? `ยกเลิกรอบนับ ${selected.count_no}?` : `บันทึกว่าตรวจผลการนับ ${selected.count_no} แล้ว?`;
    if (!window.confirm(confirmText)) return;
    setBusy(true); setError('');
    const result = await setLocationCountStatus(selected.id, status, { note: reviewNote });
    setBusy(false);
    if (result.error) { setError(result.error.message ?? 'บันทึกไม่สำเร็จ'); return; }
    const refreshed = await loadSessions();
    setSelected(refreshed.find((s) => s.id === selected.id) ?? null);
  }

  // A search looks through every line, not only the variances.
  // Customer filter scopes the cards, the table and the export.
  const customers = useMemo(() => countLineCustomers(lines), [lines]);
  const scopedLines = useMemo(
    () => (customerFilter ? lines.filter((l) => countLineCustomerKey(l) === customerFilter) : lines),
    [lines, customerFilter],
  );
  const exportCustomerSlug = customerFileSlug(customers.find((c) => c.key === customerFilter)?.name);
  const visibleLines = useMemo(() => {
    if (query.trim()) return filterCountLines(scopedLines, query);
    if (outcomeFilter) return scopedLines.filter((l) => locationCountOutcome(l) === outcomeFilter);
    return varianceOnly ? scopedLines.filter(isLocationCountVariance) : scopedLines;
  }, [scopedLines, varianceOnly, query, outcomeFilter]);
  const lotLocations = useMemo(() => systemLocationsByLot(lines), [lines]);
  const canBulkCorrect = selected?.status !== 'CANCELLED';
  const selectableVisible = useMemo(
    () => (canBulkCorrect ? visibleLines.filter((l) => canCorrectLocationCountLine(role, l)) : []),
    [visibleLines, role, canBulkCorrect],
  );
  const selectedLines = useMemo(() => lines.filter((l) => selectedIds.has(l.id)), [lines, selectedIds]);
  const allVisibleSelected = selectableVisible.length > 0 && selectableVisible.every((l) => selectedIds.has(l.id));
  function toggleSelected(id) {
    setSelectedIds((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }
  function toggleAllVisible() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) selectableVisible.forEach((l) => next.delete(l.id));
      else selectableVisible.forEach((l) => next.add(l.id));
      return next;
    });
  }
  const summary = useMemo(() => {
    const byOutcome = {};
    const diffByOutcome = {};
    scopedLines.forEach((l) => {
      const o = locationCountOutcome(l);
      byOutcome[o] = (byOutcome[o] ?? 0) + 1;
      const d = diffByOutcome[o] ?? { boxes: 0, weight: 0 };
      diffByOutcome[o] = { boxes: round2(d.boxes + diff(l.counted_boxes, l.expected_boxes)), weight: round2(d.weight + diff(l.counted_weight, l.expected_weight)) };
    });
    return {
      locations: new Set(scopedLines.filter((l) => l.location_id).map((l) => l.location_id)).size,
      unlocatedLots: scopedLines.filter((l) => !l.location_id).length,
      byOutcome,
      diffByOutcome,
      // Counted boxes with no weight typed in: they pull the kg total down.
      estimatedWeight: scopedLines.filter((l) => l.weight_estimated).length,
      boxesWithoutWeight: scopedLines.filter((l) => Number(l.counted_boxes ?? 0) > 0 && !(Number(l.counted_weight ?? 0) > 0)).length,
      variances: scopedLines.filter(isLocationCountVariance).length,
      allVariances: lines.filter(isLocationCountVariance).length,
      boxDiff: round2(scopedLines.reduce((s, l) => s + diff(l.counted_boxes, l.expected_boxes), 0)),
      weightDiff: round2(scopedLines.reduce((s, l) => s + diff(l.counted_weight, l.expected_weight), 0)),
    };
  }, [lines, scopedLines]);

  function handleExport() {
    downloadExcelWorkbookMultiSheet(buildCountExportSheets(scopedLines, zoneGroups), `stock-count-${selected.count_no}${customerFilter ? `-${exportCustomerSlug}` : ''}.xlsx`);
  }

  return (
    <section className={getPageShellClassName()}>
      <PageHeader title="นับสต็อก" description="ผลการนับสต็อกจากศูนย์สแกน — ระบบไม่ปรับยอดเอง กด ปรับยอดตามผลนับ เพื่อแก้พาเลทตามที่นับได้ (หรือแก้เองที่ ยอดคงเหลือ → จัดการ Location)" />
      {error && <div className="banner banner-danger" role="alert" style={{ marginBottom: 16 }}>{error}</div>}

      {!selected && syncOpen ? (
        <StockCountSyncLatestView onBack={() => setSyncOpen(false)} />
      ) : !selected ? (
        loading ? <LoadingState /> : (
          <>
          {canAdjust && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 12 }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setSyncOpen(true)} data-testid="stock-count-open-sync">
                <IconLabel icon={SlidersHorizontal} size={14} gap={6}>ใส่ Location ตามผลนับล่าสุด (ทั้งหมด)</IconLabel>
              </button>
            </div>
          )}
          <div className="table-wrapper">
            <table className="data-table" data-testid="stock-count-session-table">
              <thead>
                <tr>
                  <th>เลขที่</th><th>เริ่มนับ</th><th>ผู้นับ</th><th>สถานะ</th>
                  <th style={{ textAlign: 'right' }}>Location</th><th style={{ textAlign: 'right' }}>รายการ</th><th style={{ textAlign: 'right' }}>ไม่ตรง</th><th />
                </tr>
              </thead>
              <tbody>
                {sessions.length ? sessions.map((s) => (
                  <tr key={s.id}>
                    <td style={{ fontWeight: 700 }}>{s.count_no}</td>
                    <td>{formatDateTime(s.started_at)}</td>
                    <td>{s.started_by_email ?? '-'}</td>
                    <td><Badge label={LOCATION_COUNT_STATUS_LABELS[s.status] ?? s.status} color={STATUS_COLORS[s.status] ?? '#64748b'} /></td>
                    <td style={{ textAlign: 'right' }}>{s.locationCount}</td>
                    <td style={{ textAlign: 'right' }}>{s.lineCount}</td>
                    <td style={{ textAlign: 'right', fontWeight: 700, color: s.varianceCount ? '#d97706' : undefined }}>{s.varianceCount}</td>
                    <td><button type="button" className="btn btn-secondary btn-sm" onClick={() => openSession(s)}>ดูผล</button></td>
                  </tr>
                )) : (
                  <tr><td colSpan={8}>ยังไม่มีรอบนับ — เริ่มนับได้ที่ศูนย์สแกน → นับสต็อก</td></tr>
                )}
              </tbody>
            </table>
          </div>
          </>
        )
      ) : (
        <>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 16 }}>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelected(null)}><IconLabel icon={ArrowLeft} size={14} gap={4}>รายการรอบนับ</IconLabel></button>
            <h3 style={{ margin: 0 }}>{selected.count_no}</h3>
            <Badge label={LOCATION_COUNT_STATUS_LABELS[selected.status] ?? selected.status} color={STATUS_COLORS[selected.status] ?? '#64748b'} />
            <span style={{ color: 'var(--tgd-muted-text)', fontSize: 13 }}>
              เริ่ม {formatDateTime(selected.started_at)} · {selected.started_by_email ?? '-'}
              {selected.reviewed_at ? ` · ตรวจแล้ว ${formatDateTime(selected.reviewed_at)}` : ''}
            </span>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {canInvite && selected.status === 'OPEN' && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setInviteOpen(true)} data-testid="stock-count-review-invite">
                  <IconLabel icon={UserPlus} size={14} gap={6}>ชวนคนช่วยนับ (ส่งลิงก์)</IconLabel>
                </button>
              )}
              {canAdjust && selected.status !== 'CANCELLED' && view !== 'adjust' && (
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setView('adjust')} data-testid="stock-count-open-adjust">
                  <IconLabel icon={SlidersHorizontal} size={14} gap={6}>ปรับยอดตามผลนับ{summary.allVariances ? ` (${summary.allVariances})` : ''}</IconLabel>
                </button>
              )}
            </div>
          </div>
          {inviteOpen && (
            <StockCountInviteSheet session={selected} zones={rooms} defaultRoom={rooms[0] ?? ''} defaultSide=""
              sidesForRoom={sidesForRoom} onClose={() => setInviteOpen(false)} />
          )}
          {editing && (
            <StockCountCorrectLineSheet line={editing} onClose={() => setEditing(null)} onSaved={handleCorrected} />
          )}
          {bulkOpen && selectedLines.length > 0 && (
            <StockCountBulkCorrectSheet lines={selectedLines} onClose={() => setBulkOpen(false)} onDone={handleBulkCorrected} />
          )}
          {savedMessage && <div className="banner banner-success" role="status" style={{ marginBottom: 12 }} data-testid="stock-count-correct-saved">{savedMessage}</div>}

          {view === 'adjust' && (
            <StockCountAdjustView session={selected} onBack={() => setView('lines')} onChanged={() => refreshSelected()} />
          )}

          {view !== 'adjust' && <div role="tablist" aria-label="มุมมอง" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
            <button type="button" role="tab" aria-selected={view === 'lines'} className={`btn btn-sm ${view === 'lines' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setView('lines')} data-testid="stock-count-view-lines">ผลการนับ</button>
            <button type="button" role="tab" aria-selected={view === 'full'} className={`btn btn-sm ${view === 'full' ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setView('full')} data-testid="stock-count-view-full">รายงานครบทุกรายการ (รวมที่ยังไม่นับ / ยังไม่ระบุ Location)</button>
          </div>}

          {view === 'full' && (
            <div style={{ marginBottom: 12 }}>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', maxWidth: 420, border: '1px solid var(--tgd-border)', borderRadius: 8, padding: '0 10px', background: 'var(--tgd-surface)', marginBottom: 12 }}>
                <Search size={16} aria-hidden="true" style={{ flexShrink: 0, color: 'var(--tgd-muted-text)' }} />
                <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} data-testid="stock-count-full-search"
                  aria-label="ค้นหาในรายงาน" placeholder="ค้นหารหัสติดตาม / สินค้า / LOT / Location / ลูกค้า"
                  style={{ flex: 1, minWidth: 0, border: 'none', outline: 'none', background: 'transparent', padding: '8px 0', fontSize: 14 }} />
              </label>
              <StockCountFullReport session={selected} query={query} zoneGroups={zoneGroups} />
            </div>
          )}

          {view === 'lines' && (<>
          {customers.length > 1 && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
              <label htmlFor="stock-count-customer" style={{ fontSize: 14, fontWeight: 600 }}>ลูกค้า</label>
              <select id="stock-count-customer" className="form-control" value={customerFilter} data-testid="stock-count-customer-filter"
                onChange={(e) => { setCustomerFilter(e.target.value); setSelectedIds(new Set()); }}
                style={{ width: 'auto', minWidth: 260, maxWidth: '100%' }}>
                <option value="">ทุกลูกค้า ({lines.length.toLocaleString()} รายการ)</option>
                {customers.map((c) => <option key={c.key} value={c.key}>{c.name} ({c.count.toLocaleString()})</option>)}
              </select>
              {customerFilter && (
                <span style={{ fontSize: 13, color: 'var(--tgd-muted-text)' }}>
                  การ์ด ตาราง และ Excel ด้านล่างแสดงเฉพาะลูกค้านี้
                </span>
              )}
            </div>
          )}
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
            {[
              ['Location ที่นับ', summary.locations],
              ['lot ไม่ระบุ Location ที่นับ', summary.unlocatedLots],
              ['ต่างรวม (กล่อง)', summary.boxDiff.toLocaleString(), 'รวมทุกผล (นับได้ − ในระบบ)'],
              ['ต่างรวม (กก.)', formatFixed2(summary.weightDiff),
                weightHint(summary),
                Boolean(summary.boxesWithoutWeight)],
            ].map(([label, value, hint, warn]) => (
              <div key={label} data-testid={`stock-count-stat-${label}`} style={{ flex: '1 1 160px', background: 'var(--tgd-surface)', border: '1px solid var(--tgd-border)', borderRadius: 10, padding: '8px 14px' }}>
                <div style={{ fontSize: 11, color: 'var(--tgd-muted-text)' }}>{label}</div>
                <div style={{ fontSize: 18, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
                {hint && <div style={{ fontSize: 11, lineHeight: 1.4, color: warn ? '#b45309' : 'var(--tgd-muted-text)', fontWeight: warn ? 600 : 400 }}>{hint}</div>}
              </div>
            ))}
          </div>
          <div role="group" aria-label="กรองตามผลการนับ" data-testid="stock-count-outcome-cards"
            style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 16 }}>
            {LOCATION_COUNT_OUTCOMES.map((o) => {
              const active = outcomeFilter === o;
              const color = OUTCOME_COLORS[o];
              return (
                <button key={o} type="button" aria-pressed={active} data-testid={`stock-count-outcome-${o}`}
                  className="stock-count-outcome-card"
                  onClick={() => { setQuery(''); setOutcomeFilter(active ? null : o); }}
                  style={{
                    '--outcome-color': color,
                    background: active ? `${color}14` : undefined,
                    borderColor: active ? color : undefined,
                    borderTopColor: color,
                  }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color }}>{LOCATION_COUNT_OUTCOME_LABELS[o]}</div>
                  <div style={{ fontSize: 22, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{(summary.byOutcome[o] ?? 0).toLocaleString()}</div>
                  <div style={{ fontSize: 11, color: 'var(--tgd-muted-text)', lineHeight: 1.4 }}>{LOCATION_COUNT_OUTCOME_HINTS[o]}</div>
                  {o !== 'MATCH' && summary.byOutcome[o] ? (
                    <div style={{ fontSize: 11, marginTop: 4, fontVariantNumeric: 'tabular-nums' }}>
                      ต่าง {signed(summary.diffByOutcome[o].boxes.toLocaleString(), summary.diffByOutcome[o].boxes)} กล่อง · {signed(formatFixed2(summary.diffByOutcome[o].weight), summary.diffByOutcome[o].weight)} กก.
                    </div>
                  ) : null}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', flex: '1 1 280px', maxWidth: 420, border: '1px solid var(--tgd-border)', borderRadius: 8, padding: '0 10px', background: 'var(--tgd-surface)' }}>
              <Search size={16} aria-hidden="true" style={{ flexShrink: 0, color: 'var(--tgd-muted-text)' }} />
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} data-testid="stock-count-review-search"
                aria-label="ค้นหารหัสติดตาม" placeholder="ค้นหารหัสติดตาม / เลขท้าย / สินค้า / LOT / Location"
                style={{ flex: 1, minWidth: 0, border: 'none', outline: 'none', background: 'transparent', padding: '8px 0', fontSize: 14 }} />
            </label>
            {outcomeFilter && !query.trim() ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOutcomeFilter(null)} data-testid="stock-count-outcome-clear">
                แสดงเฉพาะ: {LOCATION_COUNT_OUTCOME_LABELS[outcomeFilter]} ✕
              </button>
            ) : (
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14, opacity: query.trim() ? 0.5 : 1 }} title={query.trim() ? 'ขณะค้นหา แสดงทุกผลที่ตรงกับคำค้น' : undefined}>
                <input type="checkbox" checked={varianceOnly} disabled={Boolean(query.trim())} onChange={(e) => setVarianceOnly(e.target.checked)} data-testid="stock-count-variance-only" />
                เฉพาะที่ไม่ตรง
              </label>
            )}
            <button type="button" className="btn btn-secondary btn-sm" onClick={handleExport} disabled={!scopedLines.length}>Export Excel</button>
            <Link to="/inventory" className="btn btn-secondary btn-sm">ไปหน้ายอดคงเหลือ (แก้ Location/พาเลท)</Link>
          </div>

          {selected.status === 'OPEN' && query.trim().length >= SEARCH_MIN_CHARS && (
            <div data-testid="stock-count-review-stock-hits" style={{ marginBottom: 16, border: '1px solid var(--tgd-border)', borderRadius: 10, padding: '10px 14px', background: 'var(--tgd-surface)' }}>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>ตำแหน่งในระบบตอนนี้</div>
              {stockHits.loading ? <div style={{ fontSize: 13, color: 'var(--tgd-muted-text)' }}>กำลังค้นหา...</div>
                : stockHits.hits.length ? (
                  <div style={{ display: 'grid', gap: 4 }}>
                    {stockHits.hits.map((h) => (
                      <div key={h.allocation_id} style={{ fontSize: 13, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>{h.pallet_no != null ? buildPalletCode(h.location_code, h.pallet_no) : h.location_code}</span>
                        <span style={{ fontFamily: 'monospace' }}>{h.tracking_code}</span>
                        <span>{h.product_name ?? '-'}</span>
                        <span style={{ color: 'var(--tgd-muted-text)' }}>LOT {h.lot_no ?? '-'} · {Number(h.expected_boxes ?? 0).toLocaleString()} กล่อง</span>
                        <span style={{ color: h.row_counted ? '#059669' : 'var(--tgd-muted-text)', fontWeight: 700 }}>{h.row_counted ? 'แถวนี้นับแล้ว' : 'แถวนี้ยังไม่นับ'}</span>
                      </div>
                    ))}
                  </div>
                ) : <div style={{ fontSize: 13, color: 'var(--tgd-muted-text)' }}>ไม่พบในพาเลทที่มีสต็อก</div>}
            </div>
          )}

          {selectedIds.size > 0 && (
            <div data-testid="stock-count-bulk-bar" role="region" aria-label="แถวที่เลือก"
              style={{ position: 'sticky', top: 0, zIndex: 5, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10, padding: '8px 12px', border: '1px solid #7c3aed', borderRadius: 10, background: 'var(--tgd-surface)' }}>
              <strong style={{ fontSize: 14 }}>เลือก {selectedIds.size} แถว</strong>
              <span style={{ fontSize: 13, color: 'var(--tgd-muted-text)' }}>
                รวม {selectedLines.reduce((s, l) => s + Number(l.counted_boxes ?? 0), 0).toLocaleString()} กล่อง
              </span>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setBulkOpen(true)} data-testid="stock-count-bulk-correct">แก้รหัสติดตามที่เลือก</button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSelectedIds(new Set())}>ล้างที่เลือก</button>
            </div>
          )}

          {linesLoading ? <LoadingState /> : (
            <div className="table-wrapper">
              <table className="data-table stock-count-line-table" style={{ fontSize: 13, tableLayout: 'fixed', width: '100%', minWidth: 1220 }} data-testid="stock-count-line-table">
                <colgroup>
                  {LINE_COLUMNS.map(([key, width]) => <col key={key} style={width ? { width } : undefined} />)}
                </colgroup>
                <thead>
                  <tr>
                    <th>
                      {selectableVisible.length > 0 ? (
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }} title="เลือกทุกแถวที่แก้ได้ในหน้านี้">
                          <input type="checkbox" aria-label="เลือกทุกแถวที่แก้ได้" data-testid="stock-count-select-all"
                            checked={allVisibleSelected} onChange={toggleAllVisible} />
                          รูป
                        </label>
                      ) : 'รูป'}
                    </th><th>Location / พาเลท</th><th>Zone</th><th>สินค้า</th><th>LOT / รหัสติดตาม</th>
                    <th style={NUM_CELL}>ในระบบ</th><th style={NUM_CELL}>นับได้</th><th style={NUM_CELL}>ต่าง</th>
                    <th>ผล</th><th>หมายเหตุ / ผู้นับ</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleLines.length ? visibleLines.map((l) => {
                    const photo = l.deposit_line_id ? photos[l.deposit_line_id] : null;
                    const boxDiff = diff(l.counted_boxes, l.expected_boxes);
                    const outcome = locationCountOutcome(l);
                    const systemAt = systemLocationText(l, lotLocations);
                    const note = cleanLocationCountNote(l.note);
                    return (
                      <tr key={l.id} style={selectedIds.has(l.id) ? { background: 'color-mix(in srgb, #7c3aed 6%, transparent)' } : undefined}>
                        <td>
                          {canBulkCorrect && canCorrectLocationCountLine(role, l) && (
                            <input type="checkbox" aria-label={`เลือก ${palletLabel(l)} ${l.tracking_code ?? ''}`} data-testid={`stock-count-select-${l.id}`}
                              checked={selectedIds.has(l.id)} onChange={() => toggleSelected(l.id)} style={{ display: 'block', marginBottom: 4 }} />
                          )}
                          {photo ? (
                            <a href={photo.url} target="_blank" rel="noopener noreferrer">
                              <img src={photo.url} alt="" style={{ width: 56, height: 56, objectFit: 'cover', borderRadius: 6, display: 'block' }} />
                            </a>
                          ) : <span style={{ color: 'var(--tgd-muted-text)', fontSize: 11 }}>ไม่มีรูป</span>}
                        </td>
                        <td style={{ fontFamily: 'monospace', fontWeight: 700, overflowWrap: 'anywhere' }}>{palletLabel(l)}</td>
                        <td style={{ overflowWrap: 'anywhere' }}>{zoneNamesForLocationText(zoneGroups, l.location_code) || '-'}</td>
                        <td style={{ overflowWrap: 'anywhere' }}>
                          <div style={{ fontWeight: 600 }}>{l.product_name ?? '-'}</div>
                          <div style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>{l.customer_product_code ?? ''}</div>
                        </td>
                        <td style={{ overflowWrap: 'anywhere' }}>
                          <div>{l.lot_no ?? '-'}</div>
                          <div style={{ fontSize: 12, fontFamily: 'monospace', color: 'var(--tgd-muted-text)' }}>{l.tracking_code ?? ''}</div>
                        </td>
                        <td style={NUM_CELL}>{Number(l.expected_boxes ?? 0).toLocaleString()}<div style={{ fontSize: 11, color: 'var(--tgd-muted-text)' }}>{formatFixed2(l.expected_weight ?? 0)} กก.</div></td>
                        <td style={NUM_CELL}>{Number(l.counted_boxes ?? 0).toLocaleString()}<div style={{ fontSize: 11, color: 'var(--tgd-muted-text)' }}>{formatFixed2(l.counted_weight ?? 0)} กก.</div>{l.weight_estimated && <div title={`ประมาณจาก ${l.weight_per_box} กก./กล่อง ของ lot`} style={{ fontSize: 11, color: '#b45309', fontWeight: 600 }}>ประมาณ</div>}</td>
                        <td style={{ ...NUM_CELL, fontWeight: 700, color: boxDiff < 0 ? '#dc2626' : boxDiff > 0 ? '#2563eb' : undefined }}>
                          {boxDiff > 0 ? '+' : ''}{boxDiff.toLocaleString()}
                        </td>
                        <td>
                          <Badge label={LOCATION_COUNT_OUTCOME_LABELS[outcome] ?? l.result} color={OUTCOME_COLORS[outcome] ?? '#64748b'} />
                          {systemAt && <div style={{ fontSize: 12, marginTop: 4 }}>ในระบบอยู่ที่ <span title={systemAt} style={{ fontFamily: systemAt === 'ยังไม่ระบุ Location' ? undefined : 'monospace', fontWeight: 700 }}>{shortPalletList(systemAt)}</span></div>}
                          {outcome === 'NOT_IN_SYSTEM' && <div style={{ fontSize: 12, marginTop: 4, color: 'var(--tgd-muted-text)' }}>ไม่พบรหัสนี้ในระบบ</div>}
                        </td>
                        <td style={{ overflowWrap: 'anywhere' }}>
                          <div>{systemAt &&(note.startsWith('ในระบบอยู่ที่') || note === 'ในระบบยังไม่ระบุ Location') ? '' : note}</div>
                          {l.found_location_code && <div style={{ fontSize: 12 }}>พบที่ {l.found_location_code}</div>}
                          <div style={{ fontSize: 11, color: 'var(--tgd-muted-text)' }}>{countedByLabel(l)} · {formatDateTime(l.counted_at)}</div>
                          {l.edited_at && (
                            <div style={{ fontSize: 11, color: '#7c3aed' }} title={l.edit_reason ?? ''} data-testid={`stock-count-edited-${l.id}`}>
                              แก้ไขแล้ว · {l.edited_by_email ?? ''} · {formatDateTime(l.edited_at)}
                            </div>
                          )}
                          {canCorrectLocationCountLine(role, l) && selected.status !== 'CANCELLED' && (
                            <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: 4 }} onClick={() => setEditing(l)} data-testid={`stock-count-correct-${l.id}`}>
                              แก้ไข
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  }) : (
                    <tr><td colSpan={10}>{query.trim() ? 'ไม่พบผลการนับที่ตรงกับคำค้น' : outcomeFilter ? `ไม่มีรายการ "${LOCATION_COUNT_OUTCOME_LABELS[outcomeFilter]}"` : varianceOnly ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>ไม่มีรายการที่ไม่ตรง<PartyPopper size={16} aria-hidden="true" /></span> : 'ยังไม่มีผลการนับ'}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          )}

          </>)}

          {canReview && view !== 'adjust' && (selected.status === 'SUBMITTED' || selected.status === 'OPEN') && (
            <div style={{ marginTop: 20, display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              {selected.status === 'SUBMITTED' && (
                <>
                  <label className="form-field" style={{ flex: '1 1 320px', margin: 0 }}>
                    <span>หมายเหตุการตรวจ</span>
                    <input className="form-control" value={reviewNote} onChange={(e) => setReviewNote(e.target.value)} placeholder="เช่น แก้ยอดพาเลท 42-R-11-02 แล้ว" />
                  </label>
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => changeStatus('REVIEWED')} data-testid="stock-count-mark-reviewed"><IconLabel icon={Check} size={14} gap={6}>ตรวจแล้ว</IconLabel></button>
                </>
              )}
              {selected.status === 'OPEN' && (
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => changeStatus('CANCELLED')}>ยกเลิกรอบนับ</button>
              )}
            </div>
          )}
          {selected.review_note && selected.status === 'REVIEWED' && (
            <p style={{ marginTop: 16 }}><strong>หมายเหตุการตรวจ:</strong> {selected.review_note}</p>
          )}
        </>
      )}
    </section>
  );
}
