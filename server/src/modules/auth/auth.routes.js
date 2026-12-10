import { Router } from 'express';
import { z } from 'zod';
import { authenticate, enforceBusinessAccess } from '../../middleware/authenticate.js';
import { createAuthRateLimit } from '../../middleware/authRateLimit.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import { setSessionCookie, clearSessionCookie } from '../../shared/auth/sessionCookie.js';
import { ValidationError } from '../../shared/errors/AppError.js';
import {
  acceptInvitation,
  loginUser,
  registerBusinessOwner,
  revokeSession,
  toAuthData
} from './auth.service.js';

const emailSchema = z.string().trim().email().max(254).transform((email) => email.toLowerCase());
const passwordSchema = z.string().min(12).max(128);

const registerSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: emailSchema,
  password: passwordSchema,
  businessName: z.string().trim().min(1).max(120),
  businessSlug: z.string().trim().min(1).max(80).optional(),
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/).transform((currency) => currency.toUpperCase()),
  timezone: z.string().trim().min(1).max(100).default('UTC')
}).strict();

const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128)
}).strict();

const acceptInvitationSchema = z.object({
  token: z.string().min(32).max(128),
  name: z.string().trim().min(1).max(100),
  password: passwordSchema
}).strict();

function createBusinessSlug(name, requestedSlug) {
  const source = requestedSlug || name;
  const slug = source
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  if (!slug || slug.length > 80) {
    throw new ValidationError('Business name must produce a valid workspace slug.');
  }
  return slug;
}

function success(data) {
  return { success: true, data, meta: {} };
}

export const authRouter = Router();

authRouter.post(
  '/register',
  createAuthRateLimit(5),
  asyncHandler(async (req, res) => {
    const input = registerSchema.parse(req.body);
    input.businessSlug = createBusinessSlug(input.businessName, input.businessSlug);
    const result = await registerBusinessOwner(input);
    setSessionCookie(res, result.token);
    res.status(201).json(success(result.data));
  })
);

authRouter.post(
  '/login',
  createAuthRateLimit(10),
  asyncHandler(async (req, res) => {
    const input = loginSchema.parse(req.body);
    const result = await loginUser(input.email, input.password);
    setSessionCookie(res, result.token);
    res.json(success(result.data));
  })
);

authRouter.post(
  '/invitations/accept',
  createAuthRateLimit(10),
  asyncHandler(async (req, res) => {
    const input = acceptInvitationSchema.parse(req.body);
    const result = await acceptInvitation(input);
    setSessionCookie(res, result.token);
    res.status(201).json(success(result.data));
  })
);

authRouter.get(
  '/me',
  authenticate,
  enforceBusinessAccess,
  asyncHandler(async (req, res) => {
    res.json(success(toAuthData(req.auth.user, req.auth.business, req.auth.membership)));
  })
);

authRouter.post(
  '/logout',
  asyncHandler(async (req, res) => {
    await revokeSession(req);
    clearSessionCookie(res);
    res.json(success({}));
  })
);
