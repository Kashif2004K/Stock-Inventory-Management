import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { AuditLog } from '../../src/modules/audit/models/AuditLog.js';
import { setupTestDb, teardownTestDb } from '../helpers/testDb.js';

const app = createApp({ allowedOrigins: ['http://localhost:5173'] });

function registrationPayload(label) {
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

async function registerOwner(agent, label) {
  const response = await agent.post('/api/v1/auth/register').send(registrationPayload(label));
  expect(response.status).toBe(201);
  return response.body.data.business.id;
}

async function createStore(agent, code = `S-${randomUUID().slice(0, 8)}`) {
  const response = await agent.post('/api/v1/stores').send({ name: `Store ${code}`, code });
  expect(response.status).toBe(201);
  return response.body.data.store;
}

function productPayload(overrides = {}) {
  return {
    name: 'Arabica Beans',
    sku: `sku-${randomUUID().slice(0, 8)}`,
    barcode: '',
    unitOfMeasure: 'kg',
    baseCost: 1250,
    sellingPrice: 2000,
    reorderLevel: 5,
    ...overrides
  };
}

describe('M2 catalog and store management', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  it('creates and updates stores with normalized unique codes', async () => {
    const owner = request.agent(app);
    await registerOwner(owner, 'store');

    const created = await owner.post('/api/v1/stores').send({ name: 'Main Street', code: 'ms-1' });
    expect(created.status).toBe(201);
    expect(created.body.data.store.code).toBe('MS-1');

    const duplicate = await owner.post('/api/v1/stores').send({ name: 'Duplicate', code: 'MS-1' });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('STORE_CODE_EXISTS');

    const updated = await owner
      .patch(`/api/v1/stores/${created.body.data.store.id}`)
      .send({ name: 'Main Street Renamed', isActive: false });
    expect(updated.status).toBe(200);
    expect(updated.body.data.store.isActive).toBe(false);

    const activeOnly = await owner.get('/api/v1/stores');
    expect(activeOnly.body.data.stores).toHaveLength(0);
    const withInactive = await owner.get('/api/v1/stores?includeInactive=true');
    expect(withInactive.body.data.stores).toHaveLength(1);
  });

  it('normalizes SKU, enforces uniqueness including deactivated products, and blocks invalid precision', async () => {
    const owner = request.agent(app);
    await registerOwner(owner, 'product');

    const category = await owner.post('/api/v1/categories').send({ name: 'Coffee' });
    expect(category.status).toBe(201);

    const payload = productPayload({ categoryId: category.body.data.category.id });
    const created = await owner.post('/api/v1/products').send(payload);
    expect(created.status).toBe(201);
    expect(created.body.data.product.sku).toBe(payload.sku.toUpperCase());

    const duplicate = await owner.post('/api/v1/products').send({ ...payload, sku: payload.sku.toLowerCase() });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('SKU_EXISTS');

    const deactivated = await owner
      .patch(`/api/v1/products/${created.body.data.product.id}`)
      .send({ isActive: false });
    expect(deactivated.status).toBe(200);

    const reservedSku = await owner.post('/api/v1/products').send({ ...payload, name: 'Reuse attempt' });
    expect(reservedSku.status).toBe(409);

    const invalidPrecision = await owner
      .post('/api/v1/products')
      .send(productPayload({ unitOfMeasure: 'piece', reorderLevel: 0.5 }));
    expect(invalidPrecision.status).toBe(422);
    expect(invalidPrecision.body.error.code).toBe('PRECISION_ERROR');
  });

  it('denies catalog writes to clerks and hides other businesses’ records', async () => {
    const owner = request.agent(app);
    await registerOwner(owner, 'scope');
    const store = await createStore(owner);
    const product = await owner.post('/api/v1/products').send(productPayload());
    expect(product.status).toBe(201);

    const invitation = await owner.post('/api/v1/users/invitations').send({
      email: `clerk-${randomUUID().slice(0, 12)}@example.test`,
      role: 'clerk',
      storeIds: [store.id]
    });
    expect(invitation.status).toBe(201);

    const clerk = request.agent(app);
    const accepted = await clerk.post('/api/v1/auth/invitations/accept').send({
      token: invitation.body.data.token,
      name: 'Clerk User',
      password: 'another secure password 456'
    });
    expect(accepted.status).toBe(201);

    expect((await clerk.get('/api/v1/products')).status).toBe(200);
    expect((await clerk.post('/api/v1/products').send(productPayload())).status).toBe(403);

    const otherOwner = request.agent(app);
    await registerOwner(otherOwner, 'other');
    const hidden = await otherOwner.get(`/api/v1/products/${product.body.data.product.id}`);
    expect(hidden.status).toBe(404);
    expect((await otherOwner.get(`/api/v1/stores/${store.id}`)).status).toBe(404);
  });

  it('records audit entries for catalog, store, membership, and business changes', async () => {
    const owner = request.agent(app);
    const businessId = await registerOwner(owner, 'audit');
    const store = await createStore(owner);

    const category = await owner.post('/api/v1/categories').send({ name: 'Audit category' });
    expect(category.status).toBe(201);
    await owner.patch(`/api/v1/categories/${category.body.data.category.id}`).send({ isActive: false });

    const product = await owner.post('/api/v1/products').send(productPayload());
    expect(product.status).toBe(201);
    await owner
      .patch(`/api/v1/products/${product.body.data.product.id}`)
      .send({ sellingPrice: 2500 });

    await owner.patch(`/api/v1/stores/${store.id}`).send({ name: 'Audit store renamed' });

    const supplier = await owner.post('/api/v1/suppliers').send({ name: 'Audit supplier' });
    expect(supplier.status).toBe(201);
    await owner.patch(`/api/v1/suppliers/${supplier.body.data.supplier.id}`).send({ phone: '555-0100' });

    expect((await owner.patch('/api/v1/business').send({ name: 'Audit renamed business' })).status).toBe(200);

    const clerkEmail = `audit-clerk-${randomUUID().slice(0, 12)}@example.test`;
    const invitation = await owner.post('/api/v1/users/invitations').send({
      email: clerkEmail,
      role: 'clerk',
      storeIds: [store.id]
    });
    expect(invitation.status).toBe(201);

    const clerk = request.agent(app);
    const accepted = await clerk.post('/api/v1/auth/invitations/accept').send({
      token: invitation.body.data.token,
      name: 'Audit Clerk',
      password: 'another secure password 456'
    });
    expect(accepted.status).toBe(201);

    const listed = await owner.get('/api/v1/users');
    const invitationUser = listed.body.data.users.find((user) => user.email === clerkEmail);
    expect(invitationUser).toBeTruthy();

    expect(
      (
        await owner.patch(`/api/v1/users/${invitationUser.id}/role`).send({
          role: 'viewer',
          storeIds: [store.id]
        })
      ).status
    ).toBe(200);
    expect(
      (await owner.patch(`/api/v1/users/${invitationUser.id}/status`).send({ status: 'disabled' })).status
    ).toBe(200);

    const actions = await AuditLog.find({ businessId }).distinct('action');
    expect(actions).toEqual(
      expect.arrayContaining([
        'store.created',
        'store.updated',
        'category.created',
        'category.updated',
        'product.created',
        'product.updated',
        'supplier.created',
        'supplier.updated',
        'business.updated',
        'user.invited',
        'user.role_changed',
        'user.status_changed'
      ])
    );
  });
});
