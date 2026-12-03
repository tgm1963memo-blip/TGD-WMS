import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ sessions: vi.fn(), lines: vi.fn(), report: vi.fn(), download: vi.fn() }));
vi.mock('../../src/features/auth/UserRoleProvider.jsx', () => ({ useUserRole: () => ({ role: 'warehouse_manager' }) }));
vi.mock('../../src/services/locationCountService.js', async (importOriginal) => ({
  ...await importOriginal(),
  listLocationCountSessions: mocks.sessions,
  listLocationCountLines: mocks.lines,
  getLocationCountFullReport: mocks.report,
  searchLocationCountTracking: vi.fn().mockResolvedValue({ data: [], error: null }),
}));
vi.mock('../../src/services/warehouseLayoutService.js', () => ({ getActiveLocations: vi.fn().mockResolvedValue({ data: [] }) }));
vi.mock('../../src/services/customerProductCatalogService.js', () => ({ listCustomerProducts: vi.fn().mockResolvedValue({ data: [] }) }));
vi.mock('../../src/services/customerDocumentAttachmentService.js', () => ({ resolveCountPhotoUrls: vi.fn().mockResolvedValue({ data: {} }) }));
vi.mock('../../src/utils/excelFileUtils.js', () => ({ downloadExcelRows: mocks.download }));
import { StockCountReviewPage } from '../../src/features/inventory/StockCountReviewPage.jsx';
import { buildFullReportExportRows, filterReportRows, summarizeReport } from '../../src/features/inventory/StockCountFullReport.jsx';

const report = [
  { kind: 'PALLET', status: 'COUNTED', location_code: '31-L-12', pallet_no: 1, product_name: 'Bacon', tracking_code: 'FR1', expected_boxes: 100, expected_weight: 500, counted_boxes: 98, counted_weight: 490, result: 'SHORT', counted_by_email: 'staff@x', counted_at: '2026-12-03T03:00:00Z' },
  { kind: 'PALLET', status: 'NOT_COUNTED', location_code: '31-L-13', pallet_no: 2, product_name: 'Ham', tracking_code: 'FR2', expected_boxes: 20, expected_weight: 100 },
  { kind: 'UNLOCATED', status: 'NOT_COUNTED', location_code: null, product_name: 'Egg yolk', tracking_code: 'XX990001234', customer_name: 'Cust A', expected_boxes: 61, expected_weight: 610 },
  { kind: 'UNLOCATED', status: 'COUNTED', location_code: null, product_name: 'Egg', tracking_code: 'CH2', expected_boxes: 10, expected_weight: 100, counted_boxes: 10, counted_weight: 100, result: 'MATCH', found_location_code: '31-L-12', counted_by_guest_id: null, counted_by_email: 'staff@x' },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sessions.mockResolvedValue({ data: [{ id: 's1', count_no: 'CNT-20261203-0002', status: 'OPEN', started_at: '2026-12-03T02:31:00Z', locationCount: 1, lineCount: 1, varianceCount: 1 }], error: null });
  mocks.lines.mockResolvedValue({ data: [], error: null });
  mocks.report.mockResolvedValue({ data: report, error: null });
});

describe('full report helpers', () => {
  it('summarizes counted / not counted / no location', () => {
    expect(summarizeReport(report)).toMatchObject({
      total: 4, counted: 2, notCounted: 2, variance: 1, unlocated: 2, unlocatedCounted: 1,
      expectedBoxes: 191, notCountedBoxes: 81, unlocatedBoxes: 71,
    });
  });

  it('filters by status, kind and search', () => {
    expect(filterReportRows(report, 'not_counted', '').map((r) => r.tracking_code)).toEqual(['FR2', 'XX990001234']);
    expect(filterReportRows(report, 'variance', '').map((r) => r.tracking_code)).toEqual(['FR1']);
    expect(filterReportRows(report, 'unlocated', '1234').map((r) => r.tracking_code)).toEqual(['XX990001234']);
  });

  it('exports uncounted rows without counted figures and marks no-location stock', () => {
    const [counted, pallet, unlocated, found] = buildFullReportExportRows(report);
    expect(counted).toMatchObject({ 'สถานะ': 'นับแล้ว', 'พาเลท': '31-L-12-01', 'ต่าง (กล่อง)': -2, 'ผล': 'ขาด' });
    expect(pallet).toMatchObject({ 'สถานะ': 'ยังไม่นับ', 'นับได้ (กล่อง)': '', 'ผล': 'ยังไม่นับ', 'ในระบบ (กล่อง)': 20 });
    expect(unlocated).toMatchObject({ 'ประเภท': 'ยังไม่ระบุ Location', 'Location': 'ยังไม่ระบุ Location', 'พาเลท': '' });
    expect(found).toMatchObject({ 'พบที่': '31-L-12', 'ผล': 'ตรง' });
  });
});

describe('StockCountReviewPage full report view', () => {
  it('shows the whole warehouse for the session and exports what is filtered', async () => {
    render(<MemoryRouter><StockCountReviewPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'ดูผล' }));
    fireEvent.click(await screen.findByTestId('stock-count-view-full'));

    const table = await screen.findByTestId('full-report-table');
    expect(mocks.report).toHaveBeenCalledWith('s1');
    expect(within(table).getByText('Egg yolk')).toBeInTheDocument();
    expect(within(table).getAllByText('ยังไม่ระบุ Location').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId('full-report-filter-not_counted'));
    expect(within(table).queryByText('Bacon')).toBeNull();
    fireEvent.change(screen.getByTestId('stock-count-full-search'), { target: { value: 'FR2' } });
    await waitFor(() => expect(within(table).queryByText('Egg yolk')).toBeNull());

    fireEvent.click(screen.getByTestId('full-report-export'));
    const [rows, headers, fileName] = mocks.download.mock.calls[0];
    expect(rows.map((r) => r['รหัสติดตาม'])).toEqual(['FR2']);
    expect(headers).toContain('พบที่');
    expect(fileName).toBe('stock-count-CNT-20261203-0002-full.xlsx');
  });
});
