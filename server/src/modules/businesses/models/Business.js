import mongoose from 'mongoose';

const businessSettingsSchema = new mongoose.Schema(
  {
    adjustmentApprovalThresholdMinor: { type: Number, min: 0, default: 0 },
    sensitiveAdjustmentReasons: {
      type: [{ type: String, enum: ['damage', 'loss', 'found', 'correction', 'other'] }],
      default: ['damage', 'loss']
    },
    allowPublicRegistration: { type: Boolean, default: true }
  },
  { _id: false }
);

const businessSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    slug: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      unique: true,
      match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/
    },
    ownerUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    currency: { type: String, required: true, uppercase: true, match: /^[A-Z]{3}$/ },
    timezone: { type: String, required: true, default: 'UTC' },
    status: { type: String, enum: ['active', 'suspended'], default: 'active', required: true },
    settings: { type: businessSettingsSchema, default: () => ({}) }
  },
  { timestamps: true }
);

export const Business = mongoose.models.Business || mongoose.model('Business', businessSchema);
