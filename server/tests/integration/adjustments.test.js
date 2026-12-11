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

function adjustmentBody({ storeId, productId, quantityDelta, unitCost }) {
  return {
    storeId,
    reasonCode: 'damage',
    items: [
      {
        productId,
        quantityDelta,
        ...(unitCost === undefined ? {} : { unitCost })
      }
    ]
  };
}

async function openingBalance(agent, storeId, productId, quantity, unitCostMinor) {
  const response = await agent
    .post('/api/v1/inventory/opening-balances')
    .set('Idempotency-Key', randomUUID())
    .send({
      storeId,
      items: [{ productId, quantity, ...(unitCostMinor === undefined ? {} : { unitCostMinor }) }]
    });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.data.movements[0];
}

describe('M4 adjustments, approval thresholds, and movement reversal', () => {
  beforeAll(async () => {
    await setupTestDb();
    owner = request.agent(app);
    otherOwner = request.agent(app);
    businessId = await registerOwner(owner, 'adjusting');
    await registerOwner(otherOwner, 'adjusting-other');
    catalog = await seedCatalog(owner, 'adjustment');
    await openingBalance(owner, catalog.storeId, catalog.cups.id, 10, 100);
  }, TEST_TIMEOUT);

  afterAll(async () => {
    await teardownTestDb();
  });

  it(
    'runs the sensitive-reason approval workflow and posts once',
    async () => {
      const created = await owner
        .post('/api/v1/adjustments')
        .send(adjustmentBody({ storeId: catalog.storeId, productId: catalog.cups.id, quantityDelta: -2 }));
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const adjustment = created.body.data.adjustment;
      expect(adjustment.status).toBe('draft');
      expect(adjustment.adjustmentNumber).toMatch(/^ADJ-\d{6}$/);
      expect(adjustment.items[0]).toMatchObject({
        productSku: catalog.cups.sku,
        quantityDelta: -2,
        unitCost: null
      });

      const badSign = await owner.post('/api/v1/adjustments').send({
        ...adjustmentBody({ storeId: catalog.storeId, productId: catalog.cups.id, quantityDelta: 3 })
      });
      expect(badSign.status).toBe(422);
      expect(badSign.body.error.code).toBe('INVALID_ADJUSTMENT_SIGN');

      const submit = await owner.post(`/api/v1/adjustments/${adjustment.id}/submit`);
      expect(submit.status).toBe(200);
      expect(submit.body.data.adjustment.status).toBe('pending_approval');

      const approve = await owner.post(`/api/v1/adjustments/${adjustment.id}/approve`);
      expect(approve.status).toBe(200);
      expect(approve.body.data.adjustment.status).toBe('approved');

      const postKey = randomUUID();
      const posted = await owner
        .post(`/api/v1/adjustments/${adjustment.id}/post`)
        .set('Idempotency-Key', postKey);
      expect(posted.status).toBe(201);
      expect(posted.body.data.adjustment.status).toBe('posted');
      expect(posted.body.data.movements).toHaveLength(1);
      expect(posted.body.data.movements[0]).toMatchObject({
        movementType: 'adjustment_out',
        quantityDelta: -2,
        balanceAfter: 8
      });

      const replay = await owner
        .post(`/api/v1/adjustments/${adjustment.id}/post`)
        .set('Idempotency-Key', postKey);
      expect(replay.status).toBe(201);
      expect(replay.body.meta.replayed).toBe(true);

      const again = await owner
        .post(`/api/v1/adjustments/${adjustment.id}/post`)
        .set('Idempotency-Key', randomUUID());
      expect(again.status).toBe(409);

      const balance = await StockBalance.findOne({
        businessId,
        storeId: catalog.storeId,
        productId: catalog.cups.id
      }).lean();
      expect(balance.quantityOnHand).toBe(8);

      const audit = await AuditLog.find({
        businessId,
        entityId: adjustment.id
      })
        .select('action')
        .lean();
      expect(audit.map((entry) => entry.action).sort()).toEqual([
        'adjustment.approved',
        'adjustment.created',
        'adjustment.posted',
        'adjustment.submitted'
      ]);

      const hidden = await otherOwner.get(`/api/v1/adjustments/${adjustment.id}`);
      expect(hidden.status).toBe(404);
      const hiddenList = await otherOwner.get('/api/v1/adjustments');
      expect(hiddenList.body.data.adjustments.some((entry) => entry.id === adjustment.id)).toBe(
        false
      );
    },
    TEST_TIMEOUT
  );

  it(
    'auto-approves non-sensitive adjustments under the value threshold',
    async () => {
      const settings = await owner.patch('/api/v1/business').send({
        adjustmentApprovalThresholdMinor: 1000,
        sensitiveAdjustmentReasons: ['damage']
      });
      expect(settings.status).toBe(200);

      const autoApproved = await owner.post('/api/v1/adjustments').send({
        storeId: catalog.storeId,
        reasonCode: 'found',
        items: [{ productId: catalog.beans.id, quantityDelta: 0.5, unitCost: 500 }]
      });
      expect(autoApproved.status).toBe(201);
      const submitted = await owner.post(
        `/api/v1/adjustments/${autoApproved.body.data.adjustment.id}/submit`
      );
      expect(submitted.status).toBe(200);
      expect(submitted.body.data.adjustment.status).toBe('approved');
      expect(submitted.body.data.adjustment.approvedAt).toBeTruthy();

      const autoPosted = await owner
        .post(`/api/v1/adjustments/${autoApproved.body.data.adjustment.id}/post`)
        .set('Idempotency-Key', randomUUID());
      expect(autoPosted.status).toBe(201);

      const aboveThreshold = await owner.post('/api/v1/adjustments').send({
        reasonCode: 'found',
        storeId: catalog.storeId,
        items: [{ productId: catalog.beans.id, quantityDelta: 2, unitCost: 2000 }]
      });
      expect(aboveThreshold.status).toBe(201);
      const pending = await owner.post(
        `/api/v1/adjustments/${aboveThreshold.body.data.adjustment.id}/submit`
      );
      expect(pending.status).toBe(200);
      expect(pending.body.data.adjustment.status).toBe('pending_approval');

      await owner.post(`/api/v1/adjustments/${aboveThreshold.body.data.adjustment.id}/approve`);
      const posted = await owner
        .post(`/api/v1/adjustments/${aboveThreshold.body.data.adjustment.id}/post`)
        .set('Idempotency-Key', randomUUID());
      expect(posted.status).toBe(201);
      const balance = await StockBalance.findOne({
        businessId,
        storeId: catalog.storeId,
        productId: catalog.beans.id
      }).lean();
      expect(balance.quantityOnHand).toBe(2.5);
    },
    TEST_TIMEOUT
  );

  it(
    'lets clerks draft and submit but only managers approve or post',
    async () => {
      const clerk = await inviteUser(owner, {
        role: 'clerk',
        storeIds: [catalog.storeId],
        emailLabel: 'adj-clerk'
      });
      const manager = await inviteUser(owner, {
        role: 'manager',
        storeIds: [catalog.storeId],
        emailLabel: 'adj-manager'
      });
      const viewer = await inviteUser(owner, {
        role: 'viewer',
        storeIds: [catalog.storeId],
        emailLabel: 'adj-viewer'
      });

      expect((await viewer.get('/api/v1/adjustments')).status).toBe(200);
      expect(
        (
          await viewer
            .post('/api/v1/adjustments')
            .send(adjustmentBody({ storeId: catalog.storeId, productId: catalog.cups.id, quantityDelta: -1 }))
        ).status
      ).toBe(403);

      const created = await clerk
        .post('/api/v1/adjustments')
        .send(adjustmentBody({ storeId: catalog.storeId, productId: catalog.cups.id, quantityDelta: -1 }));
      expect(created.status).toBe(201);
      const id = created.body.data.adjustment.id;

      expect((await clerk.post(`/api/v1/adjustments/${id}/submit`)).status).toBe(200);
      expect((await clerk.post(`/api/v1/adjustments/${id}/approve`)).status).toBe(403);
      expect((await manager.post(`/api/v1/adjustments/${id}/approve`)).status).toBe(200);
      expect(
        (await clerk.post(`/api/v1/adjustments/${id}/post`).set('Idempotency-Key', randomUUID()))
          .status
      ).toBe(403);
      expect((await manager.post(`/api/v1/adjustments/${id}/cancel`)).status).toBe(200);
      expect((await manager.get(`/api/v1/adjustments/${id}`)).body.data.adjustment.status).toBe(
        'cancelled'
      );

      const otherStore = await owner
        .post('/api/v1/stores')
        .send({ name: 'Out of scope', code: `OS-${randomUUID().slice(0, 8)}` });
      const outOfScope = await clerk
        .post('/api/v1/adjustments')
        .send(adjustmentBody({ storeId: otherStore.body.data.store.id, productId: catalog.cups.id, quantityDelta: -1 }));
      expect(outOfScope.status).toBe(404);
    },
    TEST_TIMEOUT
  );

  it(
    'blocks posting an outflow beyond stock and keeps the document approved',
    async () => {
      const created = await owner.post('/api/v1/adjustments').send({
        storeId: catalog.storeId,
        reasonCode: 'loss',
        items: [{ productId: catalog.cups.id, quantityDelta: -999 }]
      });
      expect(created.status).toBe(201);
      const id = created.body.data.adjustment.id;
      await owner.post(`/api/v1/adjustments/${id}/submit`);
      await owner.post(`/api/v1/adjustments/${id}/approve`);

      const post = await owner
        .post(`/api/v1/adjustments/${id}/post`)
        .set('Idempotency-Key', randomUUID());
      expect(post.status).toBe(422);
      expect(post.body.error.code).toBe('INSUFFICIENT_STOCK');

      const after = await owner.get(`/api/v1/adjustments/${id}`);
      expect(after.body.data.adjustment.status).toBe('approved');
      const balance = await StockBalance.findOne({
        businessId,
        storeId: catalog.storeId,
        productId: catalog.cups.id
      }).lean();
      expect(balance.quantityOnHand).toBe(8);
    },
    TEST_TIMEOUT
  );

  it(
    'reverses standalone movements only, once, with store scope',
    async () => {
      const store = await owner
        .post('/api/v1/stores')
        .send({ name: 'Reversal store', code: `RV-${randomUUID().slice(0, 8)}` });
      const product = await owner.post('/api/v1/products').send({
        name: 'Pens',
        sku: `PEN-${randomUUID().slice(0, 8)}`,
        unitOfMeasure: 'piece',
        baseCost: 50,
        sellingPrice: 100,
        reorderLevel: 0
      });
      const storeId = store.body.data.store.id;
      const productId = product.body.data.product.id;

      const opening = await openingBalance(owner, storeId, productId, 10, 50);

      const clerk = await inviteUser(owner, {
        role: 'clerk',
        storeIds: [storeId],
        emailLabel: 'rev-clerk'
      });
      expect(
        (
          await clerk
            .post(`/api/v1/inventory/movements/${opening.id}/reverse`)
            .set('Idempotency-Key', randomUUID())
            .send({})
        ).status
      ).toBe(403);

      const reversed = await owner
        .post(`/api/v1/inventory/movements/${opening.id}/reverse`)
        .set('Idempotency-Key', randomUUID())
        .send({ note: 'Opening entered in error' });
      expect(reversed.status, JSON.stringify(reversed.body)).toBe(201);
      expect(reversed.body.data.movement).toMatchObject({
        movementType: 'adjustment_out',
        quantityDelta: -10,
        balanceAfter: 0
      });
      expect(reversed.body.data.movement.sourceType).toBe('movement_reversal');

      const again = await owner
        .post(`/api/v1/inventory/movements/${opening.id}/reverse`)
        .set('Idempotency-Key', randomUUID())
        .send({});
      expect(again.status).toBe(409);
      expect(again.body.error.code).toBe('MOVEMENT_ALREADY_REVERSED');

      // A purchase receipt is document-backed and must be corrected through its PO.
      const supplier = await owner
        .post('/api/v1/suppliers')
        .send({ name: 'Reversal supplier' });
      const order = await owner.post('/api/v1/purchase-orders').send({
        storeId: catalog.storeId,
        supplierId: supplier.body.data.supplier.id,
        items: [{ productId: catalog.beans.id, quantity: 1, unitCost: 800 }]
      });
      await owner.post(`/api/v1/purchase-orders/${order.body.data.purchaseOrder.id}/submit`);
      const receipt = await owner
        .post(`/api/v1/purchase-orders/${order.body.data.purchaseOrder.id}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: catalog.beans.id, receivedQty: 1 }] });
      expect(receipt.status).toBe(201);
      const receiptMovement = await StockMovement.findOne({
        businessId,
        sourceId: order.body.data.purchaseOrder.id
      }).lean();
      const notReversible = await owner
        .post(`/api/v1/inventory/movements/${receiptMovement._id}/reverse`)
        .set('Idempotency-Key', randomUUID())
        .send({});
      expect(notReversible.status).toBe(422);
      expect(notReversible.body.error.code).toBe('MOVEMENT_NOT_REVERSIBLE');

      const manager = await inviteUser(owner, {
        role: 'manager',
        storeIds: [catalog.storeId],
        emailLabel: 'rev-manager'
      });
      const outOfScope = await manager
        .post(`/api/v1/inventory/movements/${opening.id}/reverse`)
        .set('Idempotency-Key', randomUUID())
        .send({});
      expect(outOfScope.status).toBe(404);
    },
    TEST_TIMEOUT
  );
});
