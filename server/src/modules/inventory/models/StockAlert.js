import mongoose from 'mongoose';

export const STOCK_ALERT_STATES = ['open', 'resolved'];

/**
 * Persisted low-stock alert. The unique partial index keeps at most one open
 * alert per business/store/product while allowing resolved history.
 */
const stockAlertSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    state: { type: String, enum: STOCK_ALERT_STATES, required: true, default: 'open' },
    availableQtyAtOpen: { type: Number, required: true, min: 0 },
    reorderLevel: { type: Number, required: true, min: 0 },
    openedAt: { type: Date, required: true, default: () => new Date() },
    resolvedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

stockAlertSchema.index({ businessId: 1, state: 1, createdAt: -1 });
stockAlertSchema.index(
  { businessId: 1, storeId: 1, productId: 1 },
  { unique: true, partialFilterExpression: { state: 'open' } }
);

export const StockAlert =
  mongoose.models.StockAlert || mongoose.model('StockAlert', stockAlertSchema);

export function toObjectId(value) {
  return value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(value);
}
