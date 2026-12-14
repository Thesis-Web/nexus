/**
 * ensureAdminSigningKeypair — unit tests
 * Outline §S Signing Keys; AMEND-nexus-admin-people-access-v0-1-0 §2 Law E.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureAdminSigningKeypair, type KeyPair } from './key-manager.js';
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
    const result = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL);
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
    await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL);
    const keypair = JSON.parse(await fs.readFile(keypairPath(), 'utf-8')) as KeyPair;
    const signature = await sign('{"hello":"world"}', keypair);
    expect(await verify('{"hello":"world"}', signature, keypair.publicKey)).toBe(true);
    expect(await verify('{"hello":"other"}', signature, keypair.publicKey)).toBe(false);
  });

  it('leaves an existing keypair untouched', async () => {
    const first = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL);
    const before = await fs.readFile(keypairPath(), 'utf-8');
    const second = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL);
    expect(second.created).toBe(false);
    expect(second.publicKey).toBe(first.publicKey);
    expect(await fs.readFile(keypairPath(), 'utf-8')).toBe(before);
  });

  it('restores a missing public half from the keypair it belongs to', async () => {
    const first = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL);
    await fs.rm(publicPath());
    const second = await ensureAdminSigningKeypair(keyDirectory, PRINCIPAL);
    expect(second.created).toBe(false);
    const publicOnly = JSON.parse(await fs.readFile(publicPath(), 'utf-8')) as {
      publicKey: string;
    };
    expect(publicOnly.publicKey).toBe(first.publicKey);
  });

  it('refuses an id that is not a UUID, so it can never name a path', async () => {
    await expect(ensureAdminSigningKeypair(keyDirectory, '../escape')).rejects.toThrow(
      'principalId must be a UUID'
    );
  });
});
