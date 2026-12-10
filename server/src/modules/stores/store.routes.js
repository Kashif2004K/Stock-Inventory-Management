import { Router } from 'express';
import { z } from 'zod';
import { authenticate, enforceBusinessAccess } from '../../middleware/authenticate.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import { requirePermission, withStoreScope } from '../../shared/auth/permissions.js';
import { NotFoundError, ValidationError } from '../../shared/errors/AppError.js';
import { Store } from './models/Store.js';

const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i);

function serializeStore(store) {
  return {
    id: store._id.toString(),
    name: store.name,
    code: store.code,
    address: store.address,
    phone: store.phone,
    isActive: store.isActive
  };
}

export const storeRouter = Router();
storeRouter.use(authenticate, enforceBusinessAccess);

storeRouter.get(
  '/',
  requirePermission('viewStores'),
  asyncHandler(async (req, res) => {
    const stores = await Store.find(
      withStoreScope(req.auth.membership, {
        businessId: req.auth.business._id,
        isActive: true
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

storeRouter.get(
  '/:storeId',
  requirePermission('viewStores'),
  asyncHandler(async (req, res) => {
    if (!objectIdSchema.safeParse(req.params.storeId).success) {
      throw new ValidationError('Invalid store identifier.');
    }
    const store = await Store.findOne(
      withStoreScope(req.auth.membership, {
        _id: req.params.storeId,
        businessId: req.auth.business._id,
        isActive: true
      })
    ).lean();
    if (!store) throw new NotFoundError();
    res.json({ success: true, data: { store: serializeStore(store) }, meta: {} });
  })
);
