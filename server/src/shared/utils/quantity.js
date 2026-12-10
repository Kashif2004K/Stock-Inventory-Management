/**
 * Quantity precision rules for each unit of measure.
 * Keep this in sync with docs/domain-model.md.
 */
export const UNIT_SCALES = Object.freeze({
  piece: 0,
  box: 0,
  pack: 0,
  kg: 3,
  litre: 3,
  meter: 3
});

export const UNIT_OF_MEASURE_OPTIONS = Object.keys(UNIT_SCALES);

export function unitScale(unitOfMeasure) {
  const scale = UNIT_SCALES[unitOfMeasure];
  if (scale === undefined) {
    throw new Error(`Unknown unit of measure: ${unitOfMeasure}`);
  }
  return scale;
}

/**
 * True when `value` has no more decimal places than the unit allows.
 * Uses a small tolerance so values like 0.1 + 0.2 are not rejected by IEEE-754 noise.
 */
export function hasValidScale(value, unitOfMeasure) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const factor = 10 ** unitScale(unitOfMeasure);
  const scaled = value * factor;
  return Number.isSafeInteger(Math.round(scaled)) && Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

/** Half-up rounding to integer minor units (all inputs are non-negative). */
export function roundHalfUp(value) {
  return Math.round(value);
}

/** Snaps a quantity to the precision the unit allows, removing IEEE-754 accumulation noise. */
export function roundToScale(value, unitOfMeasure) {
  const factor = 10 ** unitScale(unitOfMeasure);
  return Math.round(value * factor) / factor;
}

export function isIntegerMinorUnits(value) {
  return Number.isSafeInteger(value) && value >= 0;
}
