/**
 * Actor credential store — SQLite.
 *
 * AMEND-nexus-admin-people-access-v0-1-0 §2 Law F. Holds the digest of
 * each sign-in key issued from the dashboard, with who it belongs to and
 * who issued it. The key is not stored and cannot be recovered from this
 * table; the digest never leaves it except as a lookup argument.
 */
import type Database from 'better-sqlite3';
import type { ActorCredentialRecord, ActorCredentialStore, Uuid } from '../types/index.js';

interface CredentialRow {
  credential_id: string;
  actor_id: string;
  issued_at: string;
  issued_by: string;
}

const RECORD_COLUMNS = 'credential_id, actor_id, issued_at, issued_by';

function rowToRecord(row: CredentialRow): ActorCredentialRecord {
  return {
    credentialId: row.credential_id as Uuid,
    actorId: row.actor_id as Uuid,
    issuedAt: row.issued_at,
    issuedBy: row.issued_by as Uuid,
  };
}

export class SqliteActorCredentialStore implements ActorCredentialStore {
  constructor(private readonly db: Database.Database) {}

  async add(record: ActorCredentialRecord, keyDigest: string): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO actor_credentials (credential_id, actor_id, key_digest, issued_at, issued_by)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(record.credentialId, record.actorId, keyDigest, record.issuedAt, record.issuedBy);
  }

  async list(): Promise<ActorCredentialRecord[]> {
    const rows = this.db
      .prepare(`SELECT ${RECORD_COLUMNS} FROM actor_credentials ORDER BY issued_at, credential_id`)
      .all() as CredentialRow[];
    return rows.map(rowToRecord);
  }

  async listByActor(actorId: Uuid): Promise<ActorCredentialRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT ${RECORD_COLUMNS} FROM actor_credentials WHERE actor_id = ?
         ORDER BY issued_at, credential_id`
      )
      .all(actorId) as CredentialRow[];
    return rows.map(rowToRecord);
  }

  async findActorByDigest(keyDigest: string): Promise<Uuid | null> {
    const row = this.db
      .prepare('SELECT actor_id FROM actor_credentials WHERE key_digest = ?')
      .get(keyDigest) as { actor_id: string } | undefined;
    return row ? (row.actor_id as Uuid) : null;
  }

  async remove(credentialId: Uuid): Promise<boolean> {
    const result = this.db
      .prepare('DELETE FROM actor_credentials WHERE credential_id = ?')
      .run(credentialId);
    return result.changes > 0;
  }

  async removeByActor(actorId: Uuid): Promise<number> {
    return this.db.prepare('DELETE FROM actor_credentials WHERE actor_id = ?').run(actorId).changes;
  }
}
