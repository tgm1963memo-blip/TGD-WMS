import { supabase } from './supabaseClient.js';
import { missingSupabaseClientResult } from './customerPortalServiceUtils.js';

// Stock count for someone who opened a staff invite link (/count/:token)
// without logging in. Every call carries the link token plus the guest key
// returned when they joined; the server re-checks both, the invite's
// room/side scope, and that the count is still open
// (supabase/migrations/20261203100000_location_count_tracking_search_and_guest_invites.sql).

const storageKey = (token) => `tgd_count_guest_${token}`;

export function readGuestCredentials(token) {
  try {
    const raw = localStorage.getItem(storageKey(token));
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed?.guestKey ? parsed : null;
  } catch { return null; }
}

export function saveGuestCredentials(token, credentials) {
  try { localStorage.setItem(storageKey(token), JSON.stringify(credentials)); } catch { /* storage unavailable */ }
}

export function clearGuestCredentials(token) {
  try { localStorage.removeItem(storageKey(token)); } catch { /* storage unavailable */ }
}

export async function getGuestInviteInfo(token) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_guest_count_invite_info', { p_token: token });
  return { data: data ?? null, error };
}

export async function joinGuestCount(token, name, team = null) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_guest_count_join', { p_token: token, p_name: name, p_team: team || null });
  return { data: data ?? null, error };
}

export async function getGuestCountContext(token, guestKey) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_guest_count_context', { p_token: token, p_guest_key: guestKey });
  return { data: data ?? null, error };
}

export async function getGuestCountExpected(token, guestKey, locationId) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_guest_count_expected', { p_token: token, p_guest_key: guestKey, p_location_id: locationId });
  return { data: Array.isArray(data) ? data : [], error };
}

export async function recordGuestCountRow(token, guestKey, locationId, results, expectedVersion = null) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_guest_count_record_row', {
    p_token: token, p_guest_key: guestKey, p_location_id: locationId, p_results: results ?? [],
    p_expected_version: expectedVersion,
  });
  return { data: data ?? null, error };
}

// Lots whose code equals the query or is one typo away (no customer or box figures).
export async function suggestGuestCountTracking(token, guestKey, code) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_guest_count_suggest', { p_token: token, p_guest_key: guestKey, p_code: code });
  return { data: Array.isArray(data) ? data : [], error };
}

export async function searchGuestCountTracking(token, guestKey, query) {
  if (!supabase) return missingSupabaseClientResult();
  const { data, error } = await supabase.rpc('tgd_guest_count_search', { p_token: token, p_guest_key: guestKey, p_query: query });
  return { data: Array.isArray(data) ? data : [], error };
}
