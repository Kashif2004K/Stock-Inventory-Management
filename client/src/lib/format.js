/** Money is stored as integer minor units; these helpers convert for display/input. */
export function formatMoney(minorUnits, currency = 'USD') {
  const value = Number.isFinite(minorUnits) ? minorUnits / 100 : 0;
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

/** Renders integer minor units for a money input, e.g. 1234 -> "12.34". */
export function formatMoneyInput(minorUnits) {
  return (Number.isFinite(minorUnits) ? minorUnits / 100 : 0).toFixed(2);
}

/** Accepts "12.34" and returns 1234 minor units, or null when the input is invalid/empty. */
export function parseMoneyToMinor(input) {
  const value = String(input ?? '').trim();
  if (!value) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return null;
  return Math.round(Number(value) * 100);
}

export function formatQuantity(quantity, unitOfMeasure) {
  return `${quantity} ${unitOfMeasure}`;
}

export function formatDateTime(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}
