import { BusinessRuleError, ConflictError, NotFoundError } from '../../shared/errors/AppError.js';
import { withStoreFieldScope, withStoreScope } from '../../shared/auth/permissions.js';
import { hasValidScale, roundToScale } from '../../shared/utils/quantity.js';
import { formatDocumentNumber, nextSequence } from '../../shared/utils/sequence.js';
import { recordAudit } from '../audit/audit.service.js';
import { Product } from '../products/models/Product.js';
import { Store } from '../stores/models/Store.js';
import { postStockMovement, runInTransaction } from '../inventory/inventory.service.js';
import { StockBalance } from '../inventory/models/StockBalance.js';
import { StockMovement } from '../inventory/models/StockMovement.js';
import { StockCount } from './models/StockCount.js';
import {
  computeCountVariance,
  requiresReconciliation,
  sumInterveningByProduct
} from './stock-count.rules.js';

const CANCELLABLE_STATUSES = ['draft', 'counting', 'submitted', 'approved'];

export function serializeStockCount(count, store = null) {
  return {
    id: count._id.toString(),
    countNumber: count.countNumber,
    status: count.status,
    storeId: count.storeId.toString(),
    storeName: store?.name || '',
    storeCode: store?.code || '',
    interveningMovementsDetected: count.interveningMovementsDetected,
    reconciliationNote: count.reconciliationNote || '',
    items: count.items.map((item) => ({
      id: item._id.toString(),
      productId: item.productId.toString(),
      productName: item.productName,
      productSku: item.productSku,
      unitOfMeasure: item.unitOfMeasure,
      systemQtyAtStart: item.systemQtyAtStart,
      countedQty: item.countedQty,
      variance: item.variance,
      interveningMovementQty: item.interveningMovementQty
    })),
    createdAt: count.createdAt.toISOString(),
    startedAt: count.startedAt ? count.startedAt.toISOString() : null,
    submittedAt: count.submittedAt ? count.submittedAt.toISOString() : null,
    approvedAt: count.approvedAt ? count.approvedAt.toISOString() : null,
    rejectedAt: count.rejectedAt ? count.rejectedAt.toISOString() : null,
    rejectionReason: count.rejectionReason || '',
    postedAt: count.postedAt ? count.postedAt.toISOString() : null,
    cancelledAt: count.cancelledAt ? count.cancelledAt.toISOString() : null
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

async function findCountDocument(auth, countId, session) {
  const query = StockCount.findOne(
    withStoreFieldScope(auth.membership, { _id: countId, businessId: auth.business._id })
  );
  if (session) query.session(session);
  const count = await query;
  if (!count) throw new NotFoundError('Stock count not found.');
  return count;
}

async function buildCountItems(businessId, lines) {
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
        `Product ${product.sku} appears more than once on this count.`,
        'DUPLICATE_LINE',
        { productId: product._id.toString() }
      );
    }
    seen.add(product._id.toString());
    return {
      productId: product._id,
      productName: product.name,
      productSku: product.sku,
      unitOfMeasure: product.unitOfMeasure,
      systemQtyAtStart: null,
      countedQty: null,
      variance: null,
      interveningMovementQty: 0
    };
  });
}

export async function createStockCount(auth, input) {
  const businessId = auth.business._id;
  const store = await requireStore(auth, input.storeId);
  const items = await buildCountItems(businessId, input.items);
  const seq = await nextSequence(businessId, 'stock_count');

  const count = await StockCount.create({
    businessId,
    storeId: store._id,
    countNumber: formatDocumentNumber('CNT', seq),
    status: 'draft',
    items,
    createdBy: auth.user._id
  });

  await recordAudit({
    businessId,
    storeId: store._id,
    actorUserId: auth.user._id,
    action: 'stock_count.created',
    entityType: 'StockCount',
    entityId: count._id,
    summary: `${count.countNumber} created as a draft with ${items.length} line(s).`
  });

  return { count, store };
}

export async function startStockCount(auth, countId) {
  return runInTransaction(async (session) => {
    const count = await findCountDocument(auth, countId, session);
    if (count.status !== 'draft') {
      throw new ConflictError('Only draft stock counts can be started.', 'INVALID_STATE_TRANSITION', {
        status: count.status
      });
    }

    const startedAt = new Date();
    const transitioned = await StockCount.updateOne(
      { _id: count._id, status: 'draft' },
      { $set: { status: 'counting', startedAt, startedBy: auth.user._id } },
      { session }
    );
    if (transitioned.modifiedCount !== 1) {
      throw new ConflictError('This stock count was started by another request.', 'INVALID_STATE_TRANSITION');
    }

    const balances = await StockBalance.find({
      businessId: auth.business._id,
      storeId: count.storeId,
      productId: { $in: count.items.map((item) => item.productId) }
    })
      .select('productId quantityOnHand')
      .session(session)
      .lean();
    const balancesByProduct = new Map(
      balances.map((balance) => [balance.productId.toString(), balance])
    );

    for (const item of count.items) {
      const balance = balancesByProduct.get(item.productId.toString());
      item.systemQtyAtStart = balance ? balance.quantityOnHand : 0;
    }
    count.status = 'counting';
    count.startedAt = startedAt;
    count.startedBy = auth.user._id;
    await count.save({ session });

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: count.storeId,
        actorUserId: auth.user._id,
        action: 'stock_count.started',
        entityType: 'StockCount',
        entityId: count._id,
        summary: `${count.countNumber} started; system quantities snapshotted for ${count.items.length} line(s).`
      },
      session
    );

    return count;
  });
}

export async function saveCountedItems(auth, countId, lines) {
  return runInTransaction(async (session) => {
    const count = await findCountDocument(auth, countId, session);
    if (count.status !== 'counting') {
      throw new ConflictError(
        'Counted quantities can only be recorded while the count is in progress.',
        'INVALID_STATE_TRANSITION',
        { status: count.status }
      );
    }

    // Optimistic concurrency: reject if another request modified the count
    // after we read it, so counted quantities are never silently overwritten.
    const expectedUpdatedAt = count.updatedAt;

    const itemsByProduct = new Map(
      count.items.map((item) => [item.productId.toString(), item])
    );
    const seen = new Set();

    for (const line of lines) {
      const key = line.productId.toString();
      if (seen.has(key)) {
        throw new BusinessRuleError('A product can only appear once per count entry.', 'DUPLICATE_LINE', {
          productId: key
        });
      }
      seen.add(key);

      const item = itemsByProduct.get(key);
      if (!item) {
        throw new BusinessRuleError('This product is not part of the stock count.', 'PRODUCT_NOT_IN_COUNT', {
          productId: key
        });
      }
      if (!hasValidScale(line.countedQty, item.unitOfMeasure)) {
        throw new BusinessRuleError(
          `Counted quantity for ${item.productSku} must respect ${item.unitOfMeasure} precision.`,
          'PRECISION_ERROR',
          { productId: key, unitOfMeasure: item.unitOfMeasure, countedQty: line.countedQty }
        );
      }
      item.countedQty = roundToScale(line.countedQty, item.unitOfMeasure);
    }

    const transitioned = await StockCount.updateOne(
      { _id: count._id, updatedAt: expectedUpdatedAt },
      { $set: { items: count.items.map((item) => item.toObject()) } },
      { session }
    );
    if (transitioned.modifiedCount !== 1) {
      throw new ConflictError(
        'This count was modified by another request. Reload and try again.',
        'INVALID_STATE_TRANSITION'
      );
    }

    return count;
  });
}

export async function submitStockCount(auth, countId) {
  return runInTransaction(async (session) => {
    const count = await findCountDocument(auth, countId, session);
    if (count.status !== 'counting') {
      throw new ConflictError('Only counts in progress can be submitted.', 'INVALID_STATE_TRANSITION', {
        status: count.status
      });
    }

    const uncounted = count.items.filter((item) => item.countedQty === null);
    if (uncounted.length > 0) {
      throw new BusinessRuleError(
        'Record a counted quantity for every line before submitting.',
        'COUNT_INCOMPLETE',
        { productIds: uncounted.map((item) => item.productId.toString()) }
      );
    }

    const movements = await StockMovement.find({
      businessId: auth.business._id,
      storeId: count.storeId,
      productId: { $in: count.items.map((item) => item.productId) },
      occurredAt: { $gte: count.startedAt }
    })
      .select('productId quantityDelta')
      .session(session)
      .lean();

    const interveningByProduct = sumInterveningByProduct(movements);

    for (const item of count.items) {
      item.variance = computeCountVariance({
        countedQty: item.countedQty,
        systemQtyAtStart: item.systemQtyAtStart,
        unitOfMeasure: item.unitOfMeasure
      });
      item.interveningMovementQty = roundToScale(
        interveningByProduct.get(item.productId.toString()) || 0,
        item.unitOfMeasure
      );
    }

    count.interveningMovementsDetected = movements.length > 0;
    count.status = 'submitted';
    count.submittedBy = auth.user._id;
    count.submittedAt = new Date();
    await count.save({ session });

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: count.storeId,
        actorUserId: auth.user._id,
        action: 'stock_count.submitted',
        entityType: 'StockCount',
        entityId: count._id,
        summary: `${count.countNumber} submitted; ${
          count.interveningMovementsDetected
            ? `${movements.length} intervening movement(s) need reconciliation`
            : 'no intervening movements detected'
        }.`,
        after: { status: 'submitted', interveningMovementsDetected: count.interveningMovementsDetected }
      },
      session
    );

    return count;
  });
}

export async function approveStockCount(auth, countId, { reconciliationNote = '' } = {}) {
  return runInTransaction(async (session) => {
    const count = await findCountDocument(auth, countId, session);
    if (count.status !== 'submitted') {
      throw new ConflictError(
        'Only submitted stock counts can be approved.',
        'INVALID_STATE_TRANSITION',
        { status: count.status }
      );
    }
    if (
      requiresReconciliation({
        interveningMovementsDetected: count.interveningMovementsDetected,
        reconciliationNote
      })
    ) {
      throw new BusinessRuleError(
        'Intervening stock movements were detected. Add a reconciliation note before approving.',
        'RECONCILIATION_REQUIRED',
        { countNumber: count.countNumber }
      );
    }

    count.reconciliationNote = reconciliationNote || count.reconciliationNote;
    count.status = 'approved';
    count.approvedBy = auth.user._id;
    count.approvedAt = new Date();
    await count.save({ session });

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: count.storeId,
        actorUserId: auth.user._id,
        action: 'stock_count.approved',
        entityType: 'StockCount',
        entityId: count._id,
        summary: `${count.countNumber} approved.`,
        after: {
          status: 'approved',
          reconciliationNote: count.reconciliationNote,
          interveningMovementsDetected: count.interveningMovementsDetected
        }
      },
      session
    );

    return count;
  });
}

export async function rejectStockCount(auth, countId, { reason = '' } = {}) {
  return runInTransaction(async (session) => {
    const count = await findCountDocument(auth, countId, session);
    if (count.status !== 'submitted') {
      throw new ConflictError(
        'Only submitted stock counts can be rejected.',
        'INVALID_STATE_TRANSITION',
        { status: count.status }
      );
    }

    count.status = 'counting';
    count.rejectedBy = auth.user._id;
    count.rejectedAt = new Date();
    count.rejectionReason = reason;
    count.interveningMovementsDetected = false;
    for (const item of count.items) {
      item.variance = null;
      item.interveningMovementQty = 0;
    }
    await count.save({ session });

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: count.storeId,
        actorUserId: auth.user._id,
        action: 'stock_count.rejected',
        entityType: 'StockCount',
        entityId: count._id,
        summary: `${count.countNumber} returned to counting${reason ? `: ${reason}` : '.'}`,
        after: { status: 'counting', reason }
      },
      session
    );

    return count;
  });
}

export async function postStockCount(auth, countId, { idempotencyKey }) {
  return runInTransaction(async (session) => {
    const count = await findCountDocument(auth, countId, session);
    if (count.status !== 'approved') {
      throw new ConflictError('Only approved stock counts can be posted.', 'INVALID_STATE_TRANSITION', {
        status: count.status
      });
    }

    const postedAt = new Date();
    const transitioned = await StockCount.updateOne(
      { _id: count._id, status: 'approved' },
      { $set: { status: 'posted', postedBy: auth.user._id, postedAt } },
      { session }
    );
    if (transitioned.modifiedCount !== 1) {
      throw new ConflictError(
        'This stock count was posted by another request.',
        'INVALID_STATE_TRANSITION',
        { status: 'posted' }
      );
    }

    const [products, balances] = await Promise.all([
      Product.find({
        _id: { $in: count.items.map((item) => item.productId) },
        businessId: auth.business._id
      }).session(session),
      StockBalance.find({
        businessId: auth.business._id,
        storeId: count.storeId,
        productId: { $in: count.items.map((item) => item.productId) }
      })
        .select('productId quantityOnHand averageCost')
        .session(session)
        .lean()
    ]);
    const productsById = new Map(products.map((product) => [product._id.toString(), product]));
    const balancesByProduct = new Map(
      balances.map((balance) => [balance.productId.toString(), balance])
    );

    // Re-check for movements recorded since the count started. Any movement
    // that appears after submission/approval was not reconciled at approval
    // time and must not be silently absorbed by posting.
    const movementsSinceStart = await StockMovement.find({
      businessId: auth.business._id,
      storeId: count.storeId,
      productId: { $in: count.items.map((item) => item.productId) },
      occurredAt: { $gte: count.startedAt }
    })
      .select('productId quantityDelta')
      .session(session)
      .lean();
    const interveningNow = sumInterveningByProduct(movementsSinceStart);

    const movements = [];
    for (const item of count.items) {
      const product = productsById.get(item.productId.toString());
      if (!product) {
        throw new NotFoundError('A product on this count no longer exists.');
      }
      const balance = balancesByProduct.get(item.productId.toString());

      // Apply the reconciled variance (countedQty − systemQtyAtStart) to the
      // current balance. Movements recorded after the count started are
      // preserved in currentQty and are not silently erased.
      const quantityDelta = roundToScale(item.variance ?? 0, item.unitOfMeasure);

      const submittedIntervening = roundToScale(
        item.interveningMovementQty ?? 0,
        item.unitOfMeasure
      );
      const currentIntervening = roundToScale(
        interveningNow.get(item.productId.toString()) || 0,
        item.unitOfMeasure
      );
      if (currentIntervening !== submittedIntervening) {
        throw new ConflictError(
          'New stock movements detected since this count was submitted. Re-submit and re-approve before posting.',
          'INTERVENING_MOVEMENTS_CHANGED',
          { productId: item.productId.toString() }
        );
      }

      if (quantityDelta === 0) continue;

      const movement = await postStockMovement({
        businessId: auth.business._id,
        storeId: count.storeId,
        product,
        quantityDelta,
        unitCost: balance?.averageCost ?? product.baseCost,
        movementType: 'count_variance',
        sourceType: 'stock_count',
        sourceId: count._id,
        sourceLineId: item._id.toString(),
        idempotencyKey,
        performedBy: auth.user._id,
        occurredAt: postedAt,
        note: count.reconciliationNote || count.countNumber,
        session
      });
      movements.push(movement);
    }

    count.status = 'posted';
    count.postedBy = auth.user._id;
    count.postedAt = postedAt;

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: count.storeId,
        actorUserId: auth.user._id,
        action: 'stock_count.posted',
        entityType: 'StockCount',
        entityId: count._id,
        summary: `${count.countNumber} posted with ${movements.length} variance movement(s).`,
        after: {
          status: 'posted',
          movements: movements.length,
          reconciliationNote: count.reconciliationNote
        }
      },
      session
    );

    return { count, movements };
  });
}

export async function cancelStockCount(auth, countId) {
  return runInTransaction(async (session) => {
    const count = await findCountDocument(auth, countId, session);
    if (!CANCELLABLE_STATUSES.includes(count.status)) {
      throw new ConflictError('This stock count can no longer be cancelled.', 'INVALID_STATE_TRANSITION', {
        status: count.status
      });
    }

    const previousStatus = count.status;
    count.status = 'cancelled';
    count.cancelledBy = auth.user._id;
    count.cancelledAt = new Date();
    await count.save({ session });

    await recordAudit(
      {
        businessId: auth.business._id,
        storeId: count.storeId,
        actorUserId: auth.user._id,
        action: 'stock_count.cancelled',
        entityType: 'StockCount',
        entityId: count._id,
        summary: `${count.countNumber} cancelled.`,
        before: { status: previousStatus },
        after: { status: 'cancelled' }
      },
      session
    );

    return count;
  });
}

export async function findStockCount(auth, countId) {
  return findCountDocument(auth, countId);
}

export function stockCountFilter(auth, query) {
  const filter = withStoreFieldScope(auth.membership, { businessId: auth.business._id });
  if (query.status) filter.status = query.status;
  if (query.storeId) filter.storeId = query.storeId;
  if (query.search) {
    const pattern = new RegExp(query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.countNumber = pattern;
  }
  return filter;
}

export async function storeLookupFor(counts) {
  const stores = await Store.find({ _id: { $in: counts.map((entry) => entry.storeId) } })
    .select('name code')
    .lean();
  return new Map(stores.map((store) => [store._id.toString(), store]));
}
