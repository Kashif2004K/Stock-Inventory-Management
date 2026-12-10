import { Router } from 'express';
import { z } from 'zod';
import { authenticate, enforceBusinessAccess } from '../../middleware/authenticate.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import { requirePermission } from '../../shared/auth/permissions.js';
import { NotFoundError } from '../../shared/errors/AppError.js';
import { Business } from './models/Business.js';
import { updateBusiness } from '../users/users.service.js';

const patchBusinessSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  currency: z.string().trim().regex(/^[A-Za-z]{3}$/).transform((value) => value.toUpperCase()).optional(),
  timezone: z.string().trim().min(1).max(100).optional(),
  allowPublicRegistration: z.boolean().optional(),
  adjustmentApprovalThresholdMinor: z.number().int().safe().nonnegative().optional(),
  sensitiveAdjustmentReasons: z.array(
    z.enum(['damage', 'loss', 'found', 'correction', 'other'])
  ).max(5).optional()
}).strict();

function serializeBusiness(business) {
  return {
    id: business._id.toString(),
    name: business.name,
    slug: business.slug,
    currency: business.currency,
    timezone: business.timezone,
    status: business.status,
    settings: {
      adjustmentApprovalThresholdMinor: business.settings.adjustmentApprovalThresholdMinor,
      sensitiveAdjustmentReasons: business.settings.sensitiveAdjustmentReasons,
      allowPublicRegistration: business.settings.allowPublicRegistration
    }
  };
}

export const businessRouter = Router();

businessRouter.use(authenticate, enforceBusinessAccess);

businessRouter.get(
  '/',
  requirePermission('viewBusiness'),
  asyncHandler(async (req, res) => {
    const business = await Business.findById(req.auth.business._id);
    if (!business) throw new NotFoundError();
    res.json({ success: true, data: { business: serializeBusiness(business) }, meta: {} });
  })
);

businessRouter.patch(
  '/',
  requirePermission('manageBusiness'),
  asyncHandler(async (req, res) => {
    const input = patchBusinessSchema.parse(req.body);
    const business = await updateBusiness(req.auth, input);
    res.json({ success: true, data: { business: serializeBusiness(business) }, meta: {} });
  })
);
