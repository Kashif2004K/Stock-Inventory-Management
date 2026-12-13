import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { setupTestDb, teardownTestDb } from '../helpers/testDb.js';
import { StockBalance } from '../../src/modules/inventory/models/StockBalance.js';
import { StockMovement } from '../../src/modules/inventory/models/StockMovement.js';

const app = createApp({ allowedOrigins: ['http://localhost:5173'] });
const TEST_TIMEOUT = 120000;

let owner;
let otherOwner;
let businessId;
let catalog;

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

async function seedCatalog(agent, label) {
  const store = await agent
    .post('/api/v1/stores')
    .send({ name: `${label} store`, code: `ST-${randomUUID().slice(0, 8)}` });
  expect(store.status).toBe(201);

  const cups = await agent.post('/api/v1/products').send({
    name: 'Cups',
    sku: `CUP-${randomUUID().slice(0, 8)}`,
    unitOfMeasure: 'piece',
    baseCost: 100,
    sellingPrice: 300,
    reorderLevel: 0
  });
  expect(cups.status).toBe(201);

  const beans = await agent.post('/api/v1/products').send({
    name: 'Beans',
    sku: `BEAN-${randomUUID().slice(0, 8)}`,
    unitOfMeasure: 'kg',
    baseCost: 800,
    sellingPrice: 1500,
    reorderLevel: 0
  });
  expect(beans.status).toBe(201);

  return {
    storeId: store.body.data.store.id,
    cups: cups.body.data.product,
    beans: beans.body.data.product
  };
}

async function inviteUser(agent, { role, storeIds, emailLabel }) {
  const invitation = await agent.post('/api/v1/users/invitations').send({
    email: `${emailLabel}-${randomUUID().slice(0, 12)}@example.test`,
    role,
    storeIds
  });
  expect(invitation.status).toBe(201);

  const member = request.agent(app);
  const accepted = await member.post('/api/v1/auth/invitations/accept').send({
    token: invitation.body.data.token,
    name: `${role} user`,
    password: 'another secure password 456'
  });
  expect(accepted.status).toBe(201);
  return member;
}

async function openingBalance(agent, storeId, productId, quantity, unitCostMinor) {
  const response = await agent
    .post('/api/v1/inventory/opening-balances')
    .set('Idempotency-Key', randomUUID())
    .send({ storeId, items: [{ productId, quantity, unitCostMinor }] });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
}

async function createCount(agent, storeId, productIds) {
  return agent.post('/api/v1/stock-counts').send({
    storeId,
    items: productIds.map((productId) => ({ productId }))
  });
}

async function countItems(agent, countId, entries) {
  return agent.patch(`/api/v1/stock-counts/${countId}/items`).send({
    items: entries.map(([productId, countedQty]) => ({ productId, countedQty }))
  });
}

async function postAdjustment(agent, storeId, productId, quantityDelta, unitCost) {
  const created = await agent.post('/api/v1/adjustments').send({
    storeId,
    reasonCode: 'found',
    items: [{ productId, quantityDelta, unitCost }]
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.data.adjustment.id;
  expect((await agent.post(`/api/v1/adjustments/${id}/submit`)).status).toBe(200);
  const posted = await agent
    .post(`/api/v1/adjustments/${id}/post`)
    .set('Idempotency-Key', randomUUID());
  expect(posted.status).toBe(201);
}

describe('M4 stock counts and reconciliation', () => {
  beforeAll(async () => {
    await setupTestDb();
    owner = request.agent(app);
    otherOwner = request.agent(app);
    businessId = await registerOwner(owner, 'counting');
    await registerOwner(otherOwner, 'counting-other');
    catalog = await seedCatalog(owner, 'count');
    await openingBalance(owner, catalog.storeId, catalog.cups.id, 10, 100);
    await openingBalance(owner, catalog.storeId, catalog.beans.id, 5, 800);
  }, TEST_TIMEOUT);

  afterAll(async () => {
    await teardownTestDb();
  });

  it(
    'snapshots at start, reconciles intervening movements, and posts once',
    async () => {
      const created = await createCount(owner, catalog.storeId, [catalog.cups.id, catalog.beans.id]);
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const count = created.body.data.stockCount;
      expect(count.status).toBe('draft');
      expect(count.countNumber).toMatch(/^CNT-\d{6}$/);
      expect(count.items[0].systemQtyAtStart).toBeNull();

      const started = await owner.post(`/api/v1/stock-counts/${count.id}/start`);
      expect(started.status).toBe(200);
      expect(started.body.data.stockCount.status).toBe('counting');
      expect(
        started.body.data.stockCount.items.map((item) => item.systemQtyAtStart)
      ).toEqual([10, 5]);

      const counted = await countItems(owner, count.id, [
        [catalog.cups.id, 8],
        [catalog.beans.id, 5.5]
      ]);
      expect(counted.status).toBe(200);
      expect(counted.body.data.stockCount.items.map((item) => item.countedQty)).toEqual([8, 5.5]);

      // Stock moves after the count started; it must be detected and acknowledged.
      await postAdjustment(owner, catalog.storeId, catalog.cups.id, 1, 100);

      const submitted = await owner.post(`/api/v1/stock-counts/${count.id}/submit`);
      expect(submitted.status).toBe(200);
      const submittedCount = submitted.body.data.stockCount;
      expect(submittedCount.status).toBe('submitted');
      expect(submittedCount.interveningMovementsDetected).toBe(true);
      expect(submittedCount.items[0]).toMatchObject({
        variance: -2,
        interveningMovementQty: 1
      });
      expect(submittedCount.items[1]).toMatchObject({
        variance: 0.5,
        interveningMovementQty: 0
      });

      const blocked = await owner.post(`/api/v1/stock-counts/${count.id}/approve`).send({});
      expect(blocked.status).toBe(422);
      expect(blocked.body.error.code).toBe('RECONCILIATION_REQUIRED');

      const approved = await owner
        .post(`/api/v1/stock-counts/${count.id}/approve`)
        .send({ reconciliationNote: 'Found one cup after starting the count.' });
      expect(approved.status).toBe(200);
      expect(approved.body.data.stockCount.status).toBe('approved');
      expect(approved.body.data.stockCount.reconciliationNote).toContain('Found one cup');

      const postKey = randomUUID();
      const posted = await owner
        .post(`/api/v1/stock-counts/${count.id}/post`)
        .set('Idempotency-Key', postKey);
      expect(posted.status, JSON.stringify(posted.body)).toBe(201);
      expect(posted.body.data.stockCount.status).toBe('posted');
      expect(posted.body.data.movements).toHaveLength(2);
      expect(posted.body.data.movements[0]).toMatchObject({
        movementType: 'count_variance',
        quantityDelta: -2
      });
      expect(posted.body.data.movements[1]).toMatchObject({
        movementType: 'count_variance',
        quantityDelta: 0.5
      });

      const replay = await owner
        .post(`/api/v1/stock-counts/${count.id}/post`)
        .set('Idempotency-Key', postKey);
      expect(replay.status).toBe(201);
      expect(replay.body.meta.replayed).toBe(true);

      const again = await owner
        .post(`/api/v1/stock-counts/${count.id}/post`)
        .set('Idempotency-Key', randomUUID());
      expect(again.status).toBe(409);

      const [cupsBalance, beansBalance] = await Promise.all([
        StockBalance.findOne({
          businessId,
          storeId: catalog.storeId,
          productId: catalog.cups.id
        }).lean(),
        StockBalance.findOne({
          businessId,
          storeId: catalog.storeId,
          productId: catalog.beans.id
        }).lean()
      ]);
      expect(cupsBalance.quantityOnHand).toBe(9);
      expect(beansBalance.quantityOnHand).toBe(5.5);

      const countMovements = await StockMovement.find({
        businessId,
        sourceId: count.id
      }).lean();
      expect(countMovements).toHaveLength(2);
      expect(countMovements.every((movement) => movement.sourceType === 'stock_count')).toBe(true);

      const hidden = await otherOwner.get(`/api/v1/stock-counts/${count.id}`);
      expect(hidden.status).toBe(404);
    },
    TEST_TIMEOUT
  );

  it(
    'rejects posting when new movements appear after submission',
    async () => {
      const created = await createCount(owner, catalog.storeId, [catalog.cups.id]);
      const count = created.body.data.stockCount;
      await owner.post(`/api/v1/stock-counts/${count.id}/start`);
      await countItems(owner, count.id, [[catalog.cups.id, 8]]);
      expect((await owner.post(`/api/v1/stock-counts/${count.id}/submit`)).status).toBe(200);

      // An intervening movement is reconciled at approval time.
      await postAdjustment(owner, catalog.storeId, catalog.cups.id, 1, 100);
      await owner
        .post(`/api/v1/stock-counts/${count.id}/approve`)
        .send({ reconciliationNote: 'Received one cup after starting the count.' });

      // A second movement appears after approval — posting must be rejected.
      await postAdjustment(owner, catalog.storeId, catalog.cups.id, 1, 100);

      const rejected = await owner
        .post(`/api/v1/stock-counts/${count.id}/post`)
        .set('Idempotency-Key', randomUUID());
      expect(rejected.status).toBe(409);
      expect(rejected.body.error.code).toBe('INTERVENING_MOVEMENTS_CHANGED');

      // The count is still approved, not posted.
      const stillApproved = await owner.get(`/api/v1/stock-counts/${count.id}`);
      expect(stillApproved.body.data.stockCount.status).toBe('approved');
    },
    TEST_TIMEOUT
  );

  it(
    'rejects back to counting and posts zero-variance counts without movements',
    async () => {
      const rejectCount = await createCount(owner, catalog.storeId, [catalog.cups.id]);
      const rejectId = rejectCount.body.data.stockCount.id;
      await owner.post(`/api/v1/stock-counts/${rejectId}/start`);
      await countItems(owner, rejectId, [[catalog.cups.id, 7]]);
      expect((await owner.post(`/api/v1/stock-counts/${rejectId}/submit`)).status).toBe(200);

      const rejected = await owner
        .post(`/api/v1/stock-counts/${rejectId}/reject`)
        .send({ reason: 'Recount needed' });
      expect(rejected.status).toBe(200);
      expect(rejected.body.data.stockCount.status).toBe('counting');
      expect(rejected.body.data.stockCount.rejectionReason).toBe('Recount needed');
      expect(rejected.body.data.stockCount.items[0].variance).toBeNull();

      await countItems(owner, rejectId, [[catalog.cups.id, 8]]);
      expect((await owner.post(`/api/v1/stock-counts/${rejectId}/submit`)).status).toBe(200);
      expect((await owner.post(`/api/v1/stock-counts/${rejectId}/approve`)).status).toBe(200);
      expect((await owner.post(`/api/v1/stock-counts/${rejectId}/cancel`)).status).toBe(200);

      const zeroCount = await createCount(owner, catalog.storeId, [catalog.beans.id]);
      const zeroId = zeroCount.body.data.stockCount.id;
      await owner.post(`/api/v1/stock-counts/${zeroId}/start`);
      await countItems(owner, zeroId, [[catalog.beans.id, 5.5]]);
      await owner.post(`/api/v1/stock-counts/${zeroId}/submit`);
      await owner.post(`/api/v1/stock-counts/${zeroId}/approve`);

      const zeroKey = randomUUID();
      const posted = await owner
        .post(`/api/v1/stock-counts/${zeroId}/post`)
        .set('Idempotency-Key', zeroKey);
      expect(posted.status).toBe(201);
      expect(posted.body.data.movements).toHaveLength(0);
      expect(posted.body.data.stockCount.status).toBe('posted');

      const replay = await owner
        .post(`/api/v1/stock-counts/${zeroId}/post`)
        .set('Idempotency-Key', zeroKey);
      expect(replay.status).toBe(201);
      expect(replay.body.meta.replayed).toBe(true);
    },
    TEST_TIMEOUT
  );

  it(
    'enforces count permissions, store scope, and quantity precision',
    async () => {
      const clerk = await inviteUser(owner, {
        role: 'clerk',
        storeIds: [catalog.storeId],
        emailLabel: 'count-clerk'
      });
      const manager = await inviteUser(owner, {
        role: 'manager',
        storeIds: [catalog.storeId],
        emailLabel: 'count-manager'
      });
      const viewer = await inviteUser(owner, {
        role: 'viewer',
        storeIds: [catalog.storeId],
        emailLabel: 'count-viewer'
      });

      expect((await viewer.get('/api/v1/stock-counts')).status).toBe(200);
      expect(
        (await createCount(viewer, catalog.storeId, [catalog.cups.id])).status
      ).toBe(403);

      const created = await createCount(clerk, catalog.storeId, [catalog.cups.id]);
      expect(created.status).toBe(201);
      const id = created.body.data.stockCount.id;
      expect((await clerk.post(`/api/v1/stock-counts/${id}/start`)).status).toBe(200);

      const badPrecision = await countItems(clerk, id, [[catalog.cups.id, 1.5]]);
      expect(badPrecision.status).toBe(422);
      expect(badPrecision.body.error.code).toBe('PRECISION_ERROR');

      await countItems(clerk, id, [[catalog.cups.id, 8]]);
      expect((await clerk.post(`/api/v1/stock-counts/${id}/submit`)).status).toBe(200);
      expect((await clerk.post(`/api/v1/stock-counts/${id}/approve`)).status).toBe(403);
      expect((await manager.post(`/api/v1/stock-counts/${id}/approve`)).status).toBe(200);
      expect(
        (await clerk.post(`/api/v1/stock-counts/${id}/post`).set('Idempotency-Key', randomUUID()))
          .status
      ).toBe(403);
      expect(
        (
          await manager
            .post(`/api/v1/stock-counts/${id}/post`)
            .set('Idempotency-Key', randomUUID())
        ).status
      ).toBe(201);

      const otherStore = await owner
        .post('/api/v1/stores')
        .send({ name: 'Count elsewhere', code: `CE-${randomUUID().slice(0, 8)}` });
      const outOfScope = await createCount(clerk, otherStore.body.data.store.id, [
        catalog.cups.id
      ]);
      expect(outOfScope.status).toBe(404);
    },
    TEST_TIMEOUT
  );

  it(
    'refuses to submit until every line is counted',
    async () => {
      const created = await createCount(owner, catalog.storeId, [
        catalog.cups.id,
        catalog.beans.id
      ]);
      const id = created.body.data.stockCount.id;
      await owner.post(`/api/v1/stock-counts/${id}/start`);
      await countItems(owner, id, [[catalog.cups.id, 8]]);

      const submit = await owner.post(`/api/v1/stock-counts/${id}/submit`);
      expect(submit.status).toBe(422);
      expect(submit.body.error.code).toBe('COUNT_INCOMPLETE');
      expect(submit.body.error.details.productIds).toEqual([catalog.beans.id]);
    },
    TEST_TIMEOUT
  );
});
