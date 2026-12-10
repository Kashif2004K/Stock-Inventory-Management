import { rateLimit } from 'express-rate-limit';
import { AppError } from '../shared/errors/AppError.js';

export function createAuthRateLimit(limit) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    handler(_req, _res, next) {
      next(new AppError('Too many authentication attempts. Try again later.', {
        statusCode: 429,
        code: 'RATE_LIMITED'
      }));
    }
  });
}
