import { createHash } from 'node:crypto';
import { ConflictError, ValidationError } from '../../shared/errors/AppError.js';
import { IdempotencyRecord } from './models/IdempotencyRecord.js';

const TTL_MS = 24 * 60 * 60 * 1000;

/** Deterministic JSON so equivalent payloads hash identically regardless of key order. */
function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function requestHashFor(payload) {
  return createHash('sha256').update(stableStringify(payload)).digest('hex');
}

export function requireIdempotencyKey(req) {
  const header = req.get('Idempotency-Key');
  if (!header || !header.trim()) {
    throw new ValidationError('This request requires an Idempotency-Key header.', {
      header: 'Idempotency-Key'
    });
  }
  const key = header.trim();
  if (key.length < 8 || key.length > 200) {
    throw new ValidationError('Idempotency-Key must be between 8 and 200 characters.', {
      header: 'Idempotency-Key'
    });
  }
  return key;
}

/**
 * Runs `handler` at most once per {businessId, key, method, route}.
 * Replays the stored response for identical payloads; rejects a reused key with a
 * different payload. Failed attempts release the key so the caller can retry.
 */
export async function runIdempotent({
  businessId,
  key,
  method,
  route,
  payload,
  handler
}) {
  const requestHash = requestHashFor(payload);
  const identity = { businessId, key, method, route };

  let record;
  try {
    record = await IdempotencyRecord.create({
      ...identity,
      requestHash,
      status: 'in_progress',
      expiresAt: new Date(Date.now() + TTL_MS)
    });
  } catch (error) {
    if (error?.code !== 11000) throw error;

    const existing = await IdempotencyRecord.findOne(identity).lean();
    if (!existing) {
      throw new ConflictError(
        'This Idempotency-Key is already being processed. Retry shortly.',
        'IDEMPOTENCY_CONFLICT'
      );
    }
    if (existing.requestHash !== requestHash) {
      throw new ConflictError(
        'This Idempotency-Key was already used with a different request payload.',
        'IDEMPOTENCY_CONFLICT'
      );
    }
    if (existing.status === 'completed') {
      return { status: existing.responseStatus, body: existing.responseBody, replayed: true };
    }
    throw new ConflictError(
      'This Idempotency-Key is already being processed. Retry shortly.',
      'IDEMPOTENCY_CONFLICT'
    );
  }

  try {
    const result = await handler();
    await IdempotencyRecord.updateOne(
      { _id: record._id },
      {
        $set: {
          status: 'completed',
          responseStatus: result.status,
          responseBody: result.body
        }
      }
    );
    return { ...result, replayed: false };
  } catch (error) {
    await IdempotencyRecord.deleteOne({ _id: record._id }).catch(() => {});
    throw error;
  }
}
