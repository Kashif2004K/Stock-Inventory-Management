import { withStoreFieldScope } from '../../shared/auth/permissions.js';
import { escapeRegex } from '../../shared/validation/pagination.js';
import { StockBalance } from './models/StockBalance.js';
import { StockAlert, toObjectId } from './models/StockAlert.js';

const ALERT_SYNC_CAP = 500;

function scopeMatch(auth, { storeId } = {}) {
  const match = withStoreFieldScope(
    auth.membership,
    { businessId: auth.business._id },
    'storeId'
  );
  if (storeId) match.storeId = toObjectId(storeId);
  return match;
}

/**
 * Low stock is defined once, everywhere: available quantity
 * (quantityOnHand - quantityReserved) at or below the product reorder level.
 */
function lowStockPipeline(match, { search = '', categoryId } = {}) {
  const productMatch = { 'product.isActive': true };
  if (search) {
    const pattern = { $regex: escapeRegex(search), $options: 'i' };
    productMatch.$or = [{ 'product.sku': pattern }, { 'product.name': pattern }];
  }
  if (categoryId) productMatch['product.categoryId'] = toObjectId(categoryId);

  return [
    { $match: match },
    {
      $lookup: {
        from: 'products',
        localField: 'productId',
        foreignField: '_id',
        as: 'product'
      }
    },
    { $unwind: '$product' },
    { $match: productMatch },
    {
      $addFields: {
        availableQty: { $subtract: ['$quantityOnHand', '$quantityReserved'] }
      }
    },
    {
      $match: {
        $expr: { $lte: ['$availableQty', '$product.reorderLevel'] }
      }
    },
    {
      $lookup: {
        from: 'stores',
        localField: 'storeId',
        foreignField: '_id',
        as: 'store'
      }
    },
    { $unwind: '$store' },
    {
      $project: {
        _id: 0,
        storeId: 1,
        storeName: '$store.name',
        storeCode: '$store.code',
        productId: 1,
        productName: '$product.name',
        productSku: '$product.sku',
        categoryId: '$product.categoryId',
        unitOfMeasure: '$product.unitOfMeasure',
        quantityOnHand: 1,
        quantityReserved: 1,
        availableQty: 1,
        reorderLevel: '$product.reorderLevel',
        averageCost: 1
      }
    }
  ];
}

export async function listLowStock(auth, { limit, skip, ...query }) {
  const match = scopeMatch(auth, query);
  const pipeline = [
    ...lowStockPipeline(match, query),
    { $sort: { availableQty: 1, productSku: 1, storeName: 1 } },
    {
      $facet: {
        rows: [{ $skip: skip }, { $limit: limit }],
        total: [{ $count: 'count' }]
      }
    }
  ];

  const [result] = await StockBalance.aggregate(pipeline);
  return {
    rows: result?.rows || [],
    total: result?.total?.[0]?.count || 0
  };
}

export async function countLowStock(auth, query = {}) {
  const match = scopeMatch(auth, query);
  const pipeline = [...lowStockPipeline(match, query), { $count: 'count' }];
  const [result] = await StockBalance.aggregate(pipeline);
  return result?.count || 0;
}

async function lowStockKeys(auth, { storeId } = {}) {
  const match = scopeMatch(auth, { storeId });
  return StockBalance.aggregate([
    ...lowStockPipeline(match),
    { $sort: { storeId: 1, productId: 1 } },
    { $project: { _id: 0, storeId: 1, productId: 1, availableQty: 1, reorderLevel: 1 } },
    { $limit: ALERT_SYNC_CAP }
  ]);
}

/**
 * Self-healing alert sync. Reading alerts reconciles open/resolved records
 * against current balances, so posting paths never have to call alert code and
 * alert generation can never block or fail a stock posting.
 */
export async function syncStockAlerts(auth, { storeId } = {}) {
  const matched = await lowStockKeys(auth, { storeId });
  const now = new Date();
  // If the cap was reached we cannot prove the matched set is complete, so do
  // not resolve anything this pass. Alert state stays conservative.
  const resultIsComplete = matched.length < ALERT_SYNC_CAP;

  if (matched.length > 0) {
    const operations = matched.map((row) => ({
      updateOne: {
        filter: {
          businessId: auth.business._id,
          storeId: row.storeId,
          productId: row.productId,
          state: 'open'
        },
        update: {
          $setOnInsert: {
            state: 'open',
            availableQtyAtOpen: row.availableQty,
            reorderLevel: row.reorderLevel,
            openedAt: now
          }
        },
        upsert: true
      }
    }));

    try {
      await StockAlert.bulkWrite(operations, { ordered: false });
    } catch (error) {
      // Concurrent readers may race the upsert; the partial unique index wins
      // and the next read returns the same alert.
      if (error?.code !== 11000) throw error;
    }
  }

  const scope = withStoreFieldScope(
    auth.membership,
    { businessId: auth.business._id, state: 'open' },
    'storeId'
  );
  if (storeId) scope.storeId = toObjectId(storeId);

  if (!resultIsComplete) return matched.length;

  const matchedKeys = new Set(
    matched.map((row) => `${row.storeId.toString()}:${row.productId.toString()}`)
  );
  const openAlerts = await StockAlert.find(scope).select('storeId productId').lean();
  const staleIds = openAlerts
    .filter(
      (alert) =>
        !matchedKeys.has(`${alert.storeId.toString()}:${alert.productId.toString()}`)
    )
    .map((alert) => alert._id);

  if (staleIds.length > 0) {
    await StockAlert.updateMany(
      { _id: { $in: staleIds }, state: 'open' },
      { $set: { state: 'resolved', resolvedAt: now } }
    );
  }

  return matched.length;
}
