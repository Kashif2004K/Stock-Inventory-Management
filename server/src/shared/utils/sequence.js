import { Counter } from '../models/Counter.js';

const UPSERT_RETRIES = 3;

/**
 * Increments and returns the next value for a business-scoped sequence.
 * Runs outside posting transactions: gaps are harmless, duplicate numbers are not.
 */
export async function nextSequence(businessId, sequenceName) {
  for (let attempt = 1; attempt <= UPSERT_RETRIES; attempt += 1) {
    try {
      const counter = await Counter.findOneAndUpdate(
        { businessId, sequenceName },
        { $inc: { seq: 1 } },
        { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true }
      );
      return counter.seq;
    } catch (error) {
      // Two first-time upserts can race on the unique index; retry the increment.
      if (error?.code !== 11000 || attempt === UPSERT_RETRIES) throw error;
    }
  }
  throw new Error(`Unable to allocate a sequence number for ${sequenceName}.`);
}

export function formatDocumentNumber(prefix, seq, width = 6) {
  return `${prefix}-${String(seq).padStart(width, '0')}`;
}
