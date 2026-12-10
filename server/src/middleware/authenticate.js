import { asyncHandler } from '../shared/utils/asyncHandler.js';
import { UnauthorizedError, ForbiddenError } from '../shared/errors/AppError.js';
import { Session } from '../modules/auth/models/Session.js';
import { User } from '../modules/users/models/User.js';
import { Membership } from '../modules/users/models/Membership.js';
import { Business } from '../modules/businesses/models/Business.js';
import { hashSessionToken, readSessionToken } from '../shared/auth/sessionCookie.js';
import { canReadSuspendedBusiness } from '../shared/auth/permissions.js';

export const authenticate = asyncHandler(async (req, _res, next) => {
  const token = readSessionToken(req);
  if (!token) throw new UnauthorizedError();

  const session = await Session.findOne({
    tokenHash: hashSessionToken(token),
    expiresAt: { $gt: new Date() }
  }).select('+tokenHash');
  if (!session) throw new UnauthorizedError();

  const [user, membership, business] = await Promise.all([
    User.findOne({ _id: session.userId, isActive: true }).select('-passwordHash').lean(),
    Membership.findOne({
      _id: session.membershipId,
      businessId: session.businessId,
      userId: session.userId,
      status: 'active'
    }).lean(),
    Business.findById(session.businessId).lean()
  ]);

  if (!user || !membership || !business) {
    await Session.deleteOne({ _id: session._id });
    throw new UnauthorizedError();
  }

  req.auth = { session, user, membership, business };
  return next();
});

export function enforceBusinessAccess(req, _res, next) {
  const { business, membership } = req.auth;
  if (business.status !== 'suspended') return next();

  const isRead = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (isRead && canReadSuspendedBusiness(membership)) return next();
  return next(
    new ForbiddenError(
      'This business is suspended. Contact an owner or administrator.',
      'BUSINESS_SUSPENDED'
    )
  );
}
