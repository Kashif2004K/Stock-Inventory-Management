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
import { requireIdempotencyKey, runIdempotent } from '../inventory/idempotency.js';
import { Store } from '../stores/models/Store.js';
import { PURCHASE_ORDER_STATUSES, PurchaseOrder } from './models/PurchaseOrder.js';
import {
  cancelPurchaseOrder,
  createPurchaseOrder,
  findPurchaseOrder,
  purchaseOrderFilter,
  receivePurchaseOrder,
  serializePurchaseOrder,
  storeLookupFor,
  submitPurchaseOrder,
  updateDraftPurchaseOrder
} from './purchase-order.service.js';

const moneySchema = z.number().int().safe().nonnegative();

const orderItemSchema = z
  .object({
    productId: objectIdSchema,
    quantity: z.number().positive().finite(),
    unitCost: moneySchema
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
    supplierId: objectIdSchema,
    items: z.array(orderItemSchema).min(1).max(100),
    taxTotal: moneySchema.optional().default(0),
    discountTotal: moneySchema.optional().default(0)
  })
  .strict()
  .superRefine((value, ctx) => uniqueProductLines(value.items, ctx));

const patchBodySchema = z
  .object({
    storeId: objectIdSchema.optional(),
    supplierId: objectIdSchema.optional(),
    items: z.array(orderItemSchema).min(1).max(100).optional(),
    taxTotal: moneySchema.optional(),
    discountTotal: moneySchema.optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.items) uniqueProductLines(value.items, ctx);
  });

const receiveBodySchema = z
  .object({
    items: z
      .array(
        z
          .object({
            productId: objectIdSchema,
            receivedQty: z.number().positive().finite(),
            unitCost: moneySchema.optional()
          })
          .strict()
      )
      .min(1)
      .max(100),
    note: z.string().trim().max(500).optional().default('')
  })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set();
    value.items.forEach((item, index) => {
      if (seen.has(item.productId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['items', index, 'productId'],
          message: 'A receipt cannot repeat the same product line.'
        });
      }
      seen.add(item.productId);
    });
  });

const listQuerySchema = z
  .object({
    ...paginationShape,
    status: z.enum(PURCHASE_ORDER_STATUSES).optional(),
    storeId: objectIdSchema.optional(),
    supplierId: objectIdSchema.optional(),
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

export const purchaseOrderRouter = Router();
purchaseOrderRouter.use(authenticate, enforceBusinessAccess);

purchaseOrderRouter.get(
  '/',
  requirePermission('viewPurchasing'),
  asyncHandler(async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    await assertStoreFilter(req.auth, query.storeId);
    const filter = purchaseOrderFilter(req.auth, query);
    const { skip, limit } = paginationWindow(query);

    const [total, orders] = await Promise.all([
      PurchaseOrder.countDocuments(filter),
      PurchaseOrder.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean()
    ]);
    const storesById = await storeLookupFor(orders);

    res.json({
      success: true,
      data: {
        purchaseOrders: orders.map((order) =>
          serializePurchaseOrder(order, storesById.get(order.storeId.toString()))
        )
      },
      meta: paginationMeta({ page: query.page, limit: query.limit, total })
    });
  })
);

purchaseOrderRouter.post(
  '/',
  requirePermission('createPurchaseOrder'),
  asyncHandler(async (req, res) => {
    const input = createBodySchema.parse(req.body);
    const { order, store } = await createPurchaseOrder(req.auth, input);
    res.status(201).json({
      success: true,
      data: { purchaseOrder: serializePurchaseOrder(order, store) },
      meta: {}
    });
  })
);

purchaseOrderRouter.get(
  '/:orderId',
  requirePermission('viewPurchasing'),
  asyncHandler(async (req, res) => {
    const orderId = objectIdSchema.parse(req.params.orderId);
    const order = await findPurchaseOrder(req.auth, orderId);
    const store = await Store.findById(order.storeId).select('name code').lean();
    res.json({
      success: true,
      data: { purchaseOrder: serializePurchaseOrder(order, store) },
      meta: {}
    });
  })
);

purchaseOrderRouter.patch(
  '/:orderId',
  requirePermission('createPurchaseOrder'),
  asyncHandler(async (req, res) => {
    const orderId = objectIdSchema.parse(req.params.orderId);
    const input = patchBodySchema.parse(req.body);
    const { order, store } = await updateDraftPurchaseOrder(req.auth, orderId, input);
    res.json({
      success: true,
      data: { purchaseOrder: serializePurchaseOrder(order, store) },
      meta: {}
    });
  })
);

purchaseOrderRouter.post(
  '/:orderId/submit',
  requirePermission('createPurchaseOrder'),
  asyncHandler(async (req, res) => {
    const orderId = objectIdSchema.parse(req.params.orderId);
    const order = await submitPurchaseOrder(req.auth, orderId);
    const store = await Store.findById(order.storeId).select('name code').lean();
    res.json({
      success: true,
      data: { purchaseOrder: serializePurchaseOrder(order, store) },
      meta: {}
    });
  })
);

purchaseOrderRouter.post(
  '/:orderId/receive',
  requirePermission('receivePurchase'),
  asyncHandler(async (req, res) => {
    const orderId = objectIdSchema.parse(req.params.orderId);
    const idempotencyKey = requireIdempotencyKey(req);
    const receipt = receiveBodySchema.parse(req.body);

    const result = await runIdempotent({
      businessId: req.auth.business._id,
      key: idempotencyKey,
      method: 'POST',
      route: `/purchase-orders/${orderId}/receive`,
      payload: receipt,
      handler: async () => {
        const { order, movements } = await receivePurchaseOrder({
          auth: req.auth,
          orderId,
          receipt: { ...receipt, idempotencyKey }
        });
        const store = await Store.findById(order.storeId).select('name code').lean();
        return {
          status: 201,
          body: {
            success: true,
            data: {
              purchaseOrder: serializePurchaseOrder(order, store),
              movements: movements.map((movement) => ({
                id: movement._id.toString(),
                productId: movement.productId.toString(),
                quantityDelta: movement.quantityDelta,
                unitCost: movement.unitCost,
                balanceAfter: movement.balanceAfter
              }))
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

purchaseOrderRouter.post(
  '/:orderId/cancel',
  requirePermission('createPurchaseOrder'),
  asyncHandler(async (req, res) => {
    const orderId = objectIdSchema.parse(req.params.orderId);
    const order = await cancelPurchaseOrder(req.auth, orderId);
    const store = await Store.findById(order.storeId).select('name code').lean();
    res.json({
      success: true,
      data: { purchaseOrder: serializePurchaseOrder(order, store) },
      meta: {}
    });
  })
);
