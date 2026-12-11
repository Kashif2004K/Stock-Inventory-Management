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
import { TRANSFER_STATUSES, StockTransfer } from './models/StockTransfer.js';
import {
  approveTransfer,
  cancelTransfer,
  createTransfer,
  dispatchTransfer,
  findTransfer,
  receiveTransfer,
  rejectTransfer,
  requestTransfer,
  serializeTransfer,
  transferFilter,
  updateDraftTransfer
} from './transfer.service.js';

const quantitySchema = z.number().finite().positive();

const transferLineSchema = z
  .object({
    productId: objectIdSchema,
    requestedQty: quantitySchema
  })
  .strict();

const receiveLineSchema = z
  .object({
    productId: objectIdSchema,
    receivedQty: z.number().finite().nonnegative().default(0),
    discrepancyQty: z.number().finite().nonnegative().default(0),
    discrepancyReason: z.string().trim().max(500).optional().default('')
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
    fromStoreId: objectIdSchema,
    toStoreId: objectIdSchema,
    items: z.array(transferLineSchema).min(1).max(100)
  })
  .strict()
  .superRefine((value, ctx) => uniqueProducts(value.items, ctx));

const patchBodySchema = z
  .object({
    fromStoreId: objectIdSchema.optional(),
    toStoreId: objectIdSchema.optional(),
    items: z.array(transferLineSchema).min(1).max(100).optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.items) uniqueProducts(value.items, ctx);
  });

const receiveBodySchema = z
  .object({
    items: z.array(receiveLineSchema).min(1).max(100)
  })
  .strict()
  .superRefine((value, ctx) => uniqueProducts(value.items, ctx));

const rejectBodySchema = z
  .object({
    reason: z.string().trim().max(500).optional().default('')
  })
  .strict();

const listQuerySchema = z
  .object({
    ...paginationShape,
    status: z.enum(TRANSFER_STATUSES).optional(),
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

async function respondWithTransfer(res, transfer) {
  res.json({
    success: true,
    data: { transfer: serializeTransfer(transfer) },
    meta: {}
  });
}

export const transferRouter = Router();
transferRouter.use(authenticate, enforceBusinessAccess);

transferRouter.get(
  '/',
  requirePermission('viewInventory'),
  asyncHandler(async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    await assertStoreFilter(req.auth, query.storeId);
    const filter = transferFilter(req.auth, query);
    const { skip, limit } = paginationWindow(query);

    const [total, transfers] = await Promise.all([
      StockTransfer.countDocuments(filter),
      StockTransfer.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean()
    ]);

    res.json({
      success: true,
      data: { transfers: transfers.map(serializeTransfer) },
      meta: paginationMeta({ page: query.page, limit: query.limit, total })
    });
  })
);

transferRouter.post(
  '/',
  requirePermission('createTransfer'),
  asyncHandler(async (req, res) => {
    const input = createBodySchema.parse(req.body);
    const transfer = await createTransfer(req.auth, input);
    res.status(201).json({
      success: true,
      data: { transfer: serializeTransfer(transfer) },
      meta: {}
    });
  })
);

transferRouter.get(
  '/:transferId',
  requirePermission('viewInventory'),
  asyncHandler(async (req, res) => {
    const transferId = objectIdSchema.parse(req.params.transferId);
    const transfer = await findTransfer(req.auth, transferId);
    res.json({
      success: true,
      data: { transfer: serializeTransfer(transfer) },
      meta: {}
    });
  })
);

transferRouter.patch(
  '/:transferId',
  requirePermission('createTransfer'),
  asyncHandler(async (req, res) => {
    const transferId = objectIdSchema.parse(req.params.transferId);
    const input = patchBodySchema.parse(req.body);
    const transfer = await updateDraftTransfer(req.auth, transferId, input);
    await respondWithTransfer(res, transfer);
  })
);

transferRouter.post(
  '/:transferId/request',
  requirePermission('createTransfer'),
  asyncHandler(async (req, res) => {
    const transferId = objectIdSchema.parse(req.params.transferId);
    const transfer = await requestTransfer(req.auth, transferId);
    await respondWithTransfer(res, transfer);
  })
);

transferRouter.post(
  '/:transferId/approve',
  requirePermission('approveTransfer'),
  asyncHandler(async (req, res) => {
    const transferId = objectIdSchema.parse(req.params.transferId);
    const transfer = await approveTransfer(req.auth, transferId);
    await respondWithTransfer(res, transfer);
  })
);

transferRouter.post(
  '/:transferId/reject',
  requirePermission('approveTransfer'),
  asyncHandler(async (req, res) => {
    const transferId = objectIdSchema.parse(req.params.transferId);
    const input = rejectBodySchema.parse(req.body ?? {});
    const transfer = await rejectTransfer(req.auth, transferId, input);
    await respondWithTransfer(res, transfer);
  })
);

transferRouter.post(
  '/:transferId/dispatch',
  requirePermission('executeTransfer'),
  asyncHandler(async (req, res) => {
    const transferId = objectIdSchema.parse(req.params.transferId);
    const idempotencyKey = requireIdempotencyKey(req);

    const result = await runIdempotent({
      businessId: req.auth.business._id,
      key: idempotencyKey,
      method: 'POST',
      route: `/transfers/${transferId}/dispatch`,
      payload: {},
      handler: async () => {
        const { transfer, movements } = await dispatchTransfer(req.auth, transferId, {
          idempotencyKey
        });
        return {
          status: 201,
          body: {
            success: true,
            data: {
              transfer: serializeTransfer(transfer),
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

transferRouter.post(
  '/:transferId/receive',
  requirePermission('executeTransfer'),
  asyncHandler(async (req, res) => {
    const transferId = objectIdSchema.parse(req.params.transferId);
    const input = receiveBodySchema.parse(req.body);
    const idempotencyKey = requireIdempotencyKey(req);

    const result = await runIdempotent({
      businessId: req.auth.business._id,
      key: idempotencyKey,
      method: 'POST',
      route: `/transfers/${transferId}/receive`,
      payload: { items: input.items },
      handler: async () => {
        const transfer = await receiveTransfer(req.auth, transferId, {
          lines: input.items,
          idempotencyKey
        });
        return {
          status: 201,
          body: {
            success: true,
            data: { transfer: serializeTransfer(transfer) },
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

transferRouter.post(
  '/:transferId/cancel',
  requirePermission('createTransfer'),
  asyncHandler(async (req, res) => {
    const transferId = objectIdSchema.parse(req.params.transferId);
    const transfer = await cancelTransfer(req.auth, transferId);
    await respondWithTransfer(res, transfer);
  })
);
