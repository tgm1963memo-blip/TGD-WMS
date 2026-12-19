import { AlertTriangle, ArrowDownToLine, ArrowUpFromLine, Camera, Check, CheckCircle2, ChevronRight, Circle, ClipboardCheck, Hourglass, MapPin, Pencil, Printer, RefreshCw, X } from 'lucide-react';
import { IconLabel } from '../../components/ui/IconLabel.jsx';
import { useEffect, useRef, useState, useMemo } from 'react';
import { C, Pill, TopBar, triggerSuccessFeedback, useCameraScanner } from './handheldUi.jsx';
import { LoadingState } from '../../components/ui/LoadingState.jsx';
import { DateInputDMY } from '../../components/common/DateInputDMY.jsx';
import { printSticker, resolveAllergen, allergenThermalLabel } from '../../utils/stickerPrint.jsx';
import { useA5StickerPrint } from '../../components/sticker/A5StickerPrint.jsx';

// Shown on the handheld's sticker preview card -- always states the allergen
// state, unlike the thermal label which prints a warning only when present.
function describeAllergen(allergen) {
  if (allergen?.status === 'YES') return `มี: ${allergen.text}`;
  if (allergen?.status === 'NO') return 'ไม่มี';
  return 'ไม่ระบุ';
}
import { getDepositStatusLabel } from '../../utils/customerDepositStatusLabels.js';
import { getWithdrawalStatusLabel } from '../../utils/customerWithdrawalStatusLabels.js';
import {
  listCustomerDepositRequests,
  listCustomerDepositRequestLines,
  listDepositLineSummariesForDocs,
  listDepositLineDetailsForDocs,
  getDepositLineByTrackingCode,
  recordDepositLineActualReceipt,
  upsertCustomerDepositRequestLine,
  getDepositLineAvailableBalance,
  listDepositLineLocationAllocations,
  addDepositLineLocationAllocation,
  removeDepositLineLocationAllocation,
  setDepositReceivingTime,
  setDepositOvertime,
} from '../../services/customerDepositRequestService.js';
import {
  listCustomerWithdrawalRequests,
  listCustomerWithdrawalRequestLines,
  listWithdrawalLineSummariesForDocs,
  reviewCustomerWithdrawalRequest,
  recordWithdrawalLinePick,
  listPickablePalletsForDepositLine,
  canAutoConfirmPalletPick,
  recordWithdrawalLinePalletPick,
  removeWithdrawalLinePalletPick,
  listWithdrawalLinePalletPicks,
  setWithdrawalDispatchTime,
  setWithdrawalOvertime,
} from '../../services/customerWithdrawalRequestService.js';
import { DocumentTimerCard } from './DocumentTimerCard.jsx';
import { DispatchConfirmSheet } from './DispatchConfirmSheet.jsx';
import { TransportInfoCard } from './TransportInfoCard.jsx';
import { ReceivingPhotoCapture } from './ReceivingPhotoCapture.jsx';
import { StockCountWorkflow } from './StockCountWorkflow.jsx';
import { getActiveLocations, getPalletDetailsAtLocation, resolvePalletSlotState } from '../../services/warehouseLayoutService.js';
import { checkLocationHasInventory } from '../../services/inventoryMovementService.js';
import { parseLocationCode, formatRowLabel, formatSideLabel, sortSides, buildPalletCode, buildPalletAllocationWarning } from '../../utils/locationCodeUtils.js';
import { rowOptionLabel } from '../../utils/locationGroupUtils.js';
import { useZonePicker, narrowSides, narrowRows, ZoneChips } from '../../components/location/ZonePicker.jsx';
import { useOnlineStatus } from '../../hooks/useOnlineStatus.js';
import { enqueue as enqueueOfflineAction, summarizeQueue } from '../../utils/offlineActionQueue.js';
import { saveSnapshot, loadSnapshot } from '../../utils/offlineSnapshotStore.js';
import { listCustomerProducts } from '../../services/customerProductCatalogService.js';
import { getTemperatureTypeShortLabel } from '../../utils/temperatureTypeLabels.js';
import { formatFixed2 } from '../../utils/numberFormat.js';
import { useTranslation } from '../../i18n/languageProvider.jsx';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { HandheldProvider, useHandheldAuth } from './HandheldContext.jsx';
import { HandheldInstallPrompt } from './HandheldInstallPrompt.jsx';
import { OfflineQueueBanner } from './OfflineQueueBanner.jsx';
import { LOCATION_UPDATE_ACTION_TYPE, drainOfflineQueue, useOfflineQueueDrain } from './offlineQueueSync.js';
import { HandheldLoginPage } from './HandheldLoginPage.jsx';
import { useDockBookingsMap } from '../../components/customer/useDockBookingsMap.js';
import { formatDockBookingLabel } from '../../utils/dockSlotUtils.js';

// Same day first, then by booked dock time; requests with no slot go last in their day.
function sortDocsByDockSlot(docs, dateOf, bookings) {
  return [...docs].sort((a, b) => {
    const byDate = String(dateOf(a) ?? '').localeCompare(String(dateOf(b) ?? ''));
    if (byDate !== 0) return byDate;
    const sa = bookings[a.id]?.start_time ?? '99:99';
    const sb = bookings[b.id]?.start_time ?? '99:99';
    return sa.localeCompare(sb);
  });
}

// ── Qty input row ─────────────────────────────────────────────
// weightPerBox/weightLocked/onToggleWeightLock are optional: when a
// per-lot weight/box is known and locked, typing boxes auto-computes
// weight and the weight field becomes read-only, with a small toggle to
// unlock it for the rare box that genuinely weighs something else.
function QtyRow({ boxes, setBoxes, weight, setWeight, weightPerBox = null, weightLocked = false, onToggleWeightLock }) {
  const autoCalc = Boolean(weightPerBox) && weightLocked;

  function inputStyle(val) {
    return {
      width: '100%', boxSizing: 'border-box',
      background: val ? C.surface : C.inputBg,
      border: `2px solid ${val ? C.primary : C.border}`,
      borderRadius: 12, padding: '16px 12px',
      color: C.text,
      fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums',
      fontSize: 26, fontWeight: 600, textAlign: 'center', outline: 'none',
      transition: 'border-color 0.15s ease',
    };
  }

  return (
    <div style={{ display: 'flex', gap: 16, padding: '0 0 16px', flexShrink: 0 }}>
      <label style={{ flex: 1 }}>
        <div style={{ color: C.textSec, fontSize: 13, fontWeight: 700, marginBottom: 8 }}>กล่อง</div>
        <input
          type="number" min={0} value={boxes}
          onChange={(e) => {
            const val = e.target.value;
            setBoxes(val);
            if (autoCalc) {
              setWeight(val !== '' ? (Number(val) * weightPerBox).toFixed(2) : '');
            }
          }}
          style={inputStyle(boxes)}
        />
      </label>
      <label style={{ flex: 1 }}>
        <div style={{ color: C.textSec, fontSize: 13, fontWeight: 700, marginBottom: 8, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span>น้ำหนัก (กก.)</span>
          {weightPerBox ? (
            <button
              type="button"
              onClick={onToggleWeightLock}
              style={{ background: 'none', border: 'none', color: C.pickAccent, fontSize: 11, fontWeight: 700, cursor: 'pointer', padding: 0, whiteSpace: 'nowrap' }}
            >
              {weightLocked ? 'แก้ไขน้ำหนักเอง' : 'คำนวณอัตโนมัติ'}
            </button>
          ) : null}
        </div>
        <input
          type="number" min={0} value={weight}
          disabled={autoCalc}
          onChange={(e) => setWeight(e.target.value)}
          style={inputStyle(weight)}
        />
      </label>
    </div>
  );
}

// ── Confirmed chip ────────────────────────────────────────────
function ConfirmedChip({ item }) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 14, padding: '14px 16px',
      background: C.greenLight, borderRadius: 16,
      border: `1px solid ${C.greenBorder}`, marginBottom: 10,
      boxShadow: '0 2px 8px rgba(16,185,129,0.1)',
    }}>
      <div style={{
        width: 40, height: 40, borderRadius: '50%',
        background: C.green, flexShrink: 0,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: '#fff', fontSize: 18, boxShadow: '0 2px 8px rgba(16,185,129,0.3)',
      }}><Check size={20} aria-hidden="true" /></div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ color: C.text, fontSize: 14, fontWeight: 800, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', wordBreak: 'break-word' }}>
          {item.line?.product_name ?? item.line?.customer_product_code}
        </div>
        <div style={{ color: C.green, fontSize: 13, marginTop: 4, fontWeight: 600 }}>
          {item.boxes} กล่อง · {item.weight} กก.{item.palletId ? ` · ${item.palletId}` : ''}{item.location ? <> · <IconLabel icon={MapPin} size={13} gap={3}>{item.location.code}</IconLabel></> : ''}
        </div>
      </div>
      <span style={{ color: C.textSec, fontSize: 12, fontWeight: 600 }}>{item.confirmedAt}</span>
    </div>
  );
}

// ── Line list item ────────────────────────────────────────────
function LineListItem({ line, index, isDone, doneLabel, onSelect }) {
  return (
    // Use div+role instead of <button> — mobile browsers clip button height
    // when content grows dynamically (same fix as DocCard below), which was
    // cutting off the second line of longer two-line Thai product names.
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect?.();
        }
      }}
      style={{
        display: 'flex', alignItems: 'center', gap: 14, width: '100%', boxSizing: 'border-box', textAlign: 'left',
        background: isDone ? C.surfaceSolid : C.card,
        border: `1px solid ${isDone ? C.greenBorder : C.border}`,
        borderRadius: 12, padding: '16px', marginBottom: 10,
        cursor: 'pointer', color: C.text,
        boxShadow: isDone ? 'none' : C.shadow,
      }}>
      <div style={{
        width: 38, height: 38, borderRadius: '50%', flexShrink: 0,
        background: isDone ? C.green : C.primary,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: '#fff', fontSize: 15, fontWeight: 800,
      }}>
        {isDone ? <Check size={18} aria-hidden="true" /> : index + 1}
      </div>
      <div style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
        <div style={{ fontSize: 15, fontWeight: 800, wordBreak: 'break-word', overflowWrap: 'anywhere', color: C.text, lineHeight: 1.4 }}>
          {line.product_name ?? line.customer_product_code}
        </div>
        {line.tracking_code && (
          <div style={{ fontSize: 12, color: C.frost, fontWeight: 600, marginTop: 2 }}>
            รหัสติดตาม: <span style={{ fontFamily: 'var(--font-mono)' }}>{line.tracking_code}</span>
          </div>
        )}
        <div style={{ fontSize: 13, color: C.textSec, marginTop: 4, fontWeight: 500, lineHeight: 1.5 }}>
          {line.expected_boxes != null ? `${line.expected_boxes} กล่อง · ` : ''}{line.expected_weight != null ? `${line.expected_weight} กก.` : ''}
          {isDone && doneLabel && (
            <span style={{
              color: C.green, fontWeight: 800, marginLeft: 8,
              background: C.greenLight, borderRadius: 8, padding: '2px 8px',
            }}>{doneLabel}</span>
          )}
        </div>
      </div>
    </div>
  );
}

// ── Doc card ──────────────────────────────────────────────────
function DocCard({ onClick, docNo, statusLabel, statusColor, dateStr, subText, customerName, lotText, expText, dockText }) {
  const hasBadges = Boolean(lotText || expText);
  return (
    // Use div+role instead of <button> — mobile browsers clip button height when content grows dynamically
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onClick?.(); }}
      style={{
        width: '100%', boxSizing: 'border-box', textAlign: 'left',
        background: C.card,
        border: `1px solid ${C.border}`,
        borderRadius: 12,
        padding: '16px',
        marginBottom: 10,
        cursor: 'pointer', color: C.text,
        boxShadow: C.shadow,
      }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 8, gap: 8, width: '100%' }}>
        <span style={{
          fontFamily: 'var(--font-mono)', fontWeight: 600, fontSize: 15, color: C.text,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, lineHeight: 1.4,
        }}>{docNo}</span>
        <Pill label={statusLabel} color={statusColor} />
      </div>
      {customerName && (
        <div style={{ fontSize: 13, color: C.text, fontWeight: 700, marginBottom: 4, lineHeight: 1.5 }}>{customerName}</div>
      )}
      <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', width: '100%' }}>
        <span style={{ fontSize: 13, color: C.textSec, fontWeight: 500, lineHeight: 1.5 }}>{dateStr}</span>
        {dockText && <span style={{ fontSize: 13, color: C.text, fontWeight: 700, background: '#e2eef7', borderRadius: 8, padding: '2px 10px', lineHeight: 1.5, fontVariantNumeric: 'tabular-nums' }}>{dockText}</span>}
        {subText && <span style={{ fontSize: 13, color: C.muted, fontWeight: 500, lineHeight: 1.5, wordBreak: 'break-word' }}>· {subText}</span>}
      </div>
      {hasBadges && (
        <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          {lotText && <span style={{ display: 'inline-block', fontSize: 12, color: C.textSec, fontWeight: 600, background: C.blueLight, borderRadius: 8, padding: '3px 10px', lineHeight: 1.5 }}>LOT: {lotText}</span>}
          {expText && <span style={{ display: 'inline-block', fontSize: 12, color: '#92400e', fontWeight: 600, background: '#fef3c7', borderRadius: 8, padding: '3px 10px', lineHeight: 1.5 }}>หมดอายุ: {expText}</span>}
        </div>
      )}
    </div>
  );
}

// ── Sort Control ──────────────────────────────────────────────
function SortDropdown({ sortType, setSortType }) {
  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ color: C.textSec, fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 6 }}>
        รายการสินค้า
      </div>
      <select
        value={sortType}
        onChange={(e) => setSortType(e.target.value)}
        style={{
          width: '100%',
          background: C.surfaceSolid,
          border: `1px solid ${C.border}`,
          borderRadius: 12,
          padding: '8px 12px',
          fontSize: 13,
          fontWeight: 700,
          color: C.primaryDark,
          outline: 'none',
          boxShadow: '0 2px 8px rgba(0,0,0,0.05)',
        }}
      >
        <option value="pending">ยังไม่ทำก่อน</option>
        <option value="name">ชื่อสินค้า (ก-ฮ)</option>
        <option value="code">รหัสสินค้า (A-Z)</option>
      </select>
    </div>
  );
}

// ── Receiving workflow ────────────────────────────────────────
function ReceivingWorkflow({ onBack, t }) {
  const { activeProfile } = useHandheldAuth();
  const [docs, setDocs] = useState([]);
  const dockBookings = useDockBookingsMap('DEPOSIT', docs.map((d) => d.id));
  const [docsLoading, setDocsLoading] = useState(true);
  const [docLineSummary, setDocLineSummary] = useState({});
  const [filterCustomer, setFilterCustomer] = useState('');
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterDateTo, setFilterDateTo] = useState('');
  const [selectedDoc, setSelectedDoc] = useState(null);
  const [lines, setLines] = useState([]);
  const [linesLoading, setLinesLoading] = useState(false);
  const [catalogProducts, setCatalogProducts] = useState([]);
  const [scanValue, setScanValue] = useState('');
  const [matchedLine, setMatchedLine] = useState(null);
  const [boxes, setBoxes] = useState('');
  const [weight, setWeight] = useState('');

  const [selectedLocation, setSelectedLocation] = useState(null);
  const [locations, setLocations] = useState([]);
  const [locZone, setLocZone] = useState('');
  const [locSide, setLocSide] = useState('');
  const [locRow, setLocRow] = useState('');
  const [confirmed, setConfirmed] = useState([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [sortType, setSortType] = useState('pending');
  const [mismatchWarned, setMismatchWarned] = useState(false);
  const [editLotNo, setEditLotNo] = useState('');
  const [editMfgDate, setEditMfgDate] = useState('');
  const [editExpDate, setEditExpDate] = useState('');
  const [stickerItem, setStickerItem] = useState(null);
  const [locationOccupied, setLocationOccupied] = useState(null);
  const [locationCheckLoading, setLocationCheckLoading] = useState(false);
  const [locationOccupiedWarned, setLocationOccupiedWarned] = useState(false);
  const [addExtraOpen, setAddExtraOpen] = useState(false);
  const [extraProductName, setExtraProductName] = useState('');
  const [extraProductCode, setExtraProductCode] = useState('');
  const [extraLotNo, setExtraLotNo] = useState('');
  const [extraMfgDate, setExtraMfgDate] = useState('');
  const [extraExpDate, setExtraExpDate] = useState('');
  const [extraBoxes, setExtraBoxes] = useState('');
  const [extraWeight, setExtraWeight] = useState('');
  const [extraSaving, setExtraSaving] = useState(false);
  const [extraError, setExtraError] = useState('');

  // Pallet number for the single allocation this confirm step creates (see
  // handleConfirm below) -- covers the common case (whatever's received
  // fits on one pallet) in one step; splitting the same line across MORE
  // pallets afterward is done from "ระบุ Location" (LocationUpdateWorkflow),
  // which also lists/cancels every allocation a line already has.
  const [palletCapacity, setPalletCapacity] = useState(0);
  const [palletTaken, setPalletTaken] = useState(new Set());
  const [allocPalletNo, setAllocPalletNo] = useState('');
  // Non-blocking -- addDepositLineLocationAllocation always saves; this just
  // flags when the RPC reports the chosen pallet slot already had other
  // active stock on it, so staff can double-check without being stuck.
  const [palletWarning, setPalletWarning] = useState('');

  const parsedLocs = useMemo(() => locations.map((l) => ({ ...l, parsed: parseLocationCode(l.code) })), [locations]);
  const useHierarchy = parsedLocs.length > 0 && parsedLocs.every((l) => l.parsed !== null);

  const availableZones = useMemo(() => {
    if (!useHierarchy) return [];
    return [...new Set(parsedLocs.map((l) => l.parsed.room))].sort();
  }, [parsedLocs, useHierarchy]);

  const recvZone = useZonePicker(locZone);

  const availableSides = useMemo(() => {
    if (!locZone) return [];
    return narrowSides(sortSides(new Set(parsedLocs.filter((l) => l.parsed.room === locZone).map((l) => l.parsed.side))), recvZone.activeGroup);
  }, [parsedLocs, locZone, recvZone.activeGroup]);

  const availableRows = useMemo(() => {
    if (!locZone || !locSide) return [];
    return narrowRows([...new Set(parsedLocs.filter((l) => l.parsed.room === locZone && l.parsed.side === locSide).map((l) => l.parsed.row))].sort((a, b) => a - b), locSide, recvZone.activeGroup);
  }, [parsedLocs, locZone, locSide, recvZone.activeGroup]);

  // Auto-resolve selectedLocation from the 3-part hierarchy selection
  useEffect(() => {
    if (!useHierarchy || !locZone || !locSide || !locRow) {
      if (useHierarchy) setSelectedLocation(null);
      return;
    }
    const match = parsedLocs.find((l) =>
      l.parsed.room === locZone && l.parsed.side === locSide && l.parsed.row === Number(locRow)
    );
    setSelectedLocation(match ?? null);
  }, [locZone, locSide, locRow, parsedLocs, useHierarchy]);

  useEffect(() => {
    setLocationOccupied(null);
    setLocationOccupiedWarned(false);
    if (!selectedLocation?.id) return;
    setLocationCheckLoading(true);
    checkLocationHasInventory(selectedLocation.id).then((occupied) => {
      setLocationOccupied(occupied);
      setLocationCheckLoading(false);
    });
  }, [selectedLocation?.id]);

  // Loads which pallet numbers are free at the chosen row and defaults to
  // the first free one -- same pattern as LocationUpdateWorkflow.
  useEffect(() => {
    if (!selectedLocation?.id) { setPalletCapacity(0); setPalletTaken(new Set()); setAllocPalletNo(''); return; }
    getPalletDetailsAtLocation(selectedLocation.id).then(({ data }) => {
      const { capacity, taken, firstFree } = resolvePalletSlotState(data);
      setPalletCapacity(capacity);
      setPalletTaken(taken);
      setAllocPalletNo(firstFree);
    });
  }, [selectedLocation?.id]);

  const { trigger: cameraItem, el: cameraItemEl } = useCameraScanner((v) => handleScan(v));
  const { trigger: cameraDoc, el: cameraDocEl } = useCameraScanner((v) => handleDocScan(v));
  const [docScanError, setDocScanError] = useState('');

  // Scanning the QR printed on the deposit work order (encodes the bare
  // request_no) jumps straight into that document instead of hunting for it
  // in the list — handy when a truck arrives with the printed work order.
  function handleDocScan(val) {
    const raw = (val || '').trim();
    if (!raw) return;
    const match = docs.find((d) => (d.request_no || '').toLowerCase() === raw.toLowerCase());
    if (match) {
      setDocScanError('');
      pickDoc(match);
    } else {
      setDocScanError(`ไม่พบใบงานเลขที่ "${raw}" ในรายการที่รอรับเข้า`);
    }
  }

  useEffect(() => {
    listCustomerDepositRequests({ statusIn: ['WAREHOUSE_RECEIVING', 'ADMIN_ACCEPTED', 'ADMIN_RECOUNT_REQUESTED'] }).then((r) => {
      const loaded = r.data ?? [];
      setDocs(loaded);
      setDocsLoading(false);
      const ids = loaded.map((d) => d.id);
      listDepositLineSummariesForDocs(ids).then((sr) => {
        const map = {};
        (sr.data ?? []).forEach((l) => {
          if (!map[l.deposit_request_id]) map[l.deposit_request_id] = { lots: [], exps: [] };
          if (l.lot_no) map[l.deposit_request_id].lots.push(l.lot_no);
          if (l.exp_date) map[l.deposit_request_id].exps.push(l.exp_date);
        });
        setDocLineSummary(map);
      });
    });
    getActiveLocations().then(({ data }) => setLocations(data ?? []));
  }, []);

  function pickDoc(doc) {
    setSelectedDoc(doc);
    setLinesLoading(true);
    listCustomerDepositRequestLines(doc.id).then((r) => {
      setLines(r.data ?? []);
      setLinesLoading(false);
      setScanValue(''); setMatchedLine(null);
    });
    if (doc.customer_id) {
      listCustomerProducts({ customerId: doc.customer_id }).then((r) => setCatalogProducts(r.data ?? []));
    } else {
      setCatalogProducts([]);
    }
  }

  function handleScan(val) {
    setScanValue(val);
    const q = val.trim().toLowerCase();
    // customer_product_code/product_name/lot_no aren't guaranteed unique across
    // a document's lines (e.g. one LOT split across several deposit lines), so
    // a plain .find() always resolves to the first (often already-received)
    // line and silently re-confirms it instead of the new box actually in
    // hand — same bug class already fixed for withdrawal picking's handleScan.
    // Prefer a line that isn't received yet whenever a match is ambiguous.
    const matchesQuery = (l) =>
      (l.customer_product_code ?? '').toLowerCase() === q ||
      (l.product_name ?? '').toLowerCase().includes(q) ||
      (l.lot_no ?? '').toLowerCase() === q;
    const match = lines.find((l) => matchesQuery(l) && l.actual_boxes == null) ?? lines.find(matchesQuery);
    if (match) {
      triggerSuccessFeedback();
      setMatchedLine(match);
      setBoxes(match.actual_boxes?.toString() ?? match.expected_boxes?.toString() ?? '');
      setWeight(match.actual_weight?.toString() ?? match.expected_weight?.toString() ?? '');
      setEditLotNo(match.lot_no ?? '');
      setEditMfgDate(match.mfg_date ?? '');
      setEditExpDate(match.exp_date ?? '');
      setMismatchWarned(false);
      setPalletWarning('');
    } else {
      setMatchedLine(null);
    }
  }

  function hasMismatch() {
    const enteredBoxes = Number(boxes);
    const enteredWeight = Number(weight);
    const expectedBoxes = Number(matchedLine?.expected_boxes ?? 0);
    const expectedWeight = Number(matchedLine?.expected_weight ?? 0);
    const boxesDiff = expectedBoxes > 0 && Math.abs(enteredBoxes - expectedBoxes) > 0;
    const weightDiff = expectedWeight > 0 && Math.abs(enteredWeight - expectedWeight) > 0.01;
    return boxesDiff || weightDiff;
  }

  async function handleConfirm() {
    if (!matchedLine) return;
    if (hasMismatch() && !mismatchWarned) {
      setMismatchWarned(true);
      return;
    }
    if (selectedLocation && locationOccupied && !locationOccupiedWarned) {
      setLocationOccupiedWarned(true);
      return;
    }
    setSaving(true); setSaveError('');
    const r = await recordDepositLineActualReceipt(matchedLine.id, {
      actualBoxes: boxes,
      actualWeight: weight,
      note: null,
      lotNo: editLotNo || null,
      mfgDate: editMfgDate || null,
      expDate: editExpDate || null,
      locationId: selectedLocation?.id || null,
    });
    if (r.error) { setSaving(false); setSaveError(r.error.message ?? 'บันทึกไม่สำเร็จ'); return; }

    // Covers the common case (whatever's received fits on one pallet) in
    // this same confirm step -- creates the pallet allocation alongside the
    // receipt itself. If staff leaves the pallet unpicked (deferring
    // placement), the line stays "received, not yet stored" and gets placed
    // later from "ระบุ Location" instead, same as before this feature.
    if (selectedLocation?.id && allocPalletNo) {
      const allocResult = await addDepositLineLocationAllocation({
        lineId: matchedLine.id, locationId: selectedLocation.id, palletNo: Number(allocPalletNo),
        boxes: boxes !== '' ? Number(boxes) : null, weight: weight !== '' ? Number(weight) : null,
        actorProfileId: activeProfile?.id,
      });
      if (allocResult.error) { setSaving(false); setSaveError(allocResult.error.message ?? 'บันทึกไม่สำเร็จ'); return; }
      setPalletWarning(buildPalletAllocationWarning({
        palletAlreadyInUse: allocResult.data?.pallet_already_in_use,
        palletOverCapacity: allocResult.data?.pallet_over_capacity,
        palletNo: allocPalletNo,
        locationCode: selectedLocation.code,
      }));
    }
    setSaving(false);

    triggerSuccessFeedback();
    const catalogMatch = catalogProducts.find((p) => p.customer_product_code === matchedLine.customer_product_code);
    const quantityParts = [];
    if (boxes) quantityParts.push(`${Number(boxes).toLocaleString()} กล่อง`);
    if (weight) quantityParts.push(`${formatFixed2(weight)} กก.`);
    const confirmedItem = {
      line: matchedLine, boxes, weight, location: selectedLocation, palletNo: selectedLocation?.id ? allocPalletNo : null,
      lotNo: editLotNo, mfgDate: editMfgDate, expDate: editExpDate,
      confirmedAt: new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }),
      customerName: selectedDoc?.customer?.customer_name ?? selectedDoc?.customer?.name ?? selectedDoc?.contact_name ?? '',
      productCode: matchedLine.customer_product_code ?? matchedLine.internal_product_code ?? '',
      storageLabel: getTemperatureTypeShortLabel(matchedLine.temperature_type),
      quantityLabel: quantityParts.join(' / ') || '-',
      allergen: resolveAllergen(catalogMatch),
      allergenLabel: allergenThermalLabel(resolveAllergen(catalogMatch)),
      trackingCode: matchedLine.tracking_code ?? '-',
      depositDate: new Date().toISOString(),
      palletWarning,
    };
    setConfirmed((prev) => [confirmedItem, ...prev]);
    // `Number(boxes) || null` would turn a legitimately-entered "0" (e.g. a
    // weight-only receipt with box count left at 0) into null, making this
    // line look un-received everywhere else in the page (progress count,
    // sort order, and handleScan's ambiguous-match check above all key off
    // actual_boxes != null) and inviting staff to scan/receive it again.
    setLines((prev) => prev.map((l) => l.id === matchedLine.id
      ? { ...l, actual_boxes: boxes !== '' ? Number(boxes) : null, actual_weight: weight !== '' ? Number(weight) : null } : l));

    setStickerItem(confirmedItem);
    setScanValue(''); setMatchedLine(null); setBoxes(''); setWeight('');
    setSelectedLocation(null); setMismatchWarned(false); setLocationOccupied(null); setLocationOccupiedWarned(false);
    setLocZone(''); setLocSide(''); setLocRow('');
    setEditLotNo(''); setEditMfgDate(''); setEditExpDate('');
  }

  async function handleAddExtra() {
    if (!extraProductName.trim() || !extraBoxes) return;
    setExtraSaving(true); setExtraError('');
    const upsertResult = await upsertCustomerDepositRequestLine(selectedDoc.id, {
      productName: extraProductName.trim(),
      customerProductCode: extraProductCode.trim() || null,
      lotNo: extraLotNo || null,
      mfgDate: extraMfgDate || null,
      expDate: extraExpDate || null,
      expectedBoxes: Number(extraBoxes) || null,
      expectedWeight: Number(extraWeight) || null,
    });
    if (upsertResult.error) {
      setExtraError(upsertResult.error.message ?? 'เพิ่มรายการไม่สำเร็จ');
      setExtraSaving(false);
      return;
    }
    const newLineId = upsertResult.data?.id;
    if (newLineId) {
      await recordDepositLineActualReceipt(newLineId, {
        actualBoxes: Number(extraBoxes) || null,
        actualWeight: Number(extraWeight) || null,
        note: null,
        lotNo: extraLotNo || null,
        mfgDate: extraMfgDate || null,
        expDate: extraExpDate || null,
      });
    }
    triggerSuccessFeedback();
    // Refresh lines
    const refreshed = await listCustomerDepositRequestLines(selectedDoc.id);
    setLines(refreshed.data ?? []);
    setExtraSaving(false);
    setAddExtraOpen(false);
    setExtraProductName(''); setExtraProductCode(''); setExtraLotNo('');
    setExtraMfgDate(''); setExtraExpDate(''); setExtraBoxes(''); setExtraWeight('');
  }

  const doneCount = lines.filter((l) => l.actual_boxes != null).length;

  const sortedLines = useMemo(() => {
    return [...lines].sort((a, b) => {
      if (sortType === 'pending') {
        const aDone = a.actual_boxes != null;
        const bDone = b.actual_boxes != null;
        if (aDone !== bDone) return aDone ? 1 : -1;
      } else if (sortType === 'name') {
        const aName = a.product_name ?? '';
        const bName = b.product_name ?? '';
        return aName.localeCompare(bName, 'th');
      } else if (sortType === 'code') {
        const aCode = a.customer_product_code ?? '';
        const bCode = b.customer_product_code ?? '';
        return aCode.localeCompare(bCode);
      }
      return 0;
    });
  }, [lines, sortType]);

  if (!selectedDoc) {
    const customerOptions = [...new Map(
      docs.map((d) => ({ id: d.customer_id, name: d.customer?.customer_name || d.customer?.name || d.customer_id }))
        .filter((c) => c.id)
        .map((c) => [c.id, c])
    ).values()];
    const filteredDocs = sortDocsByDockSlot(docs.filter((d) => {
      if (filterCustomer && d.customer_id !== filterCustomer) return false;
      const date = d.expected_arrival_date ?? '';
      if (filterDateFrom && date < filterDateFrom) return false;
      if (filterDateTo && date > filterDateTo) return false;
      return true;
    }), (d) => d.expected_arrival_date, dockBookings);
    const hasFilter = filterCustomer || filterDateFrom || filterDateTo;
    return (
      <div style={{ background: C.bg, minHeight: 'var(--handheld-screen-height)', display: 'flex', justifyContent: 'center' }}>
      <div data-testid="handheld-page" style={{ width: '100%', maxWidth: 720, minHeight: 'var(--handheld-screen-height)', display: 'flex', flexDirection: 'column' }}>
        <TopBar title="รับสินค้าเข้า" subtitle="เลือกใบงานที่ต้องการ" onBack={onBack} />
        <div style={{ padding: '16px 10px', flex: 1, overflowY: 'auto' }}>
          {cameraDocEl}
          {/* Scan the QR printed on the deposit work order to jump straight in */}
          <button type="button" onClick={cameraDoc}
            style={{
              width: '100%', marginBottom: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
              background: C.headerBg, color: '#fff', border: 'none', borderRadius: 14,
              padding: '14px 12px', fontSize: 14, fontWeight: 800, cursor: 'pointer',
            }}>
            <Camera size={18} aria-hidden="true" />
            สแกน QR ใบงานฝาก
          </button>
          {docScanError && (
            <div style={{ background: C.redLight, border: `1px solid ${C.red}`, color: C.red, borderRadius: 12, padding: '10px 14px', fontSize: 13, fontWeight: 700, marginBottom: 12 }}>
              {docScanError}
            </div>
          )}
          {/* Filters */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
            <select value={filterCustomer} onChange={(e) => setFilterCustomer(e.target.value)}
              style={{ flex: '1 1 160px', background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 12px', fontSize: 13, fontWeight: 700, color: C.text, outline: 'none', minHeight: 46, boxSizing: 'border-box' }}>
              <option value="">ลูกค้าทุกราย</option>
              {customerOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <DateInputDMY value={filterDateFrom} onChange={(e) => setFilterDateFrom(e.target.value)}
              style={{ flex: '1 1 130px', background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 12px', fontSize: 13, color: C.text, outline: 'none', minHeight: 46, boxSizing: 'border-box' }} />
            <DateInputDMY value={filterDateTo} onChange={(e) => setFilterDateTo(e.target.value)}
              style={{ flex: '1 1 130px', background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 12px', fontSize: 13, color: C.text, outline: 'none', minHeight: 46, boxSizing: 'border-box' }} />
            {hasFilter && (
              <button type="button" onClick={() => { setFilterCustomer(''); setFilterDateFrom(''); setFilterDateTo(''); }}
                style={{ background: C.blueLight, border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 14px', fontSize: 13, fontWeight: 700, color: C.textSec, cursor: 'pointer' }}>
                ล้าง
              </button>
            )}
          </div>
          {docsLoading ? (
            <div style={{ textAlign: 'center', padding: 40, color: C.muted, fontWeight: 700 }}>กำลังโหลด...</div>
          ) : filteredDocs.length === 0 ? (
            <div style={{
              textAlign: 'center', padding: '60px 24px',
              background: C.card, borderRadius: 24, marginTop: 8,
              border: `1px solid ${C.border}`, boxShadow: C.shadow,
            }}>
              <div style={{ fontSize: 40, marginBottom: 16, opacity: 0.3 }}>{`{ }`}</div>
              <div style={{ fontSize: 18, fontWeight: 800, color: C.text, marginBottom: 8 }}>{hasFilter ? 'ไม่พบใบงานที่ตรงกับเงื่อนไข' : 'ไม่มีใบงานที่รอรับสินค้า'}</div>
              <div style={{ fontSize: 14, color: C.muted, fontWeight: 500 }}>ใบงานสถานะ "รับเข้าคลัง" จะปรากฏที่นี่</div>
            </div>
          ) : (
            <>
              <div style={{ marginBottom: 16 }}>
                <span style={{ fontSize: 14, color: C.textSec, fontWeight: 800 }}>พบ {filteredDocs.length} ใบงาน</span>
              </div>
              {filteredDocs.map((doc) => {
                const summary = docLineSummary[doc.id];
                const lots = summary?.lots ?? [];
                const exps = summary?.exps ?? [];
                const uniqueLots = [...new Set(lots)];
                const uniqueExps = [...new Set(exps)].sort();
                return (
                  <DocCard
                    key={doc.id}
                    onClick={() => pickDoc(doc)}
                    docNo={doc.request_no}
                    statusLabel={getDepositStatusLabel(doc.status, t)}
                    statusColor={doc.status === 'ADMIN_ACCEPTED' ? C.receiveAccent : doc.status === 'ADMIN_RECOUNT_REQUESTED' ? C.warning ?? '#d97706' : C.green}
                    dateStr={doc.expected_arrival_date ?? '-'}
                    dockText={dockBookings[doc.id] ? formatDockBookingLabel(dockBookings[doc.id]) : null}
                    subText={doc.contact_name}
                    customerName={doc.customer?.customer_name || doc.customer?.name || null}
                    lotText={uniqueLots.length ? uniqueLots.join(', ') : null}
                    expText={uniqueExps.length ? uniqueExps[0] + (uniqueExps.length > 1 ? ` +${uniqueExps.length - 1}` : '') : null}
                  />
                );
              })}
            </>
          )}
        </div>
      </div>
      </div>
    );
  }

  return (
    <div style={{ background: C.bg, display: 'flex', justifyContent: 'center' }}>
    <div data-testid="handheld-page" style={{ width: '100%', maxWidth: 720, height: 'var(--handheld-screen-height)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {cameraItemEl}

      <TopBar
        title={selectedDoc.request_no}
        subtitle={<IconLabel icon={CheckCircle2} size={14} gap={4}>{doneCount}/{lines.length} รายการ</IconLabel>}
        onBack={() => { setSelectedDoc(null); setLines([]); setConfirmed([]); setMatchedLine(null); setScanValue(''); setSelectedLocation(null); setLocZone(''); setLocSide(''); setLocRow(''); }}
        badge={
          <div style={{
            background: 'rgba(255,255,255,0.2)', borderRadius: 20,
            padding: '4px 12px', color: '#fff', fontSize: 13, fontWeight: 800,
            border: '1px solid rgba(255,255,255,0.4)',
          }}>
            {doneCount}/{lines.length}
          </div>
        }
      />

      <DocumentTimerCard
        label="รับสินค้า"
        startedAt={selectedDoc.receiving_started_at}
        finishedAt={selectedDoc.receiving_finished_at}
        onStart={async () => {
          const { data, error } = await setDepositReceivingTime(selectedDoc.id, 'START', { actorProfileId: activeProfile?.id });
          if (!error) setSelectedDoc((d) => (d ? { ...d, receiving_started_at: data.at } : d));
        }}
        onFinish={async () => {
          const { data, error } = await setDepositReceivingTime(selectedDoc.id, 'FINISH', { actorProfileId: activeProfile?.id });
          if (!error) setSelectedDoc((d) => (d ? { ...d, receiving_finished_at: data.at } : d));
        }}
        onEditStart={async (iso) => {
          const { data, error } = await setDepositReceivingTime(selectedDoc.id, 'START', { at: iso, actorProfileId: activeProfile?.id });
          if (!error) setSelectedDoc((d) => (d ? { ...d, receiving_started_at: data.at } : d));
        }}
        onEditFinish={async (iso) => {
          const { data, error } = await setDepositReceivingTime(selectedDoc.id, 'FINISH', { at: iso, actorProfileId: activeProfile?.id });
          if (!error) setSelectedDoc((d) => (d ? { ...d, receiving_finished_at: data.at } : d));
        }}
        overtime={{
          isOvertime: selectedDoc.is_overtime,
          overtimeType: selectedDoc.overtime_type,
          note: selectedDoc.overtime_note,
          setByEmail: selectedDoc.overtime_set_by_email,
          setAt: selectedDoc.overtime_set_at,
        }}
        onToggleOvertime={async (next, note, overtimeType) => {
          const { data, error } = await setDepositOvertime(selectedDoc.id, next, { note, overtimeType, actorProfileId: activeProfile?.id });
          if (!error) {
            setSelectedDoc((d) => (d ? {
              ...d, is_overtime: data.is_overtime, overtime_type: data.overtime_type, overtime_note: data.note, overtime_set_by_email: data.by_email, overtime_set_at: data.at,
            } : d));
          }
          return { error };
        }}
      />
      <TransportInfoCard key={`transport-${selectedDoc.id}`} documentType="CUSTOMER_DEPOSIT_REQUEST" requestId={selectedDoc.id} />

      {lines.length > 0 && (
        <div style={{ background: C.primaryDark, height: 6, flexShrink: 0 }}>
          <div style={{
            height: '100%', background: C.green,
            width: `${(doneCount / lines.length) * 100}%`,
            transition: 'width 0.5s cubic-bezier(0.4, 0, 0.2, 1)',
          }} />
        </div>
      )}

      {/* Main Content Area */}
      <div style={{ flex: 1, overflowY: 'auto', padding: `24px 10px ${matchedLine ? 320 : 170}px`, background: C.bg }}>
        {linesLoading ? (
          <div style={{ textAlign: 'center', color: C.muted, fontWeight: 700, padding: 40 }}>กำลังโหลด...</div>
        ) : (
          <>
            {confirmed.length > 0 && (
              <div style={{ marginBottom: 24 }}>
                <div style={{
                  color: C.green, fontSize: 13, fontWeight: 800, marginBottom: 12,
                  textTransform: 'uppercase', letterSpacing: '0.08em'
                }}>
                  บันทึกแล้วล่าสุด ({confirmed.length})
                </div>
                {confirmed.slice(0, 3).map((item, i) => <ConfirmedChip key={i} item={item} />)}
              </div>
            )}

            <SortDropdown sortType={sortType} setSortType={setSortType} />

            {sortedLines.map((l, i) => (
              <LineListItem key={l.id} line={l} index={i} isDone={l.actual_boxes != null}
                doneLabel={l.actual_boxes != null ? `รับแล้ว ${l.actual_boxes} กล่อง` : ''}
                onSelect={() => {
                  setMatchedLine(l);
                  setScanValue(l.customer_product_code ?? l.product_name ?? '');
                  setBoxes(l.actual_boxes?.toString() ?? l.expected_boxes?.toString() ?? '');
                  setWeight(l.actual_weight?.toString() ?? l.expected_weight?.toString() ?? '');
                  setEditLotNo(l.lot_no ?? '');
                  setEditMfgDate(l.mfg_date ?? '');
                  setEditExpDate(l.exp_date ?? '');
                  setMismatchWarned(false);
                  triggerSuccessFeedback();
                }} />
            ))}
          </>
        )}
      </div>

      {/* Sticker print popup */}
      {stickerItem && (
        <div 
          role="dialog" 
          aria-modal="true"
          style={{
            position: 'fixed', inset: 0, zIndex: 200,
            background: 'rgba(0,0,0,0.6)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: 24,
          }}>
          <div style={{
            background: '#fff', borderRadius: 24, padding: '24px 20px',
            width: '100%', maxWidth: 380, boxShadow: '0 20px 60px rgba(0,0,0,0.3)',
          }}>
            <div style={{ fontWeight: 900, fontSize: 18, marginBottom: 16, color: C.text }}>พิมพ์สติ๊กเกอร์</div>
            {stickerItem.palletWarning && (
              <div style={{ background: '#fffbeb', border: '1.5px solid #f59e0b', borderRadius: 12, padding: '10px 12px', marginBottom: 12, fontSize: 13, color: '#92400e', fontWeight: 700 }}>
                {stickerItem.palletWarning}
              </div>
            )}
            <div style={{ background: C.blueLight, borderRadius: 12, padding: 12, marginBottom: 16, fontSize: 13 }}>
              <div><strong>ลูกค้า:</strong> {stickerItem.customerName || '-'}</div>
              <div><strong>สินค้า:</strong> {stickerItem.line?.product_name}</div>
              <div><strong>รหัสสินค้า:</strong> {stickerItem.productCode || '-'}</div>
              <div><strong>LOT (ของลูกค้า):</strong> {stickerItem.lotNo || '-'}</div>
              <div><strong>การจัดเก็บ:</strong> {stickerItem.storageLabel || '-'}</div>
              <div><strong>จำนวน:</strong> {stickerItem.quantityLabel || '-'}</div>
              <div><strong>สารก่อภูมิแพ้ (Allergen):</strong> {describeAllergen(stickerItem.allergen)}</div>
              <div><strong>วันผลิต:</strong> {stickerItem.mfgDate || '-'}</div>
              <div><strong>Location:</strong> {stickerItem.location?.code ? (stickerItem.palletNo ? buildPalletCode(stickerItem.location.code, stickerItem.palletNo) : stickerItem.location.code) : 'ยังไม่ได้เลือก'}</div>
              <div><strong>Tracking Code:</strong> {stickerItem.trackingCode}</div>
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              <button type="button"
                onClick={() => {
                  printSticker({
                    depositDate: stickerItem.depositDate,
                    customerName: stickerItem.customerName,
                    productCode: stickerItem.productCode,
                    productName: stickerItem.line?.product_name,
                    lotNo: stickerItem.lotNo,
                    storageLabel: stickerItem.storageLabel,
                    quantityLabel: stickerItem.quantityLabel,
                    allergenLabel: stickerItem.allergenLabel,
                    mfgDate: stickerItem.mfgDate,
                    locationCode: stickerItem.location?.code
                      ? (stickerItem.palletNo ? buildPalletCode(stickerItem.location.code, stickerItem.palletNo) : stickerItem.location.code)
                      : undefined,
                    trackingCode: stickerItem.trackingCode,
                  });
                }}
                style={{ flex: 1, padding: '16px', borderRadius: 16, background: C.primary, color: '#fff', border: 'none', fontSize: 16, fontWeight: 800, cursor: 'pointer' }}>
                พิมพ์สติ๊กเกอร์
              </button>
              <button type="button" onClick={() => setStickerItem(null)}
                style={{ padding: '16px 20px', borderRadius: 16, background: C.blueLight, border: 'none', fontSize: 14, fontWeight: 700, cursor: 'pointer', color: C.textSec }}>
                ข้าม
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Action Bar */}
      <div style={{
        position: 'fixed', bottom: 0, left: '50%', transform: 'translateX(-50%)',
        width: '100%', maxWidth: 720,
        background: C.surface,
        // backdropFilter removed for performance
        // WebkitBackdropFilter removed for performance
        borderTop: `1px solid ${C.borderLight}`,
        borderTopLeftRadius: 32, borderTopRightRadius: 32,
        boxShadow: '0 -10px 40px rgba(0,0,0,0.08)',
        padding: '20px 10px 32px',
        zIndex: 100,
        maxHeight: '80vh',
        overflowY: 'auto',
      }}>
        {matchedLine ? (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div style={{ color: C.primaryDark, fontWeight: 900, fontSize: 20 }}>ยืนยันรับเข้า</div>
              <button type="button" onClick={() => { setMatchedLine(null); setScanValue(''); }}
                aria-label="ปิด"
                style={{
                  background: C.border, border: 'none', borderRadius: 16, width: 36, height: 36,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 20, color: C.textSec, cursor: 'pointer',
                }}><X size={20} aria-hidden="true" /></button>
            </div>

            <div style={{
              background: '#ffffff', borderRadius: 20, padding: '24px 16px', marginBottom: 16,
              border: `2px solid ${C.primary}40`,
            }}>
              <div style={{ color: C.text, fontWeight: 800, fontSize: 16, marginBottom: 8, overflowWrap: 'break-word', wordBreak: 'break-word' }}>
                {matchedLine.product_name ?? matchedLine.customer_product_code ?? '—'}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                <span style={{ background: C.blueLight, color: C.primaryDark, borderRadius: 8, padding: '4px 10px', fontSize: 12, fontWeight: 700, overflowWrap: 'break-word', wordBreak: 'break-all' }}>รหัส {matchedLine.customer_product_code}</span>
                {matchedLine.tracking_code && <span style={{ background: '#fff', color: C.primaryDark, border: `1px solid ${C.primary}40`, borderRadius: 8, padding: '4px 10px', fontSize: 12, fontWeight: 700, fontFamily: 'monospace' }}>{matchedLine.tracking_code}</span>}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <label>
                  <div style={{ fontSize: 11, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>เลข LOT</div>
                  <input type="text" value={editLotNo} onChange={(e) => setEditLotNo(e.target.value)}
                    placeholder="LOT number"
                    style={{ width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1px solid ${C.border}`, borderRadius: 10, padding: '8px 10px', fontSize: 14, fontWeight: 700, outline: 'none' }} />
                </label>
                <label>
                  <div style={{ fontSize: 11, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>วันผลิต</div>
                  <DateInputDMY value={editMfgDate} onChange={(e) => setEditMfgDate(e.target.value)}
                    style={{ width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1px solid ${C.border}`, borderRadius: 10, padding: '8px 10px', fontSize: 13, outline: 'none' }} />
                </label>
                <label style={{ gridColumn: '1 / -1' }}>
                  <div style={{ fontSize: 11, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>วันหมดอายุ</div>
                  <DateInputDMY value={editExpDate} onChange={(e) => setEditExpDate(e.target.value)}
                    style={{ width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1px solid ${C.border}`, borderRadius: 10, padding: '8px 10px', fontSize: 13, outline: 'none' }} />
                </label>
              </div>
            </div>

            {saveError && (
              <div style={{ padding: '12px 16px', background: C.redLight, borderRadius: 16, color: C.red, fontSize: 14, fontWeight: 700, marginBottom: 16 }}>
                {saveError}
              </div>
            )}

            <QtyRow boxes={boxes} setBoxes={setBoxes} weight={weight} setWeight={setWeight} />

            {mismatchWarned && (
              <div style={{ padding: '12px 16px', background: '#fffbeb', border: '2px solid #f59e0b', borderRadius: 16, marginBottom: 16 }}>
                <div style={{ color: '#92400e', fontWeight: 800, fontSize: 14, marginBottom: 4 }}><IconLabel icon={AlertTriangle} size={16} gap={6}>จำนวนไม่ตรงกับที่แจ้ง</IconLabel></div>
                <div style={{ color: '#78350f', fontSize: 13 }}>
                  ที่แจ้ง: {matchedLine.expected_boxes} กล่อง / {matchedLine.expected_weight} กก.
                  — ที่นับได้: {boxes} กล่อง / {weight} กก.
                </div>
                <div style={{ color: '#92400e', fontSize: 13, marginTop: 4, fontWeight: 700 }}>กดยืนยันอีกครั้งเพื่อบันทึกตามจำนวนที่นับได้</div>
              </div>
            )}

            <div style={{ marginBottom: 16 }} />

            <ReceivingPhotoCapture
              lineId={matchedLine.id}
              customerId={selectedDoc?.customer_id}
              uploadedByUserId={activeProfile?.id ?? null}
              uploadedByEmail={activeProfile?.email ?? null}
            />

            {locations.length > 0 && (
              <div style={{ marginBottom: 20 }}>
                <div style={{ color: C.textSec, fontSize: 13, fontWeight: 700, marginBottom: 10 }}>
                  <IconLabel icon={MapPin} size={14} gap={4}>เลือก Location จัดเก็บ</IconLabel>
                  {selectedLocation && (
                    <span style={{ marginLeft: 8, color: C.green, fontWeight: 900 }}>
                      <IconLabel icon={Check} size={14} gap={3}>{selectedLocation.code}</IconLabel>
                    </span>
                  )}
                </div>

                {useHierarchy && (
                  <ZoneChips
                    size="lg"
                    roomGroups={recvZone.roomGroups}
                    groupId={recvZone.groupId}
                    onPick={(g) => { recvZone.setGroupId(g?.id ?? ''); if (g) setLocSide(g.side); setLocRow(''); }}
                  />
                )}
                {useHierarchy ? (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 10 }}>
                    <div>
                      <div style={{ fontSize: 11, color: C.muted, fontWeight: 700, marginBottom: 4 }}>ห้อง / โซน</div>
                      <select value={locZone} onChange={(e) => { setLocZone(e.target.value); setLocSide(''); setLocRow(''); }}
                        style={{ width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1.5px solid ${C.border}`, borderRadius: 12, padding: '10px 8px', fontSize: 14, fontWeight: 700, color: C.text, outline: 'none', minHeight: 48 }}>
                        <option value="">— เลือก —</option>
                        {availableZones.map((z) => <option key={z} value={z}>{z}</option>)}
                      </select>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: C.muted, fontWeight: 700, marginBottom: 4 }}>ฝั่ง</div>
                      <select value={locSide} onChange={(e) => { setLocSide(e.target.value); setLocRow(''); }}
                        disabled={!locZone}
                        style={{ width: '100%', boxSizing: 'border-box', background: locZone ? C.inputBg : C.borderLight, border: `1.5px solid ${C.border}`, borderRadius: 12, padding: '10px 8px', fontSize: 14, fontWeight: 700, color: locZone ? C.text : C.muted, outline: 'none', minHeight: 48 }}>
                        <option value="">— เลือก —</option>
                        {availableSides.map((s) => <option key={s} value={s}>{formatSideLabel(s)}</option>)}
                      </select>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: C.muted, fontWeight: 700, marginBottom: 4 }}>แถว</div>
                      <select value={locRow} onChange={(e) => setLocRow(e.target.value)}
                        disabled={!locSide}
                        style={{ width: '100%', boxSizing: 'border-box', background: locSide ? C.inputBg : C.borderLight, border: `1.5px solid ${C.border}`, borderRadius: 12, padding: '10px 8px', fontSize: 14, fontWeight: 700, color: locSide ? C.text : C.muted, outline: 'none', minHeight: 48 }}>
                        <option value="">— เลือก —</option>
                        {availableRows.map((r) => <option key={r} value={r}>{rowOptionLabel(r, locSide, parsedLocs.find((l) => l.parsed?.room === locZone && l.parsed?.side === locSide && l.parsed?.row === r)?.displayName)}</option>)}
                      </select>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: C.muted, fontWeight: 700, marginBottom: 4 }}>เลข Pallet</div>
                      {/* A free number input (not a strict <select>) -- both a
                          duplicate pallet number and one past the row's
                          configured capacity are non-blocking warnings now
                          (see tgd_add_deposit_line_location_allocation), so
                          staff can type in any pallet number a row genuinely
                          needs instead of being capped at whatever capacity
                          happens to be configured. The datalist still
                          suggests 1..capacity, flagging occupied ones. */}
                      <input type="number" min="1" list="pallet-options-receiving"
                        value={allocPalletNo} onChange={(e) => setAllocPalletNo(e.target.value)}
                        disabled={!selectedLocation}
                        style={{ width: '100%', boxSizing: 'border-box', background: selectedLocation ? C.inputBg : C.borderLight, border: `1.5px solid ${C.border}`, borderRadius: 12, padding: '10px 8px', fontSize: 14, fontWeight: 700, color: selectedLocation ? C.text : C.muted, outline: 'none', minHeight: 48 }} />
                      <datalist id="pallet-options-receiving">
                        {Array.from({ length: palletCapacity }, (_, i) => i + 1)
                          .map((n) => <option key={n} value={n}>{n}{palletTaken.has(n) ? ' (มีของอยู่)' : ''}</option>)}
                      </datalist>
                    </div>
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {locations.map((loc) => {
                      const isSelected = selectedLocation?.id === loc.id;
                      return (
                        <button key={loc.id} type="button"
                          onClick={() => setSelectedLocation(isSelected ? null : loc)}
                          style={{
                            padding: '10px 14px', borderRadius: 14,
                            border: `2px solid ${isSelected ? C.green : C.border}`,
                            background: isSelected ? C.greenLight : C.surfaceSolid,
                            color: isSelected ? C.green : C.textSec,
                            fontSize: 14, fontWeight: isSelected ? 800 : 600,
                            cursor: 'pointer', transition: 'all 0.2s',
                          }}>
                          {loc.sectionCode} · {loc.code}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {selectedLocation && locationOccupied && (
              <div style={{ background: '#fef9c3', border: '1.5px solid #f59e0b', borderRadius: 14, padding: '12px 16px', marginBottom: 16, display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                <span style={{ display: 'flex', color: '#92400e' }}><AlertTriangle size={20} aria-hidden="true" /></span>
                <div>
                  <div style={{ fontWeight: 800, color: '#92400e', fontSize: 14 }}>Location นี้มีสินค้าอยู่แล้ว</div>
                  <div style={{ color: '#a16207', fontSize: 12, marginTop: 2 }}>Location <strong>{selectedLocation.code}</strong> มีสินค้าจัดเก็บอยู่แล้ว กรุณาตรวจสอบก่อนยืนยัน</div>
                </div>
              </div>
            )}
            {selectedLocation && locationCheckLoading && (
              <div style={{ color: C.muted, fontSize: 12, marginBottom: 12, paddingLeft: 4 }}>กำลังตรวจสอบ location...</div>
            )}

            <button type="button" disabled={(!boxes && !weight) || saving} onClick={handleConfirm}
              style={{
                width: '100%', padding: '20px', borderRadius: 20,
                background: (!boxes && !weight) ? C.border : (mismatchWarned ? '#f59e0b' : (matchedLine?.actual_boxes != null ? '#1d6fcf' : C.green)),
                color: (!boxes && !weight) ? C.muted : '#ffffff',
                border: 'none', fontSize: 18, fontWeight: 900, cursor: 'pointer',
                boxShadow: (!boxes && !weight) ? 'none' : (mismatchWarned ? '0 8px 24px rgba(245,158,11,0.4)' : (matchedLine?.actual_boxes != null ? '0 8px 24px rgba(29,111,207,0.4)' : '0 8px 24px rgba(16,185,129,0.4)')),
                transition: 'all 0.2s',
              }}>
              {saving ? <IconLabel icon={Hourglass} size={20} gap={8}>กำลังบันทึก...</IconLabel> : mismatchWarned ? <IconLabel icon={AlertTriangle} size={20} gap={8}>ยืนยันอีกครั้ง (จำนวนต่างจากแจ้ง)</IconLabel> : locationOccupiedWarned ? <IconLabel icon={AlertTriangle} size={20} gap={8}>ยืนยันอีกครั้ง (Location มีสินค้าอยู่แล้ว)</IconLabel> : matchedLine?.actual_boxes != null ? <IconLabel icon={Pencil} size={20} gap={8}>แก้ไขยอดรับเข้า</IconLabel> : <IconLabel icon={Check} size={20} gap={8}>ยืนยันรับสินค้า</IconLabel>}
            </button>
          </div>
        ) : (
          <div>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <div style={{
                flex: 1, position: 'relative', borderRadius: 20,
                boxShadow: scanValue ? `0 0 0 3px ${C.primary}30` : `0 0 0 3px ${C.borderLight}`,
              }}>
                <span style={{ position: 'absolute', left: 16, top: '50%', transform: 'translateY(-50%)', fontSize: 14, fontWeight: 700, color: C.muted, pointerEvents: 'none' }}>
                  ค้นหา
                </span>
                <input
                  type="text" value={scanValue} onChange={(e) => handleScan(e.target.value)}
                  placeholder="สแกนรหัส หรือ LOT"
                  style={{
                    width: '100%', boxSizing: 'border-box', background: C.surfaceSolid,
                    border: `2px solid ${C.primary}`, borderRadius: 20, padding: '16px 16px 16px 60px',
                    color: C.text, fontSize: 16, fontWeight: 800, outline: 'none',
                  }}
                />
              </div>
              <button type="button" onClick={cameraItem}
                style={{
                  background: C.primary, border: 'none', borderRadius: 20,
                  padding: '16px 20px', color: '#fff', fontSize: 16, fontWeight: 800, cursor: 'pointer',
                  boxShadow: '0 4px 16px rgba(14,165,233,0.3)',
                }}>
                กล้อง
              </button>
            </div>
            <button type="button" onClick={() => setAddExtraOpen(true)}
              style={{
                marginTop: 12, width: '100%', padding: '14px', borderRadius: 16,
                background: 'transparent', border: `2px dashed ${C.border}`,
                color: C.textSec, fontSize: 14, fontWeight: 700, cursor: 'pointer',
              }}>
              + เพิ่มสินค้าที่ไม่ได้แจ้ง / เพิ่ม LOT ใหม่
            </button>
          </div>
        )}
      </div>

      {/* Add Extra Item Modal */}
      {addExtraOpen && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 300,
          background: 'rgba(0,0,0,0.65)',
          display: 'flex', alignItems: 'flex-end', justifyContent: 'center',
        }}>
          <div style={{
            background: '#fff', borderTopLeftRadius: 32, borderTopRightRadius: 32,
            padding: '28px 20px 40px', width: '100%', maxWidth: 480,
            maxHeight: '90vh', overflowY: 'auto',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
              <div style={{ fontWeight: 900, fontSize: 18, color: C.text }}>เพิ่มสินค้าที่ไม่ได้แจ้ง</div>
              <button type="button" onClick={() => { setAddExtraOpen(false); setExtraError(''); }}
                aria-label="ปิด"
                style={{ background: C.border, border: 'none', borderRadius: 14, width: 36, height: 36, fontSize: 18, cursor: 'pointer', color: C.textSec, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            {extraError && (
              <div style={{ padding: '12px 16px', background: C.redLight, borderRadius: 12, color: C.red, fontSize: 14, fontWeight: 700, marginBottom: 16 }}>
                {extraError}
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <label>
                <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>ชื่อสินค้า <span style={{ color: C.red }}>*</span></div>
                <input type="text" value={extraProductName} onChange={(e) => setExtraProductName(e.target.value)}
                  placeholder="ชื่อสินค้า"
                  style={{ width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1px solid ${C.border}`, borderRadius: 12, padding: '12px 14px', fontSize: 15, fontWeight: 700, outline: 'none' }} />
              </label>
              <label>
                <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>รหัสสินค้าลูกค้า</div>
                <input type="text" value={extraProductCode} onChange={(e) => setExtraProductCode(e.target.value)}
                  placeholder="รหัสสินค้า (ถ้ามี)"
                  style={{ width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1px solid ${C.border}`, borderRadius: 12, padding: '12px 14px', fontSize: 15, fontWeight: 700, outline: 'none' }} />
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <label>
                  <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>เลข LOT</div>
                  <input type="text" value={extraLotNo} onChange={(e) => setExtraLotNo(e.target.value)}
                    placeholder="LOT"
                    style={{ width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1px solid ${C.border}`, borderRadius: 12, padding: '12px 14px', fontSize: 14, fontWeight: 700, outline: 'none' }} />
                </label>
                <label>
                  <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>วันผลิต</div>
                  <DateInputDMY value={extraMfgDate} onChange={(e) => setExtraMfgDate(e.target.value)}
                    style={{ width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1px solid ${C.border}`, borderRadius: 12, padding: '12px 14px', fontSize: 13, outline: 'none' }} />
                </label>
                <label>
                  <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>วันหมดอายุ</div>
                  <DateInputDMY value={extraExpDate} onChange={(e) => setExtraExpDate(e.target.value)}
                    style={{ width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1px solid ${C.border}`, borderRadius: 12, padding: '12px 14px', fontSize: 13, outline: 'none' }} />
                </label>
                <label>
                  <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>จำนวนกล่อง <span style={{ color: C.red }}>*</span></div>
                  <input type="number" min="0" value={extraBoxes} onChange={(e) => setExtraBoxes(e.target.value)}
                    placeholder="0"
                    style={{ width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1px solid ${C.border}`, borderRadius: 12, padding: '12px 14px', fontSize: 15, fontWeight: 800, outline: 'none' }} />
                </label>
              </div>
              <label>
                <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>น้ำหนัก (กก.)</div>
                <input type="number" min="0" step="0.01" value={extraWeight} onChange={(e) => setExtraWeight(e.target.value)}
                  placeholder="0.00"
                  style={{ width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1px solid ${C.border}`, borderRadius: 12, padding: '12px 14px', fontSize: 15, fontWeight: 800, outline: 'none' }} />
              </label>
            </div>
            <button type="button"
              disabled={!extraProductName.trim() || !extraBoxes || extraSaving}
              onClick={handleAddExtra}
              style={{
                marginTop: 20, width: '100%', padding: '18px', borderRadius: 18,
                background: (!extraProductName.trim() || !extraBoxes) ? C.border : C.green,
                color: (!extraProductName.trim() || !extraBoxes) ? C.muted : '#fff',
                border: 'none', fontSize: 17, fontWeight: 900, cursor: 'pointer',
              }}>
              {extraSaving ? <IconLabel icon={Hourglass} size={18} gap={8}>กำลังบันทึก...</IconLabel> : <IconLabel icon={Check} size={18} gap={8}>เพิ่มและบันทึก</IconLabel>}
            </button>
          </div>
        </div>
      )}
    </div>
    </div>
  );
}

// ── Picking workflow ──────────────────────────────────────────
function PickingWorkflow({ onBack, t }) {
  // "ขึ้นของเสร็จ" photo + driver step shown before loading can be closed.
  const [dispatchConfirmOpen, setDispatchConfirmOpen] = useState(false);
  const { activeProfile } = useHandheldAuth();
  const [docs, setDocs] = useState([]);
  const dockBookings = useDockBookingsMap('WITHDRAWAL', docs.map((d) => d.id));
  const [docsLoading, setDocsLoading] = useState(true);
  const [docLineSummary, setDocLineSummary] = useState({});
  const [filterCustomer, setFilterCustomer] = useState('');
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterDateTo, setFilterDateTo] = useState('');
  const [selectedDoc, setSelectedDoc] = useState(null);
  const [lines, setLines] = useState([]);
  const [linesLoading, setLinesLoading] = useState(false);
  const [scanValue, setScanValue] = useState('');
  const [matchedLine, setMatchedLine] = useState(null);
  const [autoConfirmedItem, setAutoConfirmedItem] = useState(null);
  const [boxes, setBoxes] = useState('');
  const [weight, setWeight] = useState('');
  const [weightAutoLocked, setWeightAutoLocked] = useState(true);
  const [confirmed, setConfirmed] = useState([]);
  const [sortType, setSortType] = useState('pending');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [editWarned, setEditWarned] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [completeError, setCompleteError] = useState('');
  const [docCompleted, setDocCompleted] = useState(false);

  // Pallet-aware picking: a withdrawal line can now be sourced from several
  // pallets (see tgd_customer_deposit_line_locations), so before confirming
  // a pick this resolves which pallet(s) still hold that line's stock --
  // auto-selected when there's only one, otherwise staff must choose which
  // one they're physically taking boxes off of.
  const [pickablePallets, setPickablePallets] = useState([]);
  const [pickablePalletsLoading, setPickablePalletsLoading] = useState(false);
  const [palletsAreEstimate, setPalletsAreEstimate] = useState(false);
  const [selectedPalletId, setSelectedPalletId] = useState('');
  const [existingPicks, setExistingPicks] = useState([]);
  const [existingPicksLoading, setExistingPicksLoading] = useState(false);

  const { trigger: cameraItem, el: cameraItemEl } = useCameraScanner((v) => handleScan(v));
  const { trigger: cameraDoc, el: cameraDocEl } = useCameraScanner((v) => handleDocScan(v));
  const [docScanError, setDocScanError] = useState('');

  // Scanning the QR printed on the withdrawal work order (encodes the bare
  // withdrawal_no) jumps straight into that document instead of hunting for
  // it in the list.
  function handleDocScan(val) {
    const raw = (val || '').trim();
    if (!raw) return;
    const match = docs.find((d) => (d.withdrawal_no || '').toLowerCase() === raw.toLowerCase());
    if (match) {
      setDocScanError('');
      pickDoc(match);
    } else {
      setDocScanError(`ไม่พบใบงานเลขที่ "${raw}" ในรายการที่รอหยิบสินค้า`);
    }
  }

  useEffect(() => {
    listCustomerWithdrawalRequests({ statusIn: ['ADMIN_ACCEPTED', 'WAREHOUSE_PICKING'] }).then((r) => {
      const loaded = r.data ?? [];
      setDocs(loaded);
      setDocsLoading(false);
      const ids = loaded.map((d) => d.id);
      listWithdrawalLineSummariesForDocs(ids).then((sr) => {
        const map = {};
        (sr.data ?? []).forEach((l) => {
          if (!map[l.withdrawal_request_id]) map[l.withdrawal_request_id] = { lots: [], exps: [] };
          if (l.lot_no) map[l.withdrawal_request_id].lots.push(l.lot_no);
          if (l.exp_date) map[l.withdrawal_request_id].exps.push(l.exp_date);
        });
        setDocLineSummary(map);
      });
    });
  }, []);

  function pickDoc(doc) {
    setSelectedDoc(doc);
    setLinesLoading(true);
    setDocCompleted(false);
    setCompleteError('');
    listCustomerWithdrawalRequestLines(doc.id).then((r) => {
      const mapped = (r.data ?? []).map((l) => ({
        ...l,
        expected_boxes: l.requested_boxes,
        expected_weight: l.requested_weight,
      }));
      setLines(mapped);
      setLinesLoading(false);
      setScanValue(''); setMatchedLine(null);
    });
  }

  // A withdrawal line doesn't carry its source deposit line's id directly
  // unless it was created via the matched-batch flow (source_customer_
  // deposit_request_line_id) -- older/looser-matched lines only carry the
  // tracking code, which getDepositLineByTrackingCode resolves the same way
  // the deposit/withdrawal balance matching elsewhere in this file already
  // does.
  async function resolveDepositLineIdForPick(line) {
    if (line.source_customer_deposit_request_line_id) return line.source_customer_deposit_request_line_id;
    if (line.tracking_code) {
      const { data } = await getDepositLineByTrackingCode(line.tracking_code);
      return data?.id ?? null;
    }
    return null;
  }

  async function loadPickablePalletsForLine(line) {
    setPickablePalletsLoading(true);
    const depositLineId = await resolveDepositLineIdForPick(line);
    const { data, isEstimate } = depositLineId ? await listPickablePalletsForDepositLine(depositLineId) : { data: [] };
    setPickablePallets(data ?? []);
    setPalletsAreEstimate(Boolean(isEstimate));
    setSelectedPalletId(data?.length === 1 ? data[0].allocationId : '');
    setPickablePalletsLoading(false);
  }

  async function loadExistingPicksForLine(line) {
    setExistingPicksLoading(true);
    const { data } = await listWithdrawalLinePalletPicks(line.id);
    setExistingPicks(data ?? []);
    setExistingPicksLoading(false);
  }

  // Refreshes both the pallet options (a pick or an undo can free/take a
  // slot) and the picked-so-far list, then re-syncs this line's own
  // aggregate picked_boxes/picked_weight/picked_at from the server -- the
  // RPCs recompute those as the SUM of all pick rows, so the client's copy
  // has to be re-fetched rather than adjusted locally.
  async function refreshPickState(line) {
    await Promise.all([loadPickablePalletsForLine(line), loadExistingPicksForLine(line)]);
    const { data } = await listCustomerWithdrawalRequestLines(selectedDoc.id);
    const refreshed = (data ?? []).find((l) => l.id === line.id);
    if (refreshed) {
      setLines((prev) => prev.map((l) => l.id === line.id ? { ...l, ...refreshed } : l));
      setMatchedLine((prev) => (prev?.id === line.id ? { ...prev, ...refreshed } : prev));
    }
  }

  useEffect(() => {
    if (!matchedLine) { setPickablePallets([]); setSelectedPalletId(''); setExistingPicks([]); return; }
    loadPickablePalletsForLine(matchedLine);
    if (isDone(matchedLine)) loadExistingPicksForLine(matchedLine);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchedLine?.id]);

  function isDone(line) {
    return confirmed.some((c) => c.line.id === line.id) || line.picked_at != null;
  }

  // Shared by the manual "ยืนยันหยิบสินค้า" button and the tracking-code
  // auto-confirm path below, so both persist a pick the same way. `pallet`
  // (an entry from listPickablePalletsForDepositLine) records exactly which
  // pallet the boxes came off of via the new pallet-pick RPC; omitted, this
  // falls back to the old whole-line RPC (recordWithdrawalLinePick) --
  // still correct for a line the pallet-split model has no allocation data
  // for at all (e.g. never received through the pallet-aware flow).
  async function confirmPick(line, boxesVal, weightVal, pallet = null) {
    setSaving(true);
    setSaveError('');
    const numBoxes = boxesVal ? Number(boxesVal) : null;
    const numWeight = weightVal ? Number(weightVal) : null;
    const result = pallet
      ? await recordWithdrawalLinePalletPick({ withdrawalLineId: line.id, depositLineLocationId: pallet.allocationId, boxes: numBoxes, weight: numWeight })
      : await recordWithdrawalLinePick(line.id, numBoxes, numWeight);
    setSaving(false);
    if (result.error) {
      setSaveError(result.error.message ?? 'บันทึกไม่สำเร็จ');
      return false;
    }
    triggerSuccessFeedback();
    const alreadyDone = isDone(line);
    const confirmedItem = {
      line, boxes: boxesVal, weight: weightVal,
      confirmedAt: new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }),
    };
    setConfirmed((prev) =>
      alreadyDone
        ? prev.map((c) => (c.line.id === line.id ? confirmedItem : c))
        : [confirmedItem, ...prev]
    );
    setLines((prev) => prev.map((l) => l.id === line.id
      ? { ...l, picked_boxes: numBoxes, picked_weight: numWeight, picked_at: new Date().toISOString() }
      : l));
    return true;
  }

  async function handleUndoPick(pickId) {
    setSaveError('');
    const result = await removeWithdrawalLinePalletPick(pickId);
    if (result.error) { setSaveError(result.error.message ?? 'ยกเลิกไม่สำเร็จ'); return; }
    triggerSuccessFeedback();
    if (matchedLine) await refreshPickState(matchedLine);
  }

  async function handleScan(val) {
    setScanValue(val);
    setEditWarned(false);
    const raw = val.trim();

    // Try to parse sticker QR JSON: {"c":customer,"p":product,"l":lot,"e":expiry,"loc":locationCode}
    let qrData = null;
    if (raw.startsWith('{')) {
      try { qrData = JSON.parse(raw); } catch { /* not JSON */ }
    }

    // lot_no/customer_product_code/product_name are not guaranteed unique across
    // a request's lines (e.g. the same product split across several lots/boxes),
    // so a plain lines.find() would always resolve to the first (often already-
    // picked) line and silently re-confirm it instead of the new box actually in
    // hand, leaving the real line stuck at "รอดำเนินการ" forever. Prefer a line
    // that isn't done yet whenever a match is ambiguous.
    const findPreferUndone = (predicate) =>
      lines.find((l) => predicate(l) && !isDone(l)) ?? lines.find(predicate);

    let match = null;
    let matchedByTrackingCode = false;
    if (qrData) {
      const qrLot = (qrData.l ?? '').toLowerCase();
      const qrProduct = (qrData.p ?? '').toLowerCase();
      const qrLoc = (qrData.loc ?? '').toLowerCase();
      // Match by lot first (most specific), then by location code, then by product name
      match = findPreferUndone((l) => qrLot && (l.lot_no ?? '').toLowerCase() === qrLot)
        ?? findPreferUndone((l) => qrLoc && (l.location ?? '').toLowerCase() === qrLoc)
        ?? findPreferUndone((l) => qrProduct && (l.product_name ?? '').toLowerCase().includes(qrProduct));
    } else {
      // A scanned tracking-code sticker QR is a bare string like "FR03072026001" —
      // check it first since it's a globally unique key, unlike product code/name/LOT.
      match = lines.find((l) => l.tracking_code && l.tracking_code === raw);
      if (match) {
        matchedByTrackingCode = true;
      } else {
        const q = raw.toLowerCase();
        match = findPreferUndone((l) =>
          (l.customer_product_code ?? '').toLowerCase() === q ||
          (l.product_name ?? '').toLowerCase().includes(q) ||
          (l.lot_no ?? '').toLowerCase() === q,
        );
      }
    }

    if (!match) { setMatchedLine(null); return; }

    // A tracking-code scan uniquely identifies the physical box in hand, so
    // mark it prepared immediately instead of requiring a separate button tap
    // -- but only when its deposit line resolves to 0 or 1 pallet still
    // holding stock. 0 means no pallet-split data exists for it at all (old/
    // unmigrated line -- fall back to the whole-line pick, same as always).
    // More than 1 means the same tracking code is spread across several
    // pallets, and nothing about a bare tracking-code scan says which one
    // this particular box came from -- auto-confirming would guess, so fall
    // through to the manual panel below and let staff pick the right one.
    if (matchedByTrackingCode && match.picked_at == null) {
      const depositLineId = await resolveDepositLineIdForPick(match);
      const palletResult = depositLineId ? await listPickablePalletsForDepositLine(depositLineId) : { data: [] };
      const pallets = palletResult.data;
      if (canAutoConfirmPalletPick(palletResult)) {
        const ok = await confirmPick(match, match.requested_boxes, match.requested_weight, pallets[0] ?? null);
        if (ok) {
          setScanValue('');
          setAutoConfirmedItem(match);
          setTimeout(() => setAutoConfirmedItem((current) => (current === match ? null : current)), 2500);
        }
        return;
      }
    }

    triggerSuccessFeedback();
    setMatchedLine(match);
    setBoxes(match.requested_boxes?.toString() ?? '');
    setWeight(match.requested_weight?.toString() ?? '');
    setWeightAutoLocked(true);
    setEditWarned(false);
  }

  async function handleConfirm() {
    if (!matchedLine) return;
    const alreadyDone = isDone(matchedLine);
    if (alreadyDone && !editWarned) {
      setEditWarned(true);
      return;
    }
    if (pickablePallets.length > 1 && !selectedPalletId) {
      setSaveError('กรุณาเลือก pallet ที่จะหยิบ');
      return;
    }
    const pallet = pickablePallets.length === 1 ? pickablePallets[0] : pickablePallets.find((p) => p.allocationId === selectedPalletId) ?? null;
    const ok = await confirmPick(matchedLine, boxes, weight, pallet);
    if (!ok) return;
    setScanValue(''); setMatchedLine(null); setBoxes(''); setWeight(''); setEditWarned(false);
  }

  async function handleCompleteJob() {
    if (!selectedDoc) return;
    setCompleting(true);
    setCompleteError('');
    const result = await reviewCustomerWithdrawalRequest(selectedDoc.id, 'CONFIRM_DISPATCH');
    setCompleting(false);
    if (result.error) {
      setCompleteError(result.error.message ?? 'ปิดใบงานไม่สำเร็จ');
      return;
    }
    triggerSuccessFeedback();
    setDocCompleted(true);
  }

  const doneCount = lines.filter(isDone).length;
  const allDone = lines.length > 0 && doneCount >= lines.length;

  const sortedLines = useMemo(() => {
    return [...lines].sort((a, b) => {
      if (sortType === 'pending') {
        const aDone = confirmed.some((c) => c.line.id === a.id) || a.picked_at != null;
        const bDone = confirmed.some((c) => c.line.id === b.id) || b.picked_at != null;
        if (aDone !== bDone) return aDone ? 1 : -1;
      } else if (sortType === 'name') {
        return (a.product_name ?? '').localeCompare(b.product_name ?? '', 'th');
      } else if (sortType === 'code') {
        return (a.customer_product_code ?? '').localeCompare(b.customer_product_code ?? '');
      }
      return 0;
    });
  }, [lines, sortType, confirmed]);

  if (!selectedDoc) {
    return (
      <div style={{ background: C.bg, minHeight: 'var(--handheld-screen-height)', display: 'flex', justifyContent: 'center' }}>
      <div style={{ width: '100%', maxWidth: 720, minHeight: 'var(--handheld-screen-height)', display: 'flex', flexDirection: 'column' }}>
        <TopBar title="เบิกสินค้าออก" subtitle="เลือกใบงานที่ต้องการ" onBack={onBack} />
        <div style={{ padding: '16px 24px', flex: 1, overflowY: 'auto' }}>
          {cameraDocEl}
          {/* Scan the QR printed on the withdrawal work order to jump straight in */}
          <button type="button" onClick={cameraDoc}
            style={{
              width: '100%', marginBottom: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
              background: C.headerBg, color: '#fff', border: 'none', borderRadius: 14,
              padding: '14px 12px', fontSize: 14, fontWeight: 800, cursor: 'pointer',
            }}>
            <Camera size={18} aria-hidden="true" />
            สแกน QR ใบงานเบิก
          </button>
          {docScanError && (
            <div style={{ background: C.redLight, border: `1px solid ${C.red}`, color: C.red, borderRadius: 12, padding: '10px 14px', fontSize: 13, fontWeight: 700, marginBottom: 12 }}>
              {docScanError}
            </div>
          )}
          {(() => {
            const customerOptions = [...new Map(
              docs.map((d) => ({ id: d.customer_id, name: d.customer?.customer_name || d.customer?.name || d.customer_id }))
                .filter((c) => c.id).map((c) => [c.id, c])
            ).values()];
            const filteredDocs = sortDocsByDockSlot(docs.filter((d) => {
              if (filterCustomer && d.customer_id !== filterCustomer) return false;
              const date = d.confirmed_dispatch_date ?? d.requested_dispatch_date ?? '';
              if (filterDateFrom && date < filterDateFrom) return false;
              if (filterDateTo && date > filterDateTo) return false;
              return true;
            }), (d) => d.confirmed_dispatch_date ?? d.requested_dispatch_date, dockBookings);
            const hasFilter = filterCustomer || filterDateFrom || filterDateTo;
            return (
              <>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
                  <select value={filterCustomer} onChange={(e) => setFilterCustomer(e.target.value)}
                    style={{ flex: '1 1 160px', background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 12px', fontSize: 13, fontWeight: 700, color: C.text, outline: 'none', minHeight: 46, boxSizing: 'border-box' }}>
                    <option value="">ลูกค้าทุกราย</option>
                    {customerOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  <DateInputDMY value={filterDateFrom} onChange={(e) => setFilterDateFrom(e.target.value)}
                    style={{ flex: '1 1 130px', background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 12px', fontSize: 13, color: C.text, outline: 'none', minHeight: 46, boxSizing: 'border-box' }} />
                  <DateInputDMY value={filterDateTo} onChange={(e) => setFilterDateTo(e.target.value)}
                    style={{ flex: '1 1 130px', background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 12px', fontSize: 13, color: C.text, outline: 'none', minHeight: 46, boxSizing: 'border-box' }} />
                  {hasFilter && (
                    <button type="button" onClick={() => { setFilterCustomer(''); setFilterDateFrom(''); setFilterDateTo(''); }}
                      style={{ background: C.blueLight, border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 14px', fontSize: 13, fontWeight: 700, color: C.textSec, cursor: 'pointer' }}>
                      ล้าง
                    </button>
                  )}
                </div>
                {docsLoading ? (
                  <div style={{ textAlign: 'center', padding: 40, color: C.muted, fontWeight: 700 }}>กำลังโหลด...</div>
                ) : filteredDocs.length === 0 ? (
                  <div style={{
                    textAlign: 'center', padding: '60px 24px',
                    background: C.card, borderRadius: 24, marginTop: 8,
                    border: `1px solid ${C.border}`, boxShadow: C.shadow,
                  }}>
                    <div style={{ fontSize: 40, marginBottom: 16, opacity: 0.3 }}>{`{ }`}</div>
                    <div style={{ fontSize: 18, fontWeight: 800, color: C.text, marginBottom: 8 }}>{hasFilter ? 'ไม่พบใบงานที่ตรงกับเงื่อนไข' : 'ไม่มีใบงานที่รอหยิบสินค้า'}</div>
                    <div style={{ fontSize: 14, color: C.muted, fontWeight: 500 }}>ใบงานสถานะ "หยิบสินค้า" จะปรากฏที่นี่</div>
                  </div>
                ) : (
                  <>
                    <div style={{ marginBottom: 16 }}>
                      <span style={{ fontSize: 14, color: C.textSec, fontWeight: 800 }}>พบ {filteredDocs.length} ใบงาน</span>
                    </div>
                    {filteredDocs.map((doc) => {
                      const summary = docLineSummary[doc.id];
                      const uniqueLots = [...new Set(summary?.lots ?? [])];
                      const uniqueExps = [...new Set(summary?.exps ?? [])].sort();
                      return (
                        <DocCard
                          key={doc.id}
                          onClick={() => pickDoc(doc)}
                          docNo={doc.withdrawal_no}
                          statusLabel={getWithdrawalStatusLabel(doc.status, t)}
                          statusColor={C.pickAccent}
                          dateStr={doc.confirmed_dispatch_date ?? doc.requested_dispatch_date ?? '-'}
                          dockText={dockBookings[doc.id] ? formatDockBookingLabel(dockBookings[doc.id]) : null}
                          subText={doc.delivery_type}
                          customerName={doc.customer?.customer_name || doc.customer?.name || null}
                          lotText={uniqueLots.length ? uniqueLots.join(', ') : null}
                          expText={uniqueExps.length ? uniqueExps[0] + (uniqueExps.length > 1 ? ` +${uniqueExps.length - 1}` : '') : null}
                        />
                      );
                    })}
                  </>
                )}
              </>
            );
          })()}
        </div>
      </div>
      </div>
    );
  }

  return (
    <div style={{ background: C.bg, display: 'flex', justifyContent: 'center' }}>
    <div style={{ width: '100%', maxWidth: 720, height: 'var(--handheld-screen-height)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {cameraItemEl}
      <TopBar
        title={selectedDoc.withdrawal_no}
        subtitle={<IconLabel icon={CheckCircle2} size={14} gap={4}>{doneCount}/{lines.length} รายการ</IconLabel>}
        onBack={() => { setSelectedDoc(null); setLines([]); setConfirmed([]); setMatchedLine(null); setScanValue(''); }}
        badge={
          <div style={{
            background: 'rgba(255,255,255,0.2)', borderRadius: 20,
            padding: '4px 12px', color: '#fff', fontSize: 13, fontWeight: 800,
            border: '1px solid rgba(255,255,255,0.4)',
          }}>
            {doneCount}/{lines.length}
          </div>
        }
      />

      <DocumentTimerCard
        label="เบิกสินค้า"
        startedAt={selectedDoc.dispatch_started_at}
        finishedAt={selectedDoc.dispatch_finished_at}
        onStart={async () => {
          const { data, error } = await setWithdrawalDispatchTime(selectedDoc.id, 'START', { actorProfileId: activeProfile?.id });
          if (!error) setSelectedDoc((d) => (d ? { ...d, dispatch_started_at: data.at } : d));
        }}
        onFinish={async () => { setDispatchConfirmOpen(true); }}
        onEditStart={async (iso) => {
          const { data, error } = await setWithdrawalDispatchTime(selectedDoc.id, 'START', { at: iso, actorProfileId: activeProfile?.id });
          if (!error) setSelectedDoc((d) => (d ? { ...d, dispatch_started_at: data.at } : d));
        }}
        onEditFinish={async (iso) => {
          const { data, error } = await setWithdrawalDispatchTime(selectedDoc.id, 'FINISH', { at: iso, actorProfileId: activeProfile?.id });
          if (!error) setSelectedDoc((d) => (d ? { ...d, dispatch_finished_at: data.at } : d));
        }}
        overtime={{
          isOvertime: selectedDoc.is_overtime,
          overtimeType: selectedDoc.overtime_type,
          note: selectedDoc.overtime_note,
          setByEmail: selectedDoc.overtime_set_by_email,
          setAt: selectedDoc.overtime_set_at,
        }}
        onToggleOvertime={async (next, note, overtimeType) => {
          const { data, error } = await setWithdrawalOvertime(selectedDoc.id, next, { note, overtimeType, actorProfileId: activeProfile?.id });
          if (!error) {
            setSelectedDoc((d) => (d ? {
              ...d, is_overtime: data.is_overtime, overtime_type: data.overtime_type, overtime_note: data.note, overtime_set_by_email: data.by_email, overtime_set_at: data.at,
            } : d));
          }
          return { error };
        }}
      />
      {dispatchConfirmOpen && (
        <DispatchConfirmSheet
          doc={selectedDoc}
          activeProfile={activeProfile}
          onClose={() => setDispatchConfirmOpen(false)}
          onFinish={async () => {
            const { data, error } = await setWithdrawalDispatchTime(selectedDoc.id, 'FINISH', { actorProfileId: activeProfile?.id });
            if (error) return false;
            setSelectedDoc((d) => (d ? { ...d, dispatch_finished_at: data.at } : d));
            return true;
          }}
        />
      )}

      {lines.length > 0 && (
        <div style={{ background: C.primaryDark, height: 6, flexShrink: 0 }}>
          <div style={{
            height: '100%', background: allDone ? C.green : C.pickAccent,
            width: `${(doneCount / lines.length) * 100}%`,
            transition: 'width 0.5s cubic-bezier(0.4, 0, 0.2, 1)',
          }} />
        </div>
      )}

      {/* Main Content Area */}
      <div style={{ flex: 1, overflowY: 'auto', padding: `24px 24px ${(autoConfirmedItem || matchedLine) ? 300 : 170}px`, background: C.bg }}>
        {linesLoading ? (
          <div style={{ textAlign: 'center', color: C.muted, fontWeight: 700, padding: 40 }}>กำลังโหลด...</div>
        ) : (
          <>
            {docCompleted && (
              <div style={{ padding: '16px 20px', background: C.greenLight, borderRadius: 20, border: `2px solid ${C.greenBorder}`, marginBottom: 20, textAlign: 'center' }}>
                <div style={{ color: C.green, fontWeight: 900, fontSize: 18 }}><IconLabel icon={CheckCircle2} size={20} gap={8}>ปิดใบงานเรียบร้อยแล้ว</IconLabel></div>
                <div style={{ color: C.textSec, fontSize: 13, marginTop: 4 }}>{selectedDoc.withdrawal_no} — สถานะ: เสร็จสิ้น</div>
              </div>
            )}

            {confirmed.length > 0 && (
              <div style={{ marginBottom: 24 }}>
                <div style={{
                  color: C.pickAccent, fontSize: 13, fontWeight: 800, marginBottom: 12,
                  textTransform: 'uppercase', letterSpacing: '0.08em'
                }}>
                  จัดแล้วล่าสุด ({confirmed.length})
                </div>
                {confirmed.slice(0, 3).map((item, i) => <ConfirmedChip key={i} item={item} />)}
              </div>
            )}

            <SortDropdown sortType={sortType} setSortType={setSortType} />

            {sortedLines.map((l, i) => {
              const done = isDone(l);
              const pickedLabel = done
                ? `จัดแล้ว${l.picked_boxes != null ? ` · ${l.picked_boxes} กล่อง` : ''}${l.picked_weight != null ? ` / ${Number(l.picked_weight).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} กก.` : ''}`
                : '';
              return (
                <LineListItem key={l.id} line={l} index={i} isDone={done}
                  doneLabel={pickedLabel}
                  onSelect={() => {
                    setMatchedLine(l);
                    setScanValue(l.customer_product_code ?? l.product_name ?? '');
                    setBoxes(l.requested_boxes?.toString() ?? '');
                    setWeight(l.requested_weight?.toString() ?? '');
                    setEditWarned(false);
                    triggerSuccessFeedback();
                  }} />
              );
            })}
          </>
        )}
      </div>

      {/* Action Bar */}
      <div style={{
        position: 'fixed', bottom: 0, left: '50%', transform: 'translateX(-50%)',
        width: '100%', maxWidth: 720,
        background: C.surface,
        borderTop: `1px solid ${C.borderLight}`,
        borderTopLeftRadius: 32, borderTopRightRadius: 32,
        boxShadow: '0 -10px 40px rgba(0,0,0,0.08)',
        padding: '20px 24px 32px',
        zIndex: 100,
        maxHeight: '65vh',
        overflowY: 'auto',
      }}>
        {autoConfirmedItem ? (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div style={{ color: C.green, fontWeight: 900, fontSize: 20 }}><IconLabel icon={CheckCircle2} size={22} gap={8}>จัดเตรียมเรียบร้อย</IconLabel></div>
              <button type="button" onClick={() => setAutoConfirmedItem(null)}
                aria-label="ปิด"
                style={{
                  background: C.border, border: 'none', borderRadius: 16, width: 36, height: 36,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 20, color: C.textSec, cursor: 'pointer',
                }}><X size={20} aria-hidden="true" /></button>
            </div>
            <div style={{
              background: C.greenLight, borderRadius: 20, padding: '16px',
              border: `2px solid ${C.greenBorder}`,
            }}>
              <div style={{ color: C.text, fontWeight: 800, fontSize: 15, marginBottom: 8, overflowWrap: 'break-word', wordBreak: 'break-word' }}>
                {autoConfirmedItem.product_name ?? autoConfirmedItem.customer_product_code ?? '—'}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                {autoConfirmedItem.tracking_code && <span style={{ background: '#fff', color: C.green, borderRadius: 8, padding: '4px 10px', fontSize: 12, fontWeight: 700, fontFamily: 'monospace' }}>{autoConfirmedItem.tracking_code}</span>}
                {autoConfirmedItem.lot_no && <span style={{ background: '#fff', color: C.textSec, borderRadius: 8, padding: '4px 10px', fontSize: 12, fontWeight: 700 }}>LOT {autoConfirmedItem.lot_no}</span>}
              </div>
              <div style={{ fontSize: 13, color: C.green, fontWeight: 700 }}>
                {autoConfirmedItem.requested_boxes ?? '-'} กล่อง / {autoConfirmedItem.requested_weight != null ? Number(autoConfirmedItem.requested_weight).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-'} กก.
              </div>
            </div>
          </div>
        ) : matchedLine ? (
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div style={{ color: C.pickAccent, fontWeight: 900, fontSize: 20 }}>ยืนยันหยิบสินค้า</div>
              <button type="button" onClick={() => { setMatchedLine(null); setScanValue(''); setEditWarned(false); }}
                aria-label="ปิด"
                style={{
                  background: C.border, border: 'none', borderRadius: 16, width: 36, height: 36,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 20, color: C.textSec, cursor: 'pointer',
                }}><X size={20} aria-hidden="true" /></button>
            </div>

            {/* Product card with requested qty */}
            <div style={{
              background: '#ffffff', borderRadius: 20, padding: '16px', marginBottom: 12,
              border: `2px solid ${C.pickAccent}40`,
            }}>
              <div style={{ color: C.text, fontWeight: 800, fontSize: 15, marginBottom: 8, overflowWrap: 'break-word', wordBreak: 'break-word' }}>
                {matchedLine.product_name ?? matchedLine.customer_product_code ?? '—'}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                <span style={{ background: '#fef3c7', color: '#d97706', borderRadius: 8, padding: '4px 10px', fontSize: 12, fontWeight: 700, overflowWrap: 'break-word', wordBreak: 'break-all' }}>รหัส {matchedLine.customer_product_code}</span>
                {matchedLine.lot_no && <span style={{ background: '#f3f4f6', color: C.textSec, borderRadius: 8, padding: '4px 10px', fontSize: 12, fontWeight: 700 }}>LOT {matchedLine.lot_no}</span>}
              </div>
              <div style={{ background: C.frostLight, borderRadius: 12, padding: '10px 14px', display: 'flex', gap: 24, flexWrap: 'wrap' }}>
                <div>
                  <div style={{ fontSize: 11, color: C.frost, fontWeight: 700, marginBottom: 2 }}>ลูกค้าสั่ง (กล่อง)</div>
                  <div style={{ fontSize: 20, fontWeight: 900, color: C.frost }}>{matchedLine.requested_boxes ?? '-'}</div>
                </div>
                <div>
                  <div style={{ fontSize: 11, color: C.frost, fontWeight: 700, marginBottom: 2 }}>ลูกค้าสั่ง (กก.)</div>
                  <div style={{ fontSize: 20, fontWeight: 900, color: C.frost }}>
                    {matchedLine.requested_weight != null
                      ? Number(matchedLine.requested_weight).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
                      : '-'}
                  </div>
                </div>
              </div>
            </div>

            {saveError && (
              <div style={{ padding: '12px 16px', background: C.redLight, borderRadius: 16, color: C.red, fontSize: 14, fontWeight: 700, marginBottom: 12 }}>
                {saveError}
              </div>
            )}

            {editWarned && (
              <div style={{ padding: '12px 16px', background: '#fffbeb', border: '2px solid #f59e0b', borderRadius: 16, marginBottom: 12 }}>
                <div style={{ color: '#92400e', fontWeight: 800, fontSize: 14, marginBottom: 2 }}><IconLabel icon={AlertTriangle} size={16} gap={6}>รายการนี้ยืนยันแล้ว</IconLabel></div>
                <div style={{ color: '#78350f', fontSize: 13 }}>กดยืนยันการแก้ไขอีกครั้งเพื่อบันทึกค่าใหม่</div>
              </div>
            )}

            {palletsAreEstimate && !pickablePalletsLoading && (
              <div role="status" data-testid="pick-pallet-estimate-notice" style={{ padding: '12px 16px', background: '#fffbeb', border: '2px solid #f59e0b', borderRadius: 16, marginBottom: 12, color: '#92400e', fontWeight: 800, fontSize: 14 }}>
                <IconLabel icon={AlertTriangle} size={16} gap={6}>ยอดใน pallet อาจไม่ตรง ตรวจของจริงก่อนหยิบ</IconLabel>
              </div>
            )}

            {pickablePalletsLoading ? (
              <div style={{ color: C.muted, fontSize: 12, marginBottom: 12 }}>กำลังตรวจสอบ pallet...</div>
            ) : pickablePallets.length === 1 ? (
              <div style={{ background: C.blueLight, borderRadius: 12, padding: '8px 12px', marginBottom: 12, fontSize: 13, fontWeight: 700, color: C.text }}>
                <IconLabel icon={MapPin} size={14} gap={4}>หยิบจาก {buildPalletCode(pickablePallets[0].locationCode ?? '?', pickablePallets[0].palletNo)}</IconLabel>
                <span style={{ color: C.muted, fontWeight: 500, marginLeft: 6 }}>(เหลือ {pickablePallets[0].remainingBoxes ?? '-'} กล่อง)</span>
              </div>
            ) : pickablePallets.length > 1 ? (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 6 }}><IconLabel icon={MapPin} size={13} gap={4}>เลือก pallet ที่จะหยิบ</IconLabel></div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {pickablePallets.map((p) => {
                    const isSel = selectedPalletId === p.allocationId;
                    return (
                      <button key={p.allocationId} type="button" onClick={() => setSelectedPalletId(p.allocationId)}
                        style={{ padding: '8px 12px', borderRadius: 12, border: `2px solid ${isSel ? C.pickAccent : C.border}`, background: isSel ? '#eef2ff' : C.surfaceSolid, color: isSel ? C.pickAccent : C.textSec, fontSize: 13, fontWeight: isSel ? 800 : 600, cursor: 'pointer' }}>
                        {buildPalletCode(p.locationCode ?? '?', p.palletNo)}
                        <span style={{ marginLeft: 6, opacity: 0.7 }}>เหลือ {p.remainingBoxes ?? '-'}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {existingPicksLoading ? (
              <div style={{ color: C.muted, fontSize: 12, marginBottom: 12 }}>กำลังโหลดประวัติการหยิบ...</div>
            ) : existingPicks.length > 0 && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 6 }}>หยิบไปแล้ว</div>
                {existingPicks.map((p) => (
                  <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: '8px 12px', marginBottom: 6 }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: C.text }}>
                      {p.locationCode ? buildPalletCode(p.locationCode, p.palletNo) : 'ไม่ระบุ pallet'}
                      <span style={{ color: C.muted, fontWeight: 500, marginLeft: 6 }}>{p.boxes ?? '-'} กล่อง{p.weight != null ? ` · ${p.weight} กก.` : ''}</span>
                    </span>
                    <button type="button" onClick={() => handleUndoPick(p.id)}
                      style={{ background: C.redLight, color: C.red, border: 'none', borderRadius: 8, padding: '4px 10px', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                      ยกเลิกการหยิบ
                    </button>
                  </div>
                ))}
              </div>
            )}

            <QtyRow
              boxes={boxes} setBoxes={setBoxes} weight={weight} setWeight={setWeight}
              weightPerBox={matchedLine.resolved_weight_per_box}
              weightLocked={weightAutoLocked}
              onToggleWeightLock={() => setWeightAutoLocked((prev) => !prev)}
            />

            <button type="button" disabled={(!boxes && !weight) || saving || (pickablePallets.length > 1 && !selectedPalletId)} onClick={handleConfirm}
              style={{
                width: '100%', padding: '20px', borderRadius: 20,
                background: ((!boxes && !weight) || (pickablePallets.length > 1 && !selectedPalletId)) ? C.border : (editWarned ? '#f59e0b' : C.pickAccent),
                color: ((!boxes && !weight) || (pickablePallets.length > 1 && !selectedPalletId)) ? C.muted : '#ffffff',
                border: 'none', fontSize: 18, fontWeight: 900, cursor: ((!boxes && !weight) || (pickablePallets.length > 1 && !selectedPalletId)) ? 'not-allowed' : 'pointer',
                boxShadow: ((!boxes && !weight) || (pickablePallets.length > 1 && !selectedPalletId)) ? 'none' : (editWarned ? '0 8px 24px rgba(245,158,11,0.4)' : '0 8px 24px rgba(9,17,28,0.3)'),
                transition: 'all 0.2s',
              }}>
              {saving ? <IconLabel icon={Hourglass} size={20} gap={8}>กำลังบันทึก...</IconLabel> : (editWarned ? <IconLabel icon={AlertTriangle} size={20} gap={8}>ยืนยันการแก้ไข</IconLabel> : <IconLabel icon={Check} size={20} gap={8}>ยืนยันหยิบสินค้า</IconLabel>)}
            </button>
          </div>
        ) : (
          <div>
            {allDone && !docCompleted && (
              <div style={{ marginBottom: 14 }}>
                {completeError && (
                  <div style={{ padding: '12px 16px', background: C.redLight, borderRadius: 16, color: C.red, fontSize: 14, fontWeight: 700, marginBottom: 12 }}>
                    {completeError}
                  </div>
                )}
                <button type="button" disabled={completing} onClick={handleCompleteJob}
                  style={{
                    width: '100%', padding: '20px', borderRadius: 20,
                    background: completing ? C.border : C.green,
                    color: completing ? C.muted : '#ffffff',
                    border: 'none', fontSize: 18, fontWeight: 900, cursor: completing ? 'not-allowed' : 'pointer',
                    boxShadow: completing ? 'none' : '0 8px 24px rgba(5,150,105,0.4)',
                    transition: 'all 0.2s',
                  }}>
                  {completing ? <IconLabel icon={Hourglass} size={20} gap={8}>กำลังปิดใบงาน...</IconLabel> : <IconLabel icon={Check} size={20} gap={8}>ปิดใบงาน (หยิบครบแล้ว)</IconLabel>}
                </button>
              </div>
            )}

            {docCompleted && (
              <div style={{ padding: '14px', background: C.greenLight, borderRadius: 16, border: `2px solid ${C.greenBorder}`, marginBottom: 14, textAlign: 'center' }}>
                <div style={{ color: C.green, fontWeight: 900, fontSize: 15 }}><IconLabel icon={CheckCircle2} size={18} gap={6}>ปิดใบงานเรียบร้อยแล้ว</IconLabel></div>
              </div>
            )}

            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <div style={{
                flex: 1, position: 'relative', borderRadius: 20,
                boxShadow: scanValue ? `0 0 0 3px ${C.pickAccent}30` : `0 0 0 3px ${C.borderLight}`,
              }}>
                <span style={{ position: 'absolute', left: 16, top: '50%', transform: 'translateY(-50%)', fontSize: 14, fontWeight: 700, color: C.muted, pointerEvents: 'none' }}>
                  ค้นหา
                </span>
                <input
                  type="text" value={scanValue} onChange={(e) => handleScan(e.target.value)}
                  placeholder="สแกนรหัส หรือ LOT"
                  style={{
                    width: '100%', boxSizing: 'border-box', background: C.surfaceSolid,
                    border: `2px solid ${C.pickAccent}`, borderRadius: 20, padding: '16px 16px 16px 60px',
                    color: C.text, fontSize: 16, fontWeight: 800, outline: 'none',
                  }}
                />
              </div>
              <button type="button" onClick={cameraItem}
                style={{
                  background: C.pickAccent, border: 'none', borderRadius: 20,
                  padding: '16px 20px', color: '#fff', fontSize: 16, fontWeight: 800, cursor: 'pointer',
                  boxShadow: '0 4px 16px rgba(245,158,11,0.3)',
                }}>
                กล้อง
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
    </div>
  );
}

// ── Location Update workflow ──────────────────────────────────
// The only handheld workflow with offline support (see plan) -- cold
// rooms typically have zero signal, and unlike Receiving/Picking this
// workflow's write (location_id only) doesn't depend on a live balance
// check, so a queued write replayed later is safe to retry rather than
// likely to conflict.
const LOCATION_UPDATE_SNAPSHOT_KEY = 'locationUpdate';

function LocationUpdateWorkflow({ onBack, t }) {
  const isOnline = useOnlineStatus();
  const { activeProfile } = useHandheldAuth();
  const [docs, setDocs] = useState([]);
  const [docsLoading, setDocsLoading] = useState(true);
  const [docLineSummary, setDocLineSummary] = useState({});
  const [filterCustomer, setFilterCustomer] = useState('');
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterDateTo, setFilterDateTo] = useState('');
  const [selectedDoc, setSelectedDoc] = useState(null);
  const [lines, setLines] = useState([]);
  const [linesLoading, setLinesLoading] = useState(false);
  const [catalogProducts, setCatalogProducts] = useState([]);
  const a5Print = useA5StickerPrint();
  const [selectedLine, setSelectedLine] = useState(null);
  const [locations, setLocations] = useState([]);
  const [selectedLocation, setSelectedLocation] = useState(null);
  const [locZone, setLocZone] = useState('');
  const [locSide, setLocSide] = useState('');
  const [locRow, setLocRow] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [updated, setUpdated] = useState([]);
  const [trackingScanError, setTrackingScanError] = useState('');
  const [trackingScanning, setTrackingScanning] = useState(false);
  const [trackingInputValue, setTrackingInputValue] = useState('');
  // Offline support: snapshotLinesByDocId is the full line list per document
  // prefetched while online (see the effect below) -- the source of truth
  // for lookups while isOnline is false, since the live per-doc/per-code
  // reads used online can't reach the server at all in a cold room.
  const [snapshotLinesByDocId, setSnapshotLinesByDocId] = useState({});
  const [snapshotAt, setSnapshotAt] = useState(null);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');
  const { trigger: cameraTracking, el: cameraTrackingEl } = useCameraScanner((v) => handleTrackingScan(v));

  // Pallet-split "add storage" state -- one line can now be spread across
  // several pallets/locations (see tgd_customer_deposit_line_locations), so
  // this screen adds ONE allocation at a time (matching the real physical
  // action of moving one pallet to one spot) and lists everything already
  // saved for the selected line, each with its own "ยกเลิก" button.
  const [allocations, setAllocations] = useState([]);
  const [allocLoading, setAllocLoading] = useState(false);
  const [availableBalance, setAvailableBalance] = useState({ availableBoxes: 0, availableWeight: 0 });
  const [palletCapacity, setPalletCapacity] = useState(0);
  const [palletTaken, setPalletTaken] = useState(new Set());
  const [allocPalletNo, setAllocPalletNo] = useState('');
  const [allocBoxes, setAllocBoxes] = useState('');
  const [allocWeight, setAllocWeight] = useState('');
  // Non-blocking -- addDepositLineLocationAllocation always saves; this just
  // flags when the RPC reports the chosen pallet slot already had other
  // active stock on it, so staff can double-check without being stuck.
  const [palletWarning, setPalletWarning] = useState('');

  async function refreshPendingSyncCount() {
    const { pending } = await summarizeQueue(activeProfile?.id);
    setPendingSyncCount(pending);
  }

  const parsedLocs = useMemo(() => locations.map((l) => ({ ...l, parsed: parseLocationCode(l.code) })), [locations]);
  const useHierarchy = parsedLocs.length > 0 && parsedLocs.every((l) => l.parsed !== null);

  const availableZones = useMemo(() => [...new Set(parsedLocs.filter((l) => l.parsed).map((l) => l.parsed.room))].sort(), [parsedLocs]);
  const updZone = useZonePicker(locZone);
  const availableSides = useMemo(() => narrowSides(sortSides(new Set(parsedLocs.filter((l) => l.parsed?.room === locZone).map((l) => l.parsed.side))), updZone.activeGroup), [parsedLocs, locZone, updZone.activeGroup]);
  const availableRows = useMemo(() => narrowRows([...new Set(parsedLocs.filter((l) => l.parsed?.room === locZone && l.parsed?.side === locSide).map((l) => l.parsed.row))].sort((a, b) => a - b), locSide, updZone.activeGroup), [parsedLocs, locZone, locSide, updZone.activeGroup]);

  useEffect(() => {
    if (locZone && locSide && locRow && useHierarchy) {
      const match = parsedLocs.find((l) =>
        l.parsed.room === locZone && l.parsed.side === locSide && l.parsed.row === Number(locRow)
      );
      setSelectedLocation(match ?? null);
    } else if (useHierarchy) {
      setSelectedLocation(null);
    }
  }, [locZone, locSide, locRow, parsedLocs, useHierarchy]);

  async function refreshLineAllocations(line) {
    if (!line || !isOnline) return;
    setAllocLoading(true);
    const [{ data: allocs }, { data: balance }] = await Promise.all([
      listDepositLineLocationAllocations(line.id),
      getDepositLineAvailableBalance(line.id, selectedDoc?.customer_id),
    ]);
    setAllocations(allocs ?? []);
    setAvailableBalance(balance ?? { availableBoxes: 0, availableWeight: 0 });
    setAllocLoading(false);
  }

  // Loads this line's already-saved pallet allocations (and its withdrawal-
  // available balance) the moment it's opened -- offline, this whole panel
  // is skipped entirely (see the render below), since neither read can
  // reach the server without a connection.
  useEffect(() => {
    if (!selectedLine) { setAllocations([]); setAvailableBalance({ availableBoxes: 0, availableWeight: 0 }); return; }
    refreshLineAllocations(selectedLine);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLine?.id, isOnline]);

  const allocatedBoxes = allocations.reduce((sum, a) => sum + (Number(a.boxes) || 0), 0);
  const allocatedWeight = allocations.reduce((sum, a) => sum + (Number(a.weight) || 0), 0);
  const unallocatedBoxes = selectedLine ? Math.max(0, Number(selectedLine.actual_boxes ?? 0) - allocatedBoxes) : 0;
  const unallocatedWeight = selectedLine ? Math.max(0, Number(selectedLine.actual_weight ?? 0) - allocatedWeight) : 0;

  async function refreshPalletSlots(locationId) {
    const { data } = await getPalletDetailsAtLocation(locationId);
    const { capacity, taken, firstFree } = resolvePalletSlotState(data);
    setPalletCapacity(capacity);
    setPalletTaken(taken);
    setAllocPalletNo(firstFree);
  }

  // Loads which pallet numbers are free at the chosen row, and defaults the
  // pallet dropdown to the first free one (staff can still change it) --
  // skipped offline, same reasoning as refreshLineAllocations above; the
  // pallet number picked offline is only checked for a real collision once
  // the queued action syncs back online (see syncThenLoadOnline below).
  useEffect(() => {
    if (!selectedLocation?.id || !isOnline) { setPalletCapacity(0); setPalletTaken(new Set()); setAllocPalletNo(''); return; }
    refreshPalletSlots(selectedLocation.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLocation?.id, isOnline]);

  // Suggests how many boxes go on THIS pallet: the product's own default (if
  // the customer catalog has one set), capped at whatever's actually left
  // unallocated -- re-suggested every time the allocation list changes (i.e.
  // right after adding one), so the next pallet's suggestion reflects what
  // actually remains. Staff can always type over it.
  useEffect(() => {
    if (!selectedLine) { setAllocBoxes(''); setAllocWeight(''); return; }
    const catalogMatch = catalogProducts.find((p) => p.customer_product_code === selectedLine.customer_product_code);
    const defaultPerPallet = catalogMatch?.default_boxes_per_pallet;
    const suggested = defaultPerPallet ? Math.min(defaultPerPallet, unallocatedBoxes) : unallocatedBoxes;
    setAllocBoxes(suggested > 0 ? String(suggested) : '');
    setAllocWeight('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLine?.id, allocatedBoxes]);

  // Online: (1) sync any offline queue left over from a previous session,
  // (2) load the live doc/line/location lists, (3) prefetch every pending
  // line across every doc into a snapshot (via the bulk
  // listDepositLineDetailsForDocs already built for the Excel export
  // feature, one query for every doc instead of one per doc) and persist it
  // to IndexedDB -- this snapshot is what the workflow falls back to below
  // once offline. Offline: skip straight to whatever was last persisted.
  useEffect(() => {
    let active = true;

    async function syncThenLoadOnline() {
      setSyncing(true);
      const result = await drainOfflineQueue(activeProfile?.id);
      if (!active) return;
      setSyncing(false);
      if (result.synced > 0 || result.failed > 0) {
        setSyncMessage(`ซิงค์สำเร็จ ${result.synced} รายการ${result.failed > 0 ? ` · ล้มเหลว ${result.failed} รายการ` : ''}`);
      }
      await refreshPendingSyncCount();

      const r = await listCustomerDepositRequests({ statusIn: ['RECEIVED_CONFIRMED', 'CUSTOMER_NOTIFIED'] });
      if (!active) return;
      const loaded = r.data ?? [];
      setDocs(loaded);
      setDocsLoading(false);
      const ids = loaded.map((d) => d.id);

      listDepositLineSummariesForDocs(ids).then((sr) => {
        if (!active) return;
        const map = {};
        (sr.data ?? []).forEach((l) => {
          if (!map[l.deposit_request_id]) map[l.deposit_request_id] = { lots: [], exps: [] };
          if (l.lot_no) map[l.deposit_request_id].lots.push(l.lot_no);
          if (l.exp_date) map[l.deposit_request_id].exps.push(l.exp_date);
        });
        setDocLineSummary(map);
      });

      const locResult = await getActiveLocations();
      if (!active) return;
      const loadedLocations = locResult.data ?? [];
      setLocations(loadedLocations);

      const lineDetailsResult = await listDepositLineDetailsForDocs(ids);
      if (!active) return;
      const linesByDoc = {};
      (lineDetailsResult.data ?? []).forEach((line) => {
        if (!linesByDoc[line.deposit_request_id]) linesByDoc[line.deposit_request_id] = [];
        linesByDoc[line.deposit_request_id].push(line);
      });
      setSnapshotLinesByDocId(linesByDoc);
      const savedAt = new Date().toISOString();
      setSnapshotAt(savedAt);
      saveSnapshot(LOCATION_UPDATE_SNAPSHOT_KEY, { docs: loaded, locations: loadedLocations, linesByDocId: linesByDoc, savedAt });
    }

    async function loadFromSnapshot() {
      const record = await loadSnapshot(LOCATION_UPDATE_SNAPSHOT_KEY);
      if (!active) return;
      if (record?.data) {
        setDocs(record.data.docs ?? []);
        setLocations(record.data.locations ?? []);
        setSnapshotLinesByDocId(record.data.linesByDocId ?? {});
        setSnapshotAt(record.data.savedAt ?? null);
      }
      setDocsLoading(false);
      await refreshPendingSyncCount();
    }

    if (isOnline) {
      syncThenLoadOnline();
    } else {
      loadFromSnapshot();
    }

    return () => { active = false; };
  }, [isOnline]);

  // preselectLineId: set when jumping in via a tracking-code scan (see
  // handleTrackingScan below) -- once this document's lines load, go
  // straight to that specific line's location editor instead of leaving the
  // worker to find it again in the list they just scanned past.
  function pickDoc(doc, preselectLineId = null) {
    setSelectedDoc(doc);

    if (!isOnline) {
      // No network round-trip available -- use whatever this doc's lines
      // looked like at the last prefetch (see the sync/prefetch effect
      // above), already merged with any not-yet-synced local changes by
      // handleSaveLocation below.
      const loadedLines = snapshotLinesByDocId[doc.id] ?? [];
      setLines(loadedLines);
      setLinesLoading(false);
      setSelectedLine(preselectLineId ? (loadedLines.find((l) => l.id === preselectLineId) ?? null) : null);
      return;
    }

    setLinesLoading(true);
    listCustomerDepositRequestLines(doc.id).then((r) => {
      const loadedLines = r.data ?? [];
      setLines(loadedLines);
      setLinesLoading(false);
      setSelectedLine(preselectLineId ? (loadedLines.find((l) => l.id === preselectLineId) ?? null) : null);
    });
    if (doc.customer_id) {
      listCustomerProducts({ customerId: doc.customer_id }).then((r) => setCatalogProducts(r.data ?? []));
    } else {
      setCatalogProducts([]);
    }
  }

  // Scanning a box's tracking-code sticker jumps straight to that specific
  // line's location editor -- a tracking code uniquely identifies one
  // physical box regardless of which of the (often 200+) pending documents
  // it belongs to, so this skips both "find the right document" and "find
  // the right line inside it" instead of only the first (unlike the QR-scan
  // shortcuts on the receiving/picking screens, which only jump to a
  // document since those flows scan the work order, not a specific box).
  async function handleTrackingScan(val) {
    const raw = (val || '').trim();
    if (!raw) return;
    setTrackingScanError('');

    if (!isOnline) {
      // Same lookup, against the prefetched snapshot instead of the server
      // -- getDepositLineByTrackingCode itself can't be reached at all
      // without a network round-trip.
      const allSnapshotLines = Object.values(snapshotLinesByDocId).flat();
      const line = allSnapshotLines.find((l) => l.tracking_code === raw);
      const doc = line ? docs.find((d) => d.id === line.deposit_request_id) : null;
      if (!line || !doc) {
        setTrackingScanError(`ไม่พบรหัสติดตาม "${raw}" ในข้อมูลที่เตรียมไว้ล่วงหน้า`);
        return;
      }
      setTrackingInputValue('');
      pickDoc(doc, line.id);
      return;
    }

    setTrackingScanning(true);
    const result = await getDepositLineByTrackingCode(raw);
    setTrackingScanning(false);
    const doc = result.data ? docs.find((d) => d.id === result.data.deposit_request_id) : null;
    if (!result.data || !doc) {
      setTrackingScanError(`ไม่พบรหัสติดตาม "${raw}" ในรายการที่รับแล้ว`);
      return;
    }
    setTrackingInputValue('');
    pickDoc(doc, result.data.id);
  }

  // Typing/pasting the tracking code (e.g. from a hardware barcode-scanner
  // gun emitting keystrokes into a focused field, or just read off a label
  // by eye) reuses the exact same lookup as the camera scan button above.
  function submitManualTracking() {
    handleTrackingScan(trackingInputValue);
  }

  function handlePrintA5(line, event) {
    event.stopPropagation();
    const catalogMatch = catalogProducts.find((p) => p.customer_product_code === line.customer_product_code);
    const allergen = resolveAllergen(catalogMatch);
    a5Print.requestPrint([{
      lineId: line.id,
      boxesPerPallet: catalogMatch?.default_boxes_per_pallet ?? null,
      baseItem: {
        depositDate: selectedDoc?.expected_arrival_date,
        customerName: selectedDoc?.customer?.customer_name ?? selectedDoc?.customer?.name ?? selectedDoc?.contact_name ?? '',
        productCode: line.customer_product_code ?? line.internal_product_code ?? '',
        productName: line.product_name,
        lotNo: line.lot_no,
        mfgDate: line.mfg_date,
        expDate: line.exp_date,
        trackingCode: line.tracking_code ?? '-',
        lotBoxes: line.actual_boxes ?? line.expected_boxes ?? 0,
        lotWeight: line.actual_weight ?? line.expected_weight ?? null,
        allergenStatus: allergen.status,
        allergenText: allergen.text,
      },
    }]);
  }

  function handlePrintSticker(line, event) {
    event.stopPropagation();
    const catalogMatch = catalogProducts.find((p) => p.customer_product_code === line.customer_product_code);
    const locationCode = locations.find((loc) => loc.id === line.location_id)?.code;
    const quantityParts = [];
    if (line.actual_boxes ?? line.expected_boxes) quantityParts.push(`${Number(line.actual_boxes ?? line.expected_boxes).toLocaleString()} กล่อง`);
    if (line.actual_weight ?? line.expected_weight) quantityParts.push(`${formatFixed2(line.actual_weight ?? line.expected_weight)} กก.`);
    printSticker({
      depositDate: selectedDoc?.expected_arrival_date,
      customerName: selectedDoc?.customer?.customer_name ?? selectedDoc?.customer?.name ?? selectedDoc?.contact_name ?? '',
      productCode: line.customer_product_code ?? line.internal_product_code ?? '',
      productName: line.product_name,
      lotNo: line.lot_no,
      storageLabel: getTemperatureTypeShortLabel(line.temperature_type),
      quantityLabel: quantityParts.join(' / ') || '-',
      allergenLabel: allergenThermalLabel(resolveAllergen(catalogMatch)),
      mfgDate: line.mfg_date,
      locationCode,
      trackingCode: line.tracking_code ?? '-',
    });
  }

  // Saves ONE pallet allocation for the selected line -- repeatable (staff
  // picks the next pallet/location and adds again) until unallocatedBoxes
  // reaches 0, matching the real physical action of placing one pallet at a
  // time. A row holding several pallets from several lines is now the
  // expected, normal case, so (unlike the old handleSaveLocation this
  // replaces) there's no "this location already has stock, are you sure?"
  // confirmation any more -- the server itself is what actually enforces
  // "this pallet slot is free" (via the (location_id, pallet_no) unique
  // constraint) and "this row isn't over its capacity".
  async function handleAddAllocation() {
    if (!selectedLine || !selectedLocation?.id || !allocPalletNo) return;
    setSaving(true); setSaveError('');
    const palletNo = Number(allocPalletNo);
    const boxesVal = allocBoxes !== '' ? Number(allocBoxes) : null;
    const weightVal = allocWeight !== '' ? Number(allocWeight) : null;

    if (!isOnline) {
      // Queued and replayed by the sync effect above once signal returns --
      // a real collision (someone else took this exact pallet slot while
      // offline) surfaces there as a visible sync failure, not silently.
      await enqueueOfflineAction(LOCATION_UPDATE_ACTION_TYPE, {
        lineId: selectedLine.id, locationId: selectedLocation.id, palletNo, boxes: boxesVal, weight: weightVal,
        // For the "not sure it saved" list, so staff can find the pallet.
        locationCode: selectedLocation.code ?? null,
        productName: selectedLine.product_name ?? selectedLine.customer_product_code ?? null,
      }, { ownerId: activeProfile?.id });
      await refreshPendingSyncCount();

      const nextLines = lines.map((l) => l.id === selectedLine.id ? { ...l, location_id: selectedLocation.id } : l);
      setLines(nextLines);
      const nextSnapshot = { ...snapshotLinesByDocId, [selectedDoc.id]: nextLines };
      setSnapshotLinesByDocId(nextSnapshot);
      saveSnapshot(LOCATION_UPDATE_SNAPSHOT_KEY, { docs, locations, linesByDocId: nextSnapshot, savedAt: snapshotAt });

      setAllocations((prev) => [...prev, {
        id: `pending-${Date.now()}`, locationId: selectedLocation.id, locationCode: selectedLocation.code,
        palletNo, boxes: boxesVal, weight: weightVal, pending: true,
      }]);
      setSaving(false);
      triggerSuccessFeedback();
      setUpdated((prev) => [{ line: selectedLine, location: selectedLocation, palletNo, at: new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }), pending: true }, ...prev]);
      return;
    }

    const result = await addDepositLineLocationAllocation({ lineId: selectedLine.id, locationId: selectedLocation.id, palletNo, boxes: boxesVal, weight: weightVal, actorProfileId: activeProfile?.id });
    setSaving(false);
    if (result.error) { setSaveError(result.error.message ?? 'บันทึกไม่สำเร็จ'); return; }
    triggerSuccessFeedback();
    setPalletWarning(buildPalletAllocationWarning({
      palletAlreadyInUse: result.data?.pallet_already_in_use,
      palletOverCapacity: result.data?.pallet_over_capacity,
      palletNo,
      locationCode: selectedLocation.code,
    }));

    const catalogMatch = catalogProducts.find((p) => p.customer_product_code === selectedLine.customer_product_code);
    const quantityParts = [];
    if (boxesVal) quantityParts.push(`${Number(boxesVal).toLocaleString()} กล่อง`);
    if (weightVal) quantityParts.push(`${formatFixed2(weightVal)} กก.`);
    printSticker({
      depositDate: selectedDoc?.expected_arrival_date,
      customerName: selectedDoc?.customer?.customer_name ?? selectedDoc?.customer?.name ?? selectedDoc?.contact_name ?? '',
      productCode: selectedLine.customer_product_code ?? selectedLine.internal_product_code ?? '',
      productName: selectedLine.product_name,
      lotNo: selectedLine.lot_no,
      storageLabel: getTemperatureTypeShortLabel(selectedLine.temperature_type),
      quantityLabel: quantityParts.join(' / ') || '-',
      allergenLabel: allergenThermalLabel(resolveAllergen(catalogMatch)),
      mfgDate: selectedLine.mfg_date,
      locationCode: buildPalletCode(selectedLocation.code, palletNo),
      trackingCode: selectedLine.tracking_code ?? '-',
    });

    setLines((prev) => prev.map((l) => l.id === selectedLine.id ? { ...l, location_id: selectedLocation.id } : l));
    setUpdated((prev) => [{ line: selectedLine, location: selectedLocation, palletNo, at: new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) }, ...prev]);
    await refreshLineAllocations(selectedLine);
    await refreshPalletSlots(selectedLocation.id);
  }

  // Cancels one saved allocation (e.g. wrong pallet picked) -- the server
  // blocks this and returns a clear error if a withdrawal has already
  // picked from it (see tgd_remove_deposit_line_location_allocation).
  async function handleRemoveAllocation(allocationId) {
    setSaveError('');
    const result = await removeDepositLineLocationAllocation(allocationId);
    if (result.error) { setSaveError(result.error.message ?? 'ยกเลิกไม่สำเร็จ'); return; }
    triggerSuccessFeedback();
    await refreshLineAllocations(selectedLine);
    if (selectedLocation?.id) await refreshPalletSlots(selectedLocation.id);
  }

  const pendingCount = lines.filter((l) => !l.location_id).length;

  // Shown right under the TopBar in both this workflow's screens -- status
  // is the same regardless of whether a document is currently open.
  function renderOfflineStatusBar() {
    if (isOnline && pendingSyncCount === 0 && !syncMessage) return null;
    return (
      <div style={{
        display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8,
        padding: '8px 14px', fontSize: 12, fontWeight: 700,
        background: isOnline ? C.greenLight : '#fef3c7',
        color: isOnline ? C.green : '#92400e',
        borderBottom: `1px solid ${isOnline ? C.greenBorder : '#f59e0b'}`,
      }}>
        <span>
          {isOnline ? (syncing ? <IconLabel icon={RefreshCw} size={12} gap={4}>กำลังซิงค์...</IconLabel> : <IconLabel icon={Circle} size={10} gap={4} iconProps={{ fill: 'currentColor' }}>ออนไลน์</IconLabel>) : <IconLabel icon={Circle} size={10} gap={4} iconProps={{ fill: 'currentColor' }}>ออฟไลน์ — ใช้ข้อมูลที่เตรียมไว้ล่วงหน้า</IconLabel>}
          {!isOnline && snapshotAt && ` (เมื่อ ${new Date(snapshotAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })})`}
        </span>
        {pendingSyncCount > 0 && <span>· รอซิงค์ {pendingSyncCount} รายการ</span>}
        {syncMessage && <span>· {syncMessage}</span>}
      </div>
    );
  }

  if (!selectedDoc) {
    return (
      <div style={{ background: C.bg, height: 'var(--handheld-screen-height)', display: 'flex', justifyContent: 'center', overflow: 'hidden' }}>
      <div style={{ width: '100%', maxWidth: 720, height: 'var(--handheld-screen-height)', display: 'flex', flexDirection: 'column' }}>
        <TopBar title="อัปเดต Location" subtitle="เลือกใบงานที่ต้องการ" onBack={onBack} />
        {renderOfflineStatusBar()}
        <div style={{ padding: '16px 10px', flex: 1, overflowY: 'auto' }}>
          {cameraTrackingEl}
          {/* Scan a box's tracking-code sticker, or type/paste it (e.g. from a hardware scanner gun) -- either jumps straight to its location editor, no need to find the right document first. */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <input
              type="text" value={trackingInputValue}
              onChange={(e) => setTrackingInputValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') submitManualTracking(); }}
              placeholder="พิมพ์รหัสติดตาม..." disabled={trackingScanning}
              style={{
                flex: 1, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 14,
                padding: '12px 14px', fontSize: 14, fontWeight: 700, color: C.text, outline: 'none',
                minHeight: 46, boxSizing: 'border-box',
              }}
            />
            <button type="button" onClick={submitManualTracking} disabled={trackingScanning || !trackingInputValue.trim()}
              style={{
                background: C.gold, color: C.primaryDark, border: 'none', borderRadius: 14,
                padding: '0 18px', fontSize: 14, fontWeight: 800, cursor: 'pointer',
              }}>
              ตกลง
            </button>
          </div>
          <button type="button" onClick={cameraTracking} disabled={trackingScanning}
            style={{
              width: '100%', marginBottom: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
              background: C.headerBg, color: '#fff', border: 'none', borderRadius: 14,
              padding: '14px 12px', fontSize: 14, fontWeight: 800, cursor: 'pointer',
            }}>
            <Camera size={18} aria-hidden="true" />
            {trackingScanning ? 'กำลังค้นหา...' : 'สแกนรหัสติดตาม'}
          </button>
          {trackingScanError && (
            <div style={{ background: C.redLight, border: `1px solid ${C.red}`, color: C.red, borderRadius: 12, padding: '10px 14px', fontSize: 13, fontWeight: 700, marginBottom: 12 }}>
              {trackingScanError}
            </div>
          )}
          {(() => {
            const customerOptions = [...new Map(
              docs.map((d) => ({ id: d.customer_id, name: d.customer?.customer_name || d.customer?.name || d.customer_id }))
                .filter((c) => c.id).map((c) => [c.id, c])
            ).values()];
            const filteredDocs = docs.filter((d) => {
              if (filterCustomer && d.customer_id !== filterCustomer) return false;
              const date = d.expected_arrival_date ?? '';
              if (filterDateFrom && date < filterDateFrom) return false;
              if (filterDateTo && date > filterDateTo) return false;
              return true;
            });
            const hasFilter = filterCustomer || filterDateFrom || filterDateTo;
            return (
              <>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
                  <select value={filterCustomer} onChange={(e) => setFilterCustomer(e.target.value)}
                    style={{ flex: '1 1 160px', background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 12px', fontSize: 13, fontWeight: 700, color: C.text, outline: 'none', minHeight: 46, boxSizing: 'border-box' }}>
                    <option value="">ลูกค้าทุกราย</option>
                    {customerOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                  <DateInputDMY value={filterDateFrom} onChange={(e) => setFilterDateFrom(e.target.value)}
                    style={{ flex: '1 1 130px', background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 12px', fontSize: 13, color: C.text, outline: 'none', minHeight: 46, boxSizing: 'border-box' }} />
                  <DateInputDMY value={filterDateTo} onChange={(e) => setFilterDateTo(e.target.value)}
                    style={{ flex: '1 1 130px', background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 12px', fontSize: 13, color: C.text, outline: 'none', minHeight: 46, boxSizing: 'border-box' }} />
                  {hasFilter && (
                    <button type="button" onClick={() => { setFilterCustomer(''); setFilterDateFrom(''); setFilterDateTo(''); }}
                      style={{ background: C.blueLight, border: `1px solid ${C.border}`, borderRadius: 12, padding: '10px 14px', fontSize: 13, fontWeight: 700, color: C.textSec, cursor: 'pointer' }}>
                      ล้าง
                    </button>
                  )}
                </div>
                {docsLoading ? (
                  <div style={{ textAlign: 'center', padding: 40, color: C.muted, fontWeight: 700 }}>กำลังโหลด...</div>
                ) : filteredDocs.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '60px 24px', background: C.card, borderRadius: 24, marginTop: 8, border: `1px solid ${C.border}`, boxShadow: C.shadow }}>
                    <div style={{ fontSize: 40, marginBottom: 16, opacity: 0.3 }}><MapPin size={40} aria-hidden="true" /></div>
                    <div style={{ fontSize: 18, fontWeight: 800, color: C.text, marginBottom: 8 }}>{hasFilter ? 'ไม่พบใบงานที่ตรงกับเงื่อนไข' : 'ไม่มีใบงานที่รับแล้ว'}</div>
                    <div style={{ fontSize: 14, color: C.muted, fontWeight: 500 }}>ใบงานสถานะ "รับแล้ว" จะปรากฏที่นี่</div>
                  </div>
                ) : (
                  <>
                    <div style={{ marginBottom: 16 }}>
                      <span style={{ fontSize: 14, color: C.textSec, fontWeight: 800 }}>พบ {filteredDocs.length} ใบงาน</span>
                    </div>
                    {filteredDocs.map((doc) => {
                      const summary = docLineSummary[doc.id];
                      const uniqueLots = [...new Set(summary?.lots ?? [])];
                      const uniqueExps = [...new Set(summary?.exps ?? [])].sort();
                      return (
                        <DocCard key={doc.id} onClick={() => pickDoc(doc)}
                          docNo={doc.request_no}
                          statusLabel={getDepositStatusLabel(doc.status, t)}
                          statusColor={C.frost}
                          dateStr={doc.expected_arrival_date ?? '-'}
                          subText={doc.contact_name}
                          customerName={doc.customer?.customer_name || doc.customer?.name || null}
                          lotText={uniqueLots.length ? uniqueLots.join(', ') : null}
                          expText={uniqueExps.length ? uniqueExps[0] + (uniqueExps.length > 1 ? ` +${uniqueExps.length - 1}` : '') : null}
                        />
                      );
                    })}
                  </>
                )}
              </>
            );
          })()}
        </div>
      </div>
      </div>
    );
  }

  return (
    <div style={{ background: C.bg, display: 'flex', justifyContent: 'center' }}>
    <div style={{ width: '100%', maxWidth: 720, height: 'var(--handheld-screen-height)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <TopBar
        title={selectedDoc.request_no}
        subtitle={<IconLabel icon={MapPin} size={14} gap={4}>รอระบุ Location {pendingCount}/{lines.length} รายการ</IconLabel>}
        onBack={() => { setSelectedDoc(null); setLines([]); setSelectedLine(null); setUpdated([]); }}
      />
      {renderOfflineStatusBar()}

      <div style={{ flex: 1, overflowY: 'auto', padding: '16px 10px 280px', background: C.bg }}>
        {linesLoading ? (
          <div style={{ textAlign: 'center', color: C.muted, fontWeight: 700, padding: 40 }}>กำลังโหลด...</div>
        ) : (
          <>
            {updated.length > 0 && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ color: C.green, fontSize: 13, fontWeight: 800, marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.08em' }}>อัปเดตแล้ว ({updated.length})</div>
                {updated.slice(0, 3).map((item, i) => (
                  <div key={i} style={{ background: C.greenLight, borderRadius: 14, padding: '10px 14px', marginBottom: 8, border: `1px solid ${C.greenBorder}`, fontSize: 13 }}>
                    <span style={{ fontWeight: 800, color: C.green, display: 'inline-flex', alignItems: 'center', gap: 4 }}>{item.pending ? <Hourglass size={13} aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}{item.line.product_name}</span>
                    {' → '}
                    <span style={{ color: C.textSec }}>{item.location?.code ? (item.palletNo ? buildPalletCode(item.location.code, item.palletNo) : item.location.code) : 'ไม่ระบุ'}</span>
                    <span style={{ color: C.muted, marginLeft: 8 }}>{item.at}</span>
                    {item.pending && <span style={{ color: '#92400e', marginLeft: 8 }}>(รอซิงค์)</span>}
                  </div>
                ))}
              </div>
            )}

            {lines.map((l, i) => {
              const hasloc = !!l.location_id;
              return (
                <div key={l.id}
                  onClick={() => { setSelectedLine(l); setSelectedLocation(null); setLocZone(''); setLocSide(''); setLocRow(''); setPalletWarning(''); }}
                  style={{
                    background: hasloc ? C.greenLight : C.surface,
                    border: `2px solid ${hasloc ? C.greenBorder : (selectedLine?.id === l.id ? C.frost : C.border)}`,
                    borderRadius: 18, padding: '24px 16px', marginBottom: 12,
                    cursor: 'pointer',
                    boxShadow: C.shadow, transition: 'border-color 0.15s',
                  }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                    <div style={{ flex: '1 1 auto', minWidth: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: 15, color: C.text, marginBottom: 2, overflowWrap: 'break-word', wordBreak: 'break-word' }}>{l.product_name ?? l.customer_product_code}</div>
                      {(l.customer_product_code || l.tracking_code) && (
                        <div style={{ fontSize: 12, color: C.textSec, overflowWrap: 'break-word', wordBreak: 'break-word' }}>
                          {l.customer_product_code && <>รหัสสินค้า: {l.customer_product_code}</>}
                          {l.customer_product_code && l.tracking_code && ' · '}
                          {l.tracking_code && <>รหัสติดตาม: {l.tracking_code}</>}
                        </div>
                      )}
                      <div style={{ fontSize: 12, color: C.textSec, overflowWrap: 'break-word', wordBreak: 'break-word' }}>LOT: {l.lot_no ?? '-'} · รับจริง: {l.actual_boxes ?? l.expected_boxes ?? '-'} กล่อง · วันที่รับ: {selectedDoc.expected_arrival_date ?? '-'}</div>
                    </div>
                    <div style={{ textAlign: 'right', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6, flexShrink: 0 }}>
                      {hasloc ? (
                        <span style={{ color: C.green, fontWeight: 900, fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 3 }}><Check size={14} aria-hidden="true" />{locations.find((loc) => loc.id === l.location_id)?.code ?? l.location_id}</span>
                      ) : (
                        <span style={{ color: C.frost, fontWeight: 700, fontSize: 13, display: 'inline-flex', alignItems: 'center', gap: 4 }}><MapPin size={14} aria-hidden="true" />ระบุ Location</span>
                      )}
                      <button
                        type="button"
                        onClick={(e) => handlePrintSticker(l, e)}
                        style={{
                          background: C.primary, color: '#fff', border: 'none', borderRadius: 10,
                          padding: '6px 10px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                          whiteSpace: 'nowrap', flexShrink: 0,
                        }}
                      >
                        <IconLabel icon={Printer} size={14} gap={4}>พิมพ์สติกเกอร์</IconLabel>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handlePrintA5(l, e)}
                        disabled={a5Print.busy}
                        aria-label="พิมพ์สติกเกอร์ A5"
                        style={{
                          background: '#fff', color: C.primary, border: `2px solid ${C.primary}`, borderRadius: 10,
                          padding: '4px 10px', fontSize: 12, fontWeight: 800, cursor: 'pointer',
                          whiteSpace: 'nowrap', flexShrink: 0,
                        }}
                      >
                        A5
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>

      {selectedLine && (
        <div style={{
          position: 'fixed', bottom: 0, left: '50%', transform: 'translateX(-50%)',
          width: '100%', maxWidth: 720,
          background: C.surface, borderTop: `1px solid ${C.borderLight}`,
          borderTopLeftRadius: 32, borderTopRightRadius: 32,
          boxShadow: '0 -10px 40px rgba(0,0,0,0.08)',
          padding: '20px 10px 32px',
          zIndex: 100, maxHeight: '80vh', overflowY: 'auto',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <div style={{ fontWeight: 900, fontSize: 18, color: C.text }}>ระบุ Location</div>
            <button type="button" onClick={() => setSelectedLine(null)} aria-label="ปิด"
              style={{ background: C.border, border: 'none', borderRadius: 16, width: 36, height: 36, fontSize: 20, color: C.textSec, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><X size={20} aria-hidden="true" /></button>
          </div>
          <div style={{ background: C.blueLight, borderRadius: 14, padding: '12px 14px', marginBottom: 16, fontSize: 13 }}>
            <div style={{ fontWeight: 800, color: C.text }}>{selectedLine.product_name}</div>
            {(selectedLine.customer_product_code || selectedLine.tracking_code) && (
              <div style={{ color: C.textSec, marginTop: 2 }}>
                {selectedLine.customer_product_code && <>รหัสสินค้า: {selectedLine.customer_product_code}</>}
                {selectedLine.customer_product_code && selectedLine.tracking_code && ' · '}
                {selectedLine.tracking_code && <>รหัสติดตาม: {selectedLine.tracking_code}</>}
              </div>
            )}
            <div style={{ color: C.textSec, marginTop: 2 }}>LOT: {selectedLine.lot_no ?? '-'} · รับจริง: {selectedLine.actual_boxes ?? selectedLine.expected_boxes ?? '-'} กล่อง {selectedLine.actual_weight != null ? `· ${selectedLine.actual_weight} กก.` : ''}</div>
            <div style={{ color: '#6b7280', fontSize: 12, marginTop: 4 }}>ยอดรับไม่สามารถแก้ไขได้</div>
          </div>

          {isOnline && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 16 }}>
              {[
                { label: 'จัดเก็บแล้ว', value: `${allocatedBoxes.toLocaleString()} กล่อง`, color: C.green },
                { label: 'เหลือที่ยังไม่ระบุ', value: `${unallocatedBoxes.toLocaleString()} กล่อง`, color: unallocatedBoxes > 0 ? C.amber : C.muted },
                { label: 'คงเหลือพร้อมเบิก', value: `${(availableBalance.availableBoxes ?? 0).toLocaleString()} กล่อง`, color: '#6366f1' },
              ].map((stat) => (
                <div key={stat.label} style={{ background: C.blueLight, borderRadius: 12, padding: '8px 12px' }}>
                  <div style={{ fontSize: 10.5, color: C.muted, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{stat.label}</div>
                  <div style={{ fontSize: 15, fontWeight: 900, color: stat.color }}>{allocLoading ? '…' : stat.value}</div>
                </div>
              ))}
            </div>
          )}

          {allocations.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <div style={{ color: C.textSec, fontSize: 12, fontWeight: 700, marginBottom: 6 }}>จัดเก็บไปแล้ว ({allocations.length} pallet)</div>
              {allocations.map((a) => (
                <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: '8px 12px', marginBottom: 6 }}>
                  <span style={{ fontSize: 13, fontWeight: 700, color: C.text }}>
                    {a.pending && <Hourglass size={13} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} />}{buildPalletCode(a.locationCode ?? '?', a.palletNo)}
                    <span style={{ color: C.muted, fontWeight: 500, marginLeft: 6 }}>{a.boxes ?? '-'} กล่อง{a.weight != null ? ` · ${a.weight} กก.` : ''}</span>
                  </span>
                  {!a.pending && (
                    <button type="button" onClick={() => handleRemoveAllocation(a.id)}
                      style={{ background: C.redLight, color: C.red, border: 'none', borderRadius: 8, padding: '4px 10px', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                      ยกเลิก
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {saveError && (
            <div style={{ padding: '12px 16px', background: C.redLight, borderRadius: 16, color: C.red, fontSize: 14, fontWeight: 700, marginBottom: 16 }}>{saveError}</div>
          )}
          {palletWarning && (
            <div style={{ padding: '10px 14px', background: '#fffbeb', border: '1.5px solid #f59e0b', borderRadius: 14, color: '#92400e', fontSize: 13, fontWeight: 700, marginBottom: 16 }}>{palletWarning}</div>
          )}

          {locations.length > 0 ? (
            <div style={{ marginBottom: 16 }}>
              <div style={{ color: C.textSec, fontSize: 13, fontWeight: 700, marginBottom: 10 }}>
                <IconLabel icon={MapPin} size={14} gap={4}>เพิ่มการจัดเก็บ (เลือกที่ว่างทีละ pallet)</IconLabel>
                {selectedLocation && <span style={{ marginLeft: 8, color: C.green, fontWeight: 900 }}><IconLabel icon={Check} size={14} gap={3}>{selectedLocation.code}</IconLabel></span>}
              </div>
              {useHierarchy && (
                <ZoneChips
                  size="lg"
                  roomGroups={updZone.roomGroups}
                  groupId={updZone.groupId}
                  onPick={(g) => { updZone.setGroupId(g?.id ?? ''); if (g) setLocSide(g.side); setLocRow(''); }}
                />
              )}
              {useHierarchy ? (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 10 }}>
                  <div>
                    <div style={{ fontSize: 11, color: C.muted, fontWeight: 700, marginBottom: 4 }}>ห้อง / โซน</div>
                    <select value={locZone} onChange={(e) => { setLocZone(e.target.value); setLocSide(''); setLocRow(''); }}
                      style={{ width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1.5px solid ${C.border}`, borderRadius: 12, padding: '10px 8px', fontSize: 14, fontWeight: 700, color: C.text, outline: 'none', minHeight: 48 }}>
                      <option value="">— เลือก —</option>
                      {availableZones.map((z) => <option key={z} value={z}>{z}</option>)}
                    </select>
                  </div>
                  <div>
                    <div style={{ fontSize: 11, color: C.muted, fontWeight: 700, marginBottom: 4 }}>ฝั่ง</div>
                    <select value={locSide} onChange={(e) => { setLocSide(e.target.value); setLocRow(''); }}
                      disabled={!locZone}
                      style={{ width: '100%', boxSizing: 'border-box', background: locZone ? C.inputBg : C.borderLight, border: `1.5px solid ${C.border}`, borderRadius: 12, padding: '10px 8px', fontSize: 14, fontWeight: 700, color: locZone ? C.text : C.muted, outline: 'none', minHeight: 48 }}>
                      <option value="">— เลือก —</option>
                      {availableSides.map((s) => <option key={s} value={s}>{formatSideLabel(s)}</option>)}
                    </select>
                  </div>
                  <div>
                    <div style={{ fontSize: 11, color: C.muted, fontWeight: 700, marginBottom: 4 }}>แถว</div>
                    <select value={locRow} onChange={(e) => setLocRow(e.target.value)}
                      disabled={!locSide}
                      style={{ width: '100%', boxSizing: 'border-box', background: locSide ? C.inputBg : C.borderLight, border: `1.5px solid ${C.border}`, borderRadius: 12, padding: '10px 8px', fontSize: 14, fontWeight: 700, color: locSide ? C.text : C.muted, outline: 'none', minHeight: 48 }}>
                      <option value="">— เลือก —</option>
                      {availableRows.map((r) => <option key={r} value={r}>{rowOptionLabel(r, locSide, parsedLocs.find((l) => l.parsed?.room === locZone && l.parsed?.side === locSide && l.parsed?.row === r)?.displayName)}</option>)}
                    </select>
                  </div>
                  <div>
                    <div style={{ fontSize: 11, color: C.muted, fontWeight: 700, marginBottom: 4 }}>เลข Pallet</div>
                    {/* A free number input (not a strict <select>) -- both a
                        duplicate pallet number and one past the row's
                        configured capacity are non-blocking warnings now
                        (see tgd_add_deposit_line_location_allocation), so
                        staff can type in any pallet number a row genuinely
                        needs. Offline, the exact slot is only verified once
                        the queued action syncs back online. */}
                    <input type="number" min="1" list="pallet-options-location-update"
                      value={allocPalletNo} onChange={(e) => setAllocPalletNo(e.target.value)}
                      disabled={!selectedLocation}
                      style={{ width: '100%', boxSizing: 'border-box', background: selectedLocation ? C.inputBg : C.borderLight, border: `1.5px solid ${C.border}`, borderRadius: 12, padding: '10px 8px', fontSize: 14, fontWeight: 700, color: selectedLocation ? C.text : C.muted, outline: 'none', minHeight: 48 }} />
                    <datalist id="pallet-options-location-update">
                      {!isOnline && selectedLocation && <option value="1">1 (ยืนยันตอนซิงค์)</option>}
                      {isOnline && Array.from({ length: palletCapacity }, (_, i) => i + 1)
                        .map((n) => <option key={n} value={n}>{n}{palletTaken.has(n) ? ' (มีของอยู่)' : ''}</option>)}
                    </datalist>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {locations.map((loc) => {
                    const isSel = selectedLocation?.id === loc.id;
                    return (
                      <button key={loc.id} type="button" onClick={() => setSelectedLocation(isSel ? null : loc)}
                        style={{ padding: '10px 14px', borderRadius: 14, border: `2px solid ${isSel ? C.green : C.border}`, background: isSel ? C.greenLight : C.surfaceSolid, color: isSel ? C.green : C.textSec, fontSize: 14, fontWeight: isSel ? 800 : 600, cursor: 'pointer' }}>
                        {loc.sectionCode} · {loc.code}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div style={{ color: C.muted, fontSize: 13, marginBottom: 16 }}>ไม่มีข้อมูล Location ในระบบ</div>
          )}

          {selectedLocation && (
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 16 }}>
              <label style={{ fontSize: 11, color: C.muted, fontWeight: 700 }}>
                จำนวน (กล่อง)
                <input type="number" value={allocBoxes} onChange={(e) => setAllocBoxes(e.target.value)}
                  style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: 4, background: C.inputBg, border: `1.5px solid ${C.border}`, borderRadius: 12, padding: '10px 8px', fontSize: 14, fontWeight: 700, color: C.text, outline: 'none', minHeight: 44 }} />
              </label>
              <label style={{ fontSize: 11, color: C.muted, fontWeight: 700 }}>
                น้ำหนัก (กก.)
                <input type="number" value={allocWeight} onChange={(e) => setAllocWeight(e.target.value)}
                  style={{ display: 'block', width: '100%', boxSizing: 'border-box', marginTop: 4, background: C.inputBg, border: `1.5px solid ${C.border}`, borderRadius: 12, padding: '10px 8px', fontSize: 14, fontWeight: 700, color: C.text, outline: 'none', minHeight: 44 }} />
              </label>
            </div>
          )}

          <button type="button" disabled={!selectedLocation || !allocPalletNo || saving} onClick={handleAddAllocation}
            style={{
              width: '100%', padding: '20px', borderRadius: 20,
              background: (!selectedLocation || !allocPalletNo) ? C.border : C.primary,
              color: (!selectedLocation || !allocPalletNo) ? C.muted : '#fff',
              border: 'none', fontSize: 18, fontWeight: 900, cursor: (!selectedLocation || !allocPalletNo) ? 'not-allowed' : 'pointer',
              boxShadow: 'none',
              transition: 'all 0.2s',
            }}>
            {saving ? <IconLabel icon={Hourglass} size={20} gap={8}>กำลังบันทึก...</IconLabel> : <IconLabel icon={MapPin} size={20} gap={8}>เพิ่มการจัดเก็บ + พิมพ์สติกเกอร์</IconLabel>}
          </button>
        </div>
      )}
    </div>
      {a5Print.dialog}
    </div>
  );
}

// ── Mode select home ──────────────────────────────────────────
function ModeButton({ icon: Icon, title, hint, disabled = false, onClick, testId }) {
  return (
    <button type="button" className="hh-mode" disabled={disabled} onClick={onClick} data-testid={testId}>
      <span className="hh-mode-icon"><Icon size={22} aria-hidden="true" /></span>
      <span className="hh-mode-text">
        <span className="hh-mode-title">{title}</span>
        <span className="hh-mode-hint">{hint}</span>
      </span>
      <ChevronRight size={20} aria-hidden="true" className="hh-mode-chevron" />
    </button>
  );
}

function ModeSelect({ onSelect, isOnline, banner }) {
  const { activeProfile, logout } = useHandheldAuth();
  
  return (
    <div style={{ background: C.bg, minHeight: 'var(--handheld-screen-height)', display: 'flex', justifyContent: 'center' }}>
    <div data-testid="handheld-page" style={{ width: '100%', maxWidth: 720, minHeight: 'var(--handheld-screen-height)', display: 'flex', flexDirection: 'column' }}>
      {/* Header - matches app sidebar branding */}
      <div style={{
        background: C.headerBg,
        padding: 'calc(20px + env(safe-area-inset-top)) 20px 16px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
      }}>
        <div>
          <div style={{ color: C.gold, fontWeight: 700, fontSize: 20 }}>
            TGC Cold Storage
          </div>
          <div style={{ color: 'rgba(255,255,255,0.6)', fontSize: 13, marginTop: 3, fontWeight: 600 }}>
            {activeProfile ? `${activeProfile.displayName || activeProfile.email}` : 'Handheld Scanner'}
          </div>
        </div>

        {activeProfile && (
          <button type="button" onClick={logout} style={{
            background: 'rgba(255,255,255,0.1)',
            border: '1px solid rgba(255,255,255,0.2)',
            borderRadius: 10,
            padding: '8px 16px',
            color: 'rgba(255,255,255,0.85)',
            fontWeight: 700,
            fontSize: 13,
            cursor: 'pointer',
          }}>
            ออกระบบ
          </button>
        )}
      </div>

      {banner}

      <div className="hh-mode-body">
        <HandheldInstallPrompt />
        <div className="hh-mode-heading">เลือกโหมดการทำงาน</div>

        <div className="hh-mode-list">
          <ModeButton
            icon={ArrowDownToLine}
            title="รับเข้า (Receiving)"
            hint={isOnline ? 'รับสินค้าเข้าคลังตามใบงาน' : 'ต้องมีสัญญาณ'}
            disabled={!isOnline}
            onClick={() => onSelect('receive')}
          />
          <ModeButton
            icon={ArrowUpFromLine}
            title="เบิกออก (Picking)"
            hint={isOnline ? 'หยิบสินค้าตามใบขอเบิก' : 'ต้องมีสัญญาณ'}
            disabled={!isOnline}
            onClick={() => onSelect('pick')}
          />
          <ModeButton
            icon={MapPin}
            title="ระบุที่จัดเก็บ (Location)"
            hint={isOnline ? 'ระบุตำแหน่งสินค้าที่รับเข้าแล้ว' : 'ใช้ได้แบบออฟไลน์'}
            onClick={() => onSelect('location')}
          />
          <ModeButton
            icon={ClipboardCheck}
            title="นับสต็อก (Stock Count)"
            hint={isOnline ? 'เดินนับทีละแถว ดูรูปสินค้าเทียบกับของจริง' : 'เริ่มและส่งผลนับต้องมีสัญญาณ'}
            onClick={() => onSelect('count')}
            testId="handheld-mode-count"
          />
        </div>

        {/* Tip card */}
        <div style={{
          background: C.surfaceSolid, borderRadius: 12,
          border: `1px solid ${C.border}`,
          padding: '16px',
        }}>
          <div style={{ color: C.primaryDark, fontSize: 14, fontWeight: 600, marginBottom: 12 }}>
            วิธีใช้งาน
          </div>
          {[
            ['1', 'เลือกโหมดการทำงาน → เลือกใบงาน'],
            ['2', 'สแกนบาร์โค้ด หรือเลือกสินค้าจากรายการ'],
            ['3', 'กรอกจำนวนที่รับ/หยิบ → กดยืนยัน'],
          ].map(([num, text]) => (
            <div key={num} style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 10 }}>
              <div style={{
                width: 24, height: 24, borderRadius: '50%',
                background: C.blueLight, color: C.primaryDark,
                fontSize: 12, fontWeight: 900,
                display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
              }}>{num}</div>
              <span style={{ color: C.textSec, fontSize: 14, lineHeight: 1.5, fontWeight: 500 }}>{text}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
    </div>
  );
}

// ── Main Layout ───────────────────────────────────────────────
const HANDHELD_MODES = ['receive', 'pick', 'location', 'count'];

function HandheldApp() {
  const t = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const requestedMode = searchParams.get('mode');
  const { activeProfile, isLoading } = useHandheldAuth();
  const isOnline = useOnlineStatus();
  // Receiving and Picking need signal to start. A job already open keeps
  // running if signal drops (its form must not vanish), but a reload or a
  // forward step into one while offline lands on the menu instead.
  const shownModeRef = useRef(null);
  const asked = HANDHELD_MODES.includes(requestedMode) ? requestedMode : null;
  const needsSignal = asked === 'receive' || asked === 'pick';
  const mode = needsSignal && !isOnline && shownModeRef.current !== asked ? null : asked;
  shownModeRef.current = mode;
  const queue = useOfflineQueueDrain(activeProfile?.id, mode);

  const openMode = (nextMode) => navigate(`?mode=${nextMode}`, { state: { fromMenu: true } });
  // After a refresh or a deep link there is no menu entry behind this one,
  // so going back in history would leave the handheld altogether.
  const backToMenu = () => {
    if (location.state?.fromMenu) navigate(-1);
    else navigate('/handheld', { replace: true });
  };

  if (isLoading) return <div data-testid="handheld-page" style={{ padding: 40, textAlign: 'center', fontWeight: 700 }}>กำลังโหลด...</div>;
  if (!activeProfile) return <div data-testid="handheld-page" style={{ minHeight: 'var(--handheld-screen-height)', background: '#f8fafb', display: 'flex', justifyContent: 'center' }}><HandheldLoginPage /></div>;

  if (mode === 'count') return <StockCountWorkflow onBack={backToMenu} />;
  if (mode === 'receive') return <ReceivingWorkflow onBack={backToMenu} t={t} />;
  if (mode === 'pick') return <PickingWorkflow onBack={backToMenu} t={t} />;
  if (mode === 'location') return <LocationUpdateWorkflow onBack={backToMenu} t={t} />;
  return (
    <ModeSelect
      onSelect={openMode}
      isOnline={isOnline}
      banner={<OfflineQueueBanner isOnline={queue.isOnline} pending={queue.pending} interrupted={queue.interrupted} lastResult={queue.lastResult} onChanged={queue.refresh} />}
    />
  );
}

export function HandheldPage() {
  return (
    <HandheldProvider>
      <div className="handheld-root">
        <HandheldApp />
      </div>
    </HandheldProvider>
  );
}
