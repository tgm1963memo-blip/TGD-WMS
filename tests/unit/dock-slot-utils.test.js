import { describe, expect, it } from 'vitest';
import {
  addDaysIso,
  bangkokTodayIso,
  buildDockSlotGrid,
  formatDockBookingLabel,
  formatSlotRange,
  getDockErrorMessage,
  isDockSlotTakenError,
  isMorningSlot,
  toHHMM,
  unusedMinutesForGrid,
  workingMinutes,
} from '../../src/utils/dockSlotUtils.js';
import { buildDockSlotRpcParams } from '../../src/services/dockScheduleService.js';

const DAY = { dayStart: '08:00', dayEnd: '17:00', breakStart: '12:00', breakEnd: '13:00' };
const starts = (slots) => slots.map((s) => s.start);

describe('buildDockSlotGrid', () => {
  it('splits the day around the break for a 60-minute door', () => {
    expect(starts(buildDockSlotGrid({ ...DAY, slotMinutes: 60 }))).toEqual([
      '08:00', '09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00',
    ]);
  });

  it('never lets a 90-minute slot cross the break or the end of day', () => {
    const slots = buildDockSlotGrid({ ...DAY, slotMinutes: 90 });
    expect(slots).toEqual([
      { start: '08:00', end: '09:30' },
      { start: '09:30', end: '11:00' },
      { start: '13:00', end: '14:30' },
      { start: '14:30', end: '16:00' },
    ]);
  });

  it('fits 120-minute slots exactly into an 8-hour day', () => {
    expect(starts(buildDockSlotGrid({ ...DAY, slotMinutes: 120 }))).toEqual(['08:00', '10:00', '13:00', '15:00']);
  });

  it('uses one segment when there is no break', () => {
    expect(starts(buildDockSlotGrid({ dayStart: '08:00', dayEnd: '12:00', slotMinutes: 90 }))).toEqual(['08:00', '09:30']);
  });

  it('returns nothing for invalid input', () => {
    expect(buildDockSlotGrid({ ...DAY, slotMinutes: 0 })).toEqual([]);
    expect(buildDockSlotGrid({ dayStart: '17:00', dayEnd: '08:00', slotMinutes: 60 })).toEqual([]);
  });
});

describe('working time helpers', () => {
  it('counts working minutes without the break', () => {
    expect(workingMinutes(DAY)).toBe(480);
  });

  it('reports minutes a slot length leaves unused', () => {
    expect(unusedMinutesForGrid(DAY, 60)).toBe(0);
    expect(unusedMinutesForGrid(DAY, 90)).toBe(120);
  });
});

describe('formatting', () => {
  it('trims database times and formats ranges', () => {
    expect(toHHMM('08:00:00')).toBe('08:00');
    expect(formatSlotRange('09:30:00', '11:00:00')).toBe('09:30–11:00');
    expect(isMorningSlot('11:00')).toBe(true);
    expect(isMorningSlot('13:00')).toBe(false);
  });

  it('labels a booking with its door', () => {
    const booking = { start_time: '10:00', end_time: '12:00', door_display_name: 'ประตู 3 · รถ 10 ล้อ' };
    expect(formatDockBookingLabel(booking)).toBe('ประตู 3 · รถ 10 ล้อ · 10:00–12:00');
    expect(formatDockBookingLabel(booking, { withDoor: false })).toBe('10:00–12:00');
  });

  it('handles Bangkok dates', () => {
    expect(bangkokTodayIso(new Date('2026-12-19T18:30:00Z'))).toBe('2026-12-20');
    expect(addDaysIso('2026-12-31', 1)).toBe('2027-01-01');
  });
});

describe('dock errors', () => {
  it('maps database codes to Thai messages', () => {
    const error = { message: 'DOCK_SLOT_TAKEN' };
    expect(isDockSlotTakenError(error)).toBe(true);
    expect(getDockErrorMessage(error)).toContain('เพิ่งถูกจองไป');
    expect(getDockErrorMessage({ message: 'something else' })).toBeNull();
  });
});

describe('buildDockSlotRpcParams', () => {
  it('sends nothing when no slot is picked, so old databases keep working', () => {
    expect(buildDockSlotRpcParams(null)).toEqual({});
    expect(buildDockSlotRpcParams({ doorId: 'd1' })).toEqual({});
  });

  it('sends the door and start time when picked', () => {
    expect(buildDockSlotRpcParams({ doorId: 'd1', start: '09:30:00' })).toEqual({
      p_dock_door_id: 'd1',
      p_slot_start: '09:30',
    });
  });
});
