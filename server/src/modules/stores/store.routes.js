import { Router } from 'express';
import { z } from 'zod';
import { authenticate, enforceBusinessAccess } from '../../middleware/authenticate.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import { requirePermission, withStoreScope } from '../../shared/auth/permissions.js';
import { NotFoundError } from '../../shared/errors/AppError.js';
import { objectIdSchema } from '../../shared/validation/pagination.js';
import { Store } from './models/Store.js';
import { createStore, serializeStore, updateStore } from './stores.service.js';

const storeBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    code: z.string().trim().min(1).max(32),
    address: z.string().trim().max(500).optional().default(''),
    phone: z.string().trim().max(40).optional().default(''),
    isActive: z.boolean().optional()
  })
  .strict();

const storePatchSchema = storeBodySchema.partial().strict();

export const storeRouter = Router();
storeRouter.use(authenticate, enforceBusinessAccess);

storeRouter.get(
  '/',
  requirePermission('viewStores'),
  asyncHandler(async (req, res) => {
    const includeInactive =
      req.query.includeInactive === 'true' && req.auth.membership.role !== 'clerk' &&
      req.auth.membership.role !== 'viewer';

    const stores = await Store.find(
      withStoreScope(req.auth.membership, {
        businessId: req.auth.business._id,
        ...(includeInactive ? {} : { isActive: true })
      })
    )
      .sort({ name: 1 })
      .lean();

    res.json({
      success: true,
      data: { stores: stores.map(serializeStore) },
      meta: {}
    });
  })
);

storeRouter.post(
  '/',
  requirePermission('manageStores'),
  asyncHandler(async (req, res) => {
    const input = storeBodySchema.parse(req.body);
    const store = await createStore(req.auth.business._id, input);
    res.status(201).json({ success: true, data: { store: serializeStore(store) }, meta: {} });
  })
);

storeRouter.get(
  '/:storeId',
  requirePermission('viewStores'),
  asyncHandler(async (req, res) => {
    const storeId = objectIdSchema.parse(req.params.storeId);
    const store = await Store.findOne(
      withStoreScope(req.auth.membership, {
        _id: storeId,
        businessId: req.auth.business._id,
        isActive: true
      })
    ).lean();
    if (!store) throw new NotFoundError('Store not found.');
    res.json({ success: true, data: { store: serializeStore(store) }, meta: {} });
  })
);

storeRouter.patch(
  '/:storeId',
  requirePermission('manageStores'),
  asyncHandler(async (req, res) => {
    const storeId = objectIdSchema.parse(req.params.storeId);
    const input = storePatchSchema.parse(req.body);
    const store = await updateStore(req.auth.business._id, storeId, input);
    res.json({ success: true, data: { store: serializeStore(store) }, meta: {} });
  })
);
