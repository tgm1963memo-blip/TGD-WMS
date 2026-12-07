import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { C } from './handheldUi.jsx';
import { useTrackingSuggestions } from '../../hooks/useTrackingSuggestions.js';
import { TRACKING_CODE_LENGTH, normalizeTrackingCode, trackingCodeProblem } from '../../services/locationCountService.js';

// "+ พาเลทที่ไม่อยู่ในระบบ": a pallet found on the row that the system does
// not expect there. Guards against a mistyped tracking code:
//   * a code with the wrong shape cannot be added (the save is refused by
//     the server too);
//   * lots one typo away are offered to tap;
//   * a code that matches no lot needs "checked the sticker" ticked and a note;
//   * warns when the code was already saved as "not in the system" this
//     count, or when the boxes counted add up to more than the lot received.

const inputStyle = {
  width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1.5px solid ${C.border}`, borderRadius: 12,
  padding: '10px 8px', fontSize: 15, fontWeight: 700, color: C.text, outline: 'none', minHeight: 48,
};
const qtyStyle = { ...inputStyle, fontSize: 20, fontWeight: 800, textAlign: 'center', padding: '12px 10px' };
const n = (v) => Number(v ?? 0).toLocaleString();
const sameCode = (a, b) => Boolean(a) && normalizeTrackingCode(a) === b;

// Pallets already saved this count as "not in the system" with this code,
// not counting the row being edited (it is replaced on save), plus the
// ones added to this row but not saved yet.
export function repeatNotInSystem(code, sessionLines, pendingExtras, locationId) {
  if (!code) return 0;
  const saved = (sessionLines ?? []).filter((l) => l.location_id !== locationId && l.result === 'UNEXPECTED'
    && !l.deposit_line_id && sameCode(l.tracking_code, code)).length;
  return saved + (pendingExtras ?? []).filter((x) => sameCode(x.trackingCode, code)).length;
}

// Boxes of this code counted this count (other rows, plus this row's
// pallets not saved yet) plus the boxes being typed.
export function boxesCountedForCode(code, sessionLines, pendingExtras, locationId, typedBoxes) {
  const saved = (sessionLines ?? []).filter((l) => l.location_id !== locationId && sameCode(l.tracking_code, code))
    .reduce((sum, l) => sum + Number(l.counted_boxes ?? 0), 0);
  const pending = (pendingExtras ?? []).filter((x) => sameCode(x.trackingCode, code))
    .reduce((sum, x) => sum + Number(x.boxes || 0), 0);
  return saved + pending + Number(typedBoxes || 0);
}

const isWholeOrEmpty = (v) => v === '' || v == null || (Number.isInteger(Number(v)) && Number(v) >= 0);
const isNonNegativeOrEmpty = (v) => v === '' || v == null || Number(v) >= 0;

export function StockCountExtraForm({ form, onChange, onCancel, onAdd, suggest, sessionLines, pendingExtras, locationId, formRef }) {
  const code = normalizeTrackingCode(form.trackingCode);
  const s = useTrackingSuggestions(code, null, { fetcher: suggest ?? null });
  const lookupDone = !suggest || s.ready;
  const exact = s.exact;
  const problem = trackingCodeProblem(code);
  const shapeBlocks = Boolean(code) && Boolean(problem) && !exact;
  const notFound = Boolean(code) && !problem && lookupDone && !exact;
  const repeats = notFound || shapeBlocks ? repeatNotInSystem(code, sessionLines, pendingExtras, locationId) : 0;
  const counted = exact ? boxesCountedForCode(code, sessionLines, pendingExtras, locationId, form.boxes) : 0;
  const overLot = exact && exact.received_boxes != null && counted > Number(exact.received_boxes);

  const boxesOk = isWholeOrEmpty(form.boxes);
  const weightOk = isNonNegativeOrEmpty(form.weight);
  const hasQty = Number(form.boxes) > 0 || Number(form.weight) > 0;
  const codeOk = !code || Boolean(exact) || (notFound && form.codeConfirmed && Boolean(form.note?.trim()));
  const canAdd = Boolean(code || form.productName.trim()) && hasQty && boxesOk && weightOk && !shapeBlocks && !s.loading && codeOk;

  const set = (patch) => onChange({ ...form, ...patch });
  const pick = (lot) => set({ trackingCode: lot.tracking_code, productName: form.productName || lot.product_name || '', codeConfirmed: false });

  return (
    <div ref={formRef} data-testid="stock-count-extra-form" style={{ background: C.surface, border: `2px solid ${C.border}`, borderRadius: 16, padding: 14, marginBottom: 16 }}>
      <div style={{ fontWeight: 900, marginBottom: 10 }}>+ พาเลทที่ไม่อยู่ในระบบ</div>
      <div style={{ display: 'grid', gap: 8 }}>
        <div style={{ display: 'grid', gap: 4 }}>
          <input type="text" aria-label="รหัสติดตาม" placeholder="รหัสติดตาม (ถ้ามี) เช่น FR261117001" value={form.trackingCode}
            onChange={(e) => set({ trackingCode: normalizeTrackingCode(e.target.value), codeConfirmed: false })}
            autoCapitalize="characters" autoComplete="off" spellCheck={false} aria-invalid={shapeBlocks || undefined}
            aria-describedby="stock-count-extra-code-help" data-testid="stock-count-extra-code"
            style={{ ...inputStyle, fontFamily: 'var(--font-mono)', letterSpacing: 1, borderColor: shapeBlocks ? C.red : exact ? C.greenBorder : C.border }} />
          <div id="stock-count-extra-code-help" aria-live="polite" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, fontWeight: 700 }}>
            <span style={{ color: shapeBlocks ? C.red : C.textSec }} data-testid="stock-count-extra-code-problem">
              {shapeBlocks ? problem : s.loading ? 'กำลังตรวจรหัส...' : ''}
            </span>
            {code && <span style={{ color: code.length === TRACKING_CODE_LENGTH ? C.green : C.muted, whiteSpace: 'nowrap' }}>{code.length}/{TRACKING_CODE_LENGTH} ตัว</span>}
          </div>
        </div>

        {exact && (
          <div data-testid="stock-count-extra-match" style={{ background: C.greenLight, border: `1.5px solid ${C.greenBorder}`, borderRadius: 12, padding: '10px 12px', fontSize: 13, color: C.green, fontWeight: 700 }}>
            <CheckCircle2 size={16} aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 6 }} />
            ตรงกับ lot ในระบบ: <span style={{ color: C.text }}>{exact.product_name ?? '-'}</span> · LOT {exact.lot_no ?? '-'}{exact.customer_name ? ` · ${exact.customer_name}` : ''}
          </div>
        )}

        {s.near.length > 0 && !exact && (
          <div style={{ display: 'grid', gap: 6 }} data-testid="stock-count-extra-near">
            <span style={{ fontSize: 13, fontWeight: 800, color: C.amber }}>
              {shapeBlocks ? 'หมายถึงรหัสนี้ไหม? กดเพื่อใช้' : 'รหัสนี้ไม่มีในระบบ หมายถึงรหัสนี้ไหม? กดเพื่อใช้'}
            </span>
            {s.near.slice(0, 4).map((lot) => (
              <button key={lot.deposit_line_id} type="button" onClick={() => pick(lot)} data-testid={`stock-count-extra-near-${lot.tracking_code}`}
                // Undo the global button style (inline-flex, centred, nowrap, fixed height).
                style={{ display: 'grid', justifyContent: 'stretch', justifyItems: 'start', gap: 2, width: '100%', boxSizing: 'border-box', height: 'auto', whiteSpace: 'normal', overflowWrap: 'anywhere', textAlign: 'left', minHeight: 48, padding: '8px 12px', borderRadius: 12, border: `1.5px solid ${C.border}`, background: C.surface, cursor: 'pointer', font: 'inherit' }}>
                <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 900, fontSize: 15, color: C.text }}>{lot.tracking_code}</span>
                <span style={{ fontSize: 12, color: C.textSec, fontWeight: 700 }}>
                  {lot.product_name ?? '-'} · LOT {lot.lot_no ?? '-'}{lot.received_boxes != null ? ` · รับเข้า ${n(lot.received_boxes)} กล่อง` : ''}
                </span>
              </button>
            ))}
          </div>
        )}

        {repeats > 0 && (
          <div data-testid="stock-count-extra-repeat" style={{ background: '#fffbeb', border: '1.5px solid #fcd34d', borderRadius: 12, padding: '10px 12px', fontSize: 13, color: '#92400e', fontWeight: 700 }}>
            <AlertTriangle size={16} aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 6 }} />
            รหัสนี้ถูกบันทึกเป็น "ไม่มีในระบบ" ไปแล้ว {repeats} พาเลทในรอบนี้ ตรวจรหัสบนสติกเกอร์อีกครั้ง
          </div>
        )}

        <input type="text" aria-label="ชื่อสินค้า" placeholder="ชื่อสินค้า" value={form.productName} onChange={(e) => set({ productName: e.target.value })} style={inputStyle} />
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <input type="number" inputMode="numeric" min="0" step="1" aria-label="กล่อง" placeholder="กล่อง" value={form.boxes} onChange={(e) => set({ boxes: e.target.value })}
            aria-invalid={!boxesOk || undefined} style={{ ...qtyStyle, borderColor: boxesOk ? C.border : C.red }} />
          <input type="number" inputMode="decimal" min="0" aria-label="กก." placeholder="กก." value={form.weight} onChange={(e) => set({ weight: e.target.value })}
            aria-invalid={!weightOk || undefined} style={{ ...qtyStyle, borderColor: weightOk ? C.border : C.red }} />
        </div>
        {!boxesOk && <span style={{ fontSize: 12, color: C.red, fontWeight: 700 }}>จำนวนกล่องต้องเป็นจำนวนเต็ม ไม่ติดลบ</span>}
        {!weightOk && <span style={{ fontSize: 12, color: C.red, fontWeight: 700 }}>น้ำหนักติดลบไม่ได้</span>}

        {overLot && (
          <div data-testid="stock-count-extra-over-lot" style={{ background: '#fffbeb', border: '1.5px solid #fcd34d', borderRadius: 12, padding: '10px 12px', fontSize: 13, color: '#92400e', fontWeight: 700 }}>
            <AlertTriangle size={16} aria-hidden="true" style={{ verticalAlign: '-3px', marginRight: 6 }} />
            รวมที่นับรหัสนี้ในรอบนี้ {n(counted)} กล่อง มากกว่าที่ lot รับเข้า {n(exact.received_boxes)} กล่อง ตรวจจำนวนอีกครั้ง
          </div>
        )}

        <input type="text" aria-label="หมายเหตุ" placeholder={notFound ? 'หมายเหตุ (ต้องใส่) เช่น สติกเกอร์เขียนมือ' : 'หมายเหตุ'} value={form.note}
          onChange={(e) => set({ note: e.target.value })} data-testid="stock-count-extra-note"
          style={{ ...inputStyle, borderColor: notFound && !form.note?.trim() ? '#fcd34d' : C.border }} />

        {notFound && (
          <label data-testid="stock-count-extra-confirm" style={{ display: 'flex', gap: 10, alignItems: 'flex-start', background: '#fffbeb', border: '1.5px solid #fcd34d', borderRadius: 12, padding: '10px 12px', fontSize: 13, color: '#78350f', fontWeight: 700, cursor: 'pointer', minHeight: 48, boxSizing: 'border-box' }}>
            <input type="checkbox" checked={Boolean(form.codeConfirmed)} onChange={(e) => set({ codeConfirmed: e.target.checked })}
              style={{ width: 22, height: 22, flexShrink: 0, marginTop: 1 }} />
            <span>รหัส {code} ไม่มีในระบบ ตรวจรหัสบนสติกเกอร์แล้ว รหัสถูกต้อง (ต้องใส่หมายเหตุด้วย)</span>
          </label>
        )}

        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" onClick={onCancel} style={{ flex: 1, minHeight: 48, borderRadius: 12, border: `1px solid ${C.border}`, background: C.surface, fontWeight: 800, cursor: 'pointer' }}>ยกเลิก</button>
          <button type="button" disabled={!canAdd} onClick={onAdd} data-testid="stock-count-extra-add"
            style={{ flex: 2, minHeight: 48, borderRadius: 12, border: 'none', background: canAdd ? C.primary : C.muted, color: '#fff', fontWeight: 900, cursor: canAdd ? 'pointer' : 'not-allowed' }}>เพิ่ม</button>
        </div>
      </div>
    </div>
  );
}
