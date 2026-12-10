import { describe, expect, it } from 'vitest';
import {
  canAccessStore,
  canInviteRole,
  canManageMembership,
  canViewMembership,
  withStoreScope
} from '../../src/shared/auth/permissions.js';

const id = (value) => ({ toString: () => value });

describe('M1 membership permissions', () => {
  it('grants owner/admin implicit store access and requires explicit assignments for other roles', () => {
    const storeId = id('store-1');
    expect(canAccessStore({ role: 'owner', storeIds: [] }, storeId)).toBe(true);
    expect(canAccessStore({ role: 'admin', storeIds: [] }, storeId)).toBe(true);
    expect(canAccessStore({ role: 'clerk', storeIds: [] }, storeId)).toBe(false);
    expect(canAccessStore({ role: 'manager', storeIds: [storeId] }, storeId)).toBe(true);
    expect(withStoreScope({ role: 'viewer', storeIds: [] })).toEqual({
      _id: { $in: [] }
    });
  });

  it('never overwrites an existing _id filter when applying store scope', () => {
    const assigned = id('store-1');
    const filter = { _id: 'requested-store' };

    expect(withStoreScope({ role: 'admin', storeIds: [] }, filter)).toEqual(filter);

    const scoped = withStoreScope({ role: 'manager', storeIds: [assigned] }, filter);
    expect(scoped).toEqual({
      $and: [{ _id: 'requested-store' }, { _id: { $in: [assigned] } }]
    });
  });

  it('limits manager invitations to clerk/viewer roles within their assigned stores', () => {
    const assigned = id('store-1');
    const other = id('store-2');
    const manager = { role: 'manager', storeIds: [assigned] };
    expect(canInviteRole(manager, 'clerk', [assigned])).toBe(true);
    expect(canInviteRole(manager, 'viewer', [other])).toBe(false);
    expect(canInviteRole(manager, 'admin', [])).toBe(false);
  });

  it('limits managers to viewing and updating scoped clerk/viewer memberships', () => {
    const assigned = id('store-1');
    const manager = { role: 'manager', userId: id('manager'), storeIds: [assigned] };
    const clerk = { role: 'clerk', userId: id('clerk'), storeIds: [assigned] };
    const outOfScope = { ...clerk, storeIds: [id('store-2')] };

    expect(canViewMembership(manager, clerk)).toBe(true);
    expect(canViewMembership(manager, outOfScope)).toBe(false);
    expect(canManageMembership(manager, clerk, 'status')).toBe(true);
    expect(canManageMembership(manager, clerk, 'role')).toBe(false);
    expect(canManageMembership(manager, clerk, 'stores', [id('store-2')])).toBe(false);
  });
});
