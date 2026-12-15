/**
 * Prepares an e2e suite's own working folder (harness isolated mode). The
 * server resolves keys/, config/ and fixtures/ from its working folder:
 *
 * - config/  is copied, so a dashboard write during the suite (a signed
 *            manifest) stays in the suite folder, not the working copy.
 * - keys/    is a real folder whose entries link to the repo's, so the
 *            existing keys are read in place (never duplicated) and a new
 *            entry (keys/approvers/ from approver provisioning) is created
 *            in the suite folder.
 * - fixtures/ is linked; nothing writes to it.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export async function prepareIsolatedCwd(repoRoot: string, cwd: string): Promise<void> {
  await fs.cp(path.join(repoRoot, 'config'), path.join(cwd, 'config'), {
    recursive: true,
    verbatimSymlinks: true,
  });

  const repoKeys = path.join(repoRoot, 'keys');
  const keys = path.join(cwd, 'keys');
  await fs.mkdir(keys, { mode: 0o700 });
  for (const entry of await fs.readdir(repoKeys, { withFileTypes: true })) {
    await fs.symlink(
      path.join(repoKeys, entry.name),
      path.join(keys, entry.name),
      entry.isDirectory() ? 'dir' : 'file'
    );
  }

  await fs.symlink(path.join(repoRoot, 'fixtures'), path.join(cwd, 'fixtures'), 'dir');
}
