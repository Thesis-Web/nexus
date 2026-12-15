/**
 * Provisions a principal as an approver: the server holds its approver
 * keypair (keys/approvers/<principalId>.keypair.json, spec §22.1; grants are
 * signed server-side, AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §3.3)
 * and its public key goes into the approver registry (blueprint §19.4), on
 * the person's human actor row (§20.3). A held key is reused, never rotated
 * here. Approver keys are their own domain, never an admin signing key
 * (workspace spec hard rule 32).
 */
import type { NonEmpty } from '../types/index.js';
import { loadApproverKey, generateApproverKeypair, type KeyPair } from '../crypto/key-manager.js';

export interface ProvisionApproverDeps {
  readonly registry: {
    registerForPrincipal(
      principalId: NonEmpty,
      publicKey: string,
      channels: readonly string[]
    ): Promise<void>;
  };
  readonly loadKey?: (approverId: NonEmpty) => Promise<KeyPair>;
  readonly generateKey?: (approverId: NonEmpty) => Promise<KeyPair>;
}

export async function provisionApprover(
  principalId: NonEmpty,
  deps: ProvisionApproverDeps
): Promise<void> {
  const loadKey = deps.loadKey ?? loadApproverKey;
  const generateKey = deps.generateKey ?? generateApproverKeypair;
  let pair: KeyPair;
  try {
    pair = await loadKey(principalId);
  } catch {
    pair = await generateKey(principalId);
  }
  // Channel membership lives on the channel manifest (approverIds); the
  // registry's channel column is not consulted by Gate 05.
  await deps.registry.registerForPrincipal(principalId, pair.publicKey, []);
}
