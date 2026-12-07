import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { setupTestDb, teardownTestDb } from '../helpers/testDb.js';

describe('M0 foundation health and replica-set transactions', () => {
  const app = createApp({ allowedOrigins: ['http://localhost:5173'] });

  beforeAll(async () => {
    await setupTestDb();
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  it('returns 200 ok on GET /health and GET /api/v1/health with replicaSet enabled', async () => {
    const rootRes = await request(app).get('/health');
    expect(rootRes.status).toBe(200);
    expect(rootRes.body.success).toBe(true);
    expect(rootRes.body.data.status).toBe('ok');
    expect(rootRes.body.data.db.connected).toBe(true);
    expect(rootRes.body.data.db.replicaSet).toBe(true);
    expect(rootRes.headers['x-request-id']).toBeTruthy();

    const v1Res = await request(app).get('/api/v1/health');
    expect(v1Res.status).toBe(200);
    expect(v1Res.body.data.status).toBe('ok');
  });

  it('supports Mongoose multi-document transactions on the test replica set', async () => {
    const TestRecord =
      mongoose.models.M0TxCheck ||
      mongoose.model('M0TxCheck', new mongoose.Schema({ name: String }));

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await TestRecord.create([{ name: 'committed' }], { session });
      });
    } finally {
      await session.endSession();
    }

    const found = await TestRecord.findOne({ name: 'committed' }).lean();
    expect(found).toBeTruthy();
  });

  it('returns 404 NOT_FOUND in standard envelope for unknown routes', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: 'Route GET /api/v1/does-not-exist not found.',
        details: {}
      }
    });
  });

  it('blocks disallowed browser origins with 403 CORS_FORBIDDEN', async () => {
    const res = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://untrusted.example.com');
    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('CORS_FORBIDDEN');
  });
});
