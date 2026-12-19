import { useEffect, useMemo, useState } from 'react';
import { PageHeader } from '../../components/ui/PageHeader.jsx';
import { LoadingState } from '../../components/ui/LoadingState.jsx';
import {
  getDockScheduleConfig,
  updateDockScheduleConfig,
  upsertDockDoor,
} from '../../services/dockScheduleService.js';
import {
  buildDockSlotGrid,
  DOCK_WEEKDAYS,
  formatSlotRange,
  toHHMM,
  unusedMinutesForGrid,
  workingMinutes,
} from '../../utils/dockSlotUtils.js';

function toSchedule(config) {
  return {
    bookingEnabled: Boolean(config.booking_enabled),
    dayStart: toHHMM(config.day_start) || '08:00',
    dayEnd: toHHMM(config.day_end) || '17:00',
    breakStart: toHHMM(config.break_start),
    breakEnd: toHHMM(config.break_end),
    workingDays: [...(config.working_days ?? [])],
  };
}

function toDoorRows(doors) {
  return (doors ?? []).map((door) => ({
    ...door,
    slot_minutes: String(door.slot_minutes ?? 60),
    sort_order: String(door.sort_order ?? 0),
    dirty: false,
  }));
}

function validate(schedule, doors) {
  if (!schedule.dayStart || !schedule.dayEnd || schedule.dayStart >= schedule.dayEnd) {
    return 'เวลาเริ่มงานต้องมาก่อนเวลาเลิกงาน';
  }
  const hasBreakStart = Boolean(schedule.breakStart);
  const hasBreakEnd = Boolean(schedule.breakEnd);
  if (hasBreakStart !== hasBreakEnd) return 'กรอกเวลาพักให้ครบทั้งเริ่มและสิ้นสุด หรือเว้นว่างทั้งสองช่อง';
  if (hasBreakStart && (schedule.breakStart >= schedule.breakEnd
    || schedule.breakStart < schedule.dayStart || schedule.breakEnd > schedule.dayEnd)) {
    return 'เวลาพักต้องอยู่ในช่วงเวลาทำงาน และเวลาเริ่มพักต้องมาก่อนเวลาสิ้นสุด';
  }
  for (const door of doors) {
    const minutes = Number(door.slot_minutes);
    if (!door.code?.trim() || !door.display_name?.trim()) return 'ทุกประตูต้องมีรหัสและชื่อ';
    if (!Number.isInteger(minutes) || minutes < 15 || minutes > 480) {
      return `ประตู ${door.code}: นาทีต่อรอบต้องเป็นจำนวนเต็ม 15–480`;
    }
    if (!door.allow_deposit && !door.allow_withdrawal && door.is_active) {
      return `ประตู ${door.code}: ต้องรับงานฝากหรือเบิกอย่างน้อยหนึ่งอย่าง`;
    }
  }
  const codes = doors.map((d) => d.code.trim().toUpperCase());
  if (new Set(codes).size !== codes.length) return 'รหัสประตูซ้ำกัน';
  return '';
}

export function DockScheduleSettingsPage() {
  const [schedule, setSchedule] = useState(null);
  const [doors, setDoors] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  function applyConfig(config) {
    setSchedule(toSchedule(config));
    setDoors(toDoorRows(config.doors));
  }

  useEffect(() => {
    let active = true;
    getDockScheduleConfig().then(({ data, error: loadError }) => {
      if (!active) return;
      if (loadError) setError(loadError.message ?? 'โหลดการตั้งค่าไม่สำเร็จ');
      else applyConfig(data);
      setLoading(false);
    });
    return () => { active = false; };
  }, []);

  const preview = useMemo(() => {
    if (!schedule) return [];
    return doors.filter((d) => d.is_active).map((door) => {
      const slots = buildDockSlotGrid({ ...schedule, slotMinutes: Number(door.slot_minutes) });
      return {
        key: door.id ?? door.code,
        name: door.display_name || door.code,
        slots,
        unused: unusedMinutesForGrid(schedule, Number(door.slot_minutes)),
      };
    });
  }, [schedule, doors]);

  function updateSchedule(field, value) {
    setSchedule((current) => ({ ...current, [field]: value }));
    setSuccess('');
  }

  function toggleDay(iso) {
    setSchedule((current) => {
      const has = current.workingDays.includes(iso);
      const next = has ? current.workingDays.filter((d) => d !== iso) : [...current.workingDays, iso];
      return { ...current, workingDays: next.sort((a, b) => a - b) };
    });
    setSuccess('');
  }

  function updateDoor(index, field, value) {
    setDoors((current) => current.map((door, i) => (i === index ? { ...door, [field]: value, dirty: true } : door)));
    setSuccess('');
  }

  function addDoor() {
    const nextNo = doors.length + 1;
    setDoors((current) => [...current, {
      id: null,
      code: `D${nextNo}`,
      display_name: `ประตู ${nextNo}`,
      slot_minutes: '60',
      allow_deposit: true,
      allow_withdrawal: true,
      is_active: true,
      sort_order: String(nextNo),
      note: '',
      dirty: true,
    }]);
  }

  async function handleSave(event) {
    event.preventDefault();
    setError('');
    setSuccess('');
    const problem = validate(schedule, doors);
    if (problem) {
      setError(problem);
      return;
    }

    setSaving(true);
    let latest = null;
    for (const door of doors.filter((d) => d.dirty)) {
      const result = await upsertDockDoor(door);
      if (result.error) {
        setSaving(false);
        setError(`บันทึกประตู ${door.code} ไม่สำเร็จ: ${result.error.message}`);
        return;
      }
      latest = result.data;
    }
    const result = await updateDockScheduleConfig(schedule);
    setSaving(false);
    if (result.error) {
      setError(result.error.message ?? 'บันทึกการตั้งค่าไม่สำเร็จ');
      if (latest) setDoors(toDoorRows(latest.doors));
      return;
    }
    applyConfig(result.data);
    setSuccess('บันทึกแล้ว ลูกค้าจะเห็นรอบเวลาใหม่ตั้งแต่ตอนนี้ ส่วนนัดที่จองไว้แล้วยังอยู่เหมือนเดิม');
  }

  if (loading) {
    return (
      <section className="page-shell" data-testid="dock-schedule-settings-page">
        <LoadingState message="กำลังโหลดการตั้งค่า…" />
      </section>
    );
  }

  if (!schedule) {
    return (
      <section className="page-shell" data-testid="dock-schedule-settings-page">
        <PageHeader title="ประตูและเวลารับรถ" />
        <div className="banner banner-danger" role="alert">{error || 'โหลดการตั้งค่าไม่สำเร็จ'}</div>
      </section>
    );
  }

  const totalWorking = workingMinutes(schedule);

  return (
    <section className="page-shell" data-testid="dock-schedule-settings-page">
      <PageHeader
        title="ประตูและเวลารับรถ"
        description="กำหนดประตู ความยาวต่อรอบ และเวลาทำงาน ลูกค้าจะเลือกประตูและเวลาจากรอบที่ตั้งไว้ตอนแจ้งฝากหรือแจ้งเบิก"
      />

      {error ? <div className="banner banner-danger" role="alert">{error}</div> : null}
      {success ? <div className="alert-success-panel" role="status">{success}</div> : null}

      <form onSubmit={handleSave}>
        <div className="form-card">
          <h3>การจองเวลา</h3>
          <label className="form-checkbox-field">
            <input
              type="checkbox"
              data-testid="dock-booking-enabled"
              checked={schedule.bookingEnabled}
              onChange={(e) => updateSchedule('bookingEnabled', e.target.checked)}
            />
            <span className="form-checkbox-text">
              <span className="form-checkbox-title">เปิดให้ลูกค้าเลือกประตูและเวลา</span>
              <span className="form-helper">
                {schedule.bookingEnabled
                  ? 'เปิดอยู่ ลูกค้าต้องเลือกประตูและเวลาทุกครั้งที่แจ้งฝากหรือแจ้งเบิก'
                  : 'ปิดอยู่ ลูกค้าระบุแค่วันที่เหมือนเดิม'}
              </span>
            </span>
          </label>

          <div className="form-grid">
            <label className="form-field">
              <span>เริ่มงาน</span>
              <input className="form-control" type="time" value={schedule.dayStart} onChange={(e) => updateSchedule('dayStart', e.target.value)} required />
            </label>
            <label className="form-field">
              <span>เลิกงาน</span>
              <input className="form-control" type="time" value={schedule.dayEnd} onChange={(e) => updateSchedule('dayEnd', e.target.value)} required />
            </label>
            <label className="form-field">
              <span>พักเริ่ม</span>
              <input className="form-control" type="time" value={schedule.breakStart} onChange={(e) => updateSchedule('breakStart', e.target.value)} />
            </label>
            <label className="form-field">
              <span>พักสิ้นสุด</span>
              <input className="form-control" type="time" value={schedule.breakEnd} onChange={(e) => updateSchedule('breakEnd', e.target.value)} />
            </label>
          </div>
          <p className="form-helper">เวลาทำงานรวม {Math.floor(totalWorking / 60)} ชม.{totalWorking % 60 ? ` ${totalWorking % 60} นาที` : ''} ต่อวัน (ไม่นับพัก) · เว้นช่องพักว่างไว้ถ้าไม่มีพัก</p>

          <fieldset className="dock-picker-step">
            <legend>วันทำงาน</legend>
            <div className="dock-settings-days">
              {DOCK_WEEKDAYS.map((day) => {
                const on = schedule.workingDays.includes(day.iso);
                return (
                  <button
                    key={day.iso}
                    type="button"
                    className={`dock-settings-day${on ? ' is-on' : ''}`}
                    aria-pressed={on}
                    aria-label={day.label}
                    onClick={() => toggleDay(day.iso)}
                  >
                    {day.short}
                  </button>
                );
              })}
            </div>
          </fieldset>
        </div>

        <div className="form-card">
          <div className="action-row" style={{ justifyContent: 'space-between' }}>
            <h3>ประตู</h3>
            <button type="button" className="btn btn-outline" onClick={addDoor}>+ เพิ่มประตู</button>
          </div>
          <div className="table-responsive">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">รหัส</th>
                  <th scope="col">ชื่อที่ลูกค้าเห็น</th>
                  <th scope="col" className="num">นาที/รอบ</th>
                  <th scope="col">รับฝาก</th>
                  <th scope="col">รับเบิก</th>
                  <th scope="col" className="num">รอบ/วัน</th>
                  <th scope="col">เปิดใช้</th>
                  <th scope="col" className="num">ลำดับ</th>
                </tr>
              </thead>
              <tbody>
                {doors.map((door, index) => {
                  const slotCount = buildDockSlotGrid({ ...schedule, slotMinutes: Number(door.slot_minutes) }).length;
                  return (
                    <tr key={door.id ?? `new-${index}`}>
                      <td>
                        <input className="form-control" aria-label="รหัสประตู" value={door.code} onChange={(e) => updateDoor(index, 'code', e.target.value)} style={{ width: 72 }} />
                      </td>
                      <td>
                        <input className="form-control" aria-label={`ชื่อประตู ${door.code}`} value={door.display_name} placeholder="เช่น ประตู 1 · รถ 10 ล้อ" onChange={(e) => updateDoor(index, 'display_name', e.target.value)} style={{ minWidth: 200 }} />
                      </td>
                      <td className="num">
                        <input className="form-control" aria-label={`นาทีต่อรอบ ${door.code}`} type="number" min="15" max="480" step="5" value={door.slot_minutes} onChange={(e) => updateDoor(index, 'slot_minutes', e.target.value)} style={{ width: 88, textAlign: 'right' }} />
                      </td>
                      <td>
                        <input type="checkbox" aria-label={`${door.code} รับฝาก`} checked={Boolean(door.allow_deposit)} onChange={(e) => updateDoor(index, 'allow_deposit', e.target.checked)} />
                      </td>
                      <td>
                        <input type="checkbox" aria-label={`${door.code} รับเบิก`} checked={Boolean(door.allow_withdrawal)} onChange={(e) => updateDoor(index, 'allow_withdrawal', e.target.checked)} />
                      </td>
                      <td className="num">{slotCount}</td>
                      <td>
                        <input type="checkbox" aria-label={`${door.code} เปิดใช้`} checked={Boolean(door.is_active)} onChange={(e) => updateDoor(index, 'is_active', e.target.checked)} />
                      </td>
                      <td className="num">
                        <input className="form-control" aria-label={`ลำดับ ${door.code}`} type="number" value={door.sort_order} onChange={(e) => updateDoor(index, 'sort_order', e.target.value)} style={{ width: 64, textAlign: 'right' }} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="form-helper">ปิดใช้ประตูแล้ว นัดที่จองไว้แล้วยังอยู่ แต่ลูกค้าจะจองประตูนี้ใหม่ไม่ได้</p>
        </div>

        <div className="form-card">
          <h3>รอบที่ลูกค้าจะเห็น</h3>
          <p className="form-helper">คำนวณจากเวลาทำงานและนาที/รอบด้านบน รอบที่ทับเวลาพักหรือเลยเวลาเลิกงานจะไม่ถูกสร้าง</p>
          <div className="dock-settings-preview">
            {preview.map((row) => (
              <div key={row.key}>
                <div className="dock-settings-preview-row">
                  <span className="dock-settings-preview-name">{row.name}</span>
                  <span className="dock-settings-preview-slots">
                    {row.slots.length ? row.slots.map((slot) => (
                      <span key={slot.start} className="dock-slot-chip">{formatSlotRange(slot.start, slot.end)}</span>
                    )) : <span className="dock-slot-chip dock-slot-chip--none">ไม่มีรอบ</span>}
                  </span>
                </div>
                {row.unused > 0 ? (
                  <p className="dock-settings-warning">
                    มีเวลา {row.unused} นาทีที่ใส่รอบเต็มไม่ได้ ถ้าอยากใช้เวลาให้ครบ ลองเปลี่ยนนาที/รอบ
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        </div>

        <div className="action-row">
          <button className="btn btn-primary" type="submit" disabled={saving} data-testid="dock-schedule-save-button">
            {saving ? 'กำลังบันทึก…' : 'บันทึกการตั้งค่า'}
          </button>
        </div>
      </form>
    </section>
  );
}
