import mongoose from 'mongoose';
import { UNIT_OF_MEASURE_OPTIONS } from '../../../shared/utils/quantity.js';

export const ADJUSTMENT_REASONS = ['damage', 'loss', 'found', 'correction', 'other'];

export const ADJUSTMENT_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'rejected',
  'posted',
  'cancelled'
];

const itemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    productName: { type: String, required: true, trim: true, maxlength: 150 },
    productSku: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    unitOfMeasure: { type: String, enum: UNIT_OF_MEASURE_OPTIONS, required: true },
    quantityDelta: {
      type: Number,
      required: true,
      validate: {
        validator: (value) => Number.isFinite(value) && value !== 0,
        message: 'quantityDelta must be a non-zero number.'
      }
    },
    unitCost: {
      type: Number,
      default: null,
      validate: {
        validator: (value) => value === null || (Number.isSafeInteger(value) && value >= 0),
        message: 'unitCost must be a non-negative integer in minor units.'
      }
    },
    note: { type: String, trim: true, default: '', maxlength: 300 }
  },
  { _id: true }
);

const stockAdjustmentSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    adjustmentNumber: { type: String, required: true, trim: true, maxlength: 40 },
    status: { type: String, enum: ADJUSTMENT_STATUSES, required: true, default: 'draft' },
    reasonCode: { type: String, enum: ADJUSTMENT_REASONS, required: true },
    items: {
      type: [itemSchema],
      required: true,
      validate: { validator: (items) => items.length > 0, message: 'An adjustment needs at least one line.' }
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    submittedAt: { type: Date, default: null },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    approvedAt: { type: Date, default: null },
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectedAt: { type: Date, default: null },
    rejectionReason: { type: String, trim: true, default: '', maxlength: 500 },
    postedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    postedAt: { type: Date, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelledAt: { type: Date, default: null }
  },
  { timestamps: true }
);

stockAdjustmentSchema.index({ businessId: 1, adjustmentNumber: 1 }, { unique: true });
stockAdjustmentSchema.index({ businessId: 1, storeId: 1, status: 1, createdAt: -1 });

export const StockAdjustment =
  mongoose.models.StockAdjustment || mongoose.model('StockAdjustment', stockAdjustmentSchema);
