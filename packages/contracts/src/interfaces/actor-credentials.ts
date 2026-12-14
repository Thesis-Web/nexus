/**
 * Sign-in credentials for actors — the reference identity adapter's own.
 *
 * AMEND-nexus-admin-people-access-v0-1-0 §2 Law F. A credential is issued
 * once and stored hashed: the store holds a digest and metadata, never
 * the key. Under an enterprise identity provider that provider issues
 * credentials and no issuer is wired.
 */
import type { IsoTimestamp, Uuid } from '../types/index.js';

/** What is stored about an issued credential. */
export interface ActorCredentialRecord {
  readonly credentialId: Uuid;
  readonly actorId: Uuid;
  readonly issuedAt: IsoTimestamp;
  /** The admin principal who issued it. */
  readonly issuedBy: Uuid;
}

/** Persistence port. `keyDigest` is opaque to the store. */
export interface ActorCredentialStore {
  add(record: ActorCredentialRecord, keyDigest: string): Promise<void>;
  list(): Promise<ActorCredentialRecord[]>;
  listByActor(actorId: Uuid): Promise<ActorCredentialRecord[]>;
  findActorByDigest(keyDigest: string): Promise<Uuid | null>;
  /** True when a credential was removed. */
  remove(credentialId: Uuid): Promise<boolean>;
  /** Number of credentials removed. */
  removeByActor(actorId: Uuid): Promise<number>;
}

/**
 * `issued` — made in the dashboard, revocable there.
 * `file`   — read from a key file at start-up (the default admin, seeded
 *            users); it stops working when the file is removed.
 */
export type ActorCredentialSource = 'issued' | 'file';

/** What a list shows. Never the key, never its digest. */
export interface ActorCredentialView {
  readonly actorId: Uuid;
  readonly source: ActorCredentialSource;
  readonly credentialId: Uuid | null;
  readonly issuedAt: IsoTimestamp | null;
  readonly issuedBy: Uuid | null;
}

/** The one moment the key exists outside the holder's hands. */
export interface IssuedActorCredential {
  readonly record: ActorCredentialRecord;
  readonly apiKey: string;
}

/** What the admin routes call. Implemented by the identity provider. */
export interface ActorCredentialIssuer {
  issue(actorId: Uuid, issuedBy: Uuid): Promise<IssuedActorCredential>;
  /** Revokes one issued credential of `actorId`. False when it has none by that id. */
  revoke(actorId: Uuid, credentialId: Uuid): Promise<boolean>;
  revokeAllForActor(actorId: Uuid): Promise<number>;
  list(): Promise<ActorCredentialView[]>;
}
