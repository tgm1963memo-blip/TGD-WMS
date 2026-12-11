import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => readFileSync(resolve(root, f), 'utf8').replace(/\r\n/g, '\n');
const sql = read('supabase/migrations/20261211100000_location_sync_from_latest_count.sql');
const fn = (name) => sql.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]+?\\n\\$\\$;`))?.[0] ?? '';

describe('put lots where the latest count found them (migration)', () => {
  it('keeps both migration copies identical', () => {
    expect(read('database/migrations/127_location_sync_from_latest_count.sql')).toBe(sql);
  });

  it('lets only admin / warehouse admin / warehouse manager run it', () => {
    for (const f of ['tgd_location_sync_latest_plan', 'tgd_apply_location_sync_latest']) {
      expect(fn(f)).toContain('perform public.tgd_location_count_assert_adjuster();');
    }
    expect(sql).toContain('grant execute on function public.tgd_apply_location_sync_latest(uuid[], text, uuid) to authenticated;');
    expect(sql).toContain('revoke all on function public.tgd_location_sync_latest_evaluate(uuid, uuid[]) from public, anon, authenticated;');
    expect(sql).not.toMatch(/to anon/);
  });

  it('uses each row\'s latest submitted/reviewed count and leaves rows never counted alone', () => {
    const ev = fn('tgd_location_sync_latest_evaluate');
    expect(ev).toContain("where status in ('SUBMITTED', 'REVIEWED')");
    expect(ev).toContain('select distinct on (rs.location_id)');
    expect(ev).toContain('from targets t join row_latest rl on rl.location_id = t.location_id');
  });

  it('never overwrites a pallet changed after the count, except by a count adjustment', () => {
    const ev = fn('tgd_location_sync_latest_evaluate');
    expect(ev).toContain('(cu.created_at > lr.obs_at or cu.updated_at > lr.obs_at)');
    expect(ev).toContain('from public.tgd_location_count_adjustment_changes ch');
    expect(sql).toContain('before update on public.tgd_customer_deposit_line_locations');
  });

  it('runs each lot in its own sub-transaction, verifies the result, retries a lot that found no slot', () => {
    const apply = fn('tgd_apply_location_sync_latest');
    expect(apply).toContain("raise exception 'กรุณาใส่เหตุผล'");
    expect(apply).toContain('perform public.tgd_location_count_adjust_normalize(v_adjustment.id, v_lot);');
    expect(apply).toContain("raise exception 'ยอดบนพาเลทหลังปรับไม่ตรง");
    expect(apply).toContain("raise exception 'ยอดบนพาเลทจะเกินยอดคงเหลือของ lot'");
    expect(apply).toContain("if v_pass = 1 and v_state = 'TG001' then");
    expect(apply.indexOf('for update;')).toBeLessThan(apply.indexOf('tgd_location_sync_latest_evaluate('));
  });

  it('never touches withdrawals or lot balances, only pallet allocations', () => {
    const writes = sql.match(/(insert into|update|delete from) public\.[a-z_]+/g) ?? [];
    const tables = new Set(writes.map((w) => w.replace(/^(insert into|update|delete from) /, '')));
    expect([...tables].sort()).toEqual([
      'public.tgd_customer_deposit_line_locations',
      'public.tgd_customer_deposit_request_lines',
      'public.tgd_location_count_adjustment_changes',
      'public.tgd_location_count_adjustment_items',
      'public.tgd_location_count_adjustments',
    ]);
    expect(sql.match(/update public\.tgd_customer_deposit_request_lines dl\n\s+set location_id =/g)).toHaveLength(1);
  });

  it('logs runs as SYNC_LATEST so the existing undo works on them', () => {
    expect(fn('tgd_apply_location_sync_latest')).toContain("'SYNC_LATEST'");
    expect(sql).toContain("check (kind in ('SESSION', 'SYNC_LATEST'))");
    expect(sql).toContain('alter column session_id drop not null');
  });
});
