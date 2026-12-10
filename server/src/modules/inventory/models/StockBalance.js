import mongoose from 'mongoose';

const stockBalanceSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true, index: true },
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true, index: true },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
    quantityOnHand: { type: Number, required: true, min: 0, default: 0 },
    quantityReserved: { type: Number, required: true, min: 0, default: 0 },
    averageCost: { type: Number, required: true, min: 0, default: 0 },
    version: { type: Number, required: true, default: 0, min: 0 }
  },
  { timestamps: true }
);

stockBalanceSchema.index({ businessId: 1, storeId: 1, productId: 1 }, { unique: true });

stockBalanceSchema.path('averageCost').validate(
  (value) => Number.isSafeInteger(value) && value >= 0,
  'averageCost must be a non-negative integer in minor units.'
);

stockBalanceSchema.pre('validate', function validateReserved() {
  if (this.quantityReserved > this.quantityOnHand) {
    throw new Error('quantityReserved cannot exceed quantityOnHand.');
  }
});

export const StockBalance =
  mongoose.models.StockBalance || mongoose.model('StockBalance', stockBalanceSchema);
