import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sql = readFileSync(resolve(root, 'supabase/migrations/20261203100000_location_count_tracking_search_and_guest_invites.sql'), 'utf8')
  .replace(/\r\n/g, '\n');

const INTERNAL = [
  'tgd_location_count_pallets', 'tgd_location_count_expected_core', 'tgd_location_count_search_core',
  'tgd_location_count_record_core', 'tgd_location_count_invite_json', 'tgd_location_count_invite_problem',
  'tgd_location_count_resolve_guest', 'tgd_location_count_guest_location',
];
const GUEST = [
  'tgd_guest_count_invite_info', 'tgd_guest_count_join', 'tgd_guest_count_context',
  'tgd_guest_count_expected', 'tgd_guest_count_record_row', 'tgd_guest_count_search',
];
const STAFF = [
  'tgd_get_location_count_expected', 'tgd_record_location_count_row', 'tgd_location_count_search_tracking',
  'tgd_create_location_count_invite', 'tgd_list_location_count_invites', 'tgd_revoke_location_count_invite',
];

describe('location count guest invite migration', () => {
  it('keeps internal functions away from API roles', () => {
    INTERNAL.forEach((fn) => {
      expect(sql).toMatch(new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon, authenticated;`));
      expect(sql).not.toMatch(new RegExp(`grant execute on function public\\.${fn}\\(`));
    });
  });

  it('opens only the guest functions to anon', () => {
    const anonGrants = [...sql.matchAll(/grant execute on function public\.(\w+)\([^)]*\) to anon/g)].map((m) => m[1]);
    expect(anonGrants.sort()).toEqual([...GUEST].sort());
  });

  it('gates every staff function on the staff check and keeps it off anon', () => {
    STAFF.forEach((fn) => {
      const body = sql.match(new RegExp(`create or replace function public\\.${fn}\\([\\s\\S]+?\\n\\$\\$;`))?.[0] ?? '';
      expect(body).toContain('perform public.tgd_location_count_assert_staff();');
      expect(sql).toMatch(new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon;`));
    });
  });

  it('makes every guest call (after join) resolve the token and guest key', () => {
    GUEST.filter((fn) => !['tgd_guest_count_invite_info', 'tgd_guest_count_join'].includes(fn)).forEach((fn) => {
      const body = sql.match(new RegExp(`create or replace function public\\.${fn}\\([\\s\\S]+?\\n\\$\\$;`))?.[0] ?? '';
      expect(body).toContain('public.tgd_location_count_resolve_guest(p_token, p_guest_key)');
    });
    // Rows outside the invite's room/side are refused.
    ['tgd_guest_count_expected', 'tgd_guest_count_record_row'].forEach((fn) => {
      const body = sql.match(new RegExp(`create or replace function public\\.${fn}\\([\\s\\S]+?\\n\\$\\$;`))?.[0] ?? '';
      expect(body).toContain('public.tgd_location_count_guest_location(v_guest.invite_id, p_location_id)');
    });
  });

  it('keeps the invite and guest tables behind RLS with no direct access', () => {
    ['tgd_location_count_invites', 'tgd_location_count_guests'].forEach((t) => {
      expect(sql).toContain(`alter table public.${t} enable row level security;`);
      expect(sql).toContain(`revoke all on public.${t} from public, anon, authenticated;`);
      expect(sql).not.toMatch(new RegExp(`create policy [\\s\\S]*? on public\\.${t}`));
    });
  });
});
