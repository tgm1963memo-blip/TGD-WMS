import { AlertTriangle, Camera, Check, CheckCircle2, ChevronRight, Circle, Hourglass, Package, Pencil, Play, Search, X } from 'lucide-react';
import { IconLabel } from '../../components/ui/IconLabel.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { C, TopBar, triggerSuccessFeedback, useCameraScanner } from './handheldUi.jsx';
import { useHandheldAuth } from './HandheldContext.jsx';
import { InviteButton, StockCountInviteSheet, scopeLabel } from './StockCountInviteSheet.jsx';
import { StockCountUnlocatedScreen } from './StockCountUnlocatedScreen.jsx';
import { getActiveLocations } from '../../services/warehouseLayoutService.js';
import { useZonePicker, narrowSides, narrowRows, ZoneChips } from '../../components/location/ZonePicker.jsx';
import { listCustomerProducts } from '../../services/customerProductCatalogService.js';
import { resolveCountPhotoUrls } from '../../services/customerDocumentAttachmentService.js';
import {
  getLocationCountExpected,
  getOpenLocationCountSession,
  isLocationCountVariance,
  listLocationCountLines,
  listLocationCountRowSaves,
  parseRowSaveConflict,
  recordLocationCountRow,
  searchLocationCountTracking,
  setLocationCountStatus,
  startLocationCount,
} from '../../services/locationCountService.js';
import { buildPalletCode, formatRowLabel, formatSideLabel, parseLocationCode, sortSides } from '../../utils/locationCodeUtils.js';
import { formatFixed2 } from '../../utils/numberFormat.js';
import { useOnlineStatus } from '../../hooks/useOnlineStatus.js';

const SEARCH_MIN_CHARS = 3;
const SEARCH_DEBOUNCE_MS = 350;
// Several people count the same session at once (staff + invited helpers):
// re-read what has been saved this often so row statuses stay current.
export const LIVE_REFRESH_MS = 30_000;

export function countedByName(line) {
  if (line?.counted_by_guest_id) return `${line.counted_by_name ?? 'ผู้ช่วย'} (ผู้ช่วย)`;
  return line?.counted_by_name || (line?.counted_by_email ? String(line.counted_by_email).split('@')[0] : 'คนอื่น');
}

// Most recent saved line on a location that someone other than this
// counter recorded, or null.
export function latestOtherCount(lines, locationId, isMine) {
  return (lines ?? [])
    .filter((l) => l.location_id === locationId && !isMine(l))
    .sort((a, b) => String(b.counted_at ?? '').localeCompare(String(a.counted_at ?? '')))[0] ?? null;
}

// A row's save record shaped like a count line, so the same helpers work
// for rows saved as empty (which leave no lines).
export function rowSaveAsLine(save) {
  return {
    location_id: save.location_id,
    counted_at: save.saved_at,
    counted_by_profile_id: save.saved_by_profile_id ?? null,
    counted_by_email: save.saved_by_email ?? null,
    counted_by_guest_id: save.saved_by_guest_id ?? null,
    counted_by_name: save.saved_by_name ?? null,
  };
}

function formatClock(value) {
  if (!value) return '';
  try { return new Date(value).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
}

export function matchesTrackingQuery(trackingCode, query) {
  const q = String(query ?? '').trim().toUpperCase();
  return !q || String(trackingCode ?? '').toUpperCase().includes(q);
}

// Tracking code with the searched part marked.
function HighlightedCode({ code, query }) {
  const text = String(code ?? '');
  const q = String(query ?? '').trim().toUpperCase();
  const at = q ? text.toUpperCase().indexOf(q) : -1;
  if (at < 0) return <span style={{ fontFamily: 'var(--font-mono)' }}>{text}</span>;
  return (
    <span style={{ fontFamily: 'var(--font-mono)' }}>
      {text.slice(0, at)}
      <mark style={{ background: '#fde68a', color: C.text, borderRadius: 3 }}>{text.slice(at, at + q.length)}</mark>
      {text.slice(at + q.length)}
    </span>
  );
}

function SearchField({ id, label, value, onChange, onScan, placeholder, tone = 'gold', testId }) {
  return (
    <div style={{ display: 'flex', gap: 8 }}>
      <label htmlFor={id} style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, background: C.surface, border: `2px solid ${tone === 'amber' ? C.amber : value ? C.gold : C.border}`, borderRadius: 14, padding: '0 10px', minHeight: 52 }}>
        <Search size={18} aria-hidden="true" color={C.textSec} style={{ flexShrink: 0 }} />
        <input id={id} data-testid={testId} aria-label={label} type="search" inputMode="text" autoCapitalize="characters" autoComplete="off" spellCheck={false}
          value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)}
          style={{ flex: 1, minWidth: 0, border: 'none', background: 'transparent', fontFamily: 'var(--font-mono)', fontSize: 17, fontWeight: 800, color: C.text, outline: 'none' }} />
        {value && (
          <button type="button" aria-label="ล้างคำค้น" onClick={() => onChange('')}
            style={{ width: 32, height: 32, border: 'none', background: C.border, borderRadius: 999, color: C.textSec, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, cursor: 'pointer', flexShrink: 0 }}>
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </label>
      {onScan && (
        <button type="button" aria-label="สแกน QR บนกล่อง" onClick={onScan}
          style={{ width: 52, height: 52, borderRadius: 14, border: 'none', background: C.primary, color: C.gold, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, cursor: 'pointer', flexShrink: 0 }}>
          <Camera size={22} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

function StatusPill({ counted }) {
  return counted ? (
    <span style={{ fontSize: 11, fontWeight: 800, color: C.green, border: `1px solid ${C.greenBorder}`, background: '#fff', borderRadius: 999, padding: '1px 8px' }}>
      <IconLabel icon={Check} size={11} gap={3}>นับแล้ว</IconLabel>
    </span>
  ) : (
    <span style={{ fontSize: 11, fontWeight: 800, color: C.textSec, border: '1px solid #cbd5e1', borderRadius: 999, padding: '1px 8px' }}>ยังไม่นับ</span>
  );
}

export const isUnlocatedHit = (hit) => hit?.kind === 'UNLOCATED';
export const searchHitKey = (hit) => hit.allocation_id ?? `u-${hit.deposit_line_id}`;

function SearchHit({ hit, query, onPick }) {
  const unlocated = isUnlocatedHit(hit);
  const code = unlocated ? 'ยังไม่ระบุ Location' : hit.pallet_no != null ? buildPalletCode(hit.location_code, hit.pallet_no) : hit.location_code;
  const content = (
    <>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={unlocated
            ? { background: 'var(--color-warning-soft)', color: 'var(--color-warning-strong)', border: '1px solid #fcd34d', borderRadius: 8, padding: '2px 8px', fontSize: 12, fontWeight: 800 }
            : { background: C.primary, color: C.gold, borderRadius: 8, padding: '2px 8px', fontFamily: 'var(--font-mono)', fontSize: 13, fontWeight: 800 }}>{code}</span>
          <StatusPill counted={hit.row_counted} />
        </div>
        <div style={{ fontWeight: 800, fontSize: 15, color: C.text, overflowWrap: 'anywhere' }}>{hit.product_name ?? '-'}</div>
        <div style={{ fontSize: 12, color: C.textSec }}>
          <HighlightedCode code={hit.tracking_code} query={query} />
          {hit.lot_no ? ` · LOT ${hit.lot_no}` : ''}
          {hit.expected_boxes != null ? ` · ${Number(hit.expected_boxes).toLocaleString()} กล่อง` : ''}
        </div>
      </div>
      {onPick && <ChevronRight size={20} aria-hidden="true" color={C.textSec} />}
    </>
  );
  const boxStyle = {
    width: '100%', textAlign: 'left', font: 'inherit', color: 'inherit',
    background: hit.row_counted ? C.greenLight : C.surface, border: `1.5px solid ${hit.row_counted ? C.greenBorder : C.border}`,
    borderRadius: 14, padding: '10px 12px', display: 'flex', alignItems: 'center', gap: 10, minHeight: 64, boxSizing: 'border-box',
  };
  return onPick
    ? <button type="button" data-testid="stock-count-search-hit" onClick={onPick} style={{ ...boxStyle, cursor: 'pointer' }}>{content}</button>
    : <div data-testid="stock-count-search-hit" style={boxStyle}>{content}</div>;
}

// Runs api.search after the query settles; ignores stale replies.
function useTrackingSearch(search, query, enabled) {
  const [state, setState] = useState({ query: '', hits: [], loading: false, error: '' });
  const seq = useRef(0);
  useEffect(() => {
    const q = String(query ?? '').trim();
    if (!enabled || q.length < SEARCH_MIN_CHARS) {
      seq.current += 1;
      setState({ query: '', hits: [], loading: false, error: '' });
      return undefined;
    }
    const mine = ++seq.current;
    setState((prev) => ({ ...prev, loading: true, error: '' }));
    const timer = setTimeout(async () => {
      const { data, error } = await search(q);
      if (mine !== seq.current) return;
      setState({ query: q, hits: data ?? [], loading: false, error: error ? (error.message ?? 'ค้นหาไม่สำเร็จ') : '' });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, enabled]);
  return state;
}

// Per-pallet choice while counting a row.
//   match   -> counted = system quantity
//   diff    -> counted = what staff typed
//   missing -> counted = 0
export function buildCountResults(pallets, entries, extras) {
  const results = pallets.map((p) => {
    const entry = entries[p.allocation_id] ?? {};
    if (entry.mode === 'match') {
      return { allocation_id: p.allocation_id, counted_boxes: Number(p.expected_boxes ?? 0), counted_weight: Number(p.expected_weight ?? 0), note: entry.note || null };
    }
    if (entry.mode === 'diff') {
      return { allocation_id: p.allocation_id, counted_boxes: Number(entry.boxes || 0), counted_weight: Number(entry.weight || 0), note: entry.note || null };
    }
    return { allocation_id: p.allocation_id, counted_boxes: 0, counted_weight: 0, note: entry.note || null };
  });
  extras.forEach((x) => {
    results.push({
      tracking_code: x.trackingCode || null,
      product_name: x.productName || null,
      counted_boxes: Number(x.boxes || 0),
      counted_weight: Number(x.weight || 0),
      note: x.note || null,
    });
  });
  return results;
}

function draftKey(sessionId, locationId) {
  return `tgd_stock_count_draft_${sessionId}_${locationId}`;
}
function readDraft(sessionId, locationId) {
  try {
    const raw = localStorage.getItem(draftKey(sessionId, locationId));
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function writeDraft(sessionId, locationId, draft) {
  try { localStorage.setItem(draftKey(sessionId, locationId), JSON.stringify(draft)); } catch { /* storage unavailable */ }
}
function clearDraft(sessionId, locationId) {
  try { localStorage.removeItem(draftKey(sessionId, locationId)); } catch { /* storage unavailable */ }
}

const qtyInputStyle = {
  width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1.5px solid ${C.border}`,
  borderRadius: 12, padding: '12px 10px', fontSize: 20, fontWeight: 800, textAlign: 'center', outline: 'none',
};
const selectStyle = {
  width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1.5px solid ${C.border}`, borderRadius: 12,
  padding: '10px 8px', fontSize: 15, fontWeight: 700, color: C.text, outline: 'none', minHeight: 48,
};

function rowStatus(lines) {
  if (!lines?.length) return 'COUNTED_EMPTY';
  return lines.some(isLocationCountVariance) ? 'VARIANCE' : 'MATCH';
}

function PalletCard({ pallet, locationCode, photo, entry, onChange, highlighted, onZoom, cardRef }) {
  const mode = entry?.mode;
  const kgPerBox = Number(pallet.kg_per_box || 0);
  const setMode = (next) => {
    if (next === 'diff') {
      onChange({ ...entry, mode: 'diff', boxes: entry?.boxes ?? String(pallet.expected_boxes ?? ''), weight: entry?.weight ?? String(pallet.expected_weight ?? '') });
    } else {
      onChange({ ...entry, mode: next });
    }
  };
  const btn = (key, color) => ({
    flex: 1, minHeight: 52, borderRadius: 14, fontSize: 15, fontWeight: 900, cursor: 'pointer',
    border: `2px solid ${mode === key ? color : C.border}`,
    background: mode === key ? color : C.surface,
    color: mode === key ? '#fff' : C.text,
  });

  return (
    <div ref={cardRef} data-testid="stock-count-pallet-card"
      style={{
        background: C.surface, borderRadius: 20, overflow: 'hidden', marginBottom: 16,
        border: `2px solid ${highlighted ? C.gold : mode ? (mode === 'match' ? C.greenBorder : '#fcd34d') : C.border}`,
        boxShadow: highlighted ? '0 0 0 4px rgba(212,175,55,0.35)' : C.shadow,
      }}>
      <button type="button" onClick={() => photo && onZoom(photo.url)} disabled={!photo}
        style={{ display: 'block', width: '100%', height: 200, padding: 0, border: 'none', background: C.borderLight, cursor: photo ? 'zoom-in' : 'default', position: 'relative' }}>
        {photo ? (
          <img src={photo.url} alt={pallet.product_name ?? ''} style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block', background: '#fff' }} />
        ) : (
          <div style={{ color: C.muted, fontSize: 14, fontWeight: 700 }}><IconLabel icon={Package} size={16} gap={6}>ยังไม่มีรูปสินค้า</IconLabel></div>
        )}
        {photo && (
          <span style={{ position: 'absolute', left: 10, bottom: 10, background: 'rgba(9,17,28,0.75)', color: '#fff', borderRadius: 8, padding: '3px 8px', fontSize: 11, fontWeight: 700 }}>
            {photo.source === 'PACKAGING' ? 'รูป Packaging' : 'รูปตอนรับเข้า'}
          </span>
        )}
        <span style={{ position: 'absolute', right: 10, top: 10, background: C.primary, color: C.gold, borderRadius: 10, padding: '4px 10px', fontSize: 13, fontWeight: 900, fontFamily: 'var(--font-mono)' }}>
          {buildPalletCode(locationCode, pallet.pallet_no)}
        </span>
      </button>

      <div style={{ padding: '14px 16px 16px' }}>
        <div style={{ fontSize: 17, fontWeight: 900, color: C.text, overflowWrap: 'anywhere' }}>{pallet.product_name ?? '-'}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6, fontSize: 12, fontWeight: 700, color: C.textSec }}>
          {pallet.customer_product_code && <span style={{ background: C.blueLight, borderRadius: 8, padding: '3px 8px' }}>รหัส {pallet.customer_product_code}</span>}
          {pallet.lot_no && <span style={{ background: C.blueLight, borderRadius: 8, padding: '3px 8px' }}>LOT {pallet.lot_no}</span>}
          {pallet.tracking_code && <span style={{ background: C.blueLight, borderRadius: 8, padding: '3px 8px', fontFamily: 'var(--font-mono)' }}>{pallet.tracking_code}</span>}
        </div>
        {pallet.customer_name && <div style={{ fontSize: 12, color: C.muted, marginTop: 6 }}>{pallet.customer_name}</div>}

        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, margin: '12px 0', padding: '10px 12px', background: C.inputBg, borderRadius: 12 }}>
          <span style={{ fontSize: 12, color: C.textSec, fontWeight: 700 }}>ในระบบ</span>
          <span style={{ fontSize: 24, fontWeight: 900, color: C.text }}>{pallet.expected_boxes != null ? Number(pallet.expected_boxes).toLocaleString() : '-'}</span>
          <span style={{ fontSize: 13, color: C.textSec, fontWeight: 700 }}>กล่อง</span>
          <span style={{ fontSize: 13, color: C.muted, marginLeft: 'auto' }}>{formatFixed2(pallet.expected_weight ?? 0)} กก.</span>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" style={btn('match', C.green)} onClick={() => setMode('match')}><IconLabel icon={Check} size={18} gap={6}>ตรง</IconLabel></button>
          <button type="button" style={btn('diff', C.amber)} onClick={() => setMode('diff')}><IconLabel icon={Pencil} size={18} gap={6}>ไม่ตรง</IconLabel></button>
          <button type="button" style={btn('missing', C.red)} onClick={() => setMode('missing')}><IconLabel icon={X} size={18} gap={6}>ไม่พบ</IconLabel></button>
        </div>

        {mode === 'diff' && (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 12 }}>
            <label>
              <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>นับได้ (กล่อง)</div>
              <input type="number" inputMode="numeric" min="0" value={entry?.boxes ?? ''} style={qtyInputStyle}
                onChange={(e) => {
                  const boxes = e.target.value;
                  const weight = kgPerBox > 0 && boxes !== '' ? String(Math.round(Number(boxes) * kgPerBox * 100) / 100) : entry?.weight ?? '';
                  onChange({ ...entry, boxes, weight });
                }} />
            </label>
            <label>
              <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>น้ำหนัก (กก.)</div>
              <input type="number" inputMode="decimal" min="0" value={entry?.weight ?? ''} style={qtyInputStyle}
                onChange={(e) => onChange({ ...entry, weight: e.target.value })} />
            </label>
          </div>
        )}

        {mode && mode !== 'match' && (
          <input type="text" value={entry?.note ?? ''} placeholder="หมายเหตุ (ถ้ามี) เช่น กล่องแตก, อยู่ผิดแถว"
            onChange={(e) => onChange({ ...entry, note: e.target.value })}
            style={{ width: '100%', boxSizing: 'border-box', marginTop: 10, background: C.inputBg, border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 12px', fontSize: 14, outline: 'none' }} />
        )}
      </div>
    </div>
  );
}


// Staff on the handheld (logged in): any room, can start/submit a count
// and invite helpers.
export function StockCountWorkflow({ onBack }) {
  const { activeProfile } = useHandheldAuth();
  const actorId = activeProfile?.id ?? null;
  const actorEmail = activeProfile?.email ?? null;
  const api = useMemo(() => ({
    isGuest: false,
    showPhotos: true,
    actorId,
    isMine: (line) => (actorId
      ? line.counted_by_profile_id === actorId
      : !line.counted_by_guest_id && Boolean(actorEmail) && line.counted_by_email === actorEmail),
    async load() {
      const [locRes, openRes] = await Promise.all([getActiveLocations(), getOpenLocationCountSession()]);
      return { locations: locRes?.data ?? [], session: openRes?.data ?? null, error: openRes?.error ?? null };
    },
    start: () => startLocationCount(actorId),
    submit: (sessionId) => setLocationCountStatus(sessionId, 'SUBMITTED', { actorProfileId: actorId }),
    async lines(sessionId) {
      const [lines, saves] = await Promise.all([listLocationCountLines(sessionId), listLocationCountRowSaves(sessionId)]);
      return { data: lines.data ?? [], saves: saves.error ? null : (saves.data ?? []), error: lines.error };
    },
    expected: (locationId) => getLocationCountExpected(locationId),
    record: (sessionId, locationId, results, expectedVersion) => recordLocationCountRow(sessionId, locationId, results, actorId, expectedVersion),
    search: (sessionId, query, { room = null, side = null } = {}) => searchLocationCountTracking(sessionId, query, { room, side }),
  }), [actorId, actorEmail]);
  return <StockCountScreen api={api} onBack={onBack} />;
}

// The counting screens. `api` is the staff adapter above or the guest one
// built from an invite link (GuestStockCountPage); a guest's `load()` also
// returns `scope` ({ room, side, guestName }) which locks the room/side.
export function StockCountScreen({ api, onBack }) {
  const isOnline = useOnlineStatus();
  const [session, setSession] = useState(null);
  const [sessionLoading, setSessionLoading] = useState(true);
  const [scope, setScope] = useState(null);
  const [locations, setLocations] = useState([]);
  const [countedLines, setCountedLines] = useState([]);
  const [rowSaves, setRowSaves] = useState([]);
  // Save version of the open row when it was opened (0 = nobody had saved it).
  const baseVersionRef = useRef(0);
  const [products, setProducts] = useState(null);
  const [zone, setZone] = useState('');
  const [side, setSide] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [unlocatedOpen, setUnlocatedOpen] = useState(false);
  const [unlocatedQuery, setUnlocatedQuery] = useState('');
  const openUnlocated = (query = '') => { setUnlocatedQuery(query); setUnlocatedOpen(true); };
  const [homeQuery, setHomeQuery] = useState('');
  const [rowQuery, setRowQuery] = useState('');

  const [currentLocation, setCurrentLocation] = useState(null);
  const [pallets, setPallets] = useState([]);
  const [palletsLoading, setPalletsLoading] = useState(false);
  const [photos, setPhotos] = useState({});
  const [entries, setEntries] = useState({});
  const [extras, setExtras] = useState([]);
  const [extraForm, setExtraForm] = useState(null);
  const [highlightId, setHighlightId] = useState(null);
  const [zoomUrl, setZoomUrl] = useState(null);
  const cardRefs = useRef({});
  const photoCache = useRef({});
  const extraFormRef = useRef(null);

  const parsedLocations = useMemo(() => locations
    .map((l) => ({ ...l, parsed: parseLocationCode(l.code) }))
    .filter((l) => l.parsed), [locations]);
  const zones = useMemo(() => [...new Set(parsedLocations.map((l) => l.parsed.room))].sort((a, b) => a.localeCompare(b, 'th', { numeric: true })), [parsedLocations]);
  const sidesForRoom = (room) => sortSides(new Set(parsedLocations.filter((l) => l.parsed.room === room).map((l) => l.parsed.side)));
  const countZone = useZonePicker(zone);
  const sides = useMemo(() => narrowSides(sortSides(new Set(parsedLocations.filter((l) => l.parsed.room === zone).map((l) => l.parsed.side))), countZone.activeGroup), [parsedLocations, zone, countZone.activeGroup]);
  const rowsInSide = useMemo(() => {
    const rows = parsedLocations
      .filter((l) => l.parsed.room === zone && l.parsed.side === side)
      .sort((a, b) => a.parsed.row - b.parsed.row);
    const allowed = new Set(narrowRows(rows.map((l) => l.parsed.row), side, countZone.activeGroup));
    return rows.filter((l) => allowed.has(l.parsed.row));
  }, [parsedLocations, zone, side, countZone.activeGroup]);
  const linesByLocation = useMemo(() => {
    const map = new Map();
    countedLines.forEach((l) => {
      if (!map.has(l.location_id)) map.set(l.location_id, []);
      map.get(l.location_id).push(l);
    });
    return map;
  }, [countedLines]);
  const saveByLocation = useMemo(() => new Map(rowSaves.map((r) => [r.location_id, r])), [rowSaves]);
  const countedLocationIds = useMemo(() => new Set([
    ...countedLines.map((l) => l.location_id),
    ...rowSaves.filter((r) => r.version > 0).map((r) => r.location_id),
  ]), [countedLines, rowSaves]);
  // Latest save of a row by someone other than this counter (lines + empty-row saves).
  const otherSaveOn = (locationId) => latestOtherCount([...countedLines, ...rowSaves.map(rowSaveAsLine)], locationId, api.isMine);
  // Rows saved this visit -- covers a row saved with nothing on it, which
  // leaves no count lines behind.
  const [savedLocationIds, setSavedLocationIds] = useState(new Set());
  const isCounted = (id) => countedLocationIds.has(id) || savedLocationIds.has(id);
  const countedTotal = parsedLocations.filter((l) => isCounted(l.id)).length;

  async function refreshCountedLines(sessionId) {
    const result = await api.lines(sessionId);
    if (result.error) return;
    setCountedLines(result.data ?? []);
    if (result.saves) setRowSaves(result.saves);
  }

  useEffect(() => {
    let alive = true;
    api.load().then(({ locations: locs, session: s, lines, saves, scope: sc, error: e }) => {
      if (!alive) return;
      setLocations(locs ?? []);
      setSession(s ?? null);
      setScope(sc ?? null);
      setSessionLoading(false);
      if (e) setError(e.message ?? 'โหลดรอบนับไม่สำเร็จ');
      if (sc?.room) setZone(sc.room);
      if (sc?.side) setSide(sc.side);
      if (saves) setRowSaves(saves);
      if (lines) setCountedLines(lines);
      else if (s?.id) refreshCountedLines(s.id);
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  useEffect(() => {
    if (!zone && zones.length === 1) setZone(zones[0]);
  }, [zones, zone]);
  useEffect(() => {
    if (zone && !side && sides.length === 1) setSide(sides[0]);
  }, [zone, sides, side]);

  // Persist the in-progress row so a dropped signal / closed tab doesn't lose it.
  useEffect(() => {
    if (!session?.id || !currentLocation?.id) return;
    writeDraft(session.id, currentLocation.id, { entries, extras, baseVersion: baseVersionRef.current });
  }, [entries, extras, session?.id, currentLocation?.id]);

  const hasExtraForm = Boolean(extraForm);
  useEffect(() => {
    if (hasExtraForm) extraFormRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  }, [hasExtraForm]);

  // Keep row statuses current while others count the same session; also
  // refresh as soon as the phone comes back to this tab.
  useEffect(() => {
    if (!session?.id) return undefined;
    const tick = () => {
      if (document.visibilityState === 'hidden' || navigator.onLine === false) return;
      refreshCountedLines(session.id);
    };
    const timer = setInterval(tick, LIVE_REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') tick(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id]);

  const { trigger: openScanner, el: scannerEl } = useCameraScanner((value) => handleScan(value));

  // ── Search ──
  const rowQueryTrim = rowQuery.trim();
  const visiblePallets = rowQueryTrim ? pallets.filter((p) => matchesTrackingQuery(p.tracking_code, rowQueryTrim)) : pallets;
  const homeSearch = useTrackingSearch(
    (q) => api.search(session?.id, q, { room: zone || null }),
    homeQuery,
    Boolean(session?.id && zone && !currentLocation),
  );
  // Nothing in this row matches: look for the pallet elsewhere.
  const elsewhere = useTrackingSearch(
    (q) => api.search(session?.id, q, {}),
    rowQuery,
    Boolean(session?.id && currentLocation && !palletsLoading && rowQueryTrim && visiblePallets.length === 0),
  );
  const elsewhereHits = elsewhere.hits.filter((h) => h.location_id !== currentLocation?.id);
  const locationById = (id) => locations.find((l) => l.id === id) ?? null;

  async function handleStart() {
    setBusy(true); setError('');
    const { data, error: e } = await api.start();
    setBusy(false);
    if (e) { setError(e.message ?? 'เริ่มรอบนับไม่สำเร็จ'); return; }
    setSession(data);
    refreshCountedLines(data.id);
  }

  async function ensureProducts() {
    if (products) return products;
    const { data } = await listCustomerProducts({});
    const loaded = data ?? [];
    setProducts(loaded);
    return loaded;
  }

  async function openLocation(location, { query = '' } = {}) {
    setCurrentLocation(location);
    setPallets([]); setPhotos({}); setError(''); setMessage(''); setHighlightId(null); setExtraForm(null);
    setRowQuery(query);
    const draft = session?.id ? readDraft(session.id, location.id) : null;
    // A draft keeps the version it started from, so saves made meanwhile are caught.
    baseVersionRef.current = Number.isInteger(draft?.baseVersion) ? draft.baseVersion : (saveByLocation.get(location.id)?.version ?? 0);
    const saved = linesByLocation.get(location.id) ?? [];
    // Re-opening a saved row shows what was recorded, unless a newer draft exists.
    const savedEntries = {};
    saved.filter((l) => l.allocation_id).forEach((l) => {
      savedEntries[l.allocation_id] = l.result === 'MATCH'
        ? { mode: 'match', note: l.note ?? '' }
        : l.result === 'MISSING'
          ? { mode: 'missing', note: l.note ?? '' }
          : { mode: 'diff', boxes: String(l.counted_boxes ?? ''), weight: String(l.counted_weight ?? ''), note: l.note ?? '' };
    });
    const savedExtras = saved.filter((l) => !l.allocation_id).map((l, i) => ({
      key: `saved-${i}`, trackingCode: l.tracking_code ?? '', productName: l.product_name ?? '',
      boxes: String(l.counted_boxes ?? ''), weight: String(l.counted_weight ?? ''), note: l.note ?? '',
    }));
    setEntries(draft?.entries ?? savedEntries);
    setExtras(draft?.extras ?? savedExtras);

    setPalletsLoading(true);
    const { data, error: e } = await api.expected(location.id);
    setPalletsLoading(false);
    if (e) { setError(e.message ?? 'โหลดรายการพาเลทไม่สำเร็จ'); return; }
    setPallets(data);

    const q = String(query ?? '').trim();
    const matches = q ? data.filter((p) => matchesTrackingQuery(p.tracking_code, q)) : [];
    if (matches.length === 1) {
      setHighlightId(matches[0].allocation_id);
      setTimeout(() => cardRefs.current[matches[0].allocation_id]?.scrollIntoView?.({ behavior: 'smooth', block: 'center' }), 50);
    }

    if (!api.showPhotos) return;
    const missingPhotoItems = data.filter((p) => p.deposit_line_id && !(p.deposit_line_id in photoCache.current));
    if (missingPhotoItems.length) {
      const catalog = await ensureProducts();
      const { data: resolved } = await resolveCountPhotoUrls(missingPhotoItems, catalog);
      missingPhotoItems.forEach((p) => { photoCache.current[p.deposit_line_id] = resolved?.[p.deposit_line_id] ?? null; });
    }
    const next = {};
    data.forEach((p) => { if (photoCache.current[p.deposit_line_id]) next[p.deposit_line_id] = photoCache.current[p.deposit_line_id]; });
    setPhotos(next);
  }

  function closeLocation() {
    setCurrentLocation(null);
    setPallets([]);
    setEntries({});
    setExtras([]);
    setRowQuery('');
  }

  function handleScan(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return;
    const match = pallets.find((p) => (p.tracking_code ?? '').toLowerCase() === raw.toLowerCase());
    if (match) {
      triggerSuccessFeedback();
      setRowQuery('');
      setHighlightId(match.allocation_id);
      setTimeout(() => cardRefs.current[match.allocation_id]?.scrollIntoView?.({ behavior: 'smooth', block: 'center' }), 50);
      if (!entries[match.allocation_id]?.mode) {
        setEntries((prev) => ({ ...prev, [match.allocation_id]: { ...prev[match.allocation_id], mode: 'match' } }));
      }
      return;
    }
    // Not on this row: the search panel looks for it elsewhere.
    setRowQuery(raw);
  }

  function startExtra(fields = {}) {
    setExtraForm({ trackingCode: '', productName: '', boxes: '', weight: '', note: '', ...fields });
  }

  // The pallet is physically here but the system has it on another row.
  function recordMisplaced(hit) {
    startExtra({
      trackingCode: hit.tracking_code ?? '',
      productName: hit.product_name ?? '',
      boxes: hit.expected_boxes != null ? String(hit.expected_boxes) : '',
      weight: hit.expected_weight != null ? String(hit.expected_weight) : '',
      note: isUnlocatedHit(hit) || !hit.location_code
        ?'ในระบบยังไม่ระบุ Location'
        : `ในระบบอยู่ที่ ${hit.pallet_no != null ? buildPalletCode(hit.location_code, hit.pallet_no) : hit.location_code}`,
    });
    setRowQuery('');
    setMessage('ตรวจจำนวนที่นับได้จริง แล้วกด "เพิ่ม"');
  }

  const doneCount = pallets.filter((p) => entries[p.allocation_id]?.mode).length;
  const allDone = doneCount === pallets.length;

  async function handleSaveRow() {
    if (!allDone) {
      const firstPending = pallets.find((p) => !entries[p.allocation_id]?.mode);
      if (firstPending) {
        if (!visiblePallets.includes(firstPending)) setRowQuery('');
        setHighlightId(firstPending.allocation_id);
        setTimeout(() => cardRefs.current[firstPending.allocation_id]?.scrollIntoView?.({ behavior: 'smooth', block: 'center' }), 50);
      }
      setError(`ยังไม่ได้นับอีก ${pallets.length - doneCount} พาเลท`);
      return;
    }
    if (!isOnline) { setError('ออฟไลน์อยู่ — ข้อมูลที่กรอกถูกเก็บไว้ในเครื่องแล้ว กรุณาบันทึกอีกครั้งเมื่อมีสัญญาณ'); return; }
    setBusy(true); setError('');
    const results = buildCountResults(pallets, entries, extras);
    const overwriteQuestion = (who) => `แถวนี้ ${countedByName(who)} นับไปแล้วเมื่อ ${formatClock(who.counted_at)} — บันทึกทับไหม?`;
    let expectedVersion = baseVersionRef.current;
    // Already known that someone else saved this row: ask first.
    const known = otherSaveOn(currentLocation.id);
    if (known) {
      if (!window.confirm(overwriteQuestion(known))) { setBusy(false); return; }
      expectedVersion = Math.max(expectedVersion, saveByLocation.get(currentLocation.id)?.version ?? 0);
    }
    let { data: saved, error: e } = await api.record(session.id, currentLocation.id, results, expectedVersion);
    // The database refused: someone saved it after we last looked.
    const conflict = parseRowSaveConflict(e);
    if (conflict) {
      const who = rowSaveAsLine({ ...conflict, location_id: currentLocation.id });
      if (!window.confirm(overwriteQuestion(who))) {
        setBusy(false);
        await refreshCountedLines(session.id);
        return;
      }
      ({ data: saved, error: e } = await api.record(session.id, currentLocation.id, results, conflict.version));
    }
    if (!e && Number.isInteger(saved?.version)) baseVersionRef.current = saved.version;
    setBusy(false);
    if (e) { setError(e.message ?? 'บันทึกไม่สำเร็จ'); return; }
    triggerSuccessFeedback();
    clearDraft(session.id, currentLocation.id);
    setSavedLocationIds((prev) => new Set(prev).add(currentLocation.id));
    await refreshCountedLines(session.id);
    const savedCode = currentLocation.code;
    closeLocation();
    setMessage(`บันทึก ${savedCode} แล้ว`);
  }

  async function handleSubmitSession() {
    const remaining = parsedLocations.length - countedTotal;
    const confirmText = remaining > 0
      ? `ยังไม่ได้นับอีก ${remaining} Location — ยืนยันส่งผลการนับ ${session.count_no}?`
      : `ยืนยันส่งผลการนับ ${session.count_no}?`;
    if (!window.confirm(confirmText)) return;
    setBusy(true); setError('');
    const { error: e } = await api.submit(session.id);
    setBusy(false);
    if (e) { setError(e.message ?? 'ส่งผลการนับไม่สำเร็จ'); return; }
    setMessage(`ส่งผลการนับ ${session.count_no} แล้ว — แอดมินตรวจได้ที่เมนู "นับสต็อก"`);
    setSession(null);
    setCountedLines([]);
    setSavedLocationIds(new Set());
  }

  const nextUncounted = rowsInSide.find((l) => !isCounted(l.id));

  const page = (children) => (
    // Fixed-height page with its own scrolling body, like the other Scan
    // Center screens -- the handheld layout doesn't scroll the document.
    <div style={{ background: C.bg, height: 'var(--handheld-screen-height)', display: 'flex', justifyContent: 'center', overflow: 'hidden' }}>
      <div data-testid="handheld-stock-count" style={{ width: '100%', maxWidth: 720, height: 'var(--handheld-screen-height)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {children}
      </div>
      {scannerEl}
      {zoomUrl && (
        <button type="button" onClick={() => setZoomUrl(null)}
          style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(9,17,28,0.95)', border: 'none', padding: 16, cursor: 'zoom-out' }}>
          <img src={zoomUrl} alt="" style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
        </button>
      )}
      {inviteOpen && session && (
        <StockCountInviteSheet session={session} zones={zones} defaultRoom={zone} defaultSide={side}
          sidesForRoom={sidesForRoom} onClose={() => setInviteOpen(false)} />
      )}
    </div>
  );

  const banner = (
    <>
      {error && <div style={{ padding: '12px 16px', background: C.redLight, borderRadius: 14, color: C.red, fontSize: 14, fontWeight: 700, marginBottom: 12 }}>{error}</div>}
      {message && <div style={{ padding: '12px 16px', background: C.greenLight, borderRadius: 14, color: C.green, fontSize: 14, fontWeight: 700, marginBottom: 12 }}>{message}</div>}
      {!isOnline && <div style={{ padding: '10px 14px', background: 'var(--color-warning-soft)', borderRadius: 14, color: 'var(--color-warning-strong)', fontSize: 13, fontWeight: 700, marginBottom: 12 }}>ออฟไลน์ — กรอกต่อได้ ข้อมูลเก็บไว้ในเครื่อง แต่ต้องมีสัญญาณตอนกดบันทึก</div>}
    </>
  );

  // ── Stock with no location (staff only) ─────────────────────
  if (unlocatedOpen && session && !api.isGuest) {
    return (
      <StockCountUnlocatedScreen session={session} actorId={api.actorId ?? null} locations={locations} initialQuery={unlocatedQuery}
        onBack={() => { setUnlocatedOpen(false); refreshCountedLines(session.id); }} />
    );
  }

  // ── Row screen ──────────────────────────────────────────────
  if (currentLocation) {
    const notInRow = Boolean(rowQueryTrim) && !palletsLoading && visiblePallets.length === 0;
    const otherOnRow = otherSaveOn(currentLocation.id);
    return page(
      <>
        <TopBar title={`นับ ${currentLocation.code}`} subtitle={`${session?.count_no ?? ''} · นับแล้ว ${doneCount}/${pallets.length} พาเลท`} onBack={closeLocation} />
        <div data-testid="stock-count-scroll" style={{ flex: 1, minHeight: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch', padding: '16px 12px 140px' }}>
          {banner}
          {otherOnRow && (
            <div data-testid="stock-count-row-counted-by-other" style={{ padding: '10px 14px', background: 'var(--color-warning-soft)', border: '1.5px solid #fcd34d', borderRadius: 14, color: 'var(--color-warning-strong)', fontSize: 13, fontWeight: 700, marginBottom: 12 }}>
              <IconLabel icon={AlertTriangle} size={16} gap={6}>
                แถวนี้ {countedByName(otherOnRow)} บันทึกไว้แล้วเมื่อ {formatClock(otherOnRow.counted_at)} — ถ้าบันทึกอีกครั้งจะแทนที่ผลเดิม
              </IconLabel>
            </div>
          )}
          <div style={{ marginBottom: 12 }}>
            <SearchField id="stock-count-row-search" testId="stock-count-row-search" label="ค้นหารหัสติดตามในแถวนี้"
              placeholder="ค้นหารหัสติดตาม / เลขท้าย" value={rowQuery} onChange={setRowQuery} onScan={openScanner}
              tone={notInRow ? 'amber' : 'gold'} />
          </div>

          {rowQueryTrim && visiblePallets.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 }}>
              <span data-testid="stock-count-row-search-summary" style={{ fontSize: 13, fontWeight: 800, background: '#fef3c7', color: C.goldText, borderRadius: 999, padding: '4px 12px' }}>
                พบ {visiblePallets.length} จาก {pallets.length} พาเลท
              </span>
              <button type="button" onClick={() => setRowQuery('')}
                style={{ font: 'inherit', fontSize: 13, fontWeight: 800, color: C.frost, background: 'none', border: 'none', minHeight: 44, padding: '0 4px', cursor: 'pointer' }}>
                แสดงทั้งหมด ({pallets.length})
              </button>
            </div>
          )}

          {notInRow && (
            <section data-testid="stock-count-not-in-row" style={{ background: '#fffbeb', border: '2px solid #fcd34d', borderRadius: 18, padding: 14, marginBottom: 16, display: 'grid', gap: 10 }}>
              <div style={{ color: '#92400e', fontWeight: 900, fontSize: 15 }}>
                <IconLabel icon={AlertTriangle} size={18} gap={8}>ไม่อยู่ในแถวนี้</IconLabel>
              </div>
              {rowQueryTrim.length < SEARCH_MIN_CHARS && <span style={{ fontSize: 13, color: '#78350f' }}>พิมพ์อย่างน้อย {SEARCH_MIN_CHARS} ตัวเพื่อค้นหาในแถวอื่น</span>}
              {elsewhere.loading && <span style={{ fontSize: 13, color: '#78350f' }}>กำลังค้นหาแถวอื่น...</span>}
              {elsewhere.error && <span style={{ fontSize: 13, color: C.red, fontWeight: 700 }}>{elsewhere.error}</span>}
              {!elsewhere.loading && elsewhereHits.slice(0, 3).map((hit) => {
                const target = hit.location_id ? locationById(hit.location_id) : null;
                const unlocated = isUnlocatedHit(hit);
                return (
                  <div key={searchHitKey(hit)} style={{ display: 'grid', gap: 8 }}>
                    <span style={{ fontSize: 12, color: C.textSec, fontWeight: 700 }}>
                      {unlocated ? 'มีในระบบ แต่ยังไม่ระบุ Location' : 'ในระบบบันทึกไว้ที่'}
                    </span>
                    <SearchHit hit={hit} query={rowQueryTrim} />
                    <button type="button" onClick={() => recordMisplaced(hit)} data-testid="stock-count-add-found-here"
                      style={{ minHeight: 48, borderRadius: 14, border: 'none', background: C.primary, color: '#fff', fontSize: 15, fontWeight: 800, cursor: 'pointer' }}>
                      {unlocated ? 'เจอที่แถวนี้ — เพิ่มเข้าแถวนี้' : 'เจอที่แถวนี้ — บันทึกว่าอยู่ผิดแถว'}
                    </button>
                    {target && (
                      <button type="button" onClick={() => openLocation(target, { query: hit.tracking_code ?? rowQueryTrim })}
                        style={{ minHeight: 48, borderRadius: 14, border: `1.5px solid ${C.border}`, background: C.surface, color: C.text, fontSize: 15, fontWeight: 800, cursor: 'pointer' }}>
                        ไปนับแถว {hit.location_code}
                      </button>
                    )}
                  </div>
                );
              })}
              {!elsewhere.loading && !elsewhere.error && elsewhere.query && elsewhereHits.length === 0 && (
                <>
                  <span style={{ fontSize: 13, color: '#78350f' }}>ไม่พบรหัสนี้ในสต็อกของระบบ</span>
                  <button type="button" onClick={() => { startExtra({ trackingCode: rowQueryTrim }); setRowQuery(''); }}
                    style={{ minHeight: 48, borderRadius: 14, border: 'none', background: C.primary, color: '#fff', fontSize: 15, fontWeight: 800, cursor: 'pointer' }}>
                    + บันทึกเป็นพาเลทที่ไม่อยู่ในระบบ
                  </button>
                </>
              )}
              {elsewhereHits.length > 0 && <span style={{ fontSize: 12, color: '#78350f' }}>ที่กรอกในแถวนี้เก็บไว้ในเครื่องแล้ว กลับมาทำต่อได้</span>}
            </section>
          )}

          {palletsLoading && <div style={{ color: C.muted, textAlign: 'center', padding: 24 }}>กำลังโหลดพาเลท...</div>}
          {!palletsLoading && pallets.length === 0 && !rowQueryTrim && (
            <div style={{ background: C.surface, borderRadius: 16, padding: 20, textAlign: 'center', color: C.textSec, fontWeight: 700, marginBottom: 16 }}>
              ในระบบไม่มีสินค้าที่แถวนี้ — ถ้าเจอของ ให้เพิ่มเป็นพาเลทที่ไม่อยู่ในระบบ
            </div>
          )}

          {visiblePallets.map((p) => (
            <PalletCard key={p.allocation_id} pallet={p} locationCode={currentLocation.code}
              photo={photos[p.deposit_line_id]} entry={entries[p.allocation_id]}
              highlighted={highlightId === p.allocation_id} onZoom={setZoomUrl}
              cardRef={(el) => { cardRefs.current[p.allocation_id] = el; }}
              onChange={(next) => { setError(''); setEntries((prev) => ({ ...prev, [p.allocation_id]: next })); }} />
          ))}

          {extras.map((x) => (
            <div key={x.key} style={{ background: 'var(--color-warning-soft)', border: '2px solid #fcd34d', borderRadius: 16, padding: '12px 14px', marginBottom: 12, display: 'flex', gap: 10, alignItems: 'center' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 900, color: 'var(--color-warning-strong)', fontSize: 13 }}>พาเลทที่ไม่อยู่ในระบบ</div>
                <div style={{ fontWeight: 800, color: C.text, overflowWrap: 'anywhere' }}>{x.productName || x.trackingCode || '-'}</div>
                <div style={{ fontSize: 12, color: C.textSec }}>{x.trackingCode && x.productName ? `${x.trackingCode} · ` : ''}{x.boxes || 0} กล่อง{x.weight ? ` · ${x.weight} กก.` : ''}{x.note ? ` · ${x.note}` : ''}</div>
              </div>
              <button type="button" aria-label="ลบ" onClick={() => setExtras((prev) => prev.filter((e) => e.key !== x.key))}
                style={{ border: 'none', background: 'transparent', fontSize: 20, color: C.red, cursor: 'pointer' }}><X size={20} aria-hidden="true" /></button>
            </div>
          ))}

          {extraForm ? (
            <div ref={extraFormRef} data-testid="stock-count-extra-form" style={{ background: C.surface, border: `2px solid ${C.border}`, borderRadius: 16, padding: 14, marginBottom: 16 }}>
              <div style={{ fontWeight: 900, marginBottom: 10 }}>+ พาเลทที่ไม่อยู่ในระบบ</div>
              <div style={{ display: 'grid', gap: 8 }}>
                <input type="text" aria-label="รหัสติดตาม" placeholder="รหัสติดตาม (ถ้ามี)" value={extraForm.trackingCode} onChange={(e) => setExtraForm({ ...extraForm, trackingCode: e.target.value })} style={{ ...selectStyle, fontWeight: 600 }} />
                <input type="text" aria-label="ชื่อสินค้า" placeholder="ชื่อสินค้า" value={extraForm.productName} onChange={(e) => setExtraForm({ ...extraForm, productName: e.target.value })} style={{ ...selectStyle, fontWeight: 600 }} />
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                  <input type="number" inputMode="numeric" min="0" aria-label="กล่อง" placeholder="กล่อง" value={extraForm.boxes} onChange={(e) => setExtraForm({ ...extraForm, boxes: e.target.value })} style={qtyInputStyle} />
                  <input type="number" inputMode="decimal" min="0" aria-label="กก." placeholder="กก." value={extraForm.weight} onChange={(e) => setExtraForm({ ...extraForm, weight: e.target.value })} style={qtyInputStyle} />
                </div>
                <input type="text" aria-label="หมายเหตุ" placeholder="หมายเหตุ" value={extraForm.note} onChange={(e) => setExtraForm({ ...extraForm, note: e.target.value })} style={{ ...selectStyle, fontWeight: 600 }} />
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" onClick={() => setExtraForm(null)} style={{ flex: 1, minHeight: 48, borderRadius: 12, border: `1px solid ${C.border}`, background: C.surface, fontWeight: 800, cursor: 'pointer' }}>ยกเลิก</button>
                  <button type="button" disabled={!(extraForm.trackingCode.trim() || extraForm.productName.trim()) || !(Number(extraForm.boxes) > 0 || Number(extraForm.weight) > 0)}
                    onClick={() => { setExtras((prev) => [...prev, { ...extraForm, key: `x-${Date.now()}` }]); setExtraForm(null); setMessage(''); }}
                    style={{ flex: 2, minHeight: 48, borderRadius: 12, border: 'none', background: C.primary, color: '#fff', fontWeight: 900, cursor: 'pointer' }}>เพิ่ม</button>
                </div>
              </div>
            </div>
          ) : (
            <button type="button" onClick={() => startExtra()}
              style={{ width: '100%', minHeight: 48, borderRadius: 14, border: `1.5px solid ${C.border}`, background: C.surface, fontWeight: 800, color: C.textSec, cursor: 'pointer' }}>
              + พบพาเลทที่ไม่อยู่ในระบบ
            </button>
          )}
        </div>

        <div style={{ position: 'fixed', bottom: 0, left: '50%', transform: 'translateX(-50%)', width: '100%', maxWidth: 720, boxSizing: 'border-box', background: C.surface, borderTop: `1px solid ${C.borderLight}`, padding: '14px 12px 24px', boxShadow: '0 -10px 40px rgba(0,0,0,0.08)' }}>
          <button type="button" disabled={busy || palletsLoading} onClick={handleSaveRow} data-testid="stock-count-save-row"
            style={{ width: '100%', padding: 18, borderRadius: 18, border: 'none', fontSize: 18, fontWeight: 900, cursor: 'pointer', color: '#fff', background: allDone ? C.green : C.muted }}>
            {busy ? <IconLabel icon={Hourglass} size={20} gap={8}>กำลังบันทึก...</IconLabel> : `บันทึกแถวนี้ (${doneCount}/${pallets.length})`}
          </button>
        </div>
      </>,
    );
  }

  // ── Home screen ─────────────────────────────────────────────
  const homeSearchCard = session && zone && (
    <div style={{ background: C.surface, border: `2px solid ${homeQuery ? C.primary : C.border}`, borderRadius: 18, padding: 12, display: 'grid', gap: 10, marginBottom: 14, boxShadow: homeQuery ? '0 10px 30px rgba(15,23,42,0.12)' : C.shadow }}>
      <label htmlFor="stock-count-home-search" style={{ fontSize: 12, color: C.textSec, fontWeight: 700 }}>
        {api.isGuest && scope ? `ค้นหารหัสติดตามใน${scopeLabel(scope.room, scope.side)}` : `ค้นหารหัสติดตามทั้งห้อง ${zone}`}
      </label>
      <SearchField id="stock-count-home-search" testId="stock-count-home-search" label="ค้นหารหัสติดตาม"
        placeholder="รหัสติดตาม หรือเลขท้าย" value={homeQuery} onChange={setHomeQuery} />
      {homeQuery.trim() && homeQuery.trim().length < SEARCH_MIN_CHARS && (
        <span style={{ fontSize: 12, color: C.textSec }}>พิมพ์อย่างน้อย {SEARCH_MIN_CHARS} ตัว</span>
      )}
      {homeSearch.loading && <span style={{ fontSize: 13, color: C.textSec }}>กำลังค้นหา...</span>}
      {homeSearch.error && <span style={{ fontSize: 13, color: C.red, fontWeight: 700 }}>{homeSearch.error}</span>}
      {!homeSearch.loading && homeSearch.query && (
        homeSearch.hits.length ? (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
              <span data-testid="stock-count-home-search-summary" style={{ fontSize: 13, fontWeight: 800, color: C.text }}>
                {(() => {
                  const onRows = homeSearch.hits.filter((h) => !isUnlocatedHit(h));
                  const off = homeSearch.hits.length - onRows.length;
                  const parts = [];
                  if (onRows.length) parts.push(`พบ ${onRows.length}${onRows.length >= 30 ? '+' : ''} พาเลท ใน ${new Set(onRows.map((h) => h.location_id)).size} แถว`);
                  if (off) parts.push(`${onRows.length ? '' : 'พบ '}${off} lot ยังไม่ระบุ Location`);
                  return parts.join(' · ');
                })()}
              </span>
              <span style={{ fontSize: 12, color: C.textSec }}>แตะเพื่อไปนับแถวนั้น</span>
            </div>
            {homeSearch.hits.map((hit) => (
              <SearchHit key={searchHitKey(hit)} hit={hit} query={homeSearch.query}
                onPick={() => (isUnlocatedHit(hit)
                  ? openUnlocated(hit.tracking_code ?? homeSearch.query)
                  : openLocation(locationById(hit.location_id) ?? { id: hit.location_id, code: hit.location_code }, { query: homeSearch.query }))} />
            ))}
          </>
        ) : (
          <span style={{ fontSize: 13, color: C.textSec, fontWeight: 700 }}>ไม่พบรหัสนี้{api.isGuest ? 'ในพื้นที่ที่ได้รับเชิญ' : `ในห้อง ${zone}`}</span>
        )
      )}
    </div>
  );

  return page(
    <>
      <TopBar title="นับสต็อก" subtitle={session ? `${session.count_no} · นับแล้ว ${countedTotal}/${parsedLocations.length} Location` : 'เดินนับทีละแถว'} onBack={onBack}
        badge={!api.isGuest && session ? <InviteButton onClick={() => setInviteOpen(true)} /> : null} />
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch', padding: '16px 12px 32px' }}>
        {banner}
        {sessionLoading ? (
          <div style={{ color: C.muted, textAlign: 'center', padding: 24 }}>กำลังโหลด...</div>
        ) : !session ? (
          api.isGuest ? (
            <div style={{ background: C.surface, borderRadius: 20, padding: 24, textAlign: 'center', boxShadow: C.shadow, color: C.textSec, fontWeight: 700 }}>รอบนับนี้ปิดแล้ว</div>
          ) : (
            <div style={{ background: C.surface, borderRadius: 20, padding: 24, textAlign: 'center', boxShadow: C.shadow }}>
              <div style={{ fontSize: 15, color: C.textSec, fontWeight: 700, marginBottom: 16 }}>ยังไม่มีรอบนับที่เปิดอยู่</div>
              <button type="button" disabled={busy || !isOnline} onClick={handleStart} data-testid="stock-count-start"
                style={{ width: '100%', padding: 18, borderRadius: 18, border: 'none', background: C.primary, color: C.gold, fontSize: 18, fontWeight: 900, cursor: 'pointer' }}>
                <IconLabel icon={Play} size={20} gap={8}>เริ่มรอบนับใหม่</IconLabel>
              </button>
            </div>
          )
        ) : (
          <>
            {api.isGuest && scope ? (
              <div data-testid="stock-count-guest-scope" style={{ background: C.surface, border: `1.5px solid ${C.border}`, borderRadius: 16, padding: 12, marginBottom: 14, display: 'grid', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, color: C.textSec, fontWeight: 700 }}>นับได้ที่</span>
                  <span style={{ fontSize: 14, fontWeight: 900, color: C.text }}>{scopeLabel(scope.room, scope.side)}</span>
                </div>
                {scope.guestName && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12, color: C.textSec, fontWeight: 700 }}>ชื่อผู้นับ</span>
                    <span style={{ fontSize: 14, fontWeight: 800, color: C.text }}>{scope.guestName}</span>
                  </div>
                )}
                {!scope.side && sides.length > 1 && (
                  <label>
                    <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>ฝั่ง</div>
                    <select value={side} onChange={(e) => setSide(e.target.value)} style={selectStyle}>
                      <option value="">— เลือก —</option>
                      {sides.map((s) => <option key={s} value={s}>{formatSideLabel(s)}</option>)}
                    </select>
                  </label>
                )}
              </div>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
                  <label>
                    <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>ห้อง / โซน</div>
                    <select value={zone} onChange={(e) => { setZone(e.target.value); setSide(''); }} style={selectStyle}>
                      <option value="">— เลือก —</option>
                      {zones.map((z) => <option key={z} value={z}>{z}</option>)}
                    </select>
                  </label>
                  <label>
                    <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>ฝั่ง</div>
                    <select value={side} onChange={(e) => setSide(e.target.value)} disabled={!zone} style={selectStyle}>
                      <option value="">— เลือก —</option>
                      {sides.map((s) => <option key={s} value={s}>{formatSideLabel(s)}</option>)}
                    </select>
                  </label>
                </div>
                <ZoneChips
                  size="lg"
                  roomGroups={countZone.roomGroups}
                  groupId={countZone.groupId}
                  onPick={(g) => { countZone.setGroupId(g?.id ?? ''); if (g) setSide(g.side); }}
                />
              </>
            )}

            {homeSearchCard}

            {!api.isGuest && (
              <button type="button" onClick={() => openUnlocated()} data-testid="stock-count-unlocated-open"
                style={{ width: '100%', minHeight: 56, borderRadius: 16, border: '2px dashed #fcd34d', background: 'var(--color-warning-soft)', color: 'var(--color-warning-strong)', fontSize: 15, fontWeight: 900, cursor: 'pointer', marginBottom: 14, textAlign: 'left', padding: '10px 14px' }}>
                <IconLabel icon={Package} size={18} gap={8}>ยังไม่ระบุ Location — นับ lot ที่ยังไม่วางพาเลท</IconLabel>
              </button>
            )}

            {zone && side && (
              <>
                {nextUncounted && (
                  <button type="button" onClick={() => openLocation(nextUncounted)}
                    style={{ width: '100%', padding: 16, borderRadius: 16, border: 'none', background: C.primary, color: C.gold, fontSize: 16, fontWeight: 900, cursor: 'pointer', marginBottom: 14 }}>
                    นับแถวถัดไป → {nextUncounted.code}
                  </button>
                )}
                <div style={{ display: 'flex', gap: 12, fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 8 }}>
                  <IconLabel icon={Circle} size={12} gap={4} iconProps={{ color: C.border }}>ยังไม่นับ</IconLabel><IconLabel icon={CheckCircle2} size={14} gap={4} iconProps={{ color: C.green }}>ตรง</IconLabel><IconLabel icon={AlertTriangle} size={14} gap={4} iconProps={{ color: '#f59e0b' }}>มีผลต่าง</IconLabel>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: 8 }}>
                  {rowsInSide.map((l) => {
                    const counted = isCounted(l.id);
                    const status = counted ? rowStatus(linesByLocation.get(l.id)) : null;
                    const color = !counted ? C.border : status === 'VARIANCE' ? '#f59e0b' : C.green;
                    return (
                      <button key={l.id} type="button" onClick={() => openLocation(l)} data-testid="stock-count-row"
                        style={{ minHeight: 64, borderRadius: 14, border: `2px solid ${color}`, background: counted ? (status === 'VARIANCE' ? 'var(--color-warning-soft)' : C.greenLight) : C.surface, cursor: 'pointer', fontWeight: 900, color: C.text }}>
                        <div style={{ fontSize: 15, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>{counted ? (status === 'VARIANCE' ? <AlertTriangle size={15} aria-hidden="true" color="#f59e0b" /> : <CheckCircle2 size={15} aria-hidden="true" color={C.green} />) : null}{l.displayName || formatRowLabel(l.parsed.row, l.parsed.side)}</div>
                        <div style={{ fontSize: 11, color: C.muted, fontFamily: 'var(--font-mono)' }}>{l.code}</div>
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {api.isGuest ? (
              <p style={{ marginTop: 24, fontSize: 13, color: C.textSec, textAlign: 'center' }}>
                นับเสร็จแต่ละแถวกด "บันทึกแถวนี้" · แอดมินจะเป็นคนส่งผลการนับ
              </p>
            ) : (
              <button type="button" disabled={busy || !isOnline} onClick={handleSubmitSession} data-testid="stock-count-submit"
                style={{ width: '100%', marginTop: 28, padding: 16, borderRadius: 16, border: `2px solid ${C.green}`, background: C.surface, color: C.green, fontSize: 16, fontWeight: 900, cursor: 'pointer' }}>
                <IconLabel icon={Check} size={18} gap={8}>ส่งผลการนับ ({countedTotal} Location)</IconLabel>
              </button>
            )}
          </>
        )}
      </div>
    </>,
  );
}
