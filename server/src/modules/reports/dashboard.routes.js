import { Router } from 'express';
import { authenticate, enforceBusinessAccess } from '../../middleware/authenticate.js';
import { requirePermission } from '../../shared/auth/permissions.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import { getDashboard } from './dashboard.service.js';

export const dashboardRouter = Router();
dashboardRouter.use(authenticate, enforceBusinessAccess);

dashboardRouter.get(
  '/',
  requirePermission('viewInventory'),
  asyncHandler(async (req, res) => {
    const data = await getDashboard(req.auth);
    res.json({ success: true, data, meta: {} });
  })
);
