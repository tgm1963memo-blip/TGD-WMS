import { describe, it, expect } from 'vitest';
import { computeLotRemainingAfterWithdrawal } from './withdrawalLotRemaining.js';
import { buildCustomerWithdrawalDocumentRows } from './customerWithdrawalLineExcelUtils.js';

function line(key, boxes, weight, base) {
  return {
    lot_balance_key: key, tracking_code: key, requested_boxes: boxes, requested_weight: weight,
    lot_remaining_boxes: base.boxes, lot_remaining_weight: base.weight,
  };
}

// CWR-20261214-0001: two batches each drawn on in two rows.
const A = { boxes: 103, weight: 1236 };
const B = { boxes: 279, weight: 3348 };
const lines = [line('A', 23, 276, A), line('B', 30, 360, B), line('A', 23, 276, A), line('B', 42, 504, B)];
const expected = [
  { boxes: 80, weight: 960 },
  { boxes: 249, weight: 2988 },
  { boxes: 57, weight: 684 },
  { boxes: 207, weight: 2484 },
];

describe('computeLotRemainingAfterWithdrawal', () => {
  it('nets earlier rows on the same batch cumulatively', () => {
    expect(computeLotRemainingAfterWithdrawal(lines)).toEqual(expected);
  });

  it('prefers picked over requested, and zeroes weight once boxes run out', () => {
    expect(computeLotRemainingAfterWithdrawal([
      { ...line('A', 64, 640, { boxes: 58, weight: 600 }), picked_boxes: 58, picked_weight: 590 },
    ])).toEqual([{ boxes: 0, weight: 0 }]);
  });

  it('keeps unresolved batches as null and never shares a balance between them', () => {
    expect(computeLotRemainingAfterWithdrawal([
      { requested_boxes: 5, lot_remaining_boxes: null, lot_remaining_weight: null },
      { requested_boxes: 5, requested_weight: 50, lot_remaining_boxes: 10, lot_remaining_weight: 100 },
      { requested_boxes: 5, requested_weight: 50, lot_remaining_boxes: 10, lot_remaining_weight: 100 },
    ])).toEqual([{ boxes: null, weight: null }, { boxes: 5, weight: 50 }, { boxes: 5, weight: 50 }]);
  });
});

describe('withdrawal document Excel export', () => {
  it('shows the same after-this-document balance as the print', () => {
    const { rows } = buildCustomerWithdrawalDocumentRows({ withdrawal_no: 'X' }, lines);
    const lineRows = rows.filter((r) => typeof r[0] === 'number');
    expect(lineRows.map((r) => [r[10], r[11]])).toEqual(expected.map((e) => [e.boxes, e.weight]));
  });
});
