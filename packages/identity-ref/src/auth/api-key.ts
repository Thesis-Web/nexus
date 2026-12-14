/**
 * Reference Auth Provider — spec §32.2
 * API-key authentication for starter deployments.
 * Layer 6 internal — not exported to contracts.
 *
 * Two sources of keys:
 *   - keys read from files at start-up (the default admin, seeded users),
 *     held in memory;
 *   - keys issued from the dashboard, held as SHA-256 digests in an
 *     ActorCredentialStore (AMEND-nexus-admin-people-access-v0-1-0 Law F).
 */
import { createHash } from 'node:crypto';
import type { ActorCredentialStore, AuthCredentials, NonEmpty } from '@nexus/contracts';

export interface ReferenceAuthProvider {
  validate(credentials: AuthCredentials): Promise<NonEmpty>;
}

/** The digest an issued key is stored and looked up by. */
export function apiKeyDigest(apiKey: string): string {
  return createHash('sha256').update(apiKey, 'utf-8').digest('hex');
}

/**
 * Simple API key auth: maps API keys to actor identifiers.
 * Sufficient for bootstrap. Not for production.
 */
export class ApiKeyAuthProvider implements ReferenceAuthProvider {
  private readonly keys = new Map<string, string>();

  constructor(private readonly credentialStore?: ActorCredentialStore) {}

  registerKey(apiKey: string, actorIdentifier: string): void {
    this.keys.set(apiKey, actorIdentifier);
  }

  /** The actors that hold a key read from a file, once each, in registration order. */
  fileKeyActorIds(): string[] {
    return [...new Set(this.keys.values())];
  }

  async validate(credentials: AuthCredentials): Promise<NonEmpty> {
    if (credentials.type !== 'api_key') {
      throw new Error('UNSUPPORTED_AUTH_TYPE: Reference Identity Adapter supports api_key only');
    }
    const actorId =
      this.keys.get(credentials.value) ??
      (await this.credentialStore?.findActorByDigest(apiKeyDigest(credentials.value)));
    if (!actorId) {
      throw new Error('INVALID_API_KEY: key not registered');
    }
    return actorId as NonEmpty;
  }
}
