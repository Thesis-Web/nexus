/**
 * An approver is a principal (AMEND-nexus-admin-in-browser-approval-ux-v0-1-0
 * §2.1 approverIds: PrincipalId[]; workspace spec §7.8: the bridge maps the
 * signed-in principal to its approverId through the ApproverRegistry). The
 * key is held on that person's one human actor row (engineering spec §20.3:
 * the registry reads the actors table). An agent acting for the principal is
 * never the approver; two keyed human rows are ambiguous and resolve to no
 * one (fail-closed).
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

describe('SqliteApproverRegistry — an approver is a principal', () => {
  let db: Database.Database;
  let registry: SqliteApproverRegistry;
  beforeEach(() => {
    db = new Database(':memory:');
    initializeSchema(db);
    registry = new SqliteApproverRegistry(db);
    addPrincipal(db, P);
  });

  it('registers the key on the person and reads it back by principal id', async () => {
    addActor(db, 'human-1', 'HUMAN', P);
    addActor(db, 'agent-1', 'SUPERVISED_AGENT', P);
    await registry.registerForPrincipal(P as NonEmpty, 'pub-key-1', ['cli']);
    expect(await registry.getPublicKey(P as NonEmpty)).toBe('pub-key-1');
    const rows = db
      .prepare('SELECT actor_id FROM actors WHERE approver_public_key IS NOT NULL')
      .all() as { actor_id: string }[];
    expect(rows.map(r => r.actor_id)).toEqual(['human-1']);
  });

  it('a person with a copilot is still the one approver', async () => {
    addActor(db, 'human-1', 'HUMAN_WITH_COPILOT', P);
    await registry.registerForPrincipal(P as NonEmpty, 'pub-key-2', ['cli']);
    expect(await registry.getPublicKey(P as NonEmpty)).toBe('pub-key-2');
  });

  it('refuses to register a principal with no human actor', async () => {
    addActor(db, 'agent-1', 'SUPERVISED_AGENT', P);
    await expect(registry.registerForPrincipal(P as NonEmpty, 'k', [])).rejects.toThrow(
      /exactly one human actor/
    );
    expect(await registry.getPublicKey(P as NonEmpty)).toBeNull();
  });

  it('refuses to register a principal with two human actors', async () => {
    addActor(db, 'human-1', 'HUMAN', P);
    addActor(db, 'human-2', 'HUMAN', P);
    await expect(registry.registerForPrincipal(P as NonEmpty, 'k', [])).rejects.toThrow(
      /exactly one human actor/
    );
  });

  it('two keyed human rows resolve to no approver', async () => {
    addActor(db, 'human-1', 'HUMAN', P);
    addActor(db, 'human-2', 'HUMAN', P);
    db.prepare("UPDATE actors SET approver_public_key = 'k' WHERE principal_id = ?").run(P);
    expect(await registry.getPublicKey(P as NonEmpty)).toBeNull();
  });

  it('an actor id is not an approver id', async () => {
    addActor(db, 'human-1', 'HUMAN', P);
    await registry.registerForPrincipal(P as NonEmpty, 'pub-key-1', ['cli']);
    expect(await registry.getPublicKey('human-1' as NonEmpty)).toBeNull();
  });
});
