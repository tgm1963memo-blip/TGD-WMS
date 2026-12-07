import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ suggest: vi.fn(), correct: vi.fn() }));
vi.mock('../../src/services/locationCountService.js', async (importOriginal) => ({
  ...await importOriginal(),
  suggestLocationCountTracking: mocks.suggest,
  correctLocationCountLine: mocks.correct,
}));
import { StockCountCorrectLineSheet } from '../../src/features/inventory/StockCountCorrectLineSheet.jsx';
import { canCorrectLocationCountLine } from '../../src/services/locationCountService.js';

const typo = { id: 'u1', location_id: 'locB', location_code: '41-R-00', tracking_code: 'FR26117001', deposit_line_id: null, counted_boxes: 32, counted_weight: 0, note: '16/16', result: 'UNEXPECTED' };
const right = { deposit_line_id: 'd1', tracking_code: 'FR261117001', exact: false, product_name: 'เศษชายสามชั้น', lot_no: 'Lot321/38', customer_name: 'TGM', received_boxes: 534, located_boxes: 0, weight_per_box: 15 };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.suggest.mockImplementation(async (code) => ({ data: code === 'FR261117001' ? [{ ...right, exact: true }] : [right], error: null }));
  mocks.correct.mockResolvedValue({ data: { line: { ...typo, tracking_code: 'FR261117001', deposit_line_id: 'd1' }, matched: true, lot_on_this_location: false }, error: null });
});

describe('StockCountCorrectLineSheet', () => {
  it('offers lots one typo away, then saves the picked code with a reason', async () => {
    const onSaved = vi.fn();
    render(<StockCountCorrectLineSheet line={typo} onClose={vi.fn()} onSaved={onSaved} />);

    expect(await screen.findByTestId('correct-line-no-match')).toBeInTheDocument();
    fireEvent.click(await screen.findByTestId('correct-suggestion-FR261117001'));
    expect(screen.getByTestId('correct-line-code')).toHaveValue('FR261117001');
    expect(await screen.findByTestId('correct-line-match')).toHaveTextContent('เศษชายสามชั้น');

    // No reason yet: cannot save.
    expect(screen.getByTestId('correct-line-save')).toBeDisabled();
    fireEvent.change(screen.getByTestId('correct-line-reason'), { target: { value: 'พิมพ์ตก 1 ตัว' } });
    fireEvent.click(screen.getByTestId('correct-line-save'));

    await waitFor(() => expect(mocks.correct).toHaveBeenCalledWith('u1', expect.objectContaining({
      trackingCode: 'FR261117001', boxes: '32', weight: '', note: '16/16', reason: 'พิมพ์ตก 1 ตัว', productName: null,
    })));
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ matched: true }));
  });

  it('shows the server refusal (e.g. already adjusted)', async () => {
    mocks.correct.mockResolvedValue({ data: null, error: { message: 'รายการนี้ถูกปรับยอดไปแล้ว ยกเลิกการปรับยอดนั้นก่อนจึงจะแก้ได้' } });
    render(<StockCountCorrectLineSheet line={{ ...typo, tracking_code: 'FR261117001' }} onClose={vi.fn()} onSaved={vi.fn()} />);
    await screen.findByTestId('correct-line-match');
    fireEvent.change(screen.getByTestId('correct-line-reason'), { target: { value: 'x' } });
    fireEvent.click(screen.getByTestId('correct-line-save'));
    expect(await screen.findByRole('alert')).toHaveTextContent('ถูกปรับยอดไปแล้ว');
  });

  it('lets only reviewers correct, and only pallets the system did not expect on the row', () => {
    expect(canCorrectLocationCountLine('warehouse_manager', typo)).toBe(true);
    expect(canCorrectLocationCountLine('warehouse_staff', typo)).toBe(false);
    expect(canCorrectLocationCountLine('admin', { ...typo, result: 'SHORT', allocation_id: 'a1' })).toBe(false);
    expect(canCorrectLocationCountLine('admin', { ...typo, location_id: null })).toBe(false);
  });
});
