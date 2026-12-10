import { BusinessRuleError, ValidationError } from '../../shared/errors/AppError.js';
import { hasValidScale, roundHalfUp, roundToScale } from '../../shared/utils/quantity.js';

/** Quantity still expected from the supplier. Cancelled orders close the remainder. */
export function remainingQuantity(item) {
  return roundToScale(Math.max(0, item.orderedQty - item.receivedQty), item.unitOfMeasure);
}

export function lineTotalFor(quantity, unitCost) {
  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new Error('line quantity must be positive.');
  }
  return roundHalfUp(quantity * unitCost);
}

export function totalsFor(items, { taxTotal = 0, discountTotal = 0 } = {}) {
  const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
  const grandTotal = subtotal + taxTotal - discountTotal;
  if (grandTotal < 0) {
    throw new BusinessRuleError(
      'Discount cannot exceed the order subtotal plus tax.',
      'INVALID_TOTALS',
      { subtotal, taxTotal, discountTotal }
    );
  }
  return { subtotal, taxTotal, discountTotal, grandTotal };
}

/**
 * Applies receipt lines to the order items, enforcing precision and the
 * "never receive more than ordered" rule. Pure: returns a new items array.
 */
export function applyReceiptLines(items, receiptLines) {
  const linesByProduct = new Map();
  for (const line of receiptLines) {
    const key = line.productId.toString();
    if (linesByProduct.has(key)) {
      throw new ValidationError('A receipt cannot repeat the same product line.', {
        productId: key
      });
    }
    linesByProduct.set(key, line);
  }

  for (const key of linesByProduct.keys()) {
    if (!items.some((item) => item.productId.toString() === key)) {
      throw new ValidationError('Receipt line does not belong to this purchase order.', {
        productId: key
      });
    }
  }

  return items.map((item) => {
    const line = linesByProduct.get(item.productId.toString());
    if (!line) return item;

    if (!hasValidScale(line.receivedQty, item.unitOfMeasure)) {
      throw new BusinessRuleError(
        `Received quantity for ${item.productSku} must respect ${item.unitOfMeasure} precision.`,
        'PRECISION_ERROR',
        {
          productId: item.productId.toString(),
          unitOfMeasure: item.unitOfMeasure,
          receivedQty: line.receivedQty
        }
      );
    }

    const receivedQty = roundToScale(item.receivedQty + line.receivedQty, item.unitOfMeasure);
    if (receivedQty > item.orderedQty + 1e-9) {
      throw new BusinessRuleError(
        `Cannot receive ${line.receivedQty} ${item.unitOfMeasure} of ${item.productSku}: only ${remainingQuantity(item)} remains.`,
        'OVER_RECEIPT',
        {
          productId: item.productId.toString(),
          orderedQty: item.orderedQty,
          alreadyReceivedQty: item.receivedQty,
          remainingQty: remainingQuantity(item),
          requestedQty: line.receivedQty
        }
      );
    }

    item.receivedQty = receivedQty;
    return item;
  });
}

/** `received` once every line is fully received, otherwise `partially_received`. */
export function statusAfterReceipt(items) {
  return items.every((item) => item.receivedQty >= item.orderedQty - 1e-9)
    ? 'received'
    : 'partially_received';
}
