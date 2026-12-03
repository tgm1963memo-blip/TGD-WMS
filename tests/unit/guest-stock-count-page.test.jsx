import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  info: vi.fn(), join: vi.fn(), context: vi.fn(), expected: vi.fn(), record: vi.fn(), search: vi.fn(),
}));
vi.mock('../../src/services/locationCountGuestService.js', async (importOriginal) => ({
  ...await importOriginal(),
  getGuestInviteInfo: mocks.info,
  joinGuestCount: mocks.join,
  getGuestCountContext: mocks.context,
  getGuestCountExpected: mocks.expected,
  recordGuestCountRow: mocks.record,
  searchGuestCountTracking: mocks.search,
}));
// The staff-only services must never be needed by a guest.
vi.mock('../../src/services/warehouseLayoutService.js', () => ({ getActiveLocations: vi.fn(() => { throw new Error('staff only'); }) }));
import { GuestStockCountPage } from '../../src/features/stockCount/GuestStockCountPage.jsx';

const context = {
  session: { id: 's1', count_no: 'CNT-20261203-0002', status: 'OPEN' },
  room: '31', side: 'L', expires_at: null,
  guest: { id: 'g1', display_name: 'สมชาย', team: 'บัญชี' },
  locations: [{ id: 'loc1', code: '31-L-01', display_name: null }, { id: 'loc2', code: '31-L-02', display_name: null }],
  lines: [],
};

function renderAt(token = 'tok1') {
  return render(
    <MemoryRouter initialEntries={[`/count/${token}`]}>
      <Routes><Route path="/count/:token" element={<GuestStockCountPage />} /></Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  try { localStorage.clear(); } catch { /* storage unavailable */ }
  mocks.info.mockResolvedValue({ data: { valid: true, count_no: 'CNT-20261203-0002', room: '31', side: 'L', location_count: 24, invited_by: 'tgc.wh' }, error: null });
  mocks.join.mockResolvedValue({ data: { guest_id: 'g1', guest_key: 'key1', display_name: 'สมชาย' }, error: null });
  mocks.context.mockResolvedValue({ data: context, error: null });
  mocks.expected.mockResolvedValue({ data: [{ allocation_id: 'a1', deposit_line_id: 'l1', pallet_no: 1, product_name: 'Bacon', tracking_code: 'FR1', expected_boxes: 10, expected_weight: 50 }], error: null });
  mocks.record.mockResolvedValue({ data: { lines: 1 }, error: null });
  mocks.search.mockResolvedValue({ data: [], error: null });
});

describe('GuestStockCountPage', () => {
  it('asks for a name, then counts and saves a row with the guest key', async () => {
    renderAt();
    expect(await screen.findByText('คุณได้รับเชิญให้ช่วยนับสต็อก')).toBeInTheDocument();
    expect(screen.getByText('ห้อง 31 · ฝั่ง ซ้าย (L) · 24 แถว')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('guest-count-join'));
    expect(await screen.findByText('กรุณาใส่ชื่อ')).toBeInTheDocument();
    expect(mocks.join).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId('guest-count-name'), { target: { value: ' สมชาย ' } });
    fireEvent.click(screen.getByTestId('guest-count-join'));
    await waitFor(() => expect(mocks.join).toHaveBeenCalledWith('tok1', 'สมชาย', null));

    // Scope is locked: no room/side pickers, no invite or submit buttons.
    expect(await screen.findByTestId('stock-count-guest-scope')).toHaveTextContent('สมชาย · บัญชี');
    expect(screen.queryByTestId('stock-count-submit')).toBeNull();
    expect(screen.queryByTestId('stock-count-invite-open')).toBeNull();
    expect(mocks.context).toHaveBeenCalledWith('tok1', 'key1');
    expect(JSON.parse(localStorage.getItem('tgd_count_guest_tok1'))).toMatchObject({ guestKey: 'key1' });

    fireEvent.click((await screen.findAllByTestId('stock-count-row'))[0]);
    await screen.findByText('Bacon');
    expect(mocks.expected).toHaveBeenCalledWith('tok1', 'key1', 'loc1');
    fireEvent.click(screen.getByRole('button', { name: 'ตรง' }));
    fireEvent.click(screen.getByTestId('stock-count-save-row'));
    await waitFor(() => expect(mocks.record).toHaveBeenCalledWith('tok1', 'key1', 'loc1', [
      { allocation_id: 'a1', counted_boxes: 10, counted_weight: 50, note: null },
    ]));
  });

  it('goes straight to counting when this device already joined', async () => {
    localStorage.setItem('tgd_count_guest_tok1', JSON.stringify({ guestKey: 'key1', name: 'สมชาย' }));
    renderAt();
    expect(await screen.findByTestId('stock-count-guest-scope')).toBeInTheDocument();
    expect(mocks.info).not.toHaveBeenCalled();
  });

  it('explains a closed or unknown link', async () => {
    mocks.info.mockResolvedValue({ data: { valid: false, reason: 'ลิงก์นี้ถูกปิดแล้ว' }, error: null });
    renderAt();
    expect(await screen.findByTestId('guest-count-message')).toHaveTextContent('ลิงก์นี้ถูกปิดแล้ว');
  });

  it('asks for the name again when the stored guest key is not recognised', async () => {
    localStorage.setItem('tgd_count_guest_tok1', JSON.stringify({ guestKey: 'stale', name: 'x' }));
    mocks.context.mockResolvedValue({ data: null, error: { message: 'กรุณาใส่ชื่อเพื่อเข้าร่วมใหม่' } });
    renderAt();
    expect(await screen.findByTestId('guest-count-name')).toBeInTheDocument();
    expect(localStorage.getItem('tgd_count_guest_tok1')).toBeNull();
  });
});
