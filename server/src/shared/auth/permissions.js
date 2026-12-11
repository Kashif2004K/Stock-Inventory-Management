import { ForbiddenError } from '../errors/AppError.js';

const PERMISSIONS = {
  viewBusiness: ['owner', 'admin', 'manager', 'clerk', 'viewer'],
  manageBusiness: ['owner', 'admin'],
  viewUsers: ['owner', 'admin', 'manager'],
  manageUsers: ['owner', 'admin'],
  limitedManageUsers: ['owner', 'admin', 'manager'],
  inviteUsers: ['owner', 'admin', 'manager'],
  viewStores: ['owner', 'admin', 'manager', 'clerk', 'viewer'],
  manageStores: ['owner', 'admin'],
  viewCatalog: ['owner', 'admin', 'manager', 'clerk', 'viewer'],
  manageCatalog: ['owner', 'admin', 'manager'],
  viewInventory: ['owner', 'admin', 'manager', 'clerk', 'viewer'],
  postOpeningBalance: ['owner', 'admin', 'manager'],
  viewPurchasing: ['owner', 'admin', 'manager', 'clerk', 'viewer'],
  createPurchaseOrder: ['owner', 'admin', 'manager', 'clerk'],
  receivePurchase: ['owner', 'admin', 'manager', 'clerk'],
  createAdjustment: ['owner', 'admin', 'manager', 'clerk'],
  approveAdjustment: ['owner', 'admin', 'manager'],
  createStockCount: ['owner', 'admin', 'manager', 'clerk'],
  approveStockCount: ['owner', 'admin', 'manager'],
  createTransfer: ['owner', 'admin', 'manager', 'clerk'],
  approveTransfer: ['owner', 'admin', 'manager'],
  executeTransfer: ['owner', 'admin', 'manager', 'clerk'],
  reverseMovement: ['owner', 'admin', 'manager'],
  viewFinancialReports: ['owner', 'admin', 'manager', 'viewer'],
  viewAuditLog: ['owner', 'admin', 'manager', 'viewer']
};

export function hasPermission(role, permission) {
  return PERMISSIONS[permission]?.includes(role) ?? false;
}

export function requirePermission(permission) {
  return (req, _res, next) => {
    if (!req.auth || !hasPermission(req.auth.membership.role, permission)) {
      return next(new ForbiddenError());
    }
    return next();
  };
}

export function canReadSuspendedBusiness(membership) {
  return membership.role === 'owner' || membership.role === 'admin';
}

export function canAccessStore(membership, storeId) {
  if (membership.role === 'owner' || membership.role === 'admin') return true;
  return membership.storeIds.some((id) => id.toString() === storeId.toString());
}

/**
 * Merges store-level scope into a query filter without ever overwriting a caller's
 * `_id` condition. Owner/admin implicitly see every store in the business.
 * Use this (not a raw `{ _id: { $in } }` spread) so single-document lookups cannot
 * silently widen to "any store in scope".
 */
export function withStoreScope(membership, filter = {}) {
  return withStoreFieldScope(membership, filter, '_id');
}

/**
 * Same as `withStoreScope`, for collections that reference a store through a
 * different field (`storeId`, `fromStoreId`, `toStoreId`). Comparing a document's
 * own `_id` against store ids silently returns nothing.
 */
export function withStoreFieldScope(membership, filter = {}, field = 'storeId') {
  if (membership.role === 'owner' || membership.role === 'admin') return filter;
  const scope = { [field]: { $in: membership.storeIds } };
  return Object.keys(filter).length === 0 ? scope : { $and: [filter, scope] };
}

/**
 * Transfers reference two stores. Reads are visible when either the source or
 * destination store is in scope; action-specific checks use `withStoreFieldScope`
 * with `fromStoreId`/`toStoreId` so approvals and receipts stay one-sided.
 */
export function withTransferScope(membership, filter = {}) {
  if (membership.role === 'owner' || membership.role === 'admin') return filter;
  const scope = {
    $or: [
      { fromStoreId: { $in: membership.storeIds } },
      { toStoreId: { $in: membership.storeIds } }
    ]
  };
  return Object.keys(filter).length === 0 ? scope : { $and: [filter, scope] };
}

export function canInviteRole(actorMembership, targetRole, storeIds) {
  const { role, storeIds: assignedStoreIds } = actorMembership;
  if (targetRole === 'owner') return false;

  const isPrivileged = role === 'owner' || role === 'admin';
  const isManagerInvitation =
    role === 'manager' && (targetRole === 'clerk' || targetRole === 'viewer');
  if (!isPrivileged && !isManagerInvitation) return false;

  if (targetRole === 'admin') return isPrivileged && storeIds.length === 0;
  if (storeIds.length === 0) return false;
  if (isPrivileged) return true;

  return storeIds.every((storeId) =>
    assignedStoreIds.some((assignedId) => assignedId.toString() === storeId.toString())
  );
}

export function canManageMembership(actor, target, action, requestedStoreIds = []) {
  if (actor.role === 'owner' || actor.role === 'admin') {
    return target.role !== 'owner' && actor.userId.toString() !== target.userId.toString();
  }

  if (
    actor.role !== 'manager' ||
    (target.role !== 'clerk' && target.role !== 'viewer') ||
    !target.storeIds.every((targetStoreId) =>
      actor.storeIds.some((storeId) => storeId.toString() === targetStoreId.toString())
    )
  ) {
    return false;
  }

  if (action === 'role') return false;
  if (action === 'stores') {
    return requestedStoreIds.every((storeId) =>
      actor.storeIds.some((assignedId) => assignedId.toString() === storeId.toString())
    );
  }
  return action === 'status';
}

export function canViewMembership(actor, target) {
  if (actor.role === 'owner' || actor.role === 'admin') return true;
  return (
    actor.role === 'manager' &&
    (target.role === 'clerk' || target.role === 'viewer') &&
    target.storeIds.some((targetStoreId) =>
      actor.storeIds.some((storeId) => storeId.toString() === targetStoreId.toString())
    )
  );
}
