import { ForbiddenError } from '../errors/AppError.js';

const PERMISSIONS = {
  viewBusiness: ['owner', 'admin', 'manager', 'clerk', 'viewer'],
  manageBusiness: ['owner', 'admin'],
  viewUsers: ['owner', 'admin', 'manager'],
  manageUsers: ['owner', 'admin'],
  limitedManageUsers: ['owner', 'admin', 'manager'],
  inviteUsers: ['owner', 'admin', 'manager'],
  viewStores: ['owner', 'admin', 'manager', 'clerk', 'viewer']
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

export function getStoreScope(membership) {
  if (membership.role === 'owner' || membership.role === 'admin') return {};
  return { _id: { $in: membership.storeIds } };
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
