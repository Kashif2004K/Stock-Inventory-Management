import { describe, expect, it } from 'vitest';
import {
  applyReceiptLines,
  lineTotalFor,
  remainingQuantity,
  statusAfterReceipt,
  totalsFor
} from '../../src/modules/purchase-orders/purchase-order.rules.js';

function item(overrides = {}) {
  return {
    productId: { toString: () => 'p1' },
    productSku: 'SKU-1',
    unitOfMeasure: 'piece',
    orderedQty: 10,
    receivedQty: 0,
    unitCost: 500,
    lineTotal: 5000,
    ...overrides
  };
}

describe('M3 purchase order rules', () => {
  it('derives remaining quantity and snaps fractional quantities to unit precision', () => {
    expect(remainingQuantity({ orderedQty: 10, receivedQty: 4, unitOfMeasure: 'piece' })).toBe(6);
    expect(
      remainingQuantity({ orderedQty: 2.5, receivedQty: 1.25, unitOfMeasure: 'kg' })
    ).toBe(1.25);
    expect(
      remainingQuantity({ orderedQty: 1, receivedQty: 1, unitOfMeasure: 'piece' })
    ).toBe(0);
  });

  it('rounds line totals half-up to integer minor units', () => {
    expect(lineTotalFor(3, 1250)).toBe(3750);
    expect(lineTotalFor(1.5, 333)).toBe(500); // 499.5 -> 500
    expect(lineTotalFor(0.333, 1000)).toBe(333);
  });

  it('computes totals and refuses a discount larger than the order', () => {
    const items = [{ lineTotal: 1000 }, { lineTotal: 2500 }];
    expect(totalsFor(items, { taxTotal: 250, discountTotal: 100 })).toEqual({
      subtotal: 3500,
      taxTotal: 250,
      discountTotal: 100,
      grandTotal: 3650
    });
    expect(() => totalsFor(items, { discountTotal: 4000 })).toThrow(/discount/i);
  });

  it('accumulates partial receipts, blocks over-receipt and flips status at completion', () => {
    const items = [item()];

    applyReceiptLines(items, [{ productId: 'p1', receivedQty: 4 }]);
    expect(items[0].receivedQty).toBe(4);
    expect(statusAfterReceipt(items)).toBe('partially_received');

    expect(() =>
      applyReceiptLines(items, [{ productId: 'p1', receivedQty: 7 }])
    ).toThrow(/only 6 remains/);

    applyReceiptLines(items, [{ productId: 'p1', receivedQty: 6 }]);
    expect(items[0].receivedQty).toBe(10);
    expect(statusAfterReceipt(items)).toBe('received');
  });

  it('rejects receipt lines that are not on the order and duplicate lines', () => {
    const items = [item()];
    expect(() => applyReceiptLines(items, [{ productId: 'other', receivedQty: 1 }])).toThrow(
      /does not belong/
    );
    expect(() =>
      applyReceiptLines(items, [
        { productId: 'p1', receivedQty: 1 },
        { productId: 'p1', receivedQty: 2 }
      ])
    ).toThrow(/repeat/);
  });

  it('enforces unit precision on received quantities', () => {
    const items = [item({ unitOfMeasure: 'piece' })];
    expect(() => applyReceiptLines(items, [{ productId: 'p1', receivedQty: 1.5 }])).toThrow(
      /precision/i
    );
  });
});
