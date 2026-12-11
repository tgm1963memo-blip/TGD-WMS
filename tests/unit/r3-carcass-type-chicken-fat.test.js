import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const files = [
  'database/migrations/126_r3_carcass_type_chicken_fat.sql',
  'supabase/migrations/20261211090000_r3_carcass_type_chicken_fat.sql',
];

describe('ร.3 carcass type: frozen chicken fat', () => {
  it.each(files)('%s adds the type without touching existing rows', (file) => {
    const sql = fs.readFileSync(path.resolve(file), 'utf8');
    expect(sql).toContain("('CHICKEN_FAT_FROZEN', 'ไก่', 'มันไก่แช่แข็ง', 75)");
    expect(sql).toMatch(/on conflict \(code\) do nothing/);
    expect(sql).not.toMatch(/\b(update|delete|drop|alter|truncate)\b/i);
  });

  it('keeps both migration copies identical', () => {
    const [a, b] = files.map((f) => fs.readFileSync(path.resolve(f), 'utf8').replace(/\r\n/g, '\n'));
    expect(a).toBe(b);
  });
});
