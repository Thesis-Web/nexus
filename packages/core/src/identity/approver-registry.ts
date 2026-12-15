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
   * Interface method. An approver id is a principal id
   * (AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §2.1; workspace spec
   * §7.8). The key is held on that person's human actor row (§20.3). Exactly
   * one keyed human row resolves; none or several resolve to no one.
   */
  async getPublicKey(approverId: NonEmpty): Promise<Base64Url | null> {
    const rows = this.db
      .prepare(
        `SELECT approver_public_key FROM actors
          WHERE principal_id = ? AND actor_class IN (${HUMAN_CLASSES_SQL})
            AND approver_public_key IS NOT NULL`
      )
      .all(approverId) as { approver_public_key: string }[];
    return rows.length === 1 ? rows[0]!.approver_public_key : null;
  }

  /**
   * Makes a principal an approver: stores the public key on the person's one
   * human actor row. Refuses a principal with no human actor, or several.
   */
  async registerForPrincipal(
    principalId: NonEmpty,
    publicKey: Base64Url,
    channels: readonly string[]
  ): Promise<void> {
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
    await this.register(humans[0]!.actor_id as Uuid, publicKey, [...channels]);
  }

  /** Interface method: register an approver by updating their actor row */
  async register(actorId: Uuid, publicKey: Base64Url, channels: string[]): Promise<void> {
    this.db
      .prepare(
        'UPDATE actors SET approver_public_key = ?, approver_channels = ? WHERE actor_id = ?'
      )
      .run(publicKey, JSON.stringify(channels), actorId);
  }

  /** Helper: the approver record for a principal, on the same terms as getPublicKey. */
  async get(approverId: NonEmpty): Promise<Approver | null> {
    const rows = this.db
      .prepare(
        `SELECT actor_id, display_name, approver_public_key, approver_channels, registered_at
           FROM actors
          WHERE principal_id = ? AND actor_class IN (${HUMAN_CLASSES_SQL})
            AND approver_public_key IS NOT NULL`
      )
      .all(approverId) as ApproverRow[];
    return rows.length === 1 ? rowToApprover(rows[0]!) : null;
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
