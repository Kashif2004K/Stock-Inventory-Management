import { describe, expect, it } from 'vitest';
import {
  computeCountVariance,
  requiresReconciliation,
  sumInterveningByProduct
} from '../../src/modules/stock-counts/stock-count.rules.js';

describe('M4 stock count rules', () => {
  it('computes variance at the unit precision', () => {
    expect(
      computeCountVariance({ countedQty: 8, systemQtyAtStart: 10, unitOfMeasure: 'piece' })
    ).toBe(-2);
    expect(
      computeCountVariance({ countedQty: 5.5, systemQtyAtStart: 5, unitOfMeasure: 'kg' })
    ).toBe(0.5);
    expect(
      computeCountVariance({ countedQty: 0.1 + 0.2, systemQtyAtStart: 0, unitOfMeasure: 'litre' })
    ).toBe(0.3);
  });

  it('rejects missing quantities', () => {
    expect(() =>
      computeCountVariance({ countedQty: null, systemQtyAtStart: 1, unitOfMeasure: 'piece' })
    ).toThrow();
  });

  it('nets intervening movements per product', () => {
    const totals = sumInterveningByProduct([
      { productId: { toString: () => 'a' }, quantityDelta: 2 },
      { productId: { toString: () => 'a' }, quantityDelta: -1 },
      { productId: { toString: () => 'b' }, quantityDelta: 0.5 }
    ]);
    expect(totals.get('a')).toBe(1);
    expect(totals.get('b')).toBe(0.5);
    expect(totals.get('c')).toBeUndefined();
  });

  it('requires a reconciliation note only when movements intervened', () => {
    expect(
      requiresReconciliation({ interveningMovementsDetected: true, reconciliationNote: '' })
    ).toBe(true);
    expect(
      requiresReconciliation({ interveningMovementsDetected: true, reconciliationNote: '  ' })
    ).toBe(true);
    expect(
      requiresReconciliation({ interveningMovementsDetected: true, reconciliationNote: 'Counted after delivery' })
    ).toBe(false);
    expect(
      requiresReconciliation({ interveningMovementsDetected: false, reconciliationNote: '' })
    ).toBe(false);
  });
});
