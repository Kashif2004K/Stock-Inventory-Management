import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';

describe('app HTTP contract and health routes', () => {
  it('returns 200 ok when DB is connected as a replica set', async () => {
    const app = createApp({
      allowedOrigins: ['http://localhost:5173'],
      dbHealthCheck: async () => ({
        connected: true,
        replicaSet: true,
        replicaSetName: 'atlas-rs0'
      })
    });

    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('ok');
    expect(res.body.data.db).toEqual({
      connected: true,
      replicaSet: true,
      replicaSetName: 'atlas-rs0'
    });
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('returns 503 degraded when DB is disconnected or not a replica set', async () => {
    const app = createApp({
      allowedOrigins: ['http://localhost:5173'],
      dbHealthCheck: async () => ({
        connected: false,
        replicaSet: false,
        replicaSetName: null
      })
    });

    const res = await request(app).get('/health');
    expect(res.status).toBe(503);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('degraded');
  });

  it('returns 404 NOT_FOUND in standard envelope for unknown routes', async () => {
    const app = createApp({
      allowedOrigins: ['http://localhost:5173'],
      dbHealthCheck: async () => ({ connected: true, replicaSet: true, replicaSetName: 'rs0' })
    });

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
    const app = createApp({
      allowedOrigins: ['http://localhost:5173'],
      dbHealthCheck: async () => ({ connected: true, replicaSet: true, replicaSetName: 'rs0' })
    });

    const res = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://untrusted.example.com');
    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('CORS_FORBIDDEN');
  });
});
