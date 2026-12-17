import { describe, expect, it, vi } from 'vitest';

// Storage ends on the withdrawal's real COMPLETED (dispatch-confirmed) date --
// the same date the Movement Ledger's DISPATCH row uses -- not on picked_at
// (the pick scan, often the day before). Confirmed real gap: TGM Nov 2026,
// tracking FR261110009 (received 2026-11-10, 2,030 kg, dispatched 2026-11-25,
// i.e. day 16 = first day of cycle 2) was billed 1 cycle instead of 2 because
// it was picked on 2026-11-24.

const CUSTOMER_ID = 'cust-tgm';

const STORAGE_RATE = {
  id: 'rate-storage', customer_id: CUSTOMER_ID, customer_product_id: null,
  service_type: 'STORAGE', rate: 0.42, unit_basis: 'PER_KG', currency: 'THB',
  note: null, is_active: true, period_days: 15,
  temperature_type: null, max_quantity: null, created_at: '2026-01-01T00:00:00Z',
};

function applyFilters(rows, filters) {
  return rows.filter((row) =>
    filters.every(({ type, col, val, vals }) => {
      const actual = row[col];
      if (type === 'eq') return actual === val;
      if (type === 'neq') return actual !== val;
      if (type === 'in') return vals.includes(actual);
      return true;
    })
  );
}

function makeSupabaseMock(db) {
  const from = vi.fn((table) => {
    const filters = [];
    const builder = {
      select: () => builder,
      eq: (col, val) => { filters.push({ type: 'eq', col, val }); return builder; },
      neq: (col, val) => { filters.push({ type: 'neq', col, val }); return builder; },
      in: (col, vals) => { filters.push({ type: 'in', col, vals }); return builder; },
      or: () => builder,
      order: () => builder,
      then: (resolve, reject) => {
        const rows = applyFilters(db[table] ?? [], filters);
        return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      },
    };
    return builder;
  });
  return { from, rpc: vi.fn() };
}

function makeDb({ completedEventAt = '2026-11-25T03:00:00Z' } = {}) {
  const timeline = [{
    document_id: 'dep-1', document_type: 'CUSTOMER_DEPOSIT_REQUEST',
    from_status: 'SUBMITTED', to_status: 'RECEIVED_CONFIRMED', created_at: '2026-11-10T03:00:00Z',
  }];
  if (completedEventAt) {
    timeline.push({
      document_id: 'wd-1', document_type: 'CUSTOMER_WITHDRAWAL_REQUEST',
      from_status: 'DISPATCHING', to_status: 'COMPLETED', created_at: completedEventAt,
    });
  }
  return {
    tgd_customer_deposit_requests: [{
      id: 'dep-1', request_no: 'CDR-1', customer_id: CUSTOMER_ID, status: 'RECEIVED_CONFIRMED',
      expected_arrival_date: '2026-11-10', last_action_at: null, requires_r3_document: false,
      receiving_started_at: null, receiving_finished_at: null,
      tgd_customer_deposit_request_lines: [{
        id: 'line-1', customer_product_code: '10440-17', temperature_type: 'FROZEN',
        tracking_code: 'FR261110009', lot_no: '307',
        actual_boxes: 203, actual_weight: 2030, expected_boxes: 203, expected_weight: 2030,
      }],
    }],
    tgd_customer_withdrawal_requests: [{
      id: 'wd-1', withdrawal_no: 'CWR-1', customer_id: CUSTOMER_ID, status: 'COMPLETED',
      requested_dispatch_date: '2026-11-23', requires_r3_document: false,
      tgd_customer_withdrawal_request_lines: [{
        id: 'wl-1', source_customer_deposit_request_line_id: 'line-1', tracking_code: 'FR261110009',
        customer_product_code: '10440-17', picked_boxes: 203, picked_weight: 2030,
        picked_at: '2026-11-24T10:00:00Z', requires_thaw: false,
      }],
    }],
    tgd_customer_document_timeline_events: timeline,
    tgd_customer_deposit_request_services: [],
    tgd_customer_withdrawal_request_services: [],
    tgd_customer_product_service_rates: [STORAGE_RATE],
    tgd_customer_products: [],
  };
}

async function loadService(db) {
  vi.resetModules();
  vi.doMock('../../src/services/supabaseClient.js', () => ({ supabase: makeSupabaseMock(db) }));
  return import('../../src/services/billingRateEngineService.js');
}

describe('buildWithdrawalEventsByLine — storage end date priority', () => {
  const depositLines = [{ id: 'line-1', tracking_code: 'TC1' }];
  const line = (extra) => ({
    id: 'wl-1', source_customer_deposit_request_line_id: 'line-1', picked_weight: 100, ...extra,
  });

  it('prefers the COMPLETED date over picked_at', async () => {
    const { buildWithdrawalEventsByLine } = await loadService(makeDb());
    const events = buildWithdrawalEventsByLine(depositLines, [line({
      picked_at: '2026-11-24T10:00:00Z', dispatch_completed_date: '2026-11-25', dispatch_fallback_date: '2026-11-23',
    })]);
    expect(events.get('line-1')).toEqual([{ weight: 100, date: '2026-11-25' }]);
  });

  it('falls back to picked_at, then requested_dispatch_date, when no COMPLETED event exists', async () => {
    const { buildWithdrawalEventsByLine } = await loadService(makeDb());
    expect(buildWithdrawalEventsByLine(depositLines, [line({
      picked_at: '2026-11-24T10:00:00Z', dispatch_completed_date: null, dispatch_fallback_date: '2026-11-23',
    })]).get('line-1')[0].date).toBe('2026-11-24');
    expect(buildWithdrawalEventsByLine(depositLines, [line({
      picked_at: null, dispatch_completed_date: null, dispatch_fallback_date: '2026-11-23',
    })]).get('line-1')[0].date).toBe('2026-11-23');
    expect(buildWithdrawalEventsByLine(depositLines, [line({})]).get('line-1')[0].date).toBeNull();
  });
});

describe('getBillingPeriodPreview — storage ends on the COMPLETED date', () => {
  it('bills cycle 2 when dispatch is confirmed on its first day even though picking was the day before', async () => {
    const { getBillingPeriodPreview } = await loadService(makeDb());
    const { data, error } = await getBillingPeriodPreview({
      customerId: CUSTOMER_ID, periodStart: '2026-11-01', periodEnd: '2026-11-30',
    });
    expect(error).toBeFalsy();
    expect(data.storageLines.map((l) => l.periodStart)).toEqual(['2026-11-10', '2026-11-25']);
    const total = data.storageLines.reduce((sum, l) => sum + l.amount, 0);
    expect(total).toBeCloseTo(1705.2, 2); // matches TGM_Billing_FG_11.69.xlsx
  });

  it('uses picked_at when the withdrawal has no COMPLETED event', async () => {
    const { getBillingPeriodPreview } = await loadService(makeDb({ completedEventAt: null }));
    const { data } = await getBillingPeriodPreview({
      customerId: CUSTOMER_ID, periodStart: '2026-11-01', periodEnd: '2026-11-30',
    });
    expect(data.storageLines.map((l) => l.periodStart)).toEqual(['2026-11-10']);
  });
});
