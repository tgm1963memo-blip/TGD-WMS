import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  open: vi.fn(), lines: vi.fn(), saves: vi.fn(), expected: vi.fn(), unlocated: vi.fn(), recordUnlocated: vi.fn(),
  locations: vi.fn(), search: vi.fn(), record: vi.fn(),
  suggest: vi.fn().mockResolvedValue({ data: [{ deposit_line_id: 'dl9', tracking_code: 'XX261020016', exact: true, product_name: 'Smoked bacon short', lot_no: 'L1', received_boxes: 200 }], error: null }),
}));
vi.mock('../../src/features/handheld/HandheldContext.jsx', () => ({ useHandheldAuth: () => ({ activeProfile: { id: 'p1', email: 'staff@x' } }) }));
vi.mock('../../src/services/locationCountService.js', async (importOriginal) => ({
  ...await importOriginal(),
  getOpenLocationCountSession: mocks.open,
  listLocationCountLines: mocks.lines,
  listLocationCountRowSaves: mocks.saves,
  getLocationCountExpected: mocks.expected,
  listUnlocatedForCount: mocks.unlocated,
  recordUnlocatedCount: mocks.recordUnlocated,
  searchLocationCountTracking: mocks.search,
  recordLocationCountRow: mocks.record,
  suggestLocationCountTracking: mocks.suggest,
}));
vi.mock('../../src/services/customerDocumentAttachmentService.js', () => ({ resolveCountPhotoUrls: vi.fn().mockResolvedValue({ data: {} }) }));
vi.mock('../../src/services/customerProductCatalogService.js', () => ({ listCustomerProducts: vi.fn().mockResolvedValue({ data: [] }) }));
vi.mock('../../src/services/warehouseLayoutService.js', () => ({ getActiveLocations: mocks.locations }));
import { StockCountWorkflow } from '../../src/features/handheld/StockCountWorkflow.jsx';
import { matchesUnlocatedQuery } from '../../src/features/handheld/StockCountUnlocatedScreen.jsx';

const lots = [
  { deposit_line_id: 'dl1', product_name: 'Egg yolk', customer_product_code: 'E1', lot_no: 'LOT-TEST-1', tracking_code: 'XX990001234', customer_name: 'Cust A', expected_boxes: 61, expected_weight: 610, kg_per_box: 10, counted: false, version: 0 },
  { deposit_line_id: 'dl2', product_name: 'Ham', lot_no: 'L2', tracking_code: 'FR2', customer_name: 'TGM', expected_boxes: 5, expected_weight: 25, kg_per_box: 5, counted: true, counted_boxes: 5, result: 'MATCH', counted_by_name: 'staff', version: 1 },
];

beforeEach(() => {
  vi.clearAllMocks();
  try { localStorage.clear(); } catch { /* storage unavailable */ }
  mocks.locations.mockResolvedValue({ data: [{ id: 'loc1', code: '31-L-12' }] });
  mocks.open.mockResolvedValue({ data: { id: 's1', count_no: 'CNT-20261203-0002', status: 'OPEN' }, error: null });
  mocks.lines.mockResolvedValue({ data: [], error: null });
  mocks.saves.mockResolvedValue({ data: [], error: null });
  mocks.unlocated.mockResolvedValue({ data: lots, error: null });
  mocks.recordUnlocated.mockResolvedValue({ data: { version: 1, result: 'MATCH' }, error: null });
  mocks.search.mockResolvedValue({ data: [], error: null });
  mocks.record.mockResolvedValue({ data: { version: 1 }, error: null });
  mocks.expected.mockResolvedValue({ data: [], error: null });
});

async function openUnlocated() {
  render(<StockCountWorkflow onBack={() => {}} />);
  fireEvent.click(await screen.findByTestId('stock-count-unlocated-open'));
  await screen.findByTestId('stock-count-unlocated');
}

describe('matchesUnlocatedQuery', () => {
  it('matches tracking code, product, LOT or customer', () => {
    expect(matchesUnlocatedQuery(lots[0], '1234')).toBe(true);
    expect(matchesUnlocatedQuery(lots[0], 'cust a')).toBe(true);
    expect(matchesUnlocatedQuery(lots[0], 'ham')).toBe(false);
  });
});

describe('StockCountUnlocatedScreen', () => {
  it('lists lots not counted yet and saves one as matching', async () => {
    await openUnlocated();
    expect(mocks.unlocated).toHaveBeenCalledWith('s1');
    expect(screen.getByText('CNT-20261203-0002 · นับแล้ว 1/2 lot')).toBeInTheDocument();
    // Default filter: not counted yet.
    const cards = screen.getAllByTestId('unlocated-lot-card');
    expect(cards).toHaveLength(1);
    expect(within(cards[0]).getByText('Egg yolk')).toBeInTheDocument();

    fireEvent.click(within(cards[0]).getByRole('button', { name: 'ตรง' }));
    fireEvent.click(within(cards[0]).getByTestId('unlocated-lot-save'));
    await waitFor(() => expect(mocks.recordUnlocated).toHaveBeenCalledWith(
      's1', 'dl1', { boxes: 61, weight: 610, note: null, foundLocationId: null }, 'p1', 0,
    ));
    expect(await screen.findByText('บันทึก XX990001234 แล้ว')).toBeInTheDocument();
    expect(mocks.unlocated).toHaveBeenCalledTimes(2);
  });

  it('records a different count and where it was found', async () => {
    await openUnlocated();
    const [card] = screen.getAllByTestId('unlocated-lot-card');
    fireEvent.click(within(card).getByRole('button', { name: 'ไม่ตรง' }));
    fireEvent.change(within(card).getByLabelText('นับได้ (กล่อง)'), { target: { value: '60' } });
    expect(within(card).getByLabelText('น้ำหนัก (กก.)')).toHaveValue(600);
    fireEvent.change(within(card).getByLabelText('พบที่ Location'), { target: { value: '31-l-12' } });
    fireEvent.click(within(card).getByTestId('unlocated-lot-save'));
    await waitFor(() => expect(mocks.recordUnlocated).toHaveBeenCalledWith(
      's1', 'dl1', { boxes: 60, weight: 600, note: null, foundLocationId: 'loc1' }, 'p1', 0,
    ));
  });

  it('refuses an unknown found-at location before saving', async () => {
    await openUnlocated();
    const [card] = screen.getAllByTestId('unlocated-lot-card');
    fireEvent.click(within(card).getByRole('button', { name: 'ตรง' }));
    fireEvent.change(within(card).getByLabelText('พบที่ Location'), { target: { value: '99-X-99' } });
    fireEvent.click(within(card).getByTestId('unlocated-lot-save'));
    expect(await screen.findByText('ไม่พบ Location 99-X-99')).toBeInTheDocument();
    expect(mocks.recordUnlocated).not.toHaveBeenCalled();
  });

  it('asks before overwriting a lot someone else just saved', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    mocks.recordUnlocated.mockResolvedValueOnce({ data: null, error: { code: 'TG409', details: JSON.stringify({ version: 2, saved_at: '2026-12-03T03:42:00Z', saved_by_name: 'somchai' }) } });
    await openUnlocated();
    const [card] = screen.getAllByTestId('unlocated-lot-card');
    fireEvent.click(within(card).getByRole('button', { name: 'ไม่พบ' }));
    fireEvent.click(within(card).getByTestId('unlocated-lot-save'));
    await waitFor(() => expect(mocks.recordUnlocated).toHaveBeenCalledTimes(2));
    expect(confirm.mock.calls[0][0]).toMatch(/^lot นี้ somchai นับไปแล้วเมื่อ/);
    expect(mocks.recordUnlocated.mock.calls[1][4]).toBe(2);
    expect(mocks.recordUnlocated.mock.calls[1][2]).toMatchObject({ boxes: 0, weight: 0 });
    confirm.mockRestore();
  });

  it('filters by search and shows counted lots on demand', async () => {
    await openUnlocated();
    fireEvent.click(screen.getByRole('button', { name: 'ทั้งหมด (2)' }));
    expect(screen.getAllByTestId('unlocated-lot-card')).toHaveLength(2);
    fireEvent.change(screen.getByTestId('unlocated-search'), { target: { value: 'FR2' } });
    expect(screen.getAllByTestId('unlocated-lot-card')).toHaveLength(1);
    expect(screen.getByText('Ham')).toBeInTheDocument();
  });
});

const unlocatedHit = {
  kind: 'UNLOCATED', allocation_id: null, deposit_line_id: 'dl9', location_id: null, location_code: null, pallet_no: null,
  tracking_code: 'XX261020016', product_name: 'Smoked bacon short', lot_no: '282', customer_name: 'Cust A',
  expected_boxes: 100, expected_weight: 500, row_counted: false,
};

describe('finding a lot with no location', () => {
  it('offers to add it to the row being counted, prefilled', async () => {
    render(<StockCountWorkflow onBack={() => {}} />);
    fireEvent.click((await screen.findAllByTestId('stock-count-row'))[0]);
    await screen.findByTestId('stock-count-row-search');
    mocks.search.mockResolvedValue({ data: [unlocatedHit], error: null });
    fireEvent.change(screen.getByTestId('stock-count-row-search'), { target: { value: '261020016' } });

    const panel = await screen.findByTestId('stock-count-not-in-row');
    expect(await within(panel).findByText('มีในระบบ แต่ยังไม่ระบุ Location')).toBeInTheDocument();
    expect(within(panel).queryByRole('button', { name: /ไปนับแถว/ })).toBeNull();
    fireEvent.click(within(panel).getByTestId('stock-count-add-found-here'));
    const form = await screen.findByTestId('stock-count-extra-form');
    expect(within(form).getByLabelText('รหัสติดตาม')).toHaveValue('XX261020016');
    expect(within(form).getByLabelText('กล่อง')).toHaveValue(100);
    expect(within(form).getByLabelText('หมายเหตุ')).toHaveValue('ในระบบยังไม่ระบุ Location');

    expect(await within(form).findByTestId('stock-count-extra-match')).toHaveTextContent('Smoked bacon short');
    fireEvent.click(within(form).getByRole('button', { name: 'เพิ่ม' }));
    fireEvent.click(screen.getByTestId('stock-count-save-row'));
    await waitFor(() => expect(mocks.record).toHaveBeenCalledWith('s1', 'loc1', [
      { tracking_code: 'XX261020016', product_name: 'Smoked bacon short', counted_boxes: 100, counted_weight: 500, note: 'ในระบบยังไม่ระบุ Location' },
    ], 'p1', 0));
  });

  it('opens the unlocated list on that lot from the home search', async () => {
    mocks.search.mockResolvedValue({ data: [unlocatedHit], error: null });
    mocks.unlocated.mockResolvedValue({ data: [...lots, { ...lots[0], deposit_line_id: 'dl9', tracking_code: 'XX261020016', product_name: 'Smoked bacon short', counted: true, result: 'MATCH', version: 1 }], error: null });
    render(<StockCountWorkflow onBack={() => {}} />);
    fireEvent.change(await screen.findByTestId('stock-count-home-search'), { target: { value: '261020016' } });
    expect(await screen.findByTestId('stock-count-home-search-summary')).toHaveTextContent('พบ 1 lot ยังไม่ระบุ Location');
    fireEvent.click(screen.getByTestId('stock-count-search-hit'));
    await screen.findByTestId('stock-count-unlocated');
    expect(screen.getByTestId('unlocated-search')).toHaveValue('XX261020016');
    // Shown even though it is already counted.
    await waitFor(() => expect(screen.getAllByTestId('unlocated-lot-card')).toHaveLength(1));
    expect(screen.getByText('Smoked bacon short')).toBeInTheDocument();
  });
});

describe('location count unlocated migration', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const sql = readFileSync(resolve(root, 'supabase/migrations/20261203120000_location_count_unlocated_and_full_report.sql'), 'utf8').replace(/\r\n/g, '\n');

  it('keeps the new functions staff-only and the core internal', () => {
    expect(sql).toContain('revoke all on function public.tgd_location_count_unlocated_core(uuid) from public, anon, authenticated;');
    ['tgd_location_count_unlocated', 'tgd_record_location_count_unlocated', 'tgd_location_count_full_report'].forEach((fn) => {
      const body = sql.match(new RegExp(`create or replace function public\\.${fn}\\([\\s\\S]+?\\n\\$\\$;`))?.[0] ?? '';
      expect(body).toContain('perform public.tgd_location_count_assert_staff();');
      expect(sql).not.toMatch(new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\) to [^;]*anon`));
    });
    expect(sql).toContain('revoke all on public.tgd_location_count_lot_saves from public, anon, authenticated;');
  });

  it('locks a lot save with a version and one line per lot', () => {
    expect(sql).toContain("errcode = 'TG409'");
    expect(sql).toMatch(/create unique index if not exists tgd_location_count_lines_unlocated_lot_idx[\s\S]+?where location_id is null;/);
  });
});

describe('search includes unlocated lots migration', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const sql = readFileSync(resolve(root, 'supabase/migrations/20261203130000_location_count_search_includes_unlocated.sql'), 'utf8').replace(/\r\n/g, '\n');

  it('adds unlocated lots to the staff search only', () => {
    const staff = sql.match(/create or replace function public\.tgd_location_count_search_tracking\([\s\S]+?\n\$\$;/)?.[0] ?? '';
    expect(staff).toContain('perform public.tgd_location_count_assert_staff();');
    expect(staff).toContain("'kind', 'UNLOCATED'");
    expect(sql).not.toContain('tgd_guest_count_search');
  });

  it('counts a lot found on a row as counted in the report', () => {
    expect(sql).toContain("when cl.allocation_id is null and cl.deposit_line_id is not null then 'FOUND_ELSEWHERE'");
    expect(sql).toContain('where cl.session_id = p_session_id and cl.allocation_id is null and cl.deposit_line_id = u.deposit_line_id');
  });
});
