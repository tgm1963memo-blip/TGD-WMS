import { ArrowLeft, Info, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { IconLabel } from '../../components/ui/IconLabel.jsx';
import { LoadingState } from '../../components/ui/LoadingState.jsx';
import { Modal } from '../../components/ui/Modal.jsx';
import {
  applyLocationCountAdjustments,
  getLocationCountAdjustPlan,
  undoLocationCountAdjustment,
} from '../../services/locationCountService.js';
import { buildPalletCode } from '../../utils/locationCodeUtils.js';

const UNLOCATED = 'ยังไม่ระบุ Location';

export const ADJUST_ACTION_LABELS = Object.freeze({
  SET_QTY: 'แก้จำนวนบนพาเลท',
  REMOVE: 'นำพาเลทออก (ไม่พบ)',
  MOVE: 'ย้ายพาเลท',
  PLACE: 'วางพาเลทใหม่ (ของที่ยังไม่ระบุ Location)',
});

const RESULT_TEXT = { SHORT: 'ขาด', OVER: 'เกิน', MISSING: 'ไม่พบ', MATCH: 'ตรง' };
const RESULT_COLORS = { SHORT: '#b45309', OVER: '#1f6fa8', MISSING: '#dc2626', UNEXPECTED: '#7c3aed', MATCH: '#047857' };

const n = (v) => Number(v ?? 0);
const fmt = (v) => n(v).toLocaleString();

// Result as the counter saw it.
export function adjustResultLabel(item) {
  if (item.result === 'UNEXPECTED') return item.deposit_line_id ? 'มีในระบบ · Location ไม่ตรง' : 'ไม่มีในระบบ';
  if (item.action === 'MOVE') return 'อยู่ผิดแถว';
  const d = n(item.counted_boxes) - n(item.expected_boxes);
  if (item.result === 'SHORT' || item.result === 'OVER') return `${RESULT_TEXT[item.result]} ${d > 0 ? '+' : '−'}${fmt(Math.abs(d))}`;
  return RESULT_TEXT[item.result] ?? item.result;
}

export function adjustLocationLabel(item) {
  if (item.from_location_code) {
    return item.from_pallet_no != null ? buildPalletCode(item.from_location_code, item.from_pallet_no) : item.from_location_code;
  }
  // Found on a row (extra line) vs. counted in the "no location" list.
  if (item.result === 'UNEXPECTED') return item.to_location_code ?? '-';
  return UNLOCATED;
}

// What the system will do, in one line.
export function describeAdjustItem(item) {
  const delta = n(item.delta_boxes);
  const back = delta < 0 ? ` · อีก ${fmt(-delta)} กล่องไปที่ "${UNLOCATED}"` : '';
  const take = delta > 0 ? ` · ใช้ ${fmt(delta)} กล่องจาก "${UNLOCATED}"` : '';
  switch (item.action) {
    case 'SET_QTY':
      return `แก้จำนวนบนพาเลท ${fmt(item.expected_boxes)} → ${fmt(item.target_boxes)}${back}${take}`;
    case 'REMOVE':
      return item.expected_boxes == null ? 'นำพาเลทออก (ไม่ได้ระบุจำนวนกล่อง)' : `นำพาเลทออก${back}`;
    case 'MOVE':
      return `ย้ายพาเลทไป ${item.to_location_code}${n(item.target_boxes) !== n(item.expected_boxes) ? ` · ${fmt(item.expected_boxes)} → ${fmt(item.target_boxes)} กล่อง` : ''}${back}${take}`;
    case 'PLACE':
      return `วางพาเลทใหม่ที่ ${item.to_location_code} · ${fmt(item.target_boxes)} กล่อง (จาก "${UNLOCATED}")`;
    default:
      return item.reason ?? 'ต้องตรวจสอบเอง';
  }
}

// Totals per action, plus how "no location" moves.
export function summarizeAdjustSelection(items) {
  const byAction = {};
  let giveBack = 0;
  let take = 0;
  items.forEach((it) => {
    const s = byAction[it.action] ?? { count: 0, boxes: 0 };
    s.count += 1;
    s.boxes += it.action === 'MOVE' ? n(it.target_boxes) : it.action === 'PLACE' ? n(it.target_boxes) : n(it.delta_boxes);
    byAction[it.action] = s;
    const d = n(it.delta_boxes);
    if (d < 0) giveBack += -d; else take += d;
  });
  return { byAction, giveBack, take };
}

function StatusCell({ item }) {
  if (item.status === 'DONE') return <span style={{ color: '#047857', fontWeight: 700 }}>ปรับแล้ว</span>;
  if (item.status === 'STALE') return <span style={{ color: '#b45309', fontWeight: 700 }} title={item.reason}>ข้าม: {item.reason}</span>;
  if (item.status === 'MANUAL') return <span style={{ color: '#b45309', fontWeight: 700 }}>ต้องตรวจสอบเอง</span>;
  return <span style={{ color: '#334155' }}>พร้อมปรับ</span>;
}

function historyCounts(items) {
  const applied = items.filter((i) => i.status === 'APPLIED');
  const c = (a) => applied.filter((i) => i.action === a).length;
  return [
    c('SET_QTY') && `แก้จำนวน ${c('SET_QTY')}`,
    c('REMOVE') && `นำออก ${c('REMOVE')}`,
    c('MOVE') && `ย้าย ${c('MOVE')}`,
    c('PLACE') && `วางใหม่ ${c('PLACE')}`,
    items.length - applied.length && `ข้าม ${items.length - applied.length}`,
  ].filter(Boolean).join(' · ');
}

function formatDateTime(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch { return iso; }
}

export function StockCountAdjustView({ session, onBack, onChanged }) {
  const [plan, setPlan] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [markReviewed, setMarkReviewed] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [openHistory, setOpenHistory] = useState(null);

  const load = useCallback(async ({ keepPicked = false } = {}) => {
    setLoading(true);
    const { data, error: err } = await getLocationCountAdjustPlan(session.id);
    setLoading(false);
    if (err) { setError(err.message ?? 'โหลดรายการปรับยอดไม่สำเร็จ'); return; }
    setPlan(data);
    const ready = (data?.items ?? []).filter((i) => i.status === 'READY').map((i) => i.key);
    setPicked((prev) => new Set(keepPicked ? ready.filter((k) => prev.has(k)) : ready));
  }, [session.id]);

  useEffect(() => { load(); }, [load]);

  const items = useMemo(() => plan?.items ?? [], [plan]);
  const readyItems = useMemo(() => items.filter((i) => i.status === 'READY'), [items]);
  const chosen = useMemo(() => readyItems.filter((i) => picked.has(i.key)), [readyItems, picked]);
  const summary = useMemo(() => summarizeAdjustSelection(chosen), [chosen]);
  const sessionStatus = plan?.session_status ?? session.status;
  const canMarkReviewed = sessionStatus === 'SUBMITTED';

  function toggle(key) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  async function handleApply() {
    if (!reason.trim()) return;
    setBusy(true); setError('');
    const { data, error: err } = await applyLocationCountAdjustments(session.id, chosen.map((i) => i.key), reason.trim(), {
      markReviewed: canMarkReviewed && markReviewed,
    });
    setBusy(false);
    if (err) { setError(err.message ?? 'ปรับยอดไม่สำเร็จ'); return; }
    setConfirmOpen(false);
    setReason('');
    setResult(data);
    await load();
    onChanged?.();
  }

  async function handleUndo(adj) {
    if (!window.confirm(`ย้อนการปรับ ${adj.adjustment_no}? พาเลทจะกลับไปเป็นเหมือนก่อนปรับ`)) return;
    setBusy(true); setError('');
    const { error: err } = await undoLocationCountAdjustment(adj.id);
    setBusy(false);
    if (err) { setError(err.message ?? 'ย้อนการปรับไม่สำเร็จ'); return; }
    setResult(null);
    await load();
    onChanged?.();
  }

  const manualCount = items.filter((i) => i.status === 'MANUAL' || i.status === 'STALE').length;
  const history = plan?.history ?? [];

  return (
    <div data-testid="stock-count-adjust-view">
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onBack}><IconLabel icon={ArrowLeft} size={14} gap={4}>กลับไปผลการนับ</IconLabel></button>
        <h3 style={{ margin: 0 }}>ปรับยอดตามผลนับ</h3>
      </div>

      <div className="banner banner-info" role="note" style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginBottom: 12 }}>
        <Info size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
        <div style={{ fontSize: 14 }}>
          ปรับเฉพาะ<strong>ตำแหน่งและจำนวนบนพาเลท</strong> — ยอดคงเหลือของ lot ใบเบิก และบิล <strong>ไม่เปลี่ยน</strong>.
          ส่วนที่นับขาดจะไปอยู่ที่ "{UNLOCATED}" ของ lot นั้น ส่วนที่เพิ่มต้องมาจาก "{UNLOCATED}" เท่านั้น
        </div>
      </div>

      {error && <div className="banner banner-danger" role="alert" style={{ marginBottom: 12 }}>{error}</div>}
      {result && (
        <div className={`banner ${result.applied ? 'banner-success' : 'banner-warning'}`} role="status" style={{ marginBottom: 12 }} data-testid="stock-count-adjust-result">
          {result.applied
            ? `ปรับยอดแล้ว ${result.applied} รายการ (${result.adjustment?.adjustment_no})`
            : 'ไม่ได้ปรับรายการใด'}
          {result.skipped ? ` — ข้าม ${result.skipped} รายการ` : ''}
          {(result.skipped_items ?? []).length > 0 && (
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 13 }}>
              {result.skipped_items.map((s) => <li key={s.key}>{s.tracking_code ?? '-'}: {s.message}</li>)}
            </ul>
          )}
        </div>
      )}

      {loading && !plan ? <LoadingState /> : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 16 }}>
          <div>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
              <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14 }}>
                <input type="checkbox" data-testid="stock-count-adjust-all"
                  checked={readyItems.length > 0 && chosen.length === readyItems.length}
                  disabled={!readyItems.length}
                  onChange={(e) => setPicked(new Set(e.target.checked ? readyItems.map((i) => i.key) : []))} />
                เลือกทั้งหมดที่ปรับได้ ({readyItems.length})
              </label>
              {manualCount > 0 && <span style={{ fontSize: 13, color: '#b45309' }}>ต้องตรวจสอบเอง {manualCount} รายการ</span>}
              <button type="button" className="btn btn-primary" style={{ marginLeft: 'auto' }} disabled={!chosen.length || busy}
                onClick={() => setConfirmOpen(true)} data-testid="stock-count-adjust-open-confirm">
                ปรับยอด {chosen.length} รายการ
              </button>
            </div>

            <div className="table-wrapper">
              <table className="data-table" style={{ fontSize: 13 }} data-testid="stock-count-adjust-table">
                <thead>
                  <tr>
                    <th style={{ width: 36 }} aria-label="เลือก" />
                    <th>Location / พาเลท</th><th>สินค้า</th><th>LOT / รหัสติดตาม</th>
                    <th style={{ textAlign: 'right' }}>ในระบบ</th><th style={{ textAlign: 'right' }}>นับได้</th>
                    <th>ผล</th><th>ระบบจะปรับ</th><th>สถานะ</th>
                  </tr>
                </thead>
                <tbody>
                  {items.length ? items.map((it) => {
                    const ready = it.status === 'READY';
                    return (
                      <tr key={it.key} style={ready ? undefined : { background: 'var(--tgd-surface-muted, #f8fafc)', color: '#475569' }}>
                        <td>
                          <input type="checkbox" aria-label={`เลือก ${it.tracking_code ?? adjustLocationLabel(it)}`}
                            checked={ready && picked.has(it.key)} disabled={!ready} onChange={() => toggle(it.key)} />
                        </td>
                        <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>{adjustLocationLabel(it)}</td>
                        <td>
                          <div style={{ fontWeight: 600 }}>{it.product_name ?? '-'}</div>
                          <div style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>{it.customer_name ?? ''}</div>
                        </td>
                        <td>
                          <div>{it.lot_no ?? '-'}</div>
                          <div style={{ fontSize: 12, fontFamily: 'monospace', color: 'var(--tgd-muted-text)' }}>{it.tracking_code ?? ''}</div>
                        </td>
                        <td style={{ textAlign: 'right' }}>{it.expected_boxes == null ? '-' : fmt(it.expected_boxes)}</td>
                        <td style={{ textAlign: 'right' }}>{fmt(it.counted_boxes)}</td>
                        <td style={{ fontWeight: 700, color: RESULT_COLORS[it.action === 'MOVE' ? 'OVER' : it.result] ?? '#334155', whiteSpace: 'nowrap' }}>{adjustResultLabel(it)}</td>
                        <td>{it.status === 'MANUAL' || it.action === 'MANUAL' ? <span style={{ color: '#b45309' }}>{it.reason}</span> : describeAdjustItem(it)}</td>
                        <td><StatusCell item={it} /></td>
                      </tr>
                    );
                  }) : (
                    <tr><td colSpan={9}>ไม่มีรายการที่ต้องปรับ — ผลนับตรงกับระบบ</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <section aria-label="ประวัติการปรับ" style={{ border: '1px solid var(--tgd-border)', borderRadius: 12, padding: '12px 16px', background: 'var(--tgd-surface)' }}>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>ประวัติการปรับ</div>
            {history.length ? (
              <div style={{ display: 'grid', gap: 10 }}>
                {history.map((adj) => (
                  <div key={adj.id} data-testid="stock-count-adjust-history-item" style={{ border: '1px solid var(--tgd-border)', borderRadius: 10, padding: 12, display: 'grid', gap: 4, opacity: adj.undone_at ? 0.7 : 1 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <b>{adj.adjustment_no}{adj.undone_at ? ' (ย้อนแล้ว)' : ''}</b>
                      <span style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>{formatDateTime(adj.created_at)} · {adj.created_by}</span>
                    </div>
                    <div style={{ fontSize: 13 }}>"{adj.reason}"</div>
                    <div style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>{historyCounts(adj.items ?? [])}</div>
                    {adj.undone_at && <div style={{ fontSize: 12, color: '#b45309' }}>ย้อนเมื่อ {formatDateTime(adj.undone_at)}{adj.undone_by ? ` · ${adj.undone_by}` : ''}</div>}
                    <div style={{ display: 'flex', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpenHistory(openHistory === adj.id ? null : adj.id)}>
                        {openHistory === adj.id ? 'ซ่อนรายละเอียด' : 'ดูรายละเอียด'}
                      </button>
                      {!adj.undone_at && (
                        <button type="button" className="btn btn-secondary btn-sm" style={{ color: '#b91c1c', borderColor: '#fecaca' }} disabled={busy}
                          onClick={() => handleUndo(adj)} data-testid="stock-count-adjust-undo">
                          <IconLabel icon={RotateCcw} size={14} gap={4}>ย้อนการปรับนี้</IconLabel>
                        </button>
                      )}
                    </div>
                    {openHistory === adj.id && (
                      <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 13 }}>
                        {(adj.items ?? []).map((i, idx) => (
                          <li key={`${i.count_line_id}-${idx}`}>
                            <span style={{ fontFamily: 'monospace' }}>{i.tracking_code ?? '-'}</span>{' '}
                            {ADJUST_ACTION_LABELS[i.action] ?? i.action}
                            {i.from_location_code ? ` · ${i.from_pallet_no != null ? buildPalletCode(i.from_location_code, i.from_pallet_no) : i.from_location_code}` : ''}
                            {i.to_location_code ? ` → ${i.to_pallet_no != null ? buildPalletCode(i.to_location_code, i.to_pallet_no) : i.to_location_code}` : ''}
                            {i.status === 'APPLIED' ? ` · ${i.before_boxes == null ? '-' : fmt(i.before_boxes)} → ${fmt(i.after_boxes)} กล่อง` : <span style={{ color: '#b45309' }}> · ข้าม: {i.message}</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
                <p style={{ margin: 0, fontSize: 12, color: 'var(--tgd-muted-text)' }}>ย้อนได้เฉพาะเมื่อพาเลทเหล่านั้นยังไม่ถูกเบิก/แก้ไข และ lot ยังไม่มีรับเข้า/เบิกหลังปรับ</p>
              </div>
            ) : <div style={{ fontSize: 13, color: 'var(--tgd-muted-text)' }}>ยังไม่เคยปรับยอดจากรอบนับนี้</div>}
          </section>
        </div>
      )}

      <Modal isOpen={confirmOpen} onClose={() => !busy && setConfirmOpen(false)} title="ยืนยันปรับยอดตามผลนับ" closeOnBackdrop={false}
        footer={(
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, width: '100%' }}>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirmOpen(false)}>กลับไปแก้รายการ</button>
            <button type="button" className="btn btn-primary" disabled={busy || !reason.trim() || !chosen.length} onClick={handleApply} data-testid="stock-count-adjust-confirm">
              {busy ? 'กำลังปรับ...' : `ยืนยันปรับยอด ${chosen.length} รายการ`}
            </button>
          </div>
        )}>
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ fontSize: 13, color: 'var(--tgd-muted-text)' }}>{session.count_no} · {chosen.length} รายการ</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
            {Object.entries(summary.byAction).map(([action, s]) => (
              <div key={action} style={{ border: '1px solid var(--tgd-border)', borderRadius: 10, padding: '10px 14px' }}>
                <div style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>{ADJUST_ACTION_LABELS[action] ?? action}</div>
                <div style={{ fontSize: 17, fontWeight: 700 }}>
                  {s.count} พาเลท
                  {action === 'SET_QTY' || action === 'REMOVE' ? ` · ${s.boxes > 0 ? '+' : s.boxes < 0 ? '−' : ''}${fmt(Math.abs(s.boxes))} กล่อง` : ` · ${fmt(s.boxes)} กล่อง`}
                </div>
              </div>
            ))}
          </div>
          <div style={{ background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 10, padding: '12px 14px', fontSize: 13, color: '#78350f', display: 'grid', gap: 4 }}>
            <b>ผลที่จะเกิดขึ้น</b>
            <span>• "{UNLOCATED}" เพิ่ม {fmt(summary.giveBack)} กล่อง (จากที่นับขาด/ไม่พบ) และลด {fmt(summary.take)} กล่อง (ที่วางบนพาเลท/นับเกิน)</span>
            <span>• ยอดคงเหลือของ lot, ใบเบิก และบิล ไม่เปลี่ยน</span>
            <span>• ถ้ามีคนเบิกหรือแก้พาเลทเหล่านี้หลังนับ ระบบจะข้ามรายการนั้นและแจ้งให้ตรวจใหม่</span>
          </div>
          <label className="form-field" style={{ margin: 0 }}>
            <span>เหตุผลการปรับ <span style={{ color: '#b91c1c' }}>*</span></span>
            <textarea className="form-control" rows={3} value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder="เช่น ปรับตามผลนับประจำเดือน" data-testid="stock-count-adjust-reason" />
          </label>
          {canMarkReviewed && (
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14 }}>
              <input type="checkbox" checked={markReviewed} onChange={(e) => setMarkReviewed(e.target.checked)} data-testid="stock-count-adjust-mark-reviewed" />
              ทำเครื่องหมายรอบนับนี้ว่า "ตรวจแล้ว" หลังปรับเสร็จ
            </label>
          )}
        </div>
      </Modal>
    </div>
  );
}
