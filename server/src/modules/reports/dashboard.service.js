import { withStoreFieldScope, withTransferScope } from '../../shared/auth/permissions.js';
import { StockBalance } from '../inventory/models/StockBalance.js';
import { StockAdjustment } from '../adjustments/models/StockAdjustment.js';
import { StockMovement } from '../inventory/models/StockMovement.js';
import { listLowStock } from '../inventory/low-stock.service.js';
import { Product } from '../products/models/Product.js';
import { PurchaseOrder } from '../purchase-orders/models/PurchaseOrder.js';
import { StockCount } from '../stock-counts/models/StockCount.js';
import { Store } from '../stores/models/Store.js';
import { StockTransfer } from '../transfers/models/StockTransfer.js';
import { User } from '../users/models/User.js';
import { COSTING_METHOD, inventoryValuationMinor } from './report.service.js';

const FINANCIAL_ROLES = ['owner', 'admin', 'manager', 'viewer'];

export async function getDashboard(auth) {
  const businessId = auth.business._id;
  const storeScope = withStoreFieldScope(auth.membership, { businessId }, 'storeId');
  const canViewFinancials = FINANCIAL_ROLES.includes(auth.membership.role);

  const activeSkusPromise = StockBalance.distinct('productId', storeScope).then((productIds) =>
    productIds.length > 0
      ? Product.countDocuments({ _id: { $in: productIds }, businessId, isActive: true })
      : 0
  );

  const [
    activeSkus,
    lowStock,
    purchaseOrdersAwaitingReceipt,
    pendingAdjustments,
    pendingStockCounts,
    pendingTransfers,
    movements,
    valuationMinor
  ] = await Promise.all([
    activeSkusPromise,
    listLowStock(auth, { limit: 5, skip: 0 }),
    PurchaseOrder.countDocuments({
      ...storeScope,
      status: { $in: ['submitted', 'partially_received'] }
    }),
    StockAdjustment.countDocuments({ ...storeScope, status: 'pending_approval' }),
    StockCount.countDocuments({ ...storeScope, status: 'submitted' }),
    StockTransfer.countDocuments({
      ...withTransferScope(auth.membership, { businessId }),
      status: 'requested'
    }),
    StockMovement.find(storeScope).sort({ occurredAt: -1 }).limit(10).lean(),
    canViewFinancials ? inventoryValuationMinor(auth) : Promise.resolve(null)
  ]);

  const productIds = [...new Set(movements.map((movement) => movement.productId.toString()))];
  const storeIds = [...new Set(movements.map((movement) => movement.storeId.toString()))];
  const actorIds = [...new Set(movements.map((movement) => movement.performedBy.toString()))];
  const [products, stores, actors] = await Promise.all([
    Product.find({ _id: { $in: productIds } }).select('name sku unitOfMeasure').lean(),
    Store.find({ _id: { $in: storeIds } }).select('name code').lean(),
    User.find({ _id: { $in: actorIds } }).select('name').lean()
  ]);
  const productsById = new Map(products.map((product) => [product._id.toString(), product]));
  const storesById = new Map(stores.map((store) => [store._id.toString(), store]));
  const actorsById = new Map(actors.map((actor) => [actor._id.toString(), actor]));

  const pendingApprovalTotal = pendingAdjustments + pendingStockCounts + pendingTransfers;

  return {
    summary: {
      activeSkus,
      lowStockCount: lowStock.total,
      inventoryValuationMinor: canViewFinancials ? valuationMinor : null,
      valuationVisible: canViewFinancials,
      costingMethod: COSTING_METHOD,
      purchaseOrdersAwaitingReceipt,
      pendingApprovals: {
        adjustments: pendingAdjustments,
        stockCounts: pendingStockCounts,
        transfers: pendingTransfers,
        total: pendingApprovalTotal
      }
    },
    lowStock: canViewFinancials
      ? lowStock.rows
      : lowStock.rows.map(({ averageCost: _averageCost, ...row }) => row),
    recentMovements: movements.map((movement) => {
      const product = productsById.get(movement.productId.toString());
      const store = storesById.get(movement.storeId.toString());
      const actor = actorsById.get(movement.performedBy.toString());
      return {
        id: movement._id.toString(),
        occurredAt: movement.occurredAt.toISOString(),
        movementType: movement.movementType,
        sourceType: movement.sourceType,
        quantityDelta: movement.quantityDelta,
        unitCost: movement.unitCost,
        balanceAfter: movement.balanceAfter,
        productName: product?.name || '',
        productSku: product?.sku || '',
        unitOfMeasure: product?.unitOfMeasure || 'piece',
        storeName: store?.name || '',
        storeCode: store?.code || '',
        actorName: actor?.name || ''
      };
    })
  };
}
