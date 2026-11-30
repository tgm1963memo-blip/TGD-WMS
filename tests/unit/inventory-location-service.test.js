import { describe, expect, it, vi } from 'vitest';

const VIEW = 'tgd_deposit_line_location_picked';

async function service({ viewFailures = 0 } = {}) {
  vi.resetModules();
  const allocations = Array.from({ length: 1001 }, (_, index) => ({
    id: `a${index}`, line_id: 'line', location_id: 'location', pallet_no: index + 1,
    boxes: index === 0 ? 1100 : 10, weight: 100, tgd_locations: { location_code: '42-L-28' },
  }));
  allocations.push({ id: 'empty', line_id: 'line', location_id: 'location2', pallet_no: 1, boxes: 1, weight: 1, tgd_locations: { location_code: '41-L-01' } });
  // A lot withdrawn 60 of 100 with no pallet pick recorded (the normal
  // withdrawal flow): only the view knows those 60 left pallet 1.
  allocations.push({ id: 'b1', line_id: 'lineB', location_id: 'location3', pallet_no: 1, boxes: 100, weight: 500, tgd_locations: { location_code: '42-L-18' } });
  allocations.push({ id: 'b2', line_id: 'lineB', location_id: 'location3', pallet_no: 2, boxes: 100, weight: 500, tgd_locations: { location_code: '42-L-18' } });
  const viewRows = allocations.map(a => ({
    allocation_id: a.id, line_id: a.line_id,
    picked_boxes: { a0: 1001, empty: 1, b1: 60 }[a.id] ?? 0,
    picked_weight: { a0: 10.01, empty: 1, b1: 300 }[a.id] ?? 0,
  }));
  const tables = [];
  let failuresLeft = viewFailures;
  vi.doMock('../../src/services/supabaseClient.js', () => ({ supabase: {
    from(table) {
      tables.push(table);
      let rows = table === 'tgd_customer_deposit_line_locations' ? allocations : table === VIEW ? viewRows : [];
      const query = {
        select: () => query, order: () => query, eq: () => query,
        in: (field, ids) => { expect(ids.length).toBeLessThanOrEqual(150); rows = rows.filter(row => ids.includes(row[field])); return query; },
        single: () => Promise.resolve({ data: { actual_boxes: 12000, actual_weight: 200000 }, error: null }),
        range: (from, to) => {
          if (table === VIEW && failuresLeft > 0) { failuresLeft -= 1; return Promise.resolve({ error: new Error('Picks unavailable'), data: null }); }
          return Promise.resolve({ data: rows.slice(from, to + 1), error: null });
        },
      };
      return query;
    },
  } }));
  const api = await import('../../src/services/inventoryLocationService.js');
  return { api, tables };
}

describe('inventory location data', () => {
  it('paginates allocations and picks and hides fully picked pallets', async () => {
    const { api } = await service();
    const result = await api.listInventoryLocations(['line', 'unassigned']);
    expect(result.error).toBeNull();
    expect(result.data.get('line')).toHaveLength(1002);
    expect(result.data.get('unassigned')).toEqual([]);
    expect(result.data.get('line')[0].remainingBoxes).toBe(99);
    expect(result.data.get('line').at(-1).active).toBe(false);
    expect(api.inventoryLocationLabel(result.data.get('line'))).toContain('42-L-28-1001');
    expect(api.inventoryLocationLabel(result.data.get('line'))).not.toContain('41-L-01');
    expect(api.inventoryLocationLabel([])).toBe('');
  });
  it('deducts withdrawals that recorded no pallet pick, read from the effective-picks view', async () => {
    const { api, tables } = await service();
    const result = await api.listInventoryLocations(['lineB']);
    const [p1, p2] = result.data.get('lineB');
    expect(p1).toMatchObject({ remainingBoxes: 40, remainingWeight: 200, active: true });
    expect(p2).toMatchObject({ remainingBoxes: 100, remainingWeight: 500, active: true });
    expect(tables).toContain('tgd_deposit_line_location_picked');
    expect(tables).not.toContain('tgd_customer_withdrawal_line_pallet_picks');
  });
  it('calculates unallocated quantity from raw receipt minus all allocations, including depleted ones', async () => {
    const { api } = await service();
    const result = await api.getInventoryLocationEditor('line');
    expect(result.data.unallocatedBoxes).toBe(899);
    expect(result.data.unallocatedWeight).toBe(99899);
  });
  it('retries the view once before giving up', async () => {
    const { api } = await service({ viewFailures: 1 });
    const result = await api.listInventoryLocations(['lineB']);
    expect(result.error).toBeNull();
    expect(result.data.get('lineB')[0].remainingBoxes).toBe(40);
  });
  it('does not interpret unreadable pick history as empty history', async () => {
    const { api, tables } = await service({ viewFailures: 2 });
    const result = await api.listInventoryLocations(['line']);
    expect(result.data).toBeNull();
    expect(result.error.message).toBe('Picks unavailable');
    expect(tables).not.toContain('tgd_customer_withdrawal_line_pallet_picks');
  });
  it('limits edits to the three selected roles, excluding accounting and warehouse staff', async () => {
    const { api } = await service();
    for (const role of ['admin', 'warehouse_admin', 'warehouse_manager']) expect(api.canManageInventoryLocation(role)).toBe(true);
    for (const role of ['viewer', 'accounting', 'warehouse_staff', 'customer_admin', null]) expect(api.canManageInventoryLocation(role)).toBe(false);
  });
});
