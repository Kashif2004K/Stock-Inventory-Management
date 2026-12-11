import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { setupTestDb, teardownTestDb } from '../helpers/testDb.js';
import { AuditLog } from '../../src/modules/audit/models/AuditLog.js';
import { StockAlert } from '../../src/modules/inventory/models/StockAlert.js';

const app = createApp({ allowedOrigins: ['http://localhost:5173'] });
const TEST_TIMEOUT = 120000;

let owner;
let ownerUserId;
let otherOwner;
let businessId;
let storeA;
let storeB;
let cups;
let beans;
let pens;
let supplierId;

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
  return response.body.data;
}

async function createStore(agent, name) {
  const response = await agent
    .post('/api/v1/stores')
    .send({ name, code: `ST-${randomUUID().slice(0, 8)}` });
  expect(response.status).toBe(201);
  return response.body.data.store;
}

async function createProduct(agent, { name, reorderLevel, baseCost = 100, unit = 'piece' }) {
  const response = await agent.post('/api/v1/products').send({
    name,
    sku: `${name.slice(0, 3).toUpperCase()}-${randomUUID().slice(0, 8)}`,
    unitOfMeasure: unit,
    baseCost,
    sellingPrice: baseCost * 3,
    reorderLevel
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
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

describe('M5 dashboard, reports, alerts, and audit log', () => {
  beforeAll(async () => {
    await setupTestDb();
    owner = request.agent(app);
    otherOwner = request.agent(app);

    const auth = await registerOwner(owner, 'reporting');
    businessId = auth.business.id;
    ownerUserId = auth.user.id;
    await registerOwner(otherOwner, 'reporting-other');

    storeA = await createStore(owner, 'Reporting main');
    storeB = await createStore(owner, 'Reporting branch');
    cups = await createProduct(owner, { name: 'Cups', reorderLevel: 5 });
    beans = await createProduct(owner, { name: 'Beans', reorderLevel: 1, baseCost: 800, unit: 'kg' });
    pens = await createProduct(owner, { name: 'Pens', reorderLevel: 10, baseCost: 50 });

    await openingBalance(owner, storeA.id, cups.id, 10, 100);
    await openingBalance(owner, storeA.id, beans.id, 5, 800);
    await openingBalance(owner, storeA.id, pens.id, 2, 50);
    await openingBalance(owner, storeB.id, cups.id, 3, 100);

    const supplier = await owner
      .post('/api/v1/suppliers')
      .send({ name: 'Reporting supplier' });
    expect(supplier.status).toBe(201);
    supplierId = supplier.body.data.supplier.id;

    const order = await owner.post('/api/v1/purchase-orders').send({
      storeId: storeA.id,
      supplierId,
      items: [{ productId: cups.id, quantity: 5, unitCost: 100 }]
    });
    expect(order.status).toBe(201);
    expect(
      (await owner.post(`/api/v1/purchase-orders/${order.body.data.purchaseOrder.id}/submit`)).status
    ).toBe(200);

    const adjustment = await owner.post('/api/v1/adjustments').send({
      storeId: storeA.id,
      reasonCode: 'damage',
      items: [{ productId: cups.id, quantityDelta: -1, unitCost: 100 }]
    });
    expect(adjustment.status).toBe(201);
    expect(
      (await owner.post(`/api/v1/adjustments/${adjustment.body.data.adjustment.id}/submit`)).status
    ).toBe(200);

    const count = await owner.post('/api/v1/stock-counts').send({
      storeId: storeA.id,
      items: [{ productId: beans.id }]
    });
    const countId = count.body.data.stockCount.id;
    await owner.post(`/api/v1/stock-counts/${countId}/start`);
    await owner
      .patch(`/api/v1/stock-counts/${countId}/items`)
      .send({ items: [{ productId: beans.id, countedQty: 5 }] });
    expect((await owner.post(`/api/v1/stock-counts/${countId}/submit`)).status).toBe(200);

    const transfer = await owner.post('/api/v1/transfers').send({
      fromStoreId: storeA.id,
      toStoreId: storeB.id,
      items: [{ productId: cups.id, requestedQty: 1 }]
    });
    expect(transfer.status).toBe(201);
    expect(
      (await owner.post(`/api/v1/transfers/${transfer.body.data.transfer.id}/request`)).status
    ).toBe(200);
  }, TEST_TIMEOUT);

  afterAll(async () => {
    await teardownTestDb();
  });

  it(
    'returns scoped dashboard KPIs and hides valuation from clerks',
    async () => {
      const clerk = await inviteUser(owner, {
        role: 'clerk',
        storeIds: [storeA.id],
        emailLabel: 'rep-clerk'
      });

      const ownerDashboard = await owner.get('/api/v1/dashboard');
      expect(ownerDashboard.status, JSON.stringify(ownerDashboard.body)).toBe(200);
      const summary = ownerDashboard.body.data.summary;
      expect(summary.activeSkus).toBe(3);
      expect(summary.lowStockCount).toBe(2);
      expect(summary.valuationVisible).toBe(true);
      expect(summary.costingMethod).toBe('moving_weighted_average');
      expect(summary.inventoryValuationMinor).toBe(10 * 100 + 5 * 800 + 2 * 50 + 3 * 100);
      expect(summary.purchaseOrdersAwaitingReceipt).toBe(1);
      expect(summary.pendingApprovals).toMatchObject({
        adjustments: 1,
        stockCounts: 1,
        transfers: 1,
        total: 3
      });
      expect(ownerDashboard.body.data.recentMovements.length).toBeGreaterThan(0);
      expect(ownerDashboard.body.data.lowStock.map((row) => row.productSku).sort()).toEqual(
        [cups.sku, pens.sku].sort()
      );

      const clerkDashboard = await clerk.get('/api/v1/dashboard');
      expect(clerkDashboard.status).toBe(200);
      expect(clerkDashboard.body.data.summary.valuationVisible).toBe(false);
      expect(clerkDashboard.body.data.summary.inventoryValuationMinor).toBeNull();
      expect(clerkDashboard.body.data.summary.lowStockCount).toBe(1);
      expect(
        clerkDashboard.body.data.lowStock.every((row) => row.averageCost === undefined)
      ).toBe(true);

      const hidden = await otherOwner.get('/api/v1/dashboard');
      expect(hidden.status).toBe(200);
      expect(hidden.body.data.summary.activeSkus).toBe(0);
    },
    TEST_TIMEOUT
  );

  it(
    'scopes reports and blocks financial reports for clerks',
    async () => {
      const manager = await inviteUser(owner, {
        role: 'manager',
        storeIds: [storeA.id],
        emailLabel: 'rep-manager'
      });
      const clerk = await inviteUser(owner, {
        role: 'clerk',
        storeIds: [storeA.id],
        emailLabel: 'rep-clerk-reports'
      });

      const ownerSummary = await owner.get('/api/v1/reports/stock-summary?limit=100');
      expect(ownerSummary.status).toBe(200);
      expect(ownerSummary.body.meta.total).toBe(4);
      expect(ownerSummary.body.data.rows.every((row) => row.availableQty >= 0)).toBe(true);

      const managerSummary = await manager.get('/api/v1/reports/stock-summary?limit=100');
      expect(managerSummary.status).toBe(200);
      expect(managerSummary.body.meta.total).toBe(3);

      const clerkSummary = await clerk.get('/api/v1/reports/stock-summary');
      expect(clerkSummary.status).toBe(200);
      expect(
        clerkSummary.body.data.rows.every((row) => row.averageCost === undefined)
      ).toBe(true);
      expect(
        (await clerk.get('/api/v1/reports/stock-valuation')).status
      ).toBe(403);

      const valuation = await manager.get('/api/v1/reports/stock-valuation');
      expect(valuation.status).toBe(200);
      expect(valuation.body.data.costingMethod).toBe('moving_weighted_average');
      expect(valuation.body.data.rows).toHaveLength(1);
      expect(valuation.body.data.rows[0].storeName).toBe('Reporting main');
      expect(valuation.body.data.totals.costValue).toBe(10 * 100 + 5 * 800 + 2 * 50);

      const movements = await owner.get(
        '/api/v1/reports/stock-movement?movementType=opening&limit=100'
      );
      expect(movements.status).toBe(200);
      expect(movements.body.meta.total).toBe(4);
      expect(movements.body.data.rows.every((row) => row.movementType === 'opening')).toBe(true);
      expect((await clerk.get('/api/v1/reports/stock-movement')).status).toBe(403);

      const purchases = await owner.get('/api/v1/reports/purchase-summary');
      expect(purchases.status).toBe(200);
      expect(purchases.body.data.rows).toHaveLength(1);
      expect(purchases.body.data.rows[0]).toMatchObject({
        supplierName: 'Reporting supplier',
        orderCount: 1,
        outstandingOrders: 1,
        orderedValue: 500
      });

      const adjustments = await owner.get('/api/v1/reports/adjustment-summary');
      expect(adjustments.status).toBe(200);
      expect(adjustments.body.data.rows).toEqual([
        expect.objectContaining({
          reasonCode: 'damage',
          adjustmentCount: 1,
          pendingCount: 1,
          quantityImpact: 1,
          valueImpact: 100
        })
      ]);

      const transfers = await owner.get('/api/v1/reports/transfer-performance');
      expect(transfers.status).toBe(200);
      expect(transfers.body.data.rows).toHaveLength(1);
      expect(transfers.body.data.summary).toMatchObject({
        requestedQty: 1,
        dispatchedQty: 0,
        inTransitQty: 0
      });

      const outOfRange = await owner.get(
        '/api/v1/reports/stock-movement?from=2025-01-01T00:00:00.000Z&to=2026-06-01T00:00:00.000Z'
      );
      expect(outOfRange.status).toBe(400);
    },
    TEST_TIMEOUT
  );

  it(
    'opens, deduplicates, and resolves low-stock alerts',
    async () => {
      const first = await owner.get('/api/v1/inventory/alerts');
      expect(first.status).toBe(200);
      expect(first.body.meta.total).toBe(2);
      expect(first.body.data.alerts.map((row) => row.productSku).sort()).toEqual(
        [cups.sku, pens.sku].sort()
      );

      const again = await owner.get('/api/v1/inventory/alerts');
      expect(again.body.meta.total).toBe(2);
      const openAlerts = await StockAlert.find({ businessId, state: 'open' }).lean();
      expect(openAlerts).toHaveLength(2);

      const found = await owner.post('/api/v1/adjustments').send({
        storeId: storeA.id,
        reasonCode: 'found',
        items: [{ productId: pens.id, quantityDelta: 20, unitCost: 50 }]
      });
      expect(found.status).toBe(201);
      const adjustmentId = found.body.data.adjustment.id;
      expect((await owner.post(`/api/v1/adjustments/${adjustmentId}/submit`)).status).toBe(200);
      expect(
        (await owner
          .post(`/api/v1/adjustments/${adjustmentId}/post`)
          .set('Idempotency-Key', randomUUID())).status
      ).toBe(201);

      const resolved = await owner.get('/api/v1/inventory/alerts');
      expect(resolved.body.meta.total).toBe(1);
      expect(resolved.body.data.alerts[0].productSku).toBe(cups.sku);
      expect(resolved.body.data.alerts[0].storeId).toBe(storeB.id);

      const resolvedRecord = await StockAlert.findOne({
        businessId,
        storeId: storeA.id,
        productId: pens.id,
        state: 'resolved'
      }).lean();
      expect(resolvedRecord).toBeTruthy();
      expect(resolvedRecord.resolvedAt).toBeTruthy();
    },
    TEST_TIMEOUT
  );

  it(
    'scopes the audit log and hides account administration from managers and viewers',
    async () => {
      const manager = await inviteUser(owner, {
        role: 'manager',
        storeIds: [storeA.id],
        emailLabel: 'audit-manager'
      });
      const viewer = await inviteUser(owner, {
        role: 'viewer',
        storeIds: [storeA.id],
        emailLabel: 'audit-viewer'
      });

      await AuditLog.create({
        businessId,
        storeId: storeA.id,
        actorUserId: ownerUserId,
        action: 'user.invited',
        entityType: 'User',
        entityId: ownerUserId,
        summary: 'Account administration event'
      });
      await AuditLog.create({
        businessId,
        storeId: storeB.id,
        actorUserId: ownerUserId,
        action: 'stock_count.created',
        entityType: 'StockCount',
        entityId: ownerUserId,
        summary: 'Branch-only event'
      });

      const ownerLog = await owner.get('/api/v1/audit-logs?limit=100');
      expect(ownerLog.status).toBe(200);
      const ownerActions = ownerLog.body.data.entries.map((entry) => entry.action);
      expect(ownerActions).toContain('adjustment.posted');
      expect(ownerActions).toContain('user.invited');
      expect(ownerActions).toContain('stock_count.created');

      const managerLog = await manager.get('/api/v1/audit-logs?limit=100');
      expect(managerLog.status).toBe(200);
      const managerActions = managerLog.body.data.entries.map((entry) => entry.action);
      expect(managerActions).not.toContain('user.invited');
      expect(managerActions).toContain('adjustment.posted');
      expect(
        managerLog.body.data.entries.every((entry) => entry.storeId === storeA.id)
      ).toBe(true);

      const viewerLog = await viewer.get('/api/v1/audit-logs?limit=100');
      expect(viewerLog.status).toBe(200);
      expect(viewerLog.body.data.entries.map((entry) => entry.action)).not.toContain(
        'user.invited'
      );

      const filtered = await owner.get('/api/v1/audit-logs?action=adjustment.posted');
      expect(filtered.status).toBe(200);
      expect(
        filtered.body.data.entries.every((entry) => entry.action === 'adjustment.posted')
      ).toBe(true);

      const clerk = await inviteUser(owner, {
        role: 'clerk',
        storeIds: [storeA.id],
        emailLabel: 'audit-clerk'
      });
      expect((await clerk.get('/api/v1/audit-logs')).status).toBe(403);
    },
    TEST_TIMEOUT
  );
});
