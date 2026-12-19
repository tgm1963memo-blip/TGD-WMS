import { supabase } from './supabaseClient.js';
import {
  parseLocationCode,
  buildLocationCode,
  formatRowLabel,
  isAisleSide,
  AISLE_SIDE,
  AISLE_LOCATION_TYPE,
  DEFAULT_AISLE_CAPACITY,
} from '../utils/locationCodeUtils.js';

// Standard max pallets/row per the warehouse's own operating rule -- rows
// created without an explicit capacity fall back to this. A row can still
// exceed it in practice (see tgd_add_deposit_line_location_allocation's
// pallet_over_capacity warning, non-blocking) -- this is just the default.
// Exported so the dashboard can flag a row as over the warehouse's real
// standard even when its own `capacity` column was raised above 16 to match
// a pre-existing historical count (see the 20260915090000 backfill) --
// those rows are still over the normal rule, just no longer over their own
// (adjusted) capacity field.
export const DEFAULT_ROW_CAPACITY = 16;

function missing() {
  return { data: null, error: new Error('Supabase client not configured.') };
}

export async function ensureDefaultWarehouse() {
  if (!supabase) return missing();
  const { data } = await supabase
    .from('tgd_warehouses')
    .select('id, warehouse_code, warehouse_name')
    .order('created_at')
    .limit(1)
    .maybeSingle();
  if (data) return { data, error: null };
  return supabase
    .from('tgd_warehouses')
    .insert({ warehouse_code: 'TGC001', warehouse_name: 'TG Cold Storage', warehouse_type: 'COLD' })
    .select('id, warehouse_code, warehouse_name')
    .single();
}

// Analyzes a zone's locations (now always {room}-{side}-{row}, see
// locationCodeUtils.js) into per-side row counts for the dashboard's
// 1-dimensional row list. A location that doesn't match the current format
// (shouldn't exist after the 20260905090000 consolidation migration, but
// defensive against a bad manual insert) is just excluded from the count
// rather than falling back to a legacy grid-shape guess -- there's no
// legacy shape left to guess at.
// Aisle slots (side A) are reported separately in sidesConfig.A and are not
// counted in `rows` or `sides`, which stay about the L/R shelf rows.
function analyzeLocations(locations) {
  const emptyAisle = { rows: 0, count: 0, capacity: 0 };
  if (!locations.length) return { rows: 0, sidesConfig: { L: { rows: 0 }, R: { rows: 0 }, A: emptyAisle } };

  const sidesConfig = { L: { rows: 0 }, R: { rows: 0 }, A: { ...emptyAisle } };
  const shelfSides = new Set();
  for (const l of locations) {
    const p = parseLocationCode(l.location_code);
    if (!p) continue;
    if (isAisleSide(p.side)) {
      sidesConfig.A.rows = Math.max(sidesConfig.A.rows, p.row);
      sidesConfig.A.count += 1;
      sidesConfig.A.capacity = Math.max(sidesConfig.A.capacity, Number(l.capacity) || 0);
      continue;
    }
    shelfSides.add(p.side);
    sidesConfig[p.side].rows = Math.max(sidesConfig[p.side].rows, p.row);
  }
  const sides = [...shelfSides].sort();

  return { rows: sidesConfig.L.rows + sidesConfig.R.rows, numSides: sides.length, sides, sidesConfig };
}

const SIDE_NAMES = { L: 'ฝั่งซ้าย', R: 'ฝั่งขวา', [AISLE_SIDE]: 'ทางเดิน' };

export function buildLocationName(zoneName, side, row) {
  if (isAisleSide(side)) return `${zoneName} ทางเดิน ข้างแถว ${row}`;
  return `${zoneName} ${SIDE_NAMES[side] ?? `ฝั่ง${side}`} ${formatRowLabel(row)}`;
}

// One aisle slot per shelf row (1..the longer of L/R; the staging row 0 has
// no aisle slot). Returns [] when the aisle is switched off.
export function aisleRowsFor(aisleConfig, leftConfig, rightConfig) {
  if (!aisleConfig?.active) return [];
  const maxRows = Math.max(
    leftConfig?.active ? Number(leftConfig.rows) || 0 : 0,
    rightConfig?.active ? Number(rightConfig.rows) || 0 : 0,
  );
  return Array.from({ length: maxRows }, (_, i) => i + 1);
}

function aisleCapacityFor(aisleConfig) {
  return Number(aisleConfig?.capacity) || DEFAULT_AISLE_CAPACITY;
}

function isUnknownColumnError(error) {
  return /column .* does not exist|Could not find .* column/i.test(error?.message ?? '');
}

function getMissingColumnName(error) {
  const message = error?.message ?? '';
  return /'([^']+)'\s+column/i.exec(message)?.[1] ?? /column "([^"]+)"/i.exec(message)?.[1] ?? null;
}

async function insertLocationsWithSchemaFallback(rows) {
  let candidateRows = rows;
  const removedColumns = new Set();

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const { error } = await supabase.from('tgd_locations').insert(candidateRows);
    if (!isUnknownColumnError(error)) return { error };

    const missingColumn = getMissingColumnName(error);
    if (!missingColumn || removedColumns.has(missingColumn)) return { error };

    removedColumns.add(missingColumn);
    candidateRows = candidateRows.map((row) => {
      const { [missingColumn]: _removed, ...nextRow } = row;
      return nextRow;
    });
  }

  return { error: new Error('Unable to create locations because the live tgd_locations schema is not compatible.') };
}

// Sums picked boxes per deposit_line_location_id (pallet allocation) --
// shared by every caller that needs "how much of this pallet has already
// been picked out": getSectionsWithOccupancy and getPalletDetailsAtLocation
// below, and listPickablePalletsForDepositLine in
// customerWithdrawalRequestService.js (which imports this rather than
// re-querying/re-summing the same rows itself). Pass a specific list of
// allocation ids to scope the query (e.g. to one location's pallets);
// omit it to sum across every allocation in the warehouse.
//
// Reads tgd_deposit_line_location_picked (migration 117), which adds
// line-level withdrawals that never recorded a pallet pick on top of the
// real pallet picks -- otherwise stock withdrawn through the older flow
// kept showing on its pallet forever.
const PAGE_SIZE = 1000;
const IN_CHUNK_SIZE = 150;

// Reads every row of a query past PostgREST's 1000-row cap. buildQuery must
// return a fresh query each call (range() mutates it).
async function fetchAllPages(buildQuery) {
  const rows = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await buildQuery().range(from, from + PAGE_SIZE - 1);
    if (error) return { data: rows, error };
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return { data: rows, error: null };
  }
}

// Runs buildQuery(idsChunk) per chunk of ids (bounded URL length) and pages
// each chunk, concatenating the rows.
async function fetchByIdChunks(ids, buildQuery) {
  const rows = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + IN_CHUNK_SIZE);
    const { data, error } = await fetchAllPages(() => buildQuery(chunk));
    if (error) return { data: rows, error };
    rows.push(...data);
  }
  return { data: rows, error: null };
}

async function fetchPalletPickRows(allocationIds) {
  const build = (ids) => {
    const q = supabase.from('tgd_customer_withdrawal_line_pallet_picks').select('id, deposit_line_location_id, boxes, weight').order('id');
    return ids ? q.in('deposit_line_location_id', ids) : q;
  };
  return allocationIds ? fetchByIdChunks(allocationIds, build) : fetchAllPages(() => build(null));
}

// isEstimate is true when the view could not be read and the numbers came
// from the fallback. They then miss line-level withdrawals, so stock that has
// left still counts as present: pallets used reads too high. Screens showing
// a total must say so instead of presenting it as fact.
export async function readPickedQuantities(allocationIds = null) {
  const pickedByAllocationId = new Map();
  if (!supabase) return { picked: pickedByAllocationId, isEstimate: false };
  if (allocationIds && allocationIds.length === 0) return { picked: pickedByAllocationId, isEstimate: false };

  // Fast path. Reads the same view without per-row RLS, about 14x quicker.
  // Roles it refuses, or a database without the function, use the view below.
  const { data: fastRows, error: fastError } = await supabase.rpc('tgd_get_deposit_line_location_picked', { p_allocation_ids: allocationIds });
  if (!fastError && Array.isArray(fastRows)) {
    for (const row of fastRows) {
      pickedByAllocationId.set(row.allocation_id, {
        boxes: Number(row.picked_boxes || 0),
        weight: Number(row.picked_weight || 0),
      });
    }
    return { picked: pickedByAllocationId, isEstimate: false };
  }

  const build = (ids) => {
    const q = supabase.from('tgd_deposit_line_location_picked').select('allocation_id, picked_boxes, picked_weight').order('allocation_id');
    return ids ? q.in('allocation_id', ids) : q;
  };
  const readView = () => (allocationIds
    ? fetchByIdChunks(allocationIds, build)
    : fetchAllPages(() => build(null)));

  // The view recomputes every allocation on each read, so it is slow and can
  // fail when several screens load at once. One retry covers a passing spike.
  let { data: rows, error } = await readView();
  if (error) ({ data: rows, error } = await readView());

  if (!error) {
    for (const row of rows) {
      if (!row.allocation_id) continue;
      pickedByAllocationId.set(row.allocation_id, {
        boxes: Number(row.picked_boxes || 0),
        weight: Number(row.picked_weight || 0),
      });
    }
    return { picked: pickedByAllocationId, isEstimate: false };
  }

  // View missing/failing (e.g. migration 117 not applied yet): fall back to
  // the raw pallet picks so at least those still count.
  console.warn('tgd_deposit_line_location_picked unavailable, falling back to pallet picks:', error.message ?? error);
  const { data: picks } = await fetchPalletPickRows(allocationIds);
  for (const p of picks ?? []) {
    if (!p.deposit_line_location_id) continue;
    const current = pickedByAllocationId.get(p.deposit_line_location_id) ?? { boxes: 0, weight: 0 };
    pickedByAllocationId.set(p.deposit_line_location_id, {
      boxes: current.boxes + Number(p.boxes || 0),
      weight: current.weight + Number(p.weight || 0),
    });
  }
  return { picked: pickedByAllocationId, isEstimate: true };
}

export async function getPickedQuantitiesByAllocationId(allocationIds = null) {
  const { picked } = await readPickedQuantities(allocationIds);
  return picked;
}

export async function getPickedBoxesByAllocationId(allocationIds = null) {
  const pickedQuantities = await getPickedQuantitiesByAllocationId(allocationIds);
  return new Map([...pickedQuantities.entries()].map(([id, qty]) => [id, qty.boxes]));
}

function hasRemainingAllocationStock(allocation, picked = { boxes: 0, weight: 0 }) {
  if (allocation?.boxes != null) return Number(allocation.boxes) - Number(picked.boxes || 0) > 0;
  if (allocation?.weight != null) return Number(allocation.weight) - Number(picked.weight || 0) > 0;
  return true;
}

// kg per box of a deposit line: the stored weight_per_box, else the line's
// received weight over its boxes. null when neither is known.
export function lineWeightPerBox(line) {
  const perBox = Number(line?.weight_per_box);
  if (Number.isFinite(perBox) && perBox > 0) return perBox;
  const weight = Number(line?.actual_weight);
  const boxes = Number(line?.actual_boxes);
  return weight > 0 && boxes > 0 ? weight / boxes : null;
}

// What is still on a pallet after picks: boxes and kg, never below zero.
// Many pallets were put away with a box count only. Their kg is then the
// remaining boxes times the lot's kg per box, flagged weightEstimated so the
// screen can say so. Anything still unknown stays null.
export function remainingAllocationQuantity(allocation, picked = { boxes: 0, weight: 0 }, line = null) {
  const boxes = allocation?.boxes != null ? Math.max(0, Number(allocation.boxes) - Number(picked?.boxes || 0)) : null;
  if (allocation?.weight != null) {
    const weight = Math.max(0, Number(allocation.weight) - Number(picked?.weight || 0));
    return { boxes, weight: Number.isFinite(weight) ? weight : null, weightEstimated: false };
  }
  const perBox = lineWeightPerBox(line);
  if (boxes != null && perBox != null) {
    return { boxes, weight: Math.round(boxes * perBox * 100) / 100, weightEstimated: true };
  }
  return { boxes, weight: null, weightEstimated: false };
}

const PALLET_READ_ERROR_MESSAGE = 'อ่านข้อมูลพาเลทไม่ครบ ลองโหลดหน้าใหม่อีกครั้ง';

export async function getSectionsWithOccupancy() {
  if (!supabase) return { data: [], error: null };

  const { data: zones, error } = await supabase
    .from('tgd_zones')
    .select('id, zone_code, zone_name, temperature_type, is_active, tgd_rooms(id, tgd_locations(id, location_code, capacity, display_name))')
    .eq('is_active', true)
    .order('zone_code');

  if (error) return { data: [], error };

  // Zones are labels only, so any failed read just shows the map without them.
  let groupRows = [];
  try {
    const { data } = await supabase
      .from('tgd_location_groups')
      .select('id, zone_id, name, color, side, row_from, row_to, sort_order')
      .order('sort_order');
    groupRows = data ?? [];
  } catch {
    groupRows = [];
  }
  const groupsByZone = new Map();
  for (const g of groupRows ?? []) {
    if (!groupsByZone.has(g.zone_id)) groupsByZone.set(g.zone_id, []);
    groupsByZone.get(g.zone_id).push(g);
  }

  // A row now holds several pallets, not one binary occupied/empty slot, so
  // occupancy is a COUNT of pallet SLOTS in use per location, compared
  // against that location's capacity. tgd_customer_deposit_line_locations
  // (one row per pallet a line's stock was placed on) is the single source
  // of truth for this -- both the backfill from the pre-pallet-split model
  // and every new "add storage" action write to it, so it always reflects
  // reality without needing the old dual tgd_stock_balances/deposit-line
  // fallback.
  const readAllocations = () => fetchAllPages(() => supabase.from('tgd_customer_deposit_line_locations').select('id, location_id, pallet_no, boxes, weight, tgd_customer_deposit_request_lines(weight_per_box, actual_boxes, actual_weight)').order('id'));
  // A failed read leaves only the pages that arrived, so pallets used would
  // read too low and full rows would look free. Retry once, alongside the
  // slower picked-quantity read, then show an error rather than a total.
  const [allocationRead, { picked: pickedByAllocationId, isEstimate }] = await Promise.all([
    readAllocations().then((first) => (first.error ? readAllocations() : first)),
    readPickedQuantities(),
  ]);
  if (allocationRead.error) {
    console.warn('tgd_customer_deposit_line_locations unavailable:', allocationRead.error.message ?? allocationRead.error);
    return { data: [], error: new Error(PALLET_READ_ERROR_MESSAGE), isEstimate: false };
  }
  const allocations = allocationRead.data;

  // Count DISTINCT pallet numbers with remaining stock, not allocation rows
  // -- a pallet slot can now hold more than one tracking code (duplicate
  // pallet assignment is a non-blocking warning, not an error, see
  // tgd_add_deposit_line_location_allocation), so two allocations sharing
  // the same physical pallet must still only count as ONE used slot, not
  // two. Confirmed real gap: a row with e.g. 3 tracking codes crammed onto
  // 1 pallet showed as "3/12 used" on the dashboard instead of "1/12".
  const activePalletsByLocation = new Map();
  const quantityByLocation = new Map();
  for (const a of allocations ?? []) {
    if (!a.location_id) continue;
    const remaining = remainingAllocationQuantity(a, pickedByAllocationId.get(a.id), a.tgd_customer_deposit_request_lines);
    const qty = quantityByLocation.get(a.location_id) ?? { boxes: 0, weight: 0 };
    qty.boxes += remaining.boxes ?? 0;
    qty.weight += remaining.weight ?? 0;
    if (remaining.weightEstimated && (remaining.boxes ?? 0) > 0) qty.weightEstimated = true;
    quantityByLocation.set(a.location_id, qty);
    // A pallet that is fully picked out no longer occupies a slot. Use boxes
    // when available, otherwise fall back to weight for weight-only/history
    // rows before treating an unknown quantity as still occupied.
    if (hasRemainingAllocationStock(a, pickedByAllocationId.get(a.id))) {
      const palletSet = activePalletsByLocation.get(a.location_id) ?? new Set();
      palletSet.add(a.pallet_no);
      activePalletsByLocation.set(a.location_id, palletSet);
    }
  }
  const usedCountMap = new Map();
  for (const [locationId, palletSet] of activePalletsByLocation) {
    usedCountMap.set(locationId, palletSet.size);
  }

  const sections = (zones ?? []).map((zone) => {
    const locations = (zone.tgd_rooms ?? []).flatMap((r) => r.tgd_locations ?? []);
    const total = locations.length;
    const totalCapacity = locations.reduce((sum, l) => sum + (Number(l.capacity) || 0), 0);
    const used = locations.reduce((sum, l) => sum + (usedCountMap.get(l.id) ?? 0), 0);
    const boxes = locations.reduce((sum, l) => sum + (quantityByLocation.get(l.id)?.boxes ?? 0), 0);
    const weight = locations.reduce((sum, l) => sum + (quantityByLocation.get(l.id)?.weight ?? 0), 0);
    const gridInfo = analyzeLocations(locations);
    return {
      id: zone.id,
      code: zone.zone_code,
      name: zone.zone_name,
      temperatureType: zone.temperature_type ?? null,
      gridInfo,
      groups: groupsByZone.get(zone.id) ?? [],
      rows: gridInfo.rows,
      total,
      totalCapacity,
      used,
      empty: Math.max(0, totalCapacity - used),
      usedPct: totalCapacity > 0 ? Number(((used / totalCapacity) * 100).toFixed(2)) : 0,
      // Stock still on this room's pallets (allocated minus picked).
      boxes,
      weight: Math.round(weight * 100) / 100,
      // Part of weight came from boxes × kg per box, not a stored weight.
      weightEstimated: locations.some((l) => quantityByLocation.get(l.id)?.weightEstimated),
      locations: locations.map((l) => ({
        ...l,
        capacity: Number(l.capacity) || 0,
        usedCount: usedCountMap.get(l.id) ?? 0,
        isOccupied: (usedCountMap.get(l.id) ?? 0) > 0,
      })),
    };
  });

  return { data: sections, error: null, isEstimate };
}

// Per-pallet breakdown of one location's row -- drives the dashboard's
// "click a row" drill-down (see WarehouseLayoutWidget.jsx), which now shows
// which pallet slot holds what instead of a flat stock list. A pallet only
// shows up here while it still holds unpicked stock (or has an unknown/
// weight-only quantity, which is conservatively treated as occupied) --
// the caller fills in the remaining 1..capacity slots as empty.
export async function getPalletDetailsAtLocation(locationId) {
  if (!supabase || !locationId) return { data: { capacity: 0, pallets: [] }, error: null };

  const { data: locationRow } = await supabase
    .from('tgd_locations')
    .select('capacity')
    .eq('id', locationId)
    .maybeSingle();
  const capacity = Number(locationRow?.capacity) || 0;

  const { data: allocations, error } = await supabase
    .from('tgd_customer_deposit_line_locations')
    .select(`
      id, pallet_no, boxes, weight, line_id,
      tgd_customer_deposit_request_lines(tracking_code, product_name, customer_product_code, weight_per_box, actual_boxes, actual_weight)
    `)
    .eq('location_id', locationId)
    .order('pallet_no', { ascending: true });

  if (error) return { data: { capacity, pallets: [] }, error };

  const allocationIds = (allocations ?? []).map((a) => a.id);
  const pickedByAllocationId = await getPickedQuantitiesByAllocationId(allocationIds);

  const pallets = (allocations ?? [])
    .map((a) => {
      const picked = pickedByAllocationId.get(a.id) ?? { boxes: 0, weight: 0 };
      const { boxes: remainingBoxes, weight: remainingWeight, weightEstimated } = remainingAllocationQuantity(a, picked, a.tgd_customer_deposit_request_lines);
      return {
        allocationId: a.id,
        palletNo: a.pallet_no,
        boxes: a.boxes,
        weight: a.weight,
        remainingBoxes,
        remainingWeight,
        weightEstimated,
        lineId: a.line_id,
        trackingCode: a.tgd_customer_deposit_request_lines?.tracking_code ?? null,
        productName: a.tgd_customer_deposit_request_lines?.product_name ?? null,
        customerProductCode: a.tgd_customer_deposit_request_lines?.customer_product_code ?? null,
      };
    })
    .filter((p) => {
      if (p.boxes != null) return p.remainingBoxes > 0;
      if (p.weight != null) return p.remainingWeight > 0;
      return true;
    });

  return { data: { capacity, pallets }, error: null };
}

// Turns a getPalletDetailsAtLocation() result into "which pallet numbers
// are free, and which one should be pre-selected" -- shared by every "add
// storage" UI (ReceivingWorkflow/LocationUpdateWorkflow in HandheldPage.jsx,
// CustomerDepositDetailModal.jsx) so each doesn't re-derive the same
// capacity-minus-taken/first-free-slot loop by hand.
export function resolvePalletSlotState(palletDetails) {
  const capacity = palletDetails?.capacity ?? 0;
  const taken = new Set((palletDetails?.pallets ?? []).map((p) => p.palletNo));
  let firstFree = '';
  for (let n = 1; n <= capacity; n += 1) {
    if (!taken.has(n)) { firstFree = String(n); break; }
  }
  return { capacity, taken, firstFree };
}

export async function getActiveLocations() {
  if (!supabase) return { data: [], error: null };

  const { data, error } = await supabase
    .from('tgd_zones')
    .select('id, zone_code, zone_name, tgd_rooms(id, tgd_locations(id, location_code, location_name, capacity, display_name))')
    .neq('is_active', false)
    .order('zone_code');

  if (error) return { data: [], error };

  const locations = (data ?? []).flatMap((zone) =>
    (zone.tgd_rooms ?? []).flatMap((room) =>
      (room.tgd_locations ?? []).map((l) => ({
        id: l.id,
        code: l.location_code,
        name: l.location_name ?? l.location_code,
        displayName: l.display_name ?? null,
        capacity: Number(l.capacity) || 0,
        sectionCode: zone.zone_code,
        sectionName: zone.zone_name,
        label: `${zone.zone_code} · ${l.location_code}`,
      }))
    )
  );

  return { data: locations, error: null };
}

// sides: array of 'L' | 'R' | both
// Location code format: {roomCode}-{side}-{row:02d}  e.g. H1-L-01 -- one
// location per row now (see locationCodeUtils.js); capacity is a single
// pallets-per-row figure applied to every row created for this zone.
export async function createSection({ warehouseId, zoneCode, zoneName, temperatureType, leftConfig, rightConfig, aisleConfig, capacity }) {
  if (!supabase) return missing();

  let { data: zone, error: ze } = await supabase
    .from('tgd_zones')
    .insert({
      warehouse_id: warehouseId,
      name: zoneName,
      zone_code: zoneCode,
      zone_name: zoneName,
      temperature_type: temperatureType ?? 'FROZEN',
    })
    .select('id')
    .single();
  if (isUnknownColumnError(ze)) {
    const retry = await supabase
      .from('tgd_zones')
      .insert({
        warehouse_id: warehouseId,
        zone_code: zoneCode,
        zone_name: zoneName,
        temperature_type: temperatureType ?? 'FROZEN',
      })
      .select('id')
      .single();
    zone = retry.data;
    ze = retry.error;
  }
  if (ze) return { error: ze };

  const { data: room, error: re } = await supabase
    .from('tgd_rooms')
    .insert({ zone_id: zone.id, room_code: 'R01', room_name: zoneName })
    .select('id')
    .single();
  if (re) return { error: re };

  const rowCapacity = Number(capacity) || DEFAULT_ROW_CAPACITY;
  const inserts = [];

  const addSideLocations = (side, config) => {
    if (!config?.active) return;
    // Row 0 is the "รอจ่าย" staging row convention (see locationCodeUtils.js's
    // formatRowLabel) -- a real row in every other respect, just created
    // alongside 1..rows instead of counted as one of them.
    const startRow = config.staging ? 0 : 1;
    for (let r = startRow; r <= config.rows; r++) {
      const code = buildLocationCode(zoneCode, side, r);
      inserts.push({
        room_id: room.id,
        zone_id: zone.id,
        name: code,
        location_code: code,
        location_name: buildLocationName(zoneName, side, r),
        location_type: 'SHELF',
        capacity: rowCapacity,
      });
    }
  };

  addSideLocations('L', leftConfig);
  addSideLocations('R', rightConfig);

  for (const r of aisleRowsFor(aisleConfig, leftConfig, rightConfig)) {
    const code = buildLocationCode(zoneCode, AISLE_SIDE, r);
    inserts.push({
      room_id: room.id,
      zone_id: zone.id,
      name: code,
      location_code: code,
      location_name: buildLocationName(zoneName, AISLE_SIDE, r),
      location_type: AISLE_LOCATION_TYPE,
      capacity: aisleCapacityFor(aisleConfig),
    });
  }

  if (inserts.length > 0) {
    const { error: le } = await insertLocationsWithSchemaFallback(inserts);
    if (le) return { error: le };
  }

  return { data: zone, error: null };
}

// aisleConfig: { active, capacity } -- omit it (undefined) to leave the
// zone's existing aisle slots exactly as they are, so a caller that predates
// the aisle feature can never delete aisle slots by accident.
export async function updateSectionSize(zoneId, { zoneCode, zoneName, leftConfig, rightConfig, aisleConfig, capacity }) {
  if (!supabase) return missing();

  const { data: rooms, error: roomErr } = await supabase
    .from('tgd_rooms').select('id').eq('zone_id', zoneId);
  if (roomErr) return { error: roomErr };
  const roomId = rooms?.[0]?.id;
  if (!roomId) return { error: new Error('ไม่พบห้องสำหรับ zone นี้') };

  const { data: existingLocs, error: locErr } = await supabase
    .from('tgd_locations').select('id, location_code').eq('zone_id', zoneId);
  if (locErr) return { error: locErr };

  const existingMap = new Map((existingLocs ?? []).map((l) => [l.location_code, l]));
  const existingCodes = new Set(existingMap.keys());

  const rowCapacity = Number(capacity) || DEFAULT_ROW_CAPACITY;
  const desiredCodes = new Set();
  const toInsertRows = [];
  const manageAisle = aisleConfig !== undefined;
  const isAisleCode = (code) => isAisleSide(parseLocationCode(code)?.side);

  const addSide = (side, config) => {
    if (!config?.active) return;
    const startRow = config.staging ? 0 : 1;
    for (let r = startRow; r <= config.rows; r++) {
      const code = buildLocationCode(zoneCode, side, r);
      desiredCodes.add(code);
      if (!existingCodes.has(code)) {
        toInsertRows.push({
          room_id: roomId,
          zone_id: zoneId,
          name: code,
          location_code: code,
          location_name: buildLocationName(zoneName, side, r),
          location_type: 'SHELF',
          capacity: rowCapacity,
        });
      }
    }
  };

  addSide('L', leftConfig);
  addSide('R', rightConfig);

  if (manageAisle) {
    for (const r of aisleRowsFor(aisleConfig, leftConfig, rightConfig)) {
      const code = buildLocationCode(zoneCode, AISLE_SIDE, r);
      desiredCodes.add(code);
      if (!existingCodes.has(code)) {
        toInsertRows.push({
          room_id: roomId,
          zone_id: zoneId,
          name: code,
          location_code: code,
          location_name: buildLocationName(zoneName, AISLE_SIDE, r),
          location_type: AISLE_LOCATION_TYPE,
          capacity: aisleCapacityFor(aisleConfig),
        });
      }
    }
  }

  const toDeleteCodes = [...existingCodes].filter((code) => {
    if (desiredCodes.has(code)) return false;
    return manageAisle || !isAisleCode(code);
  });

  // Real, pallet-split-aware occupancy (see getOccupiedPalletCountByLocationId),
  // checked only for the rows this save would delete. Checking every row in
  // the zone made each save read the slow picked-quantity view several times
  // even when nothing was being removed.
  const deleteIds = toDeleteCodes.map((code) => existingMap.get(code)?.id).filter(Boolean);
  const occupiedPalletCountById = deleteIds.length > 0
    ? await getOccupiedPalletCountByLocationId(deleteIds)
    : new Map();
  const occupiedToDelete = toDeleteCodes.filter((code) => {
    const loc = existingMap.get(code);
    return loc && (occupiedPalletCountById.get(loc.id) ?? 0) > 0;
  });

  if (occupiedToDelete.length > 0) {
    return { error: new Error(`ไม่สามารถลด Location ได้ มี ${occupiedToDelete.length} Location ที่มีสินค้าอยู่`) };
  }

  if (toDeleteCodes.length > 0) {
    const idsToDelete = toDeleteCodes.map((code) => existingMap.get(code)?.id).filter(Boolean);
    if (idsToDelete.length > 0) {
      const { error: delErr } = await supabase.from('tgd_locations').delete().in('id', idsToDelete);
      if (delErr) return { error: delErr };
    }
  }

  // Apply a changed capacity to every row this zone already has too, not
  // just newly-inserted ones -- otherwise adjusting it later would only
  // ever affect rows added after that point.
  // Aisle slots keep their own (smaller) capacity.
  const shelfIds = (existingLocs ?? []).filter((l) => !isAisleCode(l.location_code)).map((l) => l.id);
  if (shelfIds.length > 0) {
    const { error: capErr } = await supabase.from('tgd_locations').update({ capacity: rowCapacity }).in('id', shelfIds);
    if (capErr) return { error: capErr };
  }
  const keptAisleIds = (existingLocs ?? [])
    .filter((l) => isAisleCode(l.location_code) && desiredCodes.has(l.location_code))
    .map((l) => l.id);
  if (manageAisle && keptAisleIds.length > 0) {
    const { error: aisleCapErr } = await supabase.from('tgd_locations').update({ capacity: aisleCapacityFor(aisleConfig) }).in('id', keptAisleIds);
    if (aisleCapErr) return { error: aisleCapErr };
  }

  if (toInsertRows.length > 0) {
    const { error: insErr } = await insertLocationsWithSchemaFallback(toInsertRows);
    if (insErr) return { error: insErr };
  }

  return { data: { added: toInsertRows.length, removed: toDeleteCodes.length }, error: null };
}

export async function deleteSection(zoneId) {
  if (!supabase) return missing();
  const { data: rooms } = await supabase.from('tgd_rooms').select('id').eq('zone_id', zoneId);
  const roomIds = (rooms ?? []).map((r) => r.id);
  if (roomIds.length > 0) {
    await supabase.from('tgd_locations').delete().in('room_id', roomIds);
    await supabase.from('tgd_rooms').delete().in('id', roomIds);
  }
  return supabase.from('tgd_zones').delete().eq('id', zoneId);
}

// Which of the given location ids currently hold at least one pallet with
// remaining stock -- the real, pallet-split-aware occupancy check (built on
// getPickedBoxesByAllocationId above), used anywhere a single location row
// might be deleted or shrunk so a row still holding real stock can't be
// silently removed out from under it. Mirrors getSectionsWithOccupancy's own
// usedCountMap computation, just scoped to specific location ids instead of
// every location in the warehouse. Returns Map<locationId, remaining pallet
// count>; a location absent from the map has nothing left in it.
export async function getOccupiedPalletCountByLocationId(locationIds) {
  const result = new Map();
  if (!supabase || !locationIds || locationIds.length === 0) return result;

  const { data: allocations } = await supabase
    .from('tgd_customer_deposit_line_locations')
    .select('id, location_id, boxes')
    .in('location_id', locationIds);

  const allocationIds = (allocations ?? []).map((a) => a.id);
  const pickedByAllocationId = await getPickedBoxesByAllocationId(allocationIds);

  for (const a of allocations ?? []) {
    const remaining = a.boxes == null ? 1 : Number(a.boxes) - (pickedByAllocationId.get(a.id) ?? 0);
    if (remaining > 0) {
      result.set(a.location_id, (result.get(a.location_id) ?? 0) + 1);
    }
  }
  return result;
}

// Deletes exactly ONE location row -- unlike deleteSection above (which
// wipes an entire zone's rooms/locations at once), this leaves every other
// row in the zone untouched. Blocked if the row still holds any pallet with
// remaining stock (see getOccupiedPalletCountByLocationId) -- staff must
// cancel/move that stock out first (the existing "ยกเลิก" allocation flow)
// before a row can be removed.
export async function deleteLocation(locationId) {
  if (!supabase || !locationId) return missing();

  const occupiedCountById = await getOccupiedPalletCountByLocationId([locationId]);
  const occupiedCount = occupiedCountById.get(locationId) ?? 0;
  if (occupiedCount > 0) {
    return { error: new Error(`ลบไม่ได้ Location นี้มีสินค้าอยู่ ${occupiedCount} pallet — ย้าย/ยกเลิกการจัดเก็บออกก่อน`) };
  }

  const { error } = await supabase.from('tgd_locations').delete().eq('id', locationId);
  return { error };
}

// Edits exactly ONE location row -- its capacity and/or its own room/side/
// row identity (i.e. moving 41-L-05 to become 42-R-03). Renaming is allowed
// even while the row holds stock: every allocation references the location
// by its stable UUID (tgd_customer_deposit_line_locations.location_id), not
// by the location_code text, so changing the code can never orphan existing
// stock. Shrinking capacity below what's actually in use IS blocked, same
// reasoning as updateSectionSize's occupied-row guard above.
export async function updateLocation(locationId, { capacity, zoneCode, side, row, displayName } = {}) {
  if (!supabase || !locationId) return missing();

  const { data: current, error: fetchErr } = await supabase
    .from('tgd_locations')
    .select('id, zone_id, room_id, location_code, location_name, capacity')
    .eq('id', locationId)
    .maybeSingle();
  if (fetchErr) return { error: fetchErr };
  if (!current) return { error: new Error('ไม่พบ Location นี้') };

  const nextCapacity = capacity != null ? Number(capacity) || DEFAULT_ROW_CAPACITY : current.capacity;

  if (capacity != null) {
    const occupiedCountById = await getOccupiedPalletCountByLocationId([locationId]);
    const occupiedCount = occupiedCountById.get(locationId) ?? 0;
    if (nextCapacity < occupiedCount) {
      return { error: new Error(`ลดความจุไม่ได้ Location นี้มีสินค้าอยู่ ${occupiedCount} pallet`) };
    }
  }

  const updates = { capacity: nextCapacity };
  if (displayName !== undefined) updates.display_name = String(displayName ?? '').trim() || null;

  if (zoneCode != null && side != null && row != null) {
    const newCode = buildLocationCode(zoneCode, side, row);
    if (newCode !== current.location_code) {
      const { data: collision } = await supabase
        .from('tgd_locations')
        .select('id')
        .eq('location_code', newCode)
        .neq('id', locationId)
        .maybeSingle();
      if (collision) {
        return { error: new Error(`รหัส Location "${newCode}" มีอยู่แล้ว`) };
      }

      // Moving to a different ROOM (e.g. 41-L-05 -> 42-R-03) needs its own
      // zone_id/room_id, not just a new code string -- getSectionsWithOccupancy
      // groups locations by these real FKs (via tgd_rooms -> tgd_zones), so a
      // location whose code says "42-..." but whose zone_id/room_id still
      // point at zone 41 would keep showing up under the WRONG room's card.
      // Every zone has exactly one room today (see createSection's single
      // 'R01' room per zone), so resolving the target zone's id is enough to
      // also resolve which room to move into.
      const { data: targetZone, error: zoneErr } = await supabase
        .from('tgd_zones')
        .select('id, zone_name')
        .eq('zone_code', zoneCode)
        .maybeSingle();
      if (zoneErr) return { error: zoneErr };
      if (!targetZone) return { error: new Error(`ไม่พบห้อง "${zoneCode}" ในระบบ`) };

      let targetRoomId = current.room_id;
      if (targetZone.id !== current.zone_id) {
        const { data: targetRoom, error: roomErr } = await supabase
          .from('tgd_rooms')
          .select('id')
          .eq('zone_id', targetZone.id)
          .limit(1)
          .maybeSingle();
        if (roomErr) return { error: roomErr };
        if (!targetRoom) return { error: new Error(`ห้อง "${zoneCode}" ยังไม่มีข้อมูล room`) };
        targetRoomId = targetRoom.id;
      }

      updates.location_code = newCode;
      updates.name = newCode;
      updates.location_name = buildLocationName(targetZone.zone_name, side, Number(row));
      updates.location_type = isAisleSide(side) ? AISLE_LOCATION_TYPE : 'SHELF';
      updates.zone_id = targetZone.id;
      updates.room_id = targetRoomId;
    }
  }

  const { error } = await supabase.from('tgd_locations').update(updates).eq('id', locationId);
  return { error };
}

// Roles tgd_reset_location_allocations accepts -- used to hide the button.
export const LOCATION_RESET_ROLES = ['admin', 'warehouse_manager', 'warehouse_admin'];

// "Reset location": clears every pallet allocation in the given locations
// (stock balances and receiving documents are left alone). Pallets already
// referenced by a withdrawal pick are skipped server-side. dryRun only
// returns the counts, for the confirm prompt.
export async function resetLocationAllocations(locationIds, { dryRun = false } = {}) {
  if (!supabase) return { data: null, error: new Error('Supabase client is not configured.') };
  const ids = Array.from(new Set((locationIds ?? []).filter(Boolean)));
  if (!ids.length) return { data: { cleared: 0, skipped_picked: 0 }, error: null };

  const { data, error } = await supabase.rpc('tgd_reset_location_allocations', {
    p_location_ids: ids,
    p_dry_run: dryRun,
  });
  return { data: data ?? null, error };
}

// Asks for confirmation with the real counts, then resets. Returns
// { data, error, cancelled }.
export async function confirmAndResetLocations(locationIds, label) {
  const preview = await resetLocationAllocations(locationIds, { dryRun: true });
  if (preview.error) return preview;
  const { cleared = 0, skipped_picked: skipped = 0 } = preview.data ?? {};
  if (!cleared) {
    return {
      data: preview.data,
      error: skipped ? new Error(`${label}: มี ${skipped} pallet ที่ถูกหยิบเบิกไปแล้ว — ยกเลิกการหยิบก่อนจึงจะ reset ได้`) : null,
      cancelled: true,
      empty: !skipped,
    };
  }
  const message = `Reset location ${label}?\n\nจะล้างการระบุ pallet ${cleared} รายการ (สินค้าจะกลับเป็น "ยังไม่ระบุ" location)`
    + (skipped ? `\nข้าม ${skipped} pallet ที่ถูกหยิบเบิกไปแล้ว` : '')
    + '\n\nเอกสารรับเข้าและยอดคงเหลือจะไม่ถูกลบ';
  if (!window.confirm(message)) return { data: null, error: null, cancelled: true };
  return resetLocationAllocations(locationIds);
}

// Replaces one room's zones with the given list (zones are labels only, so a
// full replace is safe). groups: [{ name, color, side, row_from, row_to }].
export async function saveLocationGroups(zoneId, groups = []) {
  if (!supabase || !zoneId) return missing();
  const rows = groups.map((g, i) => ({
    zone_id: zoneId,
    name: String(g.name ?? '').trim(),
    color: g.color || 'blue',
    side: g.side,
    row_from: Number(g.row_from),
    row_to: Number(g.row_to),
    sort_order: i,
  }));
  const { error: delErr } = await supabase.from('tgd_location_groups').delete().eq('zone_id', zoneId);
  if (delErr) return { error: delErr };
  if (rows.length === 0) return { data: [], error: null };
  const { data, error } = await supabase.from('tgd_location_groups').insert(rows).select();
  return { data, error };
}

// Sets display names for many rows at once. updates: [{ id, displayName }];
// a blank name clears it (the row shows "แถว N" again).
export async function setLocationDisplayNames(updates = []) {
  if (!supabase) return missing();
  const results = await Promise.all(updates.map(({ id, displayName }) => supabase
    .from('tgd_locations')
    .update({ display_name: String(displayName ?? '').trim() || null })
    .eq('id', id)));
  const failed = results.find((r) => r.error);
  return { data: { updated: updates.length - (failed ? 1 : 0) }, error: failed?.error ?? null };
}
