import mongoose from 'mongoose';
import { BusinessRuleError, ConflictError, NotFoundError } from '../../shared/errors/AppError.js';
import { hasValidScale, isIntegerMinorUnits } from '../../shared/utils/quantity.js';
import { withStoreFieldScope, withStoreScope } from '../../shared/auth/permissions.js';
import { Product } from '../products/models/Product.js';
import { Store } from '../stores/models/Store.js';
import { recordAudit } from '../audit/audit.service.js';
import { StockBalance } from './models/StockBalance.js';
import { StockMovement } from './models/StockMovement.js';
import { nextAverageCost } from './costing.js';

const REVERSIBLE_MOVEMENT_TYPES = ['opening', 'adjustment_in', 'adjustment_out'];

export function serializeMovement(movement) {
  return {
    id: movement._id.toString(),
    storeId: movement.storeId.toString(),
    productId: movement.productId.toString(),
    movementType: movement.movementType,
    quantityDelta: movement.quantityDelta,
    unitCost: movement.unitCost,
    balanceAfter: movement.balanceAfter,
    sourceType: movement.sourceType,
    sourceId: movement.sourceId ? movement.sourceId.toString() : null,
    reversesMovementId: movement.reversesMovementId
      ? movement.reversesMovementId.toString()
      : null,
    occurredAt: movement.occurredAt.toISOString(),
    note: movement.note || ''
  };
}

export async function runInTransaction(handler) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await handler(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

/**
 * The single posting path. Every quantity change goes through this function:
 * it updates the balance and writes exactly one immutable movement per
 * product/store inside the caller's transaction.
 */
export async function postStockMovement({
  businessId,
  storeId,
  product,
  quantityDelta,
  unitCost,
  movementType,
  sourceType,
  sourceId = null,
  sourceLineId = null,
  idempotencyKey = null,
  reversesMovementId = null,
  performedBy,
  occurredAt = new Date(),
  note = '',
  session
}) {
  const filter = { businessId, storeId, productId: product._id };
  let balance = await StockBalance.findOne(filter).session(session);
  let movementUnitCost;

  if (!balance) {
    if (quantityDelta <= 0) {
      throw new BusinessRuleError(
        `Insufficient stock for ${product.sku}: no balance exists at this store.`,
        'INSUFFICIENT_STOCK',
        { productId: product._id.toString(), available: 0, requested: -quantityDelta }
      );
    }
    const [created] = await StockBalance.create(
      [
        {
          businessId,
          storeId,
          productId: product._id,
          quantityOnHand: quantityDelta,
          quantityReserved: 0,
          averageCost: unitCost,
          version: 1
        }
      ],
      { session }
    );
    balance = created;
    movementUnitCost = unitCost;
  } else {
    const nextQuantity = balance.quantityOnHand + quantityDelta;
    if (nextQuantity < 0) {
      throw new BusinessRuleError(
        `Insufficient stock for ${product.sku}: requested ${-quantityDelta}, available ${balance.quantityOnHand}.`,
        'INSUFFICIENT_STOCK',
        {
          productId: product._id.toString(),
          available: balance.quantityOnHand,
          requested: -quantityDelta
        }
      );
    }

    const updatedAverageCost =
      quantityDelta > 0
        ? nextAverageCost({
            quantityOnHand: balance.quantityOnHand,
            averageCost: balance.averageCost,
            incomingQty: quantityDelta,
            incomingUnitCost: unitCost
          })
        : balance.averageCost;

    const updated = await StockBalance.updateOne(
      {
        _id: balance._id,
        version: balance.version,
        quantityOnHand: balance.quantityOnHand
      },
      {
        $set: { quantityOnHand: nextQuantity, averageCost: updatedAverageCost },
        $inc: { version: 1 }
      },
      { session }
    );

    if (updated.modifiedCount !== 1) {
      throw new ConflictError(
        'This stock balance was updated by another request. Retry the operation.',
        'VERSION_CONFLICT'
      );
    }

    movementUnitCost = quantityDelta > 0 ? unitCost : balance.averageCost;
    balance.quantityOnHand = nextQuantity;
    balance.averageCost = updatedAverageCost;
    balance.version += 1;
  }

  const [movement] = await StockMovement.create(
    [
      {
        businessId,
        storeId,
        productId: product._id,
        movementType,
        quantityDelta,
        unitCost: movementUnitCost,
        balanceAfter: balance.quantityOnHand,
        sourceType,
        sourceId,
        sourceLineId,
        idempotencyKey,
        reversesMovementId,
        performedBy,
        occurredAt,
        note
      }
    ],
    { session }
  );

  return movement;
}

/**
 * Reverses a standalone movement by posting one compensating movement.
 * Document-backed movements (purchase receipts, transfers, counts) are never
 * reversed directly so the document totals cannot drift from the ledger.
 */
export async function reverseStockMovement({ auth, movementId, note = '', idempotencyKey }) {
  const businessId = auth.business._id;

  return runInTransaction(async (session) => {
    const movement = await StockMovement.findOne(
      withStoreFieldScope(auth.membership, { _id: movementId, businessId })
    ).session(session);
    if (!movement) throw new NotFoundError('Stock movement not found.');

    if (!REVERSIBLE_MOVEMENT_TYPES.includes(movement.movementType)) {
      throw new BusinessRuleError(
        'Only standalone opening or adjustment movements can be reversed. Corrections for document-backed movements must go through their document.',
        'MOVEMENT_NOT_REVERSIBLE',
        { movementType: movement.movementType, sourceType: movement.sourceType }
      );
    }

    const alreadyReversed = await StockMovement.findOne({
      businessId,
      reversesMovementId: movement._id
    })
      .session(session)
      .lean();
    if (alreadyReversed) {
      throw new ConflictError('This movement has already been reversed.', 'MOVEMENT_ALREADY_REVERSED', {
        reversalMovementId: alreadyReversed._id.toString()
      });
    }

    const product = await Product.findOne({ _id: movement.productId, businessId }).session(session);
    if (!product) throw new NotFoundError('The product for this movement no longer exists.');

    const quantityDelta = -movement.quantityDelta;
    const movementType = quantityDelta > 0 ? 'adjustment_in' : 'adjustment_out';

    let reversal;
    try {
      reversal = await postStockMovement({
        businessId,
        storeId: movement.storeId,
        product,
        quantityDelta,
        unitCost: movement.unitCost,
        movementType,
        sourceType: 'movement_reversal',
        sourceId: movement._id,
        sourceLineId: movement._id.toString(),
        idempotencyKey,
        reversesMovementId: movement._id,
        performedBy: auth.user._id,
        note,
        session
      });
    } catch (error) {
      if (error?.code === 11000) {
        throw new ConflictError(
          'This movement has already been reversed.',
          'MOVEMENT_ALREADY_REVERSED'
        );
      }
      throw error;
    }

    await recordAudit(
      {
        businessId,
        storeId: movement.storeId,
        actorUserId: auth.user._id,
        action: 'inventory.movement_reversed',
        entityType: 'StockMovement',
        entityId: movement._id,
        summary: `Reversed ${movement.movementType} movement; posted ${movementType} of ${quantityDelta}.`,
        before: { movementType: movement.movementType, quantityDelta: movement.quantityDelta },
        after: { movementId: reversal._id.toString(), quantityDelta }
      },
      session
    );

    return reversal;
  });
}

/**
 * Opening stock: allowed once per {storeId, productId}, only while no balance or
 * movement exists yet for that pair.
 */
export async function createOpeningBalances({ auth, storeId, items, note = '', idempotencyKey }) {
  const businessId = auth.business._id;

  const store = await Store.findOne(
    withStoreScope(auth.membership, { _id: storeId, businessId, isActive: true })
  ).lean();
  if (!store) throw new NotFoundError('Store not found in this business.');

  const productIds = items.map((item) => item.productId);
  const products = await Product.find({
    _id: { $in: productIds },
    businessId,
    isActive: true
  }).lean();
  const productsById = new Map(products.map((product) => [product._id.toString(), product]));

  if (products.length !== productIds.length) {
    throw new NotFoundError('One or more products were not found in this business.');
  }

  for (const item of items) {
    const product = productsById.get(item.productId);
    if (!hasValidScale(item.quantity, product.unitOfMeasure)) {
      throw new BusinessRuleError(
        `Quantity for ${product.sku} must respect ${product.unitOfMeasure} precision.`,
        'PRECISION_ERROR',
        { productId: item.productId, unitOfMeasure: product.unitOfMeasure, quantity: item.quantity }
      );
    }
    if (item.unitCostMinor !== undefined && !isIntegerMinorUnits(item.unitCostMinor)) {
      throw new BusinessRuleError(
        'unitCostMinor must be a non-negative integer in minor units.',
        'PRECISION_ERROR',
        { productId: item.productId }
      );
    }
  }

  return runInTransaction(async (session) => {
    const existingBalance = await StockBalance.findOne({
      businessId,
      storeId,
      productId: { $in: productIds }
    })
      .session(session)
      .lean();
    const existingMovement = existingBalance
      ? null
      : await StockMovement.findOne({
          businessId,
          storeId,
          productId: { $in: productIds }
        })
          .session(session)
          .lean();

    if (existingBalance || existingMovement) {
      throw new ConflictError(
        'Opening stock already exists for one or more products at this store.',
        'OPENING_BALANCE_EXISTS'
      );
    }

    const movements = [];
    for (const item of items) {
      const product = productsById.get(item.productId);
      const movement = await postStockMovement({
        businessId,
        storeId,
        product,
        quantityDelta: item.quantity,
        unitCost: item.unitCostMinor ?? product.baseCost,
        movementType: 'opening',
        sourceType: 'opening_balance',
        idempotencyKey,
        performedBy: auth.user._id,
        note,
        session
      });
      movements.push(movement);
    }
    return { store, movements };
  });
}
