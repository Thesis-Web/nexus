/**
 * Approver registry — spec §11.6, §20.3
 * Reads actors table filtering on approver_public_key IS NOT NULL.
 *
 * v1.8.26 ApproverRegistry interface requires:
 *   getPublicKey(approverId): Promise<Base64Url | null>
 *   register(actorId, publicKey, channels): Promise<void>
 *
 * Additional helper methods (get, list) are available but not
 * part of the interface contract.
 */
import type Database from 'better-sqlite3';
import type { ApproverRegistry, NonEmpty, Uuid, Base64Url } from '../types/index.js';

interface ApproverRow {
  actor_id: string;
  display_name: string;
  approver_public_key: string;
  approver_channels: string;
  registered_at: string;
}

export interface Approver {
  approverId: string;
  displayName: string;
  publicKey: string;
  channels: string[];
  registeredAt: string;
}

function rowToApprover(row: ApproverRow): Approver {
  return {
    approverId: row.actor_id,
    displayName: row.display_name,
    publicKey: row.approver_public_key,
    channels: JSON.parse(row.approver_channels) as string[],
    registeredAt: row.registered_at,
  };
}

/** The actor classes that are a person (people-access amendment). */
const HUMAN_CLASSES_SQL = "'HUMAN', 'HUMAN_WITH_COPILOT'";

export class SqliteApproverRegistry implements ApproverRegistry {
  constructor(private readonly db: Database.Database) {}

  /**
   * Interface method. An approver id is the id of the actor row that holds
   * the approver key (§20.3; register(actorId, …); keys/approvers/<id>).
   */
  async getPublicKey(approverId: NonEmpty): Promise<Base64Url | null> {
    const row = this.db
      .prepare(
        'SELECT approver_public_key FROM actors WHERE actor_id = ? AND approver_public_key IS NOT NULL'
      )
      .get(approverId) as { approver_public_key: string } | undefined;
    return row ? row.approver_public_key : null;
  }

  /**
   * Interface method. The principal an approver acts for, so Gate 05 can
   * check it against the channel's approverIds (approval-ux AMEND §2.1:
   * principals). Only a key-holding actor is an approver.
   */
  async principalOf(approverId: NonEmpty): Promise<NonEmpty | null> {
    const row = this.db
      .prepare(
        'SELECT principal_id FROM actors WHERE actor_id = ? AND approver_public_key IS NOT NULL'
      )
      .get(approverId) as { principal_id: string } | undefined;
    return row ? (row.principal_id as NonEmpty) : null;
  }

  /**
   * The person's one human actor: the actor that holds their approver key
   * once provisioned. Refuses a principal with no human actor, or several.
   */
  async humanActorOf(principalId: NonEmpty): Promise<Uuid> {
    const humans = this.db
      .prepare(
        `SELECT actor_id FROM actors WHERE principal_id = ? AND actor_class IN (${HUMAN_CLASSES_SQL})`
      )
      .all(principalId) as { actor_id: string }[];
    if (humans.length !== 1) {
      throw new Error(
        `approver ${principalId}: needs exactly one human actor, found ${humans.length}`
      );
    }
    return humans[0]!.actor_id as Uuid;
  }

  /**
   * The signed-in principal's approver id (workspace spec §7.8: the bridge
   * resolves principalId → approverId): the person's one key-holding human
   * actor. None, or several, resolve to no approver.
   */
  async approverIdFor(principalId: NonEmpty): Promise<NonEmpty | null> {
    const rows = this.db
      .prepare(
        `SELECT actor_id FROM actors
          WHERE principal_id = ? AND actor_class IN (${HUMAN_CLASSES_SQL})
            AND approver_public_key IS NOT NULL`
      )
      .all(principalId) as { actor_id: string }[];
    return rows.length === 1 ? (rows[0]!.actor_id as NonEmpty) : null;
  }

  /** Interface method: register an approver by updating their actor row */
  async register(actorId: Uuid, publicKey: Base64Url, channels: string[]): Promise<void> {
    this.db
      .prepare(
        'UPDATE actors SET approver_public_key = ?, approver_channels = ? WHERE actor_id = ?'
      )
      .run(publicKey, JSON.stringify(channels), actorId);
  }

  /** Helper: get full approver record (not part of interface contract) */
  async get(approverId: NonEmpty): Promise<Approver | null> {
    const row = this.db
      .prepare(
        'SELECT actor_id, display_name, approver_public_key, approver_channels, registered_at FROM actors WHERE actor_id = ? AND approver_public_key IS NOT NULL'
      )
      .get(approverId) as ApproverRow | undefined;
    return row ? rowToApprover(row) : null;
  }

  /** Helper: list all approvers (not part of interface contract) */
  async list(): Promise<Approver[]> {
    const rows = this.db
      .prepare(
        'SELECT actor_id, display_name, approver_public_key, approver_channels, registered_at FROM actors WHERE approver_public_key IS NOT NULL'
      )
      .all() as ApproverRow[];
    return rows.map(rowToApprover);
  }
}
