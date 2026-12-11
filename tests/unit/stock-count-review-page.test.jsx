import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ sessions: vi.fn(), lines: vi.fn(), status: vi.fn(), photos: vi.fn(), download: vi.fn(), search: vi.fn(), invites: vi.fn(), createInvite: vi.fn(), locations: vi.fn(), plan: vi.fn(), syncPlan: vi.fn(), role: 'warehouse_manager' }));
vi.mock('../../src/features/auth/UserRoleProvider.jsx', () => ({ useUserRole: () => ({ role: mocks.role }) }));
vi.mock('../../src/services/locationCountService.js', async (importOriginal) => ({
  ...await importOriginal(),
  listLocationCountSessions: mocks.sessions,
  listLocationCountLines: mocks.lines,
  setLocationCountStatus: mocks.status,
  searchLocationCountTracking: mocks.search,
  listLocationCountInvites: mocks.invites,
  createLocationCountInvite: mocks.createInvite,
  getLocationCountAdjustPlan: mocks.plan,
  getLatestCountLocationSyncPlan: mocks.syncPlan,
}));
vi.mock('../../src/services/warehouseLayoutService.js', () => ({ getActiveLocations: mocks.locations }));
vi.mock('../../src/services/customerProductCatalogService.js', () => ({ listCustomerProducts: vi.fn().mockResolvedValue({ data: [] }) }));
vi.mock('../../src/services/customerDocumentAttachmentService.js', () => ({ resolveCountPhotoUrls: mocks.photos }));
vi.mock('../../src/utils/excelFileUtils.js', () => ({ downloadExcelRows: mocks.download, downloadExcelWorkbookMultiSheet: mocks.download }));
import { StockCountReviewPage, buildCountExportSheets, shortPalletList, customerFileSlug } from '../../src/features/inventory/StockCountReviewPage.jsx';

const session = { id: 's1', count_no: 'CNT-20261007-0001', status: 'SUBMITTED', started_at: '2026-10-07T03:00:00Z', started_by_email: 'staff@x', locationCount: 1, lineCount: 2, varianceCount: 1 };
const lines = [
  { id: 'n1', location_id: 'loc1', location_code: '42-R-11', pallet_no: 1, deposit_line_id: 'l1', product_name: 'Bacon', expected_boxes: 100, counted_boxes: 99, expected_weight: 500, counted_weight: 495, result: 'SHORT', note: 'broken box' },
  { id: 'n2', location_id: 'loc1', location_code: '42-R-11', pallet_no: 2, deposit_line_id: 'l2', product_name: 'Ham', expected_boxes: 50, counted_boxes: 50, expected_weight: 250, counted_weight: 250, result: 'MATCH' },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sessions.mockResolvedValue({ data: [session], error: null });
  mocks.lines.mockResolvedValue({ data: lines, error: null });
  mocks.photos.mockResolvedValue({ data: {} });
  mocks.status.mockResolvedValue({ data: { ...session, status: 'REVIEWED' }, error: null });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  mocks.locations.mockResolvedValue({ data: [{ id: 'loc1', code: '42-R-11' }, { id: 'loc2', code: '42-L-01' }] });
  mocks.search.mockResolvedValue({ data: [], error: null });
  mocks.invites.mockResolvedValue({ data: [], error: null });
});

describe('StockCountReviewPage', () => {
  it('shows only variances by default, exports all lines and marks the count reviewed', async () => {
    render(<MemoryRouter><StockCountReviewPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'ดูผล' }));
    expect(await screen.findByText('Bacon')).toBeInTheDocument();
    expect(screen.getByText('42-R-11-01')).toBeInTheDocument();
    expect(screen.queryByText('Ham')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('stock-count-variance-only'));
    expect(screen.getByText('Ham')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Export Excel' }));
    const [sheets] = mocks.download.mock.calls[0];
    const { rows } = sheets.find((s) => s.name === 'ผลการนับทั้งหมด');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ 'พาเลท': '42-R-11-01', 'ต่าง (กล่อง)': -1, 'ผล': 'ขาด' });

    fireEvent.click(screen.getByTestId('stock-count-mark-reviewed'));
    await waitFor(() => expect(mocks.status).toHaveBeenCalledWith('s1', 'REVIEWED', { note: '' }));
  });

  it('splits "counted where the system expects nothing" into wrong location vs not in the system', async () => {
    const split = [
      // The system expects lot l9 on 31-L-14 pallet 3; it was found on 31-L-15.
      { id: 'm1', location_id: 'locA', location_code: '31-L-14', pallet_no: 3, allocation_id: 'a9', deposit_line_id: 'l9', product_name: 'Sausage', expected_boxes: 100, counted_boxes: 0, result: 'MISSING' },
      { id: 'u1', location_id: 'locB', location_code: '31-L-15', deposit_line_id: 'l9', product_name: 'Sausage', tracking_code: 'FR1', expected_boxes: 0, counted_boxes: 100, result: 'UNEXPECTED', note: 'ในระบบอยู่ที่ 31-L-14-03' },
      // Lot with no location in the system; old note saved "null".
      { id: 'u2', location_id: 'locB', location_code: '31-L-17', deposit_line_id: 'l8', product_name: 'Patty', tracking_code: 'FR2', expected_boxes: 0, counted_boxes: 50, result: 'UNEXPECTED', note: 'ในระบบอยู่ที่ null' },
      // Tracking code the system has never seen.
      { id: 'u3', location_id: 'locB', location_code: '31-L-18', deposit_line_id: null, product_name: 'Mystery', tracking_code: 'ZZ9', expected_boxes: 0, counted_boxes: 10, result: 'UNEXPECTED' },
    ];
    mocks.lines.mockResolvedValue({ data: split, error: null });
    render(<MemoryRouter><StockCountReviewPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'ดูผล' }));
    await screen.findByText('Mystery');

    expect(within(screen.getByTestId('stock-count-outcome-WRONG_LOCATION')).getByText('2')).toBeInTheDocument();
    expect(within(screen.getByTestId('stock-count-outcome-NOT_IN_SYSTEM')).getByText('1')).toBeInTheDocument();
    expect(screen.queryByText('ในระบบอยู่ที่ null')).not.toBeInTheDocument();
    // Extra pallets counted in boxes only: the kg total says it is skewed.
    expect(screen.getByTestId('stock-count-stat-ต่างรวม (กก.)')).toHaveTextContent('3 รายการไม่มี กก. และไม่รู้ lot');
    expect(screen.getByTestId('stock-count-outcome-NOT_IN_SYSTEM')).toHaveTextContent('ต่าง +10 กล่อง · 0.00 กก.');

    fireEvent.click(screen.getByTestId('stock-count-outcome-NOT_IN_SYSTEM'));
    expect(screen.getByText('Mystery')).toBeInTheDocument();
    expect(screen.queryByText('Patty')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('stock-count-outcome-clear'));

    const sheets = buildCountExportSheets(split);
    expect(sheets.map((s) => s.name)).toEqual(['สรุป', 'ผลการนับทั้งหมด', 'มีในระบบ-Location ไม่ตรง', 'ไม่มีในระบบ']);
    const wrong = sheets[2].rows;
    expect(wrong.map((r) => [r['รหัสติดตาม'], r['ในระบบอยู่ที่']])).toEqual([['FR1', '31-L-14-03'], ['FR2', 'ยังไม่ระบุ Location']]);
    expect(sheets[3].rows.map((r) => r['รหัสติดตาม'])).toEqual(['ZZ9']);
    expect(sheets[0].rows.find((r) => r['ผล'] === 'ไม่มีในระบบ')['จำนวนรายการ']).toBe(1);
  });

  it('filters cards, table and export by customer', async () => {
    const byCustomer = [
      { id: 't1', location_id: 'loc1', location_code: '31-L-01', customer_id: 'tgm', customer_name: 'TGM', product_name: 'Bacon', expected_boxes: 10, counted_boxes: 8, result: 'SHORT' },
      { id: 't2', location_id: 'loc1', location_code: '31-L-02', customer_id: 'tgm', customer_name: 'TGM', product_name: 'Ham', expected_boxes: 10, counted_boxes: 0, result: 'MISSING' },
      { id: 'o1', location_id: 'loc2', location_code: '41-L-01', customer_id: 'ovo', customer_name: 'OVO', product_name: 'Egg', expected_boxes: 5, counted_boxes: 7, result: 'OVER' },
      { id: 'n1', location_id: 'loc3', location_code: '41-R-00', customer_id: null, product_name: null, tracking_code: 'ZZ9', expected_boxes: 0, counted_boxes: 3, result: 'UNEXPECTED' },
    ];
    mocks.lines.mockResolvedValue({ data: byCustomer, error: null });
    render(<MemoryRouter><StockCountReviewPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'ดูผล' }));
    await screen.findByText('Bacon');

    const select = screen.getByTestId('stock-count-customer-filter');
    expect([...select.options].map((o) => o.textContent)).toEqual(['ทุกลูกค้า (4 รายการ)', 'TGM (2)', 'OVO (1)', 'ไม่ทราบลูกค้า (ไม่มีในระบบ) (1)']);

    fireEvent.change(select, { target: { value: 'ovo' } });
    expect(screen.getByText('Egg')).toBeInTheDocument();
    expect(screen.queryByText('Bacon')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('stock-count-outcome-OVER')).getByText('1')).toBeInTheDocument();
    expect(within(screen.getByTestId('stock-count-outcome-SHORT')).getByText('0')).toBeInTheDocument();
    // The adjust button still counts the whole session.
    expect(screen.getByTestId('stock-count-open-adjust')).toHaveTextContent('(4)');

    fireEvent.click(screen.getByRole('button', { name: 'Export Excel' }));
    const [sheets, filename] = mocks.download.mock.calls[0];
    expect(sheets[1].rows.map((r) => r['ลูกค้า'])).toEqual(['OVO']);
    expect(filename).toBe('stock-count-CNT-20261007-0001-OVO.xlsx');
    expect(sheets[1].headers).toHaveLength(sheets[1].columnWidths.length);
  });

  it('shortens the customer name for the export file name', () => {
    expect(customerFileSlug('OVO Foodtech Co.,Ltd. (สำนักงานใหญ่)')).toBe('OVO-Foodtech');
    expect(customerFileSlug('บริษัท ไทย - เยอรมัน มีท โปรดักท์ จำกัด (สำนักงานใหญ่)')).toBe('ไทย-เยอรมัน-มีท-โปรดักท์');
    expect(customerFileSlug('ไม่ทราบลูกค้า (ไม่มีในระบบ)')).toBe('ไม่ทราบลูกค้า');
    expect(customerFileSlug('ABC Company Limited')).toBe('ABC');
    expect(customerFileSlug('บริษัท ซีพี ออลล์ จำกัด (มหาชน)')).toBe('ซีพี-ออลล์');
    expect(customerFileSlug(null)).toBe('');
  });

  it('shortens a long list of system pallets', () => {
    expect(shortPalletList('A, B, C, D, E')).toBe('A, B, C และอีก 2 พาเลท');
    expect(shortPalletList('A, B')).toBe('A, B');
  });

  it('estimates a missing counted weight from the lot kg per box, and says so', async () => {
    const { withEstimatedCountWeight } = await vi.importActual('../../src/services/locationCountService.js');
    expect(withEstimatedCountWeight({ counted_boxes: 100, counted_weight: 0, deposit_line: { weight_per_box: 5.25 } }))
      .toEqual({ counted_boxes: 100, counted_weight: 525, weight_estimated: true, weight_per_box: 5.25 });
    // Typed weight, no lot, or no kg per box: left as counted.
    expect(withEstimatedCountWeight({ counted_boxes: 100, counted_weight: 480, deposit_line: { weight_per_box: 5 } })).toEqual({ counted_boxes: 100, counted_weight: 480 });
    expect(withEstimatedCountWeight({ counted_boxes: 10, counted_weight: 0, deposit_line: null })).toEqual({ counted_boxes: 10, counted_weight: 0 });
    expect(withEstimatedCountWeight({ counted_boxes: 10, counted_weight: 0, deposit_line: { weight_per_box: null } })).toEqual({ counted_boxes: 10, counted_weight: 0 });

    const estimated = { id: 'e1', location_id: 'locB', location_code: '31-L-15', deposit_line_id: 'l9', product_name: 'Sausage', tracking_code: 'FR1', expected_boxes: 0, counted_boxes: 100, counted_weight: 500, weight_estimated: true, weight_per_box: 5, result: 'UNEXPECTED' };
    mocks.lines.mockResolvedValue({ data: [estimated], error: null });
    render(<MemoryRouter><StockCountReviewPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'ดูผล' }));
    await screen.findByText('Sausage');
    expect(screen.getByText('ประมาณ')).toHaveAttribute('title', 'ประมาณจาก 5 กก./กล่อง ของ lot');
    expect(screen.getByTestId('stock-count-stat-ต่างรวม (กก.)')).toHaveTextContent('1 รายการคิด กก. จาก กก./กล่อง ของ lot');
    const all = buildCountExportSheets([estimated])[1].rows[0];
    expect(all).toMatchObject({ 'นับได้ (กก.)': 500, 'กก. นับได้เป็นค่าประมาณ': 'ใช่ (100 กล่อง × 5 กก.)' });
  });

  it('searches every counted line by tracking code, even with variances-only on', async () => {
    mocks.lines.mockResolvedValue({ data: lines.map((l, i) => ({ ...l, tracking_code: i ? 'FR261120011' : 'FR261111006' })), error: null });
    render(<MemoryRouter><StockCountReviewPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'ดูผล' }));
    await screen.findByText('Bacon');

    fireEvent.change(screen.getByTestId('stock-count-review-search'), { target: { value: '0011' } });
    // Ham matched the count, so the variances-only filter would have hidden it.
    expect(screen.getByText('Ham')).toBeInTheDocument();
    expect(screen.queryByText('Bacon')).not.toBeInTheDocument();
    expect(screen.getByTestId('stock-count-variance-only')).toBeDisabled();
    // Only an open count looks up where stock sits now.
    expect(screen.queryByTestId('stock-count-review-stock-hits')).toBeNull();

    fireEvent.change(screen.getByTestId('stock-count-review-search'), { target: { value: 'zzz' } });
    expect(screen.getByText('ไม่พบผลการนับที่ตรงกับคำค้น')).toBeInTheDocument();
  });

  it('shares a helper link and finds stock locations while the count is open', async () => {
    const open = { ...session, status: 'OPEN' };
    mocks.sessions.mockResolvedValue({ data: [open], error: null });
    mocks.search.mockResolvedValue({ data: [{ allocation_id: 'a9', location_code: '42-R-14', pallet_no: 3, tracking_code: 'FR261015002', product_name: 'Smoked bacon', lot_no: '278', expected_boxes: 160, row_counted: false }], error: null });
    mocks.createInvite.mockResolvedValue({ data: { id: 'i1' }, error: null });
    render(<MemoryRouter><StockCountReviewPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'ดูผล' }));
    await screen.findByText('Bacon');

    fireEvent.change(screen.getByTestId('stock-count-review-search'), { target: { value: '5002' } });
    const hits = await screen.findByTestId('stock-count-review-stock-hits');
    expect(await within(hits).findByText('42-R-14-03')).toBeInTheDocument();
    expect(mocks.search).toHaveBeenCalledWith('s1', '5002');
    expect(within(hits).getByText('แถวนี้ยังไม่นับ')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('stock-count-review-invite'));
    const dialog = await screen.findByRole('dialog', { name: 'ชวนคนช่วยนับ' });
    await waitFor(() => expect(within(dialog).getByRole('option', { name: '42' })).toBeInTheDocument());
    fireEvent.click(within(dialog).getByTestId('stock-count-invite-create'));
    await waitFor(() => expect(mocks.createInvite).toHaveBeenCalledWith('s1', { room: '42', side: null, expiresHours: null }));
  });

  it('does not offer a helper link to roles that cannot count', async () => {
    mocks.role = 'accounting';
    mocks.sessions.mockResolvedValue({ data: [{ ...session, status: 'OPEN' }], error: null });
    try {
      render(<MemoryRouter><StockCountReviewPage /></MemoryRouter>);
      fireEvent.click(await screen.findByRole('button', { name: 'ดูผล' }));
      await screen.findByText('Bacon');
      expect(screen.queryByTestId('stock-count-review-invite')).toBeNull();
      expect(mocks.locations).not.toHaveBeenCalled();
    } finally {
      mocks.role = 'warehouse_manager';
    }
  });

  it('opens "adjust to the count" for a reviewer, not for staff', async () => {
    mocks.plan.mockResolvedValue({ data: { session_status: 'SUBMITTED', items: [], history: [] }, error: null });
    const { unmount } = render(<MemoryRouter><StockCountReviewPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'ดูผล' }));
    await screen.findByText('Bacon');
    fireEvent.click(screen.getByTestId('stock-count-open-adjust'));
    expect(await screen.findByTestId('stock-count-adjust-view')).toBeInTheDocument();
    expect(mocks.plan).toHaveBeenCalledWith('s1');
    expect(screen.queryByTestId('stock-count-mark-reviewed')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /กลับไปผลการนับ/ }));
    expect(await screen.findByText('Bacon')).toBeInTheDocument();
    unmount();

    mocks.role = 'warehouse_staff';
    render(<MemoryRouter><StockCountReviewPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'ดูผล' }));
    await screen.findByText('Bacon');
    expect(screen.queryByTestId('stock-count-open-adjust')).toBeNull();
    mocks.role = 'warehouse_manager';
  });

  it('opens "put lots where the latest count found them" from the session list, for a reviewer only', async () => {
    mocks.syncPlan.mockResolvedValue({ data: { items: [], history: [] }, error: null });
    const { unmount } = render(<MemoryRouter><StockCountReviewPage /></MemoryRouter>);
    fireEvent.click(await screen.findByTestId('stock-count-open-sync'));
    expect(await screen.findByTestId('stock-count-sync-view')).toBeInTheDocument();
    expect(mocks.syncPlan).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /รายการรอบนับ/ }));
    expect(await screen.findByTestId('stock-count-session-table')).toBeInTheDocument();
    unmount();

    mocks.role = 'warehouse_staff';
    render(<MemoryRouter><StockCountReviewPage /></MemoryRouter>);
    await screen.findByTestId('stock-count-session-table');
    expect(screen.queryByTestId('stock-count-open-sync')).toBeNull();
    mocks.role = 'warehouse_manager';
  });
});
