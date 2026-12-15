/**
 * The e2e harness starts `pnpm → tsx → node` for every suite. Stopping only
 * the top process left the server running: 58 orphaned servers were found
 * on 2026-12-14, each holding a port, memory and LLM capacity, which makes
 * the wall's timings and results unreliable. stopProcessGroup must leave no
 * process of the tree alive.
 */
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { stopProcessGroup } from './process-group.js';

function groupExists(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

describe('stopProcessGroup', () => {
  it('stops the process and every process it started', async () => {
    const child = spawn('bash', ['-c', 'sleep 300 & sleep 300 & wait'], {
      detached: true,
      stdio: 'ignore',
    });
    await new Promise(r => setTimeout(r, 200));
    expect(groupExists(child.pid!)).toBe(true);
    await stopProcessGroup(child);
    expect(groupExists(child.pid!)).toBe(false);
  });

  it('kills a tree that ignores SIGTERM once the grace period ends', async () => {
    const child = spawn('bash', ['-c', 'trap "" TERM; sleep 300 & wait'], {
      detached: true,
      stdio: 'ignore',
    });
    await new Promise(r => setTimeout(r, 200));
    const started = Date.now();
    await stopProcessGroup(child, 300);
    expect(groupExists(child.pid!)).toBe(false);
    expect(Date.now() - started).toBeGreaterThanOrEqual(300);
  });

  it('returns at once for a process that has already gone', async () => {
    const child = spawn('true', [], { detached: true, stdio: 'ignore' });
    await new Promise(r => child.once('exit', r));
    await expect(stopProcessGroup(child)).resolves.toBeUndefined();
  });
});
