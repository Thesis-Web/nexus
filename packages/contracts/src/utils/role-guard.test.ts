/**
 * Role catalog and last-admin guard — unit tests
 * AMEND-nexus-admin-people-access-v0-1-0 §2 Law D.
 */
import { describe, it, expect } from 'vitest';
import {
  ROLE_CATALOG,
  isCatalogRole,
  principalHoldsAdminRole,
  wouldLeaveNoAdmin,
  type AdminHolder,
} from './role-guard.js';

const admin = (actorId: string, over: Partial<AdminHolder> = {}): AdminHolder => ({
  actorId,
  enabled: true,
  roles: ['nexus-admin'],
  ...over,
});
const user = (actorId: string): AdminHolder => ({
  actorId,
  enabled: true,
  roles: ['workspace-user'],
});

describe('ROLE_CATALOG', () => {
  it('is the two roles the code reads', () => {
    expect(ROLE_CATALOG.map(r => r.role)).toEqual(['nexus-admin', 'workspace-user']);
    expect(isCatalogRole('nexus-admin')).toBe(true);
    expect(isCatalogRole('workspace-user')).toBe(true);
  });

  it('does not offer the legacy alias or an invented role', () => {
    expect(isCatalogRole('admin')).toBe(false);
    expect(isCatalogRole('superuser')).toBe(false);
  });
});

describe('wouldLeaveNoAdmin', () => {
  it('refuses to take the admin role from the only admin', () => {
    expect(
      wouldLeaveNoAdmin([admin('a'), user('u')], {
        kind: 'set_roles',
        actorId: 'a',
        roles: ['workspace-user'],
      })
    ).toBe(true);
  });

  it('allows it when another enabled admin remains', () => {
    expect(
      wouldLeaveNoAdmin([admin('a'), admin('b')], { kind: 'set_roles', actorId: 'a', roles: [] })
    ).toBe(false);
  });

  it('does not count a disabled admin as remaining', () => {
    expect(
      wouldLeaveNoAdmin([admin('a'), admin('b', { enabled: false })], {
        kind: 'set_roles',
        actorId: 'a',
        roles: [],
      })
    ).toBe(true);
  });

  it('treats an actor with no enabled flag as enabled', () => {
    const b: AdminHolder = { actorId: 'b', roles: ['nexus-admin'] };
    expect(wouldLeaveNoAdmin([admin('a'), b], { kind: 'delete', actorId: 'a' })).toBe(false);
  });

  it('counts the legacy alias as an admin who remains', () => {
    expect(
      wouldLeaveNoAdmin([admin('a'), admin('b', { roles: ['admin'] })], {
        kind: 'delete',
        actorId: 'a',
      })
    ).toBe(false);
  });

  it('refuses to disable or delete the only admin', () => {
    expect(wouldLeaveNoAdmin([admin('a'), user('u')], { kind: 'disable', actorId: 'a' })).toBe(
      true
    );
    expect(wouldLeaveNoAdmin([admin('a'), user('u')], { kind: 'delete', actorId: 'a' })).toBe(true);
  });

  it('allows any change to someone who is not an admin', () => {
    expect(wouldLeaveNoAdmin([admin('a'), user('u')], { kind: 'delete', actorId: 'u' })).toBe(
      false
    );
    expect(
      wouldLeaveNoAdmin([admin('a'), user('u')], {
        kind: 'set_roles',
        actorId: 'u',
        roles: ['nexus-admin'],
      })
    ).toBe(false);
  });

  it('allows a change that keeps the role on the only admin', () => {
    expect(
      wouldLeaveNoAdmin([admin('a')], {
        kind: 'set_roles',
        actorId: 'a',
        roles: ['nexus-admin', 'workspace-user'],
      })
    ).toBe(false);
  });
});

describe('principalHoldsAdminRole', () => {
  const held = (principalId: string, over: Partial<AdminHolder> = {}) => ({
    actorId: `actor-of-${principalId}`,
    principalId,
    roles: ['nexus-admin'],
    ...over,
  });

  it('is true for a principal with an enabled admin actor', () => {
    expect(principalHoldsAdminRole([held('p1')], 'p1')).toBe(true);
  });

  it('is false when the role is gone, the actor is disabled, or the principal is someone else', () => {
    expect(principalHoldsAdminRole([held('p1', { roles: ['workspace-user'] })], 'p1')).toBe(false);
    expect(principalHoldsAdminRole([held('p1', { enabled: false })], 'p1')).toBe(false);
    expect(principalHoldsAdminRole([held('p2')], 'p1')).toBe(false);
    expect(principalHoldsAdminRole([], 'p1')).toBe(false);
  });
});
