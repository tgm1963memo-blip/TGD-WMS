// What will be left in each line's batch after this withdrawal document.
// Shared by the printed document and its Excel export so both show the same
// figures.
//
// lot_remaining_boxes/weight (attachRemainingLotBalance) is the batch's
// balance after every OTHER non-cancelled withdrawal, whatever this
// document's status: its own lines are always left out. So net out this
// line's claim (picked, if already picked, else requested) and the claims of
// every earlier line here on the same batch (lot_balance_key). Netting each
// line alone printed the same balance twice when one document drew on a
// batch in two rows (CWR-20261214-0001: FR261130033 printed 249 then 237 for
// 30 + 42 boxes out of 279; it should be 249 then 207). The print used to
// skip netting for COMPLETED documents, from when the balance came from
// tgd_get_customer_stock_balance, which already counted completed
// withdrawals; it no longer does.
//
// Returns one { boxes, weight } per line, in the same order; null fields
// when the line's batch could not be resolved.
export function computeLotRemainingAfterWithdrawal(lines) {
  const claimedSoFarByBatch = new Map();
  return (lines ?? []).map((line, idx) => {
    if (line.lot_remaining_boxes == null && line.lot_remaining_weight == null) {
      return { boxes: null, weight: null };
    }
    const key = line.lot_balance_key ?? `line-${idx}`;
    const prior = claimedSoFarByBatch.get(key) ?? { boxes: 0, weight: 0 };
    const claimed = {
      boxes: prior.boxes + (Number(line.picked_boxes ?? line.requested_boxes) || 0),
      weight: prior.weight + (Number(line.picked_weight ?? line.requested_weight) || 0),
    };
    claimedSoFarByBatch.set(key, claimed);

    const boxes = line.lot_remaining_boxes != null
      ? Math.max(0, Number(line.lot_remaining_boxes) - claimed.boxes)
      : null;
    // Once the boxes are fully claimed, any leftover weight is drift between
    // independent scale readings (the deposit's and the withdrawal's), not
    // real stock left in the lot: zero it too rather than show a phantom
    // residual (same rule as the Movement Ledger's running balance).
    const weight = boxes === 0
      ? 0
      : (line.lot_remaining_weight != null ? Math.max(0, Number(line.lot_remaining_weight) - claimed.weight) : null);
    return { boxes, weight };
  });
}
