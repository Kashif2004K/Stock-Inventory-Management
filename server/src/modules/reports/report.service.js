import mongoose from 'mongoose';
import { withStoreFieldScope, withTransferScope } from '../../shared/auth/permissions.js';
import { ValidationError } from '../../shared/errors/AppError.js';
import { escapeRegex } from '../../shared/validation/pagination.js';
import { StockAdjustment } from '../adjustments/models/StockAdjustment.js';
import { StockMovement } from '../inventory/models/StockMovement.js';
import { StockBalance } from '../inventory/models/StockBalance.js';
import { listLowStock } from '../inventory/low-stock.service.js';
import { PurchaseOrder } from '../purchase-orders/models/PurchaseOrder.js';
import { StockTransfer } from '../transfers/models/StockTransfer.js';

const MAX_RANGE_DAYS = 366;
const DEFAULT_RANGE_DAYS = 90;
const MAX_REPORT_ROWS = 100;

export const COSTING_METHOD = 'moving_weighted_average';

function toObjectId(value) {
  return value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(value);
}

export function resolveDateRange({ from, to } = {}) {
  const end = to ? new Date(to) : new Date();
  const start = from
    ? new Date(from)
    : new Date(end.getTime() - DEFAULT_RANGE_DAYS * 24 * 60 * 60 * 1000);

  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new ValidationError('Invalid date range.', { from, to });
  }
  if (start > end) {
    throw new ValidationError('The start date must be before the end date.', { from, to });
  }
  if (end.getTime() - start.getTime() > MAX_RANGE_DAYS * 24 * 60 * 60 * 1000) {
    throw new ValidationError(`Date ranges are capped at ${MAX_RANGE_DAYS} days.`, { from, to });
  }
  return { from: start, to: end };
}

function storeMatch(auth, { storeId } = {}) {
  const match = withStoreFieldScope(
    auth.membership,
    { businessId: auth.business._id },
    'storeId'
  );
  if (storeId) match.storeId = toObjectId(storeId);
  return match;
}

function transferMatch(auth, { storeId } = {}) {
  const match = withTransferScope(auth.membership, { businessId: auth.business._id });
  if (!storeId) return match;
  const storeCondition = {
    $or: [{ fromStoreId: toObjectId(storeId) }, { toStoreId: toObjectId(storeId) }]
  };
  return Object.keys(match).length === 0 ? storeCondition : { $and: [match, storeCondition] };
}

function id(value) {
  return value ? value.toString() : null;
}

export async function stockSummaryReport(auth, query) {
  const match = storeMatch(auth, query);
  const productMatch = {};
  if (query.search) {
    const pattern = { $regex: escapeRegex(query.search), $options: 'i' };
    productMatch.$or = [
      { 'product.sku': pattern },
      { 'product.name': pattern }
    ];
  }
  if (query.categoryId) {
    productMatch['product.categoryId'] = toObjectId(query.categoryId);
  }

  const [result] = await StockBalance.aggregate([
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
    ...(Object.keys(productMatch).length > 0 ? [{ $match: productMatch }] : []),
    {
      $lookup: { from: 'stores', localField: 'storeId', foreignField: '_id', as: 'store' }
    },
    { $unwind: '$store' },
    {
      $addFields: {
        availableQty: { $subtract: ['$quantityOnHand', '$quantityReserved'] }
      }
    },
    {
      $project: {
        _id: 0,
        storeId: 1,
        storeName: '$store.name',
        storeCode: '$store.code',
        productId: 1,
        productName: '$product.name',
        productSku: '$product.sku',
        productIsActive: '$product.isActive',
        categoryId: '$product.categoryId',
        unitOfMeasure: '$product.unitOfMeasure',
        quantityOnHand: 1,
        quantityReserved: 1,
        availableQty: 1,
        reorderLevel: '$product.reorderLevel',
        averageCost: 1
      }
    },
    { $sort: { productSku: 1, storeName: 1 } },
    {
      $facet: {
        rows: [{ $skip: query.skip }, { $limit: query.limit }],
        total: [{ $count: 'count' }]
      }
    }
  ]);

  return {
    rows: result?.rows || [],
    total: result?.total?.[0]?.count || 0
  };
}

export async function lowStockReport(auth, query) {
  return listLowStock(auth, query);
}

async function valuationTotals(auth, query) {
  const match = storeMatch(auth, query);
  const [result] = await StockBalance.aggregate([
    { $match: match },
    {
      $group: {
        _id: null,
        quantityOnHand: { $sum: '$quantityOnHand' },
        quantityReserved: { $sum: '$quantityReserved' },
        costValue: { $sum: { $multiply: ['$quantityOnHand', '$averageCost'] } }
      }
    }
  ]);
  return result || { quantityOnHand: 0, quantityReserved: 0, costValue: 0 };
}

export async function stockValuationReport(auth, query) {
  const match = storeMatch(auth, query);
  const groupBy = query.groupBy || 'store';

  const groupStage =
    groupBy === 'product'
      ? {
          _id: '$productId',
          productName: { $first: '$product.name' },
          productSku: { $first: '$product.sku' },
          unitOfMeasure: { $first: '$product.unitOfMeasure' },
          quantityOnHand: { $sum: '$quantityOnHand' },
          quantityReserved: { $sum: '$quantityReserved' },
          costValue: { $sum: { $multiply: ['$quantityOnHand', '$averageCost'] } }
        }
      : {
          _id: '$storeId',
          storeName: { $first: '$store.name' },
          storeCode: { $first: '$store.code' },
          quantityOnHand: { $sum: '$quantityOnHand' },
          quantityReserved: { $sum: '$quantityReserved' },
          costValue: { $sum: { $multiply: ['$quantityOnHand', '$averageCost'] } }
        };

  const rows = await StockBalance.aggregate([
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
    {
      $lookup: { from: 'stores', localField: 'storeId', foreignField: '_id', as: 'store' }
    },
    { $unwind: '$store' },
    { $group: groupStage },
    { $sort: { costValue: -1 } },
    { $limit: MAX_REPORT_ROWS },
    {
      $project: {
        _id: 0,
        id: '$_id',
        ...(groupBy === 'product'
          ? {
              productName: 1,
              productSku: 1,
              unitOfMeasure: 1
            }
          : { storeName: 1, storeCode: 1 }),
        quantityOnHand: 1,
        quantityReserved: 1,
        availableQty: { $subtract: ['$quantityOnHand', '$quantityReserved'] },
        costValue: 1
      }
    }
  ]);

  const totals = await valuationTotals(auth, query);

  return {
    costingMethod: COSTING_METHOD,
    groupBy,
    rows: rows.map((row) => ({ ...row, id: id(row.id) })),
    totals: {
      quantityOnHand: totals.quantityOnHand,
      quantityReserved: totals.quantityReserved,
      availableQty: totals.quantityOnHand - totals.quantityReserved,
      costValue: totals.costValue
    }
  };
}

export async function inventoryValuationMinor(auth, query = {}) {
  const totals = await valuationTotals(auth, query);
  return totals.costValue;
}

export async function stockMovementReport(auth, query) {
  const range = resolveDateRange(query);
  const match = storeMatch(auth, query);
  match.occurredAt = { $gte: range.from, $lte: range.to };
  if (query.productId) match.productId = toObjectId(query.productId);
  if (query.movementType) match.movementType = query.movementType;
  if (query.sourceType) match.sourceType = query.sourceType;

  const [result] = await StockMovement.aggregate([
    { $match: match },
    { $sort: { occurredAt: -1 } },
    {
      $facet: {
        rows: [
          { $skip: query.skip },
          { $limit: query.limit },
          {
            $lookup: {
              from: 'products',
              localField: 'productId',
              foreignField: '_id',
              as: 'product'
            }
          },
          { $unwind: { path: '$product', preserveNullAndEmptyArrays: true } },
          {
            $lookup: {
              from: 'stores',
              localField: 'storeId',
              foreignField: '_id',
              as: 'store'
            }
          },
          { $unwind: { path: '$store', preserveNullAndEmptyArrays: true } },
          {
            $lookup: {
              from: 'users',
              localField: 'performedBy',
              foreignField: '_id',
              as: 'actor'
            }
          },
          { $unwind: { path: '$actor', preserveNullAndEmptyArrays: true } },
          {
            $project: {
              _id: 1,
              occurredAt: 1,
              movementType: 1,
              sourceType: 1,
              sourceId: 1,
              quantityDelta: 1,
              unitCost: 1,
              balanceAfter: 1,
              note: 1,
              productId: 1,
              productName: '$product.name',
              productSku: '$product.sku',
              productUnitOfMeasure: '$product.unitOfMeasure',
              storeId: 1,
              storeName: '$store.name',
              storeCode: '$store.code',
              actorName: '$actor.name'
            }
          }
        ],
        total: [{ $count: 'count' }]
      }
    }
  ]);

  return {
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    rows: (result?.rows || []).map(
      ({ _id, productUnitOfMeasure, ...movement }) => ({
        ...movement,
        id: _id.toString(),
        occurredAt: movement.occurredAt.toISOString(),
        sourceId: id(movement.sourceId),
        productId: movement.productId.toString(),
        storeId: movement.storeId.toString(),
        unitOfMeasure: productUnitOfMeasure || 'piece',
        note: movement.note || ''
      })
    ),
    total: result?.total?.[0]?.count || 0
  };
}

export async function purchaseSummaryReport(auth, query) {
  const range = resolveDateRange(query);
  const match = storeMatch(auth, query);
  match.createdAt = { $gte: range.from, $lte: range.to };
  if (query.supplierId) match.supplierId = toObjectId(query.supplierId);
  if (query.status) {
    match.status = query.status;
  } else {
    match.status = { $in: ['submitted', 'partially_received', 'received'] };
  }

  const rows = await PurchaseOrder.aggregate([
    { $match: match },
    {
      $group: {
        _id: '$supplierId',
        supplierName: { $first: '$supplierName' },
        orderCount: { $sum: 1 },
        orderedValue: { $sum: '$grandTotal' },
        receivedValue: {
          $sum: {
            $sum: {
              $map: {
                input: '$items',
                as: 'item',
                in: { $multiply: ['$$item.receivedQty', '$$item.unitCost'] }
              }
            }
          }
        },
        outstandingOrders: {
          $sum: {
            $cond: [{ $in: ['$status', ['submitted', 'partially_received']] }, 1, 0]
          }
        }
      }
    },
    { $sort: { supplierName: 1 } },
    { $limit: MAX_REPORT_ROWS },
    { $project: { _id: 0, supplierId: '$_id', supplierName: 1, orderCount: 1, orderedValue: 1, receivedValue: 1, outstandingOrders: 1 } }
  ]);

  const totals = rows.reduce(
    (sum, row) => ({
      orders: sum.orders + row.orderCount,
      orderedValue: sum.orderedValue + row.orderedValue,
      receivedValue: sum.receivedValue + row.receivedValue,
      outstandingOrders: sum.outstandingOrders + row.outstandingOrders
    }),
    { orders: 0, orderedValue: 0, receivedValue: 0, outstandingOrders: 0 }
  );

  return {
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    rows: rows.map((row) => ({ ...row, supplierId: id(row.supplierId) })),
    totals
  };
}

export async function adjustmentSummaryReport(auth, query) {
  const range = resolveDateRange(query);
  const match = storeMatch(auth, query);
  match.createdAt = { $gte: range.from, $lte: range.to };
  if (query.reasonCode) match.reasonCode = query.reasonCode;
  if (query.status) match.status = query.status;

  const rows = await StockAdjustment.aggregate([
    { $match: match },
    {
      $group: {
        _id: '$reasonCode',
        adjustmentCount: { $sum: 1 },
        postedCount: { $sum: { $cond: [{ $eq: ['$status', 'posted'] }, 1, 0] } },
        pendingCount: {
          $sum: { $cond: [{ $eq: ['$status', 'pending_approval'] }, 1, 0] }
        },
        quantityImpact: {
          $sum: {
            $sum: {
              $map: {
                input: '$items',
                as: 'item',
                in: { $abs: '$$item.quantityDelta' }
              }
            }
          }
        },
        valueImpact: {
          $sum: {
            $sum: {
              $map: {
                input: '$items',
                as: 'item',
                in: {
                  $multiply: [
                    { $abs: '$$item.quantityDelta' },
                    { $ifNull: ['$$item.unitCost', 0] }
                  ]
                }
              }
            }
          }
        }
      }
    },
    { $sort: { _id: 1 } },
    { $project: { _id: 0, reasonCode: '$_id', adjustmentCount: 1, postedCount: 1, pendingCount: 1, quantityImpact: 1, valueImpact: 1 } }
  ]);

  const totals = rows.reduce(
    (sum, row) => ({
      adjustments: sum.adjustments + row.adjustmentCount,
      quantityImpact: sum.quantityImpact + row.quantityImpact,
      valueImpact: sum.valueImpact + row.valueImpact
    }),
    { adjustments: 0, quantityImpact: 0, valueImpact: 0 }
  );

  return {
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    rows,
    totals
  };
}

export async function transferPerformanceReport(auth, query) {
  const range = resolveDateRange(query);
  const match = transferMatch(auth, query);
  const conditions = [match, { createdAt: { $gte: range.from, $lte: range.to } }];
  if (query.status) conditions.push({ status: query.status });
  const filter = { $and: conditions };

  const [result] = await StockTransfer.aggregate([
    { $match: filter },
    {
      $project: {
        transferNumber: 1,
        status: 1,
        fromStoreName: 1,
        toStoreName: 1,
        createdAt: 1,
        requestedQty: {
          $sum: {
            $map: { input: '$items', as: 'item', in: '$$item.requestedQty' }
          }
        },
        dispatchedQty: {
          $sum: {
            $map: { input: '$items', as: 'item', in: '$$item.dispatchedQty' }
          }
        },
        receivedQty: {
          $sum: {
            $map: { input: '$items', as: 'item', in: '$$item.receivedQty' }
          }
        },
        discrepancyQty: {
          $sum: {
            $map: { input: '$items', as: 'item', in: '$$item.discrepancyQty' }
          }
        },
        inTransitQty: {
          $sum: {
            $map: {
              input: '$items',
              as: 'item',
              in: {
                $max: [
                  0,
                  {
                    $subtract: [
                      '$$item.dispatchedQty',
                      { $add: ['$$item.receivedQty', '$$item.discrepancyQty'] }
                    ]
                  }
                ]
              }
            }
          }
        }
      }
    },
    { $sort: { createdAt: -1 } },
    {
      $facet: {
        rows: [{ $skip: query.skip }, { $limit: query.limit }],
        total: [{ $count: 'count' }],
        summary: [
          {
            $group: {
              _id: null,
              requestedQty: { $sum: '$requestedQty' },
              dispatchedQty: { $sum: '$dispatchedQty' },
              receivedQty: { $sum: '$receivedQty' },
              discrepancyQty: { $sum: '$discrepancyQty' },
              inTransitQty: { $sum: '$inTransitQty' }
            }
          }
        ]
      }
    }
  ]);

  const summary = result?.summary?.[0] || {
    requestedQty: 0,
    dispatchedQty: 0,
    receivedQty: 0,
    discrepancyQty: 0,
    inTransitQty: 0
  };
  delete summary._id;

  return {
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    rows: (result?.rows || []).map(({ _id, createdAt, ...row }) => ({
      ...row,
      transferId: _id.toString(),
      createdAt: createdAt.toISOString()
    })),
    total: result?.total?.[0]?.count || 0,
    summary
  };
}
