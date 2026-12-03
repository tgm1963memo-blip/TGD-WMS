import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ plan: vi.fn(), apply: vi.fn(), undo: vi.fn() }));
vi.mock('../../src/services/locationCountService.js', async (importOriginal) => ({
  ...await importOriginal(),
  getLocationCountAdjustPlan: mocks.plan,
  applyLocationCountAdjustments: mocks.apply,
  undoLocationCountAdjustment: mocks.undo,
}));
import {
  StockCountAdjustView,
  adjustLocationLabel,
  describeAdjustItem,
  summarizeAdjustSelection,
} from '../../src/features/inventory/StockCountAdjustView.jsx';

const session = { id: 's1', count_no: 'CNT-20261203-0002', status: 'SUBMITTED' };
const short = { key: 'k1', action: 'SET_QTY', result: 'SHORT', status: 'READY', deposit_line_id: 'l1', tracking_code: 'XX990000001', product_name: 'Egg yolk', from_location_code: '31-L-12', from_pallet_no: 1, expected_boxes: 100, counted_boxes: 98, target_boxes: 98, delta_boxes: -2 };
const place = { key: 'k2', action: 'PLACE', result: 'UNEXPECTED', status: 'READY', deposit_line_id: 'l2', tracking_code: 'XX990000002', product_name: 'Bacon', to_location_code: '31-L-17', expected_boxes: 0, counted_boxes: 40, target_boxes: 40, delta_boxes: 40 };
const over = { key: 'k3', action: 'PLACE', result: 'UNEXPECTED', status: 'MANUAL', deposit_line_id: 'l3', tracking_code: 'XX990000003', to_location_code: '31-L-18', expected_boxes: 0, counted_boxes: 100, target_boxes: 100, delta_boxes: 100, reason: 'นับได้เกินยอดคงเหลือที่ยังไม่มี Location ของ lot นี้ (มี 68 กล่อง)' };
const unknown = { key: 'k4', action: 'MANUAL', result: 'UNEXPECTED', status: 'MANUAL', deposit_line_id: null, to_location_code: '31-L-16', counted_boxes: 10, reason: 'ไม่อยู่ในระบบ — ไม่รู้ว่าเป็นของ lot ไหน ต้องตรวจสอบเอง' };
const history = [{ id: 'a1', adjustment_no: 'ADJ-20261203-0001', reason: 'monthly', created_at: '2026-12-03T07:20:00Z', created_by: 'admin', undone_at: null, items: [{ count_line_id: 'k0', action: 'REMOVE', status: 'APPLIED', tracking_code: 'XX990000009', from_location_code: '31-L-13', from_pallet_no: 2, before_boxes: 20, after_boxes: 0 }] }];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.plan.mockResolvedValue({ data: { session_status: 'SUBMITTED', items: [short, place, over, unknown], history: [] }, error: null });
  mocks.apply.mockResolvedValue({ data: { adjustment: { id: 'a2', adjustment_no: 'ADJ-20261203-0002' }, applied: 2, skipped: 0, skipped_items: [] }, error: null });
  mocks.undo.mockResolvedValue({ data: { undone: true }, error: null });
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

describe('adjust helpers', () => {
  it('says what will happen to each pallet', () => {
    expect(describeAdjustItem(short)).toBe('แก้จำนวนบนพาเลท 100 → 98 · อีก 2 กล่องไปที่ "ยังไม่ระบุ Location"');
    expect(describeAdjustItem(place)).toBe('วางพาเลทใหม่ที่ 31-L-17 · 40 กล่อง (จาก "ยังไม่ระบุ Location")');
    expect(describeAdjustItem({ action: 'MOVE', to_location_code: '31-L-12', expected_boxes: 160, target_boxes: 160, delta_boxes: 0 })).toBe('ย้ายพาเลทไป 31-L-12');
    expect(describeAdjustItem({ action: 'REMOVE', expected_boxes: 20, delta_boxes: -20 })).toBe('นำพาเลทออก · อีก 20 กล่องไปที่ "ยังไม่ระบุ Location"');
  });

  it('labels where the item is', () => {
    expect(adjustLocationLabel(short)).toBe('31-L-12-01');
    expect(adjustLocationLabel(place)).toBe('31-L-17');
    expect(adjustLocationLabel({ ...place, result: 'MATCH' })).toBe('ยังไม่ระบุ Location');
  });

  it('totals what goes back to and comes out of "no location"', () => {
    const s = summarizeAdjustSelection([short, place]);
    expect(s.giveBack).toBe(2);
    expect(s.take).toBe(40);
    expect(s.byAction.SET_QTY).toEqual({ count: 1, boxes: -2 });
    expect(s.byAction.PLACE).toEqual({ count: 1, boxes: 40 });
  });
});

describe('StockCountAdjustView', () => {
  it('preselects what can be adjusted, needs a reason, and applies the chosen items', async () => {
    const onChanged = vi.fn();
    render(<StockCountAdjustView session={session} onBack={vi.fn()} onChanged={onChanged} />);
    const table = await screen.findByTestId('stock-count-adjust-table');
    // Items the system won't do are shown but can't be picked.
    expect(within(table).getByLabelText('เลือก XX990000003')).toBeDisabled();
    expect(within(table).getByText(/มี 68 กล่อง/)).toBeInTheDocument();
    expect(within(table).getByText(/ไม่รู้ว่าเป็นของ lot ไหน/)).toBeInTheDocument();
    expect(screen.getByTestId('stock-count-adjust-open-confirm')).toHaveTextContent('ปรับยอด 2 รายการ');

    fireEvent.click(within(table).getByLabelText('เลือก XX990000002'));
    expect(screen.getByTestId('stock-count-adjust-open-confirm')).toHaveTextContent('ปรับยอด 1 รายการ');
    fireEvent.click(within(table).getByLabelText('เลือก XX990000002'));

    fireEvent.click(screen.getByTestId('stock-count-adjust-open-confirm'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/เพิ่ม 2 กล่อง/)).toBeInTheDocument();
    expect(within(dialog).getByTestId('stock-count-adjust-confirm')).toBeDisabled();
    fireEvent.change(within(dialog).getByTestId('stock-count-adjust-reason'), { target: { value: 'ปรับตามผลนับ' } });
    fireEvent.click(within(dialog).getByTestId('stock-count-adjust-confirm'));

    await waitFor(() => expect(mocks.apply).toHaveBeenCalledWith('s1', ['k1', 'k2'], 'ปรับตามผลนับ', { markReviewed: true }));
    expect(await screen.findByTestId('stock-count-adjust-result')).toHaveTextContent('ปรับยอดแล้ว 2 รายการ (ADJ-20261203-0002)');
    expect(onChanged).toHaveBeenCalled();
    expect(mocks.plan).toHaveBeenCalledTimes(2);
  });

  it('offers "mark reviewed" only for a submitted count', async () => {
    mocks.plan.mockResolvedValue({ data: { session_status: 'OPEN', items: [short], history: [] }, error: null });
    render(<StockCountAdjustView session={{ ...session, status: 'OPEN' }} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('stock-count-adjust-open-confirm'));
    expect(screen.queryByTestId('stock-count-adjust-mark-reviewed')).toBeNull();
    fireEvent.change(screen.getByTestId('stock-count-adjust-reason'), { target: { value: 'x' } });
    fireEvent.click(screen.getByTestId('stock-count-adjust-confirm'));
    await waitFor(() => expect(mocks.apply).toHaveBeenCalledWith('s1', ['k1'], 'x', { markReviewed: false }));
  });

  it('shows the history and undoes an adjustment', async () => {
    mocks.plan.mockResolvedValue({ data: { session_status: 'REVIEWED', items: [{ ...short, status: 'DONE' }], history }, error: null });
    render(<StockCountAdjustView session={session} onBack={vi.fn()} />);
    const entry = await screen.findByTestId('stock-count-adjust-history-item');
    expect(entry).toHaveTextContent('ADJ-20261203-0001');
    expect(entry).toHaveTextContent('นำออก 1');
    expect(screen.getByText('ปรับแล้ว')).toBeInTheDocument();
    expect(screen.getByTestId('stock-count-adjust-open-confirm')).toBeDisabled();

    fireEvent.click(within(entry).getByRole('button', { name: 'ดูรายละเอียด' }));
    expect(entry).toHaveTextContent('31-L-13-02');
    fireEvent.click(within(entry).getByTestId('stock-count-adjust-undo'));
    await waitFor(() => expect(mocks.undo).toHaveBeenCalledWith('a1'));
  });

  it('shows why an undo was refused', async () => {
    mocks.plan.mockResolvedValue({ data: { session_status: 'REVIEWED', items: [], history }, error: null });
    mocks.undo.mockResolvedValue({ data: null, error: { message: 'ย้อนไม่ได้: พาเลท 31-L-13-02 ถูกแก้ไขหรือเบิกหลังปรับ' } });
    render(<StockCountAdjustView session={session} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('stock-count-adjust-undo'));
    expect(await screen.findByRole('alert')).toHaveTextContent('ถูกแก้ไขหรือเบิกหลังปรับ');
  });
});
