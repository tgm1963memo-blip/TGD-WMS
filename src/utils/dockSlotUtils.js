// Dock slot helpers shared by the slot picker, the admin settings preview,
// the dock board and the request lists. The database is the source of truth
// for which slots exist (tgd_dock_slot_grid); buildDockSlotGrid mirrors that
// logic only so the settings page can preview a change before it is saved.

export const DOCK_BOOKING_TYPES = Object.freeze({
  DEPOSIT: 'DEPOSIT',
  WITHDRAWAL: 'WITHDRAWAL',
  BLOCKED: 'BLOCKED',
});

export const DOCK_WEEKDAYS = Object.freeze([
  { iso: 1, short: 'จ', label: 'จันทร์' },
  { iso: 2, short: 'อ', label: 'อังคาร' },
  { iso: 3, short: 'พ', label: 'พุธ' },
  { iso: 4, short: 'พฤ', label: 'พฤหัสบดี' },
  { iso: 5, short: 'ศ', label: 'ศุกร์' },
  { iso: 6, short: 'ส', label: 'เสาร์' },
  { iso: 7, short: 'อา', label: 'อาทิตย์' },
]);

const DOCK_ERROR_MESSAGES = Object.freeze({
  DOCK_SLOT_TAKEN: 'ช่วงเวลานี้เพิ่งถูกจองไป กรุณาเลือกเวลาใหม่',
  DOCK_SLOT_REQUIRED: 'กรุณาเลือกประตูและช่วงเวลา',
  DOCK_SLOT_INVALID: 'ช่วงเวลาที่เลือกไม่ตรงกับรอบของประตูนี้ กรุณาเลือกใหม่',
  DOCK_SLOT_PAST: 'ช่วงเวลาที่เลือกผ่านไปแล้ว กรุณาเลือกเวลาใหม่',
  DOCK_NOT_WORKING_DAY: 'วันที่เลือกเป็นวันหยุดของคลัง กรุณาเลือกวันอื่น',
  DOCK_DOOR_UNAVAILABLE: 'ประตูนี้ปิดใช้งานอยู่ กรุณาเลือกประตูอื่น',
  DOCK_DOOR_WRONG_TYPE: 'ประตูนี้ไม่รับงานประเภทนี้ กรุณาเลือกประตูอื่น',
});

/** 'HH:MM' or 'HH:MM:SS' → minutes since midnight, or null. */
export function timeToMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value ?? '').trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/** minutes since midnight → 'HH:MM'. */
export function minutesToTime(totalMinutes) {
  const value = Math.max(0, Math.round(Number(totalMinutes) || 0));
  const hours = String(Math.floor(value / 60)).padStart(2, '0');
  const minutes = String(value % 60).padStart(2, '0');
  return `${hours}:${minutes}`;
}

/** Trim a DB time ('08:00:00') to 'HH:MM'. */
export function toHHMM(value) {
  const minutes = timeToMinutes(value);
  return minutes == null ? '' : minutesToTime(minutes);
}

export function formatSlotRange(start, end) {
  const a = toHHMM(start);
  const b = toHHMM(end);
  if (!a) return '';
  return b ? `${a}–${b}` : a;
}

/**
 * Slots for one door: day_start..break_start and break_end..day_end, stepping
 * by slotMinutes. A slot never crosses the break or the end of the day.
 */
export function buildDockSlotGrid({ dayStart, dayEnd, breakStart, breakEnd, slotMinutes }) {
  const step = Number(slotMinutes);
  const start = timeToMinutes(dayStart);
  const end = timeToMinutes(dayEnd);
  if (!Number.isFinite(step) || step <= 0 || start == null || end == null || start >= end) return [];

  const bStart = timeToMinutes(breakStart);
  const bEnd = timeToMinutes(breakEnd);
  const hasBreak = bStart != null && bEnd != null && bStart < bEnd && bStart >= start && bEnd <= end;
  const segments = hasBreak ? [[start, bStart], [bEnd, end]] : [[start, end]];

  const slots = [];
  for (const [segStart, segEnd] of segments) {
    for (let m = segStart; m + step <= segEnd; m += step) {
      slots.push({ start: minutesToTime(m), end: minutesToTime(m + step) });
    }
  }
  return slots;
}

/** Working minutes that a door's grid leaves unused (to warn in settings). */
export function unusedMinutesForGrid(config, slotMinutes) {
  const start = timeToMinutes(config.dayStart);
  const end = timeToMinutes(config.dayEnd);
  if (start == null || end == null || start >= end) return 0;
  const bStart = timeToMinutes(config.breakStart);
  const bEnd = timeToMinutes(config.breakEnd);
  const breakMinutes = bStart != null && bEnd != null && bStart < bEnd ? bEnd - bStart : 0;
  const working = end - start - breakMinutes;
  const used = buildDockSlotGrid({ ...config, slotMinutes }).length * Number(slotMinutes || 0);
  return Math.max(0, working - used);
}

export function workingMinutes(config) {
  const start = timeToMinutes(config.dayStart);
  const end = timeToMinutes(config.dayEnd);
  if (start == null || end == null || start >= end) return 0;
  const bStart = timeToMinutes(config.breakStart);
  const bEnd = timeToMinutes(config.breakEnd);
  const breakMinutes = bStart != null && bEnd != null && bStart < bEnd ? bEnd - bStart : 0;
  return end - start - breakMinutes;
}

export function isMorningSlot(start) {
  const minutes = timeToMinutes(start);
  return minutes != null && minutes < 12 * 60;
}

/** Thai message for a DOCK_* error raised by the database, else null. */
export function getDockErrorMessage(error) {
  const text = String(error?.message ?? error ?? '');
  const code = Object.keys(DOCK_ERROR_MESSAGES).find((key) => text.includes(key));
  return code ? DOCK_ERROR_MESSAGES[code] : null;
}

export function isDockSlotTakenError(error) {
  return String(error?.message ?? error ?? '').includes('DOCK_SLOT_TAKEN');
}

/** 'ประตู 2 · รถ 6 ล้อ · 10:30–12:00' from a booking row (board or embedded). */
export function formatDockBookingLabel(booking, { withDoor = true } = {}) {
  if (!booking) return '';
  const time = formatSlotRange(booking.start_time, booking.end_time);
  const door = booking.door_display_name ?? booking.door?.display_name ?? '';
  return [withDoor ? door : null, time].filter(Boolean).join(' · ');
}

/** Today's date in Bangkok as YYYY-MM-DD (the warehouse's clock). */
export function bangkokTodayIso(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(now);
}

/** Add days to a YYYY-MM-DD date. */
export function addDaysIso(isoDate, days) {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
