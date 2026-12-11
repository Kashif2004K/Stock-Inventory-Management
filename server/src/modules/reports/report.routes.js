import { Router } from 'express';
import { z } from 'zod';
import { authenticate, enforceBusinessAccess } from '../../middleware/authenticate.js';
import { requirePermission } from '../../shared/auth/permissions.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import { MOVEMENT_TYPES, SOURCE_TYPES } from '../inventory/models/StockMovement.js';
import { ADJUSTMENT_REASONS, ADJUSTMENT_STATUSES } from '../adjustments/models/StockAdjustment.js';
import { PURCHASE_ORDER_STATUSES } from '../purchase-orders/models/PurchaseOrder.js';
import { TRANSFER_STATUSES } from '../transfers/models/StockTransfer.js';
import {
  objectIdSchema,
  paginationMeta,
  paginationShape,
  paginationWindow
} from '../../shared/validation/pagination.js';
import {
  adjustmentSummaryReport,
  lowStockReport,
  purchaseSummaryReport,
  stockMovementReport,
  stockSummaryReport,
  stockValuationReport,
  transferPerformanceReport
} from './report.service.js';

const dateSchema = z.string().trim().max(40).optional();

const baseQuerySchema = z
  .object({
    ...paginationShape,
    storeId: objectIdSchema.optional(),
    from: dateSchema,
    to: dateSchema
  })
  .strict();

const stockSummaryQuerySchema = baseQuerySchema
  .extend({
    categoryId: objectIdSchema.optional(),
    search: z.string().trim().max(100).optional()
  })
  .strict();

const valuationQuerySchema = z
  .object({
    storeId: objectIdSchema.optional(),
    groupBy: z.enum(['store', 'product']).default('store')
  })
  .strict();

const movementQuerySchema = baseQuerySchema
  .extend({
    productId: objectIdSchema.optional(),
    movementType: z.enum(MOVEMENT_TYPES).optional(),
    sourceType: z.enum(SOURCE_TYPES).optional()
  })
  .strict();

const purchaseQuerySchema = baseQuerySchema
  .extend({
    supplierId: objectIdSchema.optional(),
    status: z.enum(PURCHASE_ORDER_STATUSES).optional()
  })
  .strict();

const adjustmentQuerySchema = baseQuerySchema
  .extend({
    reasonCode: z.enum(ADJUSTMENT_REASONS).optional(),
    status: z.enum(ADJUSTMENT_STATUSES).optional()
  })
  .strict();

const transferQuerySchema = baseQuerySchema
  .extend({
    status: z.enum(TRANSFER_STATUSES).optional()
  })
  .strict();

function sendRows(res, { rows, total }, query, auth) {
  const visibleRows = ['owner', 'admin', 'manager', 'viewer'].includes(auth.membership.role)
    ? rows
    : rows.map(({ averageCost: _averageCost, ...row }) => row);
  res.json({
    success: true,
    data: { rows: visibleRows },
    meta: paginationMeta({ page: query.page, limit: query.limit, total })
  });
}

export const reportRouter = Router();
reportRouter.use(authenticate, enforceBusinessAccess);

reportRouter.get(
  '/stock-summary',
  requirePermission('viewInventory'),
  asyncHandler(async (req, res) => {
    const query = stockSummaryQuerySchema.parse(req.query);
    const result = await stockSummaryReport(req.auth, {
      ...query,
      ...paginationWindow(query)
    });
    sendRows(res, result, query, req.auth);
  })
);

reportRouter.get(
  '/low-stock',
  requirePermission('viewInventory'),
  asyncHandler(async (req, res) => {
    const query = stockSummaryQuerySchema.parse(req.query);
    const result = await lowStockReport(req.auth, {
      ...query,
      ...paginationWindow(query)
    });
    sendRows(res, result, query, req.auth);
  })
);

reportRouter.get(
  '/stock-valuation',
  requirePermission('viewFinancialReports'),
  asyncHandler(async (req, res) => {
    const query = valuationQuerySchema.parse(req.query);
    const result = await stockValuationReport(req.auth, query);
    res.json({ success: true, data: result, meta: {} });
  })
);

reportRouter.get(
  '/stock-movement',
  requirePermission('viewFinancialReports'),
  asyncHandler(async (req, res) => {
    const query = movementQuerySchema.parse(req.query);
    const result = await stockMovementReport(req.auth, {
      ...query,
      ...paginationWindow(query)
    });
    res.json({
      success: true,
      data: { rows: result.rows, from: result.from, to: result.to },
      meta: paginationMeta({ page: query.page, limit: query.limit, total: result.total })
    });
  })
);

reportRouter.get(
  '/purchase-summary',
  requirePermission('viewFinancialReports'),
  asyncHandler(async (req, res) => {
    const query = purchaseQuerySchema.parse(req.query);
    const result = await purchaseSummaryReport(req.auth, query);
    res.json({ success: true, data: result, meta: {} });
  })
);

reportRouter.get(
  '/adjustment-summary',
  requirePermission('viewFinancialReports'),
  asyncHandler(async (req, res) => {
    const query = adjustmentQuerySchema.parse(req.query);
    const result = await adjustmentSummaryReport(req.auth, query);
    res.json({ success: true, data: result, meta: {} });
  })
);

reportRouter.get(
  '/transfer-performance',
  requirePermission('viewFinancialReports'),
  asyncHandler(async (req, res) => {
    const query = transferQuerySchema.parse(req.query);
    const result = await transferPerformanceReport(req.auth, {
      ...query,
      ...paginationWindow(query)
    });
    res.json({
      success: true,
      data: {
        rows: result.rows,
        summary: result.summary,
        from: result.from,
        to: result.to
      },
      meta: paginationMeta({ page: query.page, limit: query.limit, total: result.total })
    });
  })
);
