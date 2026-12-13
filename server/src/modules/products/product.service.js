import { ConflictError, NotFoundError, BusinessRuleError } from '../../shared/errors/AppError.js';
import { escapeRegex } from '../../shared/validation/pagination.js';
import { hasValidScale } from '../../shared/utils/quantity.js';
import { StockBalance } from '../inventory/models/StockBalance.js';
import { recordAudit } from '../audit/audit.service.js';
import { Category } from './models/Category.js';
import { Product } from './models/Product.js';

function productSnapshot(product) {
  return {
    name: product.name,
    sku: product.sku,
    barcode: product.barcode || '',
    categoryId: product.categoryId ? product.categoryId.toString() : null,
    unitOfMeasure: product.unitOfMeasure,
    baseCost: product.baseCost,
    sellingPrice: product.sellingPrice,
    reorderLevel: product.reorderLevel,
    isActive: product.isActive
  };
}

export function serializeProduct(product) {
  return {
    id: product._id.toString(),
    name: product.name,
    sku: product.sku,
    barcode: product.barcode || '',
    description: product.description || '',
    categoryId: product.categoryId ? product.categoryId.toString() : null,
    unitOfMeasure: product.unitOfMeasure,
    baseCost: product.baseCost,
    sellingPrice: product.sellingPrice,
    reorderLevel: product.reorderLevel,
    trackExpiry: product.trackExpiry,
    isActive: product.isActive,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString()
  };
}

export function serializeCategory(category) {
  return {
    id: category._id.toString(),
    name: category.name,
    parentCategoryId: category.parentCategoryId ? category.parentCategoryId.toString() : null,
    isActive: category.isActive
  };
}

export function normalizeSku(value) {
  return value.trim().toUpperCase();
}

export function normalizeBarcode(value) {
  return (value || '').trim();
}

async function assertCategoryInBusiness(businessId, categoryId) {
  if (!categoryId) return;
  const exists = await Category.exists({ _id: categoryId, businessId });
  if (!exists) throw new NotFoundError('Category not found in this business.');
}

function mapDuplicateKey(error) {
  if (error?.code !== 11000) return error;
  const keyPattern = error.keyPattern || {};
  if (keyPattern.sku) {
    return new ConflictError(
      'This SKU is already used in this business. Deactivated SKUs stay reserved.',
      'SKU_EXISTS',
      { field: 'sku' }
    );
  }
  if (keyPattern.barcode) {
    return new ConflictError('This barcode is already used in this business.', 'BARCODE_EXISTS', {
      field: 'barcode'
    });
  }
  return error;
}

export async function createProduct(auth, input) {
  await assertCategoryInBusiness(auth.business._id, input.categoryId);

  const product = new Product({
    ...input,
    businessId: auth.business._id,
    sku: normalizeSku(input.sku),
    barcode: normalizeBarcode(input.barcode)
  });

  try {
    await product.save();
  } catch (error) {
    throw mapDuplicateKey(error);
  }

  await recordAudit({
    businessId: auth.business._id,
    actorUserId: auth.user._id,
    action: 'product.created',
    entityType: 'Product',
    entityId: product._id,
    summary: `Product ${product.sku} (${product.name}) created.`,
    after: productSnapshot(product)
  });

  return product;
}

export async function updateProduct(auth, productId, input) {
  const product = await Product.findOne({ _id: productId, businessId: auth.business._id });
  if (!product) throw new NotFoundError('Product not found.');

  const before = productSnapshot(product);

  if (input.categoryId !== undefined) {
    await assertCategoryInBusiness(auth.business._id, input.categoryId);
  }
  if (input.sku !== undefined) product.sku = normalizeSku(input.sku);
  if (input.barcode !== undefined) product.barcode = normalizeBarcode(input.barcode);

  const simpleFields = [
    'name',
    'description',
    'categoryId',
    'unitOfMeasure',
    'baseCost',
    'sellingPrice',
    'trackExpiry',
    'isActive'
  ];
  const changesUnit = input.unitOfMeasure !== undefined && input.unitOfMeasure !== product.unitOfMeasure;
  for (const field of simpleFields) {
    if (input[field] !== undefined) product[field] = input[field];
  }

  const reorderLevel = input.reorderLevel ?? product.reorderLevel;
  if (!hasValidScale(reorderLevel, product.unitOfMeasure)) {
    throw new BusinessRuleError(
      `reorderLevel must respect ${product.unitOfMeasure} precision.`,
      'PRECISION_ERROR',
      { field: 'reorderLevel' }
    );
  }
  product.reorderLevel = reorderLevel;

  if (changesUnit) {
    const balances = await StockBalance.countDocuments({
      businessId: auth.business._id,
      productId: product._id
    });
    if (balances > 0) {
      throw new BusinessRuleError(
        'The unit of measure cannot change once stock exists for this product.',
        'UNIT_CHANGE_BLOCKED',
        { productId: product._id.toString() }
      );
    }
  }

  try {
    await product.save();
  } catch (error) {
    throw mapDuplicateKey(error);
  }

  await recordAudit({
    businessId: auth.business._id,
    actorUserId: auth.user._id,
    action: 'product.updated',
    entityType: 'Product',
    entityId: product._id,
    summary: `Product ${product.sku} (${product.name}) updated.`,
    before,
    after: productSnapshot(product)
  });

  return product;
}

export async function listProducts(auth, query) {
  const filter = { businessId: auth.business._id };
  if (query.categoryId) filter.categoryId = query.categoryId;
  if (query.isActive !== undefined) filter.isActive = query.isActive;
  if (query.search) {
    const pattern = new RegExp(escapeRegex(query.search), 'i');
    filter.$or = [{ name: pattern }, { sku: pattern }, { barcode: pattern }];
  }
  return { filter };
}

export async function findProductInBusiness(businessId, productId) {
  const product = await Product.findOne({ _id: productId, businessId }).lean();
  if (!product) throw new NotFoundError('Product not found.');
  return product;
}
