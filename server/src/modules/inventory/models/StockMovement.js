import mongoose from 'mongoose';

const MOVEMENT_TYPES = [
  'opening',
  'purchase_receipt',
  'sale',
  'customer_return',
  'supplier_return',
  'transfer_out',
  'transfer_in',
  'adjustment_in',
  'adjustment_out',
  'count_variance'
];

const SOURCE_TYPES = [
  'opening_balance',
  'purchase_order',
  'transfer',
  'adjustment',
  'stock_count',
  'movement_reversal'
];

const stockMovementSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    movementType: { type: String, enum: MOVEMENT_TYPES, required: true },
    quantityDelta: {
      type: Number,
      required: true,
      validate: {
        validator: (value) => typeof value === 'number' && Number.isFinite(value) && value !== 0,
        message: 'quantityDelta must be a non-zero number.'
      }
    },
    unitCost: { type: Number, required: true, min: 0 },
    balanceAfter: { type: Number, required: true, min: 0 },
    sourceType: { type: String, enum: SOURCE_TYPES, required: true },
    sourceId: { type: mongoose.Schema.Types.ObjectId, default: null },
    sourceLineId: { type: String, default: null },
    idempotencyKey: { type: String, default: null },
    reversesMovementId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockMovement', default: null },
    performedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    occurredAt: { type: Date, required: true, default: () => new Date() },
    note: { type: String, trim: true, default: '', maxlength: 500 }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

stockMovementSchema.index({ businessId: 1, storeId: 1, productId: 1, occurredAt: -1 });
stockMovementSchema.index(
  { businessId: 1, idempotencyKey: 1, storeId: 1, productId: 1, movementType: 1, sourceLineId: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);
stockMovementSchema.index(
  { businessId: 1, reversesMovementId: 1 },
  { unique: true, partialFilterExpression: { reversesMovementId: { $type: 'objectId' } } }
);

const IMMUTABLE = 'Stock movements are append-only and cannot be modified or deleted.';

stockMovementSchema.pre('save', function blockResave() {
  if (!this.isNew) throw new Error(IMMUTABLE);
});

for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete'
]) {
  stockMovementSchema.pre(operation, function blockMutation() {
    throw new Error(IMMUTABLE);
  });
}

export const StockMovement =
  mongoose.models.StockMovement || mongoose.model('StockMovement', stockMovementSchema);

export { MOVEMENT_TYPES, SOURCE_TYPES };
