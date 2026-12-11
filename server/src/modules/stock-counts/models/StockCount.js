import mongoose from 'mongoose';
import { UNIT_OF_MEASURE_OPTIONS } from '../../../shared/utils/quantity.js';

export const STOCK_COUNT_STATUSES = [
  'draft',
  'counting',
  'submitted',
  'approved',
  'posted',
  'cancelled'
];

const itemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    productName: { type: String, required: true, trim: true, maxlength: 150 },
    productSku: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    unitOfMeasure: { type: String, enum: UNIT_OF_MEASURE_OPTIONS, required: true },
    systemQtyAtStart: { type: Number, default: null, min: 0 },
    countedQty: { type: Number, default: null, min: 0 },
    variance: { type: Number, default: null },
    interveningMovementQty: { type: Number, default: 0 }
  },
  { _id: true }
);

const stockCountSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    countNumber: { type: String, required: true, trim: true, maxlength: 40 },
    status: { type: String, enum: STOCK_COUNT_STATUSES, required: true, default: 'draft' },
    items: {
      type: [itemSchema],
      required: true,
      validate: { validator: (items) => items.length > 0, message: 'A stock count needs at least one line.' }
    },
    interveningMovementsDetected: { type: Boolean, default: false },
    reconciliationNote: { type: String, trim: true, default: '', maxlength: 1000 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    startedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    startedAt: { type: Date, default: null },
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

stockCountSchema.index({ businessId: 1, countNumber: 1 }, { unique: true });
stockCountSchema.index({ businessId: 1, storeId: 1, status: 1, createdAt: -1 });

export const StockCount = mongoose.models.StockCount || mongoose.model('StockCount', stockCountSchema);
