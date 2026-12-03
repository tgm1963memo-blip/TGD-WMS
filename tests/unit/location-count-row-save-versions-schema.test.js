import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseRowSaveConflict } from '../../src/services/locationCountService.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sql = readFileSync(resolve(root, 'supabase/migrations/20261203110000_location_count_row_save_versions.sql'), 'utf8')
  .replace(/\r\n/g, '\n');
const core = sql.match(/create or replace function public\.tgd_location_count_record_core\([\s\S]+?\n\$\$;/)?.[0] ?? '';

describe('location count row save versions', () => {
  it('locks the row and refuses a stale save with TG409 before touching lines', () => {
    const lock = core.indexOf('for update;\n  if p_expected_version is not null and v_save.version <> p_expected_version');
    expect(lock).toBeGreaterThan(-1);
    expect(core).toContain("errcode = 'TG409'");
    expect(lock).toBeLessThan(core.indexOf('delete from public.tgd_location_count_lines'));
    expect(core).toContain('set version = version + 1');
  });

  it('keeps the save version out of reach of anon and the core internal', () => {
    expect(sql).toContain('revoke all on public.tgd_location_count_row_saves from public, anon, authenticated;');
    expect(sql).toContain('revoke all on function public.tgd_location_count_record_core(uuid, uuid, jsonb, uuid, text, uuid, uuid, text, integer) from public, anon, authenticated;');
    expect(sql).toContain('grant execute on function public.tgd_guest_count_record_row(text, text, uuid, jsonb, integer) to anon, authenticated;');
    expect(sql).toContain('revoke all on function public.tgd_record_location_count_row(uuid, uuid, jsonb, uuid, integer) from public, anon;');
  });
});

describe('parseRowSaveConflict', () => {
  it('reads who saved the row from a TG409 error and ignores other errors', () => {
    const details = JSON.stringify({ version: 4, saved_at: '2026-12-03T03:42:00Z', saved_by_name: 'น้อย', saved_by_guest_id: 'g2' });
    expect(parseRowSaveConflict({ code: 'TG409', details })).toMatchObject({ version: 4, saved_by_name: 'น้อย' });
    expect(parseRowSaveConflict({ code: 'P0001', details })).toBeNull();
    expect(parseRowSaveConflict({ code: 'TG409', details: 'not json' })).toBeNull();
    expect(parseRowSaveConflict(null)).toBeNull();
  });
});
