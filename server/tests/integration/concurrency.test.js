import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { Counter } from '../../src/shared/models/Counter.js';
import { StockBalance } from '../../src/modules/inventory/models/StockBalance.js';
import { StockMovement } from '../../src/modules/inventory/models/StockMovement.js';
import { setupTestDb, teardownTestDb } from '../helpers/testDb.js';

const app = createApp({ allowedOrigins: ['http://localhost:5173'] });
const TEST_TIMEOUT = 120000;

let owner;
let businessId;
let mainStore;
let branchStore;
let product;

function registrationPayload() {
  const suffix = randomUUID().slice(0, 12);
  return {
    name: `concurrency owner ${suffix}`,
    email: `concurrency-${suffix}@example.test`,
    password: 'a secure password 123',
    businessName: `concurrency business ${suffix}`,
    currency: 'USD',
    timezone: 'UTC'
  };
}

async function createStore(name) {
  const response = await owner
    .post('/api/v1/stores')
    .send({ name, code: `ST-${randomUUID().slice(0, 8)}` });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.data.store;
}

async function createProduct(label = 'Concurrency cups') {
  const response = await owner.post('/api/v1/products').send({
    name: label,
    sku: `CON-${randomUUID().slice(0, 8)}`,
    unitOfMeasure: 'piece',
    baseCost: 100,
    sellingPrice: 300,
    reorderLevel: 0
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.data.product;
}

async function restock(productId, quantity = 10, storeId = mainStore.id) {
  const created = await owner.post('/api/v1/adjustments').send({
    storeId,
    reasonCode: 'found',
    items: [{ productId, quantityDelta: quantity, unitCost: 100 }]
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const adjustmentId = created.body.data.adjustment.id;

  const submitted = await owner.post(`/api/v1/adjustments/${adjustmentId}/submit`);
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  expect(submitted.body.data.adjustment.status).toBe('approved');

  const posted = await owner
    .post(`/api/v1/adjustments/${adjustmentId}/post`)
    .set('Idempotency-Key', randomUUID());
  expect(posted.status, JSON.stringify(posted.body)).toBe(201);
}

async function createApprovedAdjustment(productId, delta = -1) {
  const created = await owner.post('/api/v1/adjustments').send({
    storeId: mainStore.id,
    reasonCode: 'correction',
    items: [{ productId, quantityDelta: delta, unitCost: 100 }]
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const adjustmentId = created.body.data.adjustment.id;

  const submitted = await owner.post(`/api/v1/adjustments/${adjustmentId}/submit`);
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  expect(submitted.body.data.adjustment.status).toBe('approved');
  return adjustmentId;
}

async function createDispatchedTransfer(productId, qty = 2) {
  const created = await owner.post('/api/v1/transfers').send({
    fromStoreId: mainStore.id,
    toStoreId: branchStore.id,
    items: [{ productId, requestedQty: qty }]
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const transferId = created.body.data.transfer.id;

  expect((await owner.post(`/api/v1/transfers/${transferId}/request`)).status).toBe(200);
  expect((await owner.post(`/api/v1/transfers/${transferId}/approve`)).status).toBe(200);
  const dispatched = await owner
    .post(`/api/v1/transfers/${transferId}/dispatch`)
    .set('Idempotency-Key', randomUUID());
  expect(dispatched.status, JSON.stringify(dispatched.body)).toBe(201);
  return transferId;
}

async function currentQty(storeId, productId) {
  const balance = await StockBalance.findOne({
    businessId,
    storeId,
    productId
  }).lean();
  return balance ? balance.quantityOnHand : 0;
}

describe('M6 concurrency guarantees', () => {
  beforeAll(async () => {
    await setupTestDb();

    owner = request.agent(app);
    const registered = await owner.post('/api/v1/auth/register').send(registrationPayload());
    expect(registered.status).toBe(201);
    businessId = registered.body.data.business.id;

    mainStore = await createStore('Concurrency main');
    branchStore = await createStore('Concurrency branch');
    product = await createProduct();
  }, TEST_TIMEOUT);

  afterAll(async () => {
    await teardownTestDb();
  });

  it(
    'allocates unique document numbers under concurrent creation',
    async () => {
      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          owner.post('/api/v1/transfers').send({
            fromStoreId: mainStore.id,
            toStoreId: branchStore.id,
            items: [{ productId: product.id, requestedQty: 1 }]
          })
        )
      );

      expect(responses.every((response) => response.status === 201)).toBe(true);
      const numbers = responses.map((response) => response.body.data.transfer.transferNumber);
      expect(new Set(numbers).size).toBe(numbers.length);

      const counter = await Counter.findOne({
        businessId,
        sequenceName: 'stock_transfer'
      }).lean();
      expect(counter.seq).toBeGreaterThanOrEqual(10);
    },
    TEST_TIMEOUT
  );

  it(
    'never drives stock negative when removals are posted concurrently',
    async () => {
      // Replenish stock so this test is isolated from earlier ones.
      await restock(product.id, 10);

      const adjustmentIds = await Promise.all(
        Array.from({ length: 12 }, () => createApprovedAdjustment(product.id))
      );

      const responses = await Promise.all(
        adjustmentIds.map((adjustmentId) =>
          owner
            .post(`/api/v1/adjustments/${adjustmentId}/post`)
            .set('Idempotency-Key', randomUUID())
        )
      );

      const successes = responses.filter((response) => response.status === 201);
      const failures = responses.filter((response) => response.status !== 201);
      expect(successes.length).toBeGreaterThan(0);

      for (const failure of failures) {
        expect([409, 422]).toContain(failure.status);
        expect(['VERSION_CONFLICT', 'INSUFFICIENT_STOCK', 'INVALID_STATE_TRANSITION']).toContain(
          failure.body.error.code
        );
      }

      // The invariant: stock never goes negative, and every success is matched
      // by exactly one movement.
      const balanceQty = await currentQty(mainStore.id, product.id);
      expect(balanceQty).toBe(10 - successes.length);
      expect(balanceQty).toBeGreaterThanOrEqual(0);

      const postMovements = await StockMovement.countDocuments({
        businessId,
        storeId: mainStore.id,
        productId: product.id,
        movementType: 'adjustment_out'
      });
      expect(postMovements).toBe(successes.length);
    },
    TEST_TIMEOUT
  );

  it(
    'applies a retried idempotent post only once (sequential retry)',
    async () => {
      // Replenish stock so this test is isolated.
      await restock(product.id, 1);

      const adjustmentId = await createApprovedAdjustment(product.id);
      const beforeQty = await currentQty(mainStore.id, product.id);

      const key = randomUUID();

      // First request posts the adjustment.
      const first = await owner
        .post(`/api/v1/adjustments/${adjustmentId}/post`)
        .set('Idempotency-Key', key);
      expect(first.status, JSON.stringify(first.body)).toBe(201);

      // Retry with the same key after the first request completed.
      const retry = await owner
        .post(`/api/v1/adjustments/${adjustmentId}/post`)
        .set('Idempotency-Key', key);
      expect(retry.status, JSON.stringify(retry.body)).toBe(201);
      expect(retry.body.meta.replayed).toBe(true);

      const afterQty = await currentQty(mainStore.id, product.id);
      expect(afterQty).toBe(beforeQty - 1);

      const movements = await StockMovement.countDocuments({
        businessId,
        storeId: mainStore.id,
        productId: product.id,
        sourceId: adjustmentId
      });
      expect(movements).toBe(1);
    },
    TEST_TIMEOUT
  );

  it(
    'applies a transfer receipt once when two receipts race',
    async () => {
      // Replenish stock at the source store so dispatch succeeds.
      await restock(product.id, 5);

      const transferId = await createDispatchedTransfer(product.id, 2);
      const beforeQty = await currentQty(branchStore.id, product.id);

      const receive = () =>
        owner
          .post(`/api/v1/transfers/${transferId}/receive`)
          .set('Idempotency-Key', randomUUID())
          .send({ items: [{ productId: product.id, receivedQty: 2 }] });

      const responses = await Promise.all([receive(), receive()]);
      expect(responses.some((response) => response.status === 201)).toBe(true);
      for (const response of responses) {
        if (response.status !== 201) {
          expect(response.status).toBe(409);
          expect(response.body.error.code).toBe('INVALID_STATE_TRANSITION');
        }
      }

      const afterQty = await currentQty(branchStore.id, product.id);
      expect(afterQty - beforeQty).toBe(2);

      const inbound = await StockMovement.countDocuments({
        businessId,
        storeId: branchStore.id,
        productId: product.id,
        movementType: 'transfer_in',
        sourceId: transferId
      });
      expect(inbound).toBe(1);
    },
    TEST_TIMEOUT
  );
});
