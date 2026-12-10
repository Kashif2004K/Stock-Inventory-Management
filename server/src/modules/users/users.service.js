import { Business } from '../businesses/models/Business.js';
import { Invitation } from '../auth/models/Invitation.js';
import { createInvitation } from '../auth/auth.service.js';
import { Membership } from './models/Membership.js';
import { Store } from '../stores/models/Store.js';
import { User } from './models/User.js';
import {
  canInviteRole,
  canManageMembership,
  canViewMembership
} from '../../shared/auth/permissions.js';
import {
  ForbiddenError,
  NotFoundError,
  ValidationError
} from '../../shared/errors/AppError.js';

async function validateActiveStores(businessId, storeIds) {
  const uniqueIds = [...new Set(storeIds.map((id) => id.toString()))];
  if (uniqueIds.length !== storeIds.length) {
    throw new ValidationError('Store assignments must not contain duplicates.');
  }
  const stores = await Store.find({
    _id: { $in: storeIds },
    businessId,
    isActive: true
  })
    .select('_id')
    .lean();
  if (stores.length !== storeIds.length) {
    throw new NotFoundError('One or more stores were not found in this business.');
  }
}

export async function listUsers(actor) {
  const memberships = await Membership.find({ businessId: actor.business._id }).lean();
  const visibleMemberships = memberships.filter((membership) => canViewMembership(actor.membership, membership));
  const users = await User.find({ _id: { $in: visibleMemberships.map((membership) => membership.userId) } })
    .select('name email isActive')
    .lean();
  const usersById = new Map(users.map((user) => [user._id.toString(), user]));

  const visibleUsers = visibleMemberships.flatMap((membership) => {
    const user = usersById.get(membership.userId.toString());
    if (!user) return [];
    return [{
      id: user._id.toString(),
      name: user.name,
      email: user.email,
      isActive: user.isActive,
      role: membership.role,
      storeIds: membership.storeIds.map((id) => id.toString()),
      status: membership.status
    }];
  });

  const invitations = await Invitation.find({
    businessId: actor.business._id,
    status: 'pending',
    expiresAt: { $gt: new Date() }
  }).lean();
  const visibleInvitations = invitations
    .filter((invitation) =>
      canViewMembership(actor.membership, {
        role: invitation.role,
        storeIds: invitation.storeIds
      })
    )
    .map((invitation) => ({
      id: invitation._id.toString(),
      email: invitation.email,
      role: invitation.role,
      storeIds: invitation.storeIds.map((id) => id.toString()),
      status: invitation.status,
      expiresAt: invitation.expiresAt.toISOString()
    }));

  return { users: visibleUsers, invitations: visibleInvitations };
}

export async function inviteUser(actor, input) {
  if (!canInviteRole(actor.membership, input.role, input.storeIds)) {
    throw new ForbiddenError('You cannot invite that role or assign those stores.');
  }
  await validateActiveStores(actor.business._id, input.storeIds);

  return createInvitation(actor, input);
}

async function findTargetMembership(actor, userId) {
  const target = await Membership.findOne({
    businessId: actor.business._id,
    userId
  });
  if (!target) throw new NotFoundError();
  return target;
}

export async function changeMemberRole(actor, userId, role, requestedStoreIds) {
  const target = await findTargetMembership(actor, userId);
  const storeIds = requestedStoreIds ?? target.storeIds;
  if (!canManageMembership(actor.membership, target, 'role', storeIds)) {
    throw new ForbiddenError();
  }
  if (role === 'owner') {
    throw new ForbiddenError('Owner role changes are not supported.');
  }
  if (role === 'admin') {
    if (storeIds.length > 0) {
      throw new ValidationError('Administrators have implicit access to all stores.');
    }
  } else {
    if (storeIds.length === 0) {
      throw new ValidationError('This role must be assigned to at least one store.');
    }
    await validateActiveStores(actor.business._id, storeIds);
  }

  target.role = role;
  target.storeIds = role === 'admin' ? [] : storeIds;
  await target.save();
  return target;
}

export async function changeMemberStores(actor, userId, storeIds) {
  const target = await findTargetMembership(actor, userId);
  if (!canManageMembership(actor.membership, target, 'stores', storeIds)) {
    throw new ForbiddenError();
  }
  if (target.role === 'admin') {
    throw new ValidationError('Administrators have implicit access to all stores.');
  }
  if (storeIds.length === 0) {
    throw new ValidationError('This role must be assigned to at least one store.');
  }
  await validateActiveStores(actor.business._id, storeIds);
  target.storeIds = storeIds;
  await target.save();
  return target;
}

export async function changeMemberStatus(actor, userId, status) {
  const target = await findTargetMembership(actor, userId);
  if (!canManageMembership(actor.membership, target, 'status')) {
    throw new ForbiddenError();
  }
  target.status = status;
  await target.save();
  return target;
}

export async function updateBusiness(actor, input) {
  if (Object.keys(input).length === 0) {
    throw new ValidationError('Provide at least one business field to update.');
  }

  const business = await Business.findById(actor.business._id);
  if (!business) throw new NotFoundError();

  if (input.name !== undefined) business.name = input.name;
  if (input.currency !== undefined) business.currency = input.currency;
  if (input.timezone !== undefined) business.timezone = input.timezone;
  if (input.allowPublicRegistration !== undefined) {
    business.settings.allowPublicRegistration = input.allowPublicRegistration;
  }
  if (input.adjustmentApprovalThresholdMinor !== undefined) {
    business.settings.adjustmentApprovalThresholdMinor = input.adjustmentApprovalThresholdMinor;
  }
  if (input.sensitiveAdjustmentReasons !== undefined) {
    business.settings.sensitiveAdjustmentReasons = input.sensitiveAdjustmentReasons;
  }

  await business.save();
  return business;
}

export function serializeMembership(membership) {
  return {
    id: membership._id.toString(),
    userId: membership.userId.toString(),
    role: membership.role,
    storeIds: membership.storeIds.map((id) => id.toString()),
    status: membership.status
  };
}

