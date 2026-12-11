import { describe, expect, it } from 'vitest';
import { resolveDateRange } from '../../src/modules/reports/report.service.js';

const DAY = 24 * 60 * 60 * 1000;

describe('M5 report date ranges', () => {
  it('defaults to the last 90 days', () => {
    const to = new Date('2026-06-30T12:00:00.000Z');
    const { from } = resolveDateRange({ to: to.toISOString() });
    expect(from.toISOString()).toBe(new Date(to.getTime() - 90 * DAY).toISOString());
  });

  it('accepts an explicit range', () => {
    const { from, to } = resolveDateRange({
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-02-01T00:00:00.000Z'
    });
    expect(from.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    expect(to.toISOString()).toBe('2026-02-01T00:00:00.000Z');
  });

  it('rejects inverted ranges', () => {
    expect(() =>
      resolveDateRange({
        from: '2026-02-01T00:00:00.000Z',
        to: '2026-01-01T00:00:00.000Z'
      })
    ).toThrow(/before the end/i);
  });

  it('caps ranges at 366 days', () => {
    expect(() =>
      resolveDateRange({
        from: '2025-01-01T00:00:00.000Z',
        to: '2026-06-01T00:00:00.000Z'
      })
    ).toThrow(/capped/i);
  });

  it('rejects unparseable dates', () => {
    expect(() => resolveDateRange({ from: 'not-a-date', to: '2026-01-01' })).toThrow(
      /invalid date/i
    );
  });
});
