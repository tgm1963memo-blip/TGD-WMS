import { AlertTriangle, FileSpreadsheet, RefreshCw, Settings, Warehouse } from 'lucide-react';
import { exportLocationPalletExcel } from '../../utils/locationPalletExcelUtils.js';
import { IconLabel } from '../../components/ui/IconLabel.jsx';
import { Modal } from '../../components/ui/Modal.jsx';
import { useEffect, useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  getSectionsWithOccupancy,
  getPalletDetailsAtLocation,
  DEFAULT_ROW_CAPACITY,
  confirmAndResetLocations,
  LOCATION_RESET_ROLES,
} from '../../services/warehouseLayoutService.js';
import { useUserRole } from '../auth/UserRoleProvider.jsx';
import { supabase } from '../../services/supabaseClient.js';
import { parseLocationCode, formatRowLabel, isAisleSide } from '../../utils/locationCodeUtils.js';
import { UnlocatedStockCard } from './UnlocatedStockCard.jsx';
import { findLocationGroup, rowDisplayLabel, zoneColor } from '../../utils/locationGroupUtils.js';

function formatQty(n) {
  return Number(n || 0).toLocaleString('th-TH', { maximumFractionDigits: 2 });
}

// Room kg, with ≈ when part of it is boxes × kg per box.
function formatRoomWeight(sec) {
  return `${sec?.weightEstimated ? '≈' : ''}${formatQty(sec?.weight)}`;
}

// Rows inside a zone get the zone's colour as a left edge and tint, and the
// zone name in their tooltip.
function zoneEdgeStyle(group) {
  if (!group) return {};
  const c = zoneColor(group.color);
  return { boxShadow: `inset 4px 0 0 ${c.fg}` };
}

// With a zone focused, rows outside it fade so the zone stands out.
function isDimmed(group, focusGroup) {
  return Boolean(focusGroup) && group?.id !== focusGroup.id;
}

// Per-zone usage under the map: pallets used / capacity of the rows in it.
function ZoneSummary({ section, focusId = null, onFocus = null }) {
  const groups = section.groups ?? [];
  if (!groups.length) return null;
  const totals = groups.map((g) => {
    let used = 0;
    let capacity = 0;
    for (const loc of section.locations ?? []) {
      if (findLocationGroup([g], parseLocationCode(loc.location_code))) {
        used += loc.usedCount || 0;
        capacity += loc.capacity || 0;
      }
    }
    return { g, used, capacity, pct: capacity > 0 ? Math.round((used / capacity) * 100) : 0 };
  });
  return (
    <div data-testid="zone-summary" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 10, padding: '0 12px 12px' }}>
      {totals.map(({ g, used, capacity, pct }) => {
        const c = zoneColor(g.color);
        return (
          <button
            key={g.id ?? g.name}
            type="button"
            aria-pressed={focusId === g.id}
            title={focusId === g.id ? 'กดอีกครั้งเพื่อแสดงทุกแถว' : 'กดเพื่อเน้นเฉพาะแถวใน Zone นี้'}
            onClick={() => onFocus?.(focusId === g.id ? null : g.id)}
            data-testid={`zone-summary-${g.id}`}
            style={{
              textAlign: 'left', font: 'inherit', cursor: 'pointer', borderRadius: 10, padding: '10px 12px',
              border: focusId === g.id ? `2px solid ${c.fg}` : '1px solid var(--color-border-subtle)',
              background: focusId === g.id ? c.bg : 'var(--color-surface)', boxShadow: `inset 4px 0 0 ${c.fg}`,
            }}
          >
            <div style={{ fontSize: 13, fontWeight: 700, color: c.fg, overflowWrap: 'anywhere' }}>{g.name}</div>
            <div style={{ height: 6, borderRadius: 4, background: 'var(--color-border-subtle)', overflow: 'hidden', margin: '6px 0 4px' }}>
              <div style={{ width: `${Math.min(100, pct)}%`, height: '100%', background: c.fg }} />
            </div>
            <div style={{ fontSize: 12, color: 'var(--color-text-muted)', fontVariantNumeric: 'tabular-nums' }}>{used} / {capacity} pallet · {pct}%</div>
          </button>
        );
      })}
    </div>
  );
}

// Aisle slots (side A) are temporary overflow spots in the forklift aisle,
// so they get their own amber, dashed look on both views.
const AISLE_BORDER = '#d08a2c';
const AISLE_TEXT = '#9a5a00';

// Fill tones (redesign 2026-11): frost = has room, gold → amber → red as a
// row/section fills up. Status words/icons still carry the meaning.
function pctColor(pct) {
  if (pct >= 80) return 'var(--color-danger)';
  if (pct >= 60) return 'var(--color-warning)';
  if (pct >= 40) return '#b8941f';
  return 'var(--color-frost)';
}

function CircularProgress({ pct, size = 120, strokeWidth = 10, color = '#d4af37' }) {
  const r = (size - strokeWidth) / 2;
  const circ = 2 * Math.PI * r;
  const dashOffset = circ - (pct / 100) * circ;
  return (
    <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(255,255,255,0.15)" strokeWidth={strokeWidth} />
      <circle
        cx={size / 2} cy={size / 2} r={r} fill="none"
        stroke={color} strokeWidth={strokeWidth}
        strokeDasharray={circ} strokeDashoffset={dashOffset}
        strokeLinecap="round"
        style={{ transition: 'stroke-dashoffset 0.6s ease' }}
      />
    </svg>
  );
}

// Each location is now one full ROW (see locationCodeUtils.js -- level/bay
// no longer exist as a separate identity, a row just holds several pallets
// loosely). Rendered as a 1-dimensional list per side instead of the old
// 2D grid of level×bay dots, with a fill bar + "used/capacity" count
// instead of a plain on/off occupied dot.
function RowBar({ location, onClick, group = null, dimmed = false }) {
  const capacity = location.capacity || 0;
  const used = location.usedCount || 0;
  // Capacity is advisory (see tgd_add_deposit_line_location_allocation's
  // pallet_over_capacity warning) -- staff can keep adding pallets past it,
  // so this can legitimately go above 100% and needs its own distinct color/
  // marker instead of just clamping to the same "full" red as an exactly-at-
  // capacity row. Also flag a row over the warehouse's real standard of 16
  // even when its own capacity field was raised to match a pre-existing
  // historical count (e.g. 23, 17) -- that backfill made `used > capacity`
  // stop firing for those rows, but they're still over the normal rule.
  const overCapacity = (capacity > 0 && used > capacity) || used > DEFAULT_ROW_CAPACITY;
  const pct = capacity > 0 ? Math.min(100, (used / capacity) * 100) : 0;
  const color = overCapacity ? 'var(--color-danger)' : pctColor(pct);
  const parsed = parseLocationCode(location.location_code);
  const isAisle = isAisleSide(parsed?.side);
  const restBackground = overCapacity ? 'var(--color-danger-soft)' : (isAisle ? 'var(--color-warning-soft)' : 'var(--color-surface)');

  return (
    <div
      onClick={() => onClick?.(location.id, location.location_code)}
      title={`${location.location_code}${group ? ` · ${group.name}` : ''}${overCapacity ? ` — เกินความจุที่ตั้งไว้ (${used}/${capacity})` : ''}`}
      style={{
        ...zoneEdgeStyle(group),
        opacity: dimmed ? 0.3 : 1,
        display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px',
        borderRadius: 8, cursor: 'pointer',
        border: overCapacity ? '1px solid #fca5a5' : (isAisle ? `1px dashed ${AISLE_BORDER}` : '1px solid var(--color-border-subtle)'),
        background: restBackground, transition: 'background 0.15s',
      }}
      onMouseEnter={(e) => { e.currentTarget.style.background = overCapacity ? 'var(--color-danger-tint)' : 'var(--color-surface-muted)'; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = restBackground; }}
    >
      <span style={{ fontSize: 12, fontWeight: 700, color: isAisle ? AISLE_TEXT : (parsed?.row === 0 ? '#b9660a' : 'var(--color-text-muted)'), width: 72, flexShrink: 0 }}>
        {parsed ? rowDisplayLabel(location) : '-'}
      </span>
      <div style={{ flex: 1, height: 8, background: 'var(--color-border-subtle)', borderRadius: 4, overflow: 'hidden' }}>
        <div style={{ height: '100%', width: `${pct}%`, background: color, borderRadius: 4, transition: 'width 0.3s' }} />
      </div>
      <span style={{ fontSize: 12, fontWeight: 700, color, width: overCapacity ? 68 : 48, textAlign: 'right', flexShrink: 0 }}>
        {used}/{capacity}{overCapacity ? <AlertTriangle size={12} role="img" aria-label="เกินความจุ" style={{ verticalAlign: '-1px', marginLeft: 3 }} /> : null}
      </span>
    </div>
  );
}

function SectionGrid({ section, onLocClick, focusGroup = null }) {
  const { locations } = section;

  const bySide = useMemo(() => {
    const map = { L: [], R: [], A: [] };
    for (const loc of locations || []) {
      const parsed = parseLocationCode(loc?.location_code);
      if (parsed && map[parsed.side]) map[parsed.side].push({ loc, row: parsed.row });
    }
    map.L.sort((a, b) => a.row - b.row);
    map.R.sort((a, b) => a.row - b.row);
    map.A.sort((a, b) => a.row - b.row);
    return map;
  }, [locations]);

  if (!locations?.length) {
    return <div style={{ textAlign: 'center', padding: 24, color: 'var(--color-text-subtle)', fontSize: 13 }}>Section นี้ยังไม่มี Location</div>;
  }

  const groups = [
    { side: 'L', title: 'ฝั่งซ้าย (L)', color: 'var(--color-text-subtle)' },
    { side: 'A', title: 'ทางเดิน (A) · วางชั่วคราว', color: AISLE_TEXT },
    { side: 'R', title: 'ฝั่งขวา (R)', color: 'var(--color-text-subtle)' },
  ].filter((g) => bySide[g.side].length > 0);

  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${groups.length || 1}, minmax(0, 1fr))`, gap: 20, padding: 16 }}>
      {groups.map((g) => (
        <div key={g.side} data-testid={`list-side-${g.side}`}>
          <div style={{ fontSize: 12, fontWeight: 700, color: g.color, marginBottom: 8 }}>{g.title}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {bySide[g.side].map(({ loc }) => (
              <RowBar
                key={loc.id} location={loc} onClick={onLocClick}
                group={findLocationGroup(section.groups, parseLocationCode(loc.location_code))}
                dimmed={isDimmed(findLocationGroup(section.groups, parseLocationCode(loc.location_code)), focusGroup)}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

// "มุมมองเสมือนจริง": the room drawn the way it physically sits -- the
// highest row against the back wall at the top, counting down to row 1,
// then the "รอจ่าย" staging row (row 0) by the door at the bottom. L and R
// face each other across the forklift aisle, and each row is one small cell
// per pallet slot (filled by count), so an over-capacity row shows extra red
// cells past its configured capacity.
function PalletCells({ capacity, used, color }) {
  const slots = Math.max(capacity, used);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(${slots || 1}, minmax(0, 1fr))`, gap: 3, flex: 1, minWidth: 0 }}>
      {Array.from({ length: slots }, (_, i) => {
        const filled = i < used;
        const over = i >= capacity;
        const fill = !filled ? 'var(--color-border)' : (over ? 'var(--color-danger)' : color);
        return (
          <div
            key={i}
            style={{
              height: 14, borderRadius: 3, background: fill,
              border: `1px solid ${filled ? fill : 'var(--color-border-strong)'}`,
              outline: over ? '1px dashed var(--color-danger)' : 'none', outlineOffset: 1,
            }}
          />
        );
      })}
    </div>
  );
}

function VirtualRow({ location, onClick, group = null, dimmed = false }) {
  if (!location) {
    return <div style={{ height: 26 }} aria-hidden="true" />;
  }
  const capacity = location.capacity || 0;
  const used = location.usedCount || 0;
  const overCapacity = (capacity > 0 && used > capacity) || used > DEFAULT_ROW_CAPACITY;
  const pct = capacity > 0 ? Math.min(100, (used / capacity) * 100) : 0;
  const color = overCapacity ? 'var(--color-danger)' : pctColor(pct);
  const parsed = parseLocationCode(location.location_code);
  const isAisle = isAisleSide(parsed?.side);
  const isStaging = !isAisle && parsed?.row === 0;
  const customName = String(location.display_name ?? '').trim();
  const label = !parsed ? '-' : (customName || (isAisle ? `A-${parsed.row}` : formatRowLabel(parsed.row)));
  const restBorder = overCapacity ? '#fca5a5' : (isStaging ? '#fcd34d' : (isAisle ? AISLE_BORDER : 'var(--color-border-subtle)'));
  const restBackground = overCapacity
    ? 'var(--color-danger-soft)'
    : ((isStaging || isAisle) ? 'var(--color-warning-soft)' : (used > 0 ? 'var(--color-surface-muted)' : 'var(--color-surface)'));

  return (
    <button
      type="button"
      onClick={() => onClick?.(location.id, location.location_code)}
      title={overCapacity ? `${location.location_code} — เกินความจุที่ตั้งไว้ (${used}/${capacity})` : location.location_code}
      aria-label={`${location.location_code} ${label} ใช้ ${used} จาก ${capacity} pallet`}
      data-testid={isAisle ? 'virtual-aisle-row' : 'virtual-row'}
      data-zone={group?.name ?? undefined}
      data-dimmed={dimmed ? 'true' : undefined}
      style={{
        ...zoneEdgeStyle(group),
        opacity: dimmed ? 0.3 : 1,
        display: 'flex', alignItems: 'center', gap: isAisle ? 6 : 10, height: 26, padding: '0 8px', width: '100%',
        border: `1px ${isAisle && !overCapacity ? 'dashed' : 'solid'} ${restBorder}`, borderRadius: 6,
        background: restBackground,
        cursor: 'pointer', font: 'inherit', textAlign: 'left', boxSizing: 'border-box',
      }}
    >
      <span style={{ width: isAisle ? 38 : 56, flexShrink: 0, fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: isAisle ? AISLE_TEXT : (isStaging ? '#b9660a' : (group ? zoneColor(group.color).fg : 'var(--color-text-secondary)')) }}>{label}</span>
      <PalletCells capacity={capacity} used={used} color={color} />
      <span style={{ width: isAisle ? 34 : 52, flexShrink: 0, textAlign: 'right', fontSize: 12, fontWeight: 700, color: used > 0 ? color : 'var(--color-text-subtle)' }}>
        {used}/{capacity}{overCapacity ? <AlertTriangle size={12} role="img" aria-label="เกินความจุ" style={{ verticalAlign: '-1px', marginLeft: 3 }} /> : null}
      </span>
    </button>
  );
}

function VirtualSectionGrid({ section, onLocClick, focusGroup = null }) {
  const { locations } = section;

  const rows = useMemo(() => {
    const bySideRow = { L: new Map(), R: new Map(), A: new Map() };
    for (const loc of locations || []) {
      const parsed = parseLocationCode(loc?.location_code);
      if (parsed && bySideRow[parsed.side]) bySideRow[parsed.side].set(parsed.row, loc);
    }
    // Descending: highest row at the back wall (top) ... row 1, then row 0
    // (รอจ่าย) last, by the door. Aisle slot N sits level with row N.
    const rowNumbers = Array.from(new Set([...bySideRow.L.keys(), ...bySideRow.R.keys(), ...bySideRow.A.keys()])).sort((a, b) => b - a);
    return {
      hasL: bySideRow.L.size > 0,
      hasR: bySideRow.R.size > 0,
      hasA: bySideRow.A.size > 0,
      list: rowNumbers.map((row) => ({
        row,
        left: bySideRow.L.get(row) ?? null,
        right: bySideRow.R.get(row) ?? null,
        aisle: bySideRow.A.get(row) ?? null,
      })),
    };
  }, [locations]);

  if (!locations?.length) {
    return <div style={{ textAlign: 'center', padding: 24, color: 'var(--color-text-subtle)', fontSize: 13 }}>Section นี้ยังไม่มี Location</div>;
  }

  const sideColumn = (side) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-text-muted)', padding: '0 4px 2px' }}>{side === 'L' ? 'ฝั่งซ้าย (L)' : 'ฝั่งขวา (R)'}</div>
      {rows.list.map(({ row, left, right }) => (
        <VirtualRow key={`${side}-${row}`} location={side === 'L' ? left : right} onClick={onLocClick} group={findLocationGroup(section.groups, { side, row })} dimmed={isDimmed(findLocationGroup(section.groups, { side, row }), focusGroup)} />
      ))}
    </div>
  );

  const columns = [rows.hasL ? 'minmax(0, 1fr)' : null, rows.hasA ? '170px' : '90px', rows.hasR ? 'minmax(0, 1fr)' : null].filter(Boolean).join(' ');

  // With aisle slots configured, the aisle column holds one real, clickable
  // slot per row; otherwise it stays the plain decorative strip.
  const aisleColumn = rows.hasA ? (
    <div data-testid="virtual-aisle-column" style={{
      display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, padding: '0 10px',
      borderLeft: '2px dashed var(--color-border-strong)', borderRight: '2px dashed var(--color-border-strong)', background: 'var(--color-surface-sunken)',
    }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: AISLE_TEXT, padding: '0 0 2px', textAlign: 'center' }}>ทางเดิน (A)</div>
      {rows.list.map(({ row, aisle }) => (
        <VirtualRow key={`A-${row}`} location={aisle} onClick={onLocClick} group={findLocationGroup(section.groups, { side: 'A', row })} dimmed={isDimmed(findLocationGroup(section.groups, { side: 'A', row }), focusGroup)} />
      ))}
    </div>
  ) : (
    <div style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10,
      margin: '22px 12px 0', borderLeft: '2px dashed var(--color-border-strong)', borderRight: '2px dashed var(--color-border-strong)', background: 'var(--color-surface-sunken)',
    }}>
      <span style={{ writingMode: 'vertical-rl', fontSize: 13, fontWeight: 600, color: 'var(--color-text-muted)', letterSpacing: '0.1em' }}>
        ทางเดินรถโฟล์คลิฟท์
      </span>
    </div>
  );

  return (
    <div data-testid="virtual-section-grid" style={{ padding: 12 }}>
      <div style={{ textAlign: 'center', padding: '6px 0', borderBottom: '3px solid var(--color-text-subtle)', fontSize: 12, fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: 10 }}>
        ผนังด้านในสุดของห้อง
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: columns, gap: 0 }}>
        {rows.hasL ? sideColumn('L') : null}
        {aisleColumn}
        {rows.hasR ? sideColumn('R') : null}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 220px minmax(0, 1fr)', alignItems: 'end', marginTop: 8 }}>
        <div style={{ borderTop: '3px solid var(--color-text-subtle)' }} />
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
          <div style={{ width: '100%', height: 8, border: '3px solid var(--tgd-sidebar-bg)', borderTop: 'none', borderRadius: '0 0 8px 8px', boxSizing: 'border-box' }} />
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--color-text)' }}>▲ ประตูห้อง / ทางเข้า-ออก</span>
        </div>
        <div style={{ borderTop: '3px solid var(--color-text-subtle)' }} />
      </div>
      <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginTop: 10 }}>
        แต่ละช่องเล็ก = 1 pallet · ช่องสีแดงขอบประ = pallet ที่เกินความจุ{rows.hasA ? ' · ช่องสีส้มในทางเดิน = วางชั่วคราว' : ''} · คลิกแถวเพื่อดูรายละเอียด pallet
      </div>
    </div>
  );
}

const VIEW_MODE_STORAGE_KEY = 'tgd.warehouseLayout.viewMode';

function readStoredViewMode() {
  try {
    return window.localStorage.getItem(VIEW_MODE_STORAGE_KEY) === 'virtual' ? 'virtual' : 'list';
  } catch {
    return 'list';
  }
}

export function WarehouseLayoutWidget() {
  const navigate = useNavigate();
  const { role: userRole } = useUserRole();
  const canResetLocations = LOCATION_RESET_ROLES.includes(userRole);
  const [resetting, setResetting] = useState(false);
  const [resetMsg, setResetMsg] = useState(null);
  const [sections, setSections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isEstimate, setIsEstimate] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [focusZoneId, setFocusZoneId] = useState(null);
  // A zone belongs to one room; switching rooms clears the focus.
  useEffect(() => { setFocusZoneId(null); }, [selectedId]);
  const [refreshKey, setRefreshKey] = useState(0);
  const [viewMode, setViewMode] = useState(readStoredViewMode);

  function changeViewMode(mode) {
    setViewMode(mode);
    try { window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode); } catch { /* per-viewer convenience only */ }
  }

  const [stockModal, setStockModal] = useState(null); // { locId, locCode }
  const [palletCapacity, setPalletCapacity] = useState(0);
  const [pallets, setPallets] = useState([]);
  const [stockLoading, setStockLoading] = useState(false);

  useEffect(() => {
    // Realtime, the 30 s poll and resets can overlap. Only the newest request
    // may update the map, so an older reply can't undo a newer one.
    let current = true;
    setLoading(true);
    getSectionsWithOccupancy()
      .catch((error) => ({ data: [], error, isEstimate: false }))
      .then(({ data, error, isEstimate: estimated }) => {
        if (!current) return;
        setLoadError(error ?? null);
        // One failed read keeps the last good map instead of blanking it.
        if (!error) {
          setSections(data ?? []);
          setIsEstimate(Boolean(estimated));
          if (data?.length) setSelectedId((prev) => prev ?? data[0].id);
        }
        setLoading(false);
      });
    return () => { current = false; };
  }, [refreshKey]);

  useEffect(() => {
    if (!supabase) return;
    const channel = supabase
      .channel('warehouse-map-stock-changes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tgd_stock_balances' }, () => {
        setRefreshKey((k) => k + 1);
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, []);

  // Polling fallback — refreshes map every 30 s even when Supabase Realtime is not enabled
  useEffect(() => {
    const interval = setInterval(() => setRefreshKey((k) => k + 1), 30000);
    return () => clearInterval(interval);
  }, []);

  async function handleResetLocation() {
    if (!stockModal) return;
    setResetting(true);
    setResetMsg(null);
    const result = await confirmAndResetLocations([stockModal.locId], stockModal.locCode);
    setResetting(false);
    if (result.error) { setResetMsg({ type: 'error', text: result.error.message ?? 'Reset ไม่สำเร็จ' }); return; }
    if (result.cancelled) return;
    const { cleared = 0, skipped_picked: skipped = 0 } = result.data ?? {};
    setResetMsg({ type: 'ok', text: `ล้าง ${cleared} pallet แล้ว${skipped ? ` (ข้าม ${skipped} pallet ที่ถูกหยิบเบิกแล้ว)` : ''}` });
    handleLocClick(stockModal.locId, stockModal.locCode, { keepMsg: true });
    setRefreshKey((k) => k + 1);
  }

  function handleLocClick(locId, locCode, { keepMsg = false } = {}) {
    if (!keepMsg) setResetMsg(null);
    setStockModal({ locId, locCode });
    setPallets([]);
    setPalletCapacity(0);
    setStockLoading(true);
    getPalletDetailsAtLocation(locId).then(({ data }) => {
      setPalletCapacity(data?.capacity ?? 0);
      setPallets(data?.pallets ?? []);
      setStockLoading(false);
    });
  }

  const selected = sections.find((s) => s.id === selectedId) ?? sections[0];

  // Flattened across every section (not just the currently selected tab) so
  // a manager sees it the moment the dashboard loads, regardless of which
  // section they land on -- capacity is advisory (non-blocking warning at
  // save time), so this is the one place that surfaces every row currently
  // over its own configured capacity in one glance.
  const overCapacityLocations = useMemo(() => {
    const result = [];
    for (const sec of sections) {
      for (const loc of sec.locations ?? []) {
        const used = loc.usedCount ?? 0;
        // Same rule as RowBar's overCapacity: over the row's own configured
        // capacity, OR over the warehouse's real standard of 16 even when
        // capacity was raised to match a pre-existing historical count.
        if ((loc.capacity > 0 && used > loc.capacity) || used > DEFAULT_ROW_CAPACITY) {
          result.push({ sectionId: sec.id, id: loc.id, code: loc.location_code, used, capacity: loc.capacity });
        }
      }
    }
    return result;
  }, [sections]);

  // Rendered pallet-detail rows for the stock modal -- the union of every
  // slot 1..capacity PLUS any pallet number actually in use, even past
  // capacity. Free-text pallet entry (see HandheldPage.jsx/
  // CustomerDepositDetailModal.jsx) lets staff save a pallet number beyond a
  // row's capacity as a non-blocking warning, so real active stock can sit
  // on a slot number the old Array.from({length: capacity}) loop below would
  // never reach -- it silently vanished from this modal while still fully
  // counted in the "used" total above it. Confirmed live: 42-R-01 (capacity
  // 12) had active stock on pallets 13-16.
  const modalSlotNumbers = useMemo(() => {
    const activeNos = pallets.map((p) => p.palletNo);
    return Array.from(new Set([
      ...Array.from({ length: palletCapacity }, (_, i) => i + 1),
      ...activeNos,
    ])).sort((a, b) => a - b);
  }, [pallets, palletCapacity]);

  // Totals for the stock modal's footer and header line.
  const modalTotals = useMemo(() => ({
    boxes: pallets.reduce((sum, p) => sum + (Number(p.remainingBoxes) || 0), 0),
    weight: Math.round(pallets.reduce((sum, p) => sum + (Number(p.remainingWeight ?? p.weight) || 0), 0) * 100) / 100,
    hasEstimate: pallets.some((p) => p.weightEstimated),
    hasUnknownWeight: pallets.some((p) => (p.remainingWeight ?? p.weight) == null),
  }), [pallets]);

  if (loading && sections.length === 0 && !loadError) {
    return (
      <div style={{ padding: 40, textAlign: 'center', color: 'var(--color-text-subtle)' }}>กำลังโหลดผังคลัง...</div>
    );
  }

  if (sections.length === 0 && loadError) {
    return (
      <div className="banner banner-danger" role="alert" data-testid="layout-load-error" style={{ margin: 20 }}>
        {loadError.message ?? String(loadError)}
      </div>
    );
  }

  if (sections.length === 0) {
    return (
      <div style={{ padding: 40, textAlign: 'center', color: 'var(--color-text-subtle)' }}>
        <div style={{ fontSize: 40, marginBottom: 12 }}><Warehouse size={40} aria-hidden="true" /></div>
        <div style={{ fontWeight: 600, fontSize: 15, color: 'var(--color-text-secondary)', marginBottom: 8 }}>
          ยังไม่มีการตั้งค่าผังคลัง
        </div>
        <div style={{ fontSize: 13, marginBottom: 18 }}>กำหนด Section และ Location ก่อนเพื่อแสดงผัง</div>
        <button
          type="button"
          onClick={() => navigate('/admin/warehouse-locations')}
          style={{ padding: '10px 20px', borderRadius: 10, background: 'var(--tgd-sidebar-bg)', color: '#fff', border: 'none', cursor: 'pointer', fontWeight: 700 }}
        >
          ตั้งค่า Location คลัง
        </button>
      </div>
    );
  }

  if (!selected) return null;

  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 300px', gap: 0, minHeight: 500 }}>

      {/* Left: grid + section list */}
      <div style={{ padding: '20px' }}>
        {loadError && (
          <div className="banner banner-warning" role="status" data-testid="layout-stale-notice" style={{ marginBottom: 14 }}>
            โหลดข้อมูลล่าสุดไม่สำเร็จ ผังนี้เป็นข้อมูลครั้งก่อน
          </div>
        )}
        {isEstimate && (
          <div className="banner banner-warning" role="status" data-testid="pallet-estimate-notice" style={{ marginBottom: 14 }}>
            ตัวเลขนี้เป็นค่าประมาณ อาจสูงกว่าจริง เพราะอ่านยอดเบิกไม่ครบ ลองโหลดหน้าใหม่อีกครั้ง
          </div>
        )}
        {/* Over-capacity notification -- capacity is advisory only, so this
            is the one place staff see every row that's currently past its
            own configured limit, across every section, at a glance. */}
        {overCapacityLocations.length > 0 && (
          <div style={{
            display: 'flex', alignItems: 'flex-start', gap: 10,
            background: 'var(--color-warning-tint)', border: '1px solid var(--color-warning-tint-border)', borderRadius: 10,
            padding: '10px 14px', marginBottom: 14, fontSize: 13, color: 'var(--color-warning-tint-text)',
          }}>
            <span style={{ fontSize: 16, lineHeight: 1, display: 'flex' }}><AlertTriangle size={16} aria-hidden="true" /></span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>
                พบ {overCapacityLocations.length} แถวที่มี pallet เกินความจุที่ตั้งไว้
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {overCapacityLocations.map((loc) => (
                  <button
                    key={loc.id}
                    type="button"
                    onClick={() => { setSelectedId(loc.sectionId); handleLocClick(loc.id, loc.code); }}
                    style={{
                      border: '1px solid var(--color-warning-tint-border)', background: 'var(--color-surface)', borderRadius: 6,
                      padding: '3px 8px', fontSize: 12, fontWeight: 600, color: 'var(--color-warning-tint-text)', cursor: 'pointer',
                    }}
                  >
                    {loc.code} ({loc.used}/{loc.capacity})
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Section tabs */}
        <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 16 }}>
          {sections.map((sec) => (
            <button
              key={sec.id}
              type="button"
              onClick={() => setSelectedId(sec.id)}
              style={{
                padding: '6px 14px',
                border: sec.id === selected.id ? '1px solid var(--tgd-sidebar-bg)' : '1px solid var(--color-border)',
                borderRadius: 20,
                background: sec.id === selected.id ? 'var(--tgd-sidebar-bg)' : 'var(--color-surface)',
                color: sec.id === selected.id ? '#fff' : 'var(--color-text-body)',
                cursor: 'pointer', fontSize: 13, fontWeight: sec.id === selected.id ? 700 : 400,
                transition: 'all 0.15s',
              }}
            >
              {sec.name}
            </button>
          ))}
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center' }}>
            <div role="group" aria-label="เลือกมุมมองแผนผัง" style={{ display: 'flex', padding: 3, background: 'var(--color-border)', borderRadius: 20, gap: 2 }}>
              {[
                { mode: 'list', label: 'มุมมองรายการ' },
                { mode: 'virtual', label: 'มุมมองเสมือนจริง' },
              ].map(({ mode, label }) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={viewMode === mode}
                  data-testid={`layout-view-${mode}`}
                  onClick={() => changeViewMode(mode)}
                  style={{
                    padding: '4px 12px', border: 'none', borderRadius: 16, cursor: 'pointer', fontSize: 12,
                    background: viewMode === mode ? 'var(--color-surface)' : 'transparent',
                    color: viewMode === mode ? 'var(--color-text)' : 'var(--color-text-secondary)',
                    fontWeight: viewMode === mode ? 700 : 500,
                    boxShadow: viewMode === mode ? '0 1px 2px rgba(15,23,42,0.12)' : 'none',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setRefreshKey((k) => k + 1)}
              disabled={loading}
              style={{
                padding: '6px 12px', border: '2px solid var(--color-border-subtle)', borderRadius: 20,
                background: 'var(--color-surface)', cursor: loading ? 'not-allowed' : 'pointer', fontSize: 12, color: 'var(--color-text-muted)',
              }}
              title="รีเฟรชผังคลัง"
            >
              {loading ? <IconLabel icon={RefreshCw} size={14} gap={4}>กำลังโหลด...</IconLabel> : <IconLabel icon={RefreshCw} size={14} gap={4}>รีเฟรช</IconLabel>}
            </button>
            <button
              type="button"
              onClick={() => navigate('/admin/warehouse-locations')}
              style={{
                padding: '6px 12px', border: '2px solid var(--color-border-subtle)', borderRadius: 20,
                background: 'var(--color-surface)', cursor: 'pointer', fontSize: 12, color: 'var(--color-text-muted)',
              }}
            >
              <IconLabel icon={Settings} size={14} gap={4}>ตั้งค่า Location</IconLabel>
            </button>
          </div>
        </div>

        {/* Date + legend */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 14, flexWrap: 'wrap', minWidth: 0 }}>
            <span style={{ fontWeight: 700, fontSize: 18, color: 'var(--color-text-strong)' }}>{selected.name}</span>
            <span data-testid="section-stock-totals" style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', fontSize: 13, color: 'var(--color-text-muted)', fontVariantNumeric: 'tabular-nums' }}>
              <span><strong style={{ color: 'var(--color-text-strong)' }}>{formatQty(selected.boxes)}</strong> กล่อง</span>
              <span><strong style={{ color: 'var(--color-text-strong)' }}>{formatRoomWeight(selected)}</strong> กก.</span>
              <span title={`${selected.used} จาก ${selected.totalCapacity} pallet`}>
                ใช้พื้นที่ <strong style={{ color: pctColor(selected.usedPct) }}>{selected.usedPct}%</strong> ({selected.used}/{selected.totalCapacity} pallet)
              </span>
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <span style={{ fontSize: 12, color: 'var(--color-text-subtle)' }}>
              {new Date().toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' })}
            </span>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--color-text-muted)' }}>
                <span style={{ width: 10, height: 10, borderRadius: '50%', background: 'var(--color-border-strong)', display: 'inline-block' }} />
                ว่าง
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, color: 'var(--color-text-muted)' }}>
                <span style={{ width: 10, height: 10, borderRadius: '50%', background: 'var(--color-frost)', display: 'inline-block' }} />
                มีสินค้า
              </span>
            </div>
          </div>
        </div>

        {/* Grid */}
        <div style={{ background: 'var(--color-bg)', borderRadius: 12, padding: 14, border: '1px solid var(--color-border-subtle)', marginBottom: 20 }}>
          {selected.total > 0 ? (
            <>
              {viewMode === 'virtual'
                ? <VirtualSectionGrid section={selected} onLocClick={handleLocClick} focusGroup={(selected.groups ?? []).find((g) => g.id === focusZoneId) ?? null} />
                : <SectionGrid section={selected} onLocClick={handleLocClick} focusGroup={(selected.groups ?? []).find((g) => g.id === focusZoneId) ?? null} />}
              <ZoneSummary section={selected} focusId={focusZoneId} onFocus={setFocusZoneId} />
            </>
          ) : (
            <div style={{ textAlign: 'center', padding: 32, color: 'var(--color-text-subtle)' }}>
              Section นี้ยังไม่มี Location
            </div>
          )}
        </div>

        {/* Section list */}
        <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--color-text-strong)', marginBottom: 10 }}>รายการ Section ทั้งหมด</div>
        <div>
          {sections.map((sec) => {
            const color = pctColor(sec.usedPct);
            return (
              <div
                key={sec.id}
                onClick={() => setSelectedId(sec.id)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 12,
                  padding: '12px 14px', borderRadius: 10,
                  background: sec.id === selected.id ? 'var(--color-gold-soft)' : 'var(--color-surface)',
                  border: `1px solid ${sec.id === selected.id ? '#e9d9a0' : 'var(--color-surface-sunken)'}`,
                  marginBottom: 6, cursor: 'pointer', transition: 'all 0.15s',
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ fontWeight: sec.id === selected.id ? 700 : 500, fontSize: 14, color: 'var(--color-text-strong)' }}>
                    {sec.name}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--color-text-subtle)', marginLeft: 8 }}>{sec.total} location</span>
                </div>
                <span style={{ fontSize: 12, color: 'var(--color-text-subtle)' }}>ใช้งาน</span>
                <div style={{ width: 100, height: 6, background: 'var(--color-border-subtle)', borderRadius: 4, overflow: 'hidden' }}>
                  <div style={{ height: '100%', width: `${sec.usedPct}%`, background: color, borderRadius: 4 }} />
                </div>
                <span style={{ fontWeight: 700, fontSize: 14, color, width: 36, textAlign: 'right' }}>{sec.usedPct}%</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Right: stats panel */}
      <div style={{
        background: 'var(--tgd-sidebar-bg)',
        borderRadius: 0,
        padding: '32px 24px',
        display: 'flex', flexDirection: 'column', alignItems: 'center',
        color: '#fff',
        boxShadow: '-4px 0 15px rgba(0,0,0,0.05)',
      }}>
        <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 4, alignSelf: 'flex-start' }}>
          {selected.name}
        </div>
        <div style={{ fontSize: 12, opacity: 0.7, marginBottom: 24, alignSelf: 'flex-start' }}>การใช้งาน</div>

        <div style={{ position: 'relative', width: 130, height: 130, marginBottom: 20 }}>
          <CircularProgress pct={selected.usedPct} size={130} strokeWidth={12} color="#d4af37" />
          <div style={{
            position: 'absolute', inset: 0,
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          }}>
            <div style={{ fontSize: 28, fontWeight: 900, lineHeight: 1 }}>{selected.usedPct}%</div>
            <div style={{ fontSize: 11, opacity: 0.75, marginTop: 2 }}>ใช้งาน</div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 24, marginBottom: 28 }}>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 22, fontWeight: 800 }}>{selected.used}</div>
            <div style={{ fontSize: 11, opacity: 0.75 }}>มีสินค้า</div>
          </div>
          <div style={{ width: 1, background: 'rgba(255,255,255,0.2)' }} />
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: 22, fontWeight: 800 }}>{selected.empty}</div>
            <div style={{ fontSize: 11, opacity: 0.75 }}>ว่าง</div>
          </div>
        </div>

        <div
          data-testid="room-panel-qty"
          style={{
            alignSelf: 'stretch', display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6,
            marginTop: -12, marginBottom: 24, fontVariantNumeric: 'tabular-nums', textAlign: 'center',
          }}
        >
          {[
            { value: formatQty(selected.boxes), label: 'กล่อง' },
            { value: formatRoomWeight(selected), label: 'กก.' },
            { value: `${selected.usedPct}%`, label: 'ใช้พื้นที่' },
          ].map((item) => (
            <div key={item.label} style={{ padding: '8px 4px', borderRadius: 8, background: 'rgba(255,255,255,0.08)', minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 800, lineHeight: 1.2, overflowWrap: 'anywhere' }}>{item.value}</div>
              <div style={{ fontSize: 11, opacity: 0.75, marginTop: 2 }}>{item.label}</div>
            </div>
          ))}
        </div>

        <div style={{ width: '100%', height: 1, background: 'rgba(255,255,255,0.15)', marginBottom: 20 }} />

        <div style={{ alignSelf: 'stretch' }}>
          <div style={{ fontSize: 12, fontWeight: 700, opacity: 0.75, marginBottom: 12, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
            สรุปทุก Section
          </div>
          {sections.slice(0, 6).map((sec) => (
            <div key={sec.id}
              onClick={() => setSelectedId(sec.id)}
              style={{ marginBottom: 10, cursor: 'pointer', opacity: sec.id === selected.id ? 1 : 0.75 }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{ fontSize: 12, flex: 1, fontWeight: sec.id === selected.id ? 700 : 400 }}>
                  {sec.code}
                </div>
                <div style={{ width: 60, height: 4, background: 'rgba(255,255,255,0.2)', borderRadius: 4, overflow: 'hidden' }}>
                  <div style={{ height: '100%', width: `${sec.usedPct}%`, background: sec.usedPct >= 80 ? '#ef4444' : '#d4af37', borderRadius: 4 }} />
                </div>
                <div style={{ fontSize: 12, fontWeight: 700, minWidth: 48, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                  {sec.usedPct}%
                </div>
              </div>
              <div data-testid={`section-summary-qty-${sec.code}`} style={{ fontSize: 11, opacity: 0.75, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                {formatQty(sec.boxes)} กล่อง · {formatRoomWeight(sec)} กก. · {sec.used}/{sec.totalCapacity} pallet
              </div>
            </div>
          ))}
          {sections.length > 6 && (
            <div style={{ fontSize: 11, opacity: 0.5, marginTop: 4 }}>+{sections.length - 6} section อื่น</div>
          )}
        </div>

        <UnlocatedStockCard />

        <div style={{ flex: 1 }} />

        <button
          type="button"
          onClick={() => navigate('/admin/warehouse-locations')}
          style={{
            alignSelf: 'stretch', marginTop: 20,
            padding: '10px', border: '2px solid rgba(255,255,255,0.35)',
            borderRadius: 10, background: 'rgba(255,255,255,0.12)',
            color: '#fff', cursor: 'pointer', fontSize: 13, fontWeight: 600,
          }}
        >
          <IconLabel icon={Settings} size={14} gap={4}>ตั้งค่า Location</IconLabel>
        </button>
      </div>

      {/* Stock detail modal */}
      {stockModal && (
        <Modal
          isOpen
          onClose={() => setStockModal(null)}
          title="รายละเอียดสินค้าใน Location"
          size="sm"
        >
            <div style={{ fontSize: 13, color: 'var(--color-text-muted)', marginBottom: 18 }}>{stockModal.locCode}</div>

            {stockLoading ? (
              <div style={{ textAlign: 'center', padding: 32, color: 'var(--color-text-subtle)' }}>กำลังโหลด...</div>
            ) : palletCapacity === 0 ? (
              <div style={{ textAlign: 'center', padding: 32, color: 'var(--color-text-subtle)' }}>ไม่มีข้อมูล Location นี้</div>
            ) : (
              <>
                {/* Count DISTINCT pallet numbers, not allocation rows -- a
                    pallet can now hold more than one tracking code (a
                    duplicate assignment is a warning, not a block), so
                    pallets.length alone would overcount how many of the
                    row's real physical slots are actually in use. */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 12 }}>
                  <div style={{ fontSize: 12.5, color: 'var(--color-text-muted)' }}>
                    ใช้ไป {new Set(pallets.map((p) => p.palletNo)).size}/{palletCapacity} pallet
                    {pallets.length > 0 ? (
                      <span data-testid="location-modal-totals">
                        {' · '}รวม <strong style={{ color: 'var(--color-text-strong)' }}>{formatQty(modalTotals.boxes)}</strong> กล่อง
                        {' · '}<strong style={{ color: 'var(--color-text-strong)' }}>{modalTotals.hasEstimate ? '≈' : ''}{formatQty(modalTotals.weight)}</strong> กก.
                      </span>
                    ) : null}
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                  {pallets.length > 0 ? (
                    <button
                      type="button"
                      data-testid="layout-export-location-button"
                      onClick={() => exportLocationPalletExcel(stockModal.locCode, modalSlotNumbers, pallets, palletCapacity)}
                      style={{ padding: '5px 12px', border: '1px solid var(--color-success-strong)', borderRadius: 8, background: '#dcfce7', color: 'var(--color-success-strong)', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}
                    >
                      <IconLabel icon={FileSpreadsheet} size={13} gap={4}>Export Excel</IconLabel>
                    </button>
                  ) : null}
                  {canResetLocations && pallets.length > 0 ? (
                    <button
                      type="button"
                      data-testid="layout-reset-location-button"
                      disabled={resetting}
                      onClick={handleResetLocation}
                      style={{ padding: '5px 12px', border: '1px solid #f59e0b', borderRadius: 8, background: 'var(--color-warning-soft)', color: 'var(--color-warning)', cursor: resetting ? 'not-allowed' : 'pointer', fontSize: 12, fontWeight: 600 }}
                    >
                      {resetting ? 'กำลัง reset...' : 'Reset location'}
                    </button>
                  ) : null}
                  </div>
                </div>
                {resetMsg ? (
                  <div role="status" style={{ fontSize: 12.5, marginBottom: 10, padding: '6px 10px', borderRadius: 8, background: resetMsg.type === 'ok' ? '#dcfce7' : 'var(--color-danger-tint)', color: resetMsg.type === 'ok' ? 'var(--color-success-strong)' : '#b91c1c' }}>
                    {resetMsg.text}
                  </div>
                ) : null}
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
                    <thead>
                      <tr>
                        {['Pallet', 'รหัสติดตาม', 'สินค้า', 'กล่อง', 'กก.'].map((h, i) => (
                          <th key={h} style={{ textAlign: i >= 3 ? 'right' : 'left', whiteSpace: 'nowrap', fontSize: 10.5, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-subtle)', padding: '6px 8px', borderBottom: '1px solid var(--color-border-subtle)' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {modalSlotNumbers.map((palletNo) => {
                        // .filter (not .find) -- more than one tracking code
                        // can share this pallet number now, and all of them
                        // must show, not just whichever sorts first.
                        const items = pallets.filter((item) => item.palletNo === palletNo);
                        const overRowCapacity = palletNo > palletCapacity;
                        return (
                          <tr key={palletNo}>
                            <td style={{ padding: 8, borderBottom: '1px solid var(--color-border-subtle)', color: overRowCapacity ? 'var(--color-danger)' : undefined, fontWeight: overRowCapacity ? 700 : undefined }}>
                              {palletNo}{overRowCapacity ? <AlertTriangle size={12} role="img" aria-label="เกินความจุ" style={{ verticalAlign: '-1px', marginLeft: 3 }} /> : null}
                            </td>
                            {items.length > 0 ? (
                              <>
                                <td style={{ padding: 8, borderBottom: '1px solid var(--color-border-subtle)' }}>{items.map((p) => p.trackingCode ?? '-').join(', ')}</td>
                                <td style={{ padding: 8, borderBottom: '1px solid var(--color-border-subtle)' }}>{items.map((p) => p.productName ?? p.customerProductCode ?? '-').join(', ')}</td>
                                <td style={{ padding: 8, borderBottom: '1px solid var(--color-border-subtle)', textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                                  {items.map((p) => (p.remainingBoxes != null ? formatQty(p.remainingBoxes) : '-')).join(' + ')}
                                </td>
                                <td data-testid={`pallet-weight-${palletNo}`} style={{ padding: 8, borderBottom: '1px solid var(--color-border-subtle)', textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
                                  {items.map((p) => {
                                    const weightValue = p.remainingWeight ?? p.weight;
                                    if (weightValue == null) return '-';
                                    return `${p.weightEstimated ? '≈' : ''}${formatQty(weightValue)}`;
                                  }).join(' + ')}
                                </td>
                              </>
                            ) : (
                              <td colSpan={4} style={{ padding: 8, borderBottom: '1px solid var(--color-border-subtle)', color: 'var(--color-border-strong)', fontStyle: 'italic' }}>— ว่าง —</td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                    {pallets.length > 0 ? (
                      <tfoot>
                        <tr data-testid="location-modal-total-row" style={{ fontWeight: 700 }}>
                          <td colSpan={3} style={{ padding: 8, borderTop: '2px solid var(--color-border)' }}>รวม</td>
                          <td style={{ padding: 8, borderTop: '2px solid var(--color-border)', textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{formatQty(modalTotals.boxes)}</td>
                          <td style={{ padding: 8, borderTop: '2px solid var(--color-border)', textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{modalTotals.hasEstimate ? '≈' : ''}{formatQty(modalTotals.weight)}</td>
                        </tr>
                      </tfoot>
                    ) : null}
                  </table>
                </div>
                {modalTotals.hasEstimate || modalTotals.hasUnknownWeight ? (
                  <div style={{ fontSize: 11.5, color: 'var(--color-text-subtle)', marginTop: 8 }}>
                    {modalTotals.hasEstimate ? '≈ คำนวณจากจำนวนกล่อง × น้ำหนักต่อกล่องของ lot เพราะตอนวางพาเลทไม่ได้บันทึกน้ำหนัก' : ''}
                    {modalTotals.hasEstimate && modalTotals.hasUnknownWeight ? ' · ' : ''}
                    {modalTotals.hasUnknownWeight ? '- ไม่มีข้อมูลน้ำหนัก ไม่นับในยอดรวม' : ''}
                  </div>
                ) : null}
              </>
            )}
        </Modal>
      )}
    </div>
  );
}
