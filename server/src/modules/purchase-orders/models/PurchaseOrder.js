import mongoose from 'mongoose';
import { UNIT_OF_MEASURE_OPTIONS } from '../../../shared/utils/quantity.js';

export const PURCHASE_ORDER_STATUSES = [
  'draft',
  'submitted',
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
    orderedQty: {
      type: Number,
      required: true,
      validate: { validator: (value) => Number.isFinite(value) && value > 0, message: 'orderedQty must be positive.' }
    },
    receivedQty: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: { validator: (value) => Number.isFinite(value) && value >= 0, message: 'receivedQty must be non-negative.' }
    },
    unitCost: {
      type: Number,
      required: true,
      validate: { validator: Number.isSafeInteger, message: 'unitCost must be an integer in minor units.' },
      min: 0
    },
    lineTotal: {
      type: Number,
      required: true,
      validate: { validator: Number.isSafeInteger, message: 'lineTotal must be an integer in minor units.' },
      min: 0
    }
  },
  { _id: true }
);

const receiptItemSchema = new mongoose.Schema(
  {
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
    receivedQty: { type: Number, required: true, min: 0 },
    unitCost: { type: Number, required: true, min: 0 }
  },
  { _id: false }
);

const receiptSchema = new mongoose.Schema(
  {
    receiptNumber: { type: String, required: true, trim: true, maxlength: 40 },
    idempotencyKey: { type: String, required: true, trim: true, maxlength: 200 },
    receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    receivedAt: { type: Date, required: true },
    note: { type: String, trim: true, default: '', maxlength: 500 },
    items: { type: [receiptItemSchema], required: true }
  },
  { _id: true }
);

const purchaseOrderSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', required: true },
    supplierId: { type: mongoose.Schema.Types.ObjectId, ref: 'Supplier', required: true },
    supplierName: { type: String, required: true, trim: true, maxlength: 150 },
    orderNumber: { type: String, required: true, trim: true, maxlength: 40 },
    status: { type: String, enum: PURCHASE_ORDER_STATUSES, required: true, default: 'draft' },
    items: {
      type: [itemSchema],
      required: true,
      validate: { validator: (items) => items.length > 0, message: 'A purchase order needs at least one line.' }
    },
    receipts: { type: [receiptSchema], default: [] },
    subtotal: { type: Number, required: true, default: 0, min: 0 },
    taxTotal: { type: Number, required: true, default: 0, min: 0 },
    discountTotal: { type: Number, required: true, default: 0, min: 0 },
    grandTotal: { type: Number, required: true, default: 0, min: 0 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    submittedAt: { type: Date, default: null },
    receivedAt: { type: Date, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    cancelledAt: { type: Date, default: null }
  },
  { timestamps: true }
);

purchaseOrderSchema.index({ businessId: 1, orderNumber: 1 }, { unique: true });
purchaseOrderSchema.index({ businessId: 1, storeId: 1, status: 1, createdAt: -1 });
purchaseOrderSchema.index({ businessId: 1, supplierId: 1, createdAt: -1 });

for (const field of ['subtotal', 'taxTotal', 'discountTotal', 'grandTotal']) {
  purchaseOrderSchema.path(field).validate(
    (value) => Number.isSafeInteger(value) && value >= 0,
    `${field} must be a non-negative integer in minor units.`
  );
}

purchaseOrderSchema.pre('validate', function validateReceiptTotals() {
  for (const item of this.items) {
    if (item.receivedQty > item.orderedQty + 1e-9) {
      throw new Error(`receivedQty cannot exceed orderedQty for ${item.productSku}.`);
    }
  }
});

export const PurchaseOrder =
  mongoose.models.PurchaseOrder || mongoose.model('PurchaseOrder', purchaseOrderSchema);
