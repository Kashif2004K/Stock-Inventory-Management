import mongoose from 'mongoose';

/**
 * Atomic per-business document number generator (PO, receipt, transfer, ...).
 * Keep one row per sequence so numbers are contiguous and never reused.
 */
const counterSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
    sequenceName: { type: String, required: true, trim: true, maxlength: 60 },
    seq: { type: Number, required: true, default: 0, min: 0 }
  },
  { timestamps: true }
);

counterSchema.index({ businessId: 1, sequenceName: 1 }, { unique: true });

export const Counter = mongoose.models.Counter || mongoose.model('Counter', counterSchema);
