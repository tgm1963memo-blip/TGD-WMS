import { ArrowLeft, Info, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { IconLabel } from '../../components/ui/IconLabel.jsx';
import { LoadingState } from '../../components/ui/LoadingState.jsx';
import { Modal } from '../../components/ui/Modal.jsx';
import {
  applyLatestCountLocationSync,
  getLatestCountLocationSyncPlan,
  undoLocationCountAdjustment,
} from '../../services/locationCountService.js';
import { buildPalletCode } from '../../utils/locationCodeUtils.js';

// "ใส่ Location ตามผลนับล่าสุด": one action that puts every lot in stock
// where the latest count found it, across all count sessions. Rules live in
// supabase/migrations/20261211100000_location_sync_from_latest_count.sql.

const UNLOCATED = 'ยังไม่ระบุ Location';

export const SYNC_STATUS_ORDER = ['READY', 'MANUAL', 'CHANGED', 'SAME'];

export const SYNC_STATUS_LABELS = Object.freeze({
  READY: 'จะปรับ',
  MANUAL: 'ต้องแก้เอง',
  CHANGED: 'มีการวาง/ย้ายหลังนับ',
  SAME: 'ตรงแล้ว',
});

const SYNC_STATUS_COLORS = { READY: '#1f6fa8', MANUAL: '#b45309', CHANGED: '#7c3aed', SAME: '#047857' };

const n = (v) => Number(v ?? 0);
const fmt = (v) => n(v).toLocaleString();

// "41-R-21-03 ×20, 42-L-20 ×48" -- pallet number only when the pallet exists.
export function syncPalletText(pallets) {
  const list = (pallets ?? []).filter((p) => n(p.boxes) > 0 || p.boxes == null);
  if (!list.length) return '-';
  return list
    .map((p) => `${p.pallet_no != null ? buildPalletCode(p.location_code, p.pallet_no) : p.location_code} ×${p.boxes == null ? '?' : fmt(p.boxes)}`)
    .join(', ');
}

// Lots and boxes per status, and how "no location" changes if every READY
// lot is applied (current minus target on the rows the count decides).
export function summarizeSyncPlan(items) {
  const byStatus = Object.fromEntries(SYNC_STATUS_ORDER.map((s) => [s, { lots: 0, boxes: 0 }]));
  let toUnlocated = 0;
  let fromUnlocated = 0;
  (items ?? []).forEach((it) => {
    const s = byStatus[it.status] ?? (byStatus[it.status] = { lots: 0, boxes: 0 });
    s.lots += 1;
    s.boxes += n(it.target_boxes);
    if (it.status === 'READY') {
      const d = n(it.current_boxes) - n(it.target_boxes);
      if (d > 0) toUnlocated += d; else fromUnlocated += -d;
    }
  });
  return { byStatus, toUnlocated, fromUnlocated };
}

// What happens to the lot, in one line.
export function describeSyncItem(item) {
  if (item.status === 'SAME') return 'ตรงกับผลนับแล้ว';
  if (item.status !== 'READY') return item.reason ?? 'ต้องตรวจสอบเอง';
  const d = n(item.current_boxes) - n(item.target_boxes);
  const parts = [];
  if (!n(item.target_boxes)) parts.push('นับไม่พบในแถวที่นับ — นำออกจากพาเลท');
  if (d > 0) parts.push(`${fmt(d)} กล่องไปที่ "${UNLOCATED}"`);
  if (d < 0) parts.push(`ใช้ ${fmt(-d)} กล่องจาก "${UNLOCATED}"`);
  if (item.trimmed) parts.push('ตัดตามยอดเบิกหลังนับ');
  if (item.reason) parts.push(item.reason);
  return parts.join(' · ') || 'จัดพาเลทใหม่ตามผลนับ';
}

function formatDateTime(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch { return iso; }
}

export function StockCountSyncLatestView({ onBack, onChanged }) {
  const [plan, setPlan] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('READY');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [openHistory, setOpenHistory] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error: err } = await getLatestCountLocationSyncPlan();
    setLoading(false);
    if (err) { setError(err.message ?? 'โหลดรายการไม่สำเร็จ'); return; }
    setPlan(data);
  }, []);

  useEffect(() => { load(); }, [load]);

  const items = useMemo(() => plan?.items ?? [], [plan]);
  const ready = useMemo(() => items.filter((i) => i.status === 'READY'), [items]);
  const summary = useMemo(() => summarizeSyncPlan(items), [items]);
  const shown = useMemo(() => items.filter((i) => i.status === filter), [items, filter]);
  const history = plan?.history ?? [];

  async function handleApply() {
    if (!reason.trim() || !ready.length) return;
    setBusy(true); setError('');
    const { data, error: err } = await applyLatestCountLocationSync(ready.map((i) => i.deposit_line_id), reason.trim());
    setBusy(false);
    if (err) { setError(err.message ?? 'ปรับไม่สำเร็จ'); return; }
    setConfirmOpen(false);
    setReason('');
    setResult(data);
    await load();
    onChanged?.();
  }

  async function handleUndo(adj) {
    if (!window.confirm(`ย้อน ${adj.adjustment_no}? พาเลทจะกลับไปเป็นเหมือนก่อนปรับ`)) return;
    setBusy(true); setError('');
    const { error: err } = await undoLocationCountAdjustment(adj.id);
    setBusy(false);
    if (err) { setError(err.message ?? 'ย้อนไม่สำเร็จ'); return; }
    setResult(null);
    await load();
    onChanged?.();
  }

  return (
    <div data-testid="stock-count-sync-view">
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onBack}><IconLabel icon={ArrowLeft} size={14} gap={4}>รายการรอบนับ</IconLabel></button>
        <h3 style={{ margin: 0 }}>ใส่ Location ตามผลนับล่าสุด</h3>
      </div>

      <div className="banner banner-info" role="note" style={{ display: 'flex', gap: 10, alignItems: 'flex-start', marginBottom: 12 }}>
        <Info size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
        <div style={{ fontSize: 14, display: 'grid', gap: 2 }}>
          <span>แต่ละแถวใช้ผลนับครั้งล่าสุดของแถวนั้น (รอบนับที่ส่งแล้ว/ตรวจแล้ว) — lot ที่นับเจอในแถวจะถูกวางไว้ที่แถวนั้น lot ที่นับไม่พบจะถูกนำออกไปที่ "{UNLOCATED}". แถวที่ยังไม่เคยนับไม่ถูกแตะ</span>
          <span>เปลี่ยนเฉพาะ<strong>ตำแหน่งและจำนวนบนพาเลท</strong> — ยอดคงเหลือของ lot ใบเบิก และบิล <strong>ไม่เปลี่ยน</strong>. ถ้าเบิกไปหลังนับ ระบบตัดยอดออกจากพาเลทที่นับทีหลังก่อน</span>
          <span>lot ที่มีการวาง/ย้าย/แก้พาเลทหลังนับ ระบบจะไม่ทับ</span>
        </div>
      </div>

      {error && <div className="banner banner-danger" role="alert" style={{ marginBottom: 12 }}>{error}</div>}
      {result && (
        <div className={`banner ${result.applied ? 'banner-success' : 'banner-warning'}`} role="status" style={{ marginBottom: 12 }} data-testid="stock-count-sync-result">
          {result.applied ? `ปรับแล้ว ${result.applied} lot (${result.adjustment?.adjustment_no})` : 'ไม่ได้ปรับ lot ใด'}
          {result.skipped ? ` — ข้าม ${result.skipped} lot` : ''}
          {(result.skipped_items ?? []).length > 0 && (
            <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 13 }}>
              {result.skipped_items.map((s) => <li key={s.deposit_line_id}>{s.tracking_code ?? '-'}: {s.message}</li>)}
            </ul>
          )}
        </div>
      )}

      {loading && !plan ? <LoadingState /> : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
            {SYNC_STATUS_ORDER.map((s) => (
              <button key={s} type="button" onClick={() => setFilter(s)} aria-pressed={filter === s} data-testid={`stock-count-sync-tile-${s}`}
                style={{
                  textAlign: 'left', cursor: 'pointer', borderRadius: 10, padding: '10px 14px', background: 'var(--tgd-surface)',
                  border: `${filter === s ? 2 : 1}px solid ${filter === s ? SYNC_STATUS_COLORS[s] : 'var(--tgd-border)'}`,
                }}>
                <div style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>{SYNC_STATUS_LABELS[s]}</div>
                <div style={{ fontSize: 18, fontWeight: 700, color: SYNC_STATUS_COLORS[s] }}>{fmt(summary.byStatus[s]?.lots)} lot</div>
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, color: 'var(--tgd-muted-text)' }}>
              ถ้ายืนยัน: "{UNLOCATED}" เพิ่ม {fmt(summary.toUnlocated)} กล่อง · ลด {fmt(summary.fromUnlocated)} กล่อง
            </span>
            <button type="button" className="btn btn-primary" style={{ marginLeft: 'auto' }} disabled={!ready.length || busy}
              onClick={() => setConfirmOpen(true)} data-testid="stock-count-sync-open-confirm">
              ใส่ Location ตามผลนับ ({ready.length} lot)
            </button>
          </div>

          <div className="table-wrapper">
            <table className="data-table" style={{ fontSize: 13 }} data-testid="stock-count-sync-table">
              <thead>
                <tr>
                  <th>LOT / รหัสติดตาม</th><th>สินค้า</th>
                  <th style={{ textAlign: 'right' }}>คงเหลือ</th>
                  <th>ตอนนี้ (แถวที่นับ)</th><th>ตามผลนับ</th><th>หมายเหตุ</th>
                </tr>
              </thead>
              <tbody>
                {shown.length ? shown.map((it) => (
                  <tr key={it.deposit_line_id}>
                    <td>
                      <div style={{ fontFamily: 'monospace', fontWeight: 700 }}>{it.tracking_code ?? '-'}</div>
                      <div style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>{it.lot_no ?? ''}</div>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{it.product_name ?? '-'}</div>
                      <div style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>{it.customer_name ?? ''}</div>
                    </td>
                    <td style={{ textAlign: 'right' }}>{fmt(it.balance_boxes)}</td>
                    <td style={{ fontFamily: 'monospace' }}>{syncPalletText(it.current)}</td>
                    <td style={{ fontFamily: 'monospace', fontWeight: 700 }}>{syncPalletText(it.targets)}</td>
                    <td style={{ color: it.status === 'READY' || it.status === 'SAME' ? undefined : SYNC_STATUS_COLORS[it.status] }}>
                      {describeSyncItem(it)}
                      <div style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>
                        {it.count_nos ?? ''}{it.counted_at ? ` · นับ ${formatDateTime(it.counted_at)}` : ''}
                        {n(it.kept_boxes) > 0 ? ` · แถวที่ไม่ได้นับ: ${syncPalletText(it.kept)}` : ''}
                      </div>
                    </td>
                  </tr>
                )) : (
                  <tr><td colSpan={6}>ไม่มีรายการ</td></tr>
                )}
              </tbody>
            </table>
          </div>

          <section aria-label="ประวัติ" style={{ border: '1px solid var(--tgd-border)', borderRadius: 12, padding: '12px 16px', background: 'var(--tgd-surface)' }}>
            <div style={{ fontWeight: 700, marginBottom: 8 }}>ประวัติ</div>
            {history.length ? (
              <div style={{ display: 'grid', gap: 10 }}>
                {history.map((adj) => (
                  <div key={adj.id} data-testid="stock-count-sync-history-item" style={{ border: '1px solid var(--tgd-border)', borderRadius: 10, padding: 12, display: 'grid', gap: 4, opacity: adj.undone_at ? 0.7 : 1 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                      <b>{adj.adjustment_no}{adj.undone_at ? ' (ย้อนแล้ว)' : ''}</b>
                      <span style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>{formatDateTime(adj.created_at)} · {adj.created_by}</span>
                    </div>
                    <div style={{ fontSize: 13 }}>"{adj.reason}"</div>
                    <div style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>ปรับ {fmt(adj.applied)} lot{n(adj.skipped) ? ` · ข้าม ${fmt(adj.skipped)}` : ''}</div>
                    {adj.undone_at && <div style={{ fontSize: 12, color: '#b45309' }}>ย้อนเมื่อ {formatDateTime(adj.undone_at)}{adj.undone_by ? ` · ${adj.undone_by}` : ''}</div>}
                    <div style={{ display: 'flex', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpenHistory(openHistory === adj.id ? null : adj.id)}>
                        {openHistory === adj.id ? 'ซ่อนรายละเอียด' : 'ดูรายละเอียด'}
                      </button>
                      {!adj.undone_at && (
                        <button type="button" className="btn btn-secondary btn-sm" style={{ color: '#b91c1c', borderColor: '#fecaca' }} disabled={busy}
                          onClick={() => handleUndo(adj)} data-testid="stock-count-sync-undo">
                          <IconLabel icon={RotateCcw} size={14} gap={4}>ย้อนรายการนี้</IconLabel>
                        </button>
                      )}
                    </div>
                    {openHistory === adj.id && (
                      <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 13 }}>
                        {(adj.items ?? []).map((i, idx) => (
                          <li key={`${i.tracking_code}-${idx}`}>
                            <span style={{ fontFamily: 'monospace' }}>{i.tracking_code ?? '-'}</span>{' '}
                            {i.from_location_code ?? UNLOCATED} → {i.to_location_code ?? UNLOCATED}
                            {i.status === 'APPLIED' ? ` · ${fmt(i.before_boxes)} → ${fmt(i.after_boxes)} กล่อง` : <span style={{ color: '#b45309' }}> · ข้าม: {i.message}</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
                <p style={{ margin: 0, fontSize: 12, color: 'var(--tgd-muted-text)' }}>ย้อนได้เฉพาะเมื่อพาเลทเหล่านั้นยังไม่ถูกเบิก/แก้ไข และ lot ยังไม่มีรับเข้า/เบิกหลังปรับ</p>
              </div>
            ) : <div style={{ fontSize: 13, color: 'var(--tgd-muted-text)' }}>ยังไม่เคยใช้</div>}
          </section>
        </div>
      )}

      <Modal isOpen={confirmOpen} onClose={() => !busy && setConfirmOpen(false)} title="ยืนยันใส่ Location ตามผลนับล่าสุด" closeOnBackdrop={false}
        footer={(
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, width: '100%' }}>
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirmOpen(false)}>ยกเลิก</button>
            <button type="button" className="btn btn-primary" disabled={busy || !reason.trim() || !ready.length} onClick={handleApply} data-testid="stock-count-sync-confirm">
              {busy ? 'กำลังปรับ...' : `ยืนยัน ${ready.length} lot`}
            </button>
          </div>
        )}>
        <div style={{ display: 'grid', gap: 14 }}>
          <div style={{ background: '#fffbeb', border: '1px solid #fcd34d', borderRadius: 10, padding: '12px 14px', fontSize: 13, color: '#78350f', display: 'grid', gap: 4 }}>
            <b>ผลที่จะเกิดขึ้น</b>
            <span>• จัดพาเลทของ {fmt(ready.length)} lot ให้ตรงกับผลนับล่าสุด</span>
            <span>• "{UNLOCATED}" เพิ่ม {fmt(summary.toUnlocated)} กล่อง (นับไม่พบ) และลด {fmt(summary.fromUnlocated)} กล่อง (นับเจอในแถว)</span>
            <span>• ยอดคงเหลือของ lot, ใบเบิก และบิล ไม่เปลี่ยน · ย้อนได้จากประวัติ</span>
          </div>
          <label className="form-field" style={{ margin: 0 }}>
            <span>เหตุผล <span style={{ color: '#b91c1c' }}>*</span></span>
            <textarea className="form-control" rows={3} value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder="เช่น ใส่ Location ตามผลนับ CNT-20261203-0002" data-testid="stock-count-sync-reason" />
          </label>
        </div>
      </Modal>
    </div>
  );
}
