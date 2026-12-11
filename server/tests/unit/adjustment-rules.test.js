import { describe, expect, it } from 'vitest';
import {
  adjustmentValueMinor,
  assertAdjustmentSign,
  movementTypeForAdjustment,
  requiresApproval
} from '../../src/modules/adjustments/adjustment.rules.js';

function item(quantityDelta, productSku = 'SKU-1') {
  return { quantityDelta, productSku, unitCost: null };
}

describe('M4 adjustment rules', () => {
  it('enforces reason sign rules', () => {
    expect(() => assertAdjustmentSign('damage', [item(-1), item(-0.5)])).not.toThrow();
    expect(() => assertAdjustmentSign('damage', [item(1)])).toThrow(/damage/);
    expect(() => assertAdjustmentSign('loss', [item(0)])).toThrow();
    expect(() => assertAdjustmentSign('found', [item(2)])).not.toThrow();
    expect(() => assertAdjustmentSign('found', [item(-2)])).toThrow(/found/);
    expect(() => assertAdjustmentSign('correction', [item(1), item(-1)])).not.toThrow();
    expect(() => assertAdjustmentSign('other', [item(-2)])).not.toThrow();
  });

  it('maps signed deltas to movement types', () => {
    expect(movementTypeForAdjustment(2)).toBe('adjustment_in');
    expect(movementTypeForAdjustment(-2)).toBe('adjustment_out');
  });

  it('requires approval for sensitive reasons regardless of value', () => {
    const settings = {
      adjustmentApprovalThresholdMinor: 100000,
      sensitiveAdjustmentReasons: ['damage', 'loss']
    };
    expect(requiresApproval({ reasonCode: 'damage', valueMinor: 1, settings })).toBe(true);
    expect(requiresApproval({ reasonCode: 'found', valueMinor: 1, settings })).toBe(false);
  });

  it('requires approval at or above a non-zero value threshold', () => {
    const settings = {
      adjustmentApprovalThresholdMinor: 5000,
      sensitiveAdjustmentReasons: []
    };
    expect(requiresApproval({ reasonCode: 'correction', valueMinor: 4999, settings })).toBe(false);
    expect(requiresApproval({ reasonCode: 'correction', valueMinor: 5000, settings })).toBe(true);
    expect(
      requiresApproval({
        reasonCode: 'correction',
        valueMinor: 999999,
        settings: { adjustmentApprovalThresholdMinor: 0, sensitiveAdjustmentReasons: [] }
      })
    ).toBe(false);
  });

  it('values absolute quantity changes with snapshot, average, or base cost', () => {
    const items = [
      { ...item(-3), unitCost: 100 },
      { ...item(2), unitCost: null }
    ];
    expect(adjustmentValueMinor(items, (entry) => entry.unitCost ?? 250)).toBe(800);
    expect(adjustmentValueMinor([{ ...item(1.5), unitCost: null }], () => 333)).toBe(500);
  });
});
