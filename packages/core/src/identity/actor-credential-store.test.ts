/**
 * SqliteActorCredentialStore — unit tests
 * AMEND-nexus-admin-people-access-v0-1-0 §2 Law F.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import type { ActorCredentialRecord, Uuid } from '@nexus/contracts';
import { initializeSchema, migrateSchema } from '../db/schema.js';
import { SqliteActorCredentialStore } from './actor-credential-store.js';

const ACTOR_A = 'aaaaaaaa-0000-4000-8000-000000000001' as Uuid;
const ACTOR_B = 'bbbbbbbb-0000-4000-8000-000000000002' as Uuid;
const ADMIN = 'cccccccc-0000-4000-8000-000000000003' as Uuid;

const record = (credentialId: string, actorId: Uuid, issuedAt: string): ActorCredentialRecord => ({
  credentialId: credentialId as Uuid,
  actorId,
  issuedAt,
  issuedBy: ADMIN,
});

describe('SqliteActorCredentialStore', () => {
  let db: Database.Database;
  let store: SqliteActorCredentialStore;

  beforeEach(() => {
    db = new Database(':memory:');
    initializeSchema(db);
    migrateSchema(db);
    store = new SqliteActorCredentialStore(db);
  });

  it('finds the actor a digest belongs to, and nothing for an unknown digest', async () => {
    await store.add(record('c1', ACTOR_A, '2026-12-14T20:00:00.000Z'), 'digest-1');
    expect(await store.findActorByDigest('digest-1')).toBe(ACTOR_A);
    expect(await store.findActorByDigest('digest-x')).toBeNull();
  });

  it('lists metadata, oldest first, for all and for one actor', async () => {
    await store.add(record('c2', ACTOR_B, '2026-12-14T21:00:00.000Z'), 'digest-2');
    await store.add(record('c1', ACTOR_A, '2026-12-14T20:00:00.000Z'), 'digest-1');
    expect((await store.list()).map(r => r.credentialId)).toEqual(['c1', 'c2']);
    expect(await store.listByActor(ACTOR_B)).toEqual([
      record('c2', ACTOR_B, '2026-12-14T21:00:00.000Z'),
    ]);
  });

  it('never returns the digest in a listed record', async () => {
    await store.add(record('c1', ACTOR_A, '2026-12-14T20:00:00.000Z'), 'digest-1');
    expect(JSON.stringify(await store.list())).not.toContain('digest-1');
  });

  it('refuses a second credential with the same digest', async () => {
    await store.add(record('c1', ACTOR_A, '2026-12-14T20:00:00.000Z'), 'digest-1');
    await expect(
      store.add(record('c2', ACTOR_B, '2026-12-14T21:00:00.000Z'), 'digest-1')
    ).rejects.toThrow();
  });

  it('removes one credential and reports whether it existed', async () => {
    await store.add(record('c1', ACTOR_A, '2026-12-14T20:00:00.000Z'), 'digest-1');
    expect(await store.remove('c1' as Uuid)).toBe(true);
    expect(await store.remove('c1' as Uuid)).toBe(false);
    expect(await store.findActorByDigest('digest-1')).toBeNull();
  });

  it("removes all of one actor's credentials and leaves the others", async () => {
    await store.add(record('c1', ACTOR_A, '2026-12-14T20:00:00.000Z'), 'digest-1');
    await store.add(record('c2', ACTOR_A, '2026-12-14T20:30:00.000Z'), 'digest-2');
    await store.add(record('c3', ACTOR_B, '2026-12-14T21:00:00.000Z'), 'digest-3');
    expect(await store.removeByActor(ACTOR_A)).toBe(2);
    expect((await store.list()).map(r => r.credentialId)).toEqual(['c3']);
  });

  it('is present on a database created before this table existed', async () => {
    const old = new Database(':memory:');
    initializeSchema(old);
    old.exec('DROP TABLE actor_credentials');
    migrateSchema(old);
    const upgraded = new SqliteActorCredentialStore(old);
    await upgraded.add(record('c1', ACTOR_A, '2026-12-14T20:00:00.000Z'), 'digest-1');
    expect(await upgraded.findActorByDigest('digest-1')).toBe(ACTOR_A);
  });
});
