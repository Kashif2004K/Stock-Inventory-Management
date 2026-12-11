import { Router } from 'express';
import { z } from 'zod';
import { authenticate, enforceBusinessAccess } from '../../middleware/authenticate.js';
import { requirePermission } from '../../shared/auth/permissions.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import {
  objectIdSchema,
  paginationMeta,
  paginationShape,
  paginationWindow
} from '../../shared/validation/pagination.js';
import { resolveDateRange } from '../reports/report.service.js';
import { Store } from '../stores/models/Store.js';
import { User } from '../users/models/User.js';
import { AuditLog } from './models/AuditLog.js';

const listQuerySchema = z
  .object({
    ...paginationShape,
    action: z.string().trim().max(80).optional(),
    entityType: z.string().trim().max(60).optional(),
    entityId: objectIdSchema.optional(),
    from: z.string().trim().max(40).optional(),
    to: z.string().trim().max(40).optional()
  })
  .strict();

const ACCOUNT_ACTIONS = [/^user\./, /^auth\./, /^invitation\./, /^membership\./];

function auditFilter(auth, query) {
  const filter = { businessId: auth.business._id };
  const role = auth.membership.role;

  if (role !== 'owner' && role !== 'admin') {
    filter.storeId = { $in: auth.membership.storeIds };
    // Managers and viewers never see account, auth, or invitation administration.
    filter.$nor = ACCOUNT_ACTIONS.map((pattern) => ({ action: pattern }));
  }

  if (query.action) filter.action = query.action;
  if (query.entityType) filter.entityType = query.entityType;
  if (query.entityId) filter.entityId = query.entityId;
  if (query.from || query.to) {
    const range = resolveDateRange(query);
    filter.createdAt = { $gte: range.from, $lte: range.to };
  }

  return filter;
}

export const auditRouter = Router();
auditRouter.use(authenticate, enforceBusinessAccess);

auditRouter.get(
  '/',
  requirePermission('viewAuditLog'),
  asyncHandler(async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    const filter = auditFilter(req.auth, query);
    const { skip, limit } = paginationWindow(query);

    const [total, entries] = await Promise.all([
      AuditLog.countDocuments(filter),
      AuditLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean()
    ]);

    const storeIds = [...new Set(entries.filter((entry) => entry.storeId).map((entry) => entry.storeId.toString()))];
    const actorIds = [...new Set(entries.map((entry) => entry.actorUserId.toString()))];
    const [stores, actors] = await Promise.all([
      Store.find({ _id: { $in: storeIds } }).select('name code').lean(),
      User.find({ _id: { $in: actorIds } }).select('name').lean()
    ]);
    const storesById = new Map(stores.map((store) => [store._id.toString(), store]));
    const actorsById = new Map(actors.map((actor) => [actor._id.toString(), actor]));

    res.json({
      success: true,
      data: {
        entries: entries.map((entry) => ({
          id: entry._id.toString(),
          action: entry.action,
          entityType: entry.entityType,
          entityId: entry.entityId.toString(),
          summary: entry.summary || '',
          storeId: entry.storeId ? entry.storeId.toString() : null,
          storeName: entry.storeId ? storesById.get(entry.storeId.toString())?.name || '' : '',
          actorName: actorsById.get(entry.actorUserId.toString())?.name || '',
          createdAt: entry.createdAt.toISOString()
        }))
      },
      meta: paginationMeta({ page: query.page, limit: query.limit, total })
    });
  })
);
