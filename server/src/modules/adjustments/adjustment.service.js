import { BusinessRuleError, ConflictError, NotFoundError } from '../../shared/errors/AppError.js';
import { withStoreFieldScope, withStoreScope } from '../../shared/auth/permissions.js';
import { hasValidScale, isIntegerMinorUnits } from '../../shared/utils/quantity.js';
import { formatDocumentNumber, nextSequence } from '../../shared/utils/sequence.js';
import { recordAudit } from '../audit/audit.service.js';
import { Business } from '../businesses/models/Business.js';
import { Product } from '../products/models/Product.js';
import { Store } from '../stores/models/Store.js';
import { postStockMovement, runInTransaction } from '../inventory/inventory.service.js';
import { StockBalance } from '../inventory/models/StockBalance.js';
import { StockAdjustment } from './models/StockAdjustment.js';
import {
  adjustmentValueMinor,
  assertAdjustmentSign,
  movementTypeForAdjustment,
  requiresApproval
} from './adjustment.rules.js';

const CANCELLABLE_STATUSES = ['draft', 'pending_approval', 'approved'];

export function serializeAdjustment(adjustment, store = null) {
  return {
    id: adjustment._id.toString(),
    adjustmentNumber: adjustment.adjustmentNumber,
    status: adjustment.status,
    reasonCode: adjustment.reasonCode,
    storeId: adjustment.storeId.toString(),
    storeName: store?.name || '',
    storeCode: store?.code || '',
    items: adjustment.items.map((item) => ({
      id: item._id.toString(),
      productId: item.productId.toString(),
      productName: item.productName,
      productSku: item.productSku,
      unitOfMeasure: item.unitOfMeasure,
      quantityDelta: item.quantityDelta,
      unitCost: item.unitCost,
      note: item.note || ''
    })),
    createdAt: adjustment.createdAt.toISOString(),
    submittedAt: adjustment.submittedAt ? adjustment.submittedAt.toISOString() : null,
    approvedAt: adjustment.approvedAt ? adjustment.approvedAt.toISOString() : null,
    rejectedAt: adjustment.rejectedAt ? adjustment.rejectedAt.toISOString() : null,
    rejectionReason: adjustment.rejectionReason || '',
    postedAt: adjustment.postedAt ? adjustment.postedAt.toISOString() : null,
    cancelledAt: adjustment.cancelledAt ? adjustment.cancelledAt.toISOString() : null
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

/** Validates lines, snapshots product terms, and enforces the reason sign rule. */
async function buildItems(businessId, lines, reasonCode) {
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
  const items = lines.map((line) => {
    const product = productsById.get(line.productId.toString());
    if (seen.has(product._id.toString())) {
      throw new BusinessRuleError(
        `Product ${product.sku} appears more than once on this adjustment.`,
        'DUPLICATE_LINE',
        { productId: product._id.toString() }
      );
    }
    seen.add(product._id.toString());

    if (!hasValidScale(line.quantityDelta, product.unitOfMeasure)) {
      throw new BusinessRuleError(
        `Quantity for ${product.sku} must respect ${product.unitOfMeasure} precision.`,
        'PRECISION_ERROR',
        { productId: product._id.toString(), unitOfMeasure: product.unitOfMeasure }
      );
    }
    if (line.unitCost !== undefined && line.unitCost !== null && !isIntegerMinorUnits(line.unitCost)) {
      throw new BusinessRuleError(
        'unitCost must be a non-negative integer in minor units.',
        'PRECISION_ERROR',
        { productId: product._id.toString() }
      );
    }

    return {
      productId: product._id,
      productName: product.name,
      productSku: product.sku,
      unitOfMeasure: product.unitOfMeasure,
      quantityDelta: line.quantityDelta,
      unitCost:
        line.unitCost ?? (line.quantityDelta > 0 ? product.baseCost : null),
      note: line.note || ''
    };
  });

  assertAdjustmentSign(reasonCode, items);
  return items;
}

async function findAdjustmentDocument(auth, adjustmentId, session) {
  const query = StockAdjustment.findOne(
    withStoreFieldScope(auth.membership, {
      _id: adjustmentId,
      businessId: auth.business._id
    })
  );
  if (session) query.session(session);
  const adjustment = await query;
  if (!adjustment) throw new NotFoundError('Stock adjustment not found.');
  return adjustment;
}

/** Resolves a cost for every item: snapshot, current average, then base cost. */
async function loadCostContext(businessId, storeId, items, session) {
  const productIds = items.map((item) => item.productId);
  const products = await Product.find({ _id: { $in: productIds }, businessId })
    .select('baseCost')
    .session(session || null)
    .lean();
  const balances = await StockBalance.find({ businessId, storeId, productId: { $in: productIds } })
    .select('productId averageCost')
    .session(session || null)
    .lean();

  const baseCosts = new Map(products.map((product) => [product._id.toString(), product.baseCost]));
  const averageCosts = new Map(
    balances.map((balance) => [balance.productId.toString(), balance.averageCost])
  );

  return (item) => {
    if (item.unitCost !== null && item.unitCost !== undefined) return item.unitCost;
    return (
      averageCosts.get(item.productId.toString()) ??
      baseCosts.get(item.productId.toString()) ??
      0
    );
  };
}

export async function createAdjustment(auth, input) {
  const businessId = auth.business._id;
  const store = await requireStore(auth, input.storeId);
  const items = await buildItems(businessId, input.items, input.reasonCode);
  const seq = await nextSequence(businessId, 'stock_adjustment');

  const adjustment = await StockAdjustment.create({
    businessId,
    storeId: store._id,
    adjustmentNumber: formatDocumentNumber('ADJ', seq),
    status: 'draft',
    reasonCode: input.reasonCode,
    items,
    createdBy: auth.user._id
  });

  await recordAudit({
    businessId,
    storeId: store._id,
    actorUserId: auth.user._id,
    action: 'adjustment.created',
    entityType: 'StockAdjustment',
    entityId: adjustment._id,
    summary: `${adjustment.adjustmentNumber} created as a draft (${adjustment.reasonCode}).`
  });

  return { adjustment, store };
}

export async function updateDraftAdjustment(auth, adjustmentId, input) {
  const adjustment = await findAdjustmentDocument(auth, adjustmentId);
  if (adjustment.status !== 'draft') {
    throw new ConflictError('Only draft adjustments can be edited.', 'INVALID_STATE_TRANSITION', {
      status: adjustment.status
    });
  }

  const store = await requireStore(auth, input.storeId ?? adjustment.storeId.toString());
  const reasonCode = input.reasonCode ?? adjustment.reasonCode;
  const items =
    input.items !== undefined
      ? await buildItems(auth.business._id, input.items, reasonCode)
      : adjustment.items;

  if (input.items === undefined) assertAdjustmentSign(reasonCode, items);

  adjustment.storeId = store._id;
  adjustment.reasonCode = reasonCode;
  if (input.items !== undefined) adjustment.items = items;

  await adjustment.save();

  await recordAudit({
    businessId: auth.business._id,
    storeId: store._id,
    actorUserId: auth.user._id,
    action: 'adjustment.updated',
    entityType: 'StockAdjustment',
    entityId: adjustment._id,
    summary: `${adjustment.adjustmentNumber} draft updated with ${adjustment.items.length} line(s).`
  });

  return { adjustment, store };
}

export async function submitAdjustment(auth, adjustmentId) {
  return runInTransaction(async (session) => {
    const adjustment = await findAdjustmentDocument(auth, adjustmentId, session);
    if (adjustment.status !== 'draft') {
      throw new ConflictError('Only draft adjustments can be submitted.', 'INVALID_STATE_TRANSITION', {
        status: adjustment.status
      });
    }
    if (adjustment.items.length === 0) {
      throw new BusinessRuleError('An adjustment needs at least one line.', 'EMPTY_ADJUSTMENT');
    }
    assertAdjustmentSign(adjustment.reasonCode, adjustment.items);

    const business = await Business.findById(auth.business._id).session(session).lean();
    const costOf = await loadCostContext(
      auth.business._id,
      adjustment.storeId,
      adjustment.items,
      session
    );
    const valueMinor = adjustmentValueMinor(adjustment.items, costOf);
    const needsApproval = requiresApproval({
      reasonCode: adjustment.reasonCode,
      valueMinor,
      settings: business?.settings
    });

    const now = new Date();
    adjustment.submittedBy = auth.user._id;
    adjustment.submittedAt = now;
    if (needsApproval) {
      adjustment.status = 'pending_approval';
    } else {
      adjustment.status = 'approved';
      adjustment.approvedBy = auth.user._id;
      adjustment.approvedAt = now;
    }
    await adjustment.save({ session });

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: adjustment.storeId,
        actorUserId: auth.user._id,
        action: 'adjustment.submitted',
        entityType: 'StockAdjustment',
        entityId: adjustment._id,
        summary: needsApproval
          ? `${adjustment.adjustmentNumber} submitted for approval (value ${valueMinor}).`
          : `${adjustment.adjustmentNumber} submitted and auto-approved (value ${valueMinor}).`,
        after: { status: adjustment.status, valueMinor }
      },
      session
    );

    return adjustment;
  });
}

export async function approveAdjustment(auth, adjustmentId) {
  return runInTransaction(async (session) => {
    const adjustment = await findAdjustmentDocument(auth, adjustmentId, session);
    if (adjustment.status !== 'pending_approval') {
      throw new ConflictError(
        'Only adjustments pending approval can be approved.',
        'INVALID_STATE_TRANSITION',
        { status: adjustment.status }
      );
    }
    assertAdjustmentSign(adjustment.reasonCode, adjustment.items);

    adjustment.status = 'approved';
    adjustment.approvedBy = auth.user._id;
    adjustment.approvedAt = new Date();
    await adjustment.save({ session });

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: adjustment.storeId,
        actorUserId: auth.user._id,
        action: 'adjustment.approved',
        entityType: 'StockAdjustment',
        entityId: adjustment._id,
        summary: `${adjustment.adjustmentNumber} approved.`,
        before: { status: 'pending_approval' },
        after: { status: 'approved' }
      },
      session
    );

    return adjustment;
  });
}

export async function rejectAdjustment(auth, adjustmentId, { reason = '' } = {}) {
  return runInTransaction(async (session) => {
    const adjustment = await findAdjustmentDocument(auth, adjustmentId, session);
    if (adjustment.status !== 'pending_approval') {
      throw new ConflictError(
        'Only adjustments pending approval can be rejected.',
        'INVALID_STATE_TRANSITION',
        { status: adjustment.status }
      );
    }

    adjustment.status = 'rejected';
    adjustment.rejectedBy = auth.user._id;
    adjustment.rejectedAt = new Date();
    adjustment.rejectionReason = reason;
    await adjustment.save({ session });

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: adjustment.storeId,
        actorUserId: auth.user._id,
        action: 'adjustment.rejected',
        entityType: 'StockAdjustment',
        entityId: adjustment._id,
        summary: `${adjustment.adjustmentNumber} rejected${reason ? `: ${reason}` : '.'}`,
        after: { status: 'rejected', reason }
      },
      session
    );

    return adjustment;
  });
}

export async function postAdjustment(auth, adjustmentId, { idempotencyKey }) {
  return runInTransaction(async (session) => {
    const adjustment = await findAdjustmentDocument(auth, adjustmentId, session);
    if (adjustment.status !== 'approved') {
      throw new ConflictError('Only approved adjustments can be posted.', 'INVALID_STATE_TRANSITION', {
        status: adjustment.status
      });
    }
    assertAdjustmentSign(adjustment.reasonCode, adjustment.items);

    const postedAt = new Date();
    const transitioned = await StockAdjustment.updateOne(
      { _id: adjustment._id, status: 'approved' },
      { $set: { status: 'posted', postedBy: auth.user._id, postedAt } },
      { session }
    );
    if (transitioned.modifiedCount !== 1) {
      throw new ConflictError(
        'This adjustment was posted by another request.',
        'INVALID_STATE_TRANSITION',
        { status: 'posted' }
      );
    }

    const costOf = await loadCostContext(
      auth.business._id,
      adjustment.storeId,
      adjustment.items,
      session
    );
    const products = await Product.find({
      _id: { $in: adjustment.items.map((item) => item.productId) },
      businessId: auth.business._id
    }).session(session);
    const productsById = new Map(
      products.map((product) => [product._id.toString(), product])
    );

    const movements = [];
    for (const item of adjustment.items) {
      const product = productsById.get(item.productId.toString());
      if (!product) {
        throw new NotFoundError('A product on this adjustment no longer exists.');
      }
      const movement = await postStockMovement({
        businessId: auth.business._id,
        storeId: adjustment.storeId,
        product,
        quantityDelta: item.quantityDelta,
        unitCost: costOf(item),
        movementType: movementTypeForAdjustment(item.quantityDelta),
        sourceType: 'adjustment',
        sourceId: adjustment._id,
        sourceLineId: item._id.toString(),
        idempotencyKey,
        performedBy: auth.user._id,
        occurredAt: postedAt,
        note: item.note || adjustment.adjustmentNumber,
        session
      });
      movements.push(movement);
    }

    adjustment.status = 'posted';
    adjustment.postedBy = auth.user._id;
    adjustment.postedAt = postedAt;

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: adjustment.storeId,
        actorUserId: auth.user._id,
        action: 'adjustment.posted',
        entityType: 'StockAdjustment',
        entityId: adjustment._id,
        summary: `${adjustment.adjustmentNumber} posted with ${movements.length} movement(s).`,
        after: { status: 'posted', movements: movements.length }
      },
      session
    );

    return { adjustment, movements };
  });
}

export async function cancelAdjustment(auth, adjustmentId) {
  return runInTransaction(async (session) => {
    const adjustment = await findAdjustmentDocument(auth, adjustmentId, session);
    if (!CANCELLABLE_STATUSES.includes(adjustment.status)) {
      throw new ConflictError(
        'This adjustment can no longer be cancelled.',
        'INVALID_STATE_TRANSITION',
        { status: adjustment.status }
      );
    }

    const previousStatus = adjustment.status;
    adjustment.status = 'cancelled';
    adjustment.cancelledBy = auth.user._id;
    adjustment.cancelledAt = new Date();
    await adjustment.save({ session });

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: adjustment.storeId,
        actorUserId: auth.user._id,
        action: 'adjustment.cancelled',
        entityType: 'StockAdjustment',
        entityId: adjustment._id,
        summary: `${adjustment.adjustmentNumber} cancelled.`,
        before: { status: previousStatus },
        after: { status: 'cancelled' }
      },
      session
    );

    return adjustment;
  });
}

export async function findAdjustment(auth, adjustmentId) {
  return findAdjustmentDocument(auth, adjustmentId);
}

export function adjustmentFilter(auth, query) {
  const filter = withStoreFieldScope(auth.membership, { businessId: auth.business._id });
  if (query.status) filter.status = query.status;
  if (query.storeId) filter.storeId = query.storeId;
  if (query.reasonCode) filter.reasonCode = query.reasonCode;
  if (query.search) {
    const pattern = new RegExp(query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.adjustmentNumber = pattern;
  }
  return filter;
}

export async function storeLookupFor(adjustments) {
  const stores = await Store.find({ _id: { $in: adjustments.map((entry) => entry.storeId) } })
    .select('name code')
    .lean();
  return new Map(stores.map((store) => [store._id.toString(), store]));
}
