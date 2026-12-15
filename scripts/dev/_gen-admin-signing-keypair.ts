/**
 * scripts/dev/_gen-admin-signing-keypair.ts
 *
 * Generates an Ed25519 admin signing keypair for the dev-admin principal,
 * required by:
 *   - SigningCouncilServerSigner (server-side council sign for UI clients)
 *   - AdminMutationServerSigner   (signs SignedAdminMutation envelopes for
 *                                  every admin-writer mutation under F4.13)
 *   - ModeSigner.changeMode       (signs mode envelopes under §9.2 / F4.5)
 *
 * Writes two files per principal:
 *   keys/admins/<principalId>.keypair.json   { publicKey, privateKey, generatedAt, purpose }
 *   keys/admins/<principalId>.public.json    { publicKey }
 *
 * The `.keypair.json` is consumed by loadAdminKeypair (closure in
 * packages/interfaces/cli/src/commands/serve.ts) and by the
 * SigningCouncil dispatchers. The `.public.json` is consumed by
 * loadAdminPublicKey (packages/core/src/modes/mode-manager.ts) for
 * signature verification.
 *
 * Idempotent. This is the host bootstrap of F4.1: the first admin key
 * "must already exist on disk" before any council request can be opened.
 * It is the only caller that registers a key itself (`host_bootstrap`).
 * The dashboard never does: granting the admin role makes the private
 * half and asks the signing council to register it
 * (AMEND-nexus-admin-people-access-v0-1-0 Law E). The underscore prefix
 * marks this as a dev-only helper for the default admin.
 */
import path from 'node:path';
import { ensureAdminSigningKeypair } from '../../packages/core/src/crypto/key-manager.js';

const DEV_ADMIN_PRINCIPAL = '00000000-0000-4000-a000-000000000001';

async function main(): Promise<void> {
  const status = await ensureAdminSigningKeypair('keys', DEV_ADMIN_PRINCIPAL, 'host_bootstrap');
  const keypairPath = path.join('keys', 'admins', `${DEV_ADMIN_PRINCIPAL}.keypair.json`);
  console.log(status.created ? `✓ wrote ${keypairPath}` : `= ${keypairPath} already present`);
}

main().catch(err => {
  console.error('✗ _gen-admin-signing-keypair.ts failed:', err);
  process.exit(1);
});
