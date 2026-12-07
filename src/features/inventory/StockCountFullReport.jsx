import { useEffect, useMemo, useState } from 'react';
import { LoadingState } from '../../components/ui/LoadingState.jsx';
import { LOCATION_COUNT_OUTCOME_LABELS, cleanLocationCountNote, getLocationCountFullReport, locationCountOutcome } from '../../services/locationCountService.js';
import { downloadExcelRows } from '../../utils/excelFileUtils.js';
import { formatFixed2, round2 } from '../../utils/numberFormat.js';
import { buildPalletCode } from '../../utils/locationCodeUtils.js';
import { zoneNamesForLocationText } from '../../utils/locationGroupUtils.js';

// Whole-warehouse view of one count: every pallet on a location, every lot
// with stock not yet on a pallet, and every counted line -- each marked
// counted or not. Rows not counted yet show today's stock.

const KIND_LABELS = { PALLET: 'มี Location', UNLOCATED: 'ยังไม่ระบุ Location', FOUND_ELSEWHERE: 'มีในระบบ · Location ไม่ตรง', UNEXPECTED: 'ไม่มีในระบบ' };
const FILTERS = [
  ['all', 'ทั้งหมด'],
  ['not_counted', 'ยังไม่นับ'],
  ['counted', 'นับแล้ว'],
  ['variance', 'นับแล้วไม่ตรง'],
  ['unlocated', 'ยังไม่ระบุ Location'],
];
const PAGE = 300;

export const FULL_REPORT_HEADERS = [
  'ประเภท', 'สถานะ', 'Location', 'พาเลท', 'Zone', 'ลูกค้า', 'รหัสสินค้า', 'ชื่อสินค้า', 'LOT', 'รหัสติดตาม',
  'ในระบบ (กล่อง)', 'นับได้ (กล่อง)', 'ต่าง (กล่อง)', 'ในระบบ (กก.)', 'นับได้ (กก.)', 'ต่าง (กก.)',
  'ผล', 'พบที่', 'หมายเหตุ', 'ผู้นับ', 'เวลานับ',
];

const num = (v) => Number(v ?? 0);
const isCounted = (r) => r.status === 'COUNTED';

export function filterReportRows(rows, filter, query) {
  const q = String(query ?? '').trim().toUpperCase();
  return rows.filter((r) => {
    if (filter === 'not_counted' && isCounted(r)) return false;
    if (filter === 'counted' && !isCounted(r)) return false;
    if (filter === 'variance' && !(isCounted(r) && r.result !== 'MATCH')) return false;
    if (filter === 'unlocated' && r.kind !== 'UNLOCATED') return false;
    if (!q) return true;
    return [r.tracking_code, r.product_name, r.customer_product_code, r.lot_no, r.location_code, r.customer_name]
      .some((v) => String(v ?? '').toUpperCase().includes(q));
  });
}

export function summarizeReport(rows) {
  const sum = (list, key) => round2(list.reduce((s, r) => s + num(r[key]), 0));
  const counted = rows.filter(isCounted);
  const notCounted = rows.filter((r) => !isCounted(r));
  const unlocated = rows.filter((r) => r.kind === 'UNLOCATED');
  return {
    total: rows.length,
    counted: counted.length,
    notCounted: notCounted.length,
    variance: counted.filter((r) => r.result !== 'MATCH').length,
    unlocated: unlocated.length,
    unlocatedCounted: unlocated.filter(isCounted).length,
    expectedBoxes: sum(rows, 'expected_boxes'),
    notCountedBoxes: sum(notCounted, 'expected_boxes'),
    unlocatedBoxes: sum(unlocated, 'expected_boxes'),
  };
}

function locationLabel(r) {
  if (r.kind === 'UNLOCATED') return 'ยังไม่ระบุ Location';
  return r.pallet_no != null && r.location_code ? buildPalletCode(r.location_code, r.pallet_no) : (r.location_code ?? '-');
}

function counterLabel(r) {
  if (!isCounted(r)) return '';
  if (r.counted_by_guest_id) return `${r.counted_by_name ?? 'ผู้ช่วย'} (ผู้ช่วย)`;
  return r.counted_by_email ?? r.counted_by_name ?? '';
}

function formatDateTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch { return iso; }
}

export function buildFullReportExportRows(rows, zoneGroups = []) {
  return rows.map((r) => ({
    'ประเภท': KIND_LABELS[r.kind] ?? r.kind,
    'สถานะ': isCounted(r) ? 'นับแล้ว' : 'ยังไม่นับ',
    'Location': r.kind === 'UNLOCATED' ? 'ยังไม่ระบุ Location' : (r.location_code ?? '-'),
    'พาเลท': r.kind !== 'UNLOCATED' && r.pallet_no != null ? locationLabel(r) : '',
    'Zone': r.location_code ? (zoneNamesForLocationText(zoneGroups, r.location_code) || '-') : '-',
    'ลูกค้า': r.customer_name ?? '-',
    'รหัสสินค้า': r.customer_product_code ?? '-',
    'ชื่อสินค้า': r.product_name ?? '-',
    'LOT': r.lot_no ?? '-',
    'รหัสติดตาม': r.tracking_code ?? '-',
    'ในระบบ (กล่อง)': num(r.expected_boxes),
    'นับได้ (กล่อง)': isCounted(r) ? num(r.counted_boxes) : '',
    'ต่าง (กล่อง)': isCounted(r) ? round2(num(r.counted_boxes) - num(r.expected_boxes)) : '',
    'ในระบบ (กก.)': num(r.expected_weight),
    'นับได้ (กก.)': isCounted(r) ? num(r.counted_weight) : '',
    'ต่าง (กก.)': isCounted(r) ? round2(num(r.counted_weight) - num(r.expected_weight)) : '',
    'ผล': isCounted(r) ? (LOCATION_COUNT_OUTCOME_LABELS[locationCountOutcome(r)] ?? r.result) : 'ยังไม่นับ',
    'พบที่': r.found_location_code ?? '',
    'หมายเหตุ': cleanLocationCountNote(r.note),
    'ผู้นับ': counterLabel(r),
    'เวลานับ': formatDateTime(r.counted_at),
  }));
}

export function StockCountFullReport({ session, query, zoneGroups }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');
  const [limit, setLimit] = useState(PAGE);

  useEffect(() => {
    let alive = true;
    setRows(null); setError('');
    getLocationCountFullReport(session.id).then(({ data, error: e }) => {
      if (!alive) return;
      if (e) { setError(e.message ?? 'โหลดรายงานไม่สำเร็จ'); setRows([]); return; }
      setRows(data);
    });
    return () => { alive = false; };
  }, [session.id]);

  const summary = useMemo(() => summarizeReport(rows ?? []), [rows]);
  const visible = useMemo(() => filterReportRows(rows ?? [], filter, query), [rows, filter, query]);

  if (rows === null) return <LoadingState />;

  return (
    <div data-testid="stock-count-full-report">
      {error && <div className="banner banner-danger" role="alert" style={{ marginBottom: 12 }}>{error}</div>}
      <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--tgd-muted-text)' }}>
        สต็อกทั้งคลังเทียบกับรอบนับนี้ — รายการที่ยังไม่นับแสดงยอดในระบบ ณ ตอนนี้ รวมสินค้าที่ยังไม่ระบุ Location
      </p>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
        {[
          ['รายการทั้งหมด', summary.total.toLocaleString()],
          ['นับแล้ว', summary.counted.toLocaleString(), '#059669'],
          ['ยังไม่นับ', `${summary.notCounted.toLocaleString()} (${summary.notCountedBoxes.toLocaleString()} กล่อง)`, '#d97706'],
          ['นับแล้วไม่ตรง', summary.variance.toLocaleString(), '#dc2626'],
          ['ยังไม่ระบุ Location', `${summary.unlocatedCounted}/${summary.unlocated} lot (${summary.unlocatedBoxes.toLocaleString()} กล่อง)`, '#7c3aed'],
          ['ยอดในระบบรวม (กล่อง)', summary.expectedBoxes.toLocaleString()],
        ].map(([label, value, color]) => (
          <div key={label} style={{ flex: '1 1 150px', background: 'var(--tgd-surface)', border: '1px solid var(--tgd-border)', borderTop: color ? `3px solid ${color}` : undefined, borderRadius: 10, padding: '10px 14px' }}>
            <div style={{ fontSize: 11, color: 'var(--tgd-muted-text)' }}>{label}</div>
            <div style={{ fontSize: 17, fontWeight: 700 }}>{value}</div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        {FILTERS.map(([key, label]) => (
          <button key={key} type="button" className={`btn btn-sm ${filter === key ? 'btn-primary' : 'btn-secondary'}`}
            onClick={() => { setFilter(key); setLimit(PAGE); }} data-testid={`full-report-filter-${key}`}>
            {label}
          </button>
        ))}
        <button type="button" className="btn btn-secondary btn-sm" style={{ marginLeft: 'auto' }} disabled={!rows.length} data-testid="full-report-export"
          onClick={() => downloadExcelRows(buildFullReportExportRows(visible, zoneGroups), FULL_REPORT_HEADERS, `stock-count-${session.count_no}-full.xlsx`, 'สต็อกทั้งหมด')}>
          Export Excel ({visible.length.toLocaleString()} รายการ)
        </button>
      </div>

      <div className="table-wrapper">
        <table className="data-table" style={{ fontSize: 13 }} data-testid="full-report-table">
          <thead>
            <tr>
              <th>สถานะ</th><th>Location / พาเลท</th><th>สินค้า</th><th>LOT / รหัสติดตาม</th><th>ลูกค้า</th>
              <th style={{ textAlign: 'right' }}>ในระบบ</th><th style={{ textAlign: 'right' }}>นับได้</th><th style={{ textAlign: 'right' }}>ต่าง</th>
              <th>ผล / ผู้นับ</th>
            </tr>
          </thead>
          <tbody>
            {visible.length ? visible.slice(0, limit).map((r, i) => {
              const counted = isCounted(r);
              const boxDiff = counted ? round2(num(r.counted_boxes) - num(r.expected_boxes)) : null;
              return (
                // eslint-disable-next-line react/no-array-index-key
                <tr key={`${r.kind}-${r.status}-${r.location_code}-${r.pallet_no}-${r.tracking_code}-${i}`}>
                  <td>
                    <span style={{ fontSize: 12, fontWeight: 700, color: counted ? '#059669' : '#d97706' }}>{counted ? 'นับแล้ว' : 'ยังไม่นับ'}</span>
                    {r.kind !== 'PALLET' && <div style={{ fontSize: 11, color: r.kind === 'UNLOCATED' ? '#7c3aed' : '#64748b' }}>{KIND_LABELS[r.kind]}</div>}
                  </td>
                  <td style={{ fontFamily: r.kind === 'UNLOCATED' ? undefined : 'monospace', fontWeight: 700 }}>
                    {locationLabel(r)}
                    {r.found_location_code && <div style={{ fontSize: 11, fontWeight: 400, color: 'var(--tgd-muted-text)' }}>พบที่ {r.found_location_code}</div>}
                  </td>
                  <td>
                    <div style={{ fontWeight: 600 }}>{r.product_name ?? '-'}</div>
                    <div style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>{r.customer_product_code ?? ''}</div>
                  </td>
                  <td>
                    <div>{r.lot_no ?? '-'}</div>
                    <div style={{ fontSize: 12, fontFamily: 'monospace', color: 'var(--tgd-muted-text)' }}>{r.tracking_code ?? ''}</div>
                  </td>
                  <td style={{ fontSize: 12 }}>{r.customer_name ?? '-'}</td>
                  <td style={{ textAlign: 'right' }}>{num(r.expected_boxes).toLocaleString()}<div style={{ fontSize: 11, color: 'var(--tgd-muted-text)' }}>{formatFixed2(r.expected_weight ?? 0)} กก.</div></td>
                  <td style={{ textAlign: 'right' }}>{counted ? num(r.counted_boxes).toLocaleString() : '-'}</td>
                  <td style={{ textAlign: 'right', fontWeight: 700, color: boxDiff < 0 ? '#dc2626' : boxDiff > 0 ? '#2563eb' : undefined }}>
                    {counted ? `${boxDiff > 0 ? '+' : ''}${boxDiff.toLocaleString()}` : ''}
                  </td>
                  <td>
                    {counted && <div style={{ fontWeight: 700 }}>{LOCATION_COUNT_OUTCOME_LABELS[locationCountOutcome(r)] ?? r.result}</div>}
                    <div style={{ fontSize: 11, color: 'var(--tgd-muted-text)' }}>{counterLabel(r)}{r.counted_at ? ` · ${formatDateTime(r.counted_at)}` : ''}</div>
                    {r.note && <div style={{ fontSize: 11 }}>{cleanLocationCountNote(r.note)}</div>}
                  </td>
                </tr>
              );
            }) : (
              <tr><td colSpan={9}>ไม่มีรายการ</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {visible.length > limit && (
        <button type="button" className="btn btn-secondary btn-sm" style={{ marginTop: 10 }} onClick={() => setLimit((n) => n + PAGE)}>
          แสดงเพิ่ม ({(visible.length - limit).toLocaleString()} รายการ) — Export Excel ได้ครบทุกรายการ
        </button>
      )}
    </div>
  );
}
