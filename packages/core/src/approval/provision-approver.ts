/**
 * Provisions a principal as an approver. The approver id is the person's
 * one human actor (engineering spec §20.3: the key lives on an actor row;
 * keys/approvers/<approverId>, §22.1). The server holds its keypair (grants
 * are signed server-side, AMEND-nexus-admin-in-browser-approval-ux-v0-1-0
 * §3.3) and its public key goes into the approver registry (blueprint
 * §19.4). A held key is reused, never rotated here. Approver keys are their
 * own domain, never an admin signing key (workspace spec hard rule 32).
 */
import type { NonEmpty, Uuid } from '../types/index.js';
import { loadApproverKey, generateApproverKeypair, type KeyPair } from '../crypto/key-manager.js';

export interface ProvisionApproverDeps {
  readonly registry: {
    /** The person's one human actor; throws for none or several. */
    humanActorOf(principalId: NonEmpty): Promise<Uuid | string>;
    register(actorId: Uuid, publicKey: string, channels: string[]): Promise<void>;
  };
  readonly loadKey?: (approverId: NonEmpty) => Promise<KeyPair>;
  readonly generateKey?: (approverId: NonEmpty) => Promise<KeyPair>;
}

/** Returns the approver id (the person's human actor id). */
export async function provisionApprover(
  principalId: NonEmpty,
  deps: ProvisionApproverDeps
): Promise<NonEmpty> {
  const approverId = (await deps.registry.humanActorOf(principalId)) as NonEmpty;
  const loadKey = deps.loadKey ?? loadApproverKey;
  const generateKey = deps.generateKey ?? generateApproverKeypair;
  let pair: KeyPair;
  try {
    pair = await loadKey(approverId);
  } catch {
    pair = await generateKey(approverId);
  }
  // Channel membership lives on the channel manifest (approverIds); the
  // registry's channel column is not consulted by Gate 05.
  await deps.registry.register(approverId as unknown as Uuid, pair.publicKey, []);
  return approverId;
}
