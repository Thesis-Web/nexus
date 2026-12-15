/**
 * ensureAdminSigningKeypair — unit tests
 * Outline §S Signing Keys; AMEND-nexus-admin-people-access-v0-1-0 §2 Law E.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  discardUnregisteredAdminKeypair,
  ensureAdminSigningKeypair,
  type KeyPair,
} from './key-manager.js';
import { sign } from './signer.js';
import { verify } from './verifier.js';

const PRINCIPAL = 'aaaaaaaa-0000-4000-8000-000000000001';

describe('ensureAdminSigningKeypair', () => {
  let keyDirectory: string;

  beforeEach(async () => {
    keyDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'nx-admin-key-'));
  });
  afterEach(async () => {
    await fs.rm(keyDirectory, { recursive: true, force: true });
  });

  const keypairPath = (): string => path.join(keyDirectory, 'admins', `${PRINCIPAL}.keypair.json`);
  const publicPath = (): string => path.join(keyDirectory, 'admins', `${PRINCIPAL}.public.json`);

  it('creates the keypair (owner-only) and its public half', async () => {
    const result = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'host_bootstrap');
    expect(result.created).toBe(true);

    const keypair = JSON.parse(await fs.readFile(keypairPath(), 'utf-8')) as Record<string, string>;
    const publicOnly = JSON.parse(await fs.readFile(publicPath(), 'utf-8')) as Record<
      string,
      string
    >;
    expect(Object.keys(publicOnly)).toEqual(['publicKey']);
    expect(publicOnly['publicKey']).toBe(keypair['publicKey']);
    expect(result.publicKey).toBe(keypair['publicKey']);
    expect(keypair['purpose']).toBe('admin_signing');
    expect((await fs.stat(keypairPath())).mode & 0o777).toBe(0o600);
  });

  it('makes a pair that signs and verifies', async () => {
    await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'host_bootstrap');
    const keypair = JSON.parse(await fs.readFile(keypairPath(), 'utf-8')) as KeyPair;
    const signature = await sign('{"hello":"world"}', keypair);
    expect(await verify('{"hello":"world"}', signature, keypair.publicKey)).toBe(true);
    expect(await verify('{"hello":"other"}', signature, keypair.publicKey)).toBe(false);
  });

  it('leaves an existing keypair untouched', async () => {
    const first = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'host_bootstrap');
    const before = await fs.readFile(keypairPath(), 'utf-8');
    const second = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'host_bootstrap');
    expect(second.created).toBe(false);
    expect(second.publicKey).toBe(first.publicKey);
    expect(await fs.readFile(keypairPath(), 'utf-8')).toBe(before);
  });

  it('restores a missing public half from the keypair it belongs to', async () => {
    const first = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'host_bootstrap');
    await fs.rm(publicPath());
    const second = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'host_bootstrap');
    expect(second.created).toBe(false);
    const publicOnly = JSON.parse(await fs.readFile(publicPath(), 'utf-8')) as {
      publicKey: string;
    };
    expect(publicOnly.publicKey).toBe(first.publicKey);
  });

  // The registered-admin set is the set of `<id>.public.json` files: it
  // verifies every admin mutation and is the signing council's membership.
  // Only the council (or the host, at install) may add to it.
  describe('awaiting the council (a role grant)', () => {
    it('makes the private half and registers nothing', async () => {
      const result = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'await_council');
      expect(result.created).toBe(true);
      expect(result.registered).toBe(false);
      expect((await fs.stat(keypairPath())).mode & 0o777).toBe(0o600);
      await expect(fs.stat(publicPath())).rejects.toThrow();
    });

    it('never restores a missing registration on its own', async () => {
      await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'await_council');
      const again = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'await_council');
      expect(again.created).toBe(false);
      expect(again.registered).toBe(false);
      await expect(fs.stat(publicPath())).rejects.toThrow();
    });

    it('reports a key the council (or the host) has registered', async () => {
      const first = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'await_council');
      await fs.writeFile(publicPath(), JSON.stringify({ publicKey: first.publicKey }));
      const again = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'await_council');
      expect(again.registered).toBe(true);
      expect(again.publicKey).toBe(first.publicKey);
    });

    it('fails closed when a different key is registered for the principal', async () => {
      await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'await_council');
      await fs.writeFile(publicPath(), JSON.stringify({ publicKey: 'some-other-key' }));
      await expect(
        ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'await_council')
      ).rejects.toThrow('registered admin key does not match');
    });
  });

  describe('discardUnregisteredAdminKeypair (the role went before the council approved)', () => {
    it('destroys a private half that was never registered', async () => {
      await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'await_council');
      expect(await discardUnregisteredAdminKeypair(keyDirectory, PRINCIPAL)).toBe(true);
      await expect(fs.stat(keypairPath())).rejects.toThrow();
    });

    it('never touches a registered key: only the council removes that', async () => {
      await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'host_bootstrap');
      expect(await discardUnregisteredAdminKeypair(keyDirectory, PRINCIPAL)).toBe(false);
      await fs.stat(keypairPath());
      await fs.stat(publicPath());
    });

    it('does nothing when there is no keypair, and refuses a non-UUID id', async () => {
      expect(await discardUnregisteredAdminKeypair(keyDirectory, PRINCIPAL)).toBe(false);
      await expect(discardUnregisteredAdminKeypair(keyDirectory, '../escape')).rejects.toThrow(
        'principalId must be a UUID'
      );
    });
  });

  it('host bootstrap reports the key as registered', async () => {
    const result = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL, 'host_bootstrap');
    expect(result.registered).toBe(true);
  });

  it('refuses an id that is not a UUID, so it can never name a path', async () => {
    await expect(
      ensureAdminSigningKeypair(keyDirectory, '../escape', 'host_bootstrap')
    ).rejects.toThrow('principalId must be a UUID');
  });
});
