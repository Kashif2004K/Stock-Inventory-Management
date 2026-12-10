import { Router } from 'express';
import { z } from 'zod';
import { authenticate, enforceBusinessAccess } from '../../middleware/authenticate.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import { requirePermission, withStoreFieldScope } from '../../shared/auth/permissions.js';
import { BusinessRuleError } from '../../shared/errors/AppError.js';
import {
  objectIdSchema,
  paginationMeta,
  paginationShape,
  paginationWindow
} from '../../shared/validation/pagination.js';
import { hasValidScale, UNIT_OF_MEASURE_OPTIONS } from '../../shared/utils/quantity.js';
import { Product } from './models/Product.js';
import { Store } from '../stores/models/Store.js';
import { StockBalance } from '../inventory/models/StockBalance.js';
import {
  createProduct,
  findProductInBusiness,
  listProducts,
  serializeProduct,
  updateProduct
} from './product.service.js';

const moneySchema = z.number().int().safe().nonnegative();
const quantitySchema = z.number().nonnegative().finite();

const productBodySchema = z
  .object({
    name: z.string().trim().min(1).max(150),
    sku: z.string().trim().min(1).max(60),
    barcode: z.string().trim().max(64).optional().default(''),
    description: z.string().trim().max(1000).optional().default(''),
    categoryId: objectIdSchema.nullable().optional().default(null),
    unitOfMeasure: z.enum(UNIT_OF_MEASURE_OPTIONS).default('piece'),
    baseCost: moneySchema.default(0),
    sellingPrice: moneySchema.default(0),
    reorderLevel: quantitySchema.default(0),
    trackExpiry: z.boolean().optional().default(false),
    imageUrl: z.string().trim().max(500).optional().default('')
  })
  .strict();

const productPatchSchema = productBodySchema
  .extend({ isActive: z.boolean() })
  .partial()
  .strict();

const listQuerySchema = z
  .object({
    ...paginationShape,
    search: z.string().trim().max(100).optional(),
    categoryId: objectIdSchema.optional(),
    isActive: z
      .enum(['true', 'false'])
      .transform((value) => value === 'true')
      .optional()
  })
  .strict();

function assertProductPrecision(input) {
  if (input.reorderLevel !== undefined && !hasValidScale(input.reorderLevel, input.unitOfMeasure ?? 'piece')) {
    throw new BusinessRuleError(
      `reorderLevel must respect ${input.unitOfMeasure ?? 'piece'} precision.`,
      'PRECISION_ERROR',
      { field: 'reorderLevel' }
    );
  }
}

export const productRouter = Router();
productRouter.use(authenticate, enforceBusinessAccess);

productRouter.get(
  '/',
  requirePermission('viewCatalog'),
  asyncHandler(async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    const { filter } = await listProducts(req.auth, query);
    const { skip, limit } = paginationWindow(query);

    const [total, products] = await Promise.all([
      Product.countDocuments(filter),
      Product.find(filter).sort({ name: 1 }).skip(skip).limit(limit).lean()
    ]);

    res.json({
      success: true,
      data: { products: products.map(serializeProduct) },
      meta: paginationMeta({ page: query.page, limit: query.limit, total })
    });
  })
);

productRouter.post(
  '/',
  requirePermission('manageCatalog'),
  asyncHandler(async (req, res) => {
    const input = productBodySchema.parse(req.body);
    assertProductPrecision(input);
    const product = await createProduct(req.auth, input);
    res.status(201).json({ success: true, data: { product: serializeProduct(product) }, meta: {} });
  })
);

productRouter.get(
  '/:productId/stock',
  requirePermission('viewInventory'),
  asyncHandler(async (req, res) => {
    const productId = objectIdSchema.parse(req.params.productId);
    const product = await findProductInBusiness(req.auth.business._id, productId);

    const balances = await StockBalance.find(
      withStoreFieldScope(req.auth.membership, {
        businessId: req.auth.business._id,
        productId: product._id
      })
    )
      .sort({ storeId: 1 })
      .lean();
    const stores = await Store.find({ _id: { $in: balances.map((balance) => balance.storeId) } })
      .select('name code')
      .lean();
    const storesById = new Map(stores.map((store) => [store._id.toString(), store]));

    res.json({
      success: true,
      data: {
        product: serializeProduct(product),
        balances: balances.map((balance) => ({
          storeId: balance.storeId.toString(),
          storeName: storesById.get(balance.storeId.toString())?.name || '',
          quantityOnHand: balance.quantityOnHand,
          quantityReserved: balance.quantityReserved,
          averageCost: balance.averageCost
        }))
      },
      meta: {}
    });
  })
);

productRouter.get(
  '/:productId',
  requirePermission('viewCatalog'),
  asyncHandler(async (req, res) => {
    const productId = objectIdSchema.parse(req.params.productId);
    const product = await findProductInBusiness(req.auth.business._id, productId);
    res.json({ success: true, data: { product: serializeProduct(product) }, meta: {} });
  })
);

productRouter.patch(
  '/:productId',
  requirePermission('manageCatalog'),
  asyncHandler(async (req, res) => {
    const productId = objectIdSchema.parse(req.params.productId);
    const input = productPatchSchema.parse(req.body);
    assertProductPrecision(input);
    const product = await updateProduct(req.auth, productId, input);
    res.json({ success: true, data: { product: serializeProduct(product) }, meta: {} });
  })
);
