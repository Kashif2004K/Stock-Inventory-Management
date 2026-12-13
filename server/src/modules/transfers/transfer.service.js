import { BusinessRuleError, ConflictError, NotFoundError, ValidationError } from '../../shared/errors/AppError.js';
import {
  withStoreFieldScope,
  withStoreScope,
  withTransferScope
} from '../../shared/auth/permissions.js';
import { hasValidScale, roundToScale } from '../../shared/utils/quantity.js';
import { formatDocumentNumber, nextSequence } from '../../shared/utils/sequence.js';
import { recordAudit } from '../audit/audit.service.js';
import { Product } from '../products/models/Product.js';
import { Store } from '../stores/models/Store.js';
import { postStockMovement, runInTransaction } from '../inventory/inventory.service.js';
import { StockBalance } from '../inventory/models/StockBalance.js';
import { StockTransfer } from './models/StockTransfer.js';
import {
  inTransitQuantity,
  remainingToReceive,
  statusAfterTransferReceipt
} from './transfer.rules.js';

const RECEIVABLE_STATUSES = ['dispatched', 'partially_received'];
const CANCELLABLE_STATUSES = ['draft', 'requested', 'approved'];
const EPSILON = 1e-9;

export function serializeTransfer(transfer) {
  return {
    id: transfer._id.toString(),
    transferNumber: transfer.transferNumber,
    status: transfer.status,
    fromStoreId: transfer.fromStoreId.toString(),
    fromStoreName: transfer.fromStoreName,
    toStoreId: transfer.toStoreId.toString(),
    toStoreName: transfer.toStoreName,
    items: transfer.items.map((item) => ({
      id: item._id.toString(),
      productId: item.productId.toString(),
      productName: item.productName,
      productSku: item.productSku,
      unitOfMeasure: item.unitOfMeasure,
      requestedQty: item.requestedQty,
      dispatchedQty: item.dispatchedQty,
      receivedQty: item.receivedQty,
      discrepancyQty: item.discrepancyQty,
      discrepancyReason: item.discrepancyReason || '',
      inTransitQty: inTransitQuantity(item),
      unitCost: item.unitCost
    })),
    createdAt: transfer.createdAt.toISOString(),
    requestedAt: transfer.requestedAt ? transfer.requestedAt.toISOString() : null,
    approvedAt: transfer.approvedAt ? transfer.approvedAt.toISOString() : null,
    rejectedAt: transfer.rejectedAt ? transfer.rejectedAt.toISOString() : null,
    rejectionReason: transfer.rejectionReason || '',
    dispatchedAt: transfer.dispatchedAt ? transfer.dispatchedAt.toISOString() : null,
    receivedAt: transfer.receivedAt ? transfer.receivedAt.toISOString() : null,
    cancelledAt: transfer.cancelledAt ? transfer.cancelledAt.toISOString() : null
  };
}

async function requireScopedStore(auth, storeId) {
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

async function requireActiveStoreInBusiness(businessId, storeId) {
  const store = await Store.findOne({ _id: storeId, businessId, isActive: true }).lean();
  if (!store) throw new NotFoundError('Destination store not found in this business.');
  return store;
}

async function buildTransferItems(businessId, lines) {
  const productIds = lines.map((line) => line.productId.toString());
  const products = await Product.find({
    _id: { $in: productIds },
    businessId,
    isActive: true
  }).lean();
  if (products.length !== new Set(productIds).size) {
    throw new NotFoundError('One or more products were not found or are inactive.');
  }
  const productsById = new Map(products.map((product) => [product._id.toString(), product]));

  const seen = new Set();
  return lines.map((line) => {
    const product = productsById.get(line.productId.toString());
    if (seen.has(product._id.toString())) {
      throw new BusinessRuleError(
        `Product ${product.sku} appears more than once on this transfer.`,
        'DUPLICATE_LINE',
        { productId: product._id.toString() }
      );
    }
    seen.add(product._id.toString());

    if (!hasValidScale(line.requestedQty, product.unitOfMeasure)) {
      throw new BusinessRuleError(
        `Quantity for ${product.sku} must respect ${product.unitOfMeasure} precision.`,
        'PRECISION_ERROR',
        { productId: product._id.toString(), unitOfMeasure: product.unitOfMeasure }
      );
    }

    return {
      productId: product._id,
      productName: product.name,
      productSku: product.sku,
      unitOfMeasure: product.unitOfMeasure,
      requestedQty: line.requestedQty,
      dispatchedQty: 0,
      receivedQty: 0,
      discrepancyQty: 0,
      discrepancyReason: '',
      unitCost: null
    };
  });
}

async function findFromScoped(auth, transferId, session) {
  const query = StockTransfer.findOne(
    withStoreFieldScope(
      auth.membership,
      { _id: transferId, businessId: auth.business._id },
      'fromStoreId'
    )
  );
  if (session) query.session(session);
  const transfer = await query;
  if (!transfer) throw new NotFoundError('Stock transfer not found.');
  return transfer;
}

async function findToScoped(auth, transferId, session) {
  const query = StockTransfer.findOne(
    withStoreFieldScope(
      auth.membership,
      { _id: transferId, businessId: auth.business._id },
      'toStoreId'
    )
  );
  if (session) query.session(session);
  const transfer = await query;
  if (!transfer) throw new NotFoundError('Stock transfer not found.');
  return transfer;
}

async function resolveStores(auth, fromStoreId, toStoreId) {
  const from = await requireScopedStore(auth, fromStoreId);
  const to = await requireActiveStoreInBusiness(auth.business._id, toStoreId);
  if (from._id.equals(to._id)) {
    throw new ValidationError('A transfer must move stock between two different stores.');
  }
  return { from, to };
}

export async function createTransfer(auth, input) {
  const businessId = auth.business._id;
  const { from, to } = await resolveStores(auth, input.fromStoreId, input.toStoreId);
  const items = await buildTransferItems(businessId, input.items);
  const seq = await nextSequence(businessId, 'stock_transfer');

  const transfer = await StockTransfer.create({
    businessId,
    fromStoreId: from._id,
    toStoreId: to._id,
    fromStoreName: from.name,
    toStoreName: to.name,
    transferNumber: formatDocumentNumber('TRF', seq),
    status: 'draft',
    items,
    createdBy: auth.user._id
  });

  await recordAudit({
    businessId,
    storeId: from._id,
    actorUserId: auth.user._id,
    action: 'transfer.created',
    entityType: 'StockTransfer',
    entityId: transfer._id,
    summary: `${transfer.transferNumber} created as a draft from ${from.name} to ${to.name}.`
  });

  return transfer;
}

export async function updateDraftTransfer(auth, transferId, input) {
  const transfer = await findFromScoped(auth, transferId);
  if (transfer.status !== 'draft') {
    throw new ConflictError('Only draft transfers can be edited.', 'INVALID_STATE_TRANSITION', {
      status: transfer.status
    });
  }

  let from = null;
  let to = null;
  if (input.fromStoreId !== undefined || input.toStoreId !== undefined) {
    ({ from, to } = await resolveStores(
      auth,
      input.fromStoreId ?? transfer.fromStoreId.toString(),
      input.toStoreId ?? transfer.toStoreId.toString()
    ));
  }

  if (input.items !== undefined) {
    transfer.items = await buildTransferItems(auth.business._id, input.items);
  }
  if (from && to) {
    transfer.fromStoreId = from._id;
    transfer.fromStoreName = from.name;
    transfer.toStoreId = to._id;
    transfer.toStoreName = to.name;
  }

  await transfer.save();
  return transfer;
}

export async function requestTransfer(auth, transferId) {
  const transfer = await findFromScoped(auth, transferId);
  if (transfer.status !== 'draft') {
    throw new ConflictError('Only draft transfers can be requested.', 'INVALID_STATE_TRANSITION', {
      status: transfer.status
    });
  }

  const requestedAt = new Date();
  const transitioned = await StockTransfer.updateOne(
    { _id: transfer._id, status: 'draft' },
    { $set: { status: 'requested', requestedBy: auth.user._id, requestedAt } }
  );
  if (transitioned.modifiedCount !== 1) {
    throw new ConflictError(
      'This transfer was already requested or modified by another request.',
      'INVALID_STATE_TRANSITION',
      { status: transfer.status }
    );
  }

  await recordAudit({
    businessId: auth.business._id,
    storeId: transfer.fromStoreId,
    actorUserId: auth.user._id,
    action: 'transfer.requested',
    entityType: 'StockTransfer',
    entityId: transfer._id,
    summary: `${transfer.transferNumber} requested from ${transfer.fromStoreName}.`,
    after: { status: 'requested' }
  });

  transfer.status = 'requested';
  transfer.requestedBy = auth.user._id;
  transfer.requestedAt = requestedAt;
  return transfer;
}

export async function approveTransfer(auth, transferId) {
  const transfer = await findFromScoped(auth, transferId);
  if (transfer.status !== 'requested') {
    throw new ConflictError('Only requested transfers can be approved.', 'INVALID_STATE_TRANSITION', {
      status: transfer.status
    });
  }

  const approvedAt = new Date();
  const transitioned = await StockTransfer.updateOne(
    { _id: transfer._id, status: 'requested' },
    { $set: { status: 'approved', approvedBy: auth.user._id, approvedAt } }
  );
  if (transitioned.modifiedCount !== 1) {
    throw new ConflictError(
      'This transfer was already approved or rejected by another request.',
      'INVALID_STATE_TRANSITION',
      { status: transfer.status }
    );
  }

  await recordAudit({
    businessId: auth.business._id,
    storeId: transfer.fromStoreId,
    actorUserId: auth.user._id,
    action: 'transfer.approved',
    entityType: 'StockTransfer',
    entityId: transfer._id,
    summary: `${transfer.transferNumber} approved for dispatch.`,
    after: { status: 'approved' }
  });

  transfer.status = 'approved';
  transfer.approvedBy = auth.user._id;
  transfer.approvedAt = approvedAt;
  return transfer;
}

export async function rejectTransfer(auth, transferId, { reason = '' } = {}) {
  const transfer = await findFromScoped(auth, transferId);
  if (transfer.status !== 'requested') {
    throw new ConflictError('Only requested transfers can be rejected.', 'INVALID_STATE_TRANSITION', {
      status: transfer.status
    });
  }

  const rejectedAt = new Date();
  const transitioned = await StockTransfer.updateOne(
    { _id: transfer._id, status: 'requested' },
    { $set: { status: 'rejected', rejectedBy: auth.user._id, rejectedAt, rejectionReason: reason } }
  );
  if (transitioned.modifiedCount !== 1) {
    throw new ConflictError(
      'This transfer was already approved or rejected by another request.',
      'INVALID_STATE_TRANSITION',
      { status: transfer.status }
    );
  }

  await recordAudit({
    businessId: auth.business._id,
    storeId: transfer.fromStoreId,
    actorUserId: auth.user._id,
    action: 'transfer.rejected',
    entityType: 'StockTransfer',
    entityId: transfer._id,
    summary: `${transfer.transferNumber} rejected${reason ? `: ${reason}` : '.'}`,
    after: { status: 'rejected', reason }
  });

  transfer.status = 'rejected';
  transfer.rejectedBy = auth.user._id;
  transfer.rejectedAt = rejectedAt;
  transfer.rejectionReason = reason;
  return transfer;
}

export async function dispatchTransfer(auth, transferId, { idempotencyKey }) {
  return runInTransaction(async (session) => {
    const transfer = await findFromScoped(auth, transferId, session);
    if (transfer.status !== 'approved') {
      throw new ConflictError('Only approved transfers can be dispatched.', 'INVALID_STATE_TRANSITION', {
        status: transfer.status
      });
    }

    const dispatchedAt = new Date();
    const transitioned = await StockTransfer.updateOne(
      { _id: transfer._id, status: 'approved' },
      { $set: { status: 'dispatched', dispatchedBy: auth.user._id, dispatchedAt } },
      { session }
    );
    if (transitioned.modifiedCount !== 1) {
      throw new ConflictError(
        'This transfer was dispatched by another request.',
        'INVALID_STATE_TRANSITION'
      );
    }

    const products = await Product.find({
      _id: { $in: transfer.items.map((item) => item.productId) },
      businessId: auth.business._id
    }).session(session);
    const productsById = new Map(products.map((product) => [product._id.toString(), product]));
    const balances = await StockBalance.find({
      businessId: auth.business._id,
      storeId: transfer.fromStoreId,
      productId: { $in: transfer.items.map((item) => item.productId) }
    })
      .session(session)
      .lean();
    const balancesByProduct = new Map(
      balances.map((balance) => [balance.productId.toString(), balance])
    );

    const movements = [];
    for (const item of transfer.items) {
      const product = productsById.get(item.productId.toString());
      if (!product) throw new NotFoundError('A product on this transfer no longer exists.');
      const balance = balancesByProduct.get(item.productId.toString());
      if (!balance || balance.quantityOnHand + EPSILON < item.requestedQty) {
        throw new BusinessRuleError(
          `Insufficient stock at ${transfer.fromStoreName} for ${item.productSku}.`,
          'INSUFFICIENT_STOCK',
          {
            productId: item.productId.toString(),
            available: balance ? balance.quantityOnHand : 0,
            requested: item.requestedQty
          }
        );
      }

      item.dispatchedQty = item.requestedQty;
      item.unitCost = balance.averageCost;
      const movement = await postStockMovement({
        businessId: auth.business._id,
        storeId: transfer.fromStoreId,
        product,
        quantityDelta: -item.requestedQty,
        unitCost: balance.averageCost,
        movementType: 'transfer_out',
        sourceType: 'transfer',
        sourceId: transfer._id,
        sourceLineId: item._id.toString(),
        idempotencyKey,
        performedBy: auth.user._id,
        occurredAt: dispatchedAt,
        note: transfer.transferNumber,
        session
      });
      movements.push(movement);
    }

    transfer.status = 'dispatched';
    transfer.dispatchedBy = auth.user._id;
    transfer.dispatchedAt = dispatchedAt;
    await transfer.save({ session });

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: transfer.fromStoreId,
        actorUserId: auth.user._id,
        action: 'transfer.dispatched',
        entityType: 'StockTransfer',
        entityId: transfer._id,
        summary: `${transfer.transferNumber} dispatched to ${transfer.toStoreName} with ${movements.length} movement(s).`,
        after: { status: 'dispatched' }
      },
      session
    );

    return { transfer, movements };
  });
}

export async function receiveTransfer(auth, transferId, { lines, idempotencyKey }) {
  return runInTransaction(async (session) => {
    const transfer = await findToScoped(auth, transferId, session);
    if (!RECEIVABLE_STATUSES.includes(transfer.status)) {
      throw new ConflictError(
        'Only dispatched or partially received transfers can be received.',
        'INVALID_STATE_TRANSITION',
        { status: transfer.status }
      );
    }

    const itemsByProduct = new Map(
      transfer.items.map((item) => [item.productId.toString(), item])
    );
    const seen = new Set();
    let progress = 0;

    for (const line of lines) {
      const key = line.productId.toString();
      if (seen.has(key)) {
        throw new ValidationError('A receipt cannot repeat the same product line.', {
          productId: key
        });
      }
      seen.add(key);

      const item = itemsByProduct.get(key);
      if (!item) {
        throw new ValidationError('Receipt line does not belong to this transfer.', {
          productId: key
        });
      }

      const discrepancyQty = line.discrepancyQty ?? 0;
      if (!hasValidScale(line.receivedQty, item.unitOfMeasure)) {
        throw new BusinessRuleError(
          `Received quantity for ${item.productSku} must respect ${item.unitOfMeasure} precision.`,
          'PRECISION_ERROR',
          { productId: key }
        );
      }
      if (!hasValidScale(discrepancyQty, item.unitOfMeasure)) {
        throw new BusinessRuleError(
          `Discrepancy quantity for ${item.productSku} must respect ${item.unitOfMeasure} precision.`,
          'PRECISION_ERROR',
          { productId: key }
        );
      }

      const remaining = remainingToReceive(item);
      if (line.receivedQty + discrepancyQty > remaining + EPSILON) {
        throw new BusinessRuleError(
          `Cannot receive ${line.receivedQty} and write off ${discrepancyQty} ${item.unitOfMeasure} of ${item.productSku}: only ${remaining} remains in transit.`,
          'OVER_RECEIPT',
          { productId: key, remainingQty: remaining }
        );
      }
      if (line.receivedQty + discrepancyQty <= 0) continue;

      if (discrepancyQty > 0) {
        const reason = (line.discrepancyReason || item.discrepancyReason || '').trim();
        if (!reason) {
          throw new BusinessRuleError(
            `A discrepancy reason is required for ${item.productSku}.`,
            'DISCREPANCY_REASON_REQUIRED',
            { productId: key }
          );
        }
        item.discrepancyReason = reason;
      }

      item.receivedQty = roundToScale(item.receivedQty + line.receivedQty, item.unitOfMeasure);
      item.discrepancyQty = roundToScale(item.discrepancyQty + discrepancyQty, item.unitOfMeasure);
      progress += line.receivedQty + discrepancyQty;

      if (line.receivedQty > 0) {
        if (item.unitCost === null || item.unitCost === undefined) {
          throw new BusinessRuleError(
            'This line has no dispatch cost snapshot and cannot be received.',
            'MISSING_TRANSFER_COST',
            { productId: key }
          );
        }
        const product = await Product.findOne({
          _id: item.productId,
          businessId: auth.business._id
        }).session(session);
        if (!product) throw new NotFoundError('A product on this transfer no longer exists.');

        await postStockMovement({
          businessId: auth.business._id,
          storeId: transfer.toStoreId,
          product,
          quantityDelta: line.receivedQty,
          unitCost: item.unitCost,
          movementType: 'transfer_in',
          sourceType: 'transfer',
          sourceId: transfer._id,
          sourceLineId: item._id.toString(),
          idempotencyKey,
          performedBy: auth.user._id,
          occurredAt: new Date(),
          note: transfer.transferNumber,
          session
        });
      }
    }

    if (progress <= 0) {
      throw new BusinessRuleError(
        'Enter at least one received or discrepant quantity.',
        'EMPTY_RECEIPT'
      );
    }

    transfer.status = statusAfterTransferReceipt(transfer.items);
    if (transfer.status === 'received') {
      transfer.receivedBy = auth.user._id;
      transfer.receivedAt = new Date();
    }

    // Optimistic version guard: two concurrent receipts must not both apply
    // against the same dispatch snapshot.
    const updated = await StockTransfer.updateOne(
      { _id: transfer._id, version: transfer.version },
      {
        $set: {
          items: transfer.items.map((item) => item.toObject()),
          status: transfer.status,
          receivedBy: transfer.receivedBy,
          receivedAt: transfer.receivedAt
        },
        $inc: { version: 1 }
      },
      { session }
    );
    if (updated.modifiedCount !== 1) {
      throw new ConflictError(
        'This transfer was received by another request. Reload before receiving again.',
        'INVALID_STATE_TRANSITION',
        { status: transfer.status }
      );
    }

    const discrepancyTotal = lines.reduce(
      (sum, line) => sum + (line.discrepancyQty ?? 0),
      0
    );

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: transfer.toStoreId,
        actorUserId: auth.user._id,
        action: 'transfer.received',
        entityType: 'StockTransfer',
        entityId: transfer._id,
        summary: `${transfer.transferNumber} received at ${transfer.toStoreName}; status ${transfer.status}.`,
        after: { status: transfer.status }
      },
      session
    );

    if (discrepancyTotal > 0) {
      await recordAudit(
        {
          businessId: auth.business._id,
          storeId: transfer.toStoreId,
          actorUserId: auth.user._id,
          action: 'transfer.discrepancy_recorded',
          entityType: 'StockTransfer',
          entityId: transfer._id,
          summary: `${transfer.transferNumber} recorded a discrepancy of ${discrepancyTotal} unit(s).`,
          after: {
            discrepancyTotal,
            items: transfer.items
              .filter((item) => item.discrepancyQty > 0)
              .map((item) => ({
                productId: item.productId.toString(),
                discrepancyQty: item.discrepancyQty,
                reason: item.discrepancyReason
              }))
          }
        },
        session
      );
    }

    return transfer;
  });
}

export async function cancelTransfer(auth, transferId) {
  const transfer = await findFromScoped(auth, transferId);
  if (!CANCELLABLE_STATUSES.includes(transfer.status)) {
    throw new ConflictError('This transfer can no longer be cancelled.', 'INVALID_STATE_TRANSITION', {
      status: transfer.status
    });
  }

  const previousStatus = transfer.status;
  transfer.status = 'cancelled';
  transfer.cancelledBy = auth.user._id;
  transfer.cancelledAt = new Date();
  await transfer.save();

  await recordAudit({
    businessId: auth.business._id,
    storeId: transfer.fromStoreId,
    actorUserId: auth.user._id,
    action: 'transfer.cancelled',
    entityType: 'StockTransfer',
    entityId: transfer._id,
    summary: `${transfer.transferNumber} cancelled.`,
    before: { status: previousStatus },
    after: { status: 'cancelled' }
  });

  return transfer;
}

export async function findTransfer(auth, transferId) {
  const transfer = await StockTransfer.findOne(
    withTransferScope(auth.membership, {
      _id: transferId,
      businessId: auth.business._id
    })
  );
  if (!transfer) throw new NotFoundError('Stock transfer not found.');
  return transfer;
}

export function transferFilter(auth, query) {
  const base = withTransferScope(auth.membership, { businessId: auth.business._id });
  const conditions = [];
  if (query.status) conditions.push({ status: query.status });
  if (query.storeId) {
    conditions.push({
      $or: [{ fromStoreId: query.storeId }, { toStoreId: query.storeId }]
    });
  }
  if (query.search) {
    const pattern = new RegExp(query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    conditions.push({
      $or: [
        { transferNumber: pattern },
        { fromStoreName: pattern },
        { toStoreName: pattern }
      ]
    });
  }
  return conditions.length > 0 ? { $and: [base, ...conditions] } : base;
}
