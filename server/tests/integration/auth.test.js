import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { setupTestDb, teardownTestDb } from '../helpers/testDb.js';
import { Store } from '../../src/modules/stores/models/Store.js';

const app = createApp({ allowedOrigins: ['http://localhost:5173'] });

function registrationPayload(label = 'auth') {
  const suffix = randomUUID().slice(0, 12);
  return {
    name: `${label} owner`,
    email: `${label}-${suffix}@example.test`,
    password: 'a secure password 123',
    businessName: `${label} business ${suffix}`,
    currency: 'USD',
    timezone: 'UTC'
  };
}

describe('M1 authentication and tenant isolation', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  it('registers a business owner, authenticates the session, and logs out', async () => {
    const agent = request.agent(app);
    const input = registrationPayload();
    const registered = await agent.post('/api/v1/auth/register').send(input);

    expect(registered.status).toBe(201);
    expect(registered.headers['set-cookie'][0]).toContain('HttpOnly');
    expect(registered.body.data.user.email).toBe(input.email);
    expect(registered.body.data.membership.role).toBe('owner');
    expect(registered.body.data).not.toHaveProperty('user.passwordHash');

    const currentUser = await agent.get('/api/v1/auth/me');
    expect(currentUser.status).toBe(200);
    expect(currentUser.body.data.business.id).toBe(registered.body.data.business.id);

    const logout = await agent.post('/api/v1/auth/logout');
    expect(logout.status).toBe(200);
    expect((await agent.get('/api/v1/auth/me')).status).toBe(401);

    const login = await request(app).post('/api/v1/auth/login').send({
      email: input.email,
      password: input.password
    });
    expect(login.status).toBe(200);

    const invalidLogin = await request(app).post('/api/v1/auth/login').send({
      email: input.email,
      password: 'wrong password'
    });
    expect(invalidLogin.status).toBe(401);
    expect(invalidLogin.body.error.message).toBe('Email or password is incorrect.');
  });

  it('accepts a scoped invitation and prevents cross-business or out-of-store access', async () => {
    const ownerAgent = request.agent(app);
    const ownerResponse = await ownerAgent
      .post('/api/v1/auth/register')
      .send(registrationPayload('inviter'));
    expect(ownerResponse.status).toBe(201);
    const businessId = ownerResponse.body.data.business.id;

    const stores = await Store.create([
      { businessId, name: 'Assigned Store', code: 'AS-1' },
      { businessId, name: 'Other Store', code: 'OS-1' }
    ]);

    const invitationResponse = await ownerAgent.post('/api/v1/users/invitations').send({
      email: `manager-${randomUUID().slice(0, 12)}@example.test`,
      role: 'manager',
      storeIds: [stores[0]._id.toString()]
    });
    expect(invitationResponse.status).toBe(201);
    const token = invitationResponse.body.data.token;

    const managerAgent = request.agent(app);
    const accepted = await managerAgent.post('/api/v1/auth/invitations/accept').send({
      token,
      name: 'Store Manager',
      password: 'another secure password 456'
    });
    expect(accepted.status).toBe(201);
    expect(accepted.body.data.membership.role).toBe('manager');

    const visibleStores = await managerAgent.get('/api/v1/stores');
    expect(visibleStores.status).toBe(200);
    expect(visibleStores.body.data.stores.map((store) => store.id)).toEqual([
      stores[0]._id.toString()
    ]);
    expect(
      (await managerAgent.get(`/api/v1/stores/${stores[1]._id.toString()}`)).status
    ).toBe(404);
    expect(
      (await managerAgent.post('/api/v1/users/invitations').send({
        email: `admin-${randomUUID().slice(0, 12)}@example.test`,
        role: 'admin',
        storeIds: []
      })).status
    ).toBe(403);

    const otherOwnerAgent = request.agent(app);
    const otherOwner = await otherOwnerAgent
      .post('/api/v1/auth/register')
      .send(registrationPayload('other'));
    expect(otherOwner.status).toBe(201);
    expect(otherOwner.body.data.business.id).not.toBe(businessId);
    expect((await otherOwnerAgent.get(`/api/v1/stores/${stores[0]._id.toString()}`)).status).toBe(404);
  });

  it('rejects protected requests without a session and validates registration input', async () => {
    const unauthorized = await request(app).get('/api/v1/business');
    expect(unauthorized.status).toBe(401);

    const invalid = await request(app).post('/api/v1/auth/register').send({
      ...registrationPayload('invalid'),
      businessId: 'client-controlled'
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_ERROR');
  });
});
