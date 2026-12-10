import mongoose from 'mongoose';

/**
 * Append-only business audit trail. Read APIs arrive with the reporting
 * milestone; documents are recorded here as soon as a workflow needs them.
 */
const auditLogSchema = new mongoose.Schema(
  {
    businessId: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
    storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', default: null },
    actorUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    action: { type: String, required: true, trim: true, maxlength: 80 },
    entityType: { type: String, required: true, trim: true, maxlength: 60 },
    entityId: { type: mongoose.Schema.Types.ObjectId, required: true },
    summary: { type: String, trim: true, default: '', maxlength: 500 },
    before: { type: mongoose.Schema.Types.Mixed, default: null },
    after: { type: mongoose.Schema.Types.Mixed, default: null },
    requestId: { type: String, trim: true, default: null, maxlength: 100 }
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

auditLogSchema.index({ businessId: 1, createdAt: -1 });
auditLogSchema.index({ businessId: 1, entityType: 1, entityId: 1, createdAt: -1 });

const IMMUTABLE = 'Audit log entries are append-only.';

auditLogSchema.pre('save', function blockResave() {
  if (!this.isNew) throw new Error(IMMUTABLE);
});

for (const operation of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete'
]) {
  auditLogSchema.pre(operation, function blockMutation() {
    throw new Error(IMMUTABLE);
  });
}

export const AuditLog = mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);
