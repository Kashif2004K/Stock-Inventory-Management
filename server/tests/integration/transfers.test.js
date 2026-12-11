import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { setupTestDb, teardownTestDb } from '../helpers/testDb.js';
import { StockBalance } from '../../src/modules/inventory/models/StockBalance.js';
import { StockMovement } from '../../src/modules/inventory/models/StockMovement.js';
import { AuditLog } from '../../src/modules/audit/models/AuditLog.js';

const app = createApp({ allowedOrigins: ['http://localhost:5173'] });
const TEST_TIMEOUT = 120000;

let owner;
let otherOwner;
let businessId;
let storeA;
let storeB;
let cups;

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

async function createStore(agent, name) {
  const response = await agent
    .post('/api/v1/stores')
    .send({ name, code: `ST-${randomUUID().slice(0, 8)}` });
  expect(response.status).toBe(201);
  return response.body.data.store;
}

async function createProduct(agent) {
  const response = await agent.post('/api/v1/products').send({
    name: 'Cups',
    sku: `CUP-${randomUUID().slice(0, 8)}`,
    unitOfMeasure: 'piece',
    baseCost: 100,
    sellingPrice: 300,
    reorderLevel: 0
  });
  expect(response.status).toBe(201);
  return response.body.data.product;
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

async function createTransfer(agent, { fromStoreId = storeA.id, toStoreId = storeB.id, qty = 1 } = {}) {
  const response = await agent.post('/api/v1/transfers').send({
    fromStoreId,
    toStoreId,
    items: [{ productId: cups.id, requestedQty: qty }]
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.data.transfer;
}

async function requestAndApprove(agent, transferId) {
  const requested = await agent.post(`/api/v1/transfers/${transferId}/request`);
  expect(requested.status, JSON.stringify(requested.body)).toBe(200);
  const approved = await agent.post(`/api/v1/transfers/${transferId}/approve`);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
}

async function balanceAt(storeId) {
  const balance = await StockBalance.findOne({
    businessId,
    storeId,
    productId: cups.id
  }).lean();
  return balance ? balance.quantityOnHand : 0;
}

describe('M4 stock transfers', () => {
  beforeAll(async () => {
    await setupTestDb();
    owner = request.agent(app);
    otherOwner = request.agent(app);
    businessId = await registerOwner(owner, 'transfer');
    await registerOwner(otherOwner, 'transfer-other');
    storeA = await createStore(owner, 'Transfer source');
    storeB = await createStore(owner, 'Transfer destination');
    cups = await createProduct(owner);
    await openingBalance(owner, storeA.id, cups.id, 10, 100);
  }, TEST_TIMEOUT);

  afterAll(async () => {
    await teardownTestDb();
  });

  it(
    'dispatches with a cost snapshot, replays idempotently, and receives with a discrepancy',
    async () => {
      const transfer = await createTransfer(owner, { qty: 4 });
      expect(transfer.status).toBe('draft');
      expect(transfer.transferNumber).toMatch(/^TRF-\d{6}$/);
      expect(transfer.items[0]).toMatchObject({
        productSku: cups.sku,
        requestedQty: 4,
        dispatchedQty: 0,
        inTransitQty: 0,
        unitCost: null
      });
      expect(transfer.fromStoreName).toBe('Transfer source');

      await requestAndApprove(owner, transfer.id);

      const dispatchKey = randomUUID();
      const dispatched = await owner
        .post(`/api/v1/transfers/${transfer.id}/dispatch`)
        .set('Idempotency-Key', dispatchKey);
      expect(dispatched.status, JSON.stringify(dispatched.body)).toBe(201);
      expect(dispatched.body.data.transfer.status).toBe('dispatched');
      expect(dispatched.body.data.transfer.items[0]).toMatchObject({
        dispatchedQty: 4,
        receivedQty: 0,
        inTransitQty: 4,
        unitCost: 100
      });
      expect(dispatched.body.data.movements).toHaveLength(1);
      expect(dispatched.body.data.movements[0]).toMatchObject({
        movementType: 'transfer_out',
        quantityDelta: -4,
        unitCost: 100,
        balanceAfter: 6
      });
      expect(dispatched.body.data.movements[0].sourceType).toBe('transfer');
      expect(await balanceAt(storeA.id)).toBe(6);

      const replay = await owner
        .post(`/api/v1/transfers/${transfer.id}/dispatch`)
        .set('Idempotency-Key', dispatchKey);
      expect(replay.status).toBe(201);
      expect(replay.body.meta.replayed).toBe(true);
      expect(await balanceAt(storeA.id)).toBe(6);

      const again = await owner
        .post(`/api/v1/transfers/${transfer.id}/dispatch`)
        .set('Idempotency-Key', randomUUID());
      expect(again.status).toBe(409);

      const receiveKey = randomUUID();
      const received = await owner
        .post(`/api/v1/transfers/${transfer.id}/receive`)
        .set('Idempotency-Key', receiveKey)
        .send({
          items: [
            {
              productId: cups.id,
              receivedQty: 3,
              discrepancyQty: 1,
              discrepancyReason: 'One cup broken in transit'
            }
          ]
        });
      expect(received.status, JSON.stringify(received.body)).toBe(201);
      expect(received.body.data.transfer.status).toBe('received');
      expect(received.body.data.transfer.items[0]).toMatchObject({
        receivedQty: 3,
        discrepancyQty: 1,
        discrepancyReason: 'One cup broken in transit',
        inTransitQty: 0
      });
      expect(await balanceAt(storeB.id)).toBe(3);

      const receiveReplay = await owner
        .post(`/api/v1/transfers/${transfer.id}/receive`)
        .set('Idempotency-Key', receiveKey)
        .send({
          items: [
            {
              productId: cups.id,
              receivedQty: 3,
              discrepancyQty: 1,
              discrepancyReason: 'One cup broken in transit'
            }
          ]
        });
      expect(receiveReplay.status).toBe(201);
      expect(receiveReplay.body.meta.replayed).toBe(true);
      expect(await balanceAt(storeB.id)).toBe(3);

      const inbound = await StockMovement.findOne({
        businessId,
        storeId: storeB.id,
        sourceId: transfer.id
      }).lean();
      expect(inbound).toMatchObject({
        movementType: 'transfer_in',
        quantityDelta: 3,
        unitCost: 100,
        balanceAfter: 3,
        sourceType: 'transfer'
      });

      const audit = await AuditLog.find({ businessId, entityId: transfer.id })
        .select('action')
        .lean();
      expect(audit.map((entry) => entry.action).sort()).toEqual([
        'transfer.approved',
        'transfer.created',
        'transfer.discrepancy_recorded',
        'transfer.dispatched',
        'transfer.received',
        'transfer.requested'
      ]);

      const hidden = await otherOwner.get(`/api/v1/transfers/${transfer.id}`);
      expect(hidden.status).toBe(404);
      const hiddenList = await otherOwner.get('/api/v1/transfers');
      expect(hiddenList.body.data.transfers.some((entry) => entry.id === transfer.id)).toBe(false);
    },
    TEST_TIMEOUT
  );

  it(
    'supports partial receipt and rejects over-receipt or unaccounted discrepancies',
    async () => {
      const transfer = await createTransfer(owner, { qty: 2 });
      await requestAndApprove(owner, transfer.id);
      await owner
        .post(`/api/v1/transfers/${transfer.id}/dispatch`)
        .set('Idempotency-Key', randomUUID());

      const tooMuch = await owner
        .post(`/api/v1/transfers/${transfer.id}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: cups.id, receivedQty: 3 }] });
      expect(tooMuch.status).toBe(422);
      expect(tooMuch.body.error.code).toBe('OVER_RECEIPT');

      const noReason = await owner
        .post(`/api/v1/transfers/${transfer.id}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: cups.id, receivedQty: 1, discrepancyQty: 1 }] });
      expect(noReason.status).toBe(422);
      expect(noReason.body.error.code).toBe('DISCREPANCY_REASON_REQUIRED');

      const partial = await owner
        .post(`/api/v1/transfers/${transfer.id}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: cups.id, receivedQty: 1 }] });
      expect(partial.status).toBe(201);
      expect(partial.body.data.transfer.status).toBe('partially_received');
      expect(partial.body.data.transfer.items[0].inTransitQty).toBe(1);

      const rest = await owner
        .post(`/api/v1/transfers/${transfer.id}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: cups.id, receivedQty: 1 }] });
      expect(rest.status).toBe(201);
      expect(rest.body.data.transfer.status).toBe('received');
      expect(rest.body.data.transfer.items[0].inTransitQty).toBe(0);
      expect(await balanceAt(storeB.id)).toBe(5);
    },
    TEST_TIMEOUT
  );

  it(
    'enforces transfer store scope, roles, and insufficient stock',
    async () => {
      const clerkA = await inviteUser(owner, {
        role: 'clerk',
        storeIds: [storeA.id],
        emailLabel: 'trf-clerk-a'
      });
      const clerkB = await inviteUser(owner, {
        role: 'clerk',
        storeIds: [storeB.id],
        emailLabel: 'trf-clerk-b'
      });
      const managerB = await inviteUser(owner, {
        role: 'manager',
        storeIds: [storeB.id],
        emailLabel: 'trf-manager-b'
      });

      const sameStore = await owner.post('/api/v1/transfers').send({
        fromStoreId: storeA.id,
        toStoreId: storeA.id,
        items: [{ productId: cups.id, requestedQty: 1 }]
      });
      expect(sameStore.status).toBe(400);

      const outOfScope = await clerkB.post('/api/v1/transfers').send({
        fromStoreId: storeA.id,
        toStoreId: storeB.id,
        items: [{ productId: cups.id, requestedQty: 1 }]
      });
      expect(outOfScope.status).toBe(404);

      const transfer = await createTransfer(clerkA, { qty: 1 });
      expect((await clerkA.post(`/api/v1/transfers/${transfer.id}/request`)).status).toBe(200);
      expect((await clerkA.post(`/api/v1/transfers/${transfer.id}/approve`)).status).toBe(403);
      expect((await managerB.post(`/api/v1/transfers/${transfer.id}/approve`)).status).toBe(404);
      expect((await owner.post(`/api/v1/transfers/${transfer.id}/approve`)).status).toBe(200);

      expect(
        (await clerkB.post(`/api/v1/transfers/${transfer.id}/dispatch`).set('Idempotency-Key', randomUUID()))
          .status
      ).toBe(404);
      expect(
        (await clerkA.post(`/api/v1/transfers/${transfer.id}/dispatch`).set('Idempotency-Key', randomUUID()))
          .status
      ).toBe(201);
      expect(
        (await clerkA.post(`/api/v1/transfers/${transfer.id}/receive`).set('Idempotency-Key', randomUUID()).send({
          items: [{ productId: cups.id, receivedQty: 1 }]
        })).status
      ).toBe(404);
      expect(
        (await clerkB.post(`/api/v1/transfers/${transfer.id}/receive`).set('Idempotency-Key', randomUUID()).send({
          items: [{ productId: cups.id, receivedQty: 1 }]
        })).status
      ).toBe(201);

      const tooLarge = await createTransfer(owner, { qty: 999 });
      await requestAndApprove(owner, tooLarge.id);
      const dispatch = await clerkA
        .post(`/api/v1/transfers/${tooLarge.id}/dispatch`)
        .set('Idempotency-Key', randomUUID());
      expect(dispatch.status).toBe(422);
      expect(dispatch.body.error.code).toBe('INSUFFICIENT_STOCK');
      expect(
        (await owner.get(`/api/v1/transfers/${tooLarge.id}`)).body.data.transfer.status
      ).toBe('approved');

      const filtered = await owner.get(`/api/v1/transfers?storeId=${storeB.id}`);
      expect(filtered.status).toBe(200);
      const foreignFilter = await clerkA.get(`/api/v1/transfers?storeId=${storeB.id}`);
      expect(foreignFilter.status).toBe(400);
    },
    TEST_TIMEOUT
  );

  it(
    'rejects requests, edits drafts, and only cancels before dispatch',
    async () => {
      const transfer = await createTransfer(owner, { qty: 1 });
      const patched = await owner.patch(`/api/v1/transfers/${transfer.id}`).send({
        items: [{ productId: cups.id, requestedQty: 3 }]
      });
      expect(patched.status).toBe(200);
      expect(patched.body.data.transfer.items[0].requestedQty).toBe(3);

      await owner.post(`/api/v1/transfers/${transfer.id}/request`);
      const rejected = await owner
        .post(`/api/v1/transfers/${transfer.id}/reject`)
        .send({ reason: 'Not needed this week' });
      expect(rejected.status).toBe(200);
      expect(rejected.body.data.transfer.status).toBe('rejected');
      expect(rejected.body.data.transfer.rejectionReason).toBe('Not needed this week');
      expect((await owner.post(`/api/v1/transfers/${transfer.id}/cancel`)).status).toBe(409);

      const dispatched = await createTransfer(owner, { qty: 1 });
      await requestAndApprove(owner, dispatched.id);
      expect(
        (await owner.patch(`/api/v1/transfers/${dispatched.id}`).send({
          items: [{ productId: cups.id, requestedQty: 2 }]
        })).status
      ).toBe(409);
      await owner
        .post(`/api/v1/transfers/${dispatched.id}/dispatch`)
        .set('Idempotency-Key', randomUUID());
      expect((await owner.post(`/api/v1/transfers/${dispatched.id}/cancel`)).status).toBe(409);
    },
    TEST_TIMEOUT
  );
});
