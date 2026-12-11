import { BusinessRuleError } from '../../shared/errors/AppError.js';

/**
 * Sign rules per reason code. `correction` and `other` may mix signs, but every
 * line must still move stock. Enforced on create, edit, submit, and post.
 */
export function assertAdjustmentSign(reasonCode, items) {
  const invalid = items.find((item) => {
    if (reasonCode === 'damage' || reasonCode === 'loss') return item.quantityDelta >= 0;
    if (reasonCode === 'found') return item.quantityDelta <= 0;
    return item.quantityDelta === 0;
  });
  if (invalid) {
    throw new BusinessRuleError(
      `Reason "${reasonCode}" does not allow a quantity change of ${invalid.quantityDelta} for ${
        invalid.productSku || invalid.productId
      }.`,
      'INVALID_ADJUSTMENT_SIGN',
      {
        reasonCode,
        productId: invalid.productId?.toString?.() ?? invalid.productId,
        quantityDelta: invalid.quantityDelta
      }
    );
  }
}

export function movementTypeForAdjustment(quantityDelta) {
  return quantityDelta > 0 ? 'adjustment_in' : 'adjustment_out';
}

/**
 * Absolute value of the adjustment in minor units. `costOf(item)` resolves the
 * item's snapshot cost, then the current average cost, then the product base cost.
 */
export function adjustmentValueMinor(items, costOf) {
  const total = items.reduce(
    (sum, item) => sum + Math.abs(item.quantityDelta) * costOf(item),
    0
  );
  return Math.round(total);
}

/**
 * Approval is required for sensitive reasons, and for any adjustment whose
 * absolute value reaches the business threshold (a threshold of 0 disables the
 * value rule; sensitive reasons still apply).
 */
export function requiresApproval({ reasonCode, valueMinor, settings }) {
  const sensitiveReasons = settings?.sensitiveAdjustmentReasons ?? [];
  if (sensitiveReasons.includes(reasonCode)) return true;

  const threshold = settings?.adjustmentApprovalThresholdMinor ?? 0;
  return threshold > 0 && valueMinor >= threshold;
}
