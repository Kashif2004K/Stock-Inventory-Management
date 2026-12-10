import mongoose from 'mongoose';

const supplierSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true, index: true },
    name: { type: String, required: true, trim: true, maxlength: 150 },
    contactName: { type: String, trim: true, default: '', maxlength: 120 },
    phone: { type: String, trim: true, default: '', maxlength: 40 },
    email: { type: String, trim: true, lowercase: true, default: '', maxlength: 254 },
    address: { type: String, trim: true, default: '', maxlength: 500 },
    notes: { type: String, trim: true, default: '', maxlength: 1000 },
    isActive: { type: Boolean, default: true, required: true }
  },
  { timestamps: true }
);

supplierSchema.index({ businessId: 1, name: 1 });

export const Supplier = mongoose.models.Supplier || mongoose.model('Supplier', supplierSchema);
