import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { setupTestDb, teardownTestDb } from '../helpers/testDb.js';
import { StockMovement } from '../../src/modules/inventory/models/StockMovement.js';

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

async function seedWorkspace(agent, label) {
  const registered = await agent.post('/api/v1/auth/register').send(registrationPayload(label));
  expect(registered.status).toBe(201);
  const businessId = registered.body.data.business.id;

  const storeResponse = await agent
    .post('/api/v1/stores')
    .send({ name: 'Main Store', code: `MS-${randomUUID().slice(0, 8)}` });
  expect(storeResponse.status).toBe(201);

  const productResponse = await agent.post('/api/v1/products').send({
    name: 'Ground Coffee',
    sku: `SKU-${randomUUID().slice(0, 8)}`,
    unitOfMeasure: 'kg',
    baseCost: 900,
    sellingPrice: 1500,
    reorderLevel: 2
  });
  expect(productResponse.status).toBe(201);

  return {
    businessId,
    store: storeResponse.body.data.store,
    product: productResponse.body.data.product
  };
}

function openingBalanceBody(storeId, productId, overrides = {}) {
  return {
    storeId,
    items: [{ productId, quantity: 10, unitCostMinor: 1200, ...overrides }]
  };
}

describe('M2 opening balances and the stock ledger', () => {
  beforeAll(async () => {
    await setupTestDb();
  });

  afterAll(async () => {
    await teardownTestDb();
  });

  it('posts opening stock once, writes one immutable movement, and replays idempotently', async () => {
    const owner = request.agent(app);
    const { businessId, store, product } = await seedWorkspace(owner, 'opening');
    const key = randomUUID();
    const body = openingBalanceBody(store.id, product.id);

    const missingKey = await owner.post('/api/v1/inventory/opening-balances').send(body);
    expect(missingKey.status).toBe(400);

    const posted = await owner
      .post('/api/v1/inventory/opening-balances')
      .set('Idempotency-Key', key)
      .send(body);
    expect(posted.status).toBe(201);
    expect(posted.body.data.movements).toHaveLength(1);
    expect(posted.body.data.movements[0]).toMatchObject({
      movementType: 'opening',
      quantityDelta: 10,
      unitCost: 1200,
      balanceAfter: 10
    });

    const balances = await owner.get(`/api/v1/inventory/balances?productId=${product.id}`);
    expect(balances.status).toBe(200);
    expect(balances.body.data.balances).toHaveLength(1);
    expect(balances.body.data.balances[0]).toMatchObject({
      quantityOnHand: 10,
      averageCost: 1200,
      storeId: store.id
    });

    const replay = await owner
      .post('/api/v1/inventory/opening-balances')
      .set('Idempotency-Key', key)
      .send(body);
    expect(replay.status).toBe(201);
    expect(replay.body.meta.replayed).toBe(true);

    const movementCount = await StockMovement.countDocuments({
      businessId,
      productId: product.id,
      movementType: 'opening'
    });
    expect(movementCount).toBe(1);

    const afterReplay = await owner.get(`/api/v1/inventory/balances?productId=${product.id}`);
    expect(afterReplay.body.data.balances[0].quantityOnHand).toBe(10);

    const conflictingKeyReuse = await owner
      .post('/api/v1/inventory/opening-balances')
      .set('Idempotency-Key', key)
      .send(openingBalanceBody(store.id, product.id, { quantity: 11 }));
    expect(conflictingKeyReuse.status).toBe(409);
    expect(conflictingKeyReuse.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

    const secondOpening = await owner
      .post('/api/v1/inventory/opening-balances')
      .set('Idempotency-Key', randomUUID())
      .send(openingBalanceBody(store.id, product.id));
    expect(secondOpening.status).toBe(409);
    expect(secondOpening.body.error.code).toBe('OPENING_BALANCE_EXISTS');
  });

  it('lists the ledger read-only and rejects any attempt to modify a movement', async () => {
    const owner = request.agent(app);
    const { businessId, store, product } = await seedWorkspace(owner, 'ledger');

    const posted = await owner
      .post('/api/v1/inventory/opening-balances')
      .set('Idempotency-Key', randomUUID())
      .send(openingBalanceBody(store.id, product.id));
    expect(posted.status).toBe(201);

    const list = await owner.get(`/api/v1/inventory/movements?productId=${product.id}`);
    expect(list.status).toBe(200);
    expect(list.body.data.movements).toHaveLength(1);
    expect(list.body.data.movements[0]).toMatchObject({
      movementType: 'opening',
      storeName: store.name,
      sku: product.sku,
      quantityDelta: 10
    });

    const filtered = await owner.get('/api/v1/inventory/movements?movementType=adjustment_in');
    expect(filtered.body.data.movements).toHaveLength(0);

    const movement = await StockMovement.findOne({ businessId, productId: product.id });
    movement.note = 'tampered';
    await expect(movement.save()).rejects.toThrow(/append-only/i);
    await expect(
      StockMovement.updateOne({ _id: movement._id }, { $set: { note: 'tampered' } })
    ).rejects.toThrow(/append-only/i);
    await expect(StockMovement.deleteOne({ _id: movement._id })).rejects.toThrow(/append-only/i);
  });

  it('rejects invalid precision and enforces store scope for managers', async () => {
    const owner = request.agent(app);
    const { store, product } = await seedWorkspace(owner, 'precision');

    const invalid = await owner
      .post('/api/v1/inventory/opening-balances')
      .set('Idempotency-Key', randomUUID())
      .send(openingBalanceBody(store.id, product.id, { quantity: 1.2345 }));
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.code).toBe('PRECISION_ERROR');

    const otherStore = await owner
      .post('/api/v1/stores')
      .send({ name: 'Other Store', code: `OT-${randomUUID().slice(0, 8)}` });

    const invitation = await owner.post('/api/v1/users/invitations').send({
      email: `manager-${randomUUID().slice(0, 12)}@example.test`,
      role: 'manager',
      storeIds: [store.id]
    });
    expect(invitation.status).toBe(201);

    const manager = request.agent(app);
    const accepted = await manager.post('/api/v1/auth/invitations/accept').send({
      token: invitation.body.data.token,
      name: 'Scoped Manager',
      password: 'another secure password 456'
    });
    expect(accepted.status).toBe(201);

    const outOfScope = await manager
      .post('/api/v1/inventory/opening-balances')
      .set('Idempotency-Key', randomUUID())
      .send(openingBalanceBody(otherStore.body.data.store.id, product.id));
    expect(outOfScope.status).toBe(404);

    // Balances are scoped by storeId, not by the balance document's own _id.
    const inScopeBalance = await owner
      .post('/api/v1/inventory/opening-balances')
      .set('Idempotency-Key', randomUUID())
      .send(openingBalanceBody(store.id, product.id, { quantity: 3 }));
    expect(inScopeBalance.status).toBe(201);
    const otherBalance = await owner
      .post('/api/v1/inventory/opening-balances')
      .set('Idempotency-Key', randomUUID())
      .send(openingBalanceBody(otherStore.body.data.store.id, product.id, { quantity: 7 }));
    expect(otherBalance.status).toBe(201);

    const managerBalances = await manager.get(
      `/api/v1/inventory/balances?productId=${product.id}`
    );
    expect(managerBalances.status).toBe(200);
    expect(managerBalances.body.data.balances).toHaveLength(1);
    expect(managerBalances.body.data.balances[0]).toMatchObject({
      storeId: store.id,
      quantityOnHand: 3
    });

    const managerMovements = await manager.get(
      `/api/v1/inventory/movements?productId=${product.id}`
    );
    expect(managerMovements.body.data.movements).toHaveLength(1);
    expect(managerMovements.body.data.movements[0].storeId).toBe(store.id);
  });
});
