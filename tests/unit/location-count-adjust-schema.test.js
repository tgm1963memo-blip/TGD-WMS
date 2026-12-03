import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sql = readFileSync(resolve(root, 'supabase/migrations/20261204090000_location_count_adjust_from_count.sql'), 'utf8')
  .replace(/\r\n/g, '\n');
const fn = (name) => sql.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]+?\\n\\$\\$;`))?.[0] ?? '';

describe('adjust pallets to the count (migration)', () => {
  it('lets only admin / warehouse admin / warehouse manager adjust', () => {
    expect(fn('tgd_location_count_assert_adjuster')).toContain("not in ('admin', 'warehouse_admin', 'warehouse_manager')");
    for (const f of ['tgd_location_count_adjust_plan', 'tgd_apply_location_count_adjustments', 'tgd_undo_location_count_adjustment']) {
      expect(fn(f)).toContain('perform public.tgd_location_count_assert_adjuster();');
    }
  });

  it('keeps the helpers and log tables out of reach of the API', () => {
    for (const helper of [
      'tgd_location_count_direct_picked(uuid)', 'tgd_location_count_alloc_remaining(uuid)', 'tgd_location_count_lot_located(uuid)',
      'tgd_location_count_free_slot(uuid)', 'tgd_location_count_adjust_log(uuid, uuid, text, jsonb)',
      'tgd_location_count_adjust_evaluate(uuid, uuid, uuid[])', 'tgd_location_count_adjust_normalize(uuid, uuid)',
    ]) {
      expect(sql).toContain(`revoke all on function public.${helper} from public, anon, authenticated;`);
    }
    for (const t of ['adjustments', 'adjustment_items', 'adjustment_changes']) {
      expect(sql).toContain(`revoke all on public.tgd_location_count_${t} from public, anon, authenticated;`);
    }
    expect(sql).toContain('grant execute on function public.tgd_apply_location_count_adjustments(uuid, uuid[], text, boolean, uuid) to authenticated;');
    expect(sql).not.toMatch(/to anon/);
  });

  it('requires a reason, refuses a cancelled count and locks the session first', () => {
    const apply = fn('tgd_apply_location_count_adjustments');
    expect(apply).toContain("raise exception 'กรุณาใส่เหตุผลการปรับ'");
    expect(apply).toContain("v_session.status = 'CANCELLED'");
    expect(apply.indexOf('for update;')).toBeLessThan(apply.indexOf('tgd_location_count_adjust_evaluate('));
  });

  it('rewrites each lot before its items, and runs every item in its own sub-transaction', () => {
    const apply = fn('tgd_apply_location_count_adjustments');
    expect(apply.indexOf('tgd_location_count_adjust_normalize(')).toBeLessThan(apply.indexOf("if it ->> 'status' <> 'READY'"));
    expect(apply).toContain('exception when others then\n      get stacked diagnostics v_message = message_text;');
    // Exact result verified, and never more on pallets than the lot holds.
    expect(apply).toContain("raise exception 'ยอดบนพาเลทหลังปรับไม่ตรง");
    expect(apply).toContain("raise exception 'ยอดบนพาเลทจะเกินยอดคงเหลือของ lot'");
    expect(fn('tgd_location_count_adjust_normalize')).toContain('is distinct from s.v::numeric');
  });

  it('never touches withdrawals or the lot itself, only pallet allocations', () => {
    const writes = sql.match(/(insert into|update|delete from) public\.[a-z_]+/g) ?? [];
    const tables = new Set(writes.map((w) => w.replace(/^(insert into|update|delete from) /, '')));
    expect([...tables].sort()).toEqual([
      'public.tgd_customer_deposit_line_locations',
      'public.tgd_customer_deposit_request_lines',
      'public.tgd_location_count_adjustment_changes',
      'public.tgd_location_count_adjustment_items',
      'public.tgd_location_count_adjustments',
      'public.tgd_location_count_sessions',
    ]);
    // On the deposit line only the "latest location" pointer is kept up to date.
    expect(sql.match(/update public\.tgd_customer_deposit_request_lines dl\n\s+set location_id =/g)).toHaveLength(2);
  });

  it('undoes only while pallets and lot balances are unchanged since', () => {
    const undo = fn('tgd_undo_location_count_adjustment');
    expect(undo).toContain("raise exception 'ย้อนไม่ได้: มีการรับเข้า/เบิก lot %");
    expect(undo).toContain('is distinct from c.direct_picked_boxes');
    expect(undo).toContain('order by seq desc');
    expect(undo).toContain("raise exception 'รายการปรับนี้ถูกย้อนไปแล้ว'");
  });
});
