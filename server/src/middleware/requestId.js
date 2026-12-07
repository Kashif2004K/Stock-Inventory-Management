import crypto from 'node:crypto';

/**
 * Attaches a stable correlation ID to each request and echoes X-Request-Id.
 */
export function requestIdMiddleware(req, res, next) {
  const incoming = req.get('X-Request-Id');
  const requestId = incoming && incoming.trim().length <= 128 ? incoming.trim() : crypto.randomUUID();
  req.id = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
}
