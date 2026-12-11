import { Router } from 'express';
import { z } from 'zod';
import { authenticate, enforceBusinessAccess } from '../../middleware/authenticate.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import { requirePermission, withStoreScope } from '../../shared/auth/permissions.js';
import { ValidationError } from '../../shared/errors/AppError.js';
import {
  objectIdSchema,
  paginationMeta,
  paginationShape,
  paginationWindow
} from '../../shared/validation/pagination.js';
import { serializeMovement } from '../inventory/inventory.service.js';
import { requireIdempotencyKey, runIdempotent } from '../inventory/idempotency.js';
import { Store } from '../stores/models/Store.js';
import { STOCK_COUNT_STATUSES, StockCount } from './models/StockCount.js';
import {
  approveStockCount,
  cancelStockCount,
  createStockCount,
  findStockCount,
  postStockCount,
  rejectStockCount,
  saveCountedItems,
  serializeStockCount,
  startStockCount,
  stockCountFilter,
  storeLookupFor,
  submitStockCount
} from './stock-count.service.js';

const countLineSchema = z
  .object({
    productId: objectIdSchema
  })
  .strict();

const countedLineSchema = z
  .object({
    productId: objectIdSchema,
    countedQty: z.number().finite().nonnegative()
  })
  .strict();

function uniqueProducts(items, ctx) {
  const seen = new Set();
  items.forEach((item, index) => {
    if (seen.has(item.productId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['items', index, 'productId'],
        message: 'Duplicate product lines are not allowed.'
      });
    }
    seen.add(item.productId);
  });
}

const createBodySchema = z
  .object({
    storeId: objectIdSchema,
    items: z.array(countLineSchema).min(1).max(200)
  })
  .strict()
  .superRefine((value, ctx) => uniqueProducts(value.items, ctx));

const countedItemsBodySchema = z
  .object({
    items: z.array(countedLineSchema).min(1).max(200)
  })
  .strict()
  .superRefine((value, ctx) => uniqueProducts(value.items, ctx));

const approveBodySchema = z
  .object({
    reconciliationNote: z.string().trim().max(1000).optional().default('')
  })
  .strict();

const rejectBodySchema = z
  .object({
    reason: z.string().trim().max(500).optional().default('')
  })
  .strict();

const listQuerySchema = z
  .object({
    ...paginationShape,
    status: z.enum(STOCK_COUNT_STATUSES).optional(),
    storeId: objectIdSchema.optional(),
    search: z.string().trim().max(100).optional()
  })
  .strict();

async function assertStoreFilter(auth, storeId) {
  if (!storeId) return;
  const scoped = await Store.exists(
    withStoreScope(auth.membership, { _id: storeId, businessId: auth.business._id })
  );
  if (!scoped) throw new ValidationError('Invalid store filter.');
}

async function storeFor(count) {
  return Store.findById(count.storeId).select('name code').lean();
}

async function respondWithCount(res, count) {
  const store = await storeFor(count);
  res.json({
    success: true,
    data: { stockCount: serializeStockCount(count, store) },
    meta: {}
  });
}

export const stockCountRouter = Router();
stockCountRouter.use(authenticate, enforceBusinessAccess);

stockCountRouter.get(
  '/',
  requirePermission('viewInventory'),
  asyncHandler(async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    await assertStoreFilter(req.auth, query.storeId);
    const filter = stockCountFilter(req.auth, query);
    const { skip, limit } = paginationWindow(query);

    const [total, counts] = await Promise.all([
      StockCount.countDocuments(filter),
      StockCount.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean()
    ]);
    const storesById = await storeLookupFor(counts);

    res.json({
      success: true,
      data: {
        stockCounts: counts.map((count) =>
          serializeStockCount(count, storesById.get(count.storeId.toString()))
        )
      },
      meta: paginationMeta({ page: query.page, limit: query.limit, total })
    });
  })
);

stockCountRouter.post(
  '/',
  requirePermission('createStockCount'),
  asyncHandler(async (req, res) => {
    const input = createBodySchema.parse(req.body);
    const { count, store } = await createStockCount(req.auth, input);
    res.status(201).json({
      success: true,
      data: { stockCount: serializeStockCount(count, store) },
      meta: {}
    });
  })
);

stockCountRouter.get(
  '/:countId',
  requirePermission('viewInventory'),
  asyncHandler(async (req, res) => {
    const countId = objectIdSchema.parse(req.params.countId);
    const count = await findStockCount(req.auth, countId);
    const store = await storeFor(count);
    res.json({
      success: true,
      data: { stockCount: serializeStockCount(count, store) },
      meta: {}
    });
  })
);

stockCountRouter.post(
  '/:countId/start',
  requirePermission('createStockCount'),
  asyncHandler(async (req, res) => {
    const countId = objectIdSchema.parse(req.params.countId);
    const count = await startStockCount(req.auth, countId);
    await respondWithCount(res, count);
  })
);

stockCountRouter.patch(
  '/:countId/items',
  requirePermission('createStockCount'),
  asyncHandler(async (req, res) => {
    const countId = objectIdSchema.parse(req.params.countId);
    const input = countedItemsBodySchema.parse(req.body);
    const count = await saveCountedItems(req.auth, countId, input.items);
    await respondWithCount(res, count);
  })
);

stockCountRouter.post(
  '/:countId/submit',
  requirePermission('createStockCount'),
  asyncHandler(async (req, res) => {
    const countId = objectIdSchema.parse(req.params.countId);
    const count = await submitStockCount(req.auth, countId);
    await respondWithCount(res, count);
  })
);

stockCountRouter.post(
  '/:countId/approve',
  requirePermission('approveStockCount'),
  asyncHandler(async (req, res) => {
    const countId = objectIdSchema.parse(req.params.countId);
    const input = approveBodySchema.parse(req.body ?? {});
    const count = await approveStockCount(req.auth, countId, input);
    await respondWithCount(res, count);
  })
);

stockCountRouter.post(
  '/:countId/reject',
  requirePermission('approveStockCount'),
  asyncHandler(async (req, res) => {
    const countId = objectIdSchema.parse(req.params.countId);
    const input = rejectBodySchema.parse(req.body ?? {});
    const count = await rejectStockCount(req.auth, countId, input);
    await respondWithCount(res, count);
  })
);

stockCountRouter.post(
  '/:countId/post',
  requirePermission('approveStockCount'),
  asyncHandler(async (req, res) => {
    const countId = objectIdSchema.parse(req.params.countId);
    const idempotencyKey = requireIdempotencyKey(req);

    const result = await runIdempotent({
      businessId: req.auth.business._id,
      key: idempotencyKey,
      method: 'POST',
      route: `/stock-counts/${countId}/post`,
      payload: {},
      handler: async () => {
        const { count, movements } = await postStockCount(req.auth, countId, {
          idempotencyKey
        });
        const store = await storeFor(count);
        return {
          status: 201,
          body: {
            success: true,
            data: {
              stockCount: serializeStockCount(count, store),
              movements: movements.map(serializeMovement)
            },
            meta: { replayed: false }
          }
        };
      }
    });

    const body = result.replayed
      ? { ...result.body, meta: { ...result.body.meta, replayed: true } }
      : result.body;
    res.status(result.status).json(body);
  })
);

stockCountRouter.post(
  '/:countId/cancel',
  requirePermission('createStockCount'),
  asyncHandler(async (req, res) => {
    const countId = objectIdSchema.parse(req.params.countId);
    const count = await cancelStockCount(req.auth, countId);
    await respondWithCount(res, count);
  })
);
