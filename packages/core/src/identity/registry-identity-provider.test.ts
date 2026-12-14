/**
 * RegistryBackedIdentityProvider — unit tests
 * AMEND-nexus-admin-people-access-v0-1-0 §2 Law I.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import type { Actor, NonEmpty, Principal, Uuid } from '@nexus/contracts';
import { initializeSchema, migrateSchema } from '../db/schema.js';
import { SqliteActorRegistry } from './actor-registry.js';
import { SqlitePrincipalRegistry } from './principal-registry.js';
import { RegistryBackedIdentityProvider } from './registry-identity-provider.js';

const PRINCIPAL_ID = 'aaaaaaaa-0000-4000-8000-000000000001' as Uuid;
const ACTOR_ID = 'bbbbbbbb-0000-4000-8000-000000000002' as Uuid;

const principal: Principal = {
  principalId: PRINCIPAL_ID,
  displayName: 'Dana' as NonEmpty,
  email: 'dana@example.test' as NonEmpty,
  registeredAt: '2026-12-14T21:00:00.000Z',
  maxDelegableRiskTier: 'high',
  allowedSystems: ['sales-finance'],
};

const actor = (over: Partial<Actor>): Actor => ({
  actorId: ACTOR_ID,
  actorClass: 'HUMAN',
  principalId: PRINCIPAL_ID,
  displayName: 'Dana' as NonEmpty,
  environment: 'reference' as NonEmpty,
  riskCeiling: 'high',
  octLevel: 'OCT-OPEN',
  allowedSystems: ['sales-finance'],
  allowedCapabilities: ['search:data'],
  roles: ['workspace-user' as NonEmpty],
  registeredAt: '2026-12-14T21:00:00.000Z',
  ...over,
});

describe('RegistryBackedIdentityProvider', () => {
  let actors: SqliteActorRegistry;
  let provider: RegistryBackedIdentityProvider;

  beforeEach(async () => {
    const db = new Database(':memory:');
    initializeSchema(db);
    migrateSchema(db);
    actors = new SqliteActorRegistry(db);
    const principals = new SqlitePrincipalRegistry(db);
    await principals.register(principal);
    provider = new RegistryBackedIdentityProvider(actors, principals);
  });

  it('resolves the five claims of an enabled actor', async () => {
    await actors.register(actor({ enabled: true }));
    const claims = await provider.resolveIdentity(ACTOR_ID as NonEmpty);
    expect(claims?.principalIdentity).toBe(PRINCIPAL_ID);
    expect(claims?.roleAssignments).toEqual(['workspace-user']);
  });

  it('resolves no identity for a disabled actor', async () => {
    await actors.register(actor({ enabled: false }));
    expect(await provider.resolveIdentity(ACTOR_ID as NonEmpty)).toBeNull();
  });
});
