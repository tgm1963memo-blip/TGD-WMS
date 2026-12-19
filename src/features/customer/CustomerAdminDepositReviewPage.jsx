import { AlertTriangle, Check, Plus, Printer } from 'lucide-react';
import { IconLabel } from '../../components/ui/IconLabel.jsx';
import { useTableSort } from '../../hooks/useTableSort.js';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CustomerPortalLiveBanner } from '../../components/customer/CustomerPortalLiveBanner.jsx';
import { CustomerDepositRequestLinesDisplay } from '../../components/customer/CustomerDepositRequestLinesDisplay.jsx';
import { CustomerDepositRequestPrintDocument } from '../../components/customer/CustomerDepositRequestPrintDocument.jsx';
import { CustomerDepositStaffWorkOrderPrint } from '../../components/customer/CustomerDepositStaffWorkOrderPrint.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { LoadingState } from '../../components/ui/LoadingState.jsx';
import { Modal } from '../../components/ui/Modal.jsx';
import { ReportPrintActions } from '../../components/reports/ReportPrintActions.jsx';
import { getCustomerRequestStatusClass } from '../../components/customer/customerRequestStatus.js';
import { getDepositStatusLabel } from '../../utils/customerDepositStatusLabels.js';
import {
  listCustomerDepositRequests,
  listCustomerDepositRequestLines,
  reviewCustomerDepositRequest,
  cancelCustomerDepositRequest,
  recordDepositLineActualReceipt,
  addAdminDepositRequestLine,
  enqueueCustomerDepositNotification,
  enqueueDepositRecountNotification,
  setDepositReceivingTime,
  setDepositReceivingTemperature,
  setDepositOvertime,
  setDepositVehicleRegistration,
} from '../../services/customerDepositRequestService.js';
import { WorkPhaseTimeControl, WorkPhaseTemperatureControl, OvertimeControl, VehicleRegistrationControl, TransportInfoControl, useOvertimeEstimate } from '../../components/customer/WorkPhaseTimeControl.jsx';
import { getR3VehicleRegistration } from '../../utils/vehicleRegistrationUtils.js';
import { mergeDepositRequestsForPrint } from '../../utils/mergeRequestLinesForPrint.js';
import { getDocumentBrandingConfig } from '../../services/documentBrandingService.js';
import { useTranslation } from '../../i18n/languageProvider.jsx';
import { formatDocumentDate } from '../../utils/documentDisplayUtils.js';
import { useUserRole } from '../../features/auth/UserRoleProvider.jsx';
import { hasRoleFunctionWriteAccess } from '../../security/roleFunctionPermissions.js';
import { getTemperatureTypeLabel, TEMPERATURE_TYPE_LABELS } from '../../utils/temperatureTypeLabels.js';

// Mirrors tgd_admin_add_customer_deposit_request_line's status guard —
// staff can add an extra item any time before receipt is confirmed,
// starting from reviewing the customer's initial submission (not just
// later during physical receiving), same "not yet confirmed" boundary the
// per-line recount button already uses on this page.
const ADD_LINE_EXCLUDED_STATUSES = ['RECEIVED_CONFIRMED', 'CUSTOMER_NOTIFIED', 'COMPLETED', 'REJECTED', 'CANCELLED'];
import { printStickers, StickerPageSizeControl, StickerRotationControl, resolveAllergen, allergenThermalLabel } from '../../utils/stickerPrint.jsx';
import { useA5StickerPrint } from '../../components/sticker/A5StickerPrint.jsx';
import { StickerPrintBadge, useStickerPrintSummary } from '../../components/sticker/StickerPrintHistory.jsx';
import { listCustomerProducts } from '../../services/customerProductCatalogService.js';
import { exportCustomerDepositDocumentExcel, exportCustomerDepositDocumentFormExcel } from '../../utils/customerDepositLineExcelUtils.js';
import { DockBookingControl } from '../../components/customer/DockBookingControl.jsx';
import { useDockBookingsMap } from '../../components/customer/useDockBookingsMap.js';
import { formatDockBookingLabel } from '../../utils/dockSlotUtils.js';

const REVIEW_STATUSES = [
  'SUBMITTED_BY_CUSTOMER',
  'ADMIN_REVIEWING',
  'ADMIN_ACCEPTED',
  'WAREHOUSE_RECEIVING',
  'PALLETIZING',
  'COUNT_VARIANCE_REVIEW',
  'ADMIN_RECOUNT_REQUESTED',
  'RECEIVED_CONFIRMED',
  'CUSTOMER_NOTIFIED',
  'CANCELLED',
];

// Requests can only be combined into one printed work order while their
// work order is still active/not yet confirmed — the same status set this
// page already uses for canRequestRecount/canConfirmReceiving.
const BULK_PRINT_ELIGIBLE_STATUSES = ['ADMIN_ACCEPTED', 'WAREHOUSE_RECEIVING', 'PALLETIZING', 'COUNT_VARIANCE_REVIEW', 'ADMIN_RECOUNT_REQUESTED'];

export function CustomerAdminDepositReviewPage() {
  const t = useTranslation();
  const { role: userRole } = useUserRole();
  const canWrite = hasRoleFunctionWriteAccess(userRole, 'receiving');
  const { requestId: routeRequestId } = useParams();
  const [rows, setRows] = useState([]);
  const [lines, setLines] = useState([]);
  const stickerPrintSummary = useStickerPrintSummary(lines.map((l) => l.tracking_code));
  const [linesLoading, setLinesLoading] = useState(false);
  const [catalogProducts, setCatalogProducts] = useState([]);
  const a5Print = useA5StickerPrint();
  const [selectedId, setSelectedId] = useState(routeRequestId ?? '');
  const [detailOpen, setDetailOpen] = useState(!!routeRequestId);
  const [comment, setComment] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [rejectOpen, setRejectOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelComment, setCancelComment] = useState('');
  const [notifyOpen, setNotifyOpen] = useState(false);
  const [notifyNote, setNotifyNote] = useState('');
  const [recountLine, setRecountLine] = useState(null);
  const [recountQty, setRecountQty] = useState('');
  const [recountBoxes, setRecountBoxes] = useState('');
  const [recountNote, setRecountNote] = useState('');
  const [recountTemperatureType, setRecountTemperatureType] = useState('');
  const [recountRequestOpen, setRecountRequestOpen] = useState(false);
  const [recountRequestComment, setRecountRequestComment] = useState('');
  const [addLineOpen, setAddLineOpen] = useState(false);
  const [addLineCode, setAddLineCode] = useState('');
  const [addLineName, setAddLineName] = useState('');
  const [addLineLot, setAddLineLot] = useState('');
  const [addLineBoxes, setAddLineBoxes] = useState('');
  const [addLineWeight, setAddLineWeight] = useState('');
  const [addLineTemp, setAddLineTemp] = useState('');
  const [addLineNote, setAddLineNote] = useState('');
  const [addingLine, setAddingLine] = useState(false);
  const [actionMsg, setActionMsg] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [notifying, setNotifying] = useState(false);
  const [globalSearchText, setGlobalSearchText] = useState('');
  const [selectedLineIds, setSelectedLineIds] = useState(() => new Set());
  const [selectedRequestIds, setSelectedRequestIds] = useState(() => new Set());
  const [mergedPrint, setMergedPrint] = useState(null);
  const [combining, setCombining] = useState(false);
  const isMountedRef = useRef(true);
  useEffect(() => () => { isMountedRef.current = false; }, []);
  const [combineError, setCombineError] = useState('');

  const filteredRows = rows.filter((row) => {
    if (!globalSearchText) return true;
    const lower = globalSearchText.toLowerCase();
    const custName = row.customer?.customer_name || row.customer?.name || row.customer_id;
    return (
      (row.request_no || '').toLowerCase().includes(lower) ||
      (row.status || '').toLowerCase().includes(lower) ||
      (row.vehicle_registration || '').toLowerCase().includes(lower) ||
      (row.contact_name || '').toLowerCase().includes(lower) ||
      (row.contact_phone || '').toLowerCase().includes(lower) ||
      (custName || '').toLowerCase().includes(lower)
    );
  });

  const { sortedData, requestSort, getSortIndicator } = useTableSort(filteredRows);
  const [dockRefreshKey, setDockRefreshKey] = useState(0);
  const dockBookings = useDockBookingsMap('DEPOSIT', rows.map((r) => r.id), dockRefreshKey);

  useEffect(() => {
    let active = true;
    setLoading(true);

    listCustomerDepositRequests({ statusIn: REVIEW_STATUSES }).then((result) => {
      if (!active) return;
      const data = result.data ?? [];
      setRows(data);
      setLoading(false);
      setError(result.error?.message ?? '');
    });

    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (routeRequestId) setSelectedId(routeRequestId);
  }, [routeRequestId]);

  useEffect(() => {
    if (!selectedId && sortedData.length) setSelectedId(sortedData[0].id);
  }, [sortedData, selectedId]);

  useEffect(() => {
    let active = true;
    setSelectedLineIds(new Set());
    if (!selectedId) { setLines([]); setLinesLoading(false); return undefined; }

    // Switching to a different document while the previous one's lines are
    // still in state showed that PREVIOUS document's rows for a moment
    // before this fetch resolved -- confusing since the header above (drawn
    // synchronously from already-loaded row data) already shows the new
    // document. Clear immediately and show a loading state instead of
    // stale data.
    setLines([]);
    setLinesLoading(true);
    listCustomerDepositRequestLines(selectedId).then((result) => {
      if (!active) return;
      setLines(result.data ?? []);
      setLinesLoading(false);
    });

    return () => { active = false; };
  }, [selectedId]);

  function openDetail(id) {
    setSelectedId(id);
    setComment('');
    setActionMsg('');
    setError('');
    setDetailOpen(true);
  }

  const selected = sortedData.find((row) => row.id === selectedId) ?? null;

  // Received weight once recorded, else the declared weight (provisional).
  // Pools this document with the customer's other OT documents of the same
  // work day (minimum charged once per day); refreshKey reloads the pool
  // whenever this document's OT flag/type or line weights change.
  const overtimeEstimate = useOvertimeEstimate({
    customerId: selected?.customer_id,
    requestId: selected?.id,
    requestType: 'DEPOSIT',
    enabled: Boolean(selected?.is_overtime),
    refreshKey: [selected?.is_overtime, selected?.overtime_type, ...lines.map((l) => l.actual_weight ?? l.expected_weight)].join('|'),
  });

  // Sticker printing needs each line's allergen text (looked up by
  // customer_product_code, same as CustomerDepositDetailModal's catalog
  // lookup) — deposit request lines don't carry it directly.
  useEffect(() => {
    if (!selected?.customer_id) { setCatalogProducts([]); return undefined; }
    let active = true;
    listCustomerProducts({ customerId: selected.customer_id }).then((result) => {
      if (!active) return;
      setCatalogProducts(result.data ?? []);
    });
    return () => { active = false; };
  }, [selected?.customer_id]);

  const branding = getDocumentBrandingConfig();

  const bulkEligibleRows = sortedData.filter((r) => BULK_PRINT_ELIGIBLE_STATUSES.includes(r.status));
  const selectedRequestRows = sortedData
    .filter((r) => selectedRequestIds.has(r.id))
    .sort((a, b) => new Date(a.created_at ?? 0) - new Date(b.created_at ?? 0));
  const selectedCustomerIds = new Set(selectedRequestRows.map((r) => r.customer_id));
  const hasCustomerMismatch = selectedCustomerIds.size > 1;

  const canOpenWorkOrder = canWrite && selected && ['SUBMITTED_BY_CUSTOMER', 'ADMIN_REVIEWING'].includes(selected.status);
  const canRequestRecount = canWrite && selected && ['ADMIN_ACCEPTED', 'WAREHOUSE_RECEIVING', 'PALLETIZING'].includes(selected.status);
  const allLinesHaveActualQty = lines.length > 0 && lines.every((l) => l.actual_boxes != null && l.actual_weight != null);
  const canConfirmReceiving = canWrite && selected &&
    ['ADMIN_ACCEPTED', 'WAREHOUSE_RECEIVING', 'PALLETIZING', 'COUNT_VARIANCE_REVIEW', 'ADMIN_RECOUNT_REQUESTED'].includes(selected.status) &&
    allLinesHaveActualQty;
  const confirmBlockedReason = canWrite && selected &&
    ['ADMIN_ACCEPTED', 'WAREHOUSE_RECEIVING', 'PALLETIZING', 'COUNT_VARIANCE_REVIEW', 'ADMIN_RECOUNT_REQUESTED'].includes(selected.status) &&
    !allLinesHaveActualQty
    ? 'กรุณาบันทึกจำนวนรับจริงทุกรายการก่อนยืนยัน'
    : '';
  const canReject = canWrite && selected && !['REJECTED', 'COMPLETED', 'RECEIVED_CONFIRMED', 'CUSTOMER_NOTIFIED', 'CANCELLED'].includes(selected.status);
  const canCancel = canWrite && selected && !['COMPLETED', 'RECEIVED_CONFIRMED', 'CUSTOMER_NOTIFIED', 'CANCELLED', 'REJECTED'].includes(selected.status);

  async function handleOpenWorkOrder() {
    if (!selectedId || !selected) return;
    setSubmitting(true);
    setError('');
    setActionMsg('');

    // Step 1: REVIEWING — only if React state thinks it's still SUBMITTED_BY_CUSTOMER.
    // If DB has already moved to ADMIN_REVIEWING (stale React state), the call fails with
    // "ADMIN_REVIEWING" in the error message — we ignore that and continue to ACCEPT.
    if (selected.status === 'SUBMITTED_BY_CUSTOMER') {
      const reviewResult = await reviewCustomerDepositRequest(selectedId, 'REVIEWING', comment);
      if (reviewResult.error) {
        const alreadyReviewing = reviewResult.error.message?.includes('ADMIN_REVIEWING');
        if (!alreadyReviewing) {
          setError(reviewResult.error.message ?? 'Review step failed');
          setSubmitting(false);
          return;
        }
      }
    }

    // Step 2: ACCEPT
    const acceptResult = await reviewCustomerDepositRequest(selectedId, 'ACCEPT', comment);
    setSubmitting(false);
    if (acceptResult.error) {
      setError(acceptResult.error.message ?? 'Open work order failed');
      return;
    }
    const newStatus = acceptResult.data?.status ?? 'WAREHOUSE_RECEIVING';
    setActionMsg(t('admin_work_order_opened'));
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, status: newStatus } : r)));
  }

  async function handleRecordReceivingTime(phase, atOverride) {
    if (!selectedId) return;
    const { data, error } = await setDepositReceivingTime(selectedId, phase, { at: atOverride ?? null });
    if (error) {
      setError(error.message ?? 'บันทึกเวลาไม่สำเร็จ');
      return;
    }
    const atField = phase === 'START' ? 'receiving_started_at' : 'receiving_finished_at';
    const byField = phase === 'START' ? 'receiving_started_by_email' : 'receiving_finished_by_email';
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, [atField]: data.at, [byField]: data.by_email } : r)));
  }

  async function handleSaveReceivingTemperature(field, value) {
    if (!selectedId) return;
    const { data, error } = await setDepositReceivingTemperature(selectedId, field, value);
    if (error) {
      setError(error.message ?? 'บันทึกอุณหภูมิไม่สำเร็จ');
      return;
    }
    const targetField = field === 'GOODS' ? 'goods_temp' : 'truck_temp';
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, [targetField]: data.value } : r)));
  }

  async function handleSaveOvertime(isOvertime, note, overtimeType) {
    if (!selectedId) return;
    const { data, error } = await setDepositOvertime(selectedId, isOvertime, { note, overtimeType });
    if (error) {
      setError(error.message ?? 'บันทึก OT ไม่สำเร็จ');
      return;
    }
    setRows((prev) => prev.map((r) => (r.id === selectedId ? {
      ...r, is_overtime: data.is_overtime, overtime_type: data.overtime_type, overtime_note: data.note, overtime_set_by_email: data.by_email, overtime_set_at: data.at,
    } : r)));
  }

  async function handleSaveVehicleRegistration(value, note) {
    if (!selectedId) return false;
    const { data, error } = await setDepositVehicleRegistration(selectedId, value, note);
    if (error) {
      setError(error.message ?? 'บันทึกทะเบียนรถไม่สำเร็จ');
      return false;
    }
    setRows((prev) => prev.map((r) => (r.id === selectedId ? {
      ...r,
      vehicle_registration: data.vehicle_registration,
      declared_vehicle_registration: data.declared_vehicle_registration,
      vehicle_registration_set_by_email: data.by_email,
      vehicle_registration_set_at: data.at,
    } : r)));
    return true;
  }

  async function handleRequestRecount() {
    if (!selectedId || !selected) return;
    setSubmitting(true);
    setError('');
    setActionMsg('');

    const result = await reviewCustomerDepositRequest(selectedId, 'COUNT_VARIANCE', comment);
    setSubmitting(false);
    if (result.error) {
      setError(result.error.message ?? 'Request recount failed');
      return;
    }
    const newStatus = result.data?.status ?? 'COUNT_VARIANCE_REVIEW';
    setActionMsg('เปิดใบงานตรวจนับใหม่แล้ว');
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, status: newStatus } : r)));
  }

  function openAddLine() {
    setAddLineCode('');
    setAddLineName('');
    setAddLineLot('');
    setAddLineBoxes('');
    setAddLineWeight('');
    setAddLineTemp('');
    setAddLineNote('');
    setError('');
    setAddLineOpen(true);
  }

  async function handleAddLine() {
    if (!selectedId || !addLineCode.trim()) return;
    setAddingLine(true);
    setError('');
    const result = await addAdminDepositRequestLine(selectedId, {
      customerProductCode: addLineCode,
      productName: addLineName || null,
      lotNo: addLineLot || null,
      actualBoxes: addLineBoxes,
      actualWeight: addLineWeight,
      temperatureType: addLineTemp || null,
      note: addLineNote || null,
    });
    setAddingLine(false);
    if (result.error) {
      setError(result.error.message ?? 'เพิ่มรายการไม่สำเร็จ');
      return;
    }
    const linesResult = await listCustomerDepositRequestLines(selectedId);
    setLines(linesResult.data ?? []);
    setActionMsg('เพิ่มรายการสินค้าเรียบร้อย');
    setAddLineOpen(false);
  }

  async function handleConfirmReceiving() {
    if (!selectedId) return;
    setSubmitting(true);
    setError('');
    setActionMsg('');

    const result = await reviewCustomerDepositRequest(selectedId, 'CONFIRM_RECEIPT', comment);
    setSubmitting(false);
    if (result.error) {
      setError(result.error.message ?? 'Confirm receiving failed');
      return;
    }
    const newStatus = result.data?.status ?? 'COMPLETED';
    setActionMsg(t('admin_receiving_confirmed'));
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, status: newStatus } : r)));
    setNotifyNote('');
    setNotifyOpen(true);
  }

  async function handleReject() {
    if (!selectedId) return;
    setSubmitting(true);
    setError('');
    const result = await reviewCustomerDepositRequest(selectedId, 'REJECT', rejectReason || comment);
    setSubmitting(false);
    if (result.error) {
      setError(result.error.message ?? 'Reject failed');
      return;
    }
    const newStatus = result.data?.status ?? 'REJECTED';
    setActionMsg(getDepositStatusLabel(newStatus, t) || newStatus);
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, status: newStatus } : r)));
    setRejectOpen(false);
    setRejectReason('');
  }

  async function handleCancel() {
    if (!selectedId) return;
    setSubmitting(true);
    setError('');
    const result = await cancelCustomerDepositRequest(selectedId, cancelComment || null);
    setSubmitting(false);
    if (result.error) {
      setError(result.error.message ?? 'Cancel failed');
      return;
    }
    const newStatus = result.data?.status ?? 'CANCELLED';
    setActionMsg('ยกเลิกเอกสารแล้ว');
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, status: newStatus } : r)));
    setCancelOpen(false);
    setCancelComment('');
  }

  async function handleNotifyCustomer() {
    if (!selected) return;
    setNotifying(true);
    setError('');
    const result = await enqueueCustomerDepositNotification(
      selected.id,
      selected.customer_id,
      selected.request_no,
      selected.created_by_email ?? null,
      notifyNote || null,
    );
    setNotifying(false);
    if (result.error) {
      setError(result.error.message ?? 'Notification failed');
      return;
    }
    setActionMsg(t('admin_notify_customer'));
    setNotifyOpen(false);
  }

  async function handleSendRecountNotification() {
    if (!selected) return;
    setNotifying(true);
    setError('');
    const result = await enqueueDepositRecountNotification(
      selected.id,
      selected.customer_id,
      selected.request_no,
      selected.created_by_email ?? null,
    );
    setNotifying(false);
    if (result.error) {
      setError(result.error.message ?? 'ส่งแจ้งเตือนไม่สำเร็จ');
      return;
    }
    setActionMsg('ส่งคำขอตรวจนับใหม่ไปยัง Admin คลังแล้ว');
    setRecountRequestOpen(false);
    setRecountRequestComment('');
  }

  function toggleLineSelected(lineId) {
    setSelectedLineIds((prev) => {
      const next = new Set(prev);
      if (next.has(lineId)) next.delete(lineId); else next.add(lineId);
      return next;
    });
  }

  function toggleSelectAllLines(candidateLines) {
    setSelectedLineIds((prev) => {
      const selectableIds = candidateLines.map((l) => l.id);
      const allSelected = selectableIds.length > 0 && selectableIds.every((id) => prev.has(id));
      return allSelected ? new Set() : new Set(selectableIds);
    });
  }

  function toggleRequestSelected(id) {
    setSelectedRequestIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function toggleSelectAllRequests(candidateRows) {
    setSelectedRequestIds((prev) => {
      const selectableIds = candidateRows.map((r) => r.id);
      const allSelected = selectableIds.length > 0 && selectableIds.every((id) => prev.has(id));
      return allSelected ? new Set() : new Set(selectableIds);
    });
  }

  function clearMergedPrint() {
    setMergedPrint(null);
    setSelectedRequestIds(new Set());
    setCombineError('');
  }

  async function handleCombineSelected(selectedRequestRows) {
    if (selectedRequestRows.length < 2) return;
    setCombining(true);
    setCombineError('');
    const results = await Promise.all(selectedRequestRows.map((r) => listCustomerDepositRequestLines(r.id)));
    if (!isMountedRef.current) return;
    const failed = results.find((r) => r.error);
    if (failed) {
      setCombineError(failed.error.message ?? 'โหลดรายการไม่สำเร็จ');
      setCombining(false);
      return;
    }
    const emptyIndex = results.findIndex((r) => (r.data ?? []).length === 0);
    if (emptyIndex !== -1) {
      const emptyRequest = selectedRequestRows[emptyIndex];
      setCombineError(`เอกสาร ${emptyRequest.request_no ?? emptyRequest.id} ไม่มีรายการสินค้า — กรุณาเอาออกจากการเลือกก่อนรวม`);
      setCombining(false);
      return;
    }
    const entries = selectedRequestRows.map((r, i) => ({
      header: {
        ...r,
        customer_name: r.customer?.customer_name || r.customer?.name || null,
        customer_address: r.customer?.address ?? null,
        contact_fax: r.customer?.fax ?? null,
      },
      lines: results[i].data ?? [],
    }));
    setMergedPrint(mergeDepositRequestsForPrint(entries));
    setCombining(false);
  }

  function buildReviewStickerItem(l) {
    const quantityParts = [];
    if (l.actual_boxes != null) quantityParts.push(`${l.actual_boxes} กล่อง`);
    if (l.actual_weight != null) quantityParts.push(`${Number(l.actual_weight).toLocaleString('th-TH')} กก.`);
    const catalogMatch = catalogProducts.find((p) => p.customer_product_code === l.customer_product_code);
    return {
      depositDate: selected?.last_action_at ?? selected?.expected_arrival_date ?? null,
      customerName: selected?.customer?.customer_name || selected?.customer?.name || '',
      productName: l.product_name ?? l.customer_product_code ?? '-',
      productCode: l.customer_product_code ?? l.internal_product_code ?? '',
      quantityLabel: quantityParts.join(' / ') || '-',
      locationCode: l.location?.location_code ?? '-',
      trackingCode: l.tracking_code ?? '',
      allergenLabel: allergenThermalLabel(resolveAllergen(catalogMatch)),
    };
  }

  function handlePrintSelectedStickers() {
    const items = lines.filter((l) => selectedLineIds.has(l.id)).map(buildReviewStickerItem);
    if (!items.length) return;
    printStickers(items);
  }

  function handlePrintSelectedA5() {
    const entries = lines.filter((l) => selectedLineIds.has(l.id)).map((l) => {
      const catalogMatch = catalogProducts.find((p) => p.customer_product_code === l.customer_product_code);
      const allergen = resolveAllergen(catalogMatch);
      return {
        lineId: l.id,
        boxesPerPallet: catalogMatch?.default_boxes_per_pallet ?? null,
        baseItem: {
          ...buildReviewStickerItem(l),
          lotNo: l.lot_no,
          mfgDate: l.mfg_date,
          expDate: l.exp_date,
          lotBoxes: l.actual_boxes ?? l.expected_boxes ?? 0,
          lotWeight: l.actual_weight ?? l.expected_weight ?? null,
          allergenStatus: allergen.status,
          allergenText: allergen.text,
        },
      };
    });
    a5Print.requestPrint(entries);
  }

  if (loading) {
    return (
      <section className="page-shell customer-portal-page" data-testid="customer-admin-deposit-review-page">
        <LoadingState />
      </section>
    );
  }

  return (
    <section className="page-shell customer-portal-page" data-testid="customer-admin-deposit-review-page">
      <PageHeader
        title={t('admin_deposit_review_title')}
        description={t('admin_deposit_review_description')}
        actions={(
          <Link className="btn btn-secondary" to="/handheld">
            {t('handheld_receiving_go')}
          </Link>
        )}
      />
      <CustomerPortalLiveBanner />
      {actionMsg ? <div className="alert-success-panel" role="status">{actionMsg}</div> : null}
      {error ? <div className="banner banner-danger" role="alert">{error}</div> : null}

      {/* List table — hidden when accessed via direct requestId link (prevents duplicate list) */}
      <div className="table-card" style={{ display: routeRequestId ? 'none' : undefined }}>
        <div className="table-card-header" style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
          <h3 style={{ margin: 0 }}>{t('admin_deposit_review_table_title')}</h3>
          <div style={{ flex: '1 1 200px', maxWidth: '300px' }}>
            <input
              type="text"
              className="form-control"
              placeholder="ค้นหา (ทุกคอลัมน์)..."
              value={globalSearchText}
              onChange={(e) => setGlobalSearchText(e.target.value)}
            />
          </div>
        </div>
        {selectedRequestIds.size > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: '10px 20px', background: 'var(--color-surface-muted)', borderBottom: '1px solid var(--tgd-border)' }}>
            <span>{selectedRequestIds.size} รายการที่เลือก</span>
            {hasCustomerMismatch && (
              <span className="banner banner-danger" style={{ padding: '2px 8px' }}>ไม่สามารถรวมเอกสารจากลูกค้าต่างกันได้</span>
            )}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={selectedRequestRows.length < 2 || hasCustomerMismatch || combining}
              onClick={() => handleCombineSelected(selectedRequestRows)}
            >
              {combining ? 'กำลังรวม...' : 'รวมเป็นใบงานเดียว'}
            </button>
            <button type="button" className="btn btn-sm" onClick={clearMergedPrint}>ล้างการเลือก</button>
            {combineError && <span className="banner banner-danger" style={{ padding: '2px 8px' }}>{combineError}</span>}
          </div>
        )}
        {mergedPrint && (
          <div style={{ padding: '10px 20px', borderBottom: '1px solid var(--tgd-border)' }}>
            <ReportPrintActions
              disabled={false}
              orientation="landscape"
              title={`${mergedPrint.header.request_no} — ${t('admin_staff_work_order')}`}
              renderReport={(language) => (
                <CustomerDepositStaffWorkOrderPrint
                  branding={branding}
                  header={mergedPrint.header}
                  language={language}
                  lines={mergedPrint.lines}
                />
              )}
            />
            <button
              type="button"
              className="btn btn-sm"
              style={{ marginLeft: 8 }}
              onClick={() => exportCustomerDepositDocumentExcel(mergedPrint.header, mergedPrint.lines)}
            >
              ดาวน์โหลด Excel
            </button>
            <button
              type="button"
              className="btn btn-sm"
              style={{ marginLeft: 8 }}
              onClick={() => exportCustomerDepositDocumentFormExcel(mergedPrint.header, mergedPrint.lines)}
            >
              ดาวน์โหลด Excel (แบบฟอร์ม)
            </button>
          </div>
        )}
        <div className="responsive-table">
          <table className="data-table admin-deposit-review-table" data-testid="admin-deposit-review-table">
            <colgroup>
              <col className="admin-deposit-review-table__select-col" />
              <col className="admin-deposit-review-table__request-col" />
              <col className="admin-deposit-review-table__customer-col" />
              <col className="admin-deposit-review-table__status-col" />
              <col className="admin-deposit-review-table__date-col" />
              <col className="admin-deposit-review-table__contact-col" />
              <col className="admin-deposit-review-table__phone-col" />
              <col className="admin-deposit-review-table__note-col" />
              <col className="admin-deposit-review-table__action-col" />
            </colgroup>
            <thead>
              <tr>
                <th className="admin-deposit-review-table__select-cell">
                  <input
                    type="checkbox"
                    aria-label="เลือกทั้งหมด"
                    checked={bulkEligibleRows.length > 0 && bulkEligibleRows.every((r) => selectedRequestIds.has(r.id))}
                    onChange={() => toggleSelectAllRequests(bulkEligibleRows)}
                  />
                </th>
                <th onClick={() => requestSort('request_no')} style={{ cursor: 'pointer' }}>{t('customer_col_request_no')} {getSortIndicator('request_no')}</th>
                <th onClick={() => requestSort('customer_id')} style={{ cursor: 'pointer' }}>ลูกค้า {getSortIndicator('customer_id')}</th>
                <th onClick={() => requestSort('status')} style={{ cursor: 'pointer' }}>{t('customer_col_status')} {getSortIndicator('status')}</th>
                <th onClick={() => requestSort('expected_arrival_date')} style={{ cursor: 'pointer' }}>{t('customer_field_expected_arrival_date')} {getSortIndicator('expected_arrival_date')}</th>
                <th>ประตู · เวลา</th>
                <th>{t('customer_field_contact_name')}</th>
                <th>เบอร์โทรผู้ติดต่อ</th>
                <th>หมายเหตุ</th>
                <th>{t('catalog_col_actions')}</th>
              </tr>
            </thead>
            <tbody>
              {sortedData.length ? sortedData.map((row) => (
                <tr key={row.id}>
                  <td className="admin-deposit-review-table__select-cell">
                    <input
                      type="checkbox"
                      aria-label={`เลือก ${row.request_no}`}
                      disabled={!BULK_PRINT_ELIGIBLE_STATUSES.includes(row.status)}
                      checked={selectedRequestIds.has(row.id)}
                      onChange={() => toggleRequestSelected(row.id)}
                    />
                  </td>
                  <td className="admin-deposit-review-table__request-cell" title={row.request_no}>{row.request_no}</td>
                  <td className="admin-deposit-review-table__customer-cell">{row.customer?.customer_name || row.customer?.name || row.customer_id}</td>
                  <td>
                    <span className={`status-badge status-badge--${getCustomerRequestStatusClass(row.status)}`}>
                      {getDepositStatusLabel(row.status, t)}
                    </span>
                  </td>
                  <td>{formatDocumentDate(row.expected_arrival_date, { dateOnly: true })}</td>
                  <td className="admin-deposit-review-table__compact-cell">
                    {dockBookings[row.id] ? <span className="dock-slot-chip">{formatDockBookingLabel(dockBookings[row.id])}</span> : '-'}
                  </td>
                  <td className="admin-deposit-review-table__compact-cell">{row.contact_name ?? '-'}</td>
                  <td className="admin-deposit-review-table__compact-cell">{row.contact_phone ?? '-'}</td>
                  <td className="admin-deposit-review-table__note-cell" title={row.note || ''}>{row.note || '-'}</td>
                  <td className="admin-deposit-review-table__action-cell">
                    <button
                      className="btn btn-primary btn-sm"
                      data-testid={`admin-deposit-review-select-${row.id}`}
                      type="button"
                      onClick={() => openDetail(row.id)}
                    >
                      {t('receiving_review_deposit_button')}
                    </button>
                  </td>
                </tr>
              )) : (
                <tr><td colSpan={10}>{t('admin_deposit_review_empty')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Detail popup */}
      <Modal
        isOpen={detailOpen}
        onClose={() => setDetailOpen(false)}
        title={selected?.request_no ?? t('admin_deposit_review_title')}
        size="lg"
        footer={selected ? (
          <div className="action-row">
            {canOpenWorkOrder ? (
              <button
                className="btn btn-primary"
                disabled={submitting}
                onClick={handleOpenWorkOrder}
                type="button"
              >
                {t('admin_open_work_order')}
              </button>
            ) : null}
            {canRequestRecount ? (
              <button
                className="btn btn-warning"
                disabled={submitting}
                onClick={handleRequestRecount}
                type="button"
              >
                ตรวจนับใหม่ หากไม่ตรง
              </button>
            ) : null}
            {selected && ['ADMIN_ACCEPTED', 'WAREHOUSE_RECEIVING', 'PALLETIZING', 'COUNT_VARIANCE_REVIEW', 'ADMIN_RECOUNT_REQUESTED'].includes(selected.status) ? (
              <button
                className="btn btn-primary"
                disabled={submitting || !canConfirmReceiving}
                onClick={handleConfirmReceiving}
                title={confirmBlockedReason}
                type="button"
              >
                {t('admin_confirm_receiving')}
              </button>
            ) : null}
            {canReject ? (
              <button
                className="btn btn-danger"
                disabled={submitting}
                onClick={() => setRejectOpen(true)}
                type="button"
              >
                {t('admin_reject_request')}
              </button>
            ) : null}
            {canCancel ? (
              <button
                className="btn btn-secondary"
                disabled={submitting}
                onClick={() => { setCancelComment(''); setCancelOpen(true); }}
                type="button"
              >
                ยกเลิกเอกสาร
              </button>
            ) : null}
          </div>
        ) : null}
      >
        {selected ? (
          <>
            {actionMsg ? <div className="alert-success-panel" role="status" style={{ marginBottom: 12 }}>{actionMsg}</div> : null}
            {error ? <div className="banner banner-danger" role="alert" style={{ marginBottom: 12 }}>{error}</div> : null}

            {/* Header info */}
            <div className="form-grid" style={{ marginBottom: 16 }}>
              <div>
                <div className="form-label">{t('customer_col_status')}</div>
                <span className={`status-badge status-badge--${getCustomerRequestStatusClass(selected.status)}`}>
                  {getDepositStatusLabel(selected.status, t)}
                </span>
              </div>
              <div>
                <div className="form-label">{t('customer_field_expected_arrival_date')}</div>
                <div>{formatDocumentDate(selected.expected_arrival_date, { dateOnly: true })}</div>
              </div>
              <DockBookingControl
                key={`dock-${selected.id}`}
                type="DEPOSIT"
                requestId={selected.id}
                requestDate={selected.expected_arrival_date}
                userRole={userRole}
                canWrite={canWrite && !['CANCELLED', 'REJECTED', 'ADMIN_REJECTED'].includes(selected.status)}
                onChanged={() => setDockRefreshKey((key) => key + 1)}
              />
              <div>
                <div className="form-label">{t('customer_field_contact_name')}</div>
                <div>{selected.contact_name ?? '-'}</div>
              </div>
              <VehicleRegistrationControl
                label={t('customer_field_vehicle_registration')}
                value={selected.vehicle_registration}
                r3Plate={getR3VehicleRegistration(selected)}
                hasR3={Boolean(selected.requires_r3_document)}
                setByEmail={selected.vehicle_registration_set_by_email}
                canWrite={canWrite && !['CANCELLED', 'REJECTED', 'ADMIN_REJECTED'].includes(selected.status)}
                onSave={handleSaveVehicleRegistration}
              />
              <TransportInfoControl
                key={`transport-${selected.id}`}
                documentType="CUSTOMER_DEPOSIT_REQUEST"
                requestId={selected.id}
                canWrite={canWrite && !['CANCELLED', 'REJECTED', 'ADMIN_REJECTED'].includes(selected.status)}
              />
              <div>
                <div className="form-label">{t('customer_field_r3_document')}</div>
                <div>{selected.requires_r3_document ? <Check size={16} role="img" aria-label="มี" /> : '-'}</div>
              </div>
              <WorkPhaseTimeControl
                canWrite={canWrite}
                startedLabel="เริ่มรับสินค้า"
                finishedLabel="เสร็จสิ้นการรับสินค้า"
                startedAt={selected.receiving_started_at}
                startedByEmail={selected.receiving_started_by_email}
                finishedAt={selected.receiving_finished_at}
                finishedByEmail={selected.receiving_finished_by_email}
                fallbackDate={selected.expected_arrival_date}
                onRecordStart={() => handleRecordReceivingTime('START')}
                onRecordFinish={() => handleRecordReceivingTime('FINISH')}
                onEditStart={(iso) => handleRecordReceivingTime('START', iso)}
                onEditFinish={(iso) => handleRecordReceivingTime('FINISH', iso)}
              />
              <WorkPhaseTemperatureControl
                canWrite={canWrite}
                goodsLabel="อุณหภูมิสินค้า (ตอนรับเข้า)"
                truckLabel="อุณหภูมิรถ/ตู้คอนเทนเนอร์"
                goodsTemp={selected.goods_temp}
                truckTemp={selected.truck_temp}
                onSaveGoods={(value) => handleSaveReceivingTemperature('GOODS', value)}
                onSaveTruck={(value) => handleSaveReceivingTemperature('TRUCK', value)}
              />
              <OvertimeControl
                canWrite={canWrite}
                isOvertime={selected.is_overtime}
                overtimeType={selected.overtime_type}
                note={selected.overtime_note}
                setByEmail={selected.overtime_set_by_email}
                estimate={overtimeEstimate}
                onSave={handleSaveOvertime}
              />
            </div>

            {/* Print actions — single set */}
            <div className="action-row" style={{ marginBottom: 16 }}>
              <ReportPrintActions
                disabled={false}
                orientation="landscape"
                renderReport={(language) => (
                  <CustomerDepositStaffWorkOrderPrint
                    branding={branding}
                    header={selected}
                    language={language}
                    lines={lines}
                  />
                )}
                title={`${selected.request_no} — ${t('admin_staff_work_order')}`}
              />
              <button
                type="button"
                className="btn btn-sm"
                style={{ marginLeft: 8 }}
                data-testid="deposit-detail-export-excel"
                onClick={() => exportCustomerDepositDocumentExcel(selected, lines)}
              >
                ดาวน์โหลด Excel
              </button>
              <button
                type="button"
                className="btn btn-sm"
                style={{ marginLeft: 8 }}
                data-testid="deposit-detail-export-excel-form"
                onClick={() => exportCustomerDepositDocumentFormExcel(selected, lines)}
              >
                ดาวน์โหลด Excel (แบบฟอร์ม)
              </button>
            </div>

            {/* Lines table with actual qty column and recount button */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <h4 style={{ margin: 0 }}>{t('document_lines')}</h4>
                <div style={{ display: 'flex', gap: 8 }}>
                  {canWrite && selected && !ADD_LINE_EXCLUDED_STATUSES.includes(selected.status) ? (
                    <button
                      className="btn btn-secondary btn-sm"
                      type="button"
                      onClick={openAddLine}
                      title="สำหรับกรณีลูกค้าฝากสินค้าเข้ามาผิดรายการ (ไม่ตรงกับที่แจ้งไว้)"
                    >
                      <IconLabel icon={Plus} size={14} gap={6}>เพิ่มรายการ</IconLabel>
                    </button>
                  ) : null}
                  <StickerRotationControl />
                  <StickerPageSizeControl />
                  <button
                    className="btn btn-secondary btn-sm"
                    type="button"
                    disabled={selectedLineIds.size === 0}
                    onClick={handlePrintSelectedStickers}
                  >
                    <IconLabel icon={Printer} size={14} gap={6}>พิมพ์สติกเกอร์ที่เลือก{selectedLineIds.size > 0 ? ` (${selectedLineIds.size})` : ''}</IconLabel>
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    type="button"
                    disabled={selectedLineIds.size === 0 || a5Print.busy}
                    onClick={handlePrintSelectedA5}
                    data-testid="admin-deposit-print-selected-a5"
                  >
                    <IconLabel icon={Printer} size={14} gap={6}>พิมพ์ A5 ที่เลือก{selectedLineIds.size > 0 ? ` (${selectedLineIds.size})` : ''}</IconLabel>
                  </button>
                </div>
              </div>
              <div className="responsive-table">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th style={{ width: 32 }}>
                        <input
                          type="checkbox"
                          checked={lines.filter((l) => l.tracking_code).length > 0
                            && lines.filter((l) => l.tracking_code).every((l) => selectedLineIds.has(l.id))}
                          onChange={() => toggleSelectAllLines(lines.filter((l) => l.tracking_code))}
                          title="เลือกทั้งหมด (เฉพาะรายการที่มีรหัสติดตาม)"
                        />
                      </th>
                      <th>#</th>
                      <th style={{ whiteSpace: 'nowrap' }}>รหัสติดตาม</th>
                      <th>{t('catalog_col_customer_code')}</th>
                      <th>{t('catalog_col_product_name')}</th>
                      <th>{t('customer_col_weight_per_box')}</th>
                      <th>การจัดเก็บ</th>
                      <th>กล่อง (รับจริง / แจ้งฝาก)</th>
                      <th>น้ำหนัก กก. (รับจริง / แจ้งฝาก)</th>
                      <th>หมายเหตุ (Admin)</th>
                      <th>{t('catalog_col_actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {linesLoading ? (
                      <tr><td colSpan={11}><LoadingState /></td></tr>
                    ) : lines.length ? lines.map((line) => (
                      <tr key={line.id}>
                        <td>
                          <input
                            type="checkbox"
                            checked={selectedLineIds.has(line.id)}
                            disabled={!line.tracking_code}
                            title={!line.tracking_code ? 'ไม่มีรหัสติดตาม พิมพ์สติกเกอร์ไม่ได้' : undefined}
                            onChange={() => toggleLineSelected(line.id)}
                          />
                        </td>
                        <td>{line.line_no}</td>
                        <td className="num" style={{ whiteSpace: 'nowrap' }} data-testid="deposit-line-tracking-code">
                          {line.tracking_code ?? '-'}
                          <StickerPrintBadge entry={stickerPrintSummary.get(line.tracking_code)} />
                        </td>
                        <td>{line.customer_product_code ?? '-'}</td>
                        <td>{line.product_name ?? '-'}</td>
                        <td>{line.weight_per_box != null ? Number(line.weight_per_box).toFixed(2) : '-'}</td>
                        <td>{getTemperatureTypeLabel(line.temperature_type)}</td>
                        <td>
                          {line.actual_boxes != null ? (
                            <span style={{ fontWeight: 700, color: 'var(--tgd-success)' }}>
                              {line.actual_boxes}
                            </span>
                          ) : (
                            <span style={{ color: 'var(--tgd-danger)', fontSize: 12, fontWeight: 600 }}><AlertTriangle size={14} role="img" aria-label="ยังไม่ระบุจำนวนรับจริง" style={{ verticalAlign: '-2px' }} /></span>
                          )}
                          <span style={{ color: 'var(--tgd-muted-text)', fontSize: 12 }}> / {line.expected_boxes ?? '-'}</span>
                        </td>
                        <td>
                          {line.actual_weight != null ? (
                            <span style={{ fontWeight: 700, color: 'var(--tgd-success)' }}>
                              {line.actual_weight}
                            </span>
                          ) : (
                            <span style={{ color: 'var(--tgd-muted-text)', fontSize: 12 }}>—</span>
                          )}
                          <span style={{ color: 'var(--tgd-muted-text)', fontSize: 12 }}> / {line.expected_weight ?? '-'}</span>
                        </td>
                        <td>
                          {line.actual_note ? (
                            <span style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>{line.actual_note}</span>
                          ) : (
                            <span style={{ color: 'var(--tgd-muted-text)', fontSize: 12 }}>—</span>
                          )}
                        </td>
                        <td>
                          {!canWrite ? (
                            <span style={{ color: 'var(--tgd-muted-text)', fontSize: 12 }}>—</span>
                          ) : !['RECEIVED_CONFIRMED', 'CUSTOMER_NOTIFIED', 'COMPLETED', 'REJECTED', 'CANCELLED'].includes(selected?.status) ? (
                            <button
                              className="btn btn-secondary btn-sm"
                              type="button"
                              onClick={() => {
                                setRecountLine(line);
                                setRecountBoxes(line.actual_boxes?.toString() ?? line.expected_boxes?.toString() ?? '');
                                setRecountQty(line.actual_weight?.toString() ?? line.expected_weight?.toString() ?? '');
                                setRecountNote(line.actual_note ?? '');
                                setRecountTemperatureType(line.temperature_type ?? '');
                              }}
                            >
                              {t('admin_recount_button')}
                            </button>
                          ) : ['RECEIVED_CONFIRMED', 'CUSTOMER_NOTIFIED'].includes(selected?.status) ? (
                            <button
                              className="btn btn-warning btn-sm"
                              type="button"
                              onClick={() => { setRecountRequestComment(''); setRecountRequestOpen(true); }}
                            >
                              ขอนับใหม่
                            </button>
                          ) : (
                            <span style={{ color: 'var(--tgd-muted-text)', fontSize: 12 }}>—</span>
                          )}
                        </td>
                      </tr>
                    )) : (
                      <tr><td colSpan={11}>{t('customer_request_detail_lines_empty')}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Admin comment */}
            <label className="form-field" style={{ marginBottom: 16 }}>
              <span>{t('admin_review_comment_label')}</span>
              <textarea className="form-control" sortedData={2} value={comment} onChange={(e) => setComment(e.target.value)} />
            </label>

            {/* Warning when confirm is blocked */}
            {confirmBlockedReason ? (
              <div className="banner banner-warning" role="status" style={{ marginBottom: 12 }}>
                <AlertTriangle size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} />{confirmBlockedReason}
              </div>
            ) : null}

            {/* Persistent email notification section */}
            {selected && ['RECEIVED_CONFIRMED', 'CUSTOMER_NOTIFIED'].includes(selected.status) ? (
              <div style={{ marginTop: 16, padding: '12px 16px', background: 'var(--tgd-surface-alt, var(--color-surface-muted))', borderRadius: 8, border: '1px solid var(--tgd-border)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>แจ้งลูกค้าทางอีเมล</div>
                    {selected.status === 'CUSTOMER_NOTIFIED' ? (
                      <span style={{ fontSize: 12, color: 'var(--tgd-success)', fontWeight: 600 }}><IconLabel icon={Check} size={14} gap={4}>ส่งอีเมลแจ้งลูกค้าแล้ว</IconLabel></span>
                    ) : (
                      <span style={{ fontSize: 12, color: 'var(--tgd-warning, #d97706)', fontWeight: 600 }}><IconLabel icon={AlertTriangle} size={14} gap={4}>ยังไม่ได้ส่งอีเมลแจ้งลูกค้า</IconLabel></span>
                    )}
                  </div>
                  <button
                    className="btn btn-secondary btn-sm"
                    disabled={notifying}
                    onClick={() => { setNotifyNote(''); setNotifyOpen(true); }}
                    type="button"
                  >
                    {selected.status === 'CUSTOMER_NOTIFIED' ? 'ส่งอีเมลซ้ำ' : 'ส่งอีเมลแจ้งลูกค้า'}
                  </button>
                </div>
              </div>
            ) : null}
          </>
        ) : null}
      </Modal>

      {/* Reject confirmation modal */}
      <Modal
        isOpen={rejectOpen}
        onClose={() => setRejectOpen(false)}
        title={t('admin_reject_request')}
        size="sm"
        footer={(
          <div className="action-row">
            <button className="btn btn-danger" disabled={submitting} onClick={handleReject} type="button">
              {t('admin_reject_request')}
            </button>
            <button className="btn btn-secondary" onClick={() => setRejectOpen(false)} type="button">
              {t('cancel')}
            </button>
          </div>
        )}
      >
        <label className="form-field">
          <span>{t('admin_reject_reason_label')}</span>
          <textarea
            className="form-control"
            sortedData={3}
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder={t('admin_reject_reason_placeholder')}
          />
        </label>
      </Modal>

      {/* Notify customer after confirm */}
      <Modal
        isOpen={notifyOpen}
        onClose={() => setNotifyOpen(false)}
        title={t('admin_notify_customer_title')}
        size="sm"
        footer={(
          <div className="action-row">
            <button className="btn btn-primary" disabled={notifying} onClick={handleNotifyCustomer} type="button">
              {notifying ? '...' : t('admin_notify_customer')}
            </button>
            <button className="btn btn-secondary" onClick={() => setNotifyOpen(false)} type="button">
              {t('admin_skip_notify')}
            </button>
          </div>
        )}
      >
        <p style={{ marginTop: 0 }}>{t('admin_notify_customer_description')}</p>
        <label className="form-field">
          <span>{t('admin_notify_customer_note_label')}</span>
          <textarea
            className="form-control"
            sortedData={3}
            value={notifyNote}
            onChange={(e) => setNotifyNote(e.target.value)}
            placeholder={t('admin_notify_customer_note_placeholder')}
          />
        </label>
      </Modal>

      {/* Cancel modal */}
      <Modal
        isOpen={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title="ยกเลิกเอกสาร"
        size="sm"
        footer={(
          <div className="action-row">
            <button className="btn btn-danger" disabled={submitting} onClick={handleCancel} type="button">
              ยืนยันยกเลิก
            </button>
            <button className="btn btn-secondary" onClick={() => setCancelOpen(false)} type="button">
              {t('cancel')}
            </button>
          </div>
        )}
      >
        <p style={{ marginTop: 0 }}>เอกสารจะถูกยกเลิกและไม่สามารถนำกลับมาใช้ได้</p>
        <label className="form-field">
          <span>หมายเหตุ (ไม่บังคับ)</span>
          <textarea
            className="form-control"
            sortedData={3}
            value={cancelComment}
            onChange={(e) => setCancelComment(e.target.value)}
            placeholder="ระบุสาเหตุการยกเลิก..."
          />
        </label>
      </Modal>

      {/* Recount request notification modal (for confirmed deposits) */}
      <Modal
        isOpen={recountRequestOpen}
        onClose={() => setRecountRequestOpen(false)}
        title="ขอตรวจนับสินค้าใหม่"
        size="sm"
        footer={(
          <div className="action-row">
            <button className="btn btn-warning" disabled={notifying} onClick={handleSendRecountNotification} type="button">
              {notifying ? '...' : 'ส่งคำขอไปยัง Admin'}
            </button>
            <button className="btn btn-secondary" onClick={() => setRecountRequestOpen(false)} type="button">
              {t('cancel')}
            </button>
          </div>
        )}
      >
        <div className="banner banner-warning" style={{ marginBottom: 12 }}>
          เอกสารนี้ยืนยันแล้ว — การขอตรวจนับใหม่จะส่งแจ้งเตือนให้ Admin คลังตรวจสอบก่อน
        </div>
        <p style={{ marginTop: 0, fontSize: 13 }}>
          ใบฝาก: <strong>{selected?.request_no}</strong>
        </p>
        <label className="form-field">
          <span>เหตุผลที่ขอตรวจนับใหม่</span>
          <textarea
            className="form-control"
            rows={3}
            value={recountRequestComment}
            onChange={(e) => setRecountRequestComment(e.target.value)}
            placeholder="ระบุเหตุผล เช่น ตรวจพบความคลาดเคลื่อนหลังยืนยัน..."
          />
        </label>
      </Modal>

      {/* Recount modal */}
      <Modal
        isOpen={!!recountLine}
        onClose={() => setRecountLine(null)}
        title={t('admin_recount_title')}
        size="sm"
        footer={(
          <div className="action-row">
            <button
              className="btn btn-primary"
              disabled={submitting}
              type="button"
              onClick={async () => {
                if (!recountLine) return;
                setSubmitting(true);
                setError('');
                const result = await recordDepositLineActualReceipt(recountLine.id, {
                  actualBoxes: recountBoxes,
                  actualWeight: recountQty,
                  note: recountNote || null,
                  temperatureType: recountTemperatureType && recountTemperatureType !== recountLine.temperature_type ? recountTemperatureType : null,
                });
                setSubmitting(false);
                if (result.error) {
                  setError(result.error.message ?? 'Save failed');
                  return;
                }
                setLines((prev) => prev.map((l) => l.id === recountLine.id
                  ? {
                      ...l,
                      actual_boxes: Number(recountBoxes) || null,
                      actual_weight: Number(recountQty) || null,
                      actual_note: recountNote || null,
                      temperature_type: result.data?.temperature_type ?? l.temperature_type,
                    }
                  : l));
                setActionMsg(t('admin_recount_saved'));
                setRecountLine(null);
              }}
            >
              {t('save')}
            </button>
            <button className="btn btn-secondary" onClick={() => setRecountLine(null)} type="button">
              {t('cancel')}
            </button>
          </div>
        )}
      >
        {recountLine ? (
          <>
            <p style={{ marginTop: 0 }}>
              <strong>{recountLine.product_name ?? recountLine.customer_product_code}</strong>
            </p>
            <div className="form-grid">
              <label className="form-field">
                <span>{t('admin_received_boxes')}</span>
                <input
                  className="form-control"
                  type="number"
                  min={0}
                  value={recountBoxes}
                  onChange={(e) => setRecountBoxes(e.target.value)}
                />
              </label>
              <label className="form-field">
                <span>{t('admin_received_qty')}</span>
                <input
                  className="form-control"
                  type="number"
                  min={0}
                  value={recountQty}
                  onChange={(e) => setRecountQty(e.target.value)}
                />
              </label>
            </div>
            <label className="form-field" style={{ marginTop: 8 }}>
              <span>วิธีจัดเก็บ (LOT นี้)</span>
              <select
                className="form-control"
                value={recountTemperatureType}
                onChange={(e) => setRecountTemperatureType(e.target.value)}
              >
                {Object.entries(TEMPERATURE_TYPE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
            {recountTemperatureType && recountTemperatureType !== recountLine.temperature_type ? (
              <p className="form-helper" style={{ marginTop: 6, marginBottom: 0 }}>
                <AlertTriangle size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} />การเปลี่ยนวิธีจัดเก็บที่นี่มีผลเฉพาะ LOT นี้เท่านั้น ไม่กระทบค่าเริ่มต้นของสินค้านี้ในแคตตาล็อก
              </p>
            ) : null}
            <label className="form-field" style={{ marginTop: 8 }}>
              <span>หมายเหตุรายบรรทัด (Admin)</span>
              <input
                className="form-control"
                placeholder="บันทึกหมายเหตุสำหรับรายการนี้..."
                value={recountNote}
                onChange={(e) => setRecountNote(e.target.value)}
              />
            </label>
          </>
        ) : null}
      </Modal>

      {/* Add extra line — customer physically deposited an item not on
          their original declared list */}
      <Modal
        isOpen={addLineOpen}
        onClose={() => setAddLineOpen(false)}
        title="เพิ่มรายการสินค้า"
        size="sm"
        footer={(
          <div className="action-row">
            <button
              className="btn btn-primary"
              disabled={addingLine || !addLineCode.trim()}
              onClick={handleAddLine}
              type="button"
            >
              {addingLine ? '...' : t('save')}
            </button>
            <button className="btn btn-secondary" onClick={() => setAddLineOpen(false)} type="button">
              {t('cancel')}
            </button>
          </div>
        )}
      >
        <div className="banner banner-info" style={{ marginBottom: 12 }}>
          สำหรับกรณีลูกค้าฝากสินค้าเข้ามาผิดรายการ (มีสินค้าที่ไม่ตรงกับที่แจ้งไว้ในใบฝากนี้)
        </div>
        <div className="form-grid">
          <label className="form-field">
            <span>รหัสสินค้าลูกค้า *</span>
            <input
              className="form-control"
              value={addLineCode}
              onChange={(e) => setAddLineCode(e.target.value)}
              placeholder="เช่น 3200300000411"
            />
          </label>
          <label className="form-field">
            <span>ชื่อสินค้า (เว้นว่างได้ถ้ามีในแคตตาล็อกลูกค้า)</span>
            <input
              className="form-control"
              value={addLineName}
              onChange={(e) => setAddLineName(e.target.value)}
            />
          </label>
        </div>
        <div className="form-grid">
          <label className="form-field">
            <span>LOT</span>
            <input className="form-control" value={addLineLot} onChange={(e) => setAddLineLot(e.target.value)} />
          </label>
          <label className="form-field">
            <span>การจัดเก็บ</span>
            <select className="form-control" value={addLineTemp} onChange={(e) => setAddLineTemp(e.target.value)}>
              <option value="">-- เว้นว่าง (ใช้ตามแคตตาล็อก) --</option>
              {Object.entries(TEMPERATURE_TYPE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="form-grid">
          <label className="form-field">
            <span>{t('admin_received_boxes')}</span>
            <input
              className="form-control"
              type="number"
              min={0}
              value={addLineBoxes}
              onChange={(e) => setAddLineBoxes(e.target.value)}
            />
          </label>
          <label className="form-field">
            <span>{t('admin_received_qty')}</span>
            <input
              className="form-control"
              type="number"
              min={0}
              value={addLineWeight}
              onChange={(e) => setAddLineWeight(e.target.value)}
            />
          </label>
        </div>
        <label className="form-field" style={{ marginTop: 8 }}>
          <span>หมายเหตุ (Admin)</span>
          <input
            className="form-control"
            placeholder="เช่น ลูกค้าส่งมาผิดรายการ พบระหว่างตรวจนับ..."
            value={addLineNote}
            onChange={(e) => setAddLineNote(e.target.value)}
          />
        </label>
      </Modal>
      {a5Print.dialog}
    </section>
  );
}
