import { supabase } from './supabaseClient.js';
import { missingSupabaseClientResult, normalizeCustomerPortalRpcData } from './customerPortalServiceUtils.js';
import { toHHMM } from '../utils/dockSlotUtils.js';

export const DEFAULT_DOCK_SCHEDULE_CONFIG = Object.freeze({
  booking_enabled: false,
  day_start: '08:00',
  day_end: '17:00',
  break_start: '12:00',
  break_end: '13:00',
  working_days: [1, 2, 3, 4, 5, 6],
  doors: [],
});

/**
 * RPC params for the request create/update calls. Empty when nothing is
 * picked, so the request RPCs keep working against a database that does not
 * have the dock migration yet.
 */
export function buildDockSlotRpcParams(dockSlot) {
  if (!dockSlot?.doorId || !dockSlot?.start) return {};
  return {
    p_dock_door_id: dockSlot.doorId,
    p_slot_start: toHHMM(dockSlot.start),
  };
}

export async function getDockScheduleConfig() {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_get_dock_schedule_config');
  if (error) return { data: null, error };
  const normalized = normalizeCustomerPortalRpcData(data) ?? {};
  return {
    data: {
      ...DEFAULT_DOCK_SCHEDULE_CONFIG,
      ...normalized,
      doors: Array.isArray(normalized.doors) ? normalized.doors : [],
      working_days: Array.isArray(normalized.working_days) ? normalized.working_days : DEFAULT_DOCK_SCHEDULE_CONFIG.working_days,
    },
    error: null,
  };
}

export async function updateDockScheduleConfig({
  bookingEnabled,
  dayStart,
  dayEnd,
  breakStart,
  breakEnd,
  workingDays,
}) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_update_dock_schedule_config', {
    p_booking_enabled: Boolean(bookingEnabled),
    p_day_start: dayStart,
    p_day_end: dayEnd,
    p_break_start: breakStart || null,
    p_break_end: breakEnd || null,
    p_working_days: workingDays ?? [],
  });
  return { data: normalizeCustomerPortalRpcData(data), error };
}

export async function upsertDockDoor(door) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_upsert_dock_door', {
    p_id: door.id ?? null,
    p_code: door.code,
    p_display_name: door.display_name,
    p_slot_minutes: Number(door.slot_minutes),
    p_allow_deposit: Boolean(door.allow_deposit),
    p_allow_withdrawal: Boolean(door.allow_withdrawal),
    p_is_active: Boolean(door.is_active),
    p_sort_order: Number(door.sort_order) || 0,
    p_note: door.note ?? null,
  });
  return { data: normalizeCustomerPortalRpcData(data), error };
}

/** type: 'DEPOSIT' | 'WITHDRAWAL' */
export async function getDockAvailability(date, type, excludeRequestId = null) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_get_dock_availability', {
    p_date: date,
    p_type: type,
    p_exclude_request_id: excludeRequestId,
  });
  return { data: normalizeCustomerPortalRpcData(data), error };
}

export async function getDockBoard(date) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_get_dock_board', { p_date: date });
  return { data: normalizeCustomerPortalRpcData(data), error };
}

export async function adminSetDockBooking({ type, requestId, doorId, date, start }) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_admin_set_dock_booking', {
    p_type: type,
    p_request_id: requestId,
    p_door_id: doorId ?? null,
    p_date: date ?? null,
    p_start: start ? toHHMM(start) : null,
  });
  return { data: normalizeCustomerPortalRpcData(data), error };
}

export async function adminBlockDockSlot({ doorId, date, start, note }) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_admin_block_dock_slot', {
    p_door_id: doorId,
    p_date: date,
    p_start: toHHMM(start),
    p_note: note ?? null,
  });
  return { data: normalizeCustomerPortalRpcData(data), error };
}

export async function adminReleaseDockBooking(bookingId) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_admin_release_dock_booking', { p_booking_id: bookingId });
  return { data: normalizeCustomerPortalRpcData(data), error };
}

/**
 * Active bookings for a set of requests, keyed by request id. Missing table
 * (migration not applied yet) is not an error for callers: they get an empty map.
 * type: 'DEPOSIT' | 'WITHDRAWAL'
 */
export async function getActiveDockBookingsForRequests(type, requestIds) {
  const ids = [...new Set((requestIds ?? []).filter(Boolean))];
  if (!supabase || ids.length === 0) return { data: {}, error: null };
  const column = type === 'WITHDRAWAL' ? 'withdrawal_request_id' : 'deposit_request_id';
  const map = {};
  for (let i = 0; i < ids.length; i += 150) {
    const chunk = ids.slice(i, i + 150);
    const { data, error } = await supabase
      .from('tgd_dock_bookings')
      .select(`id, door_id, booking_date, start_time, end_time, ${column}, door:tgd_dock_doors(code, display_name)`)
      .eq('status', 'ACTIVE')
      .in(column, chunk);
    if (error) return { data: map, error };
    for (const row of data ?? []) {
      map[row[column]] = {
        id: row.id,
        door_id: row.door_id,
        booking_date: row.booking_date,
        start_time: toHHMM(row.start_time),
        end_time: toHHMM(row.end_time),
        door_code: row.door?.code ?? '',
        door_display_name: row.door?.display_name ?? '',
      };
    }
  }
  return { data: map, error: null };
}
