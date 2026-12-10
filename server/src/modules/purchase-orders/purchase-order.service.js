import { BusinessRuleError, ConflictError, NotFoundError, ValidationError } from '../../shared/errors/AppError.js';
import { withStoreFieldScope, withStoreScope } from '../../shared/auth/permissions.js';
import { hasValidScale, isIntegerMinorUnits } from '../../shared/utils/quantity.js';
import { formatDocumentNumber, nextSequence } from '../../shared/utils/sequence.js';
import { recordAudit } from '../audit/audit.service.js';
import { Product } from '../products/models/Product.js';
import { Supplier } from '../suppliers/models/Supplier.js';
import { Store } from '../stores/models/Store.js';
import { postStockMovement, runInTransaction } from '../inventory/inventory.service.js';
import { PurchaseOrder } from './models/PurchaseOrder.js';
import {
  applyReceiptLines,
  lineTotalFor,
  remainingQuantity,
  statusAfterReceipt,
  totalsFor
} from './purchase-order.rules.js';

const RECEIVABLE_STATUSES = ['submitted', 'partially_received'];
const CANCELLABLE_STATUSES = ['draft', 'submitted', 'partially_received'];

export function serializePurchaseOrder(order, store = null) {
  const isCancelled = order.status === 'cancelled';
  return {
    id: order._id.toString(),
    orderNumber: order.orderNumber,
    status: order.status,
    storeId: order.storeId.toString(),
    storeName: store?.name || '',
    storeCode: store?.code || '',
    supplierId: order.supplierId.toString(),
    supplierName: order.supplierName,
    items: order.items.map((item) => ({
      id: item._id.toString(),
      productId: item.productId.toString(),
      productName: item.productName,
      productSku: item.productSku,
      unitOfMeasure: item.unitOfMeasure,
      orderedQty: item.orderedQty,
      receivedQty: item.receivedQty,
      remainingQty: isCancelled ? 0 : remainingQuantity(item),
      unitCost: item.unitCost,
      lineTotal: item.lineTotal
    })),
    receipts: order.receipts.map((receipt) => ({
      id: receipt._id.toString(),
      receiptNumber: receipt.receiptNumber,
      receivedBy: receipt.receivedBy.toString(),
      receivedAt: receipt.receivedAt.toISOString(),
      note: receipt.note || '',
      items: receipt.items.map((line) => ({
        productId: line.productId.toString(),
        receivedQty: line.receivedQty,
        unitCost: line.unitCost
      }))
    })),
    subtotal: order.subtotal,
    taxTotal: order.taxTotal,
    discountTotal: order.discountTotal,
    grandTotal: order.grandTotal,
    createdAt: order.createdAt.toISOString(),
    submittedAt: order.submittedAt ? order.submittedAt.toISOString() : null,
    receivedAt: order.receivedAt ? order.receivedAt.toISOString() : null,
    cancelledAt: order.cancelledAt ? order.cancelledAt.toISOString() : null
  };
}

async function requireStore(auth, storeId) {
  const store = await Store.findOne(
    withStoreScope(auth.membership, {
      _id: storeId,
      businessId: auth.business._id,
      isActive: true
    })
  ).lean();
  if (!store) throw new NotFoundError('Store not found in this business.');
  return store;
}

async function requireActiveSupplier(businessId, supplierId) {
  const supplier = await Supplier.findOne({ _id: supplierId, businessId }).lean();
  if (!supplier) throw new NotFoundError('Supplier not found in this business.');
  return supplier;
}

/**
 * Validates, snapshots and prices the order lines. New drafts require active
 * products; receiving an already-submitted order does not (the product may have
 * been deactivated since, and the order must still be able to finish).
 */
async function buildOrderItems(businessId, lines) {
  const productIds = lines.map((line) => line.productId);
  const products = await Product.find({
    _id: { $in: productIds },
    businessId,
    isActive: true
  }).lean();
  if (products.length !== new Set(productIds.map(String)).size) {
    throw new NotFoundError('One or more products were not found or are inactive.');
  }
  const productsById = new Map(products.map((product) => [product._id.toString(), product]));

  const seen = new Set();
  return lines.map((line) => {
    const product = productsById.get(line.productId);
    if (seen.has(line.productId)) {
      throw new BusinessRuleError(
        `Product ${product.sku} appears more than once on this order.`,
        'DUPLICATE_LINE',
        { productId: line.productId }
      );
    }
    seen.add(line.productId);

    if (!hasValidScale(line.quantity, product.unitOfMeasure)) {
      throw new BusinessRuleError(
        `Quantity for ${product.sku} must respect ${product.unitOfMeasure} precision.`,
        'PRECISION_ERROR',
        { productId: line.productId, unitOfMeasure: product.unitOfMeasure, quantity: line.quantity }
      );
    }
    if (!isIntegerMinorUnits(line.unitCost)) {
      throw new BusinessRuleError(
        'unitCost must be a non-negative integer in minor units.',
        'PRECISION_ERROR',
        { productId: line.productId }
      );
    }

    return {
      productId: product._id,
      productName: product.name,
      productSku: product.sku,
      unitOfMeasure: product.unitOfMeasure,
      orderedQty: line.quantity,
      receivedQty: 0,
      unitCost: line.unitCost,
      lineTotal: lineTotalFor(line.quantity, line.unitCost)
    };
  });
}

export async function createPurchaseOrder(auth, input) {
  const businessId = auth.business._id;
  const store = await requireStore(auth, input.storeId);
  const supplier = await requireActiveSupplier(businessId, input.supplierId);
  if (!supplier.isActive) {
    throw new BusinessRuleError('Deactivated suppliers cannot be used on new orders.', 'SUPPLIER_INACTIVE', {
      supplierId: supplier._id.toString()
    });
  }

  const items = await buildOrderItems(businessId, input.items);
  const totals = totalsFor(items, input);
  const seq = await nextSequence(businessId, 'purchase_order');

  const order = await PurchaseOrder.create({
    businessId,
    storeId: store._id,
    supplierId: supplier._id,
    supplierName: supplier.name,
    orderNumber: formatDocumentNumber('PO', seq),
    status: 'draft',
    items,
    receipts: [],
    ...totals,
    createdBy: auth.user._id
  });

  await recordAudit({
    businessId,
    storeId: store._id,
    actorUserId: auth.user._id,
    action: 'purchase_order.created',
    entityType: 'PurchaseOrder',
    entityId: order._id,
    summary: `${order.orderNumber} created as a draft with ${items.length} line(s).`
  });

  return { order, store };
}

export async function updateDraftPurchaseOrder(auth, orderId, input) {
  const order = await PurchaseOrder.findOne(
    withStoreFieldScope(auth.membership, { _id: orderId, businessId: auth.business._id })
  );
  if (!order) throw new NotFoundError('Purchase order not found.');
  if (order.status !== 'draft') {
    throw new ConflictError('Only draft purchase orders can be edited.', 'INVALID_STATE_TRANSITION', {
      status: order.status
    });
  }

  const storeId = input.storeId ?? order.storeId.toString();
  const store = await requireStore(auth, storeId);

  if (input.supplierId !== undefined || input.items !== undefined) {
    const supplierId = input.supplierId ?? order.supplierId.toString();
    const supplier = await requireActiveSupplier(auth.business._id, supplierId);
    if (!supplier.isActive) {
      throw new BusinessRuleError(
        'Deactivated suppliers cannot be used on new orders.',
        'SUPPLIER_INACTIVE',
        { supplierId: supplier._id.toString() }
      );
    }
    order.supplierId = supplier._id;
    order.supplierName = supplier.name;
  }

  if (input.items !== undefined) {
    order.items = await buildOrderItems(auth.business._id, input.items);
  }

  order.storeId = store._id;
  const totals = totalsFor(order.items, {
    taxTotal: input.taxTotal ?? order.taxTotal,
    discountTotal: input.discountTotal ?? order.discountTotal
  });
  Object.assign(order, totals);

  await order.save();
  return { order, store };
}

export async function submitPurchaseOrder(auth, orderId) {
  return runInTransaction(async (session) => {
    const order = await PurchaseOrder.findOne(
      withStoreFieldScope(auth.membership, { _id: orderId, businessId: auth.business._id })
    ).session(session);
    if (!order) throw new NotFoundError('Purchase order not found.');
    if (order.status !== 'draft') {
      throw new ConflictError('Only draft purchase orders can be submitted.', 'INVALID_STATE_TRANSITION', {
        status: order.status
      });
    }
    if (order.items.length === 0) {
      throw new BusinessRuleError('A purchase order needs at least one line.', 'EMPTY_ORDER');
    }

    order.status = 'submitted';
    order.submittedAt = new Date();
    await order.save({ session });

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: order.storeId,
        actorUserId: auth.user._id,
        action: 'purchase_order.submitted',
        entityType: 'PurchaseOrder',
        entityId: order._id,
        summary: `${order.orderNumber} submitted to ${order.supplierName}.`
      },
      session
    );

    return order;
  });
}

export async function receivePurchaseOrder({ auth, orderId, receipt }) {
  const businessId = auth.business._id;
  // Allocate the receipt number before the transaction so the transaction only
  // holds the stock/PO writes it must keep atomic.
  const receiptNumber = formatDocumentNumber(
    'RCP',
    await nextSequence(businessId, 'purchase_receipt')
  );

  return runInTransaction(async (session) => {
    const order = await PurchaseOrder.findOne(
      withStoreFieldScope(auth.membership, { _id: orderId, businessId })
    ).session(session);
    if (!order) throw new NotFoundError('Purchase order not found.');

    if (!RECEIVABLE_STATUSES.includes(order.status)) {
      throw new ConflictError(
        'Only submitted or partially received orders can be received.',
        'INVALID_STATE_TRANSITION',
        { status: order.status }
      );
    }
    if (order.receipts.some((entry) => entry.idempotencyKey === receipt.idempotencyKey)) {
      throw new ConflictError(
        'This receipt has already been recorded.',
        'RECEIPT_ALREADY_RECORDED'
      );
    }

    // Resolve each line against the order and default the cost to the frozen
    // line cost so a receipt never has to repeat commercial terms.
    const lines = receipt.items.map((line) => {
      const item = order.items.find((entry) => entry.productId.toString() === line.productId);
      if (!item) {
        throw new ValidationError('Receipt line does not belong to this purchase order.', {
          productId: line.productId
        });
      }
      const unitCost = line.unitCost ?? item.unitCost;
      if (!isIntegerMinorUnits(unitCost)) {
        throw new BusinessRuleError(
          'Receipt unitCost must be a non-negative integer in minor units.',
          'PRECISION_ERROR',
          { productId: line.productId }
        );
      }
      return { productId: line.productId, receivedQty: line.receivedQty, unitCost };
    });

    applyReceiptLines(order.items, lines);

    const products = await Product.find({
      _id: { $in: order.items.map((item) => item.productId) },
      businessId
    }).session(session);
    const productsById = new Map(products.map((product) => [product._id.toString(), product]));

    const receivedAt = new Date();
    const movements = [];

    for (const line of lines) {
      const item = order.items.find((entry) => entry.productId.toString() === line.productId);
      const product = productsById.get(line.productId);
      if (!product) {
        throw new NotFoundError('A product on this purchase order no longer exists.');
      }

      const movement = await postStockMovement({
        businessId,
        storeId: order.storeId,
        product,
        quantityDelta: line.receivedQty,
        unitCost: line.unitCost,
        movementType: 'purchase_receipt',
        sourceType: 'purchase_order',
        sourceId: order._id,
        sourceLineId: item._id.toString(),
        idempotencyKey: receipt.idempotencyKey,
        performedBy: auth.user._id,
        occurredAt: receivedAt,
        note: receipt.note || receiptNumber,
        session
      });
      movements.push(movement);
    }

    order.receipts.push({
      receiptNumber,
      idempotencyKey: receipt.idempotencyKey,
      receivedBy: auth.user._id,
      receivedAt,
      note: receipt.note || '',
      items: lines.map((line) => ({
        productId: line.productId,
        receivedQty: line.receivedQty,
        unitCost: line.unitCost
      }))
    });

    order.status = statusAfterReceipt(order.items);
    if (order.status === 'received') order.receivedAt = receivedAt;
    await order.save({ session });

    await recordAudit(
      {
        businessId,
        storeId: order.storeId,
        actorUserId: auth.user._id,
        action: 'purchase_order.received',
        entityType: 'PurchaseOrder',
        entityId: order._id,
        summary: `${receiptNumber}: received ${receipt.items.length} line(s) on ${order.orderNumber}.`,
        after: { status: order.status, receiptNumber }
      },
      session
    );

    return { order, movements };
  });
}

export async function cancelPurchaseOrder(auth, orderId) {
  return runInTransaction(async (session) => {
    const order = await PurchaseOrder.findOne(
      withStoreFieldScope(auth.membership, { _id: orderId, businessId: auth.business._id })
    ).session(session);
    if (!order) throw new NotFoundError('Purchase order not found.');
    if (!CANCELLABLE_STATUSES.includes(order.status)) {
      throw new ConflictError(
        'This purchase order can no longer be cancelled.',
        'INVALID_STATE_TRANSITION',
        { status: order.status }
      );
    }

    const previousStatus = order.status;
    order.status = 'cancelled';
    order.cancelledBy = auth.user._id;
    order.cancelledAt = new Date();
    await order.save({ session });

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: order.storeId,
        actorUserId: auth.user._id,
        action: 'purchase_order.cancelled',
        entityType: 'PurchaseOrder',
        entityId: order._id,
        summary:
          previousStatus === 'partially_received'
            ? `${order.orderNumber} cancelled; remaining unreceived quantities were closed and received history kept.`
            : `${order.orderNumber} cancelled.`,
        before: { status: previousStatus },
        after: { status: 'cancelled' }
      },
      session
    );

    return order;
  });
}

export function purchaseOrderFilter(auth, query) {
  const filter = withStoreFieldScope(auth.membership, { businessId: auth.business._id });
  if (query.status) filter.status = query.status;
  if (query.storeId) filter.storeId = query.storeId;
  if (query.supplierId) filter.supplierId = query.supplierId;
  if (query.search) {
    const pattern = new RegExp(query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ orderNumber: pattern }, { supplierName: pattern }];
  }
  return filter;
}

export async function findPurchaseOrder(auth, orderId, { session } = {}) {
  const query = PurchaseOrder.findOne(
    withStoreFieldScope(auth.membership, { _id: orderId, businessId: auth.business._id })
  );
  if (session) query.session(session);
  const order = await query;
  if (!order) throw new NotFoundError('Purchase order not found.');
  return order;
}

export async function storeLookupFor(orders) {
  const stores = await Store.find({ _id: { $in: orders.map((order) => order.storeId) } })
    .select('name code')
    .lean();
  return new Map(stores.map((store) => [store._id.toString(), store]));
}
