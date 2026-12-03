import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  open: vi.fn(), start: vi.fn(), lines: vi.fn(), saves: vi.fn(), expected: vi.fn(), record: vi.fn(), status: vi.fn(), search: vi.fn(),
  listInvites: vi.fn(), createInvite: vi.fn(), revokeInvite: vi.fn(),
  photos: vi.fn(), products: vi.fn(), locations: vi.fn(),
}));
vi.mock('../../src/features/handheld/HandheldContext.jsx', () => ({ useHandheldAuth: () => ({ activeProfile: { id: 'p1', email: 'staff@x' } }) }));
vi.mock('../../src/services/locationCountService.js', async (importOriginal) => ({
  ...await importOriginal(),
  getOpenLocationCountSession: mocks.open,
  startLocationCount: mocks.start,
  listLocationCountLines: mocks.lines,
  listLocationCountRowSaves: mocks.saves,
  getLocationCountExpected: mocks.expected,
  recordLocationCountRow: mocks.record,
  setLocationCountStatus: mocks.status,
  searchLocationCountTracking: mocks.search,
  listLocationCountInvites: mocks.listInvites,
  createLocationCountInvite: mocks.createInvite,
  revokeLocationCountInvite: mocks.revokeInvite,
}));
vi.mock('../../src/services/customerDocumentAttachmentService.js', () => ({ resolveCountPhotoUrls: mocks.photos }));
vi.mock('../../src/services/customerProductCatalogService.js', () => ({ listCustomerProducts: mocks.products }));
vi.mock('../../src/services/warehouseLayoutService.js', () => ({ getActiveLocations: mocks.locations }));
import { StockCountWorkflow, matchesTrackingQuery } from '../../src/features/handheld/StockCountWorkflow.jsx';

const pallets = [
  { allocation_id: 'a1', deposit_line_id: 'l1', pallet_no: 1, product_name: 'Bacon', lot_no: 'L1', tracking_code: 'FR261120011', expected_boxes: 100, expected_weight: 500, kg_per_box: 5 },
  { allocation_id: 'a2', deposit_line_id: 'l2', pallet_no: 2, product_name: 'Ham', lot_no: 'L2', tracking_code: 'FR261111006', expected_boxes: 20, expected_weight: 100, kg_per_box: 5 },
];

beforeEach(() => {
  vi.clearAllMocks();
  try { localStorage.clear(); } catch { /* storage unavailable */ }
  mocks.locations.mockResolvedValue({ data: [{ id: 'loc1', code: '31-L-12' }, { id: 'loc2', code: '31-L-14' }] });
  mocks.open.mockResolvedValue({ data: { id: 's1', count_no: 'CNT-20261203-0002', status: 'OPEN' }, error: null });
  mocks.lines.mockResolvedValue({ data: [], error: null });
  mocks.saves.mockResolvedValue({ data: [], error: null });
  mocks.expected.mockResolvedValue({ data: pallets, error: null });
  mocks.record.mockResolvedValue({ data: { lines: 2 }, error: null });
  mocks.products.mockResolvedValue({ data: [] });
  mocks.photos.mockResolvedValue({ data: {} });
  mocks.search.mockResolvedValue({ data: [], error: null });
  mocks.listInvites.mockResolvedValue({ data: [], error: null });
});

describe('matchesTrackingQuery', () => {
  it('matches any part of the code, ignoring case', () => {
    expect(matchesTrackingQuery('FR261120011', '0011')).toBe(true);
    expect(matchesTrackingQuery('FR261120011', 'fr2611')).toBe(true);
    expect(matchesTrackingQuery('FR261120011', '9999')).toBe(false);
    expect(matchesTrackingQuery(null, 'FR')).toBe(false);
    expect(matchesTrackingQuery('FR1', '  ')).toBe(true);
  });
});

describe('StockCountWorkflow tracking-code search', () => {
  it('searches the room from home and opens the row filtered to the hit', async () => {
    mocks.search.mockResolvedValue({
      data: [{ allocation_id: 'a1', location_id: 'loc1', location_code: '31-L-12', pallet_no: 1, tracking_code: 'FR261120011', product_name: 'Bacon', lot_no: 'L1', expected_boxes: 100, row_counted: false }],
      error: null,
    });
    render(<StockCountWorkflow onBack={() => {}} />);
    fireEvent.change(await screen.findByTestId('stock-count-home-search'), { target: { value: '0011' } });

    const hit = await screen.findByTestId('stock-count-search-hit');
    expect(mocks.search).toHaveBeenCalledWith('s1', '0011', { room: '31', side: null });
    expect(within(hit).getByText('31-L-12-01')).toBeInTheDocument();
    expect(screen.getByTestId('stock-count-home-search-summary')).toHaveTextContent('พบ 1 พาเลท ใน 1 แถว');

    fireEvent.click(hit);
    expect(await screen.findByTestId('stock-count-row-search-summary')).toHaveTextContent('พบ 1 จาก 2 พาเลท');
    expect(mocks.expected).toHaveBeenCalledWith('loc1');
    expect(screen.getAllByTestId('stock-count-pallet-card')).toHaveLength(1);
    expect(screen.getByText('Bacon')).toBeInTheDocument();
    expect(screen.queryByText('Ham')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'แสดงทั้งหมด (2)' }));
    expect(screen.getAllByTestId('stock-count-pallet-card')).toHaveLength(2);
  });

  it('does not search with fewer than 3 characters', async () => {
    render(<StockCountWorkflow onBack={() => {}} />);
    fireEvent.change(await screen.findByTestId('stock-count-home-search'), { target: { value: '00' } });
    expect(await screen.findByText('พิมพ์อย่างน้อย 3 ตัว')).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 450));
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it('finds a pallet that is not on this row and records it as misplaced', async () => {
    render(<StockCountWorkflow onBack={() => {}} />);
    fireEvent.click((await screen.findAllByTestId('stock-count-row'))[0]);
    await screen.findByText('Bacon');

    mocks.search.mockResolvedValue({
      data: [{ allocation_id: 'a9', location_id: 'loc2', location_code: '31-L-14', pallet_no: 3, tracking_code: 'FR261015002', product_name: 'Smoked bacon', lot_no: '278', expected_boxes: 160, expected_weight: 800, row_counted: false }],
      error: null,
    });
    fireEvent.change(screen.getByTestId('stock-count-row-search'), { target: { value: 'FR261015002' } });

    const panel = await screen.findByTestId('stock-count-not-in-row');
    expect(await within(panel).findByText('31-L-14-03')).toBeInTheDocument();
    expect(mocks.search).toHaveBeenCalledWith('s1', 'FR261015002', { room: null, side: null });
    expect(within(panel).getByRole('button', { name: 'ไปนับแถว 31-L-14' })).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole('button', { name: 'เจอที่แถวนี้ — บันทึกว่าอยู่ผิดแถว' }));
    const form = await screen.findByTestId('stock-count-extra-form');
    expect(within(form).getByLabelText('รหัสติดตาม')).toHaveValue('FR261015002');
    expect(within(form).getByLabelText('ชื่อสินค้า')).toHaveValue('Smoked bacon');
    expect(within(form).getByLabelText('กล่อง')).toHaveValue(160);
    expect(within(form).getByLabelText('หมายเหตุ')).toHaveValue('ในระบบอยู่ที่ 31-L-14-03');
    // The row's own pallets are back in view.
    expect(screen.getAllByTestId('stock-count-pallet-card')).toHaveLength(2);
  });

  it('offers an unknown pallet when the code is nowhere in stock', async () => {
    render(<StockCountWorkflow onBack={() => {}} />);
    fireEvent.click((await screen.findAllByTestId('stock-count-row'))[0]);
    await screen.findByText('Bacon');
    fireEvent.change(screen.getByTestId('stock-count-row-search'), { target: { value: 'ZZ999' } });

    const button = await screen.findByRole('button', { name: '+ บันทึกเป็นพาเลทที่ไม่อยู่ในระบบ' });
    fireEvent.click(button);
    expect(within(await screen.findByTestId('stock-count-extra-form')).getByLabelText('รหัสติดตาม')).toHaveValue('ZZ999');
  });
});

describe('StockCountWorkflow invite link', () => {
  it('creates a link for the chosen room and shows it with the helpers', async () => {
    const invite = {
      id: 'i1', token: 'tok123', room: '31', side: 'L', active: true, expires_at: null,
      guests: [{ id: 'g1', display_name: 'สมชาย', team: null, rows_counted: 4, last_location_code: '31-L-09' }],
    };
    mocks.createInvite.mockResolvedValue({ data: invite, error: null });
    render(<StockCountWorkflow onBack={() => {}} />);
    // The sheet starts on the room/side chosen on the home screen (auto-picked here).
    await screen.findAllByTestId('stock-count-row');

    fireEvent.click(await screen.findByTestId('stock-count-invite-open'));
    const dialog = await screen.findByRole('dialog', { name: 'ชวนคนช่วยนับ' });
    mocks.listInvites.mockResolvedValue({ data: [invite], error: null });
    fireEvent.click(within(dialog).getByTestId('stock-count-invite-create'));

    await waitFor(() => expect(mocks.createInvite).toHaveBeenCalledWith('s1', { room: '31', side: 'L', expiresHours: null }));
    expect(await within(dialog).findByTestId('stock-count-invite-url')).toHaveTextContent('/count/tok123');
    expect(within(dialog).getByText('สมชาย')).toBeInTheDocument();
    expect(within(dialog).getByText('นับแล้ว 4 แถว · ล่าสุด 31-L-09')).toBeInTheDocument();
  });
});

describe('StockCountWorkflow with several counters', () => {
  const otherLine = {
    location_id: 'loc1', allocation_id: 'a1', result: 'MATCH', counted_boxes: 100, counted_weight: 500,
    counted_by_profile_id: 'p2', counted_by_email: 'somchai@x', counted_at: '2026-12-03T03:42:00Z',
  };

  async function countBothPallets() {
    fireEvent.click((await screen.findAllByTestId('stock-count-row'))[0]);
    await screen.findByText('Bacon');
    screen.getAllByTestId('stock-count-pallet-card').forEach((card) => fireEvent.click(within(card).getByRole('button', { name: 'ตรง' })));
  }

  it('asks when the database refuses a save because someone saved the row meanwhile', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<StockCountWorkflow onBack={() => {}} />);
    await countBothPallets();

    const conflict = { code: 'TG409', message: 'มีคนบันทึกแถวนี้ไปแล้ว', details: JSON.stringify({ version: 1, saved_at: '2026-12-03T03:42:00Z', saved_by_name: 'somchai', saved_by_guest_id: null }) };
    mocks.record.mockResolvedValueOnce({ data: null, error: conflict });
    fireEvent.click(screen.getByTestId('stock-count-save-row'));
    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/^แถวนี้ somchai นับไปแล้วเมื่อ .+ — บันทึกทับไหม\?$/)));
    // Saved expecting nobody had saved it; declining leaves the other save alone.
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(mocks.record.mock.calls[0][4]).toBe(0);
    expect(screen.queryByText('บันทึก 31-L-12 แล้ว')).toBeNull();

    confirm.mockReturnValue(true);
    mocks.record.mockResolvedValueOnce({ data: null, error: conflict });
    fireEvent.click(screen.getByTestId('stock-count-save-row'));
    await waitFor(() => expect(mocks.record).toHaveBeenCalledTimes(3));
    // The retry carries the version the database reported.
    expect(mocks.record.mock.calls[2][4]).toBe(1);
    expect(await screen.findByText('บันทึก 31-L-12 แล้ว')).toBeInTheDocument();
    confirm.mockRestore();
  });

  it('warns about a row someone saved as empty and saves against that version', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    mocks.saves.mockResolvedValue({ data: [{ location_id: 'loc1', version: 2, saved_at: '2026-12-03T03:42:00Z', saved_by_profile_id: 'p2', saved_by_email: 'somchai@x', saved_by_name: 'somchai' }], error: null });
    render(<StockCountWorkflow onBack={() => {}} />);
    await countBothPallets();
    expect(screen.getByTestId('stock-count-row-counted-by-other')).toHaveTextContent('แถวนี้ somchai บันทึกไว้แล้วเมื่อ');

    fireEvent.click(screen.getByTestId('stock-count-save-row'));
    await waitFor(() => expect(mocks.record).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(mocks.record.mock.calls[0][4]).toBe(2);
    confirm.mockRestore();
  });

  it("does not ask when the earlier save was this counter's own", async () => {
    const confirm = vi.spyOn(window, 'confirm');
    mocks.lines.mockResolvedValue({ data: [{ ...otherLine, counted_by_profile_id: 'p1', counted_by_email: 'staff@x' }], error: null });
    mocks.saves.mockResolvedValue({ data: [{ location_id: 'loc1', version: 3, saved_at: '2026-12-03T03:42:00Z', saved_by_profile_id: 'p1', saved_by_email: 'staff@x' }], error: null });
    render(<StockCountWorkflow onBack={() => {}} />);
    await countBothPallets();
    expect(screen.queryByTestId('stock-count-row-counted-by-other')).toBeNull();
    fireEvent.click(screen.getByTestId('stock-count-save-row'));
    await waitFor(() => expect(mocks.record).toHaveBeenCalledTimes(1));
    expect(mocks.record.mock.calls[0][4]).toBe(3);
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  it('refreshes saved rows every 30 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(<StockCountWorkflow onBack={() => {}} />);
      const [row] = await screen.findAllByTestId('stock-count-row');
      expect(row).toHaveStyle({ background: '#ffffff' });
      const callsBefore = mocks.lines.mock.calls.length;

      mocks.lines.mockResolvedValue({ data: [otherLine], error: null });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(mocks.lines.mock.calls.length).toBe(callsBefore + 1);
      await waitFor(() => expect(screen.getAllByTestId('stock-count-row')[0]).toHaveStyle({ background: '#ecfdf5' }));

      fireEvent.click(screen.getAllByTestId('stock-count-row')[0]);
      expect(await screen.findByTestId('stock-count-row-counted-by-other')).toHaveTextContent('แถวนี้ somchai บันทึกไว้แล้วเมื่อ');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('countedByName / latestOtherCount', () => {
  it('labels helpers and staff, and picks the newest line by someone else', async () => {
    const { countedByName, latestOtherCount } = await import('../../src/features/handheld/StockCountWorkflow.jsx');
    expect(countedByName({ counted_by_guest_id: 'g1', counted_by_name: 'น้อย · บัญชี' })).toBe('น้อย · บัญชี (ผู้ช่วย)');
    expect(countedByName({ counted_by_email: 'tgc.wh@tgm.co.th' })).toBe('tgc.wh');
    expect(countedByName({ counted_by_name: 'tgc.wh' })).toBe('tgc.wh');
    const lines = [
      { location_id: 'x', counted_at: '2026-12-03T03:00:00Z', counted_by_profile_id: 'p2' },
      { location_id: 'x', counted_at: '2026-12-03T04:00:00Z', counted_by_profile_id: 'p3' },
      { location_id: 'x', counted_at: '2026-12-03T05:00:00Z', counted_by_profile_id: 'me' },
      { location_id: 'y', counted_at: '2026-12-03T06:00:00Z', counted_by_profile_id: 'p2' },
    ];
    expect(latestOtherCount(lines, 'x', (l) => l.counted_by_profile_id === 'me').counted_by_profile_id).toBe('p3');
    expect(latestOtherCount(lines, 'z', () => false)).toBeNull();
  });
});
