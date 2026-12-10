import { describe, expect, it } from 'vitest';
import { hasValidScale, roundHalfUp } from '../../src/shared/utils/quantity.js';
import { nextAverageCost } from '../../src/modules/inventory/costing.js';

describe('M2 quantity precision and MWAC costing', () => {
  it('allows integers only for piece/box/pack and up to 3 decimals for kg/litre/meter', () => {
    expect(hasValidScale(3, 'piece')).toBe(true);
    expect(hasValidScale(3.5, 'piece')).toBe(false);
    expect(hasValidScale(1.234, 'kg')).toBe(true);
    expect(hasValidScale(1.2345, 'kg')).toBe(false);
    expect(hasValidScale(0.001, 'litre')).toBe(true);
    expect(hasValidScale(2.5, 'meter')).toBe(true);
  });

  it('uses the incoming unit cost when the balance is empty', () => {
    expect(
      nextAverageCost({ quantityOnHand: 0, averageCost: 0, incomingQty: 4, incomingUnitCost: 250 })
    ).toBe(250);
  });

  it('rounds the weighted average half-up to integer minor units', () => {
    // (10 * 100 + 3 * 150) / 13 = 111.538...
    expect(
      nextAverageCost({ quantityOnHand: 10, averageCost: 100, incomingQty: 3, incomingUnitCost: 150 })
    ).toBe(112);
    // Exact .5 rounds up: (2 * 100 + 2 * 101) / 4 = 100.5
    expect(
      nextAverageCost({ quantityOnHand: 2, averageCost: 100, incomingQty: 2, incomingUnitCost: 101 })
    ).toBe(101);
    expect(roundHalfUp(100.4)).toBe(100);
  });
});
