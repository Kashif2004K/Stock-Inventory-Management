import { ConflictError, NotFoundError } from '../../shared/errors/AppError.js';
import { recordAudit } from '../audit/audit.service.js';
import { Store } from './models/Store.js';

function mapStoreDuplicate(error) {
  if (error?.code === 11000) {
    return new ConflictError('A store with this code already exists in this business.', 'STORE_CODE_EXISTS', {
      field: 'code'
    });
  }
  return error;
}

export function serializeStore(store) {
  return {
    id: store._id.toString(),
    name: store.name,
    code: store.code,
    address: store.address || '',
    phone: store.phone || '',
    isActive: store.isActive
  };
}

function storeSnapshot(store) {
  return {
    name: store.name,
    code: store.code,
    address: store.address || '',
    phone: store.phone || '',
    isActive: store.isActive
  };
}

export async function createStore(auth, input) {
  const store = new Store({
    ...input,
    businessId: auth.business._id,
    code: input.code.trim().toUpperCase()
  });
  try {
    await store.save();
  } catch (error) {
    throw mapStoreDuplicate(error);
  }

  await recordAudit({
    businessId: auth.business._id,
    storeId: store._id,
    actorUserId: auth.user._id,
    action: 'store.created',
    entityType: 'Store',
    entityId: store._id,
    summary: `Store ${store.code} (${store.name}) created.`,
    after: storeSnapshot(store)
  });

  return store;
}

export async function updateStore(auth, storeId, input) {
  const store = await Store.findOne({ _id: storeId, businessId: auth.business._id });
  if (!store) throw new NotFoundError('Store not found.');

  const before = storeSnapshot(store);

  if (input.code !== undefined) store.code = input.code.trim().toUpperCase();
  for (const field of ['name', 'address', 'phone', 'isActive']) {
    if (input[field] !== undefined) store[field] = input[field];
  }

  try {
    await store.save();
  } catch (error) {
    throw mapStoreDuplicate(error);
  }

  await recordAudit({
    businessId: auth.business._id,
    storeId: store._id,
    actorUserId: auth.user._id,
    action: 'store.updated',
    entityType: 'Store',
    entityId: store._id,
    summary: `Store ${store.code} (${store.name}) updated${store.isActive ? '' : ' and deactivated'}.`,
    before,
    after: storeSnapshot(store)
  });

  return store;
}
