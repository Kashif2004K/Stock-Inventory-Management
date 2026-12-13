import { rateLimit } from 'express-rate-limit';
import { AppError } from '../shared/errors/AppError.js';

const WINDOW_MS = 15 * 60 * 1000;

function rateLimitHandler(_req, _res, next) {
  next(
    new AppError('Too many requests. Try again later.', {
      statusCode: 429,
      code: 'RATE_LIMITED'
    })
  );
}

export function createAuthRateLimit(limit) {
  return rateLimit({
    windowMs: WINDOW_MS,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    handler: rateLimitHandler
  });
}

/**
 * Coarse protection for state-changing requests. Authentication routes keep
 * their stricter per-route limits; this limiter bounds stock-affecting writes
 * from a single client without throttling read-only reporting traffic.
 */
export function createMutationRateLimit(limit = 200) {
  return rateLimit({
    windowMs: WINDOW_MS,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    handler: rateLimitHandler,
    skip: (req) => ['GET', 'HEAD', 'OPTIONS'].includes(req.method)
  });
}
