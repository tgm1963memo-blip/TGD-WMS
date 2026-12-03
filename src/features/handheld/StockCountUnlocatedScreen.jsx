import { Camera, Check, Pencil, Search, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { IconLabel } from '../../components/ui/IconLabel.jsx';
import { C, TopBar, triggerSuccessFeedback, useCameraScanner } from './handheldUi.jsx';
import {
  LOCATION_COUNT_RESULT_LABELS,
  listUnlocatedForCount,
  parseRowSaveConflict,
  recordUnlocatedCount,
} from '../../services/locationCountService.js';
import { formatFixed2 } from '../../utils/numberFormat.js';

// Stock that was received but never put on a pallet has no row to walk to,
// so it is counted lot by lot: find the boxes wherever they are, record how
// many there are and (optionally) which location they were found on.

const PAGE = 40;
const RESULT_COLORS = { MATCH: C.green, SHORT: C.amber, OVER: C.frost, MISSING: C.red, UNEXPECTED: '#7c3aed' };

export function matchesUnlocatedQuery(lot, query) {
  const q = String(query ?? '').trim().toUpperCase();
  if (!q) return true;
  return [lot.tracking_code, lot.product_name, lot.customer_product_code, lot.lot_no, lot.customer_name]
    .some((v) => String(v ?? '').toUpperCase().includes(q));
}

function formatClock(value) {
  if (!value) return '';
  try { return new Date(value).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
}

const inputStyle = {
  width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1.5px solid ${C.border}`,
  borderRadius: 12, padding: '10px 10px', fontSize: 16, fontWeight: 700, outline: 'none', color: C.text,
};

function LotCard({ lot, onSave, busy }) {
  const [mode, setMode] = useState(null);
  const [boxes, setBoxes] = useState('');
  const [weight, setWeight] = useState('');
  const [found, setFound] = useState('');
  const [note, setNote] = useState('');
  const kgPerBox = Number(lot.kg_per_box || 0);

  const choose = (next) => {
    setMode(next);
    if (next === 'diff') {
      setBoxes(String(lot.counted_boxes ?? lot.expected_boxes ?? ''));
      setWeight(String(lot.counted_weight ?? lot.expected_weight ?? ''));
    }
  };
  const btn = (key, color) => ({
    flex: 1, minHeight: 48, borderRadius: 14, fontSize: 15, fontWeight: 900, cursor: 'pointer',
    border: `2px solid ${mode === key ? color : C.border}`, background: mode === key ? color : C.surface,
    color: mode === key ? '#fff' : C.text,
  });

  function save() {
    const counted = mode === 'match'
      ? { boxes: lot.expected_boxes, weight: lot.expected_weight }
      : mode === 'diff' ? { boxes: Number(boxes || 0), weight: Number(weight || 0) } : { boxes: 0, weight: 0 };
    onSave(lot, { ...counted, note: note.trim() || null, foundCode: found.trim() || null });
  }

  return (
    <div data-testid="unlocated-lot-card" style={{ background: C.surface, borderRadius: 18, border: `2px solid ${lot.counted ? C.greenBorder : C.border}`, padding: '12px 14px', marginBottom: 12, display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
        <div style={{ fontSize: 16, fontWeight: 900, color: C.text, overflowWrap: 'anywhere' }}>{lot.product_name ?? '-'}</div>
        {lot.counted && (
          <span style={{ flexShrink: 0, fontSize: 12, fontWeight: 800, color: '#fff', background: RESULT_COLORS[lot.result] ?? C.muted, borderRadius: 999, padding: '2px 10px' }}>
            {LOCATION_COUNT_RESULT_LABELS[lot.result] ?? lot.result}
          </span>
        )}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 12, fontWeight: 700, color: C.textSec }}>
        {lot.customer_product_code && <span style={{ background: C.blueLight, borderRadius: 8, padding: '3px 8px' }}>รหัส {lot.customer_product_code}</span>}
        {lot.lot_no && <span style={{ background: C.blueLight, borderRadius: 8, padding: '3px 8px' }}>LOT {lot.lot_no}</span>}
        {lot.tracking_code && <span style={{ background: C.blueLight, borderRadius: 8, padding: '3px 8px', fontFamily: 'var(--font-mono)' }}>{lot.tracking_code}</span>}
      </div>
      {lot.customer_name && <div style={{ fontSize: 12, color: C.muted }}>{lot.customer_name}</div>}
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, padding: '8px 12px', background: C.inputBg, borderRadius: 12 }}>
        <span style={{ fontSize: 12, color: C.textSec, fontWeight: 700 }}>ยังไม่วาง</span>
        <span style={{ fontSize: 22, fontWeight: 900, color: C.text }}>{Number(lot.expected_boxes ?? 0).toLocaleString()}</span>
        <span style={{ fontSize: 13, color: C.textSec, fontWeight: 700 }}>กล่อง</span>
        <span style={{ fontSize: 13, color: C.muted, marginLeft: 'auto' }}>{formatFixed2(lot.expected_weight ?? 0)} กก.</span>
      </div>
      {lot.counted && (
        <div style={{ fontSize: 12, color: C.textSec }}>
          นับได้ {Number(lot.counted_boxes ?? 0).toLocaleString()} กล่อง{lot.found_location_code ? ` · พบที่ ${lot.found_location_code}` : ''}
          {' · '}{lot.counted_by_name ?? ''} {formatClock(lot.counted_at)}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" style={btn('match', C.green)} onClick={() => choose('match')}><IconLabel icon={Check} size={18} gap={6}>ตรง</IconLabel></button>
        <button type="button" style={btn('diff', C.amber)} onClick={() => choose('diff')}><IconLabel icon={Pencil} size={18} gap={6}>ไม่ตรง</IconLabel></button>
        <button type="button" style={btn('missing', C.red)} onClick={() => choose('missing')}><IconLabel icon={X} size={18} gap={6}>ไม่พบ</IconLabel></button>
      </div>

      {mode === 'diff' && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <input type="number" inputMode="numeric" min="0" aria-label="นับได้ (กล่อง)" placeholder="กล่อง" value={boxes} style={{ ...inputStyle, textAlign: 'center', fontSize: 20 }}
            onChange={(e) => { setBoxes(e.target.value); if (kgPerBox > 0 && e.target.value !== '') setWeight(String(Math.round(Number(e.target.value) * kgPerBox * 100) / 100)); }} />
          <input type="number" inputMode="decimal" min="0" aria-label="น้ำหนัก (กก.)" placeholder="กก." value={weight} style={{ ...inputStyle, textAlign: 'center', fontSize: 20 }}
            onChange={(e) => setWeight(e.target.value)} />
        </div>
      )}
      {mode && mode !== 'missing' && (
        <input type="text" list="unlocated-location-codes" aria-label="พบที่ Location" placeholder="พบที่ Location (ถ้ารู้) เช่น 31-L-12"
          value={found} onChange={(e) => setFound(e.target.value)} style={{ ...inputStyle, fontWeight: 600, fontFamily: 'var(--font-mono)' }} />
      )}
      {mode && mode !== 'match' && (
        <input type="text" aria-label="หมายเหตุ" placeholder="หมายเหตุ (ถ้ามี)" value={note} onChange={(e) => setNote(e.target.value)} style={{ ...inputStyle, fontWeight: 600 }} />
      )}
      {mode && (
        <button type="button" disabled={busy} onClick={save} data-testid="unlocated-lot-save"
          style={{ minHeight: 48, borderRadius: 14, border: 'none', background: C.primary, color: C.gold, fontSize: 16, fontWeight: 900, cursor: 'pointer' }}>
          {busy ? 'กำลังบันทึก...' : 'บันทึก lot นี้'}
        </button>
      )}
    </div>
  );
}

export function StockCountUnlocatedScreen({ session, actorId, locations, onBack, initialQuery = '' }) {
  const [lots, setLots] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [query, setQuery] = useState(initialQuery);
  // Opened for one lot (from a search): show it whether counted or not.
  const [filter, setFilter] = useState(initialQuery ? 'all' : 'todo');
  const [limit, setLimit] = useState(PAGE);
  const [busyId, setBusyId] = useState(null);

  const locationIdByCode = useMemo(() => new Map(locations.map((l) => [String(l.code).toUpperCase(), l.id])), [locations]);
  const locationCodes = useMemo(() => locations.map((l) => l.code).sort(), [locations]);

  async function load() {
    const { data, error: e } = await listUnlocatedForCount(session.id);
    if (e) { setError(e.message ?? 'โหลดรายการไม่สำเร็จ'); setLots([]); return; }
    setLots(data);
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [session.id]);

  const { trigger: openScanner, el: scannerEl } = useCameraScanner((value) => { setQuery(String(value ?? '').trim()); setFilter('all'); });

  const all = lots ?? [];
  const countedCount = all.filter((l) => l.counted).length;
  const visible = all
    .filter((l) => (filter === 'todo' ? !l.counted : filter === 'done' ? l.counted : true))
    .filter((l) => matchesUnlocatedQuery(l, query));

  async function handleSave(lot, counted) {
    let foundLocationId = null;
    if (counted.foundCode) {
      foundLocationId = locationIdByCode.get(counted.foundCode.toUpperCase()) ?? null;
      if (!foundLocationId) { setError(`ไม่พบ Location ${counted.foundCode}`); return; }
    }
    setBusyId(lot.deposit_line_id); setError(''); setMessage('');
    const payload = { boxes: counted.boxes, weight: counted.weight, note: counted.note, foundLocationId };
    let { error: e } = await recordUnlocatedCount(session.id, lot.deposit_line_id, payload, actorId, lot.version ?? 0);
    const conflict = parseRowSaveConflict(e);
    if (conflict) {
      const who = conflict.saved_by_name ?? 'คนอื่น';
      let when = '';
      try { when = new Date(conflict.saved_at).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }); } catch { /* ignore */ }
      if (!window.confirm(`lot นี้ ${who} นับไปแล้วเมื่อ ${when} — บันทึกทับไหม?`)) {
        setBusyId(null);
        await load();
        return;
      }
      ({ error: e } = await recordUnlocatedCount(session.id, lot.deposit_line_id, payload, actorId, conflict.version));
    }
    setBusyId(null);
    if (e) { setError(e.message ?? 'บันทึกไม่สำเร็จ'); return; }
    triggerSuccessFeedback();
    setMessage(`บันทึก ${lot.tracking_code ?? lot.product_name ?? 'lot'} แล้ว`);
    await load();
  }

  const chip = (key, label) => (
    <button type="button" onClick={() => { setFilter(key); setLimit(PAGE); }}
      style={{ minHeight: 40, borderRadius: 999, padding: '0 14px', fontSize: 13, fontWeight: 800, cursor: 'pointer', border: `1.5px solid ${filter === key ? C.primary : C.border}`, background: filter === key ? C.primary : C.surface, color: filter === key ? C.gold : C.text }}>
      {label}
    </button>
  );

  return (
    <div style={{ background: C.bg, height: 'var(--handheld-screen-height)', display: 'flex', justifyContent: 'center', overflow: 'hidden' }}>
      <div data-testid="stock-count-unlocated" style={{ width: '100%', maxWidth: 720, height: 'var(--handheld-screen-height)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <TopBar title="ยังไม่ระบุ Location" subtitle={`${session.count_no} · นับแล้ว ${countedCount}/${all.length} lot`} onBack={onBack} />
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch', padding: '14px 12px 32px' }}>
          {error && <div style={{ padding: '12px 16px', background: C.redLight, borderRadius: 14, color: C.red, fontSize: 14, fontWeight: 700, marginBottom: 12 }}>{error}</div>}
          {message && <div style={{ padding: '12px 16px', background: C.greenLight, borderRadius: 14, color: C.green, fontSize: 14, fontWeight: 700, marginBottom: 12 }}>{message}</div>}
          <p style={{ margin: '0 0 12px', fontSize: 13, color: C.textSec }}>สินค้าที่รับเข้าแล้วแต่ยังไม่ได้วางพาเลท หาให้เจอแล้วนับทีละ lot ถ้ารู้ว่าอยู่ที่ไหนให้ใส่ Location ด้วย</p>

          <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <label htmlFor="unlocated-search" style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 8, background: C.surface, border: `2px solid ${query ? C.gold : C.border}`, borderRadius: 14, padding: '0 10px', minHeight: 52 }}>
              <Search size={18} aria-hidden="true" color={C.textSec} style={{ flexShrink: 0 }} />
              <input id="unlocated-search" data-testid="unlocated-search" type="search" aria-label="ค้นหา lot ที่ยังไม่ระบุ Location"
                placeholder="รหัสติดตาม / สินค้า / LOT / ลูกค้า" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }}
                style={{ flex: 1, minWidth: 0, border: 'none', background: 'transparent', fontSize: 16, fontWeight: 700, color: C.text, outline: 'none' }} />
            </label>
            <button type="button" aria-label="สแกน QR บนกล่อง" onClick={openScanner}
              style={{ width: 52, height: 52, borderRadius: 14, border: 'none', background: C.primary, color: C.gold, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0 }}>
              <Camera size={22} aria-hidden="true" />
            </button>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            {chip('todo', `ยังไม่นับ (${all.length - countedCount})`)}
            {chip('done', `นับแล้ว (${countedCount})`)}
            {chip('all', `ทั้งหมด (${all.length})`)}
          </div>

          <datalist id="unlocated-location-codes">
            {locationCodes.map((code) => <option key={code} value={code} />)}
          </datalist>

          {lots === null && <div style={{ color: C.muted, textAlign: 'center', padding: 24 }}>กำลังโหลด...</div>}
          {lots !== null && visible.length === 0 && (
            <div style={{ background: C.surface, borderRadius: 16, padding: 20, textAlign: 'center', color: C.textSec, fontWeight: 700 }}>
              {query ? 'ไม่พบ lot ที่ตรงกับคำค้น' : filter === 'todo' ? 'นับครบทุก lot แล้ว' : 'ไม่มีรายการ'}
            </div>
          )}
          {visible.slice(0, limit).map((lot) => (
            <LotCard key={`${lot.deposit_line_id}-${lot.version}`} lot={lot}
              busy={busyId === lot.deposit_line_id} onSave={handleSave} />
          ))}
          {visible.length > limit && (
            <button type="button" onClick={() => setLimit((n) => n + PAGE)}
              style={{ width: '100%', minHeight: 48, borderRadius: 14, border: `1.5px solid ${C.border}`, background: C.surface, fontWeight: 800, color: C.textSec, cursor: 'pointer' }}>
              แสดงเพิ่ม ({visible.length - limit} รายการ)
            </button>
          )}
        </div>
      </div>
      {scannerEl}
    </div>
  );
}
