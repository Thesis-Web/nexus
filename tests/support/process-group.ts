/**
 * Stopping a server the e2e harness started, with everything under it.
 *
 * The harness spawns `pnpm → tsx → node` with `detached: true`, so the
 * spawned process leads its own process group. Signalling the group (a
 * negative pid) reaches every process in the tree; signalling only the
 * top process does not.
 */
import type { ChildProcess } from 'node:child_process';

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/** True while any process of the group is still alive. */
function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function waitGone(pgid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (groupAlive(pgid)) {
    if (Date.now() >= deadline) return false;
    await sleep(50);
  }
  return true;
}

/**
 * SIGTERM to the whole group; SIGKILL once `graceMs` has passed; resolves
 * only when no process of the group is left. Throws if even SIGKILL does
 * not clear it, so a leak fails the suite instead of passing silently.
 */
export async function stopProcessGroup(child: ChildProcess, graceMs = 5000): Promise<void> {
  const pgid = child.pid;
  if (pgid === undefined || !groupAlive(pgid)) return;
  try {
    process.kill(-pgid, 'SIGTERM');
  } catch {
    // Gone between the check and the signal.
  }
  if (await waitGone(pgid, graceMs)) return;
  try {
    process.kill(-pgid, 'SIGKILL');
  } catch {
    // Gone between the check and the signal.
  }
  if (!(await waitGone(pgid, 5000))) {
    throw new Error(`process group ${pgid} survived SIGKILL`);
  }
}
