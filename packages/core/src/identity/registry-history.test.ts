/**
 * Registry deletes and history — unit tests
 * AMEND-nexus-admin-people-access-v0-1-0 §2 Law J: a record that runs,
 * sessions or delegations refer to is kept; the registry says so plainly
 * instead of surfacing a storage constraint.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import type { Actor, NonEmpty, Principal, Uuid } from '@nexus/contracts';
import { initializeSchema, migrateSchema } from '../db/schema.js';
import { SqliteActorRegistry } from './actor-registry.js';
import { SqlitePrincipalRegistry } from './principal-registry.js';

const PERSON_P = 'aaaaaaaa-0000-4000-8000-000000000001' as Uuid;
const PERSON_A = 'aaaaaaaa-0000-4000-8000-000000000002' as Uuid;
const AGENT_A = 'aaaaaaaa-0000-4000-8000-000000000003' as Uuid;
const UNUSED_P = 'aaaaaaaa-0000-4000-8000-000000000004' as Uuid;

const principal = (principalId: Uuid): Principal => ({
  principalId,
  displayName: 'Dana' as NonEmpty,
  email: `${principalId}@example.test` as NonEmpty,
  registeredAt: '2026-12-14T21:00:00.000Z',
  maxDelegableRiskTier: 'high',
  allowedSystems: ['sales-finance'],
});

const actor = (actorId: Uuid, actorClass: string): Actor => ({
  actorId,
  actorClass,
  principalId: PERSON_P,
  displayName: 'Dana' as NonEmpty,
  environment: 'reference' as NonEmpty,
  riskCeiling: 'high',
  octLevel: 'OCT-OPEN',
  allowedSystems: ['sales-finance'],
  allowedCapabilities: [],
  registeredAt: '2026-12-14T21:00:00.000Z',
  ...(actorClass === 'HUMAN'
    ? {}
    : {
        owner: 'ops' as NonEmpty,
        purpose: 'fixture' as NonEmpty,
        reviewCadence: 'quarterly' as NonEmpty,
      }),
});

describe('registry deletes and history', () => {
  let db: Database.Database;
  let actors: SqliteActorRegistry;
  let principals: SqlitePrincipalRegistry;

  const addDelegation = (): void => {
    db.prepare(
      `INSERT INTO delegations (delegation_id, principal_id, actor_id, allowed_systems,
         allowed_capabilities, forbidden_capabilities, max_risk_tier, environment,
         minted_at, expires_at, minted_by, signature)
       VALUES ('d1', ?, ?, '[]', '[]', '[]', 'high', 'reference',
         '2026-12-14T21:00:00.000Z', '2026-12-14T22:00:00.000Z', 'test', 'sig')`
    ).run(PERSON_P, AGENT_A);
  };

  beforeEach(async () => {
    db = new Database(':memory:');
    initializeSchema(db);
    migrateSchema(db);
    actors = new SqliteActorRegistry(db);
    principals = new SqlitePrincipalRegistry(db);
    await principals.register(principal(PERSON_P));
    await principals.register(principal(UNUSED_P));
    await actors.register(actor(PERSON_A, 'HUMAN'));
    await actors.register(actor(AGENT_A, 'SUPERVISED_AGENT'));
  });

  it('deletes an actor nothing refers to', async () => {
    await actors.delete(PERSON_A);
    expect(await actors.get(PERSON_A)).toBeNull();
  });

  it('keeps an actor that a delegation refers to, and says why', async () => {
    addDelegation();
    await expect(actors.delete(AGENT_A)).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('has_history'),
    });
    expect(await actors.get(AGENT_A)).not.toBeNull();
  });

  it('deletes a principal nothing refers to', async () => {
    await principals.delete(UNUSED_P);
    expect(await principals.get(UNUSED_P)).toBeNull();
  });

  it('keeps a principal an actor is bound to', async () => {
    await expect(principals.delete(PERSON_P)).rejects.toMatchObject({ statusCode: 409 });
    expect(await principals.get(PERSON_P)).not.toBeNull();
  });

  it('keeps a principal a delegation refers to, after its actors are gone', async () => {
    addDelegation();
    await actors.delete(PERSON_A);
    await expect(principals.delete(PERSON_P)).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('has_history'),
    });
  });

  it('says not found for a principal that does not exist', async () => {
    await expect(principals.delete('aaaaaaaa-0000-4000-8000-00000000dead' as Uuid)).rejects.toThrow(
      'not found'
    );
  });
});
