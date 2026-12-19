import { describe, expect, it, vi } from 'vitest';

// Regression coverage for the pallet-split occupancy model: a row's
// occupancy is now a COUNT of pallets in use (tgd_customer_deposit_line_locations)
// minus whatever's already been picked out (tgd_deposit_line_location_picked),
// not a binary tgd_stock_balances lookup. See the 20260912090000 migration and
// warehouseLayoutService.js's getSectionsWithOccupancy/getPalletDetailsAtLocation.

function chainableSelect(result) {
  const query = {
    select: () => query,
    eq: () => query,
    in: () => query,
    order: () => query,
    range: () => query,
    maybeSingle: () => Promise.resolve(result),
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return query;
}

describe('getSectionsWithOccupancy', () => {
  it('counts a location occupied via an unpicked pallet allocation', async () => {
    vi.resetModules();
    vi.doMock('../../src/services/supabaseClient.js', () => ({
      supabase: {
        rpc: async () => ({ data: null, error: { message: 'refused' } }),
        from: (table) => {
          if (table === 'tgd_zones') {
            return chainableSelect({
              data: [{
                id: 'zone-1', zone_code: '41', zone_name: 'ห้องเย็น 41', temperature_type: 'FROZEN', is_active: true,
                tgd_rooms: [{ id: 'room-1', tgd_locations: [{ id: 'loc-1', location_code: '41-L-01', capacity: 14 }] }],
              }],
              error: null,
            });
          }
          if (table === 'tgd_customer_deposit_line_locations') {
            return chainableSelect({ data: [{ id: 'alloc-1', location_id: 'loc-1', boxes: 5 }], error: null });
          }
          if (table === 'tgd_deposit_line_location_picked') {
            return chainableSelect({ data: [], error: null });
          }
          throw new Error(`Unexpected table: ${table}`);
        },
      },
    }));
    const { getSectionsWithOccupancy } = await import('../../src/services/warehouseLayoutService.js');

    const { data } = await getSectionsWithOccupancy();

    expect(data).toHaveLength(1);
    expect(data[0].used).toBe(1);
    expect(data[0].empty).toBe(13);
    expect(data[0].locations[0].isOccupied).toBe(true);
    expect(data[0].locations[0].usedCount).toBe(1);
  });

  it('does not count a pallet that has been fully picked out', async () => {
    vi.resetModules();
    vi.doMock('../../src/services/supabaseClient.js', () => ({
      supabase: {
        rpc: async () => ({ data: null, error: { message: 'refused' } }),
        from: (table) => {
          if (table === 'tgd_zones') {
            return chainableSelect({
              data: [{
                id: 'zone-1', zone_code: '41', zone_name: 'ห้องเย็น 41', temperature_type: 'FROZEN', is_active: true,
                tgd_rooms: [{ id: 'room-1', tgd_locations: [{ id: 'loc-1', location_code: '41-L-01', capacity: 14 }] }],
              }],
              error: null,
            });
          }
          if (table === 'tgd_customer_deposit_line_locations') {
            return chainableSelect({ data: [{ id: 'alloc-1', location_id: 'loc-1', boxes: 5 }], error: null });
          }
          if (table === 'tgd_deposit_line_location_picked') {
            return chainableSelect({ data: [{ allocation_id: 'alloc-1', picked_boxes: 5 }], error: null });
          }
          throw new Error(`Unexpected table: ${table}`);
        },
      },
    }));
    const { getSectionsWithOccupancy } = await import('../../src/services/warehouseLayoutService.js');

    const { data } = await getSectionsWithOccupancy();

    expect(data[0].used).toBe(0);
    expect(data[0].locations[0].isOccupied).toBe(false);
  });

  it('does not count a weight-only pallet that has been fully picked out', async () => {
    vi.resetModules();
    vi.doMock('../../src/services/supabaseClient.js', () => ({
      supabase: {
        rpc: async () => ({ data: null, error: { message: 'refused' } }),
        from: (table) => {
          if (table === 'tgd_zones') {
            return chainableSelect({
              data: [{
                id: 'zone-1', zone_code: '41', zone_name: 'Cold 41', temperature_type: 'FROZEN', is_active: true,
                tgd_rooms: [{ id: 'room-1', tgd_locations: [{ id: 'loc-1', location_code: '41-L-01', capacity: 14 }] }],
              }],
              error: null,
            });
          }
          if (table === 'tgd_customer_deposit_line_locations') {
            return chainableSelect({ data: [{ id: 'alloc-1', location_id: 'loc-1', boxes: null, weight: 100 }], error: null });
          }
          if (table === 'tgd_deposit_line_location_picked') {
            return chainableSelect({ data: [{ allocation_id: 'alloc-1', picked_boxes: null, picked_weight: 100 }], error: null });
          }
          throw new Error(`Unexpected table: ${table}`);
        },
      },
    }));
    const { getSectionsWithOccupancy } = await import('../../src/services/warehouseLayoutService.js');

    const { data } = await getSectionsWithOccupancy();

    expect(data[0].used).toBe(0);
    expect(data[0].locations[0].isOccupied).toBe(false);
  });

  it('counts two tracking codes sharing the same pallet number as ONE used slot, not two', async () => {
    vi.resetModules();
    vi.doMock('../../src/services/supabaseClient.js', () => ({
      supabase: {
        rpc: async () => ({ data: null, error: { message: 'refused' } }),
        from: (table) => {
          if (table === 'tgd_zones') {
            return chainableSelect({
              data: [{
                id: 'zone-1', zone_code: '41', zone_name: 'ห้องเย็น 41', temperature_type: 'FROZEN', is_active: true,
                tgd_rooms: [{ id: 'room-1', tgd_locations: [{ id: 'loc-1', location_code: '41-L-01', capacity: 14 }] }],
              }],
              error: null,
            });
          }
          if (table === 'tgd_customer_deposit_line_locations') {
            // A duplicate pallet assignment is now a non-blocking warning, not
            // a hard error (see tgd_add_deposit_line_location_allocation), so
            // two different tracking codes can genuinely share pallet_no 1.
            return chainableSelect({
              data: [
                { id: 'alloc-1', location_id: 'loc-1', pallet_no: 1, boxes: 5 },
                { id: 'alloc-2', location_id: 'loc-1', pallet_no: 1, boxes: 7 },
              ],
              error: null,
            });
          }
          if (table === 'tgd_deposit_line_location_picked') {
            return chainableSelect({ data: [], error: null });
          }
          throw new Error(`Unexpected table: ${table}`);
        },
      },
    }));
    const { getSectionsWithOccupancy } = await import('../../src/services/warehouseLayoutService.js');

    const { data } = await getSectionsWithOccupancy();

    expect(data[0].used).toBe(1);
    expect(data[0].locations[0].usedCount).toBe(1);
  });

  it('leaves a location empty when it has no allocations', async () => {
    vi.resetModules();
    vi.doMock('../../src/services/supabaseClient.js', () => ({
      supabase: {
        rpc: async () => ({ data: null, error: { message: 'refused' } }),
        from: (table) => {
          if (table === 'tgd_zones') {
            return chainableSelect({
              data: [{
                id: 'zone-1', zone_code: '41', zone_name: 'ห้องเย็น 41', temperature_type: 'FROZEN', is_active: true,
                tgd_rooms: [{ id: 'room-1', tgd_locations: [{ id: 'loc-1', location_code: '41-L-01', capacity: 14 }] }],
              }],
              error: null,
            });
          }
          return chainableSelect({ data: [], error: null });
        },
      },
    }));
    const { getSectionsWithOccupancy } = await import('../../src/services/warehouseLayoutService.js');

    const { data } = await getSectionsWithOccupancy();

    expect(data[0].used).toBe(0);
    expect(data[0].locations[0].isOccupied).toBe(false);
  });
});

describe('getPalletDetailsAtLocation', () => {
  it('returns per-pallet details joined to the deposit line, excluding fully-picked pallets', async () => {
    vi.resetModules();
    vi.doMock('../../src/services/supabaseClient.js', () => ({
      supabase: {
        rpc: async () => ({ data: null, error: { message: 'refused' } }),
        from: (table) => {
          if (table === 'tgd_locations') {
            return chainableSelect({ data: { capacity: 14 }, error: null });
          }
          if (table === 'tgd_customer_deposit_line_locations') {
            return chainableSelect({
              data: [
                {
                  id: 'alloc-1', pallet_no: 1, boxes: 5, weight: 50, line_id: 'line-1',
                  tgd_customer_deposit_request_lines: { tracking_code: 'TRK-1', product_name: 'Sample Product', customer_product_code: 'SAMPLE-001' },
                },
                {
                  id: 'alloc-2', pallet_no: 2, boxes: 3, weight: 30, line_id: 'line-2',
                  tgd_customer_deposit_request_lines: { tracking_code: 'TRK-2', product_name: 'Other Product', customer_product_code: 'OTHER-001' },
                },
              ],
              error: null,
            });
          }
          if (table === 'tgd_deposit_line_location_picked') {
            return chainableSelect({ data: [{ allocation_id: 'alloc-2', picked_boxes: 3 }], error: null });
          }
          throw new Error(`Unexpected table: ${table}`);
        },
      },
    }));
    const { getPalletDetailsAtLocation } = await import('../../src/services/warehouseLayoutService.js');

    const { data, error } = await getPalletDetailsAtLocation('loc-1');

    expect(error).toBeNull();
    expect(data.capacity).toBe(14);
    expect(data.pallets).toHaveLength(1);
    expect(data.pallets[0]).toMatchObject({
      palletNo: 1, boxes: 5, remainingBoxes: 5, trackingCode: 'TRK-1', productName: 'Sample Product',
    });
  });

  it('excludes weight-only pallets that have no remaining weight', async () => {
    vi.resetModules();
    vi.doMock('../../src/services/supabaseClient.js', () => ({
      supabase: {
        rpc: async () => ({ data: null, error: { message: 'refused' } }),
        from: (table) => {
          if (table === 'tgd_locations') {
            return chainableSelect({ data: { capacity: 14 }, error: null });
          }
          if (table === 'tgd_customer_deposit_line_locations') {
            return chainableSelect({
              data: [
                {
                  id: 'alloc-1', pallet_no: 1, boxes: null, weight: 100, line_id: 'line-1',
                  tgd_customer_deposit_request_lines: { tracking_code: 'TRK-1', product_name: 'Weight Product', customer_product_code: 'WGT-001' },
                },
                {
                  id: 'alloc-2', pallet_no: 2, boxes: null, weight: 30, line_id: 'line-2',
                  tgd_customer_deposit_request_lines: { tracking_code: 'TRK-2', product_name: 'Remaining Product', customer_product_code: 'REM-001' },
                },
              ],
              error: null,
            });
          }
          if (table === 'tgd_deposit_line_location_picked') {
            return chainableSelect({ data: [{ allocation_id: 'alloc-1', picked_boxes: null, picked_weight: 100 }], error: null });
          }
          throw new Error(`Unexpected table: ${table}`);
        },
      },
    }));
    const { getPalletDetailsAtLocation } = await import('../../src/services/warehouseLayoutService.js');

    const { data, error } = await getPalletDetailsAtLocation('loc-1');

    expect(error).toBeNull();
    expect(data.pallets).toHaveLength(1);
    expect(data.pallets[0]).toMatchObject({
      palletNo: 2,
      remainingWeight: 30,
      trackingCode: 'TRK-2',
    });
  });

  it('sums the boxes and kg still on each room\'s pallets after picks', async () => {
    vi.resetModules();
    vi.doMock('../../src/services/supabaseClient.js', () => ({
      supabase: {
        from: (table) => {
          if (table === 'tgd_zones') {
            return chainableSelect({
              data: [{
                id: 'zone-1', zone_code: '41', zone_name: 'ห้องเย็น 41', is_active: true,
                tgd_rooms: [{ id: 'room-1', tgd_locations: [
                  { id: 'loc-1', location_code: '41-L-01', capacity: 12 },
                  { id: 'loc-2', location_code: '41-L-02', capacity: 12 },
                ] }],
              }],
              error: null,
            });
          }
          if (table === 'tgd_customer_deposit_line_locations') {
            return chainableSelect({
              data: [
                { id: 'a1', location_id: 'loc-1', pallet_no: 1, boxes: 40, weight: 400.5 },
                { id: 'a2', location_id: 'loc-2', pallet_no: 1, boxes: 30, weight: 300 },
                { id: 'a3', location_id: 'loc-2', pallet_no: 2, boxes: 10, weight: 100 },
              ],
              error: null,
            });
          }
          if (table === 'tgd_deposit_line_location_picked') {
            return chainableSelect({
              data: [
                { allocation_id: 'a2', picked_boxes: 5, picked_weight: 50 },
                { allocation_id: 'a3', picked_boxes: 10, picked_weight: 100 },
              ],
              error: null,
            });
          }
          return chainableSelect({ data: [], error: null });
        },
      },
    }));
    const { getSectionsWithOccupancy } = await import('../../src/services/warehouseLayoutService.js');

    const { data } = await getSectionsWithOccupancy();

    expect(data[0].boxes).toBe(40 + 25);
    expect(data[0].weight).toBe(650.5);
    expect(data[0].used).toBe(2);
  });
});

describe('remainingAllocationQuantity', () => {
  it('uses the stored pallet weight when there is one', async () => {
    const { remainingAllocationQuantity } = await import('../../src/services/warehouseLayoutService.js');
    expect(remainingAllocationQuantity({ boxes: 50, weight: 500 }, { boxes: 10, weight: 100 }, { weight_per_box: 9 }))
      .toEqual({ boxes: 40, weight: 400, weightEstimated: false });
  });

  it('derives kg from boxes × the lot\'s kg per box when the pallet has no weight', async () => {
    const { remainingAllocationQuantity } = await import('../../src/services/warehouseLayoutService.js');
    expect(remainingAllocationQuantity({ boxes: 50, weight: null }, { boxes: 15, weight: 0 }, { weight_per_box: 10 }))
      .toEqual({ boxes: 35, weight: 350, weightEstimated: true });
    // No weight_per_box: fall back to received weight / boxes.
    expect(remainingAllocationQuantity({ boxes: 26, weight: null }, undefined, { actual_boxes: 100, actual_weight: 600 }))
      .toEqual({ boxes: 26, weight: 156, weightEstimated: true });
  });

  it('leaves kg unknown when nothing says how heavy a box is', async () => {
    const { remainingAllocationQuantity } = await import('../../src/services/warehouseLayoutService.js');
    expect(remainingAllocationQuantity({ boxes: 5, weight: null }, undefined, null))
      .toEqual({ boxes: 5, weight: null, weightEstimated: false });
  });
});

