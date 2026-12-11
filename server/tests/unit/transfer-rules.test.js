import { describe, expect, it } from 'vitest';
import {
  inTransitQuantity,
  isItemFullyAccounted,
  remainingToReceive,
  statusAfterTransferReceipt
} from '../../src/modules/transfers/transfer.rules.js';

function item(overrides = {}) {
  return {
    unitOfMeasure: 'piece',
    dispatchedQty: 10,
    receivedQty: 0,
    discrepancyQty: 0,
    ...overrides
  };
}

describe('M4 transfer rules', () => {
  it('derives in-transit quantity from item quantities', () => {
    expect(inTransitQuantity(item({ receivedQty: 3 }))).toBe(7);
    expect(inTransitQuantity(item({ receivedQty: 7, discrepancyQty: 3 }))).toBe(0);
    expect(inTransitQuantity(item({ receivedQty: 2, discrepancyQty: 8 }))).toBe(0);
    expect(remainingToReceive(item({ receivedQty: 4 }))).toBe(6);
  });

  it('rounds derived quantities to the unit precision', () => {
    expect(
      inTransitQuantity({
        unitOfMeasure: 'kg',
        dispatchedQty: 1.5,
        receivedQty: 0.1,
        discrepancyQty: 0.2
      })
    ).toBe(1.2);
  });

  it('treats a line as fully accounted once received plus discrepancy covers dispatch', () => {
    expect(isItemFullyAccounted(item({ receivedQty: 10 }))).toBe(true);
    expect(isItemFullyAccounted(item({ receivedQty: 7, discrepancyQty: 3 }))).toBe(true);
    expect(isItemFullyAccounted(item({ receivedQty: 7 }))).toBe(false);
    expect(isItemFullyAccounted(item({ receivedQty: 9.999, unitOfMeasure: 'kg' }))).toBe(false);
  });

  it('marks the transfer received only when every line is fully accounted', () => {
    expect(statusAfterTransferReceipt([item({ receivedQty: 10 }), item({ receivedQty: 4 })])).toBe(
      'partially_received'
    );
    expect(
      statusAfterTransferReceipt([
        item({ receivedQty: 10 }),
        item({ receivedQty: 4, discrepancyQty: 6 })
      ])
    ).toBe('received');
  });
});
