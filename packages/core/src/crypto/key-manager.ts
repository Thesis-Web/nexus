/**
 * Key manager — spec §15.2
 *
 * Control plane key: keys/dev.keypair.json (dev). NEXUS_KEY_PATH overrides.
 * Admin token: keys/admin.token (always gitignored).
 * Approver keys: keys/approvers/<approverId>.keypair.json (always gitignored).
 *   Loaded exclusively by this module. No other code path loads approver private keys.
 *
 * SOLVE-006: Per-approver keypair law.
 */
import * as ed25519 from '@noble/ed25519';
import { promises as fs } from 'fs';
import * as path from 'path';
import { randomBytes } from 'crypto';
import type { Base64Url, IsoTimestamp, NonEmpty } from '../types/index.js';
import { base64urlEncode, base64urlDecode } from './signer.js';

export interface KeyPair {
  publicKey: Base64Url; // Ed25519 public key, 32 bytes base64url
  privateKey: Base64Url; // Ed25519 private key, 32 bytes base64url
  generatedAt: IsoTimestamp;
  purpose: 'control_plane' | 'approver' | 'dev' | 'admin_signing';
}

/**
 * Load the control-plane keypair.
 * In dev: keys/dev.keypair.json. Override with NEXUS_KEY_PATH env var.
 */
export async function loadControlPlaneKey(): Promise<KeyPair> {
  const keyPath = process.env['NEXUS_KEY_PATH'] ?? path.join('keys', 'dev.keypair.json');
  const raw = await fs.readFile(keyPath, 'utf-8');
  return JSON.parse(raw) as KeyPair;
}

/**
 * Load a per-approver keypair by approverId.
 * Path: keys/approvers/<approverId>.keypair.json
 * Throws if not found or purpose mismatch. (SOLVE-006)
 */
export async function loadApproverKey(approverId: NonEmpty): Promise<KeyPair> {
  const keyPath = path.join('keys', 'approvers', `${approverId}.keypair.json`);
  try {
    const raw = await fs.readFile(keyPath, 'utf-8');
    const pair = JSON.parse(raw) as KeyPair;
    if (pair.purpose !== 'approver') {
      throw new Error(`key at ${keyPath} has purpose '${pair.purpose}', expected 'approver'`);
    }
    return pair;
  } catch (err) {
    throw new Error(
      `Approver key not found for approverId '${approverId}': ${(err as Error).message}`
    );
  }
}

/**
 * Generate and persist a new Ed25519 keypair for an approver.
 * Writes to keys/approvers/<approverId>.keypair.json.
 */
export async function generateApproverKeypair(approverId: NonEmpty): Promise<KeyPair> {
  const privBytes = ed25519.utils.randomPrivateKey();
  const pubBytes = await ed25519.getPublicKeyAsync(privBytes);
  const pair: KeyPair = {
    publicKey: base64urlEncode(pubBytes),
    privateKey: base64urlEncode(privBytes),
    generatedAt: new Date().toISOString(),
    purpose: 'approver',
  };
  const keyPath = path.join('keys', 'approvers', `${approverId}.keypair.json`);
  await fs.mkdir(path.dirname(keyPath), { recursive: true, mode: 0o700 });
  // A private signing key: readable by its owner only. 'wx' refuses to
  // overwrite a key that already exists.
  await fs.writeFile(keyPath, JSON.stringify(pair, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
    flag: 'wx',
  });
  return pair;
}

/**
 * Generate and persist the control-plane dev keypair.
 * Writes to keys/dev.keypair.json.
 */
export async function generateControlPlaneKeypair(): Promise<KeyPair> {
  const privBytes = ed25519.utils.randomPrivateKey();
  const pubBytes = await ed25519.getPublicKeyAsync(privBytes);
  const pair: KeyPair = {
    publicKey: base64urlEncode(pubBytes),
    privateKey: base64urlEncode(privBytes),
    generatedAt: new Date().toISOString(),
    purpose: 'dev',
  };
  await fs.mkdir('keys', { recursive: true });
  await fs.writeFile(path.join('keys', 'dev.keypair.json'), JSON.stringify(pair, null, 2), 'utf-8');
  return pair;
}

/**
 * Generate the admin bearer token.
 * Writes to keys/admin.token. Always gitignored.
 */
export async function generateAdminToken(): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await fs.mkdir('keys', { recursive: true });
  await fs.writeFile(path.join('keys', 'admin.token'), token, 'utf-8');
  return token;
}

/**
 * Load the admin bearer token from keys/admin.token.
 */
export async function loadAdminToken(): Promise<string> {
  return (await fs.readFile(path.join('keys', 'admin.token'), 'utf-8')).trim();
}

/**
 * Generate the workspace JWT HMAC-SHA256 signing secret.
 * 256-bit random, base64url encoded. Written to keys/workspace-jwt.secret.
 * Always gitignored. Same security posture as admin token.
 */
/**
 * Generate the dev-admin bootstrap API key.
 * This is the master key for fresh installs — first user through the door.
 * Written to keys/workspace-dev-admin.apikey. Always gitignored.
 * Label: "Reference bootstrap admin — replace with enterprise IAM in production."
 */
export async function generateDevAdminApiKey(): Promise<string> {
  const key = randomBytes(32).toString('base64url');
  await fs.mkdir('keys', { recursive: true });
  await fs.writeFile(path.join('keys', 'workspace-dev-admin.apikey'), key, 'utf-8');
  return key;
}

/**
 * Load the dev-admin bootstrap API key.
 * Returns undefined if not found (workspace login will fail — run nexus init).
 */
export async function loadDevAdminApiKey(): Promise<string | undefined> {
  try {
    return (await fs.readFile(path.join('keys', 'workspace-dev-admin.apikey'), 'utf-8')).trim();
  } catch {
    return undefined;
  }
}

export async function generateWorkspaceJwtSecret(): Promise<string> {
  const secret = randomBytes(32).toString('base64url');
  await fs.mkdir('keys', { recursive: true });
  await fs.writeFile(path.join('keys', 'workspace-jwt.secret'), secret, 'utf-8');
  return secret;
}

/**
 * Load the workspace JWT HMAC-SHA256 signing secret.
 * Primary: keys/workspace-jwt.secret (file-based).
 * Override: NEXUS_WORKSPACE_JWT_SECRET env var.
 * Returns undefined if neither exists — fail-closed per §5.7.
 */
export async function loadWorkspaceJwtSecret(): Promise<string | undefined> {
  const envSecret = process.env['NEXUS_WORKSPACE_JWT_SECRET'];
  if (envSecret) return envSecret;
  try {
    return (await fs.readFile(path.join('keys', 'workspace-jwt.secret'), 'utf-8')).trim();
  } catch {
    return undefined;
  }
}

export { base64urlDecode };

// ─── Admin signing keypairs — outline §S ───────────────────────────────────

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AdminSigningKeypairStatus {
  /** True when this call generated the keypair. */
  readonly created: boolean;
  readonly publicKey: Base64Url;
  /** True when this key is in the registered-admin set (`<id>.public.json`). */
  readonly registered: boolean;
}

/**
 * Who may put the public half into the registered-admin set.
 *
 * - `await_council`: nobody here. The private half is made and nothing is
 *   registered; the signing council registers the key (F4.1
 *   `signing_council_change`, 2-of-2). This is what a role grant uses.
 * - `host_bootstrap`: this call, run by the operator on the host at
 *   install. F4.1: the first admin key "must already exist on disk"
 *   before any council request can be opened.
 */
export type AdminKeyRegistration = 'await_council' | 'host_bootstrap';

async function readJsonIfPresent(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf-8')) as Record<string, unknown>;
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Outline §S: every admin principal has a server-side signing keypair at
 * `<keyDirectory>/admins/<principalId>.keypair.json` (0600). Its public
 * half, `<principalId>.public.json`, is the principal's entry in the
 * registered-admin set: it verifies that admin's signed mutations and it
 * is the signing council's membership.
 *
 * This makes sure the keypair exists. An existing keypair is never
 * replaced: signatures already made with it must stay verifiable. Whether
 * the public half is written is the caller's explicit choice
 * (`AdminKeyRegistration`); under `await_council` it never is.
 * A registration that names a different key fails closed.
 */
export async function ensureAdminSigningKeypair(
  keyDirectory: string,
  principalId: string,
  registration: AdminKeyRegistration
): Promise<AdminSigningKeypairStatus> {
  if (!UUID_PATTERN.test(principalId)) {
    throw new Error('principalId must be a UUID');
  }
  const adminsDirectory = path.join(keyDirectory, 'admins');
  const keypairPath = path.join(adminsDirectory, `${principalId}.keypair.json`);
  const publicPath = path.join(adminsDirectory, `${principalId}.public.json`);
  await fs.mkdir(adminsDirectory, { recursive: true });

  const existing = await readJsonIfPresent(keypairPath);
  let publicKey: Base64Url;
  let created = false;
  if (existing) {
    if (typeof existing['publicKey'] !== 'string' || typeof existing['privateKey'] !== 'string') {
      throw new Error(`admin signing keypair for ${principalId} is unreadable`);
    }
    publicKey = existing['publicKey'];
  } else {
    const privateBytes = ed25519.utils.randomPrivateKey();
    const pair: KeyPair = {
      publicKey: base64urlEncode(await ed25519.getPublicKeyAsync(privateBytes)),
      privateKey: base64urlEncode(privateBytes),
      generatedAt: new Date().toISOString(),
      purpose: 'admin_signing',
    };
    await fs.writeFile(keypairPath, JSON.stringify(pair, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
      flag: 'wx',
    });
    await fs.chmod(keypairPath, 0o600);
    publicKey = pair.publicKey;
    created = true;
  }

  const publicOnly = await readJsonIfPresent(publicPath);
  if (registration === 'await_council') {
    if (publicOnly === null) return { created, publicKey, registered: false };
    if (publicOnly['publicKey'] !== publicKey) {
      throw new Error(`registered admin key does not match the keypair of ${principalId}`);
    }
    return { created, publicKey, registered: true };
  }
  if (publicOnly?.['publicKey'] !== publicKey) {
    await fs.writeFile(publicPath, JSON.stringify({ publicKey }, null, 2), {
      encoding: 'utf-8',
      mode: 0o644,
    });
  }
  return { created, publicKey, registered: true };
}

/**
 * Destroy an admin signing keypair that was never registered: the role
 * was granted, the council had not yet approved the key, and the role was
 * taken away again. A private half must not outlive the reason it was
 * made. A REGISTERED key is never touched here: only the signing council
 * removes one (and destroys its private half when it does). Returns
 * whether a keypair was destroyed.
 */
export async function discardUnregisteredAdminKeypair(
  keyDirectory: string,
  principalId: string
): Promise<boolean> {
  if (!UUID_PATTERN.test(principalId)) {
    throw new Error('principalId must be a UUID');
  }
  const adminsDirectory = path.join(keyDirectory, 'admins');
  if (
    (await readJsonIfPresent(path.join(adminsDirectory, `${principalId}.public.json`))) !== null
  ) {
    return false;
  }
  try {
    await fs.unlink(path.join(adminsDirectory, `${principalId}.keypair.json`));
    return true;
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') return false;
    throw err;
  }
}
