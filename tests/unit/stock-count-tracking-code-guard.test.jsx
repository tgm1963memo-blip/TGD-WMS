import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ suggest: vi.fn(), correct: vi.fn() }));
vi.mock('../../src/services/locationCountService.js', async (importOriginal) => ({
  ...await importOriginal(),
  suggestLocationCountTracking: mocks.suggest,
  correctLocationCountLine: mocks.correct,
}));

const { trackingCodeProblem, normalizeTrackingCode } = await import('../../src/services/locationCountService.js');
const { StockCountExtraForm, repeatNotInSystem } = await import('../../src/features/handheld/StockCountExtraForm.jsx');
const { StockCountCorrectLineSheet } = await import('../../src/features/inventory/StockCountCorrectLineSheet.jsx');

const TODAY = new Date(2026, 11, 7);
const HINT = '(รหัสต้องมี 11 ตัว เช่น FR261117001)';

describe('trackingCodeProblem', () => {
  it.each([
    ['FR261117001', null],
    ['fr26 1117-001', null],
    ['', null],
    ['FR261208001', null], // tomorrow: allowed (time zones)
    ['FR26117001', `ขาด 1 หลัก ${HINT}`],
    ['FR26110922005', `เกิน 2 หลัก ${HINT}`],
    ['F', `ขาด 10 หลัก ${HINT}`],
    ['05263359', 'ต้องขึ้นต้นด้วย FR, FF, FZ, CH, AM หรือ XX'],
    ['QR261117001', 'ต้องขึ้นต้นด้วย FR, FF, FZ, CH, AM หรือ XX'],
    ['FR26O117001', 'หลัง FR ต้องเป็นตัวเลข 9 หลัก (ระวัง O กับ 0, I กับ 1)'],
    ['FR261399001', 'วันที่ในรหัส (261399) ไม่ใช่วันที่จริง'],
    ['CH260231001', 'วันที่ในรหัส (260231) ไม่ใช่วันที่จริง'],
    ['FR271201001', 'วันที่ในรหัส (271201) ยังมาไม่ถึง'],
    ['ะพ261117001', 'มีตัวอักษรไทย ให้เปลี่ยนแป้นเป็นภาษาอังกฤษ'],
  ])('%s', (code, expected) => {
    expect(trackingCodeProblem(code, TODAY)).toBe(expected);
  });

  it('normalizes case, spaces and dashes', () => {
    expect(normalizeTrackingCode(' fr26-1117 001 ')).toBe('FR261117001');
  });
});

const exactLot = { deposit_line_id: 'dl1', tracking_code: 'FR261117001', exact: true, product_name: 'ไข่ไก่', lot_no: 'Lot321/38', customer_name: 'TGM', received_boxes: 534 };
const nearLot = { ...exactLot, exact: false };

function Harness({ initial, suggest = mocks.suggest, lines = [], extras = [], onAdd = () => {} }) {
  const [form, setForm] = useState({ trackingCode: '', productName: '', boxes: '', weight: '', note: '', codeConfirmed: false, ...initial });
  return (
    <StockCountExtraForm form={form} onChange={setForm} onCancel={() => {}} onAdd={() => onAdd(form)}
      suggest={suggest} sessionLines={lines} pendingExtras={extras} locationId="loc1" />
  );
}
const addButton = () => screen.getByTestId('stock-count-extra-add');
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('StockCountExtraForm', () => {
  it('blocks a code of the wrong length and offers the lot one typo away', async () => {
    mocks.suggest.mockImplementation(async (code) => ({ data: code === 'FR261117001' ? [exactLot] : [nearLot], error: null }));
    const onAdd = vi.fn();
    render(<Harness onAdd={onAdd} />);
    type('รหัสติดตาม', 'fr26117001');
    type('กล่อง', '30');
    expect(screen.getByLabelText('รหัสติดตาม')).toHaveValue('FR26117001');
    expect(screen.getByTestId('stock-count-extra-code-problem')).toHaveTextContent('ขาด 1 หลัก');
    expect(screen.getByText('10/11 ตัว')).toBeInTheDocument();
    expect(addButton()).toBeDisabled();

    fireEvent.click(await screen.findByTestId('stock-count-extra-near-FR261117001'));
    expect(screen.getByLabelText('รหัสติดตาม')).toHaveValue('FR261117001');
    expect(await screen.findByTestId('stock-count-extra-match')).toHaveTextContent('ไข่ไก่');
    expect(screen.getByLabelText('ชื่อสินค้า')).toHaveValue('ไข่ไก่');
    expect(addButton()).toBeEnabled();
    fireEvent.click(addButton());
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({ trackingCode: 'FR261117001', boxes: '30' }));
  });

  it('a well-shaped code not in the system needs the sticker checked and a note', async () => {
    mocks.suggest.mockResolvedValue({ data: [], error: null });
    render(<Harness />);
    type('รหัสติดตาม', 'FR260816024');
    type('กล่อง', '21');
    const confirm = await screen.findByTestId('stock-count-extra-confirm');
    expect(addButton()).toBeDisabled();
    fireEvent.click(within(confirm).getByRole('checkbox'));
    expect(addButton()).toBeDisabled();
    type('หมายเหตุ', 'สติกเกอร์เขียนมือ');
    expect(addButton()).toBeEnabled();
    // Changing the code asks again.
    type('รหัสติดตาม', 'FR260816025');
    await screen.findByTestId('stock-count-extra-confirm');
    await waitFor(() => expect(within(screen.getByTestId('stock-count-extra-confirm')).getByRole('checkbox')).not.toBeChecked());
    expect(addButton()).toBeDisabled();
  });

  it('a failed lookup is treated as not found (confirm + note)', async () => {
    mocks.suggest.mockResolvedValue({ data: [], error: new Error('offline') });
    render(<Harness />);
    type('รหัสติดตาม', 'FR260816024');
    type('กล่อง', '21');
    expect(await screen.findByTestId('stock-count-extra-confirm')).toBeInTheDocument();
    expect(addButton()).toBeDisabled();
  });

  it('warns when the code was already saved as not in the system this count', async () => {
    mocks.suggest.mockResolvedValue({ data: [], error: null });
    const lines = [
      { location_id: 'loc2', result: 'UNEXPECTED', deposit_line_id: null, tracking_code: 'FR26117001', counted_boxes: 30 },
      { location_id: 'loc3', result: 'UNEXPECTED', deposit_line_id: null, tracking_code: 'fr26117001', counted_boxes: 31 },
      { location_id: 'loc1', result: 'UNEXPECTED', deposit_line_id: null, tracking_code: 'FR26117001', counted_boxes: 32 },
    ];
    render(<Harness lines={lines} extras={[{ trackingCode: 'FR26117001', boxes: '30' }]} />);
    type('รหัสติดตาม', 'FR26117001');
    expect(await screen.findByTestId('stock-count-extra-repeat')).toHaveTextContent('ไปแล้ว 3 พาเลทในรอบนี้');
    expect(repeatNotInSystem('FR26117001', lines, [], 'loc1')).toBe(2);
  });

  it('warns when the boxes counted for a lot add up to more than it received', async () => {
    mocks.suggest.mockResolvedValue({ data: [exactLot], error: null });
    const lines = [{ location_id: 'loc2', result: 'UNEXPECTED', deposit_line_id: 'dl1', tracking_code: 'FR261117001', counted_boxes: 520 }];
    render(<Harness lines={lines} />);
    type('รหัสติดตาม', 'FR261117001');
    type('กล่อง', '20');
    expect(await screen.findByTestId('stock-count-extra-over-lot')).toHaveTextContent('540 กล่อง มากกว่าที่ lot รับเข้า 534 กล่อง');
    expect(addButton()).toBeEnabled();
  });

  it('a pallet with no code still works, boxes must be whole', () => {
    render(<Harness suggest={null} />);
    type('ชื่อสินค้า', 'ไข่เป็ด');
    type('กล่อง', '2.5');
    expect(screen.getByText('จำนวนกล่องต้องเป็นจำนวนเต็ม ไม่ติดลบ')).toBeInTheDocument();
    expect(addButton()).toBeDisabled();
    type('กล่อง', '5');
    expect(addButton()).toBeEnabled();
  });
});

describe('StockCountCorrectLineSheet shape check', () => {
  it('will not save a code that matches no lot and has the wrong shape', async () => {
    mocks.suggest.mockResolvedValue({ data: [], error: null });
    const line = { id: 'l1', location_code: '41-L-01', tracking_code: 'FR26117001', counted_boxes: 30, result: 'UNEXPECTED', location_id: 'loc1' };
    render(<StockCountCorrectLineSheet line={line} onClose={() => {}} onSaved={() => {}} />);
    fireEvent.change(screen.getByTestId('correct-line-reason'), { target: { value: 'พิมพ์ผิด' } });
    expect(await screen.findByTestId('correct-line-shape-problem')).toHaveTextContent('ขาด 1 หลัก');
    expect(screen.getByTestId('correct-line-save')).toBeDisabled();
  });
});

describe('tracking code guard migration', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const sql = readFileSync(resolve(root, 'supabase/migrations/20261208100000_location_count_tracking_code_guard.sql'), 'utf8').replace(/\r\n/g, '\n');
  const fn = (name) => {
    const start = sql.indexOf(`create or replace function public.${name}(`);
    return sql.slice(start, sql.indexOf('\n$$;', start));
  };

  it('uses the same messages as the client', () => {
    const client = ['ะพ261117001', '05263359', 'FR26117001', 'FR26110922005', 'FR26O117001', 'FR261399001', 'FR271201001']
      .map((code) => trackingCodeProblem(code, TODAY)).join('\n');
    [
      'มีตัวอักษรไทย ให้เปลี่ยนแป้นเป็นภาษาอังกฤษ',
      'ต้องขึ้นต้นด้วย FR, FF, FZ, CH, AM หรือ XX',
      'หลัก (รหัสต้องมี 11 ตัว เช่น FR261117001)',
      'ต้องเป็นตัวเลข 9 หลัก (ระวัง O กับ 0, I กับ 1)',
      ') ไม่ใช่วันที่จริง',
      ') ยังมาไม่ถึง',
    ].forEach((phrase) => {
      expect(client).toContain(phrase);
      expect(sql).toContain(phrase);
    });
  });

  it('record_core refuses a bad code that matches no lot, needs a note for an unknown one, matches ignoring case', () => {
    const core = fn('tgd_location_count_record_core');
    expect(core).toContain("raise exception 'รหัสติดตาม % ไม่ถูกต้อง: %', v_code, v_problem");
    expect(core).toContain('ไม่มีในระบบ: ตรวจรหัสบนสติกเกอร์อีกครั้ง ถ้าถูกต้องให้ใส่หมายเหตุ');
    expect(core).toContain('upper(d.tracking_code) = n.code');
    expect(core).not.toContain("d.tracking_code = trim(r ->> 'tracking_code')");
    // A code that matches a lot skips the shape check.
    expect(core.indexOf('continue when exists')).toBeLessThan(core.indexOf('tgd_location_count_tracking_code_problem'));
  });

  it('opens the near-code lookup to counters and invited helpers', () => {
    expect(fn('tgd_location_count_suggest_tracking')).toContain('tgd_location_count_assert_staff()');
    expect(fn('tgd_guest_count_suggest')).toContain('tgd_location_count_resolve_guest(p_token, p_guest_key)');
    expect(fn('tgd_guest_count_suggest')).toContain('suggest_core(p_code, null, false)');
    expect(sql).toContain('grant execute on function public.tgd_guest_count_suggest(text, text, text) to anon, authenticated;');
    expect(sql).toContain('revoke all on function public.tgd_location_count_suggest_core(text, uuid, boolean) from public, anon, authenticated;');
  });

  it('correct_line checks the shape of a code that matches no lot', () => {
    expect(fn('tgd_location_count_correct_line')).toContain('v_problem := public.tgd_location_count_tracking_code_problem(v_code);');
  });
});
