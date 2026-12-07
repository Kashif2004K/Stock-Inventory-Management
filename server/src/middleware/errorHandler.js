import mongoose from 'mongoose';
import { ZodError } from 'zod';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../shared/errors/AppError.js';

export function notFoundHandler(req, _res, next) {
  next(new NotFoundError(`Route ${req.method} ${req.originalUrl} not found.`));
}

function normalizeError(err) {
  if (err instanceof AppError) {
    return err;
  }

  if (err instanceof ZodError) {
    return new ValidationError('Request validation failed.', {
      issues: err.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message
      }))
    });
  }

  if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) {
    return new ValidationError('Malformed JSON request body.');
  }

  if (err instanceof mongoose.Error.ValidationError) {
    const fields = Object.entries(err.errors).map(([field, detail]) => ({
      field,
      message: detail.message
    }));
    return new ValidationError('Database validation failed.', { fields });
  }

  if (err instanceof mongoose.Error.CastError) {
    return new ValidationError(`Invalid identifier for field "${err.path}".`, {
      field: err.path
    });
  }

  if (err?.code === 11000) {
    const keys = err.keyPattern ? Object.keys(err.keyPattern) : [];
    return new ConflictError('A record with these unique values already exists.', 'CONFLICT', {
      fields: keys
    });
  }

  return new AppError('An unexpected internal error occurred.', {
    statusCode: 500,
    code: 'INTERNAL_ERROR'
  });
}

export function errorHandler(err, req, res, _next) {
  const normalized = normalizeError(err);

  if (normalized.statusCode >= 500) {
    console.error('[error]', {
      requestId: req.id,
      method: req.method,
      path: req.originalUrl,
      message: err?.message || 'Unknown error'
    });
  }

  res.status(normalized.statusCode).json({
    success: false,
    error: {
      code: normalized.code,
      message: normalized.message,
      details: normalized.details || {}
    }
  });
}
