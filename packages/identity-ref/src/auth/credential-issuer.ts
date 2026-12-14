/**
 * Reference credential issuer.
 *
 * AMEND-nexus-admin-people-access-v0-1-0 §2 Law F. Generates a sign-in
 * key for an actor, hands it back once, and keeps only its digest. This
 * is the reference adapter's own facility: under an enterprise identity
 * provider that provider issues credentials and this class is not wired.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type {
  ActorCredentialIssuer,
  ActorCredentialRecord,
  ActorCredentialStore,
  ActorCredentialView,
  IsoTimestamp,
  IssuedActorCredential,
  Uuid,
} from '@nexus/contracts';
import { apiKeyDigest } from './api-key.js';

/** Marks a key as issued by Nexus, so a leaked one is recognisable. */
export const ISSUED_KEY_PREFIX = 'nxk_';
const ISSUED_KEY_BYTES = 32;

/** The part of ApiKeyAuthProvider the issuer reads. */
export interface FileKeyHolders {
  fileKeyActorIds(): readonly string[];
}

export interface ReferenceCredentialIssuerOptions {
  readonly now?: () => IsoTimestamp;
}

export class ReferenceCredentialIssuer implements ActorCredentialIssuer {
  private readonly now: () => IsoTimestamp;

  constructor(
    private readonly store: ActorCredentialStore,
    private readonly fileKeys: FileKeyHolders,
    options: ReferenceCredentialIssuerOptions = {}
  ) {
    this.now = options.now ?? ((): IsoTimestamp => new Date().toISOString());
  }

  async issue(actorId: Uuid, issuedBy: Uuid): Promise<IssuedActorCredential> {
    const apiKey = ISSUED_KEY_PREFIX + randomBytes(ISSUED_KEY_BYTES).toString('base64url');
    const record: ActorCredentialRecord = {
      credentialId: randomUUID() as Uuid,
      actorId,
      issuedAt: this.now(),
      issuedBy,
    };
    await this.store.add(record, apiKeyDigest(apiKey));
    return { record, apiKey };
  }

  async revoke(actorId: Uuid, credentialId: Uuid): Promise<boolean> {
    const owned = (await this.store.listByActor(actorId)).some(
      record => record.credentialId === credentialId
    );
    return owned ? this.store.remove(credentialId) : false;
  }

  async revokeAllForActor(actorId: Uuid): Promise<number> {
    return this.store.removeByActor(actorId);
  }

  async list(): Promise<ActorCredentialView[]> {
    const issued: ActorCredentialView[] = (await this.store.list()).map(record => ({
      actorId: record.actorId,
      source: 'issued',
      credentialId: record.credentialId,
      issuedAt: record.issuedAt,
      issuedBy: record.issuedBy,
    }));
    const fromFiles: ActorCredentialView[] = this.fileKeys.fileKeyActorIds().map(actorId => ({
      actorId: actorId as Uuid,
      source: 'file',
      credentialId: null,
      issuedAt: null,
      issuedBy: null,
    }));
    return [...issued, ...fromFiles];
  }
}
