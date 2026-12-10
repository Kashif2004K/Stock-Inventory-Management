import { Router } from 'express';
import { z } from 'zod';
import { authenticate, enforceBusinessAccess } from '../../middleware/authenticate.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import { requirePermission } from '../../shared/auth/permissions.js';
import { ValidationError } from '../../shared/errors/AppError.js';
import {
  changeMemberRole,
  changeMemberStatus,
  changeMemberStores,
  inviteUser,
  listUsers,
  serializeMembership
} from './users.service.js';

const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid identifier.');
const emailSchema = z.string().trim().email().max(254).transform((email) => email.toLowerCase());
const storeIdsSchema = z.array(objectIdSchema).max(100);

const invitationSchema = z.object({
  email: emailSchema,
  role: z.enum(['admin', 'manager', 'clerk', 'viewer']),
  storeIds: storeIdsSchema.default([])
}).strict();

const roleSchema = z.object({
  role: z.enum(['admin', 'manager', 'clerk', 'viewer']),
  storeIds: storeIdsSchema.optional()
}).strict();

const storesSchema = z.object({ storeIds: storeIdsSchema }).strict();
const statusSchema = z.object({ status: z.enum(['active', 'disabled']) }).strict();

function parseUserId(value) {
  const result = objectIdSchema.safeParse(value);
  if (!result.success) throw new ValidationError('Invalid user identifier.');
  return result.data;
}

export const usersRouter = Router();
usersRouter.use(authenticate, enforceBusinessAccess);

usersRouter.get(
  '/',
  requirePermission('viewUsers'),
  asyncHandler(async (req, res) => {
    const data = await listUsers(req.auth);
    res.json({ success: true, data, meta: {} });
  })
);

usersRouter.post(
  '/invitations',
  requirePermission('inviteUsers'),
  asyncHandler(async (req, res) => {
    const input = invitationSchema.parse(req.body);
    input.storeIds = input.storeIds.map((id) => id.toLowerCase());
    const result = await inviteUser(req.auth, input);
    res.status(201).json({
      success: true,
      data: { ...result.invitation, token: result.token },
      meta: {}
    });
  })
);

usersRouter.patch(
  '/:userId/role',
  requirePermission('limitedManageUsers'),
  asyncHandler(async (req, res) => {
    const userId = parseUserId(req.params.userId);
    const input = roleSchema.parse(req.body);
    const storeIds = input.storeIds?.map((id) => id.toLowerCase());
    const membership = await changeMemberRole(req.auth, userId, input.role, storeIds);
    res.json({ success: true, data: { membership: serializeMembership(membership) }, meta: {} });
  })
);

usersRouter.patch(
  '/:userId/stores',
  requirePermission('limitedManageUsers'),
  asyncHandler(async (req, res) => {
    const userId = parseUserId(req.params.userId);
    const input = storesSchema.parse(req.body);
    const membership = await changeMemberStores(
      req.auth,
      userId,
      input.storeIds.map((id) => id.toLowerCase())
    );
    res.json({ success: true, data: { membership: serializeMembership(membership) }, meta: {} });
  })
);

usersRouter.patch(
  '/:userId/status',
  requirePermission('limitedManageUsers'),
  asyncHandler(async (req, res) => {
    const userId = parseUserId(req.params.userId);
    const input = statusSchema.parse(req.body);
    const membership = await changeMemberStatus(req.auth, userId, input.status);
    res.json({ success: true, data: { membership: serializeMembership(membership) }, meta: {} });
  })
);
