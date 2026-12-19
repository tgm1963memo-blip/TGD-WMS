import { useEffect, useMemo, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { getDockAvailability, getDockScheduleConfig } from '../../services/dockScheduleService.js';
import { formatSlotRange, isMorningSlot } from '../../utils/dockSlotUtils.js';
import { formatDocumentDate } from '../../utils/documentDisplayUtils.js';

const THAI_WEEKDAYS = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์'];

function weekdayLabel(isoDate) {
  if (!isoDate) return '';
  const date = new Date(`${isoDate}T00:00:00`);
  return Number.isNaN(date.getTime()) ? '' : THAI_WEEKDAYS[date.getDay()];
}

/**
 * Pick a dock door, then a time slot, for a deposit or withdrawal request.
 *
 * value:    { doorId, start, end, doorName } | null
 * onChange: (value | null) => void
 * onAvailabilityLoaded: ({ bookingEnabled, workingDay }) => void
 * refreshKey: bump to reload availability (e.g. after DOCK_SLOT_TAKEN)
 */
export function DockSlotPicker({
  type,
  date,
  value,
  onChange,
  excludeRequestId = null,
  required = false,
  disabled = false,
  refreshKey = 0,
  onAvailabilityLoaded,
  testIdPrefix = 'dock-slot',
}) {
  const [state, setState] = useState({ loading: false, error: '', data: null });
  const [activeDoorId, setActiveDoorId] = useState(value?.doorId ?? '');
  // null = not known yet. A failed read (e.g. the dock migration is not on this
  // database yet) counts as "off", so the form behaves exactly as before.
  const [configEnabled, setConfigEnabled] = useState(null);

  useEffect(() => {
    let active = true;
    getDockScheduleConfig().then(({ data, error }) => {
      if (!active) return;
      const enabled = !error && Boolean(data?.booking_enabled);
      setConfigEnabled(enabled);
      onAvailabilityLoaded?.({ bookingEnabled: enabled, workingDay: null });
    });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (value?.doorId) setActiveDoorId(value.doorId);
  }, [value?.doorId]);

  useEffect(() => {
    let active = true;
    if (!date || configEnabled !== true) {
      setState({ loading: false, error: '', data: null });
      return undefined;
    }
    setState((current) => ({ ...current, loading: true, error: '' }));
    getDockAvailability(date, type, excludeRequestId).then(({ data, error }) => {
      if (!active) return;
      if (error) {
        setState({ loading: false, error: 'โหลดช่วงเวลาว่างไม่สำเร็จ ลองเปลี่ยนวันที่หรือโหลดหน้าใหม่', data: null });
        return;
      }
      setState({ loading: false, error: '', data });
      onAvailabilityLoaded?.({ bookingEnabled: Boolean(data?.booking_enabled), workingDay: Boolean(data?.working_day) });
    });
    return () => { active = false; };
    // onAvailabilityLoaded is a callback prop; reloading on its identity would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, type, excludeRequestId, refreshKey, configEnabled]);

  const doors = useMemo(() => state.data?.doors ?? [], [state.data]);

  // Drop a picked slot that is no longer offered (date changed, door closed, taken).
  useEffect(() => {
    if (!value?.doorId || !state.data || state.loading) return;
    const door = doors.find((d) => d.id === value.doorId);
    const slot = door?.slots?.find((s) => s.start === value.start);
    if (!slot || !slot.available) onChange?.(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.data]);

  useEffect(() => {
    if (!doors.length) return;
    if (!doors.some((d) => d.id === activeDoorId)) {
      const firstWithSpace = doors.find((d) => d.slots?.some((s) => s.available)) ?? doors[0];
      setActiveDoorId(firstWithSpace.id);
    }
  }, [doors, activeDoorId]);

  if (configEnabled !== true) return null;
  if (!date) {
    return <p className="dock-picker-hint">เลือกวันที่ก่อน แล้วระบบจะแสดงประตูและเวลาที่ว่าง</p>;
  }
  if (state.loading && !state.data) {
    return <p className="dock-picker-hint">กำลังโหลดช่วงเวลาว่าง…</p>;
  }
  if (state.error) {
    return <p className="dock-picker-hint dock-picker-hint--error" role="alert">{state.error}</p>;
  }
  if (!state.data?.booking_enabled) return null;

  if (!state.data.working_day) {
    return (
      <div className="dock-picker-empty" role="status">
        วันที่เลือกเป็นวันหยุดของคลัง กรุณาเลือกวันอื่น
      </div>
    );
  }
  if (!doors.length) {
    return <div className="dock-picker-empty" role="status">ยังไม่มีประตูที่รับงานประเภทนี้ กรุณาติดต่อคลัง</div>;
  }

  const totalFree = doors.reduce((sum, d) => sum + (d.slots ?? []).filter((s) => s.available).length, 0);
  const activeDoor = doors.find((d) => d.id === activeDoorId) ?? doors[0];
  const slots = activeDoor?.slots ?? [];
  const groups = [
    { key: 'am', label: 'ช่วงเช้า', items: slots.filter((s) => isMorningSlot(s.start)) },
    { key: 'pm', label: 'ช่วงบ่าย', items: slots.filter((s) => !isMorningSlot(s.start)) },
  ].filter((g) => g.items.length);

  function pickSlot(door, slot) {
    if (disabled || !slot.available) return;
    onChange?.({ doorId: door.id, start: slot.start, end: slot.end, doorName: door.display_name });
  }

  return (
    <div className="dock-picker" data-testid={testIdPrefix}>
      <fieldset className="dock-picker-step" disabled={disabled}>
        <legend>ประตู / ประเภทรถ {required ? <span className="field-required">*</span> : null}</legend>
        <div className="dock-picker-doors">
          {doors.map((door) => {
            const free = (door.slots ?? []).filter((s) => s.available).length;
            const selected = door.id === activeDoor?.id;
            return (
              <button
                key={door.id}
                type="button"
                className={`dock-picker-door${selected ? ' is-selected' : ''}`}
                aria-pressed={selected}
                data-testid={`${testIdPrefix}-door-${door.code}`}
                onClick={() => setActiveDoorId(door.id)}
              >
                <span className="dock-picker-door-name">{door.display_name}</span>
                <span className="dock-picker-door-meta">
                  รอบละ {door.slot_minutes} นาที · {free > 0 ? <>ว่าง <b>{free}</b>/{door.slots.length} ช่อง</> : 'เต็มแล้ว'}
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="dock-picker-step" disabled={disabled}>
        <legend>ช่วงเวลา {required ? <span className="field-required">*</span> : null}</legend>
        {totalFree === 0 ? (
          <div className="dock-picker-empty" role="status">วันนี้เต็มทุกประตูแล้ว ลองเลือกวันอื่น</div>
        ) : null}
        {groups.map((group) => (
          <div key={group.key} className="dock-picker-group">
            <span className="dock-picker-group-label">{group.label}</span>
            <div className="dock-picker-slots">
              {group.items.map((slot) => {
                const selected = value?.doorId === activeDoor.id && value?.start === slot.start;
                const status = selected ? 'เลือกแล้ว' : slot.available ? 'ว่าง' : slot.past ? 'ผ่านไปแล้ว' : 'เต็ม';
                return (
                  <button
                    key={slot.start}
                    type="button"
                    className={`dock-picker-slot${selected ? ' is-selected' : ''}${slot.available ? '' : ' is-full'}`}
                    disabled={!slot.available}
                    aria-pressed={selected}
                    data-testid={`${testIdPrefix}-slot-${slot.start}`}
                    onClick={() => pickSlot(activeDoor, slot)}
                  >
                    <span className="dock-picker-slot-time num">{formatSlotRange(slot.start, slot.end)}</span>
                    <span className="dock-picker-slot-status">{status}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </fieldset>

      {value?.doorId ? (
        <div className="dock-picker-summary" role="status">
          <CalendarClock size={18} aria-hidden="true" />
          <span className="dock-picker-summary-title">นัดหมาย</span>
          <span>
            {weekdayLabel(date)} {formatDocumentDate(date, { dateOnly: true })} · {value.doorName} · <b className="num">{formatSlotRange(value.start, value.end)}</b>
          </span>
        </div>
      ) : (
        <p className="dock-picker-hint">{required ? 'ยังไม่ได้เลือกเวลา' : 'ไม่เลือกก็ได้ แอดมินจะจัดเวลาให้ภายหลัง'}</p>
      )}
    </div>
  );
}
