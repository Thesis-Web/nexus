/**
 * An approver id is the id of the actor row that holds the approver key
 * (engineering spec §20.3: the registry reads the actors table;
 * register(actorId, …); keys/approvers/<approverId>, §22.1). A channel names
 * PRINCIPALS (AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §2.1), and the
 * workspace bridge resolves the signed-in principal to its approverId
 * (workspace spec §7.8). So the registry answers three questions: the
 * person's one human actor (to provision), a principal's approver id (for
 * the bridge), and an approver's principal (for Gate 05's channel scope).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { initializeSchema } from '../db/schema.js';
import { SqliteApproverRegistry } from './approver-registry.js';
import type { NonEmpty } from '../types/index.js';

const P = '00000000-0000-4000-a000-0000000000p1';
const now = () => new Date().toISOString();

function addPrincipal(db: Database.Database, principalId: string) {
  db.prepare(
    `INSERT INTO principals (principal_id, display_name, email, registered_at, max_risk_tier, allowed_systems)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(principalId, 'P', `${principalId}@x.test`, now(), 'high', '[]');
}

function addActor(db: Database.Database, actorId: string, actorClass: string, principalId: string) {
  db.prepare(
    `INSERT INTO actors (actor_id, actor_class, principal_id, display_name, environment,
      risk_ceiling, allowed_systems, registered_at, owner, purpose, review_cadence, oct_level)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    actorId,
    actorClass,
    principalId,
    actorId,
    'reference',
    'high',
    '[]',
    now(),
    'o',
    'p',
    'quarterly',
    'OCT-CONFIDENTIAL'
  );
}

describe('SqliteApproverRegistry', () => {
  let db: Database.Database;
  let registry: SqliteApproverRegistry;
  beforeEach(() => {
    db = new Database(':memory:');
    initializeSchema(db);
    registry = new SqliteApproverRegistry(db);
    addPrincipal(db, P);
  });

  it('the approver id is the key-holding actor id (§20.3)', async () => {
    addActor(db, 'human-1', 'HUMAN', P);
    await registry.register('human-1' as never, 'pub-key-1', ['cli']);
    expect(await registry.getPublicKey('human-1' as NonEmpty)).toBe('pub-key-1');
    expect(await registry.getPublicKey(P as NonEmpty)).toBeNull();
  });

  it("finds the person's one human actor; an agent is never it", async () => {
    addActor(db, 'agent-1', 'SUPERVISED_AGENT', P);
    addActor(db, 'human-1', 'HUMAN_WITH_COPILOT', P);
    expect(await registry.humanActorOf(P as NonEmpty)).toBe('human-1');
  });

  it('refuses a principal with no human actor, or two', async () => {
    addActor(db, 'agent-1', 'SUPERVISED_AGENT', P);
    await expect(registry.humanActorOf(P as NonEmpty)).rejects.toThrow(/exactly one human actor/);
    addActor(db, 'human-1', 'HUMAN', P);
    addActor(db, 'human-2', 'HUMAN', P);
    await expect(registry.humanActorOf(P as NonEmpty)).rejects.toThrow(/exactly one human actor/);
  });

  it("maps a principal to its approver id only once the person's actor holds a key", async () => {
    addActor(db, 'human-1', 'HUMAN', P);
    addActor(db, 'agent-1', 'SUPERVISED_AGENT', P);
    expect(await registry.approverIdFor(P as NonEmpty)).toBeNull();
    await registry.register('agent-1' as never, 'agent-key', []);
    expect(await registry.approverIdFor(P as NonEmpty)).toBeNull();
    await registry.register('human-1' as never, 'pub-key-1', []);
    expect(await registry.approverIdFor(P as NonEmpty)).toBe('human-1');
  });

  it('two keyed human rows map to no approver', async () => {
    addActor(db, 'human-1', 'HUMAN', P);
    addActor(db, 'human-2', 'HUMAN', P);
    db.prepare("UPDATE actors SET approver_public_key = 'k' WHERE principal_id = ?").run(P);
    expect(await registry.approverIdFor(P as NonEmpty)).toBeNull();
  });

  it("gives an approver's principal, only for a key-holding actor", async () => {
    addActor(db, 'human-1', 'HUMAN', P);
    expect(await registry.principalOf('human-1' as NonEmpty)).toBeNull();
    await registry.register('human-1' as never, 'pub-key-1', []);
    expect(await registry.principalOf('human-1' as NonEmpty)).toBe(P);
    expect(await registry.principalOf('nobody' as NonEmpty)).toBeNull();
  });
});
