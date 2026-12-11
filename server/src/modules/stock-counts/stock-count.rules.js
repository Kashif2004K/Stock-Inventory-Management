import { roundToScale } from '../../shared/utils/quantity.js';

/** Variance recorded at submit: counted quantity minus the start-of-count snapshot. */
export function computeCountVariance({ countedQty, systemQtyAtStart, unitOfMeasure }) {
  if (!Number.isFinite(countedQty) || !Number.isFinite(systemQtyAtStart)) {
    throw new Error('Both countedQty and systemQtyAtStart are required to compute variance.');
  }
  return roundToScale(countedQty - systemQtyAtStart, unitOfMeasure);
}

/**
 * Net quantity moved per product by movements recorded after the count started.
 * Used for display and the reconciliation acknowledgement.
 */
export function sumInterveningByProduct(movements) {
  const totals = new Map();
  for (const movement of movements) {
    const key = movement.productId.toString();
    totals.set(key, (totals.get(key) || 0) + movement.quantityDelta);
  }
  return totals;
}

/** Intervening movements must be explicitly acknowledged before approval. */
export function requiresReconciliation({ interveningMovementsDetected, reconciliationNote }) {
  return Boolean(interveningMovementsDetected) && !String(reconciliationNote || '').trim();
}
