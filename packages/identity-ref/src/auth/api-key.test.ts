/**
 * ApiKeyAuthProvider and ReferenceCredentialIssuer — unit tests
 * AMEND-nexus-admin-people-access-v0-1-0 §2 Law F.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import type { ActorCredentialRecord, ActorCredentialStore, NonEmpty, Uuid } from '@nexus/contracts';
import { ApiKeyAuthProvider, apiKeyDigest } from './api-key.js';
import { ISSUED_KEY_PREFIX, ReferenceCredentialIssuer } from './credential-issuer.js';

const ACTOR_A = 'aaaaaaaa-0000-4000-8000-000000000001' as Uuid;
const ACTOR_B = 'bbbbbbbb-0000-4000-8000-000000000002' as Uuid;
const ADMIN = 'cccccccc-0000-4000-8000-000000000003' as Uuid;

/** In-memory store that exposes what it was given, to prove what is kept. */
class RecordingStore implements ActorCredentialStore {
  readonly rows: Array<{ record: ActorCredentialRecord; keyDigest: string }> = [];
  async add(record: ActorCredentialRecord, keyDigest: string): Promise<void> {
    this.rows.push({ record, keyDigest });
  }
  async list(): Promise<ActorCredentialRecord[]> {
    return this.rows.map(r => r.record);
  }
  async listByActor(actorId: Uuid): Promise<ActorCredentialRecord[]> {
    return this.rows.filter(r => r.record.actorId === actorId).map(r => r.record);
  }
  async findActorByDigest(keyDigest: string): Promise<Uuid | null> {
    return this.rows.find(r => r.keyDigest === keyDigest)?.record.actorId ?? null;
  }
  async remove(credentialId: Uuid): Promise<boolean> {
    const i = this.rows.findIndex(r => r.record.credentialId === credentialId);
    if (i === -1) return false;
    this.rows.splice(i, 1);
    return true;
  }
  async removeByActor(actorId: Uuid): Promise<number> {
    const before = this.rows.length;
    for (let i = this.rows.length - 1; i >= 0; i--) {
      if (this.rows[i]!.record.actorId === actorId) this.rows.splice(i, 1);
    }
    return before - this.rows.length;
  }
}

const apiKey = (value: string): { type: 'api_key'; value: NonEmpty } => ({
  type: 'api_key',
  value: value as NonEmpty,
});

describe('ApiKeyAuthProvider', () => {
  let store: RecordingStore;
  let provider: ApiKeyAuthProvider;
  let issuer: ReferenceCredentialIssuer;

  beforeEach(() => {
    store = new RecordingStore();
    provider = new ApiKeyAuthProvider(store);
    issuer = new ReferenceCredentialIssuer(store, provider);
  });

  it('still validates a key registered from a file', async () => {
    provider.registerKey('file-key', ACTOR_A);
    expect(await provider.validate(apiKey('file-key'))).toBe(ACTOR_A);
  });

  it('works with no store at all, as before', async () => {
    const bare = new ApiKeyAuthProvider();
    bare.registerKey('file-key', ACTOR_A);
    expect(await bare.validate(apiKey('file-key'))).toBe(ACTOR_A);
    await expect(bare.validate(apiKey('other'))).rejects.toThrow('INVALID_API_KEY');
  });

  it('validates an issued key and refuses it once revoked', async () => {
    const issued = await issuer.issue(ACTOR_B, ADMIN);
    expect(await provider.validate(apiKey(issued.apiKey))).toBe(ACTOR_B);
    expect(await issuer.revoke(ACTOR_B, issued.record.credentialId)).toBe(true);
    await expect(provider.validate(apiKey(issued.apiKey))).rejects.toThrow('INVALID_API_KEY');
  });

  it('refuses an unknown key and a credential type it does not support', async () => {
    await expect(provider.validate(apiKey('nope'))).rejects.toThrow('INVALID_API_KEY');
    await expect(
      provider.validate({ type: 'oauth_token', value: 'x' as NonEmpty })
    ).rejects.toThrow('UNSUPPORTED_AUTH_TYPE');
  });

  it('names the actors that hold a file key, once each', () => {
    provider.registerKey('k1', ACTOR_A);
    provider.registerKey('k2', ACTOR_A);
    provider.registerKey('k3', ACTOR_B);
    expect(provider.fileKeyActorIds()).toEqual([ACTOR_A, ACTOR_B]);
  });
});

describe('ReferenceCredentialIssuer', () => {
  let store: RecordingStore;
  let provider: ApiKeyAuthProvider;
  let issuer: ReferenceCredentialIssuer;

  beforeEach(() => {
    store = new RecordingStore();
    provider = new ApiKeyAuthProvider(store);
    issuer = new ReferenceCredentialIssuer(store, provider, {
      now: () => '2026-12-14T21:00:00.000Z',
    });
  });

  it('issues a long random key with the prefix, different every time', async () => {
    const one = await issuer.issue(ACTOR_A, ADMIN);
    const two = await issuer.issue(ACTOR_A, ADMIN);
    expect(one.apiKey.startsWith(ISSUED_KEY_PREFIX)).toBe(true);
    expect(one.apiKey.length).toBeGreaterThanOrEqual(ISSUED_KEY_PREFIX.length + 43);
    expect(one.apiKey).not.toBe(two.apiKey);
    expect(one.record.credentialId).not.toBe(two.record.credentialId);
  });

  it('stores the digest and the metadata, never the key', async () => {
    const issued = await issuer.issue(ACTOR_A, ADMIN);
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]!.keyDigest).toBe(apiKeyDigest(issued.apiKey));
    expect(store.rows[0]!.record).toEqual({
      credentialId: issued.record.credentialId,
      actorId: ACTOR_A,
      issuedAt: '2026-12-14T21:00:00.000Z',
      issuedBy: ADMIN,
    });
    expect(JSON.stringify(store.rows)).not.toContain(issued.apiKey);
  });

  it('lists issued and file credentials without key or digest', async () => {
    provider.registerKey('file-key', ACTOR_B);
    const issued = await issuer.issue(ACTOR_A, ADMIN);
    const listed = await issuer.list();
    expect(listed).toEqual([
      {
        actorId: ACTOR_A,
        source: 'issued',
        credentialId: issued.record.credentialId,
        issuedAt: '2026-12-14T21:00:00.000Z',
        issuedBy: ADMIN,
      },
      { actorId: ACTOR_B, source: 'file', credentialId: null, issuedAt: null, issuedBy: null },
    ]);
    const text = JSON.stringify(listed);
    expect(text).not.toContain(issued.apiKey);
    expect(text).not.toContain(apiKeyDigest(issued.apiKey));
    expect(text).not.toContain('file-key');
  });

  it("does not revoke another actor's credential", async () => {
    const issued = await issuer.issue(ACTOR_A, ADMIN);
    expect(await issuer.revoke(ACTOR_B, issued.record.credentialId)).toBe(false);
    expect(await provider.validate(apiKey(issued.apiKey))).toBe(ACTOR_A);
  });

  it('revokes everything an actor was issued', async () => {
    const one = await issuer.issue(ACTOR_A, ADMIN);
    const two = await issuer.issue(ACTOR_A, ADMIN);
    const other = await issuer.issue(ACTOR_B, ADMIN);
    expect(await issuer.revokeAllForActor(ACTOR_A)).toBe(2);
    await expect(provider.validate(apiKey(one.apiKey))).rejects.toThrow('INVALID_API_KEY');
    await expect(provider.validate(apiKey(two.apiKey))).rejects.toThrow('INVALID_API_KEY');
    expect(await provider.validate(apiKey(other.apiKey))).toBe(ACTOR_B);
  });
});
