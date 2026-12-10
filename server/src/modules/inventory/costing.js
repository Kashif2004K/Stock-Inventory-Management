import { roundHalfUp } from '../../shared/utils/quantity.js';

/**
 * Per-store Moving Weighted Average Cost (MWAC), half-up to integer minor units.
 * On the first inflow into an empty balance, the incoming cost becomes the average.
 */
export function nextAverageCost({ quantityOnHand, averageCost, incomingQty, incomingUnitCost }) {
  if (!(incomingQty > 0)) {
    throw new Error('incomingQty must be positive to recalculate average cost.');
  }
  if (quantityOnHand <= 0) return incomingUnitCost;
  return roundHalfUp(
    (quantityOnHand * averageCost + incomingQty * incomingUnitCost) / (quantityOnHand + incomingQty)
  );
}
