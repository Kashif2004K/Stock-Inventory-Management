import { ConflictError, NotFoundError } from '../../shared/errors/AppError.js';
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

export async function createStore(businessId, input) {
  const store = new Store({
    ...input,
    businessId,
    code: input.code.trim().toUpperCase()
  });
  try {
    await store.save();
  } catch (error) {
    throw mapStoreDuplicate(error);
  }
  return store;
}

export async function updateStore(businessId, storeId, input) {
  const store = await Store.findOne({ _id: storeId, businessId });
  if (!store) throw new NotFoundError('Store not found.');

  if (input.code !== undefined) store.code = input.code.trim().toUpperCase();
  for (const field of ['name', 'address', 'phone', 'isActive']) {
    if (input[field] !== undefined) store[field] = input[field];
  }

  try {
    await store.save();
  } catch (error) {
    throw mapStoreDuplicate(error);
  }
  return store;
}
