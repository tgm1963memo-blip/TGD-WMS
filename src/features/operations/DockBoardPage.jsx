import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { LoadingState } from '../../components/ui/LoadingState.jsx';
import { Modal } from '../../components/ui/Modal.jsx';
import { DateInputDMY } from '../../components/common/DateInputDMY.jsx';
import { useUserRole } from '../auth/UserRoleProvider.jsx';
import { useTranslation } from '../../i18n/languageProvider.jsx';
import {
  adminBlockDockSlot,
  adminReleaseDockBooking,
  getDockBoard,
  getDockScheduleConfig,
} from '../../services/dockScheduleService.js';
import {
  addDaysIso,
  bangkokTodayIso,
  formatSlotRange,
  getDockErrorMessage,
  timeToMinutes,
} from '../../utils/dockSlotUtils.js';
import { getDepositStatusLabel } from '../../utils/customerDepositStatusLabels.js';
import { getWithdrawalStatusLabel } from '../../utils/customerWithdrawalStatusLabels.js';

const MANAGER_ROLES = ['admin', 'warehouse_manager', 'warehouse_admin'];
const PX_PER_MINUTE = 1;

const KIND_LABEL = { DEPOSIT: 'ฝาก', WITHDRAWAL: 'เบิก', BLOCKED: 'ปิดช่อง' };
const KIND_CLASS = { DEPOSIT: '', WITHDRAWAL: ' dock-board-block--withdrawal', BLOCKED: ' dock-board-block--blocked' };

function requestPath(booking) {
  if (booking.booking_type === 'DEPOSIT') return `/customer/admin/deposit-review/${booking.request_id}`;
  if (booking.booking_type === 'WITHDRAWAL') return `/customer/admin/withdrawal-review?open=${booking.request_id}`;
  return null;
}

function statusLabel(booking, t) {
  if (!booking.request_status) return '';
  return booking.booking_type === 'DEPOSIT'
    ? getDepositStatusLabel(booking.request_status, t)
    : getWithdrawalStatusLabel(booking.request_status, t);
}

export function DockBoardPage() {
  const navigate = useNavigate();
  const t = useTranslation();
  const { role } = useUserRole();
  const canManage = MANAGER_ROLES.includes(role);
  const [date, setDate] = useState(bangkokTodayIso());
  const [config, setConfig] = useState(null);
  const [board, setBoard] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [blockTarget, setBlockTarget] = useState(null);
  const [blockNote, setBlockNote] = useState('');
  const [releaseTarget, setReleaseTarget] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    const [configResult, boardResult] = await Promise.all([getDockScheduleConfig(), getDockBoard(date)]);
    setLoading(false);
    if (configResult.error || boardResult.error) {
      setError((configResult.error ?? boardResult.error).message ?? 'โหลดตารางประตูไม่สำเร็จ');
      return;
    }
    setConfig(configResult.data);
    setBoard(boardResult.data);
  }, [date]);

  useEffect(() => { load(); }, [load]);

  const dayStart = timeToMinutes(config?.day_start) ?? 8 * 60;
  const dayEnd = timeToMinutes(config?.day_end) ?? 17 * 60;
  const breakStart = timeToMinutes(config?.break_start);
  const breakEnd = timeToMinutes(config?.break_end);
  const laneHeight = (dayEnd - dayStart) * PX_PER_MINUTE;
  const offset = (time) => ((timeToMinutes(time) ?? dayStart) - dayStart) * PX_PER_MINUTE;

  const hours = useMemo(() => {
    const list = [];
    for (let m = Math.ceil(dayStart / 60) * 60; m <= dayEnd; m += 60) {
      list.push({ label: `${String(m / 60).padStart(2, '0')}:00`, top: (m - dayStart) * PX_PER_MINUTE });
    }
    return list;
  }, [dayStart, dayEnd]);

  const doors = board?.doors ?? [];
  const bookings = useMemo(() => board?.bookings ?? [], [board]);

  const lanes = useMemo(() => doors.map((door) => {
    const doorBookings = bookings.filter((b) => b.door_id === door.id);
    const freeSlots = (door.slots ?? []).filter((slot) => !doorBookings.some((b) => (
      timeToMinutes(b.start_time) < timeToMinutes(slot.end) && timeToMinutes(b.end_time) > timeToMinutes(slot.start)
    )));
    return { door, bookings: doorBookings, freeSlots };
  }), [doors, bookings]);

  const counts = useMemo(() => ({
    deposit: bookings.filter((b) => b.booking_type === 'DEPOSIT').length,
    withdrawal: bookings.filter((b) => b.booking_type === 'WITHDRAWAL').length,
    free: lanes.reduce((sum, lane) => sum + (lane.door.is_active ? lane.freeSlots.length : 0), 0),
  }), [bookings, lanes]);

  function openBooking(booking) {
    if (booking.booking_type === 'BLOCKED') {
      if (canManage) setReleaseTarget(booking);
      return;
    }
    const path = requestPath(booking);
    if (path) navigate(path);
  }

  async function confirmBlock() {
    setBusy(true);
    const result = await adminBlockDockSlot({
      doorId: blockTarget.door.id,
      date,
      start: blockTarget.slot.start,
      note: blockNote,
    });
    setBusy(false);
    if (result.error) {
      setError(getDockErrorMessage(result.error) ?? result.error.message);
    }
    setBlockTarget(null);
    setBlockNote('');
    load();
  }

  async function confirmRelease() {
    setBusy(true);
    const result = await adminReleaseDockBooking(releaseTarget.id);
    setBusy(false);
    if (result.error) setError(result.error.message);
    setReleaseTarget(null);
    load();
  }

  const sortedBookings = [...bookings].sort((a, b) => a.start_time.localeCompare(b.start_time));
  const doorName = (doorId) => doors.find((d) => d.id === doorId)?.display_name ?? '';

  return (
    <section className="page-shell" data-testid="dock-board-page">
      <PageHeader
        title="ตารางประตูรายวัน"
        description="รถที่จองเข้ามาฝากหรือรับสินค้าแต่ละประตู กดที่บล็อกเพื่อเปิดคำขอ"
        actions={(
          <>
            <button type="button" className="btn btn-outline" aria-label="วันก่อนหน้า" onClick={() => setDate((d) => addDaysIso(d, -1))}>
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <DateInputDMY className="form-control" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} aria-label="วันที่" />
            <button type="button" className="btn btn-outline" aria-label="วันถัดไป" onClick={() => setDate((d) => addDaysIso(d, 1))}>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
            <button type="button" className="btn btn-outline" onClick={() => setDate(bangkokTodayIso())}>วันนี้</button>
          </>
        )}
      />

      {error ? <div className="banner banner-danger" role="alert">{error}</div> : null}

      {loading && !board ? <LoadingState message="กำลังโหลดตารางประตู…" /> : null}

      {board ? (
        <>
          <div className="action-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', marginBottom: 'var(--space-4)' }}>
            <div className="action-row" style={{ flexWrap: 'wrap' }}>
              <div className="form-card" style={{ margin: 0, padding: 'var(--space-2) var(--space-4)' }}>
                <div className="form-helper">รถเข้าฝาก</div>
                <strong className="num" style={{ fontSize: 'var(--text-xl)' }}>{counts.deposit} คัน</strong>
              </div>
              <div className="form-card" style={{ margin: 0, padding: 'var(--space-2) var(--space-4)' }}>
                <div className="form-helper">รถรับเบิก</div>
                <strong className="num" style={{ fontSize: 'var(--text-xl)' }}>{counts.withdrawal} คัน</strong>
              </div>
              <div className="form-card" style={{ margin: 0, padding: 'var(--space-2) var(--space-4)' }}>
                <div className="form-helper">ช่องว่างเหลือ</div>
                <strong className="num" style={{ fontSize: 'var(--text-xl)' }}>{counts.free} ช่อง</strong>
              </div>
            </div>
            <div className="dock-board-legend" aria-label="คำอธิบายสี">
              <span><span className="dock-board-swatch" aria-hidden="true" />ฝาก</span>
              <span><span className="dock-board-swatch dock-board-swatch--withdrawal" aria-hidden="true" />เบิก</span>
              <span><span className="dock-board-swatch dock-board-swatch--blocked" aria-hidden="true" />ปิดช่อง</span>
            </div>
          </div>

          {!board.working_day ? (
            <div className="dock-picker-empty" role="status" style={{ marginBottom: 'var(--space-4)' }}>
              วันนี้เป็นวันหยุดของคลัง ลูกค้าจองไม่ได้ (นัดที่แอดมินจัดไว้ยังแสดงด้านล่าง)
            </div>
          ) : null}

          <div className="dock-board-scroll">
            <div className="dock-board">
              <div className="dock-board-axis">
                <div className="dock-board-head" />
                <div className="dock-board-lane" style={{ height: laneHeight, backgroundImage: 'none' }}>
                  {hours.map((h) => (
                    <span key={h.label} className="dock-board-hour" style={{ top: h.top }}>{h.label}</span>
                  ))}
                </div>
              </div>
              {lanes.map(({ door, bookings: doorBookings, freeSlots }) => (
                <div key={door.id} className="dock-board-col">
                  <div className="dock-board-head">
                    <strong>{door.display_name}</strong>
                    <span>
                      รอบละ {door.slot_minutes} นาที · {door.allow_deposit && door.allow_withdrawal ? 'ฝาก/เบิก' : door.allow_deposit ? 'ฝากเท่านั้น' : 'เบิกเท่านั้น'}
                      {door.is_active ? '' : ' · ปิดใช้'}
                    </span>
                  </div>
                  <div className="dock-board-lane" style={{ height: laneHeight }}>
                    {breakStart != null && breakEnd != null ? (
                      <div className="dock-board-break" style={{ top: offset(config.break_start), height: (breakEnd - breakStart) * PX_PER_MINUTE }}>พักเที่ยง</div>
                    ) : null}
                    {canManage && door.is_active ? freeSlots.map((slot) => (
                      <button
                        key={slot.start}
                        type="button"
                        className="dock-board-free"
                        style={{ top: offset(slot.start) + 2, height: (timeToMinutes(slot.end) - timeToMinutes(slot.start)) * PX_PER_MINUTE - 4 }}
                        onClick={() => setBlockTarget({ door, slot })}
                        aria-label={`ปิดช่อง ${door.display_name} ${formatSlotRange(slot.start, slot.end)}`}
                      >
                        ว่าง {formatSlotRange(slot.start, slot.end)}
                      </button>
                    )) : null}
                    {doorBookings.map((booking) => (
                      <button
                        key={booking.id}
                        type="button"
                        className={`dock-board-block${KIND_CLASS[booking.booking_type] ?? ''}`}
                        style={{ top: offset(booking.start_time) + 2, height: (timeToMinutes(booking.end_time) - timeToMinutes(booking.start_time)) * PX_PER_MINUTE - 4 }}
                        onClick={() => openBooking(booking)}
                      >
                        <span className="dock-board-block-meta">{formatSlotRange(booking.start_time, booking.end_time)} · {KIND_LABEL[booking.booking_type]}</span>
                        <span className="dock-board-block-title">
                          {booking.booking_type === 'BLOCKED' ? (booking.note || 'ปิดช่อง') : `${booking.request_no ?? ''} · ${booking.customer_name ?? ''}`}
                        </span>
                        {booking.booking_type === 'BLOCKED' ? null : (
                          <span className="dock-board-block-meta">
                            {[booking.vehicle_registration || 'ยังไม่ระบุทะเบียน', statusLabel(booking, t)].filter(Boolean).join(' · ')}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="dock-board-list">
            {sortedBookings.length === 0 ? (
              <div className="dock-picker-empty">ยังไม่มีการจองในวันนี้</div>
            ) : sortedBookings.map((booking) => (
              <button key={booking.id} type="button" className="dock-board-list-item" onClick={() => openBooking(booking)}>
                <span className="num">
                  <strong>{formatSlotRange(booking.start_time, booking.end_time)}</strong>
                  <br />
                  <span className="form-helper">{KIND_LABEL[booking.booking_type]}</span>
                </span>
                <span>
                  <strong>{doorName(booking.door_id)}</strong>
                  <br />
                  {booking.booking_type === 'BLOCKED'
                    ? (booking.note || 'ปิดช่อง')
                    : `${booking.request_no ?? ''} · ${booking.customer_name ?? ''} · ${booking.vehicle_registration || 'ยังไม่ระบุทะเบียน'}`}
                </span>
              </button>
            ))}
          </div>

          <p className="form-helper" style={{ marginTop: 'var(--space-3)' }}>
            {canManage
              ? 'กดช่องว่างเพื่อปิดช่องนั้น (เช่น ซ่อมประตู) · ย้ายเวลาของคำขอได้จากหน้ารายละเอียดคำขอ'
              : 'ย้ายเวลาหรือปิดช่องได้เฉพาะหัวหน้าคลังและแอดมิน'}
          </p>
        </>
      ) : null}

      <Modal
        isOpen={Boolean(blockTarget)}
        onClose={() => setBlockTarget(null)}
        title="ปิดช่องนี้"
        size="sm"
        closeOnBackdrop={false}
        footer={(
          <div className="action-row">
            <button type="button" className="btn btn-outline" onClick={() => setBlockTarget(null)}>ยกเลิก</button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={confirmBlock}>ปิดช่อง</button>
          </div>
        )}
      >
        {blockTarget ? (
          <div className="form-field">
            <p style={{ margin: 0 }}>
              {blockTarget.door.display_name} · <span className="num">{formatSlotRange(blockTarget.slot.start, blockTarget.slot.end)}</span>
            </p>
            <p className="form-helper">ลูกค้าจะจองช่องนี้ไม่ได้จนกว่าจะเปิดใหม่</p>
            <label className="form-field">
              <span>เหตุผล</span>
              <input className="form-control" value={blockNote} onChange={(e) => setBlockNote(e.target.value)} placeholder="เช่น ซ่อมประตูม้วน" />
            </label>
          </div>
        ) : null}
      </Modal>

      <Modal
        isOpen={Boolean(releaseTarget)}
        onClose={() => setReleaseTarget(null)}
        title="เปิดช่องนี้ให้จองได้อีกครั้ง"
        size="sm"
        footer={(
          <div className="action-row">
            <button type="button" className="btn btn-outline" onClick={() => setReleaseTarget(null)}>ยกเลิก</button>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={confirmRelease}>เปิดช่อง</button>
          </div>
        )}
      >
        {releaseTarget ? (
          <p style={{ margin: 0 }}>
            {doorName(releaseTarget.door_id)} · <span className="num">{formatSlotRange(releaseTarget.start_time, releaseTarget.end_time)}</span>
            {releaseTarget.note ? ` · ${releaseTarget.note}` : ''}
          </p>
        ) : null}
      </Modal>
    </section>
  );
}
