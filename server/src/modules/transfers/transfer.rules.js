import { roundToScale } from '../../shared/utils/quantity.js';

const EPSILON = 1e-9;

/** In-transit is always derived from item quantities, never stored on the balance. */
export function inTransitQuantity(item) {
  const remaining = item.dispatchedQty - item.receivedQty - item.discrepancyQty;
  return roundToScale(Math.max(0, remaining), item.unitOfMeasure);
}

export function isItemFullyAccounted(item) {
  return (
    item.receivedQty + item.discrepancyQty >= item.dispatchedQty - EPSILON
  );
}

/** `received` once every dispatched unit is received or written off as a discrepancy. */
export function statusAfterTransferReceipt(items) {
  return items.every(isItemFullyAccounted) ? 'received' : 'partially_received';
}

export function remainingToReceive(item) {
  return inTransitQuantity(item);
}
