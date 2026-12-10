import mongoose from 'mongoose';

const membershipSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    role: {
      type: String,
      enum: ['owner', 'admin', 'manager', 'clerk', 'viewer'],
      required: true
    },
    storeIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Store' }],
    status: { type: String, enum: ['active', 'invited', 'disabled'], default: 'active', required: true },
    invitedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
  },
  { timestamps: true }
);

membershipSchema.index({ businessId: 1, userId: 1 }, { unique: true });

export const Membership =
  mongoose.models.Membership || mongoose.model('Membership', membershipSchema);
