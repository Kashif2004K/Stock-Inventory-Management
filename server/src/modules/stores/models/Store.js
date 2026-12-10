import mongoose from 'mongoose';

const storeSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    code: { type: String, required: true, trim: true, uppercase: true, maxlength: 32 },
    address: { type: String, trim: true, maxlength: 500, default: '' },
    phone: { type: String, trim: true, maxlength: 40, default: '' },
    isActive: { type: Boolean, default: true, required: true }
  },
  { timestamps: true }
);

storeSchema.index({ businessId: 1, code: 1 }, { unique: true });

export const Store = mongoose.models.Store || mongoose.model('Store', storeSchema);
