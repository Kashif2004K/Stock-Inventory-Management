import { AuditLog } from './models/AuditLog.js';

/**
 * Writes one audit entry inside the caller's transaction so a workflow and its
 * audit trail commit (or abort) together.
 */
export async function recordAudit(
  { businessId, storeId = null, actorUserId, action, entityType, entityId, summary = '', before = null, after = null, requestId = null },
  session
) {
  const [entry] = await AuditLog.create(
    [
      {
        businessId,
        storeId,
        actorUserId,
        action,
        entityType,
        entityId,
        summary,
        before,
        after,
        requestId
      }
    ],
    session ? { session } : {}
  );
  return entry;
}
