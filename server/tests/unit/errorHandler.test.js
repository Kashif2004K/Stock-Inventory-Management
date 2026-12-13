import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { errorHandler, notFoundHandler } from '../../src/middleware/errorHandler.js';
import { requestIdMiddleware } from '../../src/middleware/requestId.js';
import { BusinessRuleError, ValidationError } from '../../src/shared/errors/AppError.js';

function createTestErrorApp() {
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware);

  app.get('/validation', () => {
    throw new ValidationError('Invalid SKU format.', { field: 'sku' });
  });

  app.get('/business-rule', () => {
    throw new BusinessRuleError('Insufficient stock.', 'INSUFFICIENT_STOCK', { available: 2 });
  });

  app.post('/zod', (req, res) => {
    const schema = z.object({ quantity: z.number().positive() });
    schema.parse(req.body);
    res.json({ success: true });
  });

  app.get('/unexpected', () => {
    throw new Error('Sensitive database connection string leak');
  });

  app.get('/syntax-error', () => {
    throw new SyntaxError('Unexpected token in service code');
  });

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

describe('errorHandler and response contract', () => {
  const app = createTestErrorApp();

  it('formats ValidationError with 400 and details', async () => {
    const res = await request(app).get('/validation');
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Invalid SKU format.',
        details: { field: 'sku' }
      }
    });
  });

  it('formats BusinessRuleError with 422', async () => {
    const res = await request(app).get('/business-rule');
    expect(res.status).toBe(422);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'INSUFFICIENT_STOCK',
        message: 'Insufficient stock.',
        details: { available: 2 }
      }
    });
  });

  it('maps ZodError to 400 VALIDATION_ERROR', async () => {
    const res = await request(app).post('/zod').send({ quantity: -5 });
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.issues.length).toBeGreaterThan(0);
  });

  it('masks unexpected errors as 500 INTERNAL_ERROR without leaking message', async () => {
    const res = await request(app).get('/unexpected');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected internal error occurred.',
        details: {}
      }
    });
  });

  it('returns 500 for a programming SyntaxError (not malformed JSON)', async () => {
    const res = await request(app).get('/syntax-error');
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
  });
});
