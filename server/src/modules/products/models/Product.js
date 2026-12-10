import mongoose from 'mongoose';
import { hasValidScale, UNIT_OF_MEASURE_OPTIONS } from '../../../shared/utils/quantity.js';

const productSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 150 },
    sku: { type: String, required: true, trim: true, uppercase: true, maxlength: 60 },
    barcode: { type: String, trim: true, default: '', maxlength: 64 },
    description: { type: String, trim: true, default: '', maxlength: 1000 },
    categoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Category', default: null },
    unitOfMeasure: {
      type: String,
      enum: UNIT_OF_MEASURE_OPTIONS,
      required: true,
      default: 'piece'
    },
    baseCost: { type: Number, required: true, min: 0, default: 0 },
    sellingPrice: { type: Number, required: true, min: 0, default: 0 },
    reorderLevel: { type: Number, required: true, min: 0, default: 0 },
    trackExpiry: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true, required: true },
    imageUrl: { type: String, trim: true, default: '' }
  },
  { timestamps: true }
);

// Deactivated SKUs stay reserved, so this index is not partial.
productSchema.index({ businessId: 1, sku: 1 }, { unique: true });
productSchema.index(
  { businessId: 1, barcode: 1 },
  { unique: true, partialFilterExpression: { barcode: { $type: 'string', $gt: '' } } }
);

productSchema.pre('validate', function validatePrecision() {
  if (!hasValidScale(this.reorderLevel, this.unitOfMeasure)) {
    throw new Error(`reorderLevel must respect ${this.unitOfMeasure} precision.`);
  }
});

for (const field of ['baseCost', 'sellingPrice']) {
  productSchema.path(field).validate(
    (value) => Number.isSafeInteger(value) && value >= 0,
    `${field} must be a non-negative integer in minor units.`
  );
}

export const Product = mongoose.models.Product || mongoose.model('Product', productSchema);