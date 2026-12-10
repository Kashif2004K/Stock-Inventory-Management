import mongoose from 'mongoose';
import { Business } from '../businesses/models/Business.js';
import { Invitation } from './models/Invitation.js';
import { Session } from './models/Session.js';
import { Membership } from '../users/models/Membership.js';
import { User } from '../users/models/User.js';
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError } from '../../shared/errors/AppError.js';
import { hashPassword, verifyPassword } from '../../shared/auth/password.js';
import {
  SESSION_TTL_MS,
  createSessionToken,
  hashSessionToken,
  readSessionToken
} from '../../shared/auth/sessionCookie.js';
import { canReadSuspendedBusiness } from '../../shared/auth/permissions.js';

function makeSessionToken() {
  return createSessionToken();
}

async function saveSession(user, membership, business, token, mongoSession) {
  const session = new Session({
    tokenHash: hashSessionToken(token),
    userId: user._id,
    membershipId: membership._id,
    businessId: business._id,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS)
  });
  await session.save({ session: mongoSession });
}

export function toAuthData(user, business, membership) {
  return {
    user: {
      id: user._id.toString(),
      name: user.name,
      email: user.email
    },
    business: {
      id: business._id.toString(),
      name: business.name,
      slug: business.slug,
      currency: business.currency,
      timezone: business.timezone,
      status: business.status
    },
    membership: {
      id: membership._id.toString(),
      role: membership.role,
      storeIds: membership.storeIds.map((id) => id.toString()),
      status: membership.status
    }
  };
}

export async function registerBusinessOwner(input) {
  const passwordHash = await hashPassword(input.password);
  const user = new User({ name: input.name, email: input.email, passwordHash });
  const business = new Business({
    name: input.businessName,
    slug: input.businessSlug,
    ownerUserId: user._id,
    currency: input.currency,
    timezone: input.timezone
  });
  const membership = new Membership({
    businessId: business._id,
    userId: user._id,
    role: 'owner',
    storeIds: [],
    status: 'active'
  });
  const token = makeSessionToken();
  const mongoSession = await mongoose.startSession();

  try {
    await mongoSession.withTransaction(async () => {
      await user.save({ session: mongoSession });
      await business.save({ session: mongoSession });
      await membership.save({ session: mongoSession });
      await saveSession(user, membership, business, token, mongoSession);
    });
  } finally {
    await mongoSession.endSession();
  }

  return { token, data: toAuthData(user, business, membership) };
}

export async function loginUser(email, password) {
  const user = await User.findOne({ email }).select('+passwordHash');
  if (!user || !user.isActive || !(await verifyPassword(password, user.passwordHash))) {
    throw new UnauthorizedError('Email or password is incorrect.');
  }

  const memberships = await Membership.find({ userId: user._id, status: 'active' }).limit(2);
  if (memberships.length !== 1) {
    throw new UnauthorizedError('This account does not have one active business membership.');
  }

  const membership = memberships[0];
  const business = await Business.findById(membership.businessId);
  if (!business) throw new UnauthorizedError();
  if (business.status === 'suspended' && !canReadSuspendedBusiness(membership)) {
    throw new ForbiddenError(
      'This business is suspended. Contact an owner or administrator.',
      'BUSINESS_SUSPENDED'
    );
  }

  const token = makeSessionToken();
  await Promise.all([
    saveSession(user, membership, business, token),
    User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } })
  ]);
  return { token, data: toAuthData(user, business, membership) };
}

export async function acceptInvitation(input) {
  const passwordHash = await hashPassword(input.password);
  const tokenHash = hashSessionToken(input.token);
  const token = makeSessionToken();
  const mongoSession = await mongoose.startSession();
  let result;

  try {
    await mongoSession.withTransaction(async () => {
      const invitation = await Invitation.findOne({
        tokenHash,
        status: 'pending',
        expiresAt: { $gt: new Date() }
      })
        .select('+tokenHash')
        .session(mongoSession);

      if (!invitation) throw new NotFoundError('Invitation is invalid or has expired.');
      const business = await Business.findOne({
        _id: invitation.businessId,
        status: 'active'
      }).session(mongoSession);
      if (!business) {
        throw new ForbiddenError('This business is suspended.', 'BUSINESS_SUSPENDED');
      }

      const claimed = await Invitation.updateOne(
        { _id: invitation._id, status: 'pending', expiresAt: { $gt: new Date() } },
        { $set: { status: 'accepted', acceptedAt: new Date() } },
        { session: mongoSession }
      );
      if (claimed.modifiedCount !== 1) {
        throw new ConflictError('This invitation has already been accepted.', 'CONFLICT');
      }

      const [user] = await User.create(
        [{ name: input.name, email: invitation.email, passwordHash }],
        { session: mongoSession }
      );
      const [membership] = await Membership.create(
        [{
          businessId: invitation.businessId,
          userId: user._id,
          role: invitation.role,
          storeIds: invitation.storeIds,
          status: 'active',
          invitedBy: invitation.invitedBy
        }],
        { session: mongoSession }
      );
      await saveSession(user, membership, business, token, mongoSession);
      result = { token, data: toAuthData(user, business, membership) };
    });
  } finally {
    await mongoSession.endSession();
  }

  if (!result) throw new ConflictError('Invitation could not be accepted.', 'CONFLICT');
  return result;
}

export async function createInvitation(actor, input) {
  const existingUser = await User.exists({ email: input.email });
  let existingInvite = await Invitation.findOne({
    businessId: actor.business._id,
    email: input.email,
    status: 'pending'
  });
  if (existingInvite && existingInvite.expiresAt <= new Date()) {
    existingInvite.status = 'revoked';
    await existingInvite.save();
    existingInvite = null;
  }
  if (existingUser || existingInvite) {
    throw new ConflictError('A user or pending invitation already exists for this email.');
  }

  const token = makeSessionToken();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const invitation = await Invitation.create({
    businessId: actor.business._id,
    email: input.email,
    role: input.role,
    storeIds: input.storeIds,
    tokenHash: hashSessionToken(token),
    invitedBy: actor.user._id,
    expiresAt
  });

  return {
    invitation: {
      id: invitation._id.toString(),
      email: invitation.email,
      role: invitation.role,
      storeIds: invitation.storeIds.map((id) => id.toString()),
      expiresAt: invitation.expiresAt.toISOString()
    },
    token
  };
}

export async function revokeSession(req) {
  const token = readSessionToken(req);
  if (token) await Session.deleteOne({ tokenHash: hashSessionToken(token) });
}
