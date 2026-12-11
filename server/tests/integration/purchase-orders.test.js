import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { setupTestDb, teardownTestDb } from '../helpers/testDb.js';
import { StockMovement } from '../../src/modules/inventory/models/StockMovement.js';
import { AuditLog } from '../../src/modules/audit/models/AuditLog.js';

const app = createApp({ allowedOrigins: ['http://localhost:5173'] });
const TEST_TIMEOUT = 120000;

// Registration is rate limited per IP (5 / 15 min), so the suite registers one
// owner for the shared business and one for cross-business isolation checks.
let owner;
let otherOwner;
let businessId;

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

  const supplier = await agent
    .post('/api/v1/suppliers')
    .send({ name: `${label} supplier`, email: `sup-${randomUUID().slice(0, 8)}@example.test` });
  expect(supplier.status).toBe(201);

  const beans = await agent.post('/api/v1/products').send({
    name: 'Beans',
    sku: `BEAN-${randomUUID().slice(0, 8)}`,
    unitOfMeasure: 'kg',
    baseCost: 800,
    sellingPrice: 1500,
    reorderLevel: 1
  });
  expect(beans.status).toBe(201);

  const cups = await agent.post('/api/v1/products').send({
    name: 'Cups',
    sku: `CUP-${randomUUID().slice(0, 8)}`,
    unitOfMeasure: 'piece',
    baseCost: 100,
    sellingPrice: 300,
    reorderLevel: 5
  });
  expect(cups.status).toBe(201);

  return {
    store: store.body.data.store,
    storeId: store.body.data.store.id,
    supplier: supplier.body.data.supplier,
    supplierId: supplier.body.data.supplier.id,
    beans: beans.body.data.product,
    cups: cups.body.data.product
  };
}

function orderBody({ storeId, supplierId, beans, cups, beansQty = 10, cupsQty = 20 }) {
  return {
    storeId,
    supplierId,
    items: [
      { productId: beans.id, quantity: beansQty, unitCost: 1000 },
      { productId: cups.id, quantity: cupsQty, unitCost: 150 }
    ]
  };
}

async function createSubmittedOrder(agent, catalog, overrides = {}) {
  const created = await agent
    .post('/api/v1/purchase-orders')
    .send(orderBody({ ...catalog, ...overrides }));
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const submitted = await agent.post(
    `/api/v1/purchase-orders/${created.body.data.purchaseOrder.id}/submit`
  );
  expect(submitted.status).toBe(200);
  return submitted.body.data.purchaseOrder;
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

describe('M3 purchase orders and receiving', () => {
  beforeAll(async () => {
    await setupTestDb();
    owner = request.agent(app);
    otherOwner = request.agent(app);
    businessId = await registerOwner(owner, 'purchasing');
    await registerOwner(otherOwner, 'purchasing-other');
  }, TEST_TIMEOUT);

  afterAll(async () => {
    await teardownTestDb();
  });

  it(
    'creates a draft, snapshots terms, and numbers orders sequentially',
    async () => {
      const catalog = await seedCatalog(owner, 'po-create');

      const first = await owner.post('/api/v1/purchase-orders').send(orderBody(catalog));
      expect(first.status).toBe(201);
      const order = first.body.data.purchaseOrder;
      expect(order.status).toBe('draft');
      expect(order.orderNumber).toMatch(/^PO-\d{6}$/);
      expect(order.supplierName).toBe(catalog.supplier.name);
      expect(order.items[0]).toMatchObject({
        productSku: catalog.beans.sku,
        productName: 'Beans',
        unitOfMeasure: 'kg',
        orderedQty: 10,
        receivedQty: 0,
        remainingQty: 10,
        unitCost: 1000,
        lineTotal: 10000
      });
      expect(order.subtotal).toBe(10000 + 3000);
      expect(order.grandTotal).toBe(13000);

      const second = await owner.post('/api/v1/purchase-orders').send(orderBody(catalog));
      expect(second.body.data.purchaseOrder.orderNumber).not.toBe(order.orderNumber);

      const duplicateLine = await owner.post('/api/v1/purchase-orders').send({
        storeId: catalog.storeId,
        supplierId: catalog.supplierId,
        items: [
          { productId: catalog.beans.id, quantity: 1, unitCost: 100 },
          { productId: catalog.beans.id, quantity: 2, unitCost: 100 }
        ]
      });
      expect(duplicateLine.status).toBe(400);

      const badPrecision = await owner.post('/api/v1/purchase-orders').send({
        storeId: catalog.storeId,
        supplierId: catalog.supplierId,
        items: [{ productId: catalog.cups.id, quantity: 1.5, unitCost: 100 }]
      });
      expect(badPrecision.status).toBe(422);
      expect(badPrecision.body.error.code).toBe('PRECISION_ERROR');

      const hidden = await otherOwner.get(`/api/v1/purchase-orders/${order.id}`);
      expect(hidden.status).toBe(404);
      const hiddenList = await otherOwner.get('/api/v1/purchase-orders');
      expect(
        hiddenList.body.data.purchaseOrders.some((entry) => entry.id === order.id)
      ).toBe(false);
    },
    TEST_TIMEOUT
  );

  it(
    'receives partially and fully, posting one movement per line inside the order',
    async () => {
      const catalog = await seedCatalog(owner, 'po-receive');
      const order = await createSubmittedOrder(owner, catalog);
      expect(order.status).toBe('submitted');

      const partialKey = randomUUID();
      const partial = await owner
        .post(`/api/v1/purchase-orders/${order.id}/receive`)
        .set('Idempotency-Key', partialKey)
        .send({
          items: [
            { productId: catalog.beans.id, receivedQty: 6 },
            { productId: catalog.cups.id, receivedQty: 20 }
          ],
          note: 'first delivery'
        });
      expect(partial.status).toBe(201);
      expect(partial.body.data.purchaseOrder.status).toBe('partially_received');
      expect(partial.body.data.movements).toHaveLength(2);
      expect(partial.body.data.purchaseOrder.receipts).toHaveLength(1);
      expect(partial.body.data.purchaseOrder.receipts[0].receiptNumber).toMatch(/^RCP-\d{6}$/);

      const beansLine = partial.body.data.purchaseOrder.items.find(
        (item) => item.productId === catalog.beans.id
      );
      expect(beansLine).toMatchObject({ receivedQty: 6, remainingQty: 4 });
      const cupsLine = partial.body.data.purchaseOrder.items.find(
        (item) => item.productId === catalog.cups.id
      );
      expect(cupsLine).toMatchObject({ receivedQty: 20, remainingQty: 0 });

      const balances = await owner.get(
        `/api/v1/inventory/balances?productId=${catalog.beans.id}`
      );
      expect(balances.body.data.balances[0]).toMatchObject({
        quantityOnHand: 6,
        averageCost: 1000
      });

      // Same key, same payload: replay must not double stock or receipt history.
      const replay = await owner
        .post(`/api/v1/purchase-orders/${order.id}/receive`)
        .set('Idempotency-Key', partialKey)
        .send({
          items: [
            { productId: catalog.beans.id, receivedQty: 6 },
            { productId: catalog.cups.id, receivedQty: 20 }
          ],
          note: 'first delivery'
        });
      expect(replay.status).toBe(201);
      expect(replay.body.meta.replayed).toBe(true);

      const afterReplay = await owner.get(
        `/api/v1/inventory/balances?productId=${catalog.beans.id}`
      );
      expect(afterReplay.body.data.balances[0].quantityOnHand).toBe(6);

      // Reusing the key with a different payload must be refused, not replayed.
      const keyReuse = await owner
        .post(`/api/v1/purchase-orders/${order.id}/receive`)
        .set('Idempotency-Key', partialKey)
        .send({ items: [{ productId: catalog.beans.id, receivedQty: 1 }] });
      expect(keyReuse.status).toBe(409);
      expect(keyReuse.body.error.code).toBe('IDEMPOTENCY_CONFLICT');

      const missingKey = await owner
        .post(`/api/v1/purchase-orders/${order.id}/receive`)
        .send({ items: [{ productId: catalog.beans.id, receivedQty: 1 }] });
      expect(missingKey.status).toBe(400);
      expect(missingKey.body.error.code).toBe('VALIDATION_ERROR');

      const overReceipt = await owner
        .post(`/api/v1/purchase-orders/${order.id}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: catalog.beans.id, receivedQty: 5 }] });
      expect(overReceipt.status).toBe(422);
      expect(overReceipt.body.error.code).toBe('OVER_RECEIPT');
      expect(overReceipt.body.error.details.remainingQty).toBe(4);

      const final = await owner
        .post(`/api/v1/purchase-orders/${order.id}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: catalog.beans.id, receivedQty: 4, unitCost: 2000 }] });
      expect(final.status).toBe(201);
      expect(final.body.data.purchaseOrder.status).toBe('received');
      expect(final.body.data.purchaseOrder.receivedAt).toBeTruthy();

      const finalBalance = await owner.get(
        `/api/v1/inventory/balances?productId=${catalog.beans.id}`
      );
      // (6 * 1000 + 4 * 2000) / 10 = 1400
      expect(finalBalance.body.data.balances[0]).toMatchObject({
        quantityOnHand: 10,
        averageCost: 1400
      });

      const movements = await StockMovement.find({
        businessId,
        productId: catalog.beans.id
      }).lean();
      expect(movements).toHaveLength(2);
      expect(movements.every((movement) => movement.movementType === 'purchase_receipt')).toBe(
        true
      );
      expect(movements.every((movement) => movement.sourceId.toString() === order.id)).toBe(true);

      const audit = await AuditLog.find({
        businessId,
        entityId: order.id,
        action: 'purchase_order.received'
      }).lean();
      expect(audit).toHaveLength(2);
    },
    TEST_TIMEOUT
  );

  it(
    'guards state transitions and cancels without losing received history',
    async () => {
      const catalog = await seedCatalog(owner, 'po-state');

      const draft = await owner.post('/api/v1/purchase-orders').send(orderBody(catalog));
      const draftId = draft.body.data.purchaseOrder.id;

      const receiveDraft = await owner
        .post(`/api/v1/purchase-orders/${draftId}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: catalog.beans.id, receivedQty: 1 }] });
      expect(receiveDraft.status).toBe(409);
      expect(receiveDraft.body.error.code).toBe('INVALID_STATE_TRANSITION');

      const edited = await owner
        .patch(`/api/v1/purchase-orders/${draftId}`)
        .send({ items: [{ productId: catalog.beans.id, quantity: 12, unitCost: 1000 }] });
      expect(edited.status).toBe(200);
      expect(edited.body.data.purchaseOrder.items).toHaveLength(1);
      expect(edited.body.data.purchaseOrder.subtotal).toBe(12000);

      const submitted = await owner.post(`/api/v1/purchase-orders/${draftId}/submit`);
      expect(submitted.status).toBe(200);

      const editAfterSubmit = await owner
        .patch(`/api/v1/purchase-orders/${draftId}`)
        .send({ taxTotal: 100 });
      expect(editAfterSubmit.status).toBe(409);

      await owner
        .post(`/api/v1/purchase-orders/${draftId}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: catalog.beans.id, receivedQty: 5 }] });

      const cancelled = await owner.post(`/api/v1/purchase-orders/${draftId}/cancel`);
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.data.purchaseOrder.status).toBe('cancelled');
      expect(cancelled.body.data.purchaseOrder.receipts).toHaveLength(1);
      expect(cancelled.body.data.purchaseOrder.items[0]).toMatchObject({
        receivedQty: 5,
        remainingQty: 0
      });

      const receiveAfterCancel = await owner
        .post(`/api/v1/purchase-orders/${draftId}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: catalog.beans.id, receivedQty: 1 }] });
      expect(receiveAfterCancel.status).toBe(409);

      const balances = await owner.get(
        `/api/v1/inventory/balances?productId=${catalog.beans.id}`
      );
      expect(balances.body.data.balances[0].quantityOnHand).toBe(5);

      const received = await createSubmittedOrder(owner, catalog);
      await owner
        .post(`/api/v1/purchase-orders/${received.id}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({
          items: [
            { productId: catalog.beans.id, receivedQty: 10 },
            { productId: catalog.cups.id, receivedQty: 20 }
          ]
        });
      const cancelReceived = await owner.post(`/api/v1/purchase-orders/${received.id}/cancel`);
      expect(cancelReceived.status).toBe(409);
    },
    TEST_TIMEOUT
  );

  it(
    'lets a clerk receive, blocks viewers, and keeps store scope on receiving',
    async () => {
      const catalog = await seedCatalog(owner, 'po-perms');
      const order = await createSubmittedOrder(owner, catalog);

      const viewer = await inviteUser(owner, {
        role: 'viewer',
        storeIds: [catalog.storeId],
        emailLabel: 'viewer'
      });
      expect((await viewer.get('/api/v1/purchase-orders')).status).toBe(200);
      expect((await viewer.post('/api/v1/purchase-orders').send(orderBody(catalog))).status).toBe(
        403
      );
      expect(
        (
          await viewer
            .post(`/api/v1/purchase-orders/${order.id}/receive`)
            .set('Idempotency-Key', randomUUID())
            .send({ items: [{ productId: catalog.beans.id, receivedQty: 1 }] })
        ).status
      ).toBe(403);

      const clerk = await inviteUser(owner, {
        role: 'clerk',
        storeIds: [catalog.storeId],
        emailLabel: 'clerk'
      });

      const received = await clerk
        .post(`/api/v1/purchase-orders/${order.id}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: catalog.beans.id, receivedQty: 2 }] });
      expect(received.status).toBe(201);

      // A second store outside the clerk's assignment cannot be used.
      const otherStore = await owner
        .post('/api/v1/stores')
        .send({ name: 'Second store', code: `ST2-${randomUUID().slice(0, 8)}` });

      const outOfScopeOrder = await owner
        .post('/api/v1/purchase-orders')
        .send({ ...orderBody(catalog), storeId: otherStore.body.data.store.id });
      const outOfScopeId = outOfScopeOrder.body.data.purchaseOrder.id;

      const createDenied = await clerk
        .post('/api/v1/purchase-orders')
        .send({ ...orderBody(catalog), storeId: otherStore.body.data.store.id });
      expect(createDenied.status).toBe(404);

      const patchDenied = await clerk
        .patch(`/api/v1/purchase-orders/${outOfScopeId}`)
        .send({ taxTotal: 100 });
      expect(patchDenied.status).toBe(404);

      const submitDenied = await clerk.post(`/api/v1/purchase-orders/${outOfScopeId}/submit`);
      expect(submitDenied.status).toBe(404);

      await owner.post(`/api/v1/purchase-orders/${outOfScopeId}/submit`);

      const denied = await clerk
        .post(`/api/v1/purchase-orders/${outOfScopeId}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: catalog.beans.id, receivedQty: 1 }] });
      expect(denied.status).toBe(404);

      const cancelDenied = await clerk.post(`/api/v1/purchase-orders/${outOfScopeId}/cancel`);
      expect(cancelDenied.status).toBe(404);

      const scopedList = await clerk.get('/api/v1/purchase-orders?limit=100');
      expect(scopedList.status).toBe(200);
      expect(
        scopedList.body.data.purchaseOrders.every((entry) => entry.storeId === catalog.storeId)
      ).toBe(true);
    },
    TEST_TIMEOUT
  );

  it(
    'refuses deactivated suppliers for new drafts but lets existing orders finish',
    async () => {
      const catalog = await seedCatalog(owner, 'po-supplier');
      const order = await createSubmittedOrder(owner, catalog);

      const deactivated = await owner
        .patch(`/api/v1/suppliers/${catalog.supplierId}`)
        .send({ isActive: false });
      expect(deactivated.status).toBe(200);

      const newDraft = await owner.post('/api/v1/purchase-orders').send(orderBody(catalog));
      expect(newDraft.status).toBe(422);
      expect(newDraft.body.error.code).toBe('SUPPLIER_INACTIVE');

      const stillReceivable = await owner
        .post(`/api/v1/purchase-orders/${order.id}/receive`)
        .set('Idempotency-Key', randomUUID())
        .send({ items: [{ productId: catalog.beans.id, receivedQty: 1 }] });
      expect(stillReceivable.status).toBe(201);
    },
    TEST_TIMEOUT
  );
});
