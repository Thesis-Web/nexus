/**
 * Naming a principal as an approver provisions it: the server holds the
 * approver's keypair (keys/approvers/<principalId>.keypair.json, spec §22.1;
 * signing stays server-side, approval-ux AMEND §3.3) and the public key is
 * stored in the approver registry (blueprint §19.4). Approver keys are their
 * own domain, never an admin signing key (workspace spec hard rule 32).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { KeyPair } from '../crypto/key-manager.js';
import type { NonEmpty } from '../types/index.js';
import { provisionApprover } from './provision-approver.js';
import { generateApproverKeypair } from '../crypto/key-manager.js';

const pair = (publicKey: string): KeyPair =>
  ({ publicKey, privateKey: 'priv', generatedAt: 'now', purpose: 'approver' }) as KeyPair;

describe('provisionApprover', () => {
  const registry = (humanActor = 'actor-h1') => ({
    humanActorOf: vi.fn().mockResolvedValue(humanActor),
    register: vi.fn().mockResolvedValue(undefined),
  });

  it("generates a key for the person's human actor when none is held, and registers it", async () => {
    const reg = registry();
    const generate = vi.fn().mockResolvedValue(pair('pub-new'));
    const approverId = await provisionApprover('p-1' as NonEmpty, {
      registry: reg,
      loadKey: vi.fn().mockRejectedValue(new Error('Approver key not found')),
      generateKey: generate,
    });
    expect(reg.humanActorOf).toHaveBeenCalledWith('p-1');
    expect(generate).toHaveBeenCalledWith('actor-h1');
    expect(reg.register).toHaveBeenCalledWith('actor-h1', 'pub-new', []);
    expect(approverId).toBe('actor-h1');
  });

  it('reuses a held key: never rotates an approver behind their back', async () => {
    const reg = registry();
    const generate = vi.fn();
    await provisionApprover('p-1' as NonEmpty, {
      registry: reg,
      loadKey: vi.fn().mockResolvedValue(pair('pub-held')),
      generateKey: generate,
    });
    expect(generate).not.toHaveBeenCalled();
    expect(reg.register).toHaveBeenCalledWith('actor-h1', 'pub-held', []);
  });

  it('a principal without exactly one human actor is refused before any key is made', async () => {
    const reg = registry();
    reg.humanActorOf.mockRejectedValue(new Error('needs exactly one human actor, found 0'));
    const generate = vi.fn();
    await expect(
      provisionApprover('p-1' as NonEmpty, {
        registry: reg,
        loadKey: vi.fn().mockRejectedValue(new Error('none')),
        generateKey: generate,
      })
    ).rejects.toThrow('exactly one human actor');
    expect(generate).not.toHaveBeenCalled();
    expect(reg.register).not.toHaveBeenCalled();
  });
});

describe('generateApproverKeypair — the private key file is readable by its owner only', () => {
  const cwd = process.cwd();
  afterEach(() => process.chdir(cwd));

  it('writes keys/approvers/<id>.keypair.json with mode 0600', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nx-approver-key-'));
    process.chdir(dir);
    try {
      await generateApproverKeypair('p-9' as NonEmpty);
      const st = await fs.stat(path.join(dir, 'keys', 'approvers', 'p-9.keypair.json'));
      expect(st.mode & 0o777).toBe(0o600);
    } finally {
      process.chdir(cwd);
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
