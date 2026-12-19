import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { LoadingState } from '../../components/ui/LoadingState.jsx';
import { CustomerPortalLiveBanner } from '../../components/customer/CustomerPortalLiveBanner.jsx';
import { CustomerProcessTimeline } from '../../components/customer/CustomerProcessTimeline.jsx';
import { CustomerWithdrawalLinesTable } from '../../components/customer/CustomerWithdrawalLinesTable.jsx';
import { DateInputDMY } from '../../components/common/DateInputDMY.jsx';
import { ExcelImportExportToolbar } from '../../components/customer/ExcelImportExportToolbar.jsx';
import { CUSTOMER_WITHDRAWAL_STATUSES } from '../../data/customerPortalDemoData.js';
import {
  createCustomerWithdrawalRequest,
  getCustomerWithdrawalRequest,
  listCustomerWithdrawalRequestLines,
  upsertCustomerWithdrawalRequestLine,
  updateCustomerWithdrawalRequestDraft,
  deleteCustomerWithdrawalRequestLine,
  submitCustomerWithdrawalRequest,
  listCustomerWithdrawalRequestServices,
  upsertCustomerWithdrawalRequestService,
  deleteCustomerWithdrawalRequestService,
  listWithdrawalR3PermitItems,
  replaceWithdrawalR3PermitItems,
  setWithdrawalLineThaw,
} from '../../services/customerWithdrawalRequestService.js';
import { canWriteCustomerRequestServices } from '../../services/customerPortalServiceUtils.js';
import { listCustomerProducts, listR3CarcassTypes } from '../../services/customerProductCatalogService.js';
import { WithdrawalR3PermitPanel } from '../../components/customer/WithdrawalR3PermitPanel.jsx';
import { buildCatalogR3Map, compareR3Permit } from '../../utils/r3PermitComparisonUtils.js';
import { listAllProductServiceRates } from '../../services/productServiceRatesService.js';
import {
  getDepositInventoryLines,
} from '../../services/customerDepositRequestService.js';
import { uploadCustomerDocumentAttachments } from '../../services/customerDocumentAttachmentService.js';
import {
  mapWithdrawalHeaderForCopy,
  mapWithdrawalLinesForCopy,
} from '../../utils/customerRequestCopyUtils.js';
import {
  createEmptyWithdrawalLine,
  createInitialWithdrawalLines,
  getFilledWithdrawalLines,
  getIncompleteWithdrawalLines,
  getMatchedDepositLine,
  getWithdrawalBalanceInfo,
  WITHDRAWAL_LINE_DEFAULT_COUNT,
} from '../../utils/customerWithdrawalLineDefaults.js';
import {
  downloadCustomerWithdrawalLineTemplate,
  exportCustomerWithdrawalLinesExcel,
  mapImportedRowsToWithdrawalLines,
  parseCustomerWithdrawalLineImportFile,
} from '../../utils/customerWithdrawalLineExcelUtils.js';
import { CustomerRequestCustomerPicker } from '../../components/customer/CustomerRequestCustomerPicker.jsx';
import { useCustomerPortalProfile } from './useCustomerPortalProfile.js';
import { useTranslation } from '../../i18n/languageProvider.jsx';
import { DockSlotPicker } from '../../components/common/DockSlotPicker.jsx';
import { getActiveDockBookingsForRequests } from '../../services/dockScheduleService.js';
import { getDockErrorMessage, isDockSlotTakenError } from '../../utils/dockSlotUtils.js';

// Bounds a manually-typed dispatch date to a plausible near-term window — catches
// a mistyped year (e.g. 2027 instead of 2026) before it saves, since a real
// dispatch is never planned this far out. See DateInputDMY's BUDDHIST_ERA_OFFSET
// comment for the sibling class of year-typo it already guards against.
const MAX_DISPATCH_DATE_DAYS_AHEAD = 180;
const MAX_ATTACHMENT_SIZE = 10 * 1024 * 1024;
function maxDispatchDateIso() {
  const d = new Date();
  d.setDate(d.getDate() + MAX_DISPATCH_DATE_DAYS_AHEAD);
  return d.toISOString().split('T')[0];
}

const INITIAL_HEADER = {
  requested_dispatch_date: '',
  delivery_type: 'PICKUP',
  pickup_contact: '',
  destination: '',
  vehicle_registration: '',
  note: '',
  requires_r3_document: false,
};

function formatFileSize(size) {
  return `${(size / 1024).toFixed(1)} KB`;
}

export function CustomerWithdrawalRequestCreatePage() {
  const t = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const copyFromId = searchParams.get('copyFrom');
  const editId = searchParams.get('editId');
  const isEditMode = Boolean(editId);
  const { customerId, canWriteCustomerRequests, isRequestProxy, profile } = useCustomerPortalProfile();
  // Admin may key in a past date to record a backdated document (e.g. goods
  // that moved before the paperwork was made); everyone else starts from today.
  const canBackdate = profile?.role === 'admin';
  const [proxyCustomerId, setProxyCustomerId] = useState('');
  const effectiveCustomerId = isRequestProxy ? proxyCustomerId : customerId;
  const [header, setHeader] = useState(INITIAL_HEADER);
  const [lines, setLines] = useState(() => createInitialWithdrawalLines());
  const [nextLineKey, setNextLineKey] = useState(WITHDRAWAL_LINE_DEFAULT_COUNT + 1);
  const [editOriginalLineIds, setEditOriginalLineIds] = useState([]);
  const [depositLinesMap, setDepositLinesMap] = useState({});
  const [catalogProducts, setCatalogProducts] = useState([]);
  // Auxiliary per-request services (plug-in/OT/etc.) not tied to any single
  // product's weight — see tgd_customer_withdrawal_request_services /
  // billingRateCalc.js. Mirrors the deposit create page's equivalent.
  const [auxServiceOptions, setAuxServiceOptions] = useState([]);
  const [selectedAuxServices, setSelectedAuxServices] = useState({}); // rateId -> { checked, quantity, id }
  const [r3Attachments, setR3Attachments] = useState([]);
  const [r3AttachmentError, setR3AttachmentError] = useState('');
  const [r3Types, setR3Types] = useState([]);
  const [r3PermitItems, setR3PermitItems] = useState([]);
  const [submitError, setSubmitError] = useState('');
  const [importNotice, setImportNotice] = useState('');
  const [importing, setImporting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [copySourceNo, setCopySourceNo] = useState('');
  const [copyLoading, setCopyLoading] = useState(Boolean(copyFromId) || Boolean(editId));
  const [copyError, setCopyError] = useState('');
  // Dock door + time slot (tgd_dock_bookings); see DockSlotPicker.
  const [dockSlot, setDockSlot] = useState(null);
  const [dockBookingEnabled, setDockBookingEnabled] = useState(false);
  const [dockRefreshKey, setDockRefreshKey] = useState(0);
  const [editStatus, setEditStatus] = useState(null);

  useEffect(() => {
    let active = true;

    if (!copyFromId) {
      setCopyLoading(false);
      setCopySourceNo('');
      setCopyError('');
      return undefined;
    }

    setCopyLoading(true);
    setCopyError('');

    (async () => {
      try {
        const headerResult = await getCustomerWithdrawalRequest(copyFromId);
        if (!active) return;

        if (headerResult.error || !headerResult.data) {
          setCopyError(headerResult.error?.message ?? t('customer_request_copy_error'));
          setCopyLoading(false);
          return;
        }

        if (isRequestProxy) {
          setProxyCustomerId(headerResult.data.customer_id ?? '');
        }

        const sourceCustomerId = headerResult.data.customer_id;
        const [linesResult, catalogResult] = await Promise.all([
          listCustomerWithdrawalRequestLines(copyFromId),
          listCustomerProducts({ customerId: sourceCustomerId, activeOnly: true }),
        ]);

        if (!active) return;

        if (linesResult.error) {
          setCopyError(linesResult.error.message ?? t('customer_request_copy_error'));
          setCopyLoading(false);
          return;
        }

        const copiedLines = mapWithdrawalLinesForCopy(linesResult.data ?? [], catalogResult.data ?? []);
        setCopySourceNo(headerResult.data.withdrawal_no ?? copyFromId);
        setHeader(mapWithdrawalHeaderForCopy(headerResult.data));
        setLines(copiedLines);
        setNextLineKey(copiedLines.length + 1);
        setCopyLoading(false);
      } catch (err) {
        if (!active) return;
        setCopyError(err?.message ?? t('customer_request_copy_error'));
        setCopyLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [copyFromId, isRequestProxy, t]);

  useEffect(() => {
    let active = true;

    if (!editId) return undefined;

    setCopyLoading(true);
    setCopyError('');

    (async () => {
      try {
        const headerResult = await getCustomerWithdrawalRequest(editId);
        if (!active) return;

        if (headerResult.error || !headerResult.data) {
          setCopyError(headerResult.error?.message ?? 'ไม่สามารถโหลดข้อมูลได้');
          setCopyLoading(false);
          return;
        }

        if (isRequestProxy) setProxyCustomerId(headerResult.data.customer_id ?? '');

        setEditStatus(headerResult.data.status ?? null);

        const sourceCustomerId = headerResult.data.customer_id;
        const [linesResult, catalogResult] = await Promise.all([
          listCustomerWithdrawalRequestLines(editId),
          listCustomerProducts({ customerId: sourceCustomerId, activeOnly: true }),
        ]);
        if (!active) return;

        const sourceLines = linesResult.data ?? [];
        const catalogByCode = {};
        (catalogResult.data ?? []).forEach((p) => {
          if (p.customer_product_code) catalogByCode[p.customer_product_code] = p.id;
        });

        setHeader(mapWithdrawalHeaderForCopy(headerResult.data));

        const bookingResult = await getActiveDockBookingsForRequests('WITHDRAWAL', [editId]);
        if (!active) return;
        const booking = bookingResult.data?.[editId];
        setDockSlot(booking ? {
          doorId: booking.door_id,
          start: booking.start_time,
          end: booking.end_time,
          doorName: booking.door_display_name,
        } : null);

        const editLines = sourceLines.map((line, index) => ({
          key: index + 1,
          lineId: line.id,
          catalog_product_id: catalogByCode[line.customer_product_code] ?? '',
          customer_product_code: line.customer_product_code ?? '',
          product_code: line.internal_product_code ?? '',
          product_id: line.product_id ?? '',
          product_name: line.product_name ?? '',
          source_deposit_request_id: line.source_customer_deposit_request_id ?? '',
          // A LOT can span more than one tracking code (see the several
          // "lot fanout" fixes elsewhere in this codebase) — when the line
          // already has a specific tracking_code (e.g. from FEFO
          // auto-allocation), re-loading it as a bare LOT identifier can
          // resolve to a *different* batch under the same lot number than
          // the one actually allocated. Prefer the precise identifier.
          identifier_type: line.tracking_code ? 'TRACKING_CODE' : 'LOT',
          identifier_value: line.tracking_code || line.source_lot_no || line.lot_no || '',
          lot_no: line.source_lot_no ?? line.lot_no ?? '',
          mfg_date: line.mfg_date ?? '',
          exp_date: line.exp_date ?? '',
          // Restores the packaging-unit code (e.g. CASE) as the dropdown's
          // mode when the line was originally entered that way, not just
          // the raw BOXES/WEIGHT column -- same fix as the deposit page.
          withdrawal_qty_mode: line.entry_unit_code || line.pack_entry_mode || (String(line.requested_boxes ?? '').trim() !== '' ? 'BOXES' : 'WEIGHT'),
          entry_unit_code: line.entry_unit_code ?? '',
          entry_unit_qty: line.entry_unit_qty != null ? String(line.entry_unit_qty) : '',
          requested_qty: String(line.requested_qty ?? ''),
          requested_boxes: String(line.requested_boxes ?? ''),
          requested_weight: String(line.requested_weight ?? ''),
          picking_rule: line.picking_rule ?? 'FEFO',
          note: line.note ?? '',
          requires_thaw: line.requires_thaw === true,
          saved_requires_thaw: line.requires_thaw === true,
        }));

        const padded = [...editLines];
        for (let i = editLines.length; i < Math.max(WITHDRAWAL_LINE_DEFAULT_COUNT, editLines.length); i += 1) {
          padded.push(createEmptyWithdrawalLine(i + 1));
        }

        setEditOriginalLineIds(sourceLines.map((l) => l.id));
        setLines(padded);
        setNextLineKey(padded.length + 1);
        setCopyLoading(false);
      } catch (err) {
        if (!active) return;
        setCopyError(err?.message ?? 'ไม่สามารถโหลดข้อมูลได้');
        setCopyLoading(false);
      }
    })();

    return () => { active = false; };
  }, [editId, isRequestProxy]);

  useEffect(() => {
    let active = true;
    if (!effectiveCustomerId) {
      setDepositLinesMap({});
      return undefined;
    }

    getDepositInventoryLines({ customerId: effectiveCustomerId, excludeWithdrawalRequestId: editId || undefined }).then((result) => {
      if (!active) return;
      if (result.error) {
        setSubmitError(result.error.message ?? 'โหลดรายการสินค้าคงเหลือไม่สำเร็จ กรุณาลองรีเฟรชหน้าใหม่');
        return;
      }
      const allLines = result.data ?? [];

      const linesByDeposit = {};
      allLines.forEach((l) => {
        if (!linesByDeposit[l.deposit_request_id]) linesByDeposit[l.deposit_request_id] = [];
        linesByDeposit[l.deposit_request_id].push(l);
      });

      setDepositLinesMap(linesByDeposit);
    });

    return () => { active = false; };
    // editId must stay in deps: after a first save, handleSubmit navigates
    // to ?editId=<newId> with { replace: true } on this same mounted page
    // (no remount) — without refetching here, the draft's own just-saved
    // lines keep counting as claims against themselves (excludeWithdrawalRequestId
    // stays stale at its pre-save value), showing "เกินยอดคงเหลือ" on stock
    // the customer actually still has.
  }, [effectiveCustomerId, editId]);

  // Loaded in edit/copy mode too — the ร.3 comparison needs each line's
  // catalog ร.3 type, and unsaved lines carry no snapshot of their own.
  useEffect(() => {
    let active = true;
    if (!effectiveCustomerId) {
      setCatalogProducts([]);
      return undefined;
    }

    listCustomerProducts({ customerId: effectiveCustomerId, activeOnly: true }).then((result) => {
      if (!active) return;
      setCatalogProducts(result.data ?? []);
    });

    return () => { active = false; };
  }, [effectiveCustomerId]);

  useEffect(() => {
    listR3CarcassTypes().then((result) => setR3Types(result.data ?? []));
  }, []);

  // Copies deliberately start with no permit rows — every shipment has its
  // own ร.3.
  useEffect(() => {
    if (!editId) return undefined;
    let active = true;
    listWithdrawalR3PermitItems(editId).then((result) => {
      if (!active || result.error) return;
      setR3PermitItems((result.data ?? []).map((row) => ({
        r3_no: row.r3_no ?? '',
        r3_carcass_type_code: row.r3_carcass_type_code,
        permitted_kg: row.permitted_kg != null ? String(row.permitted_kg) : '',
      })));
    });
    return () => { active = false; };
  }, [editId]);

  // Aux service rates (PLUG_IN/OVERTIME/etc.) are unit_basis PER_HOUR/FLAT —
  // the same filter the deposit create page uses, since this is a generic,
  // service-type-agnostic mechanism (see billingRateCalc.js's
  // computeAuxiliaryServiceLines). Storage/HANDLING_IN/OUT rates never match
  // this filter, so they're never offered here — they're billed automatically
  // from received/withdrawn weight, not selected manually.
  useEffect(() => {
    if (!effectiveCustomerId) {
      setAuxServiceOptions([]);
      return undefined;
    }
    let active = true;
    listAllProductServiceRates({ customerId: effectiveCustomerId, isActive: true }).then((result) => {
      if (!active) return;
      const options = (result.data ?? []).filter((r) => r.unit_basis === 'FLAT' || r.unit_basis === 'PER_HOUR');
      setAuxServiceOptions(options);
    });
    return () => { active = false; };
  }, [effectiveCustomerId]);

  useEffect(() => {
    if (!editId) return undefined;
    let active = true;
    listCustomerWithdrawalRequestServices(editId).then((result) => {
      if (!active || result.error) return;
      const selections = {};
      for (const row of (result.data ?? [])) {
        selections[row.service_rate_id] = { checked: true, quantity: row.quantity, id: row.id };
      }
      setSelectedAuxServices(selections);
    });
    return () => { active = false; };
  }, [editId]);

  // Auto-fill pickup_contact with logged-in user's name on new forms
  useEffect(() => {
    if (!profile || isEditMode || copyFromId) return;
    const name = profile.display_name
      || [profile.first_name, profile.last_name].filter(Boolean).join(' ')
      || profile.email
      || '';
    if (name) setHeader((h) => (h.pickup_contact ? h : { ...h, pickup_contact: name }));
  }, [profile, isEditMode, copyFromId]);

  if (copyLoading) {
    return (
      <section className="page-shell customer-portal-page" data-testid="customer-withdrawal-request-create-page">
        <LoadingState message={t('customer_request_copy_loading')} />
      </section>
    );
  }

  function updateHeaderField(field, value) {
    setHeader((current) => ({ ...current, [field]: value }));

    setSubmitError('');
  }

  function addLine() {
    setLines((current) => [...current, createEmptyWithdrawalLine(nextLineKey)]);
    setNextLineKey((current) => current + 1);

    setSubmitError('');
  }

  function removeLine(lineKey) {
    setLines((current) => {
      if (current.length <= 1) return current;
      return current.filter((line) => line.key !== lineKey);
    });

    setSubmitError('');
  }

  function handleR3Attachments(event) {
    const selected = Array.from(event.target.files ?? []);
    const oversized = selected.find((file) => file.size > MAX_ATTACHMENT_SIZE);
    setR3AttachmentError(oversized ? t('customer_deposit_attachment_size_error').replace('{filename}', oversized.name) : '');
    setR3Attachments((current) => [
      ...current,
      ...selected.filter((file) => file.size <= MAX_ATTACHMENT_SIZE),
    ]);
    if (selected.length) updateHeaderField('requires_r3_document', true);
    event.target.value = '';
  }

  async function handleImportFile(file) {
    setImporting(true);
    setSubmitError('');
    setImportNotice('');

    try {
      const { rows, errors: parseErrors } = await parseCustomerWithdrawalLineImportFile(file);

      if (parseErrors.length) {
        setSubmitError(parseErrors.join(' '));
        return;
      }

      const allDepositLines = Object.values(depositLinesMap).flat();
      const { lines: importedLines, errors: rowErrors } = mapImportedRowsToWithdrawalLines(rows, catalogProducts, allDepositLines, nextLineKey);

      if (!importedLines.length) {
        setSubmitError(rowErrors.length ? rowErrors.join(' ') : t('excel_import_empty'));
        return;
      }

      setLines(importedLines);
      setNextLineKey(importedLines[importedLines.length - 1].key + 1);
      if (rowErrors.length) {
        setImportNotice(`${importedLines.length} ${t('excel_import_success')} (${rowErrors.length} skipped) — ${rowErrors.join(' ')}`);
      }
    } catch (importError) {
      setSubmitError(importError.message ?? t('excel_import_error'));
    } finally {
      setImporting(false);
    }
  }

  function normalizeLotNo(rawLot) {
    return rawLot === '__null_lot__' ? '' : (rawLot || null);
  }

  // activeLines (the filtered, product+qty-only subset) doesn't share indices
  // with the table's own # column once any row is skipped — resolve the row
  // number a user actually sees on screen by the line's stable key instead of
  // reusing a loop index into a filtered array.
  function displayRowNo(line) {
    const idx = lines.findIndex((l) => l.key === line.key);
    return idx === -1 ? '?' : idx + 1;
  }

  async function saveFormData(shouldSubmit) {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitError('');
    // Set once a new request exists; if a later step fails, the form switches
    // to editing that draft so a retry does not create a second request (which
    // would also hold a second dock slot).
    let createdRequestId = null;
    let navigatedAway = false;
    const showHeaderError = (error) => {
      if (isDockSlotTakenError(error)) {
        setDockSlot(null);
        setDockRefreshKey((key) => key + 1);
      }
      setSubmitError(getDockErrorMessage(error) ?? error.message ?? t('customer_portal_load_error'));
    };

    try {
      if (!canWriteCustomerRequests) {
        setSubmitError(t('customer_portal_no_customer_scope'));
        return;
      }

      if (isRequestProxy && !proxyCustomerId) {
        setSubmitError(t('customer_request_proxy_customer_required'));
        return;
      }

      if (isEditMode && editStatus && editStatus !== 'WITHDRAWAL_DRAFT') {
        setSubmitError('คำขอนี้ไม่อยู่ในสถานะร่าง ไม่สามารถแก้ไขหรือส่งได้ (สถานะ: ' + editStatus + ')');
        return;
      }

      const incompleteLines = getIncompleteWithdrawalLines(lines);
      if (incompleteLines.length) {
        const rowNumbers = incompleteLines.map(({ index }) => index + 1).join(', ');
        setSubmitError(`กรุณากรอกจำนวนที่ต้องการเบิกให้ครบในแถวที่ ${rowNumbers} หรือเอาสินค้าในแถวนั้นออก ก่อนบันทึก`);
        return;
      }

      const activeLines = getFilledWithdrawalLines(lines);
      if (!activeLines.length) {
        setSubmitError(t('customer_deposit_catalog_required'));
        return;
      }

      const allDepositLines = Object.values(depositLinesMap).flat();

      for (let i = 0; i < activeLines.length; i++) {
        const line = activeLines[i];
        const lot = normalizeLotNo(line.lot_no);
        if (!lot && !line.source_deposit_request_id) {
          setSubmitError(`รายการที่ ${displayRowNo(line)}: ถ้าไม่สามารถระบุ LOT ที่ชัดเจนได้ กรุณาเลือกแหล่งที่มา (ใบฝาก)`);
          return;
        }

        const matchedDepositLine = getMatchedDepositLine(line, allDepositLines);
        const weightPerBox = matchedDepositLine?.weight_per_box ? Number(matchedDepositLine.weight_per_box) : null;
        if (!weightPerBox) {
          const boxesFilled = String(line.requested_boxes ?? '').trim() !== '';
          const weightFilled = String(line.requested_weight ?? '').trim() !== '';
          if (!boxesFilled || !weightFilled) {
            setSubmitError(`รายการที่ ${displayRowNo(line)}: ไม่ทราบน้ำหนักต่อกล่อง กรุณาระบุทั้งจำนวนกล่องและน้ำหนัก`);
            return;
          }
        }

        const {
          availableBoxBalance,
          availableWtBalance,
          exceedsBoxBalance,
          exceedsWtBalance,
        } = getWithdrawalBalanceInfo(line, allDepositLines, activeLines);
        const availableBoxBalanceLabel = Math.max(0, availableBoxBalance);
        const availableWtBalanceLabel = Math.max(0, availableWtBalance);
        if (exceedsBoxBalance) {
          setSubmitError(`รายการที่ ${displayRowNo(line)}: จำนวนกล่องที่เบิกเกินยอดคงเหลือ (เหลือให้ใช้ ${availableBoxBalanceLabel} กล่อง)`);
          return;
        }
        if (exceedsWtBalance) {
          setSubmitError(`รายการที่ ${displayRowNo(line)}: น้ำหนักที่เบิกเกินยอดคงเหลือ (เหลือให้ใช้ ${availableWtBalanceLabel.toFixed(2)} กก.)`);
          return;
        }
      }

      // ร.3 check is warn-only (agreed with ops): confirm, never block.
      if (shouldSubmit && header.requires_r3_document) {
        const r3Check = compareR3Permit({
          lines: activeLines,
          permitItems: r3PermitItems,
          carcassTypes: r3Types,
          catalogR3Map: buildCatalogR3Map(catalogProducts),
        });
        const warnings = [];
        if (!r3PermitItems.some((item) => item.r3_carcass_type_code)) warnings.push('- ยังไม่ได้กรอกยอดตามใบ ร.3');
        if (r3Check.hasOver) warnings.push('- น้ำหนักเบิกบางประเภทเกินยอดที่ ร.3 อนุญาต');
        if (r3Check.hasNotOnPermit) warnings.push('- มีสินค้าประเภทที่ไม่ได้ระบุในใบ ร.3');
        if (r3Check.hasUncategorized) warnings.push('- มีสินค้าที่ยังไม่ได้ตั้งประเภท ร.3 ในแคตตาล็อก');
        if (warnings.length && !window.confirm(`ตรวจพบเรื่องเอกสาร ร.3:\n${warnings.join('\n')}\n\nต้องการส่งคำขอต่อหรือไม่?`)) {
          return;
        }
      }

      if (dockBookingEnabled && !isRequestProxy && !dockSlot) {
        setSubmitError('กรุณาเลือกประตูและช่วงเวลาที่จะมารับสินค้า');
        return;
      }

      setSubmitting(true);

      let requestId;

      if (isEditMode) {
        const updateResult = await updateCustomerWithdrawalRequestDraft(editId, {
          requestedDispatchDate: header.requested_dispatch_date,
          deliveryType: header.delivery_type,
          pickupContact: header.pickup_contact,
          destination: header.destination,
          note: header.note,
          vehicleRegistration: header.vehicle_registration,
          requiresR3Document: header.requires_r3_document,
          dockSlot,
        });

        if (updateResult.error) {
          showHeaderError(updateResult.error);
          return;
        }

        requestId = editId;
      } else {
        const createResult = await createCustomerWithdrawalRequest({
          requestedDispatchDate: header.requested_dispatch_date,
          deliveryType: header.delivery_type,
          pickupContact: header.pickup_contact,
          destination: header.destination,
          note: header.note,
          vehicleRegistration: header.vehicle_registration,
          requiresR3Document: header.requires_r3_document,
          customerId: isRequestProxy ? proxyCustomerId : null,
          dockSlot,
        });

        if (createResult.error) {
          showHeaderError(createResult.error);
          return;
        }

        requestId = createResult.data?.id;
        createdRequestId = requestId ?? null;

        if (!requestId) {
          setSubmitError('ไม่สามารถสร้างคำขอได้ กรุณาลองใหม่');
          return;
        }
      }

      if (isEditMode) {
        const activeLineIds = new Set(activeLines.map((l) => l.lineId).filter(Boolean));
        const toDelete = editOriginalLineIds.filter((id) => !activeLineIds.has(id));
        for (const deletedId of toDelete) {
          await deleteCustomerWithdrawalRequestLine(requestId, deletedId);
        }
      }

      for (let index = 0; index < activeLines.length; index += 1) {
        const line = activeLines[index];
        const normalizedLot = normalizeLotNo(line.lot_no);
        const matchedDepositLine = getMatchedDepositLine(line, allDepositLines);
        // line.withdrawal_qty_mode drives the dropdown UI and can hold a
        // packaging-unit code (e.g. CASE) as well as BOXES/WEIGHT -- but the
        // DB column only ever accepts BOXES/WEIGHT, so a unit-code
        // selection is sent as WEIGHT (both values are already fully
        // derived by then) plus the actual unit + qty separately for audit.
        const isCustomUnitMode = line.withdrawal_qty_mode !== 'BOXES' && line.withdrawal_qty_mode !== 'WEIGHT';
        const lineResult = await upsertCustomerWithdrawalRequestLine(requestId, {
          lineId: isEditMode ? (line.lineId ?? null) : null,
          lineNo: index + 1,
          sourceDepositRequestId: line.source_deposit_request_id || null,
          sourceDepositRequestLineId: line.source_deposit_request_line_id || null,
          sourceLotNo: normalizedLot,
          trackingCode: matchedDepositLine?.tracking_code || null,
          customerProductCode: line.customer_product_code,
          internalProductCode: line.product_code,
          productName: line.product_name,
          lotNo: normalizedLot,
          mfgDate: line.mfg_date || null,
          expDate: line.exp_date || null,
          requestedQty: line.requested_qty,
          requestedBoxes: line.requested_boxes,
          requestedWeight: line.requested_weight,
          pickingRule: line.picking_rule,
          note: line.note,
          packEntryMode: isCustomUnitMode ? 'WEIGHT' : line.withdrawal_qty_mode,
          entryUnitCode: isCustomUnitMode ? line.withdrawal_qty_mode : null,
          entryUnitQty: isCustomUnitMode ? line.entry_unit_qty : null,
        });

        if (lineResult.error) {
          const rawMessage = lineResult.error.message ?? t('customer_portal_load_error');
          setSubmitError(`รายการที่ ${displayRowNo(line)}: ${rawMessage}`);
          return;
        }

        // ละลาย lives outside the line upsert RPC (staff can also change it
        // after submit) — only call when it differs from what's saved.
        const savedLineId = lineResult.data?.id ?? line.lineId;
        if (savedLineId && Boolean(line.requires_thaw) !== Boolean(line.saved_requires_thaw)) {
          const thawResult = await setWithdrawalLineThaw(savedLineId, line.requires_thaw);
          if (thawResult.error) {
            setSubmitError(`รายการที่ ${displayRowNo(line)}: บันทึกการละลายไม่สำเร็จ — ${thawResult.error.message ?? ''}`);
            return;
          }
          line.saved_requires_thaw = Boolean(line.requires_thaw);
          setLines((current) => current.map((l) => (l.key === line.key ? { ...l, saved_requires_thaw: Boolean(line.requires_thaw) } : l)));
        }

        if (lineResult.data?.id) {
          const newLineId = lineResult.data.id;
          line.lineId = newLineId;
          setLines((current) => current.map((l) => (l.key === line.key ? { ...l, lineId: newLineId } : l)));
          setEditOriginalLineIds((current) => (current.includes(newLineId) ? current : [...current, newLineId]));
        }
      }

      for (const [rateId, selection] of Object.entries(selectedAuxServices)) {
        if (selection?.checked) {
          const serviceResult = await upsertCustomerWithdrawalRequestService(requestId, {
            id: selection.id ?? null,
            serviceRateId: rateId,
            quantity: selection.quantity ?? 1,
          });
          if (serviceResult.error) {
            setSubmitError(serviceResult.error.message ?? t('customer_portal_load_error'));
            return;
          }
        } else if (selection?.id) {
          // Previously saved (has a real id) but unchecked since — remove it,
          // otherwise it keeps existing (and being billed) despite the UI
          // showing it unchecked.
          const deleteResult = await deleteCustomerWithdrawalRequestService(selection.id);
          if (deleteResult.error) {
            setSubmitError(deleteResult.error.message ?? t('customer_portal_load_error'));
            return;
          }
        }
      }

      // Unticking ร.3 on an existing draft clears its saved permit rows.
      if (header.requires_r3_document || (isEditMode && r3PermitItems.length)) {
        const permitResult = await replaceWithdrawalR3PermitItems(
          requestId,
          header.requires_r3_document ? r3PermitItems : [],
        );
        if (permitResult.error) {
          setSubmitError(permitResult.error.message ?? 'บันทึกยอด ร.3 ไม่สำเร็จ');
          return;
        }
      }

      if (r3Attachments.length) {
        const attachmentResult = await uploadCustomerDocumentAttachments({
          documentType: 'CUSTOMER_WITHDRAWAL_REQUEST',
          documentId: requestId,
          customerId: effectiveCustomerId,
          files: r3Attachments,
          uploadedByUserId: profile?.id ?? null,
          uploadedByEmail: profile?.email ?? null,
        });

        if (attachmentResult.error) {
          setSubmitError(attachmentResult.error.message ?? 'อัปโหลดใบ ร.3 ไม่สำเร็จ');
          return;
        }

        setR3Attachments([]);
      }

      if (!shouldSubmit) {
        navigatedAway = true;
        navigate(`/customer/withdrawal-request/new?editId=${requestId}`, { replace: true });
        return;
      }

      const submitResult = await submitCustomerWithdrawalRequest(requestId);

      if (submitResult.error) {
        setSubmitError(submitResult.error.message ?? t('customer_portal_load_error'));
        return;
      }

      navigatedAway = true;
      navigate('/customer/withdrawal-request');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
      if (createdRequestId && !isEditMode && !navigatedAway) {
        navigate(`/customer/withdrawal-request/new?editId=${createdRequestId}`, { replace: true });
      }
    }
  }

  async function handleSaveDraft(event) {
    event.preventDefault();
    await saveFormData(false);
  }

  async function handleSubmit(event) {
    event.preventDefault();
    await saveFormData(true);
  }

  // Mirrors the same check saveFormData() runs before it will actually submit —
  // computed here too so the submit button is visibly locked up front instead
  // of only failing with an error banner after the customer clicks it.
  const allDepositLinesForBalanceCheck = Object.values(depositLinesMap).flat();
  const hasBalanceExceeded = lines.some((line) => {
    const { exceedsBoxBalance, exceedsWtBalance } = getWithdrawalBalanceInfo(line, allDepositLinesForBalanceCheck, lines);
    return exceedsBoxBalance || exceedsWtBalance;
  });

  return (
    <section className="page-shell customer-portal-page" data-testid="customer-withdrawal-request-create-page">
      <PageHeader
        title={isEditMode ? 'แก้ไขร่างใบแจ้งเบิก' : t('customer_withdrawal_create_title')}
        description={isEditMode ? undefined : t('customer_withdrawal_description')}
        actions={(
          <Link className="btn btn-secondary" data-testid="customer-withdrawal-back-to-list" to="/customer/withdrawal-request">
            {t('customer_withdrawal_back_to_list')}
          </Link>
        )}
      />
      <CustomerPortalLiveBanner />

      <p className="form-helper" data-testid="customer-withdrawal-auto-number-hint">{t('customer_request_auto_number_hint')}</p>

      {copySourceNo ? (
        <div className="banner banner-info" data-testid="customer-withdrawal-copy-banner" role="status">
          {t('customer_request_copy_banner').replace('{sourceNo}', copySourceNo)}
        </div>
      ) : null}

      {copyError ? (
        <div className="banner banner-danger" role="alert">{copyError}</div>
      ) : null}

      <div className="customer-process-card">
        <h3>Withdrawal status timeline</h3>
        <CustomerProcessTimeline statuses={CUSTOMER_WITHDRAWAL_STATUSES} testId="customer-withdrawal-status-timeline" />
      </div>

      {submitError ? <div className="banner banner-danger" role="alert">{submitError}</div> : null}
      {importNotice ? <div className="banner banner-warning" role="status">{importNotice}</div> : null}

      <form className="form-card customer-portal-form" data-testid="customer-withdrawal-request-form" onSubmit={handleSubmit}>
        {isRequestProxy ? (
          <CustomerRequestCustomerPicker
            onChange={setProxyCustomerId}
            testId="customer-withdrawal-proxy-customer-select"
            value={proxyCustomerId}
          />
        ) : null}

        <div className="customer-deposit-lines-panel">
          <div className="customer-deposit-lines-header">
            <h3>{t('customer_withdrawal_lines_title')}</h3>
            <div className="action-row">
              <ExcelImportExportToolbar
                disabled={!canWriteCustomerRequests || importing}
                exportTestId="customer-withdrawal-export-button"
                importTestId="customer-withdrawal-import-input"
                onExport={() => exportCustomerWithdrawalLinesExcel(lines)}
                onImportFile={handleImportFile}
                onTemplate={() => downloadCustomerWithdrawalLineTemplate(Object.values(depositLinesMap).flat())}
                templateTestId="customer-withdrawal-template-button"
              />
              <button className="btn btn-secondary" data-testid="customer-withdrawal-add-line-button" disabled={importing} onClick={addLine} type="button">
                {t('customer_deposit_add_line')}
              </button>
            </div>
          </div>

          <CustomerWithdrawalLinesTable
            customerId={effectiveCustomerId}
            depositLinesMap={depositLinesMap}
            lines={lines}
            onChange={setLines}
            onRemoveLine={removeLine}
          />
        </div>

        {canWriteCustomerRequestServices(profile?.role) && auxServiceOptions.length > 0 && (
          <div className="form-section" style={{ marginBottom: 16 }} data-testid="customer-withdrawal-aux-services-section">
            <h4 style={{ margin: '0 0 8px', fontSize: 14 }}>บริการเสริม (ไม่ผูกกับน้ำหนักสินค้า)</h4>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {auxServiceOptions.map((opt) => {
                const sel = selectedAuxServices[opt.id] ?? { checked: false, quantity: 1 };
                return (
                  <div key={opt.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 10px', background: sel.checked ? 'var(--color-success-soft)' : 'var(--color-surface-muted)', borderRadius: 8 }}>
                    <input
                      type="checkbox"
                      checked={sel.checked}
                      onChange={(e) => setSelectedAuxServices((prev) => ({
                        ...prev,
                        [opt.id]: { ...sel, checked: e.target.checked, quantity: sel.quantity ?? 1 },
                      }))}
                    />
                    <span style={{ flex: 1, fontSize: 13 }}>
                      {opt.note || opt.service_type} — {Number(opt.rate).toLocaleString('th-TH', { minimumFractionDigits: 2 })} บาท{opt.unit_basis === 'PER_HOUR' ? '/ชม.' : ''}
                      {opt.max_quantity ? ` (สูงสุด ${opt.max_quantity}${opt.unit_basis === 'PER_HOUR' ? ' ชม.' : ''})` : ''}
                    </span>
                    {opt.unit_basis === 'PER_HOUR' && sel.checked && (
                      <input
                        type="number"
                        min="0"
                        max={opt.max_quantity || undefined}
                        step="0.5"
                        placeholder="ชม."
                        value={sel.quantity ?? 1}
                        onChange={(e) => setSelectedAuxServices((prev) => ({
                          ...prev,
                          [opt.id]: { ...sel, quantity: e.target.value },
                        }))}
                        style={{ width: 80, padding: '4px 8px', fontSize: 12 }}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="form-grid">
          <label className="form-field">
            <span>{t('customer_field_requested_dispatch_date')}</span>
            <DateInputDMY className="form-control" data-testid="customer-withdrawal-dispatch-date" max={maxDispatchDateIso()} min={canBackdate ? undefined : new Date().toISOString().split('T')[0]} onChange={(e) => updateHeaderField('requested_dispatch_date', e.target.value)} required value={header.requested_dispatch_date} />
          </label>
          <label className="form-field">
            <span>{t('customer_field_pickup_contact')}</span>
            <input className="form-control" data-testid="customer-withdrawal-pickup-contact" onChange={(e) => updateHeaderField('pickup_contact', e.target.value)} required value={header.pickup_contact} />
          </label>
          <label className="form-field">
            <span>{t('customer_field_destination')}</span>
            <input className="form-control" onChange={(e) => updateHeaderField('destination', e.target.value)} value={header.destination} />
          </label>
          <label className="form-field">
            <span>{t('customer_field_vehicle_registration')}</span>
            <input className="form-control" data-testid="customer-withdrawal-vehicle-registration" onChange={(e) => updateHeaderField('vehicle_registration', e.target.value)} value={header.vehicle_registration} />
          </label>
          <label className="form-field form-field-span-2">
            <span>{t('customer_field_note')}</span>
            <textarea className="form-control" onChange={(e) => updateHeaderField('note', e.target.value)} rows={3} value={header.note} />
          </label>
          <section className={dockBookingEnabled ? 'form-field-span-2 dock-slot-section' : 'form-field-span-2'} aria-label="ประตูและเวลามารับสินค้า">
            {dockBookingEnabled ? <h3>ประตูและเวลามารับสินค้า</h3> : null}
            <DockSlotPicker
              type="WITHDRAWAL"
              date={header.requested_dispatch_date}
              value={dockSlot}
              onChange={setDockSlot}
              excludeRequestId={isEditMode ? editId : null}
              required={!isRequestProxy}
              refreshKey={dockRefreshKey}
              onAvailabilityLoaded={({ bookingEnabled }) => setDockBookingEnabled(bookingEnabled)}
              testIdPrefix="customer-withdrawal-dock"
            />
          </section>
          <label className="form-field-span-2 form-checkbox-field">
            <input
              type="checkbox"
              data-testid="customer-withdrawal-r3-document"
              checked={header.requires_r3_document}
              onChange={(e) => updateHeaderField('requires_r3_document', e.target.checked)}
            />
            <span className="form-checkbox-text">
              <span className="form-checkbox-title">{t('customer_field_r3_document')}</span>
              <span className="form-helper">{t('customer_field_r3_document_help')}</span>
            </span>
          </label>
        </div>

        {header.requires_r3_document ? (
          <WithdrawalR3PermitPanel
            items={r3PermitItems}
            onItemsChange={setR3PermitItems}
            lines={getFilledWithdrawalLines(lines)}
            carcassTypes={r3Types}
            catalogR3Map={buildCatalogR3Map(catalogProducts)}
          />
        ) : null}

        <div className="customer-attachment-panel">
          <label className="form-field">
            <span>แนบใบ ร.3</span>
            <input
              accept=".pdf,.jpg,.jpeg,.png,.xls,.xlsx,.doc,.docx"
              data-testid="customer-withdrawal-r3-attachment-input"
              multiple
              onChange={handleR3Attachments}
              type="file"
            />
          </label>
          <p className="form-helper" data-testid="customer-withdrawal-r3-attachment-demo-note">
            ไฟล์จะถูกอัปโหลดและแนบกับใบเบิกนี้เมื่อบันทึกหรือส่งคำขอ
          </p>
          {r3AttachmentError ? <p className="field-error" role="alert">{r3AttachmentError}</p> : null}
          <ul className="customer-attachment-list" data-testid="customer-withdrawal-r3-attachment-list">
            {r3Attachments.map((file, index) => (
              <li key={`${file.name}-${file.lastModified}`}>
                <span>{file.name} ({file.type || 'unknown'}, {formatFileSize(file.size)})</span>
                <button
                  className="btn btn-secondary"
                  data-testid="customer-withdrawal-r3-attachment-remove-button"
                  onClick={() => setR3Attachments((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                  type="button"
                >
                  {t('customer_deposit_attachment_remove')}
                </button>
              </li>
            ))}
          </ul>
        </div>

        {hasBalanceExceeded ? (
          <div className="banner banner-danger" role="alert" data-testid="customer-withdrawal-balance-exceeded-banner">
            มีรายการเบิกเกินยอดคงเหลือ กรุณาแก้ไขจำนวนกล่อง/น้ำหนักให้ไม่เกินยอดคงเหลือก่อนส่งคำขอ
          </div>
        ) : null}
        <div className="action-row customer-portal-form-actions">
          <Link className="btn btn-secondary" to="/customer/withdrawal-request">{t('close')}</Link>
          <button className="btn btn-secondary" data-testid="customer-withdrawal-save-draft-button" disabled={submitting} onClick={handleSaveDraft} type="button">
            {submitting ? t('customer_withdrawal_submitting') : 'บันทึกร่าง'}
          </button>
          <button
            className="btn btn-primary"
            data-testid="customer-withdrawal-submit-button"
            disabled={submitting || hasBalanceExceeded}
            title={hasBalanceExceeded ? 'มีรายการเบิกเกินยอดคงเหลือ — แก้ไขก่อนส่งคำขอ' : undefined}
            type="submit"
          >
            {submitting ? t('customer_withdrawal_submitting') : 'ส่งยืนยันการแจ้งเบิก'}
          </button>
        </div>
      </form>
    </section>
  );
}
