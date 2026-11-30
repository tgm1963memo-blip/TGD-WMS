import { supabase } from './supabaseClient.js';
import { buildPalletCode } from '../utils/locationCodeUtils.js';

export const canManageInventoryLocation = (role) => ['admin', 'warehouse_admin', 'warehouse_manager'].includes(role);
const PAGE_SIZE = 1000;

async function collect(query, orderBy = 'id') {
  const result = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await query().order(orderBy).range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    result.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return result;
  }
}

async function collectByChunks(ids, buildQuery, orderBy) {
  const rows = [];
  const uniqueIds = [...new Set(ids)];
  for (let start = 0; start < uniqueIds.length; start += 150) {
    rows.push(...await collect(() => buildQuery(uniqueIds.slice(start, start + 150)), orderBy));
  }
  return rows;
}

// Picked quantity per allocation from tgd_deposit_line_location_picked
// (migration 20260928100000), the same source the warehouse layout uses: the
// real pallet picks plus withdrawals that never recorded a pallet pick,
// spread over the line's pallets. Reading only the raw pallet picks left every
// withdrawal made without pallet scanning on its pallet forever, so the
// "แยก Location" export summed higher than the lot balance.
//
// Filtered by line_id (the view's window partition, so the filter reaches
// the base tables). Retried once since the view is heavy; a second failure
// throws rather than falling back to the raw pallet picks, which would show
// stock that has already left as still on the pallet.
async function readPicked(rows) {
  const lineIds = rows.map(row => row.line_id);
  const read = () => collectByChunks(lineIds, chunk => supabase.from('tgd_deposit_line_location_picked')
    .select('allocation_id, picked_boxes, picked_weight')
    .in('line_id', chunk), 'allocation_id');
  let view;
  try { view = await read(); } catch { view = await read(); }
  return new Map(view.map(row => [row.allocation_id, {
    boxes: Number(row.picked_boxes ?? 0),
    weight: Number(row.picked_weight ?? 0),
  }]));
}

async function readAllocations(field, ids) {
  if (!supabase) throw new Error('Supabase client is not configured');
  const rows = await collectByChunks(ids, chunk => supabase.from('tgd_customer_deposit_line_locations')
    .select('id, line_id, location_id, pallet_no, boxes, weight, tgd_locations(location_code, display_name)')
    .in(field, chunk));
  const picked = rows.length ? await readPicked(rows) : new Map();
  return rows.map(row => {
    const total = picked.get(row.id) ?? { boxes: 0, weight: 0 };
    const boxes = row.boxes == null ? null : Number(row.boxes);
    const weight = row.weight == null ? null : Number(row.weight);
    const remainingBoxes = boxes == null ? null : Math.max(0, boxes - total.boxes);
    return {
      id: row.id, lineId: row.line_id, locationId: row.location_id,
      locationCode: row.tgd_locations?.location_code ?? '', palletNo: row.pallet_no,
      locationDisplayName: row.tgd_locations?.display_name ?? null,
      palletCode: buildPalletCode(row.tgd_locations?.location_code ?? '?', row.pallet_no),
      boxes, weight, remainingBoxes,
      remainingWeight: remainingBoxes === 0 ? 0 : weight == null ? null : Math.max(0, weight - total.weight),
      active: remainingBoxes == null || remainingBoxes > 0,
    };
  });
}

export async function listInventoryLocations(lineIds = []) {
  try {
    const rows = await readAllocations('line_id', lineIds);
    const data = new Map(lineIds.map(id => [id, []]));
    for (const row of rows) data.get(row.lineId)?.push(row);
    return { data, error: null };
  } catch (error) { return { data: null, error }; }
}

export function inventoryLocationLabel(allocations = []) {
  return [...new Set(allocations.filter(row => row.active).map(row => row.palletCode))].sort().join(', ');
}

export async function getInventoryLocationEditor(lineId) {
  try {
    if (!supabase) throw new Error('Supabase client is not configured');
    const [lineResult, allocations] = await Promise.all([
      supabase.from('tgd_customer_deposit_request_lines').select('id, actual_boxes, actual_weight').eq('id', lineId).single(),
      readAllocations('line_id', [lineId]),
    ]);
    if (lineResult.error) throw lineResult.error;
    const line = lineResult.data;
    return { data: {
      allocations,
      unallocatedBoxes: line.actual_boxes == null ? null : Math.max(0, Number(line.actual_boxes) - allocations.reduce((sum, row) => sum + (row.boxes ?? 0), 0)),
      unallocatedWeight: line.actual_weight == null ? null : Math.max(0, Number(line.actual_weight) - allocations.reduce((sum, row) => sum + (row.weight ?? 0), 0)),
    }, error: null };
  } catch (error) { return { data: null, error }; }
}

export async function getInventoryLocationSlots(locationId) {
  try {
    return { data: (await readAllocations('location_id', [locationId])).filter(row => row.active), error: null };
  } catch (error) { return { data: null, error }; }
}

export async function moveInventoryPallet(allocation, locationId, palletNo) {
  if (!supabase) return { data: null, error: new Error('Supabase client is not configured') };
  return supabase.rpc('tgd_move_inventory_pallet', {
    p_allocation_id: allocation.id, p_location_id: locationId, p_pallet_no: Number(palletNo),
    p_expected_location_id: allocation.locationId, p_expected_pallet_no: allocation.palletNo,
  });
}

export async function addInventoryPallet(lineId, locationId, palletNo, boxes, weight) {
  if (!supabase) return { data: null, error: new Error('Supabase client is not configured') };
  return supabase.rpc('tgd_add_inventory_pallet', {
    p_line_id: lineId, p_location_id: locationId, p_pallet_no: Number(palletNo), p_boxes: boxes, p_weight: weight,
  });
}
