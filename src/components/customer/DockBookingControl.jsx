import { useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { Modal } from '../ui/Modal.jsx';
import { DateInputDMY } from '../common/DateInputDMY.jsx';
import { DockSlotPicker } from '../common/DockSlotPicker.jsx';
import {
  adminSetDockBooking,
  getActiveDockBookingsForRequests,
  getDockScheduleConfig,
} from '../../services/dockScheduleService.js';
import { formatDockBookingLabel, getDockErrorMessage, isDockSlotTakenError } from '../../utils/dockSlotUtils.js';
import { formatDocumentDate } from '../../utils/documentDisplayUtils.js';

const MANAGER_ROLES = ['admin', 'warehouse_manager', 'warehouse_admin'];

/**
 * Dock door + time of one request, for the admin review pages. Managers can
 * move it to another door/time/date or clear it.
 *
 * type: 'DEPOSIT' | 'WITHDRAWAL'; requestDate: the date the slot should be on.
 */
export function DockBookingControl({ type, requestId, requestDate, userRole, canWrite = true, label = 'ประตู · เวลา', onChanged }) {
  const [booking, setBooking] = useState(null);
  const [enabled, setEnabled] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const [pickDate, setPickDate] = useState(requestDate ?? '');
  const [pick, setPick] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const canManage = canWrite && MANAGER_ROLES.includes(userRole);

  useEffect(() => {
    let active = true;
    setLoaded(false);
    Promise.all([
      getDockScheduleConfig(),
      getActiveDockBookingsForRequests(type, [requestId]),
    ]).then(([configResult, bookingResult]) => {
      if (!active) return;
      setEnabled(!configResult.error && Boolean(configResult.data?.booking_enabled));
      setBooking(bookingResult.data?.[requestId] ?? null);
      setLoaded(true);
    });
    return () => { active = false; };
  }, [type, requestId, refreshKey]);

  if (!loaded || (!enabled && !booking)) return null;

  function openModal() {
    setPickDate(booking?.booking_date ?? requestDate ?? '');
    setPick(booking ? {
      doorId: booking.door_id,
      start: booking.start_time,
      end: booking.end_time,
      doorName: booking.door_display_name,
    } : null);
    setError('');
    setOpen(true);
  }

  async function save(clear = false) {
    setSaving(true);
    setError('');
    const result = await adminSetDockBooking({
      type,
      requestId,
      doorId: clear ? null : pick?.doorId,
      date: clear ? null : pickDate,
      start: clear ? null : pick?.start,
    });
    setSaving(false);
    if (result.error) {
      if (isDockSlotTakenError(result.error)) setPick(null);
      setError(getDockErrorMessage(result.error) ?? result.error.message);
      return;
    }
    setOpen(false);
    setRefreshKey((key) => key + 1);
    onChanged?.();
  }

  const dateMismatch = booking && requestDate && booking.booking_date !== requestDate;

  return (
    <div data-testid={`dock-booking-control-${type.toLowerCase()}`}>
      <div className="form-label">{label}</div>
      <div className="action-row" style={{ flexWrap: 'wrap', gap: 'var(--space-2)' }}>
        {booking ? (
          <span className="dock-slot-chip">
            <CalendarClock size={14} aria-hidden="true" />
            {formatDockBookingLabel(booking)}
          </span>
        ) : (
          <span className="dock-slot-chip dock-slot-chip--none">ยังไม่ได้จองเวลา</span>
        )}
        {canManage ? (
          <button type="button" className="btn btn-outline btn-sm" onClick={openModal}>
            {booking ? 'ย้ายช่อง' : 'จัดช่อง'}
          </button>
        ) : null}
      </div>
      {dateMismatch ? (
        <p className="dock-settings-warning">
          นัดอยู่วันที่ {formatDocumentDate(booking.booking_date, { dateOnly: true })} ไม่ตรงกับวันที่ของคำขอ
        </p>
      ) : null}

      <Modal
        isOpen={open}
        onClose={() => setOpen(false)}
        title={booking ? 'ย้ายประตู / เวลา' : 'จัดประตู / เวลา'}
        size="md"
        closeOnBackdrop={false}
        footer={(
          <div className="action-row" style={{ justifyContent: 'space-between', width: '100%' }}>
            {booking ? (
              <button type="button" className="btn btn-danger" disabled={saving} onClick={() => save(true)}>ล้างช่อง</button>
            ) : <span />}
            <div className="action-row">
              <button type="button" className="btn btn-outline" onClick={() => setOpen(false)}>ยกเลิก</button>
              <button type="button" className="btn btn-primary" disabled={saving || !pick} onClick={() => save(false)}>
                {saving ? 'กำลังบันทึก…' : 'บันทึก'}
              </button>
            </div>
          </div>
        )}
      >
        {error ? <div className="banner banner-danger" role="alert" style={{ marginBottom: 12 }}>{error}</div> : null}
        <label className="form-field" style={{ marginBottom: 'var(--space-4)', maxWidth: 240 }}>
          <span>วันที่</span>
          <DateInputDMY className="form-control" value={pickDate} onChange={(e) => { setPickDate(e.target.value); setPick(null); }} />
        </label>
        <DockSlotPicker
          type={type}
          date={pickDate}
          value={pick}
          onChange={setPick}
          excludeRequestId={requestId}
          required
          refreshKey={refreshKey}
          testIdPrefix="admin-dock"
        />
      </Modal>
    </div>
  );
}
