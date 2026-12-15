/**
 * The e2e harness's isolated mode gives each suite its own working folder.
 * Its own comment promised "separate keys/config/fixtures", but it symlinked
 * the repo's folders, so a dashboard write during a suite (a manifest under
 * config/, an approver key under keys/) landed in the owner's working copy.
 * prepareIsolatedCwd reads the same files and keeps every write in the
 * suite's folder.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { prepareIsolatedCwd } from './isolated-cwd.js';

let root: string;
let repo: string;
let cwd: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'nx-iso-'));
  repo = path.join(root, 'repo');
  cwd = path.join(root, 'suite');
  await fs.mkdir(path.join(repo, 'config', 'channels'), { recursive: true });
  await fs.writeFile(path.join(repo, 'config', 'channels', 'channels.v1.yaml'), 'repo-copy');
  await fs.mkdir(path.join(repo, 'keys', 'users'), { recursive: true });
  await fs.writeFile(path.join(repo, 'keys', 'dev.keypair.json'), 'dev-key');
  await fs.writeFile(path.join(repo, 'keys', 'users', 'manager.apikey'), 'mgr');
  await fs.mkdir(path.join(repo, 'fixtures'), { recursive: true });
  await fs.writeFile(path.join(repo, 'fixtures', 'f.json'), '{}');
  await fs.mkdir(cwd);
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('prepareIsolatedCwd', () => {
  it('the suite reads the repo config, keys and fixtures', async () => {
    await prepareIsolatedCwd(repo, cwd);
    const read = (p: string) => fs.readFile(path.join(cwd, p), 'utf-8');
    expect(await read('config/channels/channels.v1.yaml')).toBe('repo-copy');
    expect(await read('keys/dev.keypair.json')).toBe('dev-key');
    expect(await read('keys/users/manager.apikey')).toBe('mgr');
    expect(await read('fixtures/f.json')).toBe('{}');
  });

  it('a config write stays in the suite folder', async () => {
    await prepareIsolatedCwd(repo, cwd);
    await fs.writeFile(path.join(cwd, 'config', 'channels', 'channels.v1.yaml'), 'suite-write');
    expect(
      await fs.readFile(path.join(repo, 'config', 'channels', 'channels.v1.yaml'), 'utf-8')
    ).toBe('repo-copy');
  });

  it('a new key folder stays in the suite folder', async () => {
    await prepareIsolatedCwd(repo, cwd);
    await fs.mkdir(path.join(cwd, 'keys', 'approvers'), { recursive: true });
    await fs.writeFile(path.join(cwd, 'keys', 'approvers', 'p.keypair.json'), 'k');
    await expect(fs.stat(path.join(repo, 'keys', 'approvers'))).rejects.toThrow();
  });

  it('keys are linked, never copied (no private key is duplicated to the temp folder)', async () => {
    await prepareIsolatedCwd(repo, cwd);
    const st = await fs.lstat(path.join(cwd, 'keys', 'dev.keypair.json'));
    expect(st.isSymbolicLink()).toBe(true);
  });
});
