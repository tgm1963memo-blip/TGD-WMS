import { AlertTriangle, Check, Plus, Save, ScrollText } from 'lucide-react';
import { IconLabel } from '../../components/ui/IconLabel.jsx';
import { useTableSort } from '../../hooks/useTableSort.js';
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { RequestProgress } from '../../components/customer/RequestProgress.jsx';
import { CustomerPortalLiveBanner } from '../../components/customer/CustomerPortalLiveBanner.jsx';
import { CustomerWithdrawalRequestPrintDocument } from '../../components/customer/CustomerWithdrawalRequestPrintDocument.jsx';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { LoadingState } from '../../components/ui/LoadingState.jsx';
import { Modal } from '../../components/ui/Modal.jsx';
import { ReportPrintActions } from '../../components/reports/ReportPrintActions.jsx';
import { getCustomerRequestStatusClass } from '../../components/customer/customerRequestStatus.js';
import { getWithdrawalStatusLabel, getLinePickingStatus } from '../../utils/customerWithdrawalStatusLabels.js';
import {
  listCustomerWithdrawalRequests,
  listCustomerWithdrawalRequestLines,
  listWithdrawalLineDetailsForDocs,
  reviewCustomerWithdrawalRequest,
  setWithdrawalConfirmedDispatchDate,
  cancelCustomerWithdrawalRequest,
  adminRecallWithdrawalToSubmitted,
  adminRecallCompletedWithdrawal,
  enqueueCustomerWithdrawalNotification,
  recordWithdrawalLinePick,
  updateWithdrawalLineAdminNote,
  updateWithdrawalLineTemperatureType,
  updateWithdrawalLineSource,
  addAdminWithdrawalRequestLine,
  setWithdrawalDispatchTime,
  setWithdrawalDispatchTemperature,
  setWithdrawalOvertime,
  setWithdrawalVehicleRegistration,
  listWithdrawalR3PermitItems,
  replaceWithdrawalR3PermitItems,
  setWithdrawalR3Document,
  setWithdrawalLineThaw,
} from '../../services/customerWithdrawalRequestService.js';
import { listCustomerProducts, listR3CarcassTypes } from '../../services/customerProductCatalogService.js';
import { WithdrawalR3PermitPanel } from '../../components/customer/WithdrawalR3PermitPanel.jsx';
import { buildCatalogR3Map } from '../../utils/r3PermitComparisonUtils.js';
import { WorkPhaseTimeControl, WorkPhaseTemperatureControl, OvertimeControl, VehicleRegistrationControl, TransportInfoControl, useOvertimeEstimate } from '../../components/customer/WorkPhaseTimeControl.jsx';
import { DispatchPhotoGallery } from '../../components/customer/DispatchPhotoGallery.jsx';
import { getR3VehicleRegistration } from '../../utils/vehicleRegistrationUtils.js';
import { getDocumentBrandingConfig } from '../../services/documentBrandingService.js';
import { useTranslation } from '../../i18n/languageProvider.jsx';
import { formatDocumentDate } from '../../utils/documentDisplayUtils.js';
import { useUserRole } from '../../features/auth/UserRoleProvider.jsx';
import { DockBookingControl } from '../../components/customer/DockBookingControl.jsx';
import { useDockBookingsMap } from '../../components/customer/useDockBookingsMap.js';
import { formatDockBookingLabel } from '../../utils/dockSlotUtils.js';
import { hasRoleFunctionWriteAccess } from '../../security/roleFunctionPermissions.js';
import { mergeWithdrawalRequestsForPrint } from '../../utils/mergeRequestLinesForPrint.js';
import { exportCustomerWithdrawalDocumentExcel, exportCustomerWithdrawalDocumentFormExcel } from '../../utils/customerWithdrawalLineExcelUtils.js';
import { listCustomerDocumentTimelineEvents } from '../../services/customerDocumentTimelineService.js';
import {
  describeAttachmentUploader,
  downloadCustomerDocumentAttachment,
  getCustomerDocumentAttachmentUrl,
  listCustomerDocumentAttachments,
  uploadCustomerDocumentAttachments,
  listWithdrawalDispatchPhotos,
  hasRequiredDispatchPhotos,
} from '../../services/customerDocumentAttachmentService.js';
import { downloadExcelRows } from '../../utils/excelFileUtils.js';
import { TEMPERATURE_TYPE_LABELS } from '../../utils/temperatureTypeLabels.js';

const REVIEW_STATUSES = ['SUBMITTED_BY_CUSTOMER', 'ADMIN_REVIEWING', 'ADMIN_ACCEPTED', 'WAREHOUSE_PICKING', 'COMPLETED', 'DISPATCHED', 'REJECTED', 'CANCELLED'];

// Mirrors CustomerDepositDetailModal's TIMELINE_ACTION_LABELS — same
// tgd_customer_document_timeline_events table, document_type
// CUSTOMER_WITHDRAWAL_REQUEST instead of CUSTOMER_DEPOSIT_REQUEST, with the
// withdrawal-specific review decisions (SEND_TO_PICKING/CONFIRM_DISPATCH)
// in place of the deposit flow's own decision set.
const TIMELINE_ACTION_LABELS = {
  CREATE_DRAFT: 'สร้างร่างเอกสาร',
  UPDATE_DRAFT: 'แก้ไขร่างเอกสาร',
  DELETE_LINE: 'ลบรายการสินค้า',
  SUBMIT: 'ส่งคำขอ',
  RECALL: 'เรียกคืนร่างเอกสาร',
  CANCEL: 'ยกเลิกเอกสาร',
  REVIEW_REVIEWING: 'เริ่มตรวจสอบ',
  REVIEW_ACCEPT: 'เปิดใบงาน (อนุมัติ)',
  REVIEW_REJECT: 'ปฏิเสธคำขอ',
  REVIEW_SEND_TO_PICKING: 'ส่งไปจัดสินค้า (Handheld)',
  REVIEW_CONFIRM_DISPATCH: 'ยืนยันจ่ายออก',
  ADMIN_ADD_LINE: 'เพิ่มรายการสินค้า (Admin)',
  ADMIN_RECALL_COMPLETED: 'เรียกคืนเอกสารที่เสร็จสิ้นแล้ว',
  ADMIN_RECALL_TO_SUBMITTED: 'ถอยกลับเป็นลูกค้าส่ง',
  SET_OVERTIME: 'แก้ไข OT',
  SET_VEHICLE_REGISTRATION: 'แก้ไขทะเบียนรถ',
};

function timelineActionLabel(action) {
  return TIMELINE_ACTION_LABELS[action] ?? action;
}

// Requests can only be combined into one printed work order while their
// work order is still active — same set backing this page's own
// canSendToHandheld/canConfirmWithdrawal checks.
const BULK_PRINT_ELIGIBLE_STATUSES = ['ADMIN_ACCEPTED', 'WAREHOUSE_PICKING'];

// A withdrawal line can only be added while the request is actively being
// worked (already accepted, either awaiting or mid-picking) — matches
// tgd_admin_add_customer_withdrawal_request_line's own status guard.
const ADD_LINE_ELIGIBLE_STATUSES = ['ADMIN_ACCEPTED', 'WAREHOUSE_PICKING'];
// Matches tgd_set_withdrawal_confirmed_dispatch_date's status guard.
const CONFIRM_DATE_ELIGIBLE_STATUSES = ['SUBMITTED_BY_CUSTOMER', 'ADMIN_REVIEWING', 'ADMIN_ACCEPTED', 'WAREHOUSE_PICKING'];
const WITHDRAWAL_LINE_TEMPERATURE_TYPES = ['FROZEN', 'FREEZE', 'CHILLED', 'AMBIENT', 'FREEZE_FROZEN'];
const MAX_R3_ATTACHMENT_SIZE = 10 * 1024 * 1024;
// Mirrors tgd_replace_withdrawal_r3_permit_items' staff lock list.
// The ร.3 paperwork often arrives after dispatch, so staff can still key the
// permit rows in on a COMPLETED withdrawal (warn-only, never affects stock or
// billing). Matches tgd_replace_withdrawal_r3_permit_items' staff guard.
const R3_PERMIT_LOCKED_STATUSES = ['CANCELLED', 'ADMIN_REJECTED'];

// Bangkok calendar date as 'YYYY-MM-DD' — the date the confirm-dispatch
// date picker compares against requested_dispatch_date (also Bangkok).
function bangkokTodayIso() {
  return bangkokDateIso(new Date());
}

function bangkokDateIso(value) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date(value));
}

// Earliest allowed dispatch date: the day the request was created (Bangkok)
// — the RPC rejects anything earlier (20261007090000), except for admin, who
// may key in a request after the fact and backdate it (20261020100000).
// '' means no lower bound.
function earliestDispatchDateIso(request, role) {
  if (role === 'admin') return '';
  return request?.created_at ? bangkokDateIso(request.created_at) : '';
}

// Admin has no lower bound, so flag a date far behind the request's own
// creation day (e.g. a mistyped year) before it lands in a closed period.
const BACKDATE_WARNING_DAYS = 31;

function daysBeforeCreated(request, dateIso) {
  if (!request?.created_at || !dateIso) return 0;
  const created = Date.parse(`${bangkokDateIso(request.created_at)}T00:00:00Z`);
  const picked = Date.parse(`${dateIso}T00:00:00Z`);
  return Math.round((created - picked) / 86400000);
}

function formatAttachmentSize(size) {
  if (size == null) return '-';
  return `${(Number(size) / 1024).toFixed(1)} KB`;
}

export function CustomerAdminWithdrawalReviewPage() {
  const t = useTranslation();
  const { role: userRole } = useUserRole();
  const canWrite = hasRoleFunctionWriteAccess(userRole, 'withdrawal_request');
  const [rows, setRows] = useState([]);
  const [lines, setLines] = useState([]);
  const [linesLoading, setLinesLoading] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [detailOpen, setDetailOpen] = useState(false);
  const [selectedRequestIds, setSelectedRequestIds] = useState(() => new Set());
  const [mergedPrint, setMergedPrint] = useState(null);
  const [combining, setCombining] = useState(false);
  const [combineError, setCombineError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const isMountedRef = useRef(true);
  useEffect(() => () => { isMountedRef.current = false; }, []);
  const [comment, setComment] = useState('');
  // Unsaved edits of the TGC-confirmed dispatch date, per request id.
  const [confirmedDateDrafts, setConfirmedDateDrafts] = useState({});
  const [rejectReason, setRejectReason] = useState('');
  const [rejectOpen, setRejectOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelComment, setCancelComment] = useState('');
  const [recallOpen, setRecallOpen] = useState(false);
  const [recallComment, setRecallComment] = useState('');
  const [recallCompletedOpen, setRecallCompletedOpen] = useState(false);
  const [recallCompletedComment, setRecallCompletedComment] = useState('');
  const [confirmDateOpen, setConfirmDateOpen] = useState(false);
  const [confirmDate, setConfirmDate] = useState('');
  const [notifyOpen, setNotifyOpen] = useState(false);
  const [notifyNote, setNotifyNote] = useState('');
  const [recountLine, setRecountLine] = useState(null);
  const [recountQty, setRecountQty] = useState('');
  const [recountBoxes, setRecountBoxes] = useState('');
  const [recountWeight, setRecountWeight] = useState('');
  const [recountWeightLocked, setRecountWeightLocked] = useState(true);
  const [recounting, setRecounting] = useState(false);
  const [lineAdminNotes, setLineAdminNotes] = useState({});
  const [savingAdminNote, setSavingAdminNote] = useState({});
  const [lineTrackingCodes, setLineTrackingCodes] = useState({});
  const [savingTrackingCode, setSavingTrackingCode] = useState({});
  const [lineProductCodes, setLineProductCodes] = useState({});
  const [savingProductCode, setSavingProductCode] = useState({});
  const [lineLotNos, setLineLotNos] = useState({});
  const [savingLotNo, setSavingLotNo] = useState({});
  const [lineTemperatureTypes, setLineTemperatureTypes] = useState({});
  const [savingTemperatureType, setSavingTemperatureType] = useState({});
  const [addLineOpen, setAddLineOpen] = useState(false);
  const [addLineCode, setAddLineCode] = useState('');
  const [addLineName, setAddLineName] = useState('');
  const [addLineTrackingCode, setAddLineTrackingCode] = useState('');
  const [addLineLot, setAddLineLot] = useState('');
  const [addLineBoxes, setAddLineBoxes] = useState('');
  const [addLineWeight, setAddLineWeight] = useState('');
  const [addLineNote, setAddLineNote] = useState('');
  const [addingLine, setAddingLine] = useState(false);
  const [actionMsg, setActionMsg] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [notifying, setNotifying] = useState(false);
  const [globalSearchText, setGlobalSearchText] = useState('');
  const [filterCustomer, setFilterCustomer] = useState('');
  const [filterStatuses, setFilterStatuses] = useState([]);
  const [statusFilterOpen, setStatusFilterOpen] = useState(false);
  const [filterDateFrom, setFilterDateFrom] = useState('');
  const [filterDateTo, setFilterDateTo] = useState('');
  const [timelineEvents, setTimelineEvents] = useState([]);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [r3Attachments, setR3Attachments] = useState([]);
  const [r3AttachmentFiles, setR3AttachmentFiles] = useState([]);
  const [r3AttachmentError, setR3AttachmentError] = useState('');
  const [uploadingR3Attachment, setUploadingR3Attachment] = useState(false);
  const [r3Types, setR3Types] = useState([]);
  const [r3PermitItems, setR3PermitItems] = useState([]);
  const [r3PermitDirty, setR3PermitDirty] = useState(false);
  const [savingR3Permit, setSavingR3Permit] = useState(false);
  const [r3PermitError, setR3PermitError] = useState('');
  const [r3CatalogMap, setR3CatalogMap] = useState(() => new Map());
  const [savingR3Flag, setSavingR3Flag] = useState(false);
  const [savingThaw, setSavingThaw] = useState({});

  const customerOptions = [...new Map(
    rows
      .map((r) => ({ id: r.customer_id, name: r.customer?.customer_name || r.customer?.name || r.customer_id }))
      .filter((c) => c.id)
      .map((c) => [c.id, c])
  ).values()];

  const filteredRows = rows.filter((row) => {
    if (globalSearchText) {
      const lower = globalSearchText.toLowerCase();
      const custName = row.customer?.customer_name || row.customer?.name || row.customer_id;
      const textMatch = (
        (row.withdrawal_no || '').toLowerCase().includes(lower) ||
        (row.status || '').toLowerCase().includes(lower) ||
        (row.delivery_type || '').toLowerCase().includes(lower) ||
        (row.note || '').toLowerCase().includes(lower) ||
        (row.pickup_contact || '').toLowerCase().includes(lower) ||
        (row.destination || '').toLowerCase().includes(lower) ||
        (custName || '').toLowerCase().includes(lower)
      );
      if (!textMatch) return false;
    }
    if (filterCustomer && row.customer_id !== filterCustomer) return false;
    if (filterStatuses.length && !filterStatuses.includes(row.status)) return false;
    const dispatchDate = row.requested_dispatch_date ?? '';
    if (filterDateFrom && dispatchDate && dispatchDate < filterDateFrom) return false;
    if (filterDateTo && dispatchDate && dispatchDate > filterDateTo) return false;
    return true;
  });

  function toggleStatusFilter(status) {
    setFilterStatuses((prev) => (prev.includes(status) ? prev.filter((s) => s !== status) : [...prev, status]));
  }

  const { sortedData, requestSort, getSortIndicator } = useTableSort(filteredRows);
  const [dockRefreshKey, setDockRefreshKey] = useState(0);
  const dockBookings = useDockBookingsMap('WITHDRAWAL', rows.map((r) => r.id), dockRefreshKey);
  const statusFilterSummary = filterStatuses.length
    ? `${filterStatuses.length} สถานะ`
    : '-- สถานะทุกรายการ --';

  useEffect(() => {
    let active = true;
    setLoading(true);

    listCustomerWithdrawalRequests({ statusIn: REVIEW_STATUSES }).then((result) => {
      if (!active) return;
      const data = result.data ?? [];
      setRows(data);
      const sorted = [...data].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      setSelectedId(sorted[0]?.id ?? '');
      setLoading(false);
      setError(result.error?.message ?? '');
    });

    return () => { active = false; };
  }, []);

  // Re-fetches this request's lines fresh from the DB — including
  // lot_remaining_boxes/weight and picked_boxes/weight, which the printed
  // document relies on to show the balance *after* this withdrawal. Every
  // action below that changes the request's status or a line's picked
  // quantity only patched `rows`/`lines` locally with the new status, never
  // refetching `lines` itself — so a request completed (or picked) without
  // reloading the page kept showing the PRE-withdrawal remaining balance on
  // print, since the print trusts lot_remaining_boxes as already-netted
  // once status is COMPLETED, but that field was never refreshed to match.
  function refreshTimeline(id) {
    if (!id) { setTimelineEvents([]); return; }
    listCustomerDocumentTimelineEvents('CUSTOMER_WITHDRAWAL_REQUEST', id).then((result) => {
      setTimelineEvents(result.data ?? []);
    });
  }

  function refreshR3Attachments(id) {
    if (!id) { setR3Attachments([]); return; }
    listCustomerDocumentAttachments('CUSTOMER_WITHDRAWAL_REQUEST', id).then((result) => {
      setR3Attachments(result.data ?? []);
      if (result.error) setR3AttachmentError(result.error.message ?? 'โหลดไฟล์แนบไม่สำเร็จ');
    });
  }

  async function refreshLines(id) {
    if (!id) { setLines([]); return; }
    const result = await listCustomerWithdrawalRequestLines(id);
    const loadedLines = result.data ?? [];
    setLines(loadedLines);
    const initNotes = {};
    const initTrackingCodes = {};
    const initTemperatureTypes = {};
    loadedLines.forEach((l) => {
      initNotes[l.id] = l.admin_note ?? '';
      initTrackingCodes[l.id] = l.tracking_code ?? '';
      initTemperatureTypes[l.id] = l.temperature_type ?? '';
    });
    setLineAdminNotes(initNotes);
    setLineTrackingCodes(initTrackingCodes);
    setLineTemperatureTypes(initTemperatureTypes);
    // Every action handler that calls refreshLines() after mutating this
    // document also wants its edit/audit log refreshed — folded in here
    // instead of touching each of those call sites individually.
    refreshTimeline(id);
    refreshR3Attachments(id);
  }

  useEffect(() => {
    let active = true;
    setTimelineOpen(false);
    if (!selectedId) { setLines([]); setLinesLoading(false); setTimelineEvents([]); setR3Attachments([]); return undefined; }

    // Switching to a different document while the previous one's lines are
    // still in state showed that PREVIOUS document's rows for a moment
    // before this fetch resolved -- confusing since the header above (drawn
    // synchronously from already-loaded row data) already shows the new
    // document. Clear immediately and show a loading state instead of
    // stale data.
    setLines([]);
    setLinesLoading(true);
    listCustomerWithdrawalRequestLines(selectedId).then((result) => {
      if (!active) return;
      const loadedLines = result.data ?? [];
      setLines(loadedLines);
      setLinesLoading(false);
      const initNotes = {};
      const initTrackingCodes = {};
      const initTemperatureTypes = {};
      loadedLines.forEach((l) => {
        initNotes[l.id] = l.admin_note ?? '';
        initTrackingCodes[l.id] = l.tracking_code ?? '';
        initTemperatureTypes[l.id] = l.temperature_type ?? '';
      });
      setLineAdminNotes(initNotes);
      setLineTrackingCodes(initTrackingCodes);
      setLineTemperatureTypes(initTemperatureTypes);
    });
    refreshTimeline(selectedId);
    refreshR3Attachments(selectedId);

    return () => { active = false; };
  }, [selectedId]);

  useEffect(() => {
    listR3CarcassTypes().then((result) => setR3Types(result.data ?? []));
  }, []);

  // ร.3 permit rows + the customer's catalog ร.3 types (fallback for lines
  // saved before their product had a ร.3 type set).
  const selectedCustomerId = rows.find((r) => r.id === selectedId)?.customer_id ?? null;
  useEffect(() => {
    let active = true;
    setR3PermitItems([]);
    setR3PermitDirty(false);
    setR3PermitError('');
    if (!selectedId) return undefined;
    listWithdrawalR3PermitItems(selectedId).then((result) => {
      if (!active) return;
      if (result.error) { setR3PermitError(result.error.message ?? 'โหลดยอด ร.3 ไม่สำเร็จ'); return; }
      setR3PermitItems((result.data ?? []).map((row) => ({
        r3_no: row.r3_no ?? '',
        r3_carcass_type_code: row.r3_carcass_type_code,
        permitted_kg: row.permitted_kg != null ? String(row.permitted_kg) : '',
      })));
    });
    return () => { active = false; };
  }, [selectedId]);

  useEffect(() => {
    let active = true;
    if (!selectedCustomerId) { setR3CatalogMap(new Map()); return undefined; }
    listCustomerProducts({ customerId: selectedCustomerId }).then((result) => {
      if (active) setR3CatalogMap(buildCatalogR3Map(result.data ?? []));
    });
    return () => { active = false; };
  }, [selectedCustomerId]);

  async function handleSaveR3Permit() {
    if (!selectedId) return;
    setSavingR3Permit(true);
    setR3PermitError('');
    const result = await replaceWithdrawalR3PermitItems(selectedId, r3PermitItems);
    setSavingR3Permit(false);
    if (result.error) {
      setR3PermitError(result.error.message ?? 'บันทึกยอด ร.3 ไม่สำเร็จ');
      return;
    }
    setR3PermitDirty(false);
    refreshTimeline(selectedId);
  }

  function handleR3AttachmentFiles(event) {
    const selectedFiles = Array.from(event.target.files ?? []);
    const oversized = selectedFiles.find((file) => file.size > MAX_R3_ATTACHMENT_SIZE);
    setR3AttachmentError(oversized ? `${oversized.name} เกินขนาดสูงสุด 10MB` : '');
    setR3AttachmentFiles((current) => [
      ...current,
      ...selectedFiles.filter((file) => file.size <= MAX_R3_ATTACHMENT_SIZE),
    ]);
    event.target.value = '';
  }

  async function handleOpenR3Attachment(attachment) {
    const result = await getCustomerDocumentAttachmentUrl(attachment);
    if (result.error || !result.data) {
      setR3AttachmentError(result.error?.message ?? 'เปิดไฟล์แนบไม่สำเร็จ');
      return;
    }
    window.open(result.data, '_blank', 'noopener');
  }

  async function handleDownloadR3Attachment(attachment) {
    const result = await downloadCustomerDocumentAttachment(attachment);
    if (result.error) setR3AttachmentError(result.error.message ?? 'ดาวน์โหลดไฟล์ไม่สำเร็จ');
  }

  async function handleUploadR3Attachments() {
    const selected = rows.find((r) => r.id === selectedId);
    if (!selected || !r3AttachmentFiles.length) return;
    setUploadingR3Attachment(true);
    setR3AttachmentError('');
    const result = await uploadCustomerDocumentAttachments({
      documentType: 'CUSTOMER_WITHDRAWAL_REQUEST',
      documentId: selected.id,
      customerId: selected.customer_id,
      files: r3AttachmentFiles,
      uploadedByEmail: null,
    });
    setUploadingR3Attachment(false);
    if (result.error) {
      setR3AttachmentError(result.error.message ?? 'อัปโหลดใบ ร.3 ไม่สำเร็จ');
      return;
    }
    setR3AttachmentFiles([]);
    setActionMsg('อัปโหลดใบ ร.3 เรียบร้อย');
    refreshR3Attachments(selected.id);
  }

  function openAddLine() {
    setAddLineCode('');
    setAddLineName('');
    setAddLineTrackingCode('');
    setAddLineLot('');
    setAddLineBoxes('');
    setAddLineWeight('');
    setAddLineNote('');
    setError('');
    setAddLineOpen(true);
  }

  async function handleAddLine() {
    if (!selectedId || !addLineCode.trim()) return;
    setAddingLine(true);
    setError('');
    const result = await addAdminWithdrawalRequestLine(selectedId, {
      customerProductCode: addLineCode,
      productName: addLineName || null,
      trackingCode: addLineTrackingCode || null,
      lotNo: addLineLot || null,
      requestedBoxes: addLineBoxes || null,
      requestedWeight: addLineWeight || null,
      note: addLineNote || null,
    });
    setAddingLine(false);
    if (result.error) {
      setError(result.error.message ?? 'เพิ่มรายการไม่สำเร็จ');
      return;
    }
    await refreshLines(selectedId);
    setActionMsg('เพิ่มรายการสินค้าเรียบร้อย');
    setAddLineOpen(false);
  }

  function openDetail(id) {
    setSelectedId(id);
    setComment('');
    setActionMsg('');
    setError('');
    setDetailOpen(true);
  }

  // ?open=<id> (from the Ctrl K search) opens that request once it has loaded.
  const [searchParams, setSearchParams] = useSearchParams();
  const openParam = searchParams.get('open');
  useEffect(() => {
    if (!openParam || !rows.some((row) => row.id === openParam)) return;
    openDetail(openParam);
    setSearchParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openParam, rows]);

  const selected = sortedData.find((row) => row.id === selectedId) ?? null;

  // Picked weight once staff recorded it, else the requested weight (provisional).
  // Pools this document with the customer's other OT documents of the same
  // work day (minimum charged once per day); refreshKey reloads the pool
  // whenever this document's OT flag/type or line weights change.
  const overtimeEstimate = useOvertimeEstimate({
    customerId: selected?.customer_id,
    requestId: selected?.id,
    requestType: 'WITHDRAWAL',
    enabled: Boolean(selected?.is_overtime),
    refreshKey: [selected?.is_overtime, selected?.overtime_type, ...lines.map((l) => l.picked_weight ?? l.requested_weight)].join('|'),
  });

  const bulkEligibleRows = sortedData.filter((r) => BULK_PRINT_ELIGIBLE_STATUSES.includes(r.status));
  const selectedRequestRows = sortedData
    .filter((r) => selectedRequestIds.has(r.id))
    .sort((a, b) => new Date(a.created_at ?? 0) - new Date(b.created_at ?? 0));
  const hasCustomerMismatch = new Set(selectedRequestRows.map((r) => r.customer_id)).size > 1;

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

  async function handleCombineSelected(selectedRows) {
    if (selectedRows.length < 2) return;
    setCombining(true);
    setCombineError('');
    const results = await Promise.all(selectedRows.map((r) => listCustomerWithdrawalRequestLines(r.id)));
    if (!isMountedRef.current) return;
    const failed = results.find((r) => r.error);
    if (failed) {
      setCombineError(failed.error.message ?? 'โหลดรายการไม่สำเร็จ');
      setCombining(false);
      return;
    }
    const emptyIndex = results.findIndex((r) => (r.data ?? []).length === 0);
    if (emptyIndex !== -1) {
      const emptyRequest = selectedRows[emptyIndex];
      setCombineError(`เอกสาร ${emptyRequest.withdrawal_no ?? emptyRequest.id} ไม่มีรายการสินค้า — กรุณาเอาออกจากการเลือกก่อนรวม`);
      setCombining(false);
      return;
    }
    const entries = selectedRows.map((r, i) => ({
      header: {
        ...r,
        customer_name: r.customer?.customer_name || r.customer?.name || null,
        customer_address: r.customer?.address ?? null,
        contact_fax: r.customer?.fax ?? null,
      },
      lines: results[i].data ?? [],
    }));
    setMergedPrint(mergeWithdrawalRequestsForPrint(entries));
    setCombining(false);
  }

  // Exports whichever requests are currently checked, or every row the
  // active filters currently show when nothing's checked — mirrors
  // CustomerDepositNotificationsSection's bulk export. Unlike
  // exportCustomerWithdrawalDocumentExcel (one document's print-formatted
  // layout at a time), this is a flat, filterable multi-document dump for
  // staff who need line-item detail across many requests at once. Lines for
  // every requested document are fetched in one .in() query
  // (listWithdrawalLineDetailsForDocs) instead of one round-trip per
  // document — a live warehouse's unfiltered request list runs into the
  // hundreds (529 in production), and even bounded concurrency over
  // per-document calls (each of which also does its own extra
  // attachRemainingLotBalance round-trips) never completed within 90s.
  async function handleExportExcel(rowsToExport) {
    if (!rowsToExport.length) return;
    setExporting(true);
    setExportError('');
    const linesResult = await listWithdrawalLineDetailsForDocs(rowsToExport.map((r) => r.id));
    if (!isMountedRef.current) return;
    if (linesResult.error) {
      setExportError(linesResult.error.message ?? 'โหลดรายการไม่สำเร็จ');
      setExporting(false);
      return;
    }
    const linesByRequestId = new Map();
    (linesResult.data ?? []).forEach((line) => {
      const key = line.withdrawal_request_id;
      if (!linesByRequestId.has(key)) linesByRequestId.set(key, []);
      linesByRequestId.get(key).push(line);
    });

    const exportRows = rowsToExport.flatMap((request) => {
      const requestLines = linesByRequestId.get(request.id) ?? [];
      const requestFields = {
        เลขที่คำขอ: request.withdrawal_no ?? '',
        ลูกค้า: request.customer?.customer_name || request.customer?.name || request.customer_id || '',
        สถานะ: getWithdrawalStatusLabel(request.status, t),
        วันที่แจ้งเบิก: formatDocumentDate(request.requested_dispatch_date, { dateOnly: true }),
        ปลายทาง: request.destination ?? '',
        ผู้ติดต่อรับสินค้า: request.pickup_contact ?? '',
        หมายเหตุคำขอ: request.note ?? '',
      };
      if (requestLines.length === 0) {
        return [{ ...requestFields, รหัสสินค้า: '', ชื่อสินค้า: '', Lot: '', รหัสติดตาม: '', จำนวนกล่องที่ขอเบิก: '', น้ำหนักที่ขอเบิก: '', จำนวนกล่องที่จ่ายจริง: '', น้ำหนักที่จ่ายจริง: '', หมายเหตุรายการ: '' }];
      }
      return requestLines.map((line) => ({
        ...requestFields,
        รหัสสินค้า: line.customer_product_code ?? '',
        ชื่อสินค้า: line.product_name ?? '',
        Lot: line.lot_no ?? '',
        รหัสติดตาม: line.tracking_code ?? '',
        จำนวนกล่องที่ขอเบิก: line.requested_boxes ?? '',
        น้ำหนักที่ขอเบิก: line.requested_weight ?? '',
        จำนวนกล่องที่จ่ายจริง: line.picked_boxes ?? '',
        น้ำหนักที่จ่ายจริง: line.picked_weight ?? '',
        หมายเหตุรายการ: line.admin_note ?? line.note ?? '',
      }));
    });

    downloadExcelRows(
      exportRows,
      ['เลขที่คำขอ', 'ลูกค้า', 'สถานะ', 'วันที่แจ้งเบิก', 'ปลายทาง', 'ผู้ติดต่อรับสินค้า', 'หมายเหตุคำขอ', 'รหัสสินค้า', 'ชื่อสินค้า', 'Lot', 'รหัสติดตาม', 'จำนวนกล่องที่ขอเบิก', 'น้ำหนักที่ขอเบิก', 'จำนวนกล่องที่จ่ายจริง', 'น้ำหนักที่จ่ายจริง', 'หมายเหตุรายการ'],
      `withdrawal-requests-${new Date().toISOString().slice(0, 10)}.xlsx`,
      'รายการแจ้งเบิก',
      [16, 28, 16, 14, 20, 20, 20, 14, 30, 20, 14, 14, 14, 14, 14, 20],
    );
    setExporting(false);
  }

  const branding = getDocumentBrandingConfig();

  const canOpenWorkOrder = canWrite && selected && ['SUBMITTED_BY_CUSTOMER', 'ADMIN_REVIEWING'].includes(selected.status);
  const canSendToHandheld = canWrite && selected && selected.status === 'ADMIN_ACCEPTED';
  const canEditConfirmedDate = canWrite && selected && CONFIRM_DATE_ELIGIBLE_STATUSES.includes(selected.status);
  const savedConfirmedDate = selected
    ? String(selected.confirmed_dispatch_date ?? selected.requested_dispatch_date ?? '').slice(0, 10)
    : '';
  const confirmedDateValue = (selected && confirmedDateDrafts[selected.id]) ?? savedConfirmedDate;
  const isAccepted = selected && ['ADMIN_ACCEPTED', 'WAREHOUSE_PICKING'].includes(selected.status);
  // A line with BOTH picked_boxes and picked_weight still null was never
  // actually picked/weighed — boxes-only or weight-only is a legitimate
  // real pick (see the handheld page's own lock-weight-to-boxes toggle),
  // only "neither" blocks confirming. Mirrors the same guard the RPC
  // itself now enforces server-side (tgd_review_customer_withdrawal_
  // request) — this page previously had NO check at all here, unlike the
  // handheld picking page's own "complete" button (gated on picked_at),
  // which is how 45 real withdrawal requests reached COMPLETED with every
  // line's picked_boxes/picked_weight still null.
  const allLinesHavePickedQty = lines.length > 0 && lines.every((l) => l.picked_boxes != null || l.picked_weight != null);
  const canConfirmWithdrawal = canWrite && selected && selected.status === 'WAREHOUSE_PICKING' && allLinesHavePickedQty;
  const confirmWithdrawalBlockedReason = canWrite && selected && selected.status === 'WAREHOUSE_PICKING' && !allLinesHavePickedQty
    ? 'กรุณายืนยันจำนวนที่เบิกจริงทุกรายการก่อนยืนยันจ่าย'
    : '';
  // Mirrors tgd_review_customer_withdrawal_request's REJECT transition,
  // which only accepts it from SUBMITTED_BY_CUSTOMER or ADMIN_REVIEWING -
  // showing this button for any later status (e.g. WAREHOUSE_PICKING) let
  // staff fill in a reason and click Reject only to have the RPC always
  // throw "Invalid ... transition" (same bug already fixed on the deposit
  // side). canCancel already covers every one of those later statuses, so
  // narrowing this doesn't remove any capability.
  const canReject = canWrite && selected && ['SUBMITTED_BY_CUSTOMER', 'ADMIN_REVIEWING'].includes(selected.status);
  // Mirrors tgd_admin_recall_withdrawal_to_submitted's guards: allowed
  // until real warehouse work exists (a pick or a started dispatch time).
  // Picking documents / allocations are checked server-side only.
  const recallBlockedReason = lines.some((l) => l.picked_boxes != null || l.picked_weight != null || l.picked_at != null)
    ? 'มีการหยิบสินค้าแล้ว ถอยสถานะไม่ได้'
    : selected?.dispatch_started_at
      ? 'เริ่มบันทึกเวลาจ่ายสินค้าแล้ว ถอยสถานะไม่ได้'
      : '';
  const canRecallToSubmitted = canWrite && selected && ['ADMIN_REVIEWING', 'ADMIN_ACCEPTED', 'WAREHOUSE_PICKING'].includes(selected.status);
  // tgd_admin_recall_completed_withdrawal_request: COMPLETED -> WAREHOUSE_PICKING.
  // The billed-invoice guard is server-side only.
  const canRecallCompleted = canWrite && selected && selected.status === 'COMPLETED';
  const canCancel = canWrite && selected && !['COMPLETED', 'DISPATCHED', 'CANCELLED', 'REJECTED', 'ADMIN_REJECTED'].includes(selected.status);

  // The handheld requires a goods-on-truck photo before loading can be
  // closed; on the web it is a warning only (staff may have photographed it
  // some other way), asked before finishing or confirming dispatch.
  async function confirmCloseWithoutGoodsPhoto() {
    if (!selectedId) return true;
    const { data, error } = await listWithdrawalDispatchPhotos(selectedId);
    if (!error && hasRequiredDispatchPhotos(data ?? [])) return true;
    return window.confirm(
      'ใบเบิกนี้ยังไม่มีรูปสินค้าบนรถ (ปกติถ่ายจากเครื่อง handheld ตอนขึ้นของเสร็จ)\n'
      + 'ต้องการปิดงานโดยไม่มีรูปใช่หรือไม่?',
    );
  }

  async function handleRecordDispatchTime(phase, atOverride) {
    if (!selectedId) return;
    // Editing an already-recorded time is a correction, not closing the job.
    if (phase === 'FINISH' && !atOverride && !(await confirmCloseWithoutGoodsPhoto())) return;
    const { data, error } = await setWithdrawalDispatchTime(selectedId, phase, { at: atOverride ?? null });
    if (error) {
      setError(error.message ?? 'บันทึกเวลาไม่สำเร็จ');
      return;
    }
    const atField = phase === 'START' ? 'dispatch_started_at' : 'dispatch_finished_at';
    const byField = phase === 'START' ? 'dispatch_started_by_email' : 'dispatch_finished_by_email';
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, [atField]: data.at, [byField]: data.by_email } : r)));
  }

  async function handleSaveDispatchTemperature(field, value) {
    if (!selectedId) return;
    const { data, error } = await setWithdrawalDispatchTemperature(selectedId, field, value);
    if (error) {
      setError(error.message ?? 'บันทึกอุณหภูมิไม่สำเร็จ');
      return;
    }
    const targetField = field === 'GOODS' ? 'dispatch_goods_temp' : 'dispatch_truck_temp';
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, [targetField]: data.value } : r)));
  }

  async function handleToggleLineThaw(lineId, nextValue) {
    setSavingThaw((prev) => ({ ...prev, [lineId]: true }));
    const { data, error } = await setWithdrawalLineThaw(lineId, nextValue);
    setSavingThaw((prev) => ({ ...prev, [lineId]: false }));
    if (error) {
      setError(error.message ?? 'บันทึกการละลายไม่สำเร็จ');
      return;
    }
    setLines((prev) => prev.map((l) => (l.id === lineId ? {
      ...l, requires_thaw: data.requires_thaw, thaw_set_by_email: data.by_email,
    } : l)));
    refreshTimeline(selectedId);
  }

  async function handleToggleR3Document(nextValue) {
    if (!selectedId) return;
    setSavingR3Flag(true);
    const { data, error } = await setWithdrawalR3Document(selectedId, nextValue);
    setSavingR3Flag(false);
    if (error) {
      setError(error.message ?? 'บันทึก ร.3 ไม่สำเร็จ');
      return;
    }
    setRows((prev) => prev.map((r) => (r.id === selectedId ? {
      ...r, requires_r3_document: data.requires_r3_document, r3_document_set_by_email: data.by_email, r3_document_set_at: data.at,
    } : r)));
    refreshTimeline(selectedId);
  }

  async function handleSaveOvertime(isOvertime, note, overtimeType) {
    if (!selectedId) return;
    const { data, error } = await setWithdrawalOvertime(selectedId, isOvertime, { note, overtimeType });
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
    const { data, error } = await setWithdrawalVehicleRegistration(selectedId, value, note);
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
    refreshTimeline(selectedId);
    return true;
  }

  // Saves the TGC-confirmed dispatch date. Returns false (and shows the
  // error) on failure. Before ACCEPT this is silent -- the accepted email
  // carries the date; afterwards the RPC emails the customer the change.
  async function saveConfirmedDispatchDate() {
    if (!selected || !confirmedDateValue || confirmedDateValue === savedConfirmedDate) return true;
    const { data, error } = await setWithdrawalConfirmedDispatchDate(selected.id, confirmedDateValue);
    if (error) {
      setError(error.message ?? 'บันทึกวันส่งที่ยืนยันไม่สำเร็จ');
      return false;
    }
    setRows((prev) => prev.map((r) => (r.id === selected.id ? { ...r, confirmed_dispatch_date: data?.confirmed_dispatch_date ?? confirmedDateValue } : r)));
    setConfirmedDateDrafts((prev) => {
      const next = { ...prev };
      delete next[selected.id];
      return next;
    });
    return true;
  }

  async function handleSaveConfirmedDate() {
    setSubmitting(true);
    setError('');
    setActionMsg('');
    const ok = await saveConfirmedDispatchDate();
    setSubmitting(false);
    if (ok) setActionMsg('บันทึกวันส่งที่ยืนยันแล้ว — แจ้งลูกค้าทางอีเมล');
  }

  async function handleOpenWorkOrder() {
    if (!selectedId || !selected) return;
    setSubmitting(true);
    setError('');
    setActionMsg('');

    // Step 1: REVIEWING — only if React state thinks it's still SUBMITTED_BY_CUSTOMER.
    // If DB has already moved to ADMIN_REVIEWING (stale React state), the call fails with
    // "ADMIN_REVIEWING" in the error message — we ignore that and continue to ACCEPT.
    if (selected.status === 'SUBMITTED_BY_CUSTOMER') {
      const reviewResult = await reviewCustomerWithdrawalRequest(selectedId, 'REVIEWING', comment);
      if (reviewResult.error) {
        const alreadyReviewing = reviewResult.error.message?.includes('ADMIN_REVIEWING');
        if (!alreadyReviewing) {
          setError(reviewResult.error.message ?? 'Review step failed');
          setSubmitting(false);
          return;
        }
      }
    }

    // The confirmed date must be stored before ACCEPT so the accepted email
    // carries it (ACCEPT itself defaults it to the requested date).
    if (!(await saveConfirmedDispatchDate())) {
      setSubmitting(false);
      return;
    }

    // Step 2: ACCEPT
    const acceptResult = await reviewCustomerWithdrawalRequest(selectedId, 'ACCEPT', comment);
    if (acceptResult.error) {
      setError(acceptResult.error.message ?? 'Open work order failed');
      setSubmitting(false);
      return;
    }

    // Step 3: SEND_TO_PICKING — auto-send to handheld immediately after accepting
    const pickResult = await reviewCustomerWithdrawalRequest(selectedId, 'SEND_TO_PICKING');
    setSubmitting(false);
    if (pickResult.error) {
      setError(pickResult.error.message ?? 'Send to handheld failed');
      setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, status: acceptResult.data?.status ?? 'ADMIN_ACCEPTED' } : r)));
      await refreshLines(selectedId);
      return;
    }
    const newStatus = pickResult.data?.status ?? 'WAREHOUSE_PICKING';
    setActionMsg(`${t('admin_work_order_opened')} — ${t('admin_sent_to_handheld')}`);
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, status: newStatus } : r)));
    await refreshLines(selectedId);
  }

  async function handleSendToHandheld() {
    if (!selectedId || !selected) return;
    setSubmitting(true);
    setError('');
    setActionMsg('');

    const result = await reviewCustomerWithdrawalRequest(selectedId, 'SEND_TO_PICKING', comment);
    setSubmitting(false);
    if (result.error) {
      setError(result.error.message ?? 'Send to handheld failed');
      return;
    }
    const newStatus = result.data?.status ?? 'WAREHOUSE_PICKING';
    setActionMsg(t('admin_sent_to_handheld'));
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, status: newStatus } : r)));
    await refreshLines(selectedId);
  }

  // Confirming on a different day than the customer asked for usually means
  // the system is being caught up after the goods already left — ask which
  // day the dispatch really happened instead of silently stamping today.
  function handleConfirmWithdrawalClick() {
    if (!selected) return;
    const today = bangkokTodayIso();
    const requested = selected.requested_dispatch_date ? String(selected.requested_dispatch_date).slice(0, 10) : '';
    if (requested && requested !== today) {
      const earliest = earliestDispatchDateIso(selected, userRole);
      const initial = requested < today ? requested : today;
      setConfirmDate(earliest && initial < earliest ? earliest : initial);
      setConfirmDateOpen(true);
      return;
    }
    handleConfirmWithdrawal(null);
  }

  async function handleConfirmWithdrawal(effectiveDate) {
    if (!selectedId) return;
    if (!(await confirmCloseWithoutGoodsPhoto())) return;
    setSubmitting(true);
    setError('');
    setActionMsg('');

    const result = await reviewCustomerWithdrawalRequest(selectedId, 'CONFIRM_DISPATCH', comment, effectiveDate);
    setSubmitting(false);
    setConfirmDateOpen(false);
    if (result.error) {
      setError(result.error.message ?? 'Confirm withdrawal failed');
      return;
    }
    const newStatus = result.data?.status ?? 'COMPLETED';
    setActionMsg(t('admin_withdrawal_confirmed'));
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, status: newStatus } : r)));
    // Refetch before opening the notify/print flow — the printed document
    // shows lines' lot_remaining_boxes/weight as already-netted once status
    // is COMPLETED, so it must reflect this exact withdrawal's own effect,
    // not whatever was cached from before this action ran (see refreshLines).
    await refreshLines(selectedId);
    setNotifyNote('');
    setNotifyOpen(true);
  }

  async function handleReject() {
    if (!selectedId) return;
    setSubmitting(true);
    setError('');
    const result = await reviewCustomerWithdrawalRequest(selectedId, 'REJECT', rejectReason || comment);
    setSubmitting(false);
    if (result.error) {
      setError(result.error.message ?? 'Reject failed');
      return;
    }
    const newStatus = result.data?.status ?? 'REJECTED';
    setActionMsg(getWithdrawalStatusLabel(newStatus, t) || newStatus);
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, status: newStatus } : r)));
    await refreshLines(selectedId);
    setRejectOpen(false);
    setRejectReason('');
  }

  async function handleCancel() {
    if (!selectedId) return;
    setSubmitting(true);
    setError('');
    const result = await cancelCustomerWithdrawalRequest(selectedId, cancelComment || null);
    setSubmitting(false);
    if (result.error) {
      setError(result.error.message ?? 'Cancel failed');
      return;
    }
    const newStatus = result.data?.status ?? 'CANCELLED';
    setActionMsg('ยกเลิกเอกสารแล้ว');
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, status: newStatus } : r)));
    await refreshLines(selectedId);
    setCancelOpen(false);
    setCancelComment('');
  }

  async function handleRecallToSubmitted() {
    if (!selectedId) return;
    setSubmitting(true);
    setError('');
    const result = await adminRecallWithdrawalToSubmitted(selectedId, recallComment || null);
    setSubmitting(false);
    if (result.error) {
      setError(result.error.message ?? 'ถอยสถานะไม่สำเร็จ');
      return;
    }
    const newStatus = result.data?.status ?? 'SUBMITTED_BY_CUSTOMER';
    setActionMsg('ถอยกลับเป็นสถานะลูกค้าส่งแล้ว');
    setRows((prev) => prev.map((r) => (r.id === selectedId
      ? { ...r, status: newStatus, reviewed_by_email: null, reviewed_at: null, confirmed_dispatch_date: null, confirmed_dispatch_by_email: null, confirmed_dispatch_at: null }
      : r)));
    await refreshLines(selectedId);
    setRecallOpen(false);
    setRecallComment('');
  }

  async function handleRecallCompleted() {
    if (!selectedId) return;
    setSubmitting(true);
    setError('');
    const result = await adminRecallCompletedWithdrawal(selectedId, recallCompletedComment || null);
    setSubmitting(false);
    if (result.error) {
      setError(result.error.message ?? 'ถอยสถานะไม่สำเร็จ');
      setRecallCompletedOpen(false);
      return;
    }
    const newStatus = result.data?.status ?? 'WAREHOUSE_PICKING';
    setActionMsg('ถอยสถานะกลับเป็นกำลังจัดสินค้าแล้ว');
    setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, status: newStatus } : r)));
    await refreshLines(selectedId);
    setRecallCompletedOpen(false);
    setRecallCompletedComment('');
  }

  async function handleSaveRecount() {
    if (!recountLine) return;
    setRecounting(true);
    setError('');
    const boxes = recountBoxes !== '' ? Number(recountBoxes) : null;
    const weight = recountWeight !== '' ? Number(recountWeight) : null;
    const result = await recordWithdrawalLinePick(recountLine.id, boxes, weight);
    setRecounting(false);
    if (result.error) {
      setError(result.error.message ?? 'บันทึกไม่สำเร็จ');
      return;
    }
    setLines((prev) => prev.map((l) =>
      l.id === recountLine.id
        ? { ...l, picked_boxes: boxes, picked_weight: weight }
        : l
    ));
    // Also refresh lot_remaining_boxes/weight in the background — a recount
    // changes what's actually been taken, which the printed document's
    // remaining-balance figure depends on (see refreshLines).
    refreshLines(selectedId);
    setActionMsg('บันทึกการตรวจนับเรียบร้อย');
    setRecountLine(null);
  }

  async function handleNotifyCustomer() {
    if (!selected) return;
    setNotifying(true);
    setError('');
    const result = await enqueueCustomerWithdrawalNotification(
      selected.id,
      selected.customer_id,
      selected.withdrawal_no,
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

  if (loading) {
    return (
      <section className="page-shell customer-portal-page withdrawal-review-page" data-testid="customer-admin-withdrawal-review-page">
        <LoadingState />
      </section>
    );
  }

  return (
    <section className="page-shell customer-portal-page withdrawal-review-page" data-testid="customer-admin-withdrawal-review-page">
      <PageHeader
        title={t('admin_withdrawal_review_title')}
        description={t('admin_withdrawal_review_description')}
      />
      <CustomerPortalLiveBanner />
      {actionMsg ? <div className="alert-success-panel" role="status">{actionMsg}</div> : null}
      {error ? <div className="banner banner-danger" role="alert">{error}</div> : null}

      {/* List table */}
      <div className="table-card">
        <div className="table-card-header" style={{ flexDirection: 'column', alignItems: 'stretch', justifyContent: 'flex-start', gap: '8px' }}>
          <h3 style={{ margin: 0 }}>{t('admin_withdrawal_review_table_title')}</h3>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label className="form-label" style={{ margin: 0, flex: '1 1 200px', maxWidth: 280 }}>
              {'ค้นหา'}
              <input
                type="text"
                className="form-control"
                placeholder="ค้นหา (ทุกคอลัมน์)..."
                value={globalSearchText}
                onChange={(e) => setGlobalSearchText(e.target.value)}
              />
            </label>
            <label className="form-label" style={{ margin: 0, flex: '1 1 180px', maxWidth: 240 }}>
              {'ลูกค้า'}
              <select
                className="form-control"
                value={filterCustomer}
                onChange={(e) => setFilterCustomer(e.target.value)}
              >
                <option value="">-- ลูกค้าทุกราย --</option>
                {customerOptions.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
            <div className="form-label withdrawal-review-status-filter" style={{ margin: 0, flex: '1 1 220px', maxWidth: 280 }}>
              <span>สถานะ</span>
              <button
                className="form-control withdrawal-review-status-filter__button"
                data-testid="withdrawal-review-status-dropdown-button"
                onClick={() => setStatusFilterOpen((current) => !current)}
                type="button"
              >
                <span>{statusFilterSummary}</span>
                <span aria-hidden="true">▾</span>
              </button>
              {statusFilterOpen ? (
                <div className="withdrawal-review-status-filter__menu" data-testid="withdrawal-review-status-dropdown-menu">
                  {REVIEW_STATUSES.map((status) => (
                    <label key={status} className="withdrawal-review-status-filter__option">
                      <input
                        checked={filterStatuses.includes(status)}
                        onChange={() => toggleStatusFilter(status)}
                        type="checkbox"
                      />
                      <span>{getWithdrawalStatusLabel(status, t)}</span>
                    </label>
                  ))}
                </div>
              ) : null}
            </div>
            <label className="form-label" style={{ margin: 0, flex: '1 1 140px', maxWidth: 180 }}>
              {'วันที่แจ้งเบิก (ตั้งแต่)'}
              <input
                className="form-control"
                type="date"
                value={filterDateFrom}
                onChange={(e) => setFilterDateFrom(e.target.value)}
              />
            </label>
            <label className="form-label" style={{ margin: 0, flex: '1 1 140px', maxWidth: 180 }}>
              {'วันที่แจ้งเบิก (ถึง)'}
              <input
                className="form-control"
                type="date"
                value={filterDateTo}
                onChange={(e) => setFilterDateTo(e.target.value)}
              />
            </label>
            {(globalSearchText || filterCustomer || filterStatuses.length > 0 || filterDateFrom || filterDateTo) ? (
              <button
                type="button"
                className="btn"
                onClick={() => { setGlobalSearchText(''); setFilterCustomer(''); setFilterStatuses([]); setFilterDateFrom(''); setFilterDateTo(''); }}
                style={{ alignSelf: 'flex-end', background: '#f0f4f8', border: '1px solid var(--tgd-border)' }}
              >
                {'ล้างตัวกรอง'}
              </button>
            ) : null}
          </div>
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-outline"
              data-testid="withdrawal-review-export-excel"
              disabled={exporting || filteredRows.length === 0}
              onClick={() => handleExportExcel(selectedRequestRows.length > 0 ? selectedRequestRows : filteredRows)}
              style={{ alignSelf: 'flex-end' }}
              title="ดาวน์โหลดรายละเอียดสินค้าแต่ละรายการของทุกคำขอที่กรองอยู่ตอนนี้เป็น Excel"
            >
              {exporting ? 'กำลังดาวน์โหลด...' : 'ดาวน์โหลด Excel'}
            </button>
          </div>
        </div>
        {exportError ? (
          <div className="banner banner-danger" role="alert" style={{ margin: '0 20px 12px' }}>{exportError}</div>
        ) : null}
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
              title={`${mergedPrint.header.withdrawal_no} — ${t('withdrawal_review_customer_button')}`}
              renderReport={(language) => (
                <CustomerWithdrawalRequestPrintDocument
                  branding={branding}
                  header={mergedPrint.header}
                  isStaff
                  language={language}
                  lines={mergedPrint.lines}
                />
              )}
            />
            <button
              type="button"
              className="btn btn-sm"
              style={{ marginLeft: 8 }}
              onClick={() => exportCustomerWithdrawalDocumentExcel(mergedPrint.header, mergedPrint.lines)}
            >
              ดาวน์โหลด Excel
            </button>
            <button
              type="button"
              className="btn btn-sm"
              style={{ marginLeft: 8 }}
              onClick={() => exportCustomerWithdrawalDocumentFormExcel(mergedPrint.header, mergedPrint.lines)}
            >
              ดาวน์โหลด Excel (แบบฟอร์ม)
            </button>
          </div>
        )}
        <div className="responsive-table">
          <table className="data-table" data-testid="admin-withdrawal-review-table">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="เลือกทั้งหมด"
                    checked={bulkEligibleRows.length > 0 && bulkEligibleRows.every((r) => selectedRequestIds.has(r.id))}
                    onChange={() => toggleSelectAllRequests(bulkEligibleRows)}
                  />
                </th>
                <th onClick={() => requestSort('withdrawal_no')} style={{ cursor: 'pointer' }}>{t('customer_col_request_no')} {getSortIndicator('withdrawal_no')}</th>
                <th onClick={() => requestSort('customer_id')} style={{ cursor: 'pointer' }}>ลูกค้า {getSortIndicator('customer_id')}</th>
                <th onClick={() => requestSort('status')} style={{ cursor: 'pointer' }}>{t('customer_col_status')} {getSortIndicator('status')}</th>
                <th>{t('customer_field_requested_dispatch_date')}</th>
                <th>ประตู · เวลา</th>
                <th>{t('customer_field_note')}</th>
                <th>{t('catalog_col_actions')}</th>
              </tr>
            </thead>
            <tbody>
              {sortedData.length ? sortedData.map((row) => (
                <tr
                  key={row.id}
                  onClick={() => openDetail(row.id)}
                  style={{ cursor: 'pointer', background: selectedId === row.id ? 'var(--color-row-selected)' : 'inherit' }}
                >
                  <td onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      aria-label={`เลือก ${row.withdrawal_no}`}
                      disabled={!BULK_PRINT_ELIGIBLE_STATUSES.includes(row.status)}
                      checked={selectedRequestIds.has(row.id)}
                      onChange={() => toggleRequestSelected(row.id)}
                    />
                  </td>
                  <td className="cell-nowrap">{row.withdrawal_no}</td>
                  <td>{row.customer?.customer_name || row.customer?.name || row.customer_id}</td>
                  <td>
                    <span className={`status-badge status-badge--${getCustomerRequestStatusClass(row.status)}`}>
                      {getWithdrawalStatusLabel(row.status, t)}
                    </span>
                  </td>
                  <td className="cell-nowrap">{formatDocumentDate(row.requested_dispatch_date, { dateOnly: true })}</td>
                  <td className="cell-nowrap">
                    {dockBookings[row.id] ? <span className="dock-slot-chip">{formatDockBookingLabel(dockBookings[row.id])}</span> : '-'}
                  </td>
                  <td style={{ maxWidth: 280, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{row.note?.trim() || '-'}</td>
                  <td>
                    <button
                      className="btn btn-primary btn-sm"
                      data-testid={`admin-withdrawal-review-select-${row.id}`}
                      type="button"
                      onClick={() => openDetail(row.id)}
                    >
                      {t('receiving_review_deposit_button')}
                    </button>
                  </td>
                </tr>
              )) : (
                <tr><td colSpan={8}>{t('admin_withdrawal_review_empty')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Detail popup */}
      <Modal
        isOpen={detailOpen}
        onClose={() => setDetailOpen(false)}
        title={selected?.withdrawal_no ?? t('admin_withdrawal_review_title')}
        size="xl"
        footer={selected ? (
          <div className="action-row">
            {canOpenWorkOrder ? (
              <button
                className="btn btn-primary"
                data-testid="btn-open-work-order"
                disabled={submitting}
                onClick={handleOpenWorkOrder}
                type="button"
              >
                {submitting ? '...' : t('admin_open_work_order')}
              </button>
            ) : null}
            {canSendToHandheld ? (
              <button
                className="btn btn-primary"
                data-testid="btn-send-to-handheld"
                disabled={submitting}
                onClick={handleSendToHandheld}
                type="button"
              >
                {submitting ? '...' : t('admin_send_to_handheld')}
              </button>
            ) : null}
            {selected && selected.status === 'WAREHOUSE_PICKING' ? (
              <button
                className="btn btn-primary"
                data-testid="btn-confirm-withdrawal"
                disabled={submitting || !canConfirmWithdrawal}
                onClick={handleConfirmWithdrawalClick}
                title={confirmWithdrawalBlockedReason}
                type="button"
              >
                {submitting ? '...' : t('admin_confirm_withdrawal')}
              </button>
            ) : null}
            {canReject ? (
              <button
                className="btn btn-danger"
                data-testid="btn-reject-withdrawal"
                disabled={submitting}
                onClick={() => setRejectOpen(true)}
                type="button"
              >
                {t('admin_reject_request')}
              </button>
            ) : null}
            {canRecallToSubmitted ? (
              <button
                className="btn btn-secondary"
                data-testid="btn-recall-withdrawal-to-submitted"
                disabled={submitting || Boolean(recallBlockedReason)}
                onClick={() => { setRecallComment(''); setRecallOpen(true); }}
                title={recallBlockedReason}
                type="button"
              >
                ถอยกลับเป็นลูกค้าส่ง
              </button>
            ) : null}
            {canRecallCompleted ? (
              <button
                className="btn btn-secondary"
                data-testid="btn-recall-completed-withdrawal"
                disabled={submitting}
                onClick={() => { setRecallCompletedComment(''); setRecallCompletedOpen(true); }}
                type="button"
              >
                ถอยสถานะ (กลับไปกำลังจัดสินค้า)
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

            <RequestProgress kind="withdrawal" status={selected.status} />
            {/* Header info */}
            <div className="form-grid" style={{ marginBottom: 16 }}>
              <div>
                <div className="form-label">{t('customer_col_status')}</div>
                <span className={`status-badge status-badge--${getCustomerRequestStatusClass(selected.status)}`}>
                  {getWithdrawalStatusLabel(selected.status, t)}
                </span>
              </div>
              <div>
                <div className="form-label">{t('customer_field_requested_dispatch_date')}</div>
                <div>{formatDocumentDate(selected.requested_dispatch_date, { dateOnly: true })}</div>
              </div>
              <div>
                <label className="form-label" htmlFor="confirmed-dispatch-date">{t('customer_field_confirmed_dispatch_date')}</label>
                {canEditConfirmedDate ? (
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <input
                      id="confirmed-dispatch-date"
                      type="date"
                      className="form-input"
                      value={confirmedDateValue}
                      min={userRole === 'admin' ? undefined : bangkokTodayIso()}
                      onChange={(e) => setConfirmedDateDrafts((prev) => ({ ...prev, [selected.id]: e.target.value }))}
                      style={{ maxWidth: 170 }}
                    />
                    {isAccepted && confirmedDateValue !== savedConfirmedDate ? (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={handleSaveConfirmedDate} disabled={submitting || !confirmedDateValue}>
                        <IconLabel icon={Save}>บันทึกวันส่ง</IconLabel>
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <div>{selected.confirmed_dispatch_date ? formatDocumentDate(selected.confirmed_dispatch_date, { dateOnly: true }) : '-'}</div>
                )}
                {!isAccepted && canEditConfirmedDate ? (
                  <div className="form-helper">ยืนยันพร้อมกับการเปิดใบงาน</div>
                ) : null}
                {selected.confirmed_dispatch_by_email ? (
                  <div className="form-helper">โดย {selected.confirmed_dispatch_by_email}</div>
                ) : null}
              </div>
              <DockBookingControl
                key={`dock-${selected.id}`}
                type="WITHDRAWAL"
                requestId={selected.id}
                requestDate={String(selected.confirmed_dispatch_date ?? selected.requested_dispatch_date ?? '').slice(0, 10)}
                userRole={userRole}
                canWrite={canWrite && !['CANCELLED', 'REJECTED', 'ADMIN_REJECTED'].includes(selected.status)}
                onChanged={() => setDockRefreshKey((key) => key + 1)}
              />
              <div>
                <div className="form-label">{t('customer_field_note')}</div>
                <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{selected.note?.trim() || '-'}</div>
              </div>
              <div>
                <div className="form-label">{t('customer_field_pickup_contact')}</div>
                <div>{selected.pickup_contact ?? '-'}</div>
              </div>
              <VehicleRegistrationControl
                label={t('customer_field_vehicle_registration')}
                value={selected.vehicle_registration}
                r3Plate={getR3VehicleRegistration(selected)}
                hasR3={Boolean(selected.requires_r3_document) || r3PermitItems.length > 0}
                setByEmail={selected.vehicle_registration_set_by_email}
                canWrite={canWrite && !['CANCELLED', 'REJECTED', 'ADMIN_REJECTED'].includes(selected.status)}
                onSave={handleSaveVehicleRegistration}
              />
              <TransportInfoControl
                key={`transport-${selected.id}`}
                documentType="CUSTOMER_WITHDRAWAL_REQUEST"
                requestId={selected.id}
                canWrite={canWrite && !['CANCELLED', 'REJECTED', 'ADMIN_REJECTED'].includes(selected.status)}
              />
              <div>
                <div className="form-label">{t('customer_field_r3_document')}</div>
                {canWrite && !['CANCELLED', 'ADMIN_REJECTED'].includes(selected.status) ? (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={Boolean(selected.requires_r3_document)}
                      disabled={savingR3Flag}
                      onChange={(e) => handleToggleR3Document(e.target.checked)}
                      data-testid="admin-withdrawal-r3-fee-checkbox"
                    />
                    <span>คิดค่าบริการเอกสาร ร.3</span>
                  </label>
                ) : (
                  <div>{selected.requires_r3_document ? <Check size={16} role="img" aria-label="มี" /> : '-'}</div>
                )}
                {selected.r3_document_set_by_email ? (
                  <div className="form-helper">
                    โดย {selected.r3_document_set_by_email}
                    {selected.r3_document_set_at ? ` ${formatDocumentDate(selected.r3_document_set_at)}` : ''}
                  </div>
                ) : null}
              </div>
              <WorkPhaseTimeControl
                canWrite={canWrite}
                startedLabel="เริ่มเบิกสินค้า"
                finishedLabel="เสร็จสิ้นการเบิกสินค้า"
                startedAt={selected.dispatch_started_at}
                startedByEmail={selected.dispatch_started_by_email}
                finishedAt={selected.dispatch_finished_at}
                finishedByEmail={selected.dispatch_finished_by_email}
                fallbackDate={selected.requested_dispatch_date}
                onRecordStart={() => handleRecordDispatchTime('START')}
                onRecordFinish={() => handleRecordDispatchTime('FINISH')}
                onEditStart={(iso) => handleRecordDispatchTime('START', iso)}
                onEditFinish={(iso) => handleRecordDispatchTime('FINISH', iso)}
              />
              <DispatchPhotoGallery
                key={`dispatch-photos-${selected.id}`}
                withdrawalRequestId={selected.id}
                dispatchFinishedAt={selected.dispatch_finished_at}
              />
              <WorkPhaseTemperatureControl
                canWrite={canWrite}
                goodsLabel="อุณหภูมิสินค้า (ตอนเบิก/จ่าย)"
                truckLabel="อุณหภูมิรถ/ตู้คอนเทนเนอร์"
                goodsTemp={selected.dispatch_goods_temp}
                truckTemp={selected.dispatch_truck_temp}
                onSaveGoods={(value) => handleSaveDispatchTemperature('GOODS', value)}
                onSaveTruck={(value) => handleSaveDispatchTemperature('TRUCK', value)}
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

            <div className="customer-attachment-panel" style={{ marginBottom: 16 }} data-testid="admin-withdrawal-r3-attachment-panel">
              <label className="form-field">
                <span>แนบใบ ร.3</span>
                <input
                  accept=".pdf,.jpg,.jpeg,.png,.xls,.xlsx,.doc,.docx"
                  data-testid="admin-withdrawal-r3-attachment-input"
                  multiple
                  onChange={handleR3AttachmentFiles}
                  type="file"
                />
              </label>
              <p className="form-helper" style={{ marginTop: 0 }}>
                ไฟล์จะถูกอัปโหลดและแนบกับใบเบิกนี้ทันทีเมื่อกดอัปโหลด
              </p>
              {r3AttachmentError ? <p className="field-error" role="alert">{r3AttachmentError}</p> : null}
              {r3AttachmentFiles.length ? (
                <div className="action-row" style={{ marginBottom: 8 }}>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={uploadingR3Attachment}
                    onClick={handleUploadR3Attachments}
                    type="button"
                  >
                    {uploadingR3Attachment ? 'กำลังอัปโหลด...' : `อัปโหลดใบ ร.3 (${r3AttachmentFiles.length})`}
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    disabled={uploadingR3Attachment}
                    onClick={() => setR3AttachmentFiles([])}
                    type="button"
                  >
                    ล้างไฟล์ที่เลือก
                  </button>
                </div>
              ) : null}
              <ul className="customer-attachment-list" data-testid="admin-withdrawal-r3-attachment-list">
                {r3AttachmentFiles.map((file, index) => (
                  <li key={`${file.name}-${file.lastModified}`}>
                    <span>{file.name} ({file.type || 'unknown'}, {formatAttachmentSize(file.size)})</span>
                    <button
                      className="btn btn-secondary"
                      onClick={() => setR3AttachmentFiles((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                      type="button"
                    >
                      ลบ
                    </button>
                  </li>
                ))}
                {r3Attachments.map((file) => (
                  <li key={file.id}>
                    <span>{file.file_name} ({file.file_mime_type || 'unknown'}, {formatAttachmentSize(file.file_size_bytes)})</span>
                    <span className="form-helper" style={{ margin: 0 }}>
                      อัปโหลดโดย {describeAttachmentUploader(file)}
                      {file.uploaded_at ? ` · ${formatDocumentDate(file.uploaded_at)}` : ''}
                    </span>
                    <button className="btn btn-secondary btn-sm" onClick={() => handleOpenR3Attachment(file)} type="button">
                      เปิดไฟล์
                    </button>
                    <button
                      className="btn btn-secondary btn-sm"
                      data-testid="admin-withdrawal-r3-attachment-download"
                      onClick={() => handleDownloadR3Attachment(file)}
                      type="button"
                    >
                      ดาวน์โหลด
                    </button>
                  </li>
                ))}
                {!r3AttachmentFiles.length && !r3Attachments.length ? (
                  <li><span className="form-helper">ยังไม่มีไฟล์ใบ ร.3 แนบไว้</span></li>
                ) : null}
              </ul>
            </div>

            {selected.requires_r3_document || r3PermitItems.length ? (
              <div style={{ marginBottom: 16 }}>
                <WithdrawalR3PermitPanel
                  items={r3PermitItems}
                  onItemsChange={canWrite && !R3_PERMIT_LOCKED_STATUSES.includes(selected.status)
                    ? (next) => { setR3PermitItems(next); setR3PermitDirty(true); }
                    : undefined}
                  onSave={handleSaveR3Permit}
                  saving={savingR3Permit}
                  dirty={r3PermitDirty}
                  lines={lines}
                  carcassTypes={r3Types}
                  catalogR3Map={r3CatalogMap}
                  usePicked
                />
                {r3PermitError ? <p className="field-error" role="alert">{r3PermitError}</p> : null}
              </div>
            ) : null}

            {/* Print action */}
            <div className="action-row" style={{ marginBottom: 16 }}>
              <ReportPrintActions
                disabled={false}
                orientation="landscape"
                renderReport={(language) => (
                  <CustomerWithdrawalRequestPrintDocument
                    branding={branding}
                    header={selected}
                    language={language}
                    lines={lines}
                    isStaff={true}
                    r3PermitItems={r3PermitItems}
                    r3CarcassTypes={r3Types}
                    r3CatalogMap={r3CatalogMap}
                  />
                )}
                title={selected.withdrawal_no}
              />
              <button
                type="button"
                className="btn btn-sm"
                style={{ marginLeft: 8 }}
                onClick={() => exportCustomerWithdrawalDocumentExcel(selected, lines)}
              >
                ดาวน์โหลด Excel
              </button>
              <button
                type="button"
                className="btn btn-sm"
                style={{ marginLeft: 8 }}
                data-testid="withdrawal-detail-export-excel-form"
                onClick={() => exportCustomerWithdrawalDocumentFormExcel(selected, lines)}
              >
                ดาวน์โหลด Excel (แบบฟอร์ม)
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ marginLeft: 8 }}
                onClick={() => setTimelineOpen((v) => !v)}
              >
                <IconLabel icon={ScrollText} size={14} gap={6}>{timelineOpen ? 'ซ่อน log การแก้ไข' : `ดู log การแก้ไข (${timelineEvents.length})`}</IconLabel>
              </button>
            </div>

            {/* Edit/audit log — every status transition and admin action
                recorded against this document (tgd_customer_document_timeline_events) */}
            {timelineOpen ? (
              <div className="table-card" style={{ marginBottom: 16, padding: 0 }}>
                <div className="responsive-table">
                  <table className="data-table" style={{ fontSize: 12 }}>
                    <thead>
                      <tr>
                        <th style={{ whiteSpace: 'nowrap' }}>วันที่/เวลา</th>
                        <th style={{ whiteSpace: 'nowrap' }}>การทำงาน</th>
                        <th style={{ whiteSpace: 'nowrap' }}>สถานะ</th>
                        <th style={{ whiteSpace: 'nowrap' }}>ผู้ทำรายการ</th>
                        <th>หมายเหตุ / รายละเอียด</th>
                      </tr>
                    </thead>
                    <tbody>
                      {timelineEvents.length ? timelineEvents.map((ev) => (
                        <tr key={ev.id}>
                          <td style={{ whiteSpace: 'nowrap' }}>{formatDocumentDate(ev.created_at)}</td>
                          <td style={{ whiteSpace: 'nowrap' }}>{timelineActionLabel(ev.action)}</td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {ev.from_status && ev.from_status !== ev.to_status
                              ? `${ev.from_status} → ${ev.to_status}`
                              : (ev.to_status ?? '-')}
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>
                            {ev.actor_email ?? '-'}
                            {ev.actor_role ? <span style={{ color: 'var(--tgd-muted-text)' }}> ({ev.actor_role})</span> : null}
                          </td>
                          <td>
                            {ev.comment ?? ''}
                            {ev.metadata_json && Object.keys(ev.metadata_json).length ? (
                              <div style={{ color: 'var(--tgd-muted-text)', fontSize: 11 }}>
                                {Object.entries(ev.metadata_json).map(([k, v]) => `${k}: ${v}`).join(' · ')}
                              </div>
                            ) : null}
                          </td>
                        </tr>
                      )) : (
                        <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--tgd-muted-text)' }}>ไม่มีประวัติการแก้ไข</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            {/* Lines table with actual qty column and recount button */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <h4 style={{ margin: 0 }}>{t('document_lines')}</h4>
                {canWrite && ADD_LINE_ELIGIBLE_STATUSES.includes(selected.status) ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={openAddLine}
                  >
                    <IconLabel icon={Plus} size={14} gap={6}>เพิ่มรายการ</IconLabel>
                  </button>
                ) : null}
              </div>
              <div className="responsive-table">
                <table className="data-table admin-withdrawal-lines-table">
                  <thead>
                    <tr>
                      <th className="admin-withdrawal-lines-table__row-col">#</th>
                      <th>{t('catalog_col_customer_code')}</th>
                      <th className="admin-withdrawal-lines-table__product-col">{t('catalog_col_product_name')}</th>
                      <th className="admin-withdrawal-lines-table__tracking-col">รหัสติดตาม</th>
                      <th>{t('lot')}</th>
                      <th>อุณหภูมิ</th>
                      <th title="คิดค่าละลายต่อกิโลกรัมจากน้ำหนักที่หยิบจริง">ละลาย</th>
                      <th>กล่อง (หยิบจริง / แจ้งเบิก)</th>
                      <th>น้ำหนัก กก. (หยิบจริง / แจ้งเบิก)</th>
                      <th>หมายเหตุ (Admin)</th>
                      <th className="admin-withdrawal-lines-table__action-col">{t('catalog_col_actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {linesLoading ? (
                      <tr><td colSpan={11}><LoadingState /></td></tr>
                    ) : lines.length ? lines.map((line) => (
                      <tr key={line.id}>
                        <td className="admin-withdrawal-lines-table__row-cell">{line.line_no}</td>
                        <td style={{ minWidth: 130 }}>
                          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                            <input
                              type="text"
                              className="form-control"
                              style={{ fontSize: 12, padding: '2px 6px', height: 28 }}
                              placeholder="รหัสสินค้า..."
                              value={lineProductCodes[line.id] ?? line.customer_product_code ?? ''}
                              onChange={(e) => setLineProductCodes((prev) => ({ ...prev, [line.id]: e.target.value }))}
                            />
                            <button aria-label="บันทึกรหัสสินค้า"
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={!canWrite || savingProductCode[line.id]}
                              style={{ whiteSpace: 'nowrap', fontSize: 11, padding: '2px 8px', height: 28 }}
                              onClick={async () => {
                                setSavingProductCode((prev) => ({ ...prev, [line.id]: true }));
                                const r = await updateWithdrawalLineSource(line.id, { customerProductCode: lineProductCodes[line.id] ?? '' });
                                setSavingProductCode((prev) => ({ ...prev, [line.id]: false }));
                                if (!r.error) {
                                  setLines((prev) => prev.map((l) => l.id === line.id ? { ...l, ...r.data } : l));
                                } else {
                                  setError(r.error.message ?? 'บันทึกรหัสสินค้าไม่สำเร็จ');
                                }
                              }}
                            >
                              {savingProductCode[line.id] ? '…' : <Save size={14} aria-hidden="true" />}
                            </button>
                          </div>
                        </td>
                        <td className="admin-withdrawal-lines-table__product-cell" title={line.product_name ?? ''}>{line.product_name ?? '-'}</td>
                        <td style={{ minWidth: 140 }}>
                          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                            <input
                              type="text"
                              className="form-control"
                              style={{ fontSize: 12, padding: '2px 6px', height: 28 }}
                              placeholder="รหัสติดตาม..."
                              value={lineTrackingCodes[line.id] ?? line.tracking_code ?? ''}
                              onChange={(e) => setLineTrackingCodes((prev) => ({ ...prev, [line.id]: e.target.value }))}
                            />
                            <button aria-label="บันทึกรหัสติดตาม"
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={!canWrite || savingTrackingCode[line.id]}
                              style={{ whiteSpace: 'nowrap', fontSize: 11, padding: '2px 8px', height: 28 }}
                              onClick={async () => {
                                setSavingTrackingCode((prev) => ({ ...prev, [line.id]: true }));
                                const r = await updateWithdrawalLineSource(line.id, { trackingCode: lineTrackingCodes[line.id] ?? '' });
                                setSavingTrackingCode((prev) => ({ ...prev, [line.id]: false }));
                                if (!r.error) {
                                  setLines((prev) => prev.map((l) => l.id === line.id ? { ...l, ...r.data } : l));
                                  setLineProductCodes((prev) => ({ ...prev, [line.id]: r.data.customer_product_code ?? '' }));
                                  setLineLotNos((prev) => ({ ...prev, [line.id]: r.data.lot_no ?? '' }));
                                } else {
                                  setError(r.error.message ?? 'บันทึกรหัสติดตามไม่สำเร็จ');
                                }
                              }}
                            >
                              {savingTrackingCode[line.id] ? '…' : <Save size={14} aria-hidden="true" />}
                            </button>
                          </div>
                        </td>
                        <td style={{ minWidth: 110 }}>
                          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                            <input
                              type="text"
                              className="form-control"
                              style={{ fontSize: 12, padding: '2px 6px', height: 28 }}
                              placeholder="ลอต..."
                              value={lineLotNos[line.id] ?? line.lot_no ?? ''}
                              onChange={(e) => setLineLotNos((prev) => ({ ...prev, [line.id]: e.target.value }))}
                            />
                            <button aria-label="บันทึก LOT"
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={!canWrite || savingLotNo[line.id]}
                              style={{ whiteSpace: 'nowrap', fontSize: 11, padding: '2px 8px', height: 28 }}
                              onClick={async () => {
                                setSavingLotNo((prev) => ({ ...prev, [line.id]: true }));
                                const r = await updateWithdrawalLineSource(line.id, { lotNo: lineLotNos[line.id] ?? '' });
                                setSavingLotNo((prev) => ({ ...prev, [line.id]: false }));
                                if (!r.error) {
                                  setLines((prev) => prev.map((l) => l.id === line.id ? { ...l, ...r.data } : l));
                                } else {
                                  setError(r.error.message ?? 'บันทึกลอตไม่สำเร็จ');
                                }
                              }}
                            >
                              {savingLotNo[line.id] ? '…' : <Save size={14} aria-hidden="true" />}
                            </button>
                          </div>
                        </td>
                        <td style={{ minWidth: 150 }}>
                          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                            <select
                              className="form-control"
                              style={{ fontSize: 12, padding: '2px 6px', height: 28 }}
                              value={lineTemperatureTypes[line.id] ?? line.temperature_type ?? ''}
                              onChange={(e) => setLineTemperatureTypes((prev) => ({ ...prev, [line.id]: e.target.value }))}
                            >
                              <option value="">--</option>
                              {WITHDRAWAL_LINE_TEMPERATURE_TYPES.map((type) => (
                                <option key={type} value={type}>{TEMPERATURE_TYPE_LABELS[type] ?? type}</option>
                              ))}
                            </select>
                            <button aria-label="บันทึกอุณหภูมิ"
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={!canWrite || savingTemperatureType[line.id]}
                              style={{ whiteSpace: 'nowrap', fontSize: 11, padding: '2px 8px', height: 28 }}
                              onClick={async () => {
                                const nextTemperatureType = lineTemperatureTypes[line.id] ?? '';
                                setSavingTemperatureType((prev) => ({ ...prev, [line.id]: true }));
                                const r = await updateWithdrawalLineTemperatureType(line.id, nextTemperatureType);
                                setSavingTemperatureType((prev) => ({ ...prev, [line.id]: false }));
                                if (!r.error) {
                                  setLines((prev) => prev.map((l) => l.id === line.id ? { ...l, temperature_type: r.data?.temperature_type ?? (nextTemperatureType || null) } : l));
                                } else {
                                  setError(r.error.message ?? 'บันทึกอุณหภูมิไม่สำเร็จ');
                                }
                              }}
                            >
                              {savingTemperatureType[line.id] ? '…' : <Save size={14} aria-hidden="true" />}
                            </button>
                          </div>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <input
                            type="checkbox"
                            aria-label={`ละลายรายการที่ ${line.line_no}`}
                            data-testid={`admin-withdrawal-line-thaw-${line.id}`}
                            checked={Boolean(line.requires_thaw)}
                            disabled={!canWrite || savingThaw[line.id] || ['CANCELLED', 'ADMIN_REJECTED'].includes(selected.status)}
                            onChange={(e) => handleToggleLineThaw(line.id, e.target.checked)}
                          />
                          {line.requires_thaw && line.thaw_set_by_email ? (
                            <div className="form-helper" style={{ fontSize: 10, margin: 0 }}>{line.thaw_set_by_email}</div>
                          ) : null}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div style={{ marginBottom: 2 }}>
                            <span
                              className={`status-badge ${line.picked_at != null ? 'status-badge--confirmed' : 'status-badge--uat'}`}
                              style={{ fontSize: 10 }}
                            >
                              {line.picked_at != null ? 'จัดแล้ว' : 'รอดำเนินการ'}
                            </span>
                          </div>
                          {line.picked_boxes != null ? (
                            <>
                              <span style={{ fontWeight: 700, color: Number(line.picked_boxes) !== Number(line.requested_boxes) ? 'var(--tgd-warning)' : 'var(--tgd-success)' }}>
                                {line.picked_boxes}
                              </span>
                              <span style={{ color: 'var(--tgd-muted-text)', fontSize: 12 }}> / {line.requested_boxes ?? '-'}</span>
                            </>
                          ) : (
                            <span style={{ color: 'var(--tgd-muted-text)', fontSize: 12 }}>- / {line.requested_boxes ?? '-'}</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          {line.picked_weight != null ? (
                            <>
                              <span style={{ fontWeight: 700, color: Number(line.picked_weight).toFixed(2) !== Number(line.requested_weight).toFixed(2) ? 'var(--tgd-warning)' : 'var(--tgd-success)' }}>
                                {Number(line.picked_weight).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </span>
                              <span style={{ color: 'var(--tgd-muted-text)', fontSize: 12 }}>
                                {' / '}{line.requested_weight != null ? Number(line.requested_weight).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-'}
                              </span>
                            </>
                          ) : (
                            <span style={{ color: 'var(--tgd-muted-text)', fontSize: 12 }}>
                              {'- / '}{line.requested_weight != null ? Number(line.requested_weight).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-'}
                            </span>
                          )}
                        </td>
                        <td style={{ minWidth: 160 }}>
                          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                            <input
                              type="text"
                              className="form-control"
                              style={{ fontSize: 12, padding: '2px 6px', height: 28 }}
                              placeholder="หมายเหตุ..."
                              value={lineAdminNotes[line.id] ?? line.admin_note ?? ''}
                              onChange={(e) => setLineAdminNotes((prev) => ({ ...prev, [line.id]: e.target.value }))}
                            />
                            <button aria-label="บันทึกหมายเหตุ"
                              type="button"
                              className="btn btn-secondary btn-sm"
                              disabled={!canWrite || savingAdminNote[line.id]}
                              style={{ whiteSpace: 'nowrap', fontSize: 11, padding: '2px 8px', height: 28 }}
                              onClick={async () => {
                                setSavingAdminNote((prev) => ({ ...prev, [line.id]: true }));
                                const r = await updateWithdrawalLineAdminNote(line.id, lineAdminNotes[line.id] ?? '');
                                setSavingAdminNote((prev) => ({ ...prev, [line.id]: false }));
                                if (!r.error) {
                                  setLines((prev) => prev.map((l) => l.id === line.id ? { ...l, admin_note: lineAdminNotes[line.id] } : l));
                                }
                              }}
                            >
                              {savingAdminNote[line.id] ? '…' : <Save size={14} aria-hidden="true" />}
                            </button>
                          </div>
                        </td>
                        <td className="admin-withdrawal-lines-table__action-cell">
                          {(canWrite && !['COMPLETED', 'DISPATCHED', 'CANCELLED', 'REJECTED'].includes(selected?.status))
                            || (userRole === 'admin' && !['CANCELLED', 'REJECTED'].includes(selected?.status)) ? (
                            <button
                              className="btn btn-secondary btn-sm admin-withdrawal-lines-table__recount-btn"
                              type="button"
                              title={t('admin_recount_button')}
                              aria-label={t('admin_recount_button')}
                              onClick={() => {
                                setRecountLine(line);
                                setRecountBoxes((line.picked_boxes ?? line.requested_boxes ?? '').toString());
                                setRecountWeight((line.picked_weight ?? line.requested_weight ?? '').toString());
                                setRecountQty((line.picked_qty ?? line.requested_qty ?? '').toString());
                                setRecountWeightLocked(true);
                                setError('');
                              }}
                            >
                              นับใหม่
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

            {/* Warning when confirm dispatch is blocked */}
            {confirmWithdrawalBlockedReason ? (
              <div className="banner banner-warning" role="status" style={{ marginBottom: 12 }}>
                <AlertTriangle size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginRight: 4 }} />{confirmWithdrawalBlockedReason}
              </div>
            ) : null}
          </>
        ) : null}
      </Modal>

      {/* Confirm-dispatch date modal */}
      <Modal
        isOpen={confirmDateOpen}
        onClose={() => setConfirmDateOpen(false)}
        title="เลือกวันที่ยืนยันจ่ายออก"
        size="sm"
        footer={(
          <div className="action-row">
            <button
              className="btn btn-primary"
              data-testid="btn-confirm-withdrawal-date"
              disabled={submitting || !confirmDate || confirmDate > bangkokTodayIso()
                || (earliestDispatchDateIso(selected, userRole) !== '' && confirmDate < earliestDispatchDateIso(selected, userRole))}
              onClick={() => handleConfirmWithdrawal(confirmDate)}
              type="button"
            >
              {submitting ? '...' : t('admin_confirm_withdrawal')}
            </button>
            <button className="btn btn-secondary" onClick={() => setConfirmDateOpen(false)} type="button">
              {t('cancel')}
            </button>
          </div>
        )}
      >
        <p style={{ marginTop: 0 }}>
          วันที่ต้องการเบิก/จ่าย ({formatDocumentDate(selected?.requested_dispatch_date, { dateOnly: true })}) ไม่ตรงกับวันนี้
          — เลือกวันที่สินค้าจ่ายออกจริง
        </p>
        <label className="form-field">
          <span>วันที่ยืนยันจ่ายออก</span>
          <input
            className="form-control"
            data-testid="input-confirm-withdrawal-date"
            max={bangkokTodayIso()}
            min={earliestDispatchDateIso(selected, userRole) || undefined}
            onChange={(e) => setConfirmDate(e.target.value)}
            type="date"
            value={confirmDate}
          />
        </label>
        {daysBeforeCreated(selected, confirmDate) > BACKDATE_WARNING_DAYS ? (
          <p className="banner banner-warning" data-testid="confirm-withdrawal-date-backdate-warning" role="status" style={{ marginBottom: 0 }}>
            วันที่นี้ย้อนหลังก่อนวันสร้างใบเบิก {daysBeforeCreated(selected, confirmDate)} วัน
            — ตรวจสอบปีและเดือนอีกครั้ง ยอดค่าบริการจะไปอยู่ในงวดของวันที่นี้
          </p>
        ) : null}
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

      {/* Recall-to-submitted modal */}
      <Modal
        isOpen={recallOpen}
        onClose={() => setRecallOpen(false)}
        title="ถอยกลับเป็นลูกค้าส่ง"
        size="sm"
        footer={(
          <div className="action-row">
            <button className="btn btn-primary" data-testid="btn-confirm-recall-to-submitted" disabled={submitting} onClick={handleRecallToSubmitted} type="button">
              {submitting ? '...' : 'ยืนยันถอยสถานะ'}
            </button>
            <button className="btn btn-secondary" onClick={() => setRecallOpen(false)} type="button">
              {t('cancel')}
            </button>
          </div>
        )}
      >
        <p style={{ marginTop: 0 }}>
          ใบเบิก {selected?.withdrawal_no} จะกลับไปเป็นสถานะ "ลูกค้าส่งแล้ว" การอนุมัติและวันส่งที่ยืนยันไว้จะถูกล้าง
          ต้องรีวิวและอนุมัติใหม่อีกครั้ง (ระบบจะส่งอีเมลแจ้งอนุมัติถึงลูกค้าอีกรอบเมื่ออนุมัติใหม่)
        </p>
        <label className="form-field">
          <span>หมายเหตุ (ไม่บังคับ)</span>
          <textarea
            className="form-control"
            rows={3}
            value={recallComment}
            onChange={(e) => setRecallComment(e.target.value)}
            placeholder="ระบุสาเหตุที่ถอยสถานะ..."
          />
        </label>
      </Modal>

      {/* Recall-completed modal */}
      <Modal
        isOpen={recallCompletedOpen}
        onClose={() => setRecallCompletedOpen(false)}
        title="ถอยสถานะใบเบิกที่เสร็จสิ้นแล้ว"
        size="sm"
        footer={(
          <div className="action-row">
            <button className="btn btn-primary" data-testid="btn-confirm-recall-completed" disabled={submitting} onClick={handleRecallCompleted} type="button">
              {submitting ? '...' : 'ยืนยันถอยสถานะ'}
            </button>
            <button className="btn btn-secondary" onClick={() => setRecallCompletedOpen(false)} type="button">
              {t('cancel')}
            </button>
          </div>
        )}
      >
        <p style={{ marginTop: 0 }}>
          ใบเบิก {selected?.withdrawal_no} จะกลับไปเป็นสถานะ "กำลังจัดสินค้า" เพื่อแก้ไขรายการ แล้วกดยืนยันจ่ายสินค้าใหม่อีกครั้ง
          จำนวนที่หยิบแล้ว เวลาเบิกจ่าย ทะเบียนรถ และอุณหภูมิจะยังอยู่เหมือนเดิม
        </p>
        <label className="form-field">
          <span>หมายเหตุ (ไม่บังคับ)</span>
          <textarea
            className="form-control"
            rows={3}
            value={recallCompletedComment}
            onChange={(e) => setRecallCompletedComment(e.target.value)}
            placeholder="ระบุสาเหตุที่ถอยสถานะ..."
          />
        </label>
      </Modal>

      {/* Reject modal */}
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
              type="button"
              disabled={recounting}
              onClick={handleSaveRecount}
            >
              {recounting ? '...' : t('save')}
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
            {error ? <div className="banner banner-danger" role="alert" style={{ marginBottom: 8 }}>{error}</div> : null}
            <div className="form-grid">
              <label className="form-field">
                <span>กล่องที่หยิบจริง</span>
                <input
                  className="form-control"
                  type="number"
                  min={0}
                  step={1}
                  value={recountBoxes}
                  onChange={(e) => {
                    const val = e.target.value;
                    setRecountBoxes(val);
                    if (recountLine?.resolved_weight_per_box && recountWeightLocked) {
                      setRecountWeight(val !== '' ? (Number(val) * recountLine.resolved_weight_per_box).toFixed(2) : '');
                    }
                  }}
                />
              </label>
              <label className="form-field">
                <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span>น้ำหนักที่หยิบจริง (กก.)</span>
                  {recountLine?.resolved_weight_per_box ? (
                    <button
                      type="button"
                      className="btn btn-link btn-sm"
                      style={{ fontSize: 11, padding: 0 }}
                      onClick={() => setRecountWeightLocked((prev) => !prev)}
                    >
                      {recountWeightLocked ? 'แก้ไขน้ำหนักเอง' : 'คำนวณอัตโนมัติ'}
                    </button>
                  ) : null}
                </span>
                <input
                  className="form-control"
                  type="number"
                  min={0}
                  step={0.001}
                  disabled={Boolean(recountLine?.resolved_weight_per_box) && recountWeightLocked}
                  value={recountWeight}
                  onChange={(e) => setRecountWeight(e.target.value)}
                />
              </label>
            </div>
          </>
        ) : null}
      </Modal>

      {/* Add extra line — the notified lot doesn't have enough stock to
          cover the requested quantity, so staff need a SEPARATE line
          sourced from a different lot/tracking code for the shortfall,
          rather than retagging the one existing line (which would just
          swap the source, not add to it). */}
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
          สำหรับกรณี lot ที่ลูกค้าแจ้งมามีสินค้าไม่เพียงพอ — เพิ่มรายการนี้เพื่อเบิกส่วนที่ขาดจาก lot/รหัสติดตามอื่น
        </div>
        {error ? <div className="banner banner-danger" role="alert" style={{ marginBottom: 8 }}>{error}</div> : null}
        <div className="form-grid">
          <label className="form-field">
            <span>รหัสสินค้าลูกค้า *</span>
            <input
              className="form-control"
              value={addLineCode}
              onChange={(e) => setAddLineCode(e.target.value)}
              placeholder="เช่น 10440-17"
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
            <span>รหัสติดตาม (lot ที่จะเบิกแทน)</span>
            <input
              className="form-control"
              value={addLineTrackingCode}
              onChange={(e) => setAddLineTrackingCode(e.target.value)}
              placeholder="เว้นว่างถ้าให้ระบบเลือกอัตโนมัติ (FEFO)"
            />
          </label>
          <label className="form-field">
            <span>LOT</span>
            <input className="form-control" value={addLineLot} onChange={(e) => setAddLineLot(e.target.value)} />
          </label>
        </div>
        <div className="form-grid">
          <label className="form-field">
            <span>กล่องที่ต้องการเบิกเพิ่ม</span>
            <input
              className="form-control"
              type="number"
              min={0}
              value={addLineBoxes}
              onChange={(e) => setAddLineBoxes(e.target.value)}
            />
          </label>
          <label className="form-field">
            <span>น้ำหนัก (กก.)</span>
            <input
              className="form-control"
              type="number"
              min={0}
              step={0.01}
              value={addLineWeight}
              onChange={(e) => setAddLineWeight(e.target.value)}
            />
          </label>
        </div>
        <label className="form-field" style={{ marginTop: 8 }}>
          <span>หมายเหตุ (Admin)</span>
          <input
            className="form-control"
            placeholder="เช่น lot เดิมมีไม่พอ เบิกเพิ่มจาก lot อื่นแทน..."
            value={addLineNote}
            onChange={(e) => setAddLineNote(e.target.value)}
          />
        </label>
      </Modal>
    </section>
  );
}
