import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ plan: vi.fn(), apply: vi.fn(), undo: vi.fn() }));
vi.mock('../../src/services/locationCountService.js', async (importOriginal) => ({
  ...await importOriginal(),
  getLatestCountLocationSyncPlan: mocks.plan,
  applyLatestCountLocationSync: mocks.apply,
  undoLocationCountAdjustment: mocks.undo,
}));
import {
  StockCountSyncLatestView,
  describeSyncItem,
  summarizeSyncPlan,
  syncPalletText,
} from '../../src/features/inventory/StockCountSyncLatestView.jsx';

// Found on another row: pallet on 41-R-28 goes, 42-L-20 gets the counted boxes.
const moved = {
  deposit_line_id: 'l1', status: 'READY', tracking_code: 'FR261001012', product_name: 'ไก่ SBB แช่แข็ง', lot_no: 'Lot 274',
  balance_boxes: 96, current_boxes: 96, target_boxes: 96, trimmed: false, kept_boxes: 0, kept: [],
  current: [{ location_code: '41-R-28', pallet_no: 11, boxes: 96 }],
  targets: [{ location_code: '42-L-20', boxes: 48 }, { location_code: '42-L-20', boxes: 48 }],
  count_nos: 'CNT-20261203-0002', counted_at: '2026-12-04T01:55:28Z',
};
// Not found on its row: back to "no location".
const missing = {
  deposit_line_id: 'l2', status: 'READY', tracking_code: 'FR261126023', product_name: 'Bacon',
  balance_boxes: 132, current_boxes: 132, target_boxes: 0, trimmed: false, kept_boxes: 0, kept: [],
  current: [{ location_code: '41-R-21', pallet_no: 10, boxes: 84 }, { location_code: '41-R-21', pallet_no: 11, boxes: 48 }], targets: [],
};
// Withdrawn since the count.
const trimmed = {
  deposit_line_id: 'l3', status: 'READY', tracking_code: 'FR261124001', balance_boxes: 15, current_boxes: 0, target_boxes: 15, trimmed: true,
  current: [], targets: [{ location_code: '41-R-21', boxes: 15 }], kept_boxes: 0, kept: [],
};
const same = { deposit_line_id: 'l4', status: 'SAME', tracking_code: 'FR261101001', current_boxes: 20, target_boxes: 20, current: [], targets: [] };
const changed = { deposit_line_id: 'l5', status: 'CHANGED', tracking_code: 'FR261205001', reason: 'มีการวาง/ย้าย/แก้พาเลทของ lot นี้หลังนับ — ระบบไม่ทับข้อมูลที่ใหม่กว่า', current: [], targets: [] };
const history = [{ id: 'a1', adjustment_no: 'SYNC-20261211-0001', reason: 'ตามผลนับ', created_at: '2026-12-11T07:00:00Z', created_by: 'admin', undone_at: null, applied: 3, skipped: 0, items: [] }];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.plan.mockResolvedValue({ data: { items: [moved, missing, trimmed, same, changed], history: [] }, error: null });
  mocks.apply.mockResolvedValue({ data: { adjustment: { id: 'a1', adjustment_no: 'SYNC-20261211-0001' }, applied: 3, skipped: 0, skipped_items: [] }, error: null });
  mocks.undo.mockResolvedValue({ data: { undone: true }, error: null });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

describe('sync helpers', () => {
  it('lists pallets, with the pallet number only when it exists', () => {
    expect(syncPalletText(moved.current)).toBe('41-R-28-11 ×96');
    expect(syncPalletText(moved.targets)).toBe('42-L-20 ×48, 42-L-20 ×48');
    expect(syncPalletText([])).toBe('-');
    expect(syncPalletText([{ location_code: '41-R-01', pallet_no: 1, boxes: null }])).toBe('41-R-01-01 ×?');
  });

  it('says what happens to the lot', () => {
    expect(describeSyncItem(moved)).toBe('จัดพาเลทใหม่ตามผลนับ');
    expect(describeSyncItem(missing)).toBe('นับไม่พบในแถวที่นับ — นำออกจากพาเลท · 132 กล่องไปที่ "ยังไม่ระบุ Location"');
    expect(describeSyncItem(trimmed)).toBe('ใช้ 15 กล่องจาก "ยังไม่ระบุ Location" · ตัดตามยอดเบิกหลังนับ');
    expect(describeSyncItem(same)).toBe('ตรงกับผลนับแล้ว');
    expect(describeSyncItem(changed)).toBe(changed.reason);
  });

  it('counts lots per status and how "no location" moves', () => {
    const s = summarizeSyncPlan([moved, missing, trimmed, same, changed]);
    expect(s.byStatus.READY.lots).toBe(3);
    expect(s.byStatus.SAME.lots).toBe(1);
    expect(s.byStatus.CHANGED.lots).toBe(1);
    expect(s.byStatus.MANUAL.lots).toBe(0);
    expect(s.toUnlocated).toBe(132);
    expect(s.fromUnlocated).toBe(15);
  });
});

describe('StockCountSyncLatestView', () => {
  it('shows the lots that will change, needs a reason, and applies every ready lot in one go', async () => {
    const onChanged = vi.fn();
    render(<StockCountSyncLatestView onBack={vi.fn()} onChanged={onChanged} />);
    const table = await screen.findByTestId('stock-count-sync-table');
    expect(within(table).getByText('FR261001012')).toBeInTheDocument();
    expect(within(table).queryByText('FR261101001')).toBeNull();

    fireEvent.click(screen.getByTestId('stock-count-sync-tile-SAME'));
    expect(within(table).getByText('FR261101001')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('stock-count-sync-open-confirm'));
    const confirm = screen.getByTestId('stock-count-sync-confirm');
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByTestId('stock-count-sync-reason'), { target: { value: 'ตามผลนับ' } });
    fireEvent.click(confirm);

    await waitFor(() => expect(mocks.apply).toHaveBeenCalledWith(['l1', 'l2', 'l3'], 'ตามผลนับ'));
    expect(await screen.findByTestId('stock-count-sync-result')).toHaveTextContent('ปรับแล้ว 3 lot (SYNC-20261211-0001)');
    expect(onChanged).toHaveBeenCalled();
    expect(mocks.plan).toHaveBeenCalledTimes(2);
  });

  it('undoes a run from the history', async () => {
    mocks.plan.mockResolvedValue({ data: { items: [], history }, error: null });
    render(<StockCountSyncLatestView onBack={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('stock-count-sync-undo'));
    await waitFor(() => expect(mocks.undo).toHaveBeenCalledWith('a1'));
    expect(screen.getByTestId('stock-count-sync-open-confirm')).toBeDisabled();
  });
});
