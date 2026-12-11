import mongoose from 'mongoose';
import { UNIT_OF_MEASURE_OPTIONS } from '../../../shared/utils/quantity.js';

export const TRANSFER_STATUSES = [
  'draft',
  'requested',
  'approved',
  'rejected',
  'dispatched',
  'partially_received',
  'received',
  'cancelled'
];

const itemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    productName: { type: String, required: true, trim: true, maxlength: 150 },
    productSku: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    unitOfMeasure: { type: String, enum: UNIT_OF_MEASURE_OPTIONS, required: true },
    requestedQty: {
      type: Number,
      required: true,
      validate: {
        validator: (value) => Number.isFinite(value) && value > 0,
        message: 'requestedQty must be positive.'
      }
    },
    dispatchedQty: { type: Number, default: 0, min: 0 },
    receivedQty: { type: Number, default: 0, min: 0 },
    discrepancyQty: { type: Number, default: 0, min: 0 },
    discrepancyReason: { type: String, trim: true, default: '', maxlength: 500 },
    unitCost: {
      type: Number,
      default: null,
      validate: {
        validator: (value) => value === null || (Number.isSafeInteger(value) && value >= 0),
        message: 'unitCost must be a non-negative integer in minor units.'
      }
    }
  },
  { _id: true }
);

const stockTransferSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
    fromStoreId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    toStoreId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    fromStoreName: { type: String, required: true, trim: true, maxlength: 120 },
    toStoreName: { type: String, required: true, trim: true, maxlength: 120 },
    transferNumber: { type: String, required: true, trim: true, maxlength: 40 },
    status: { type: String, enum: TRANSFER_STATUSES, required: true, default: 'draft' },
    version: { type: Number, default: 0, min: 0 },
    items: {
      type: [itemSchema],
      required: true,
      validate: { validator: (items) => items.length > 0, message: 'A transfer needs at least one line.' }
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    requestedAt: { type: Date, default: null },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    approvedAt: { type: Date, default: null },
    rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectedAt: { type: Date, default: null },
    rejectionReason: { type: String, trim: true, default: '', maxlength: 500 },
    dispatchedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    dispatchedAt: { type: Date, default: null },
    receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    receivedAt: { type: Date, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelledAt: { type: Date, default: null }
  },
  { timestamps: true }
);

stockTransferSchema.index({ businessId: 1, transferNumber: 1 }, { unique: true });
stockTransferSchema.index({ businessId: 1, fromStoreId: 1, status: 1, createdAt: -1 });
stockTransferSchema.index({ businessId: 1, toStoreId: 1, status: 1, createdAt: -1 });

export const StockTransfer =
  mongoose.models.StockTransfer || mongoose.model('StockTransfer', stockTransferSchema);
