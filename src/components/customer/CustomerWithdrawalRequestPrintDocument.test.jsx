import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('../../hooks/useTransportInfo.js', () => ({ useTransportInfo: () => ({}) }));

const { CustomerWithdrawalRequestPrintDocument } = await import('./CustomerWithdrawalRequestPrintDocument.jsx');

// The "คงเหลือในล็อต" cell is the second-to-last column of each body row.
function remainingCells(container) {
  return [...container.querySelectorAll('tbody tr')]
    .map((tr) => tr.querySelectorAll('td'))
    .filter((tds) => tds.length > 10)
    .map((tds) => tds[tds.length - 2].textContent);
}

function line(id, key, boxes, weight, base) {
  return {
    id, lot_balance_key: key, tracking_code: key, requested_boxes: boxes, requested_weight: weight,
    picked_boxes: boxes, picked_weight: weight,
    lot_remaining_boxes: base.boxes, lot_remaining_weight: base.weight,
  };
}

// CWR-20261214-0001: two batches each drawn on in two rows.
const A = { boxes: 103, weight: 1236 }; // FR261001012
const B = { boxes: 279, weight: 3348 }; // FR261130033
const lines = [
  line('1', 'A', 23, 276, A),
  line('2', 'B', 30, 360, B),
  line('3', 'A', 23, 276, A),
  line('4', 'B', 42, 504, B),
];

describe('CustomerWithdrawalRequestPrintDocument remaining-in-lot', () => {
  for (const status of ['WAREHOUSE_PICKING', 'COMPLETED']) {
    it(`nets earlier rows on the same batch cumulatively (${status})`, () => {
      const { container } = render(
        <CustomerWithdrawalRequestPrintDocument header={{ status, withdrawal_no: 'X' }} lines={lines} />
      );
      expect(remainingCells(container)).toEqual([
        '80960.00 kg.',
        '2492,988.00 kg.',
        '57684.00 kg.',
        '2072,484.00 kg.',
      ]);
    });
  }
});
