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
import { ADJUSTMENT_REASONS, ADJUSTMENT_STATUSES, StockAdjustment } from './models/StockAdjustment.js';
import {
  adjustmentFilter,
  approveAdjustment,
  cancelAdjustment,
  createAdjustment,
  findAdjustment,
  postAdjustment,
  rejectAdjustment,
  serializeAdjustment,
  storeLookupFor,
  submitAdjustment,
  updateDraftAdjustment
} from './adjustment.service.js';

const moneySchema = z.number().int().safe().nonnegative();

const itemSchema = z
  .object({
    productId: objectIdSchema,
    quantityDelta: z
      .number()
      .finite()
      .refine((value) => value !== 0, 'Quantity delta cannot be zero.'),
    unitCost: moneySchema.optional(),
    note: z.string().trim().max(300).optional().default('')
  })
  .strict();

function uniqueProductLines(items, ctx) {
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
    reasonCode: z.enum(ADJUSTMENT_REASONS),
    items: z.array(itemSchema).min(1).max(100)
  })
  .strict()
  .superRefine((value, ctx) => uniqueProductLines(value.items, ctx));

const patchBodySchema = z
  .object({
    storeId: objectIdSchema.optional(),
    reasonCode: z.enum(ADJUSTMENT_REASONS).optional(),
    items: z.array(itemSchema).min(1).max(100).optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.items) uniqueProductLines(value.items, ctx);
  });

const rejectBodySchema = z
  .object({
    reason: z.string().trim().max(500).optional().default('')
  })
  .strict();

const listQuerySchema = z
  .object({
    ...paginationShape,
    status: z.enum(ADJUSTMENT_STATUSES).optional(),
    reasonCode: z.enum(ADJUSTMENT_REASONS).optional(),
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

async function storeFor(adjustment) {
  return Store.findById(adjustment.storeId).select('name code').lean();
}

export const adjustmentRouter = Router();
adjustmentRouter.use(authenticate, enforceBusinessAccess);

adjustmentRouter.get(
  '/',
  requirePermission('viewInventory'),
  asyncHandler(async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    await assertStoreFilter(req.auth, query.storeId);
    const filter = adjustmentFilter(req.auth, query);
    const { skip, limit } = paginationWindow(query);

    const [total, adjustments] = await Promise.all([
      StockAdjustment.countDocuments(filter),
      StockAdjustment.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean()
    ]);
    const storesById = await storeLookupFor(adjustments);

    res.json({
      success: true,
      data: {
        adjustments: adjustments.map((adjustment) =>
          serializeAdjustment(adjustment, storesById.get(adjustment.storeId.toString()))
        )
      },
      meta: paginationMeta({ page: query.page, limit: query.limit, total })
    });
  })
);

adjustmentRouter.post(
  '/',
  requirePermission('createAdjustment'),
  asyncHandler(async (req, res) => {
    const input = createBodySchema.parse(req.body);
    const { adjustment, store } = await createAdjustment(req.auth, input);
    res.status(201).json({
      success: true,
      data: { adjustment: serializeAdjustment(adjustment, store) },
      meta: {}
    });
  })
);

adjustmentRouter.get(
  '/:adjustmentId',
  requirePermission('viewInventory'),
  asyncHandler(async (req, res) => {
    const adjustmentId = objectIdSchema.parse(req.params.adjustmentId);
    const adjustment = await findAdjustment(req.auth, adjustmentId);
    const store = await storeFor(adjustment);
    res.json({
      success: true,
      data: { adjustment: serializeAdjustment(adjustment, store) },
      meta: {}
    });
  })
);

adjustmentRouter.patch(
  '/:adjustmentId',
  requirePermission('createAdjustment'),
  asyncHandler(async (req, res) => {
    const adjustmentId = objectIdSchema.parse(req.params.adjustmentId);
    const input = patchBodySchema.parse(req.body);
    const { adjustment, store } = await updateDraftAdjustment(req.auth, adjustmentId, input);
    res.json({
      success: true,
      data: { adjustment: serializeAdjustment(adjustment, store) },
      meta: {}
    });
  })
);

async function respondWithAdjustment(res, adjustment) {
  const store = await storeFor(adjustment);
  res.json({
    success: true,
    data: { adjustment: serializeAdjustment(adjustment, store) },
    meta: {}
  });
}

adjustmentRouter.post(
  '/:adjustmentId/submit',
  requirePermission('createAdjustment'),
  asyncHandler(async (req, res) => {
    const adjustmentId = objectIdSchema.parse(req.params.adjustmentId);
    const adjustment = await submitAdjustment(req.auth, adjustmentId);
    await respondWithAdjustment(res, adjustment);
  })
);

adjustmentRouter.post(
  '/:adjustmentId/approve',
  requirePermission('approveAdjustment'),
  asyncHandler(async (req, res) => {
    const adjustmentId = objectIdSchema.parse(req.params.adjustmentId);
    const adjustment = await approveAdjustment(req.auth, adjustmentId);
    await respondWithAdjustment(res, adjustment);
  })
);

adjustmentRouter.post(
  '/:adjustmentId/reject',
  requirePermission('approveAdjustment'),
  asyncHandler(async (req, res) => {
    const adjustmentId = objectIdSchema.parse(req.params.adjustmentId);
    const input = rejectBodySchema.parse(req.body ?? {});
    const adjustment = await rejectAdjustment(req.auth, adjustmentId, input);
    await respondWithAdjustment(res, adjustment);
  })
);

adjustmentRouter.post(
  '/:adjustmentId/post',
  requirePermission('approveAdjustment'),
  asyncHandler(async (req, res) => {
    const adjustmentId = objectIdSchema.parse(req.params.adjustmentId);
    const idempotencyKey = requireIdempotencyKey(req);

    const result = await runIdempotent({
      businessId: req.auth.business._id,
      key: idempotencyKey,
      method: 'POST',
      route: `/adjustments/${adjustmentId}/post`,
      payload: {},
      handler: async () => {
        const { adjustment, movements } = await postAdjustment(req.auth, adjustmentId, {
          idempotencyKey
        });
        const store = await storeFor(adjustment);
        return {
          status: 201,
          body: {
            success: true,
            data: {
              adjustment: serializeAdjustment(adjustment, store),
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

adjustmentRouter.post(
  '/:adjustmentId/cancel',
  requirePermission('createAdjustment'),
  asyncHandler(async (req, res) => {
    const adjustmentId = objectIdSchema.parse(req.params.adjustmentId);
    const adjustment = await cancelAdjustment(req.auth, adjustmentId);
    await respondWithAdjustment(res, adjustment);
  })
);
