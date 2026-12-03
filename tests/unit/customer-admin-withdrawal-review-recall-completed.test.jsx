import { MemoryRouter } from 'react-router-dom';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

// The "ถอยสถานะ" button pulls a COMPLETED withdrawal back to
// WAREHOUSE_PICKING via tgd_admin_recall_completed_withdrawal_request
// (previously only possible directly in the DB, e.g. CWR-20261130-0006).

vi.mock('../../src/features/auth/UserRoleProvider.jsx', () => ({
  useUserRole: () => ({ role: 'admin', ready: true }),
}));

vi.mock('../../src/services/documentBrandingService.js', () => ({
  getDocumentBrandingConfig: () => ({}),
}));

vi.mock('../../src/services/customerDocumentTimelineService.js', () => ({
  listCustomerDocumentTimelineEvents: vi.fn().mockResolvedValue({ data: [], error: null }),
}));

const LINES = [{
  id: 'line-1', line_no: 1, customer_product_code: 'P1', product_name: 'Product 1',
  requested_boxes: 10, requested_weight: 100, picked_boxes: 10, picked_weight: 100,
}];

function mockService(status, recall) {
  vi.doMock('../../src/services/customerWithdrawalRequestService.js', () => ({
    listCustomerWithdrawalRequests: vi.fn().mockResolvedValue({
      data: [{
        id: 'wr-1', withdrawal_no: 'CWR-20261130-0006', customer_id: 'cust-1',
        status, created_at: '2026-11-30T00:00:00Z',
        requested_dispatch_date: '2026-12-01', customer: { customer_name: 'Test Co' },
      }],
      error: null,
    }),
    listCustomerWithdrawalRequestLines: vi.fn().mockResolvedValue({ data: LINES, error: null }),
    reviewCustomerWithdrawalRequest: vi.fn(),
    cancelCustomerWithdrawalRequest: vi.fn(),
    adminRecallWithdrawalToSubmitted: vi.fn(),
    adminRecallCompletedWithdrawal: recall,
    enqueueCustomerWithdrawalNotification: vi.fn(),
    recordWithdrawalLinePick: vi.fn(),
    updateWithdrawalLineAdminNote: vi.fn(),
    updateWithdrawalLineSource: vi.fn(),
    addAdminWithdrawalRequestLine: vi.fn(),
    listWithdrawalR3PermitItems: vi.fn().mockResolvedValue({ data: [], error: null }),
    replaceWithdrawalR3PermitItems: vi.fn(),
  }));
}

async function openDetail() {
  const { CustomerAdminWithdrawalReviewPage } = await import('../../src/features/customer/CustomerAdminWithdrawalReviewPage.jsx');
  render(<MemoryRouter><CustomerAdminWithdrawalReviewPage /></MemoryRouter>);
  fireEvent.click(await screen.findByTestId('admin-withdrawal-review-select-wr-1'));
}

describe('CustomerAdminWithdrawalReviewPage recall completed withdrawal', () => {
  it('recalls a COMPLETED withdrawal back to picking with the comment', async () => {
    vi.resetModules();
    const recall = vi.fn().mockResolvedValue({ data: { status: 'WAREHOUSE_PICKING' }, error: null });
    mockService('COMPLETED', recall);
    await openDetail();

    fireEvent.click(await screen.findByTestId('btn-recall-completed-withdrawal'));
    fireEvent.change(await screen.findByPlaceholderText('ระบุสาเหตุที่ถอยสถานะ...'), { target: { value: 'แก้ lot' } });
    fireEvent.click(screen.getByTestId('btn-confirm-recall-completed'));

    await waitFor(() => expect(recall).toHaveBeenCalledWith('wr-1', 'แก้ lot'));
    await waitFor(() => expect(screen.queryByTestId('btn-recall-completed-withdrawal')).toBeNull());
  });

  it('does not show the button before the withdrawal is completed', async () => {
    vi.resetModules();
    mockService('WAREHOUSE_PICKING', vi.fn());
    await openDetail();

    await screen.findByTestId('btn-confirm-withdrawal');
    expect(screen.queryByTestId('btn-recall-completed-withdrawal')).toBeNull();
  });
});
