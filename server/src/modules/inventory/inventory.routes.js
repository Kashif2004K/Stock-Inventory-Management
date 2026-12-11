import { Router } from 'express';
import { z } from 'zod';
import { authenticate, enforceBusinessAccess } from '../../middleware/authenticate.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import { requirePermission, withStoreFieldScope, withStoreScope } from '../../shared/auth/permissions.js';
import { ValidationError } from '../../shared/errors/AppError.js';
import {
  objectIdSchema,
  paginationMeta,
  paginationShape,
  paginationWindow
} from '../../shared/validation/pagination.js';
import { Product } from '../products/models/Product.js';
import { Store } from '../stores/models/Store.js';
import { StockBalance } from './models/StockBalance.js';
import { StockMovement } from './models/StockMovement.js';
import {
  createOpeningBalances,
  reverseStockMovement,
  serializeMovement
} from './inventory.service.js';
import { requireIdempotencyKey, runIdempotent } from './idempotency.js';
import { listLowStock, syncStockAlerts } from './low-stock.service.js';

const balancesQuerySchema = z
  .object({
    ...paginationShape,
    storeId: objectIdSchema.optional(),
    productId: objectIdSchema.optional()
  })
  .strict();

const alertsQuerySchema = z
  .object({
    ...paginationShape,
    storeId: objectIdSchema.optional(),
    categoryId: objectIdSchema.optional(),
    search: z.string().trim().max(100).optional()
  })
  .strict();

const movementsQuerySchema = z
  .object({
    ...paginationShape,
    storeId: objectIdSchema.optional(),
    productId: objectIdSchema.optional(),
    movementType: z
      .enum([
        'opening',
        'purchase_receipt',
        'sale',
        'customer_return',
        'supplier_return',
        'transfer_out',
        'transfer_in',
        'adjustment_in',
        'adjustment_out',
        'count_variance'
      ])
      .optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional()
  })
  .strict();

const reverseMovementSchema = z
  .object({
    note: z.string().trim().max(500).optional().default('')
  })
  .strict();

const openingBalanceSchema = z
  .object({
    storeId: objectIdSchema,
    items: z
      .array(
        z
          .object({
            productId: objectIdSchema,
            quantity: z.number().positive().finite(),
            unitCostMinor: z.number().int().safe().nonnegative().optional()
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
          message: 'Duplicate product lines are not allowed.'
        });
      }
      seen.add(item.productId);
    });
  });

export const inventoryRouter = Router();
inventoryRouter.use(authenticate, enforceBusinessAccess);

/**
 * Store-scoped filter for inventory reads. A client-supplied storeId is only
 * honoured when the membership actually has scope on that store.
 */
async function inventoryFilter(auth, { storeId, productId }) {
  const filter = withStoreFieldScope(auth.membership, { businessId: auth.business._id });
  if (storeId) {
    const scoped = await Store.exists(
      withStoreScope(auth.membership, { _id: storeId, businessId: auth.business._id })
    );
    if (!scoped) throw new ValidationError('Invalid store filter.');
    filter.storeId = storeId;
  }
  if (productId) filter.productId = productId;
  return filter;
}

inventoryRouter.get(
  '/balances',
  requirePermission('viewInventory'),
  asyncHandler(async (req, res) => {
    const query = balancesQuerySchema.parse(req.query);
    const { skip, limit } = paginationWindow(query);

    const filter = await inventoryFilter(req.auth, query);

    const [total, balances] = await Promise.all([
      StockBalance.countDocuments(filter),
      StockBalance.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit).lean()
    ]);

    const [products, stores] = await Promise.all([
      Product.find({
        _id: { $in: balances.map((balance) => balance.productId) }
      })
        .select('name sku unitOfMeasure isActive')
        .lean(),
      Store.find({ _id: { $in: balances.map((balance) => balance.storeId) } })
        .select('name code')
        .lean()
    ]);
    const productsById = new Map(products.map((product) => [product._id.toString(), product]));
    const storesById = new Map(stores.map((store) => [store._id.toString(), store]));

    res.json({
      success: true,
      data: {
        balances: balances.map((balance) => {
          const product = productsById.get(balance.productId.toString());
          const store = storesById.get(balance.storeId.toString());
          return {
            id: balance._id.toString(),
            storeId: balance.storeId.toString(),
            storeName: store?.name || '',
            storeCode: store?.code || '',
            productId: balance.productId.toString(),
            productName: product?.name || '',
            sku: product?.sku || '',
            unitOfMeasure: product?.unitOfMeasure || 'piece',
            quantityOnHand: balance.quantityOnHand,
            quantityReserved: balance.quantityReserved,
            availableQty: balance.quantityOnHand - balance.quantityReserved,
            averageCost: balance.averageCost,
            version: balance.version,
            updatedAt: balance.updatedAt.toISOString()
          };
        })
      },
      meta: paginationMeta({ page: query.page, limit: query.limit, total })
    });
  })
);

inventoryRouter.get(
  '/alerts',
  requirePermission('viewInventory'),
  asyncHandler(async (req, res) => {
    const query = alertsQuerySchema.parse(req.query);
    if (query.storeId) {
      const scoped = await Store.exists(
        withStoreScope(req.auth.membership, {
          _id: query.storeId,
          businessId: req.auth.business._id
        })
      );
      if (!scoped) throw new ValidationError('Invalid store filter.');
    }

    await syncStockAlerts(req.auth, { storeId: query.storeId });
    const { skip, limit } = paginationWindow(query);
    const result = await listLowStock(req.auth, {
      ...query,
      skip,
      limit
    });

    res.json({
      success: true,
      data: {
        alerts: ['owner', 'admin', 'manager', 'viewer'].includes(req.auth.membership.role)
          ? result.rows
          : result.rows.map(({ averageCost: _averageCost, ...row }) => row)
      },
      meta: paginationMeta({ page: query.page, limit: query.limit, total: result.total })
    });
  })
);

inventoryRouter.get(
  '/movements',
  requirePermission('viewInventory'),
  asyncHandler(async (req, res) => {
    const query = movementsQuerySchema.parse(req.query);
    if (query.from && query.to && query.from > query.to) {
      throw new ValidationError('"from" must be before "to".');
    }
    const { skip, limit } = paginationWindow(query);

    const filter = await inventoryFilter(req.auth, query);
    if (query.movementType) filter.movementType = query.movementType;
    if (query.from || query.to) {
      filter.occurredAt = {};
      if (query.from) filter.occurredAt.$gte = query.from;
      if (query.to) filter.occurredAt.$lte = query.to;
    }

    const [total, movements] = await Promise.all([
      StockMovement.countDocuments(filter),
      StockMovement.find(filter)
        .sort({ occurredAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean()
    ]);

    const [products, stores] = await Promise.all([
      Product.find({ _id: { $in: movements.map((movement) => movement.productId) } })
        .select('name sku unitOfMeasure')
        .lean(),
      Store.find({ _id: { $in: movements.map((movement) => movement.storeId) } })
        .select('name code')
        .lean()
    ]);
    const productsById = new Map(products.map((product) => [product._id.toString(), product]));
    const storesById = new Map(stores.map((store) => [store._id.toString(), store]));

    const reversals = await StockMovement.find({
      businessId: req.auth.business._id,
      reversesMovementId: { $in: movements.map((movement) => movement._id) }
    })
      .select('reversesMovementId')
      .lean();
    const reversedIds = new Set(
      reversals.map((reversal) => reversal.reversesMovementId.toString())
    );

    res.json({
      success: true,
      data: {
        movements: movements.map((movement) => {
          const product = productsById.get(movement.productId.toString());
          const store = storesById.get(movement.storeId.toString());
          return {
            ...serializeMovement(movement),
            isReversed: reversedIds.has(movement._id.toString()),
            storeName: store?.name || '',
            storeCode: store?.code || '',
            productName: product?.name || '',
            sku: product?.sku || '',
            unitOfMeasure: product?.unitOfMeasure || 'piece'
          };
        })
      },
      meta: paginationMeta({ page: query.page, limit: query.limit, total })
    });
  })
);

inventoryRouter.post(
  '/opening-balances',
  requirePermission('postOpeningBalance'),
  asyncHandler(async (req, res) => {
    const idempotencyKey = requireIdempotencyKey(req);
    const input = openingBalanceSchema.parse(req.body);

    const result = await runIdempotent({
      businessId: req.auth.business._id,
      key: idempotencyKey,
      method: 'POST',
      route: '/inventory/opening-balances',
      payload: input,
      handler: async () => {
        const { store, movements } = await createOpeningBalances({
          auth: req.auth,
          storeId: input.storeId,
          items: input.items,
          note: input.note,
          idempotencyKey
        });

        const body = {
          success: true,
          data: {
            storeId: store._id.toString(),
            movements: movements.map(serializeMovement)
          },
          meta: { replayed: false }
        };
        return { status: 201, body };
      }
    });

    const body = result.replayed
      ? { ...result.body, meta: { ...result.body.meta, replayed: true } }
      : result.body;
    res.status(result.status).json(body);
  })
);

inventoryRouter.post(
  '/movements/:movementId/reverse',
  requirePermission('reverseMovement'),
  asyncHandler(async (req, res) => {
    const movementId = objectIdSchema.parse(req.params.movementId);
    const idempotencyKey = requireIdempotencyKey(req);
    const input = reverseMovementSchema.parse(req.body ?? {});

    const result = await runIdempotent({
      businessId: req.auth.business._id,
      key: idempotencyKey,
      method: 'POST',
      route: `/inventory/movements/${movementId}/reverse`,
      payload: input,
      handler: async () => {
        const movement = await reverseStockMovement({
          auth: req.auth,
          movementId,
          note: input.note,
          idempotencyKey
        });
        return {
          status: 201,
          body: {
            success: true,
            data: { movement: serializeMovement(movement) },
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
