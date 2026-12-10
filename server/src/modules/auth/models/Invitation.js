import mongoose from 'mongoose';

const invitationSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true, index: true },
    email: { type: String, required: true, trim: true, lowercase: true, index: true },
    role: {
      type: String,
      enum: ['admin', 'manager', 'clerk', 'viewer'],
      required: true
    },
    storeIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Store' }],
    tokenHash: { type: String, required: true, unique: true, select: false },
    invitedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    status: { type: String, enum: ['pending', 'accepted', 'revoked'], default: 'pending', required: true },
    expiresAt: { type: Date, required: true },
    acceptedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

invitationSchema.index(
  { businessId: 1, email: 1 },
  { unique: true, partialFilterExpression: { status: 'pending' } }
);
invitationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Invitation =
  mongoose.models.Invitation || mongoose.model('Invitation', invitationSchema);
