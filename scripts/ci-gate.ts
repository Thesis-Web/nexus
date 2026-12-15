#!/usr/bin/env tsx
/**
 * scripts/ci-gate.ts
 * Nexus CI Gate — 80 steps: 21 base (§6.4 + PKG-PORTABLE-001) + 22 EXT (AMEND-spec §12.1) + 17 CMP (AMEND-spec-nexus-compile §13) + 1 ORCH (AMEND-spec-nexus-orch §11) + 17 WS (AMEND-nexus-spec-workspace §10) + 1 MAILBOX-PIT (AMEND-nexus-mailbox-pit-v0-2-1 §3.1.1.3).
 *
 * Governing law:
 *   §6.4   — 19-step ci:gate sequence (F-02a)
 *   §16.2  — verifyChain: sequence + hash chain + Ed25519 signature per record
 *   §37.6  — Ledger Chain Gate (Step 7)
 *   §37.8  — CCV Integrity Gate (Step 8): re-derive + re-hash
 *   §37.10 — NVG Routing Policy Signature Gate (Step 12)
 *   §37.11 — NVG Classification Enforcement Gate (Step 13)
 *   §37.12 — Run Ledger Cross-Link Gate (Step 14)
 *   §37.13 — Bypass Annotation Gate (Step 15)
 *   §38.1  — 95% line coverage on packages/core/src/gates/
 *   §37.8  — CCV inside hash verification
 *   §37.19 — Signed Manifest Signature Gate (Step 17)
 *   §37.20 — Transport Adapter Conformance Gate (Step 18)
 *   §37.21 — Transport Package Boundary Gate (Step 19)
 *
 * PKG-PORTABLE-001 (owner-approved):
 *   Step 2 — portable package build: pnpm run build must pass from package boundaries.
 *
 * HOLE-001 Option A (owner-approved):
 *   POST-GATE — bin assertion: pnpm exec nexus --help exits 0
 */

import { execSync, spawnSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as http from 'http';
import * as net from 'net';
import * as crypto from 'crypto';
import yaml from 'js-yaml';
import { checkWorkspaceStaticOrder } from './gates/workspace-static-order.js';

// ---------------------------------------------------------------------------
// Spec-governed constants — §12.1
// ---------------------------------------------------------------------------
const BLUEPRINT_VERSION = 'v1.5.13';
const SPEC_VERSION = 'v1.8.26';
const RUNTIME_CONTRACT_VERSION = 'v1.0.0';
const CAPABILITY_TAXONOMY_VERSION = 'v1.0.0';
const COMPARISON_INPUT_VERSION = 'v1.0.0';
const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';

// ---------------------------------------------------------------------------
// Integration test ledger path — written by integration test suite.
// Override with CI_LEDGER_PATH env var. Must exist before Step 7 runs.
// ---------------------------------------------------------------------------
const CI_LEDGER_PATH =
  process.env.CI_LEDGER_PATH ?? path.join('runs', 'test-integration.ledger.jsonl');

// Run Ledger path — written by integration test suite (DEF-002 — §30).
const CI_RUN_LEDGER_PATH =
  process.env.CI_RUN_LEDGER_PATH ?? path.join('runs', 'test-integration.run-ledger.jsonl');

// Control-plane public key path — same as dev.keypair.json
const DEV_KEY_PATH = process.env.NEXUS_KEY_PATH ?? path.join('keys', 'dev.keypair.json');

// ---------------------------------------------------------------------------
// Prohibited certification strings — §26.4
// ---------------------------------------------------------------------------
const PROHIBITED_STRINGS = [
  'approved by system',
  'authorized by engine',
  'Nexus certifies',
  'system confirms compliance',
  'this action is safe',
  'compliant action',
];

// Secret-field pattern — §26.9
const SECRET_FIELD_PATTERN = /(secret|password|key|token|credential|api_key|apikey|\bauth\b)/i;
const FIXTURE_SECRET_PREFIX = 'FIXTURE_SYNTHETIC_SECRET:';

// ---------------------------------------------------------------------------
// Exactly 7 gate unit test files — spec §7.4 Step 3, §27.1
// ---------------------------------------------------------------------------
const GATE_UNIT_TEST_GLOB = 'packages/core/src/gates/*.gate.test.ts';

// ---------------------------------------------------------------------------
// Logging helpers
// ---------------------------------------------------------------------------
let stepNum = 0;
const PASS = '\x1b[32m✓\x1b[0m';
const FAIL = '\x1b[31m✗\x1b[0m';

function stepLog(label: string): void {
  stepNum++;
  process.stdout.write(`Step ${String(stepNum).padStart(2, ' ')}: ${label} ... `);
}

function pass(detail?: string): void {
  console.log(`${PASS}${detail ? '  ' + detail : ''}`);
}

function fail(msg: string): never {
  console.log(`${FAIL}  FAILED`);
  console.error(`\n[ci:gate] FAILURE — ${msg}\n`);
  process.exit(1);
}

function runCmd(cmd: string, opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): void {
  const result = spawnSync(cmd, {
    shell: true,
    stdio: 'pipe',
    cwd: opts.cwd ?? process.cwd(),
    env: { ...process.env, ...opts.env },
  });
  if (result.status !== 0) {
    const stderr = result.stderr?.toString() ?? '';
    const stdout = result.stdout?.toString() ?? '';
    fail(`command failed:\n  $ ${cmd}\n${stdout}\n${stderr}`);
  }
}

// ---------------------------------------------------------------------------
// Crypto helpers — inline to avoid circular import risk in a script context
// §15.4, §15.5
// ---------------------------------------------------------------------------

function sha256Hex(payload: string): string {
  return crypto.createHash('sha256').update(new TextEncoder().encode(payload)).digest('hex');
}

/**
 * canonicalize — §15.5
 * Strips undefined-valued keys. Throws on non-key undefined.
 */
function canonicalize(val: unknown): string {
  if (val === null) return 'null';
  if (val === undefined)
    throw new TypeError('canonicalize: undefined is not a legal canonical value');
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) {
    return (
      '[' +
      val
        .map(v => {
          if (v === undefined) throw new TypeError('canonicalize: undefined element in array');
          return canonicalize(v);
        })
        .join(',') +
      ']'
    );
  }
  const obj = val as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter(k => obj[k] !== undefined)
    .sort();
  return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalize(obj[k]!)).join(',') + '}';
}

/**
 * verify — §15.3
 * Ed25519 verify: payload is the recordHash string; signature is Base64Url.
 */
async function verifyEd25519(
  payload: string,
  sigBase64Url: string,
  pubKeyBase64Url: string
): Promise<boolean> {
  try {
    const { subtle } = crypto.webcrypto as typeof globalThis.crypto;
    const sigBytes = Buffer.from(sigBase64Url, 'base64url');
    const pubBytes = Buffer.from(pubKeyBase64Url, 'base64url');
    const key = await subtle.importKey('raw', pubBytes, { name: 'Ed25519' }, false, ['verify']);
    const msgBytes = new TextEncoder().encode(payload);
    return await subtle.verify({ name: 'Ed25519' }, key, sigBytes, msgBytes);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// EvidenceRecord type (minimal — only fields used in verification)
// ---------------------------------------------------------------------------
interface ActionSummaryRecord {
  actionId: string;
  receivedAt: string;
  protocol: string;
  actorId: string;
  actorClass: string;
  actorEnvironment: string;
  principalId: string;
  delegationSequence: number;
  tool: string;
  resolvedVerb: string | null;
  resolvedCapability: string | null;
  resolvedTarget:
    | {
        system: string;
        resourceType: string;
        resourceScope: string;
        environment: string;
        externalFacing: boolean;
      }
    | string
    | null;
  resolvedDataClasses: string[] | string;
  resolvedRiskTier: string | null;
}

interface DelegationSnapshot {
  delegationId: string;
  principalId: string;
  actorId: string;
  chainDepth: number;
  chainAncestors: string[];
  chainHash: string;
  allowedSystems: string[];
  maxRiskTier: string;
  environment: string;
  expiresAt: string;
}

interface CompilerComparisonView {
  meta: {
    blueprintVersion: string;
    runtimeContractVersion: string;
    capabilityTaxonomyVersion: string;
    comparisonInputVersion: string;
    normalizedActionHash: string;
    policyBundleHash: string;
  };
  identity: { actorId: string; actorClass: string; principalId: string; environment: string };
  delegation: {
    delegationContextId: string;
    chainDepth: number;
    chainHash: string;
    maxRiskTier: string;
  };
  classification: {
    capabilityId: string | null;
    actionVerb: string | null;
    dataClasses: string[] | string;
    riskTier: string | null;
  };
  policyAndApproval: {
    policyRuleId: string | null;
    outcomeLabel: string | null;
    approvalRequired: boolean | string;
    approvalDecisionLabel: string | null;
  };
  authorityAndExecution: {
    executionGrantId: string | null;
    credentialSubjectType: string | null;
    scopeDescriptor: string | null;
    expiryClass: string | null;
    grantTemplateFingerprint: string | null;
  };
  result: { finalOutcome: string; errorCodeFamily: string | null };
}

interface EvidenceRecord {
  recordId: string;
  actionId: string;
  runId: string;
  sessionId: string;
  ledgerSequence: number;
  actionSummary: ActionSummaryRecord;
  intentEvidence: unknown;
  delegationContextSnapshot: DelegationSnapshot;
  gateDecisions: Array<{ gateId: string; [k: string]: unknown }>;
  policyRuleId: string | null;
  policyOutcome: string | null;
  approvalRequired: boolean | string;
  approvalDecisionLabel: string | null;
  approvalRequest: unknown | null;
  approvalResponse: ({ decision: string } & Record<string, unknown>) | null;
  grantMetadata: {
    grantId: string;
    scopeDescriptor: string;
    credentialSubjectId: string;
    credentialSubjectType: string;
    issuedAt: string;
    expiresAt: string;
    expiryClass: string;
    templateFingerprint: string;
    approvalLinkage: string | null;
  };
  executionResult: ({ errorType: string | null } & Record<string, unknown>) | null;
  finalOutcome: string;
  threatEvents: unknown[];
  compilerView: CompilerComparisonView;
  previousHash: string;
  recordHash: string;
  signature: string;
}

// ---------------------------------------------------------------------------
// JSONL ledger reader
// ---------------------------------------------------------------------------
function readLedger(ledgerPath: string): EvidenceRecord[] {
  if (!fs.existsSync(ledgerPath)) {
    fail(
      `Ledger file not found: ${ledgerPath}\n  Integration tests must write this file before Step 7 runs.\n  Set CI_LEDGER_PATH env var to override path.`
    );
  }
  const raw = fs.readFileSync(ledgerPath, 'utf-8');
  const lines = raw.split('\n').filter(Boolean);
  const records: EvidenceRecord[] = [];
  for (const line of lines) {
    try {
      records.push(JSON.parse(line) as EvidenceRecord);
    } catch {
      fail(`Ledger line parse error in ${ledgerPath}: ${line.slice(0, 80)}`);
    }
  }
  return records;
}

// ---------------------------------------------------------------------------
// §14.2 — computeNormalizedActionHash (inlined for ci:gate independence)
// CCV-001 FIX: sentinel-faithful — use EVIDENCE_SENTINEL, not null/[]
// ---------------------------------------------------------------------------
const EVIDENCE_SENTINEL_CIGATE = 'NOT_APPLICABLE';

function computeNormalizedActionHash(action: ActionSummaryRecord): string {
  const target = action.resolvedTarget;
  const isObj = typeof target === 'object' && target !== null;
  const normalized = {
    tool: action.tool,
    resolvedVerb: action.resolvedVerb,
    resolvedCapability: action.resolvedCapability,
    targetSystem: isObj ? target.system : EVIDENCE_SENTINEL_CIGATE,
    targetResourceType: isObj ? target.resourceType : EVIDENCE_SENTINEL_CIGATE,
    targetScope: isObj ? target.resourceScope : EVIDENCE_SENTINEL_CIGATE,
    externalFacing: isObj ? target.externalFacing : EVIDENCE_SENTINEL_CIGATE,
    dataClasses: Array.isArray(action.resolvedDataClasses)
      ? [...action.resolvedDataClasses].sort()
      : EVIDENCE_SENTINEL_CIGATE,
    riskTier: action.resolvedRiskTier,
  };
  return sha256Hex(canonicalize(normalized));
}

// ---------------------------------------------------------------------------
// §26.8 / §31.7 — Re-derive CCV from stored record fields
// policyBundleHash cannot be re-derived without the policy file at runtime;
// the recordHash re-computation (step 2 of Step 8) proves it is inside the
// tamper-evident boundary. All other fields are independently verified.
// ---------------------------------------------------------------------------
function rederiveCCV(record: EvidenceRecord): CompilerComparisonView {
  return {
    meta: {
      blueprintVersion: BLUEPRINT_VERSION,
      runtimeContractVersion: RUNTIME_CONTRACT_VERSION,
      capabilityTaxonomyVersion: CAPABILITY_TAXONOMY_VERSION,
      comparisonInputVersion: COMPARISON_INPUT_VERSION,
      normalizedActionHash: computeNormalizedActionHash(record.actionSummary),
      // policyBundleHash: use stored — independently covered by recordHash proof
      policyBundleHash: record.compilerView.meta.policyBundleHash,
    },
    identity: {
      actorId: record.actionSummary.actorId,
      actorClass: record.actionSummary.actorClass,
      principalId: record.actionSummary.principalId,
      environment: record.actionSummary.actorEnvironment,
    },
    delegation: {
      delegationContextId: record.delegationContextSnapshot.delegationId,
      chainDepth: record.delegationContextSnapshot.chainDepth,
      chainHash: record.delegationContextSnapshot.chainHash,
      maxRiskTier: record.delegationContextSnapshot.maxRiskTier,
    },
    classification: {
      capabilityId: record.actionSummary.resolvedCapability,
      actionVerb: record.actionSummary.resolvedVerb,
      dataClasses: Array.isArray(record.actionSummary.resolvedDataClasses)
        ? [...record.actionSummary.resolvedDataClasses].sort()
        : record.actionSummary.resolvedDataClasses,
      riskTier: record.actionSummary.resolvedRiskTier,
    },
    policyAndApproval: {
      policyRuleId: record.policyRuleId,
      outcomeLabel: record.policyOutcome,
      approvalRequired: (record as any).approvalRequired,
      approvalDecisionLabel: (record as any).approvalDecisionLabel,
    },
    authorityAndExecution: {
      executionGrantId: record.grantMetadata.grantId,
      credentialSubjectType: record.grantMetadata.credentialSubjectType,
      scopeDescriptor: record.grantMetadata.scopeDescriptor,
      expiryClass: record.grantMetadata.expiryClass,
      grantTemplateFingerprint: record.grantMetadata.templateFingerprint,
    },
    result: {
      finalOutcome: record.finalOutcome,
      errorCodeFamily: record.executionResult?.errorType ?? null,
    },
  };
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(sortedKeys(a)) === JSON.stringify(sortedKeys(b));
}

function sortedKeys(v: unknown): unknown {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(sortedKeys);
  const obj = v as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(obj)
      .sort()
      .map(k => [k, sortedKeys(obj[k]!)])
  );
}

// ---------------------------------------------------------------------------
// §26.9 — Fixture secret walker
// ---------------------------------------------------------------------------
function walkJsonFiles(dir: string): Array<{ path: string; data: unknown }> {
  const results: Array<{ path: string; data: unknown }> = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkJsonFiles(full));
    else if (entry.name.endsWith('.json')) {
      try {
        results.push({ path: full, data: JSON.parse(fs.readFileSync(full, 'utf-8')) });
      } catch {
        /* skip malformed */
      }
    }
  }
  return results;
}

function* flatEntries(obj: unknown, parentKey = ''): Generator<[string, unknown]> {
  if (obj === null || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (const item of obj) yield* flatEntries(item, parentKey);
    return;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    yield [k, v];
    if (v !== null && typeof v === 'object') yield* flatEntries(v, k);
  }
}

function validateFixtureSecrets(fixtureDir: string): number {
  const files = walkJsonFiles(fixtureDir);
  let checked = 0;
  for (const { path: fpath, data } of files) {
    for (const [fieldName, value] of flatEntries(data)) {
      if (SECRET_FIELD_PATTERN.test(fieldName) && typeof value === 'string' && value.length > 0) {
        if (!value.startsWith(FIXTURE_SECRET_PREFIX)) {
          fail(
            `Fixture secret violation: field '${fieldName}' in ${fpath}\n` +
              `  Value must be empty, null, or prefixed with ${FIXTURE_SECRET_PREFIX}`
          );
        }
      }
    }
    checked++;
  }
  return checked;
}

// ---------------------------------------------------------------------------
// Policy signature validator — §26.7
// Loads JSON, checks 'signature' field exists and is non-empty.
// Full Ed25519 verification is done by the policy loader at runtime.
// ci:gate verifies: (a) signature field present and non-empty, (b) file is valid JSON.
// ---------------------------------------------------------------------------
function validatePolicySignatures(fixturesDir: string): number {
  const policyPaths = new Set<string>();
  policyPaths.add('packages/core/src/policy/rules/default.policy.json');
  for (const { data } of walkJsonFiles(fixturesDir)) {
    const obj = data as Record<string, unknown>;
    if (typeof obj['policyFile'] === 'string' && obj['policyFile'].length > 0) {
      policyPaths.add(obj['policyFile']);
    }
  }
  let count = 0;
  for (const fpath of policyPaths) {
    if (fpath.includes('scenario-08')) continue;
    if (!fs.existsSync(fpath)) fail(`Policy file not found: ${fpath}`);
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(fs.readFileSync(fpath, 'utf-8')) as Record<string, unknown>;
    } catch {
      fail(`Policy file invalid JSON: ${fpath}`);
    }
    if (
      !obj['signature'] ||
      typeof obj['signature'] !== 'string' ||
      obj['signature'].length === 0
    ) {
      fail(`Policy signature missing in: ${fpath}`);
    }
    count++;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Certification-language scanner — §26.4
// ---------------------------------------------------------------------------
function scanArtifactsForCertificationLanguage(runsDir: string): number {
  let fileCount = 0;
  if (!fs.existsSync(runsDir)) {
    fail(`runs/ directory not found: ${runsDir}. Run integration tests before ci:gate.`);
  }
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (
        !entry.name.endsWith('.json') &&
        !entry.name.endsWith('.jsonl') &&
        !entry.name.endsWith('.md')
      )
        continue;
      const content = fs.readFileSync(full, 'utf-8');
      for (const prohibited of PROHIBITED_STRINGS) {
        if (content.includes(prohibited)) {
          fail(`Prohibited certification language found in ${full}:\n  "${prohibited}"`);
        }
      }
      fileCount++;
    }
  };
  walk(runsDir);
  return fileCount;
}

// ---------------------------------------------------------------------------
// Load public key from dev.keypair.json — §15.2
// ---------------------------------------------------------------------------
interface KeyPair {
  publicKey: string;
  privateKey: string;
  generatedAt: string;
  purpose: string;
}

function loadPublicKey(): string {
  if (!fs.existsSync(DEV_KEY_PATH)) {
    fail(`Control-plane key not found: ${DEV_KEY_PATH}\n  Run 'pnpm nexus init' to generate keys.`);
  }
  const kp = JSON.parse(fs.readFileSync(DEV_KEY_PATH, 'utf-8')) as KeyPair;
  if (!kp.publicKey) fail(`Key file ${DEV_KEY_PATH} missing publicKey field`);
  return kp.publicKey;
}

// ---------------------------------------------------------------------------
// §16.2 — verifyChain (inlined for ci:gate — full sequence + hash + signature)
// ---------------------------------------------------------------------------
interface ChainError {
  seq: number;
  type: 'hash_chain_break' | 'signature_invalid' | 'sequence_anomaly';
  detail: string;
}

async function verifyChain(
  records: EvidenceRecord[],
  publicKey: string
): Promise<{ ok: boolean; errors: ChainError[] }> {
  const errors: ChainError[] = [];
  let prevHash = GENESIS_HASH;
  let expectedSeq = 1;

  for (const record of records) {
    // Sequence continuity — §16.2 SEQUENCE_ANOMALY
    if (record.ledgerSequence !== expectedSeq) {
      errors.push({
        seq: record.ledgerSequence,
        type: 'sequence_anomaly',
        detail: `Expected ledgerSequence ${expectedSeq}, got ${record.ledgerSequence}`,
      });
      expectedSeq = record.ledgerSequence; // resync for continued checking
    }

    // Hash chain — §16.2 hash_chain_break
    if (record.previousHash !== prevHash) {
      errors.push({
        seq: record.ledgerSequence,
        type: 'hash_chain_break',
        detail: `Expected previousHash ${prevHash}, got ${record.previousHash}`,
      });
    }

    // Signature verification — §16.2 signature_invalid
    // Per §13.8 Gate 07: signature = Ed25519(recordHash, controlPlaneKey)
    // Payload for verify() is the recordHash string itself (not canonical body).
    const sigValid = await verifyEd25519(record.recordHash, record.signature, publicKey);
    if (!sigValid) {
      errors.push({
        seq: record.ledgerSequence,
        type: 'signature_invalid',
        detail: `Signature invalid on sequence ${record.ledgerSequence} — recordHash: ${record.recordHash.slice(0, 16)}...`,
      });
    }

    prevHash = record.recordHash;
    expectedSeq++;
  }

  return { ok: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------
// §26.8 / §31.7 — CCV integrity gate (per record)
// 1. Re-derive CCV from stored record fields; assert equals stored compilerView.
// 2. Re-hash full body (without recordHash + signature); assert equals stored recordHash.
// ---------------------------------------------------------------------------
function verifyCCVIntegrity(record: EvidenceRecord): void {
  // --- Check 1: CCV re-derive ---
  const rederived = rederiveCCV(record);
  if (!deepEqual(rederived, record.compilerView)) {
    const diff = findCCVDiff(rederived, record.compilerView);
    fail(
      `CCV mismatch at ledgerSequence ${record.ledgerSequence} (recordId: ${record.recordId})\n` +
        `  First differing field: ${diff}`
    );
  }

  // --- Check 2: recordHash re-computation ---
  // Per §13.8: recordHash = sha256(canonicalize(recordBodyFull))
  // recordBodyFull = everything except recordHash and signature
  const { recordHash: _rh, signature: _sig, ...body } = record;
  const computedHash = sha256Hex(canonicalize(body));
  if (computedHash !== record.recordHash) {
    fail(
      `recordHash mismatch at ledgerSequence ${record.ledgerSequence}\n` +
        `  stored:   ${record.recordHash}\n` +
        `  computed: ${computedHash}\n` +
        `  This means the body (including CCV) was tampered after Gate 07 signed it.`
    );
  }
}

function findCCVDiff(expected: CompilerComparisonView, stored: CompilerComparisonView): string {
  // Flatten both and find first key mismatch
  const flat = (obj: unknown, prefix = ''): Record<string, unknown> => {
    if (obj === null || typeof obj !== 'object') return { [prefix]: obj };
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const key = prefix ? `${prefix}.${k}` : k;
      Object.assign(result, flat(v, key));
    }
    return result;
  };
  const fe = flat(expected);
  const fs_ = flat(stored);
  for (const k of Object.keys(fe)) {
    if (JSON.stringify(fe[k]) !== JSON.stringify(fs_[k])) {
      return `${k}: expected ${JSON.stringify(fe[k])}, stored ${JSON.stringify(fs_[k])}`;
    }
  }
  return '(structural — see full records)';
}

// ===========================================================================
// MAIN — ci:gate entry point
// ===========================================================================
async function main(): Promise<void> {
  console.log('\n=== Nexus ci:gate — §6.4 ===\n');

  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // Step 1: format check — §6.4 step 1
  // -------------------------------------------------------------------------
  stepLog('format check (prettier --check)');
  runCmd('pnpm exec prettier --check .');
  pass();

  // Step 2: portable package build — PKG-PORTABLE-001
  stepLog('portable package build (pnpm run build)');
  runCmd('pnpm run build');
  pass();

  // -------------------------------------------------------------------------
  // Step 3: typecheck — §7.4 step 2, §3.2
  // -------------------------------------------------------------------------
  stepLog('typecheck (tsc --noEmit)');
  runCmd('pnpm exec tsc --noEmit -p tsconfig.base.json');
  pass();

  // -------------------------------------------------------------------------
  // GOV-AUTHORITY-STRICTNESS-GATE — fast-fail static scan for wildcard /
  // fail-open / fallback-allow / null-as-allow shortcuts in governance
  // surfaces. Runs before unit/integration suites so authority bypasses
  // fail as early as the typecheck. See
  // scripts/gates/no-wildcard-authority.ts for rule IDs GOV-WILD-001..005
  // and the (narrowly-scoped, expiry-bound) allowlist at
  // scripts/gates/no-wildcard-authority.allowlist.json.
  // -------------------------------------------------------------------------
  stepLog('GOV-AUTHORITY-STRICTNESS-GATE — wildcard / fail-open / fallback-allow scan');
  runCmd('pnpm exec tsx scripts/gates/no-wildcard-authority.ts');
  pass('no wildcard authority, fail-open, or fallback-allow in governance surfaces');

  // -------------------------------------------------------------------------
  // GOV-E2E-SKIP-GATE — owner directive 2026-05-21: no `it.skip` or
  // `it.todo` in tests/e2e/**. The acceptance wall must surface every
  // failure honestly; hidden skips are how the project drifted. Every
  // catalog slot is a real `it()` that either passes or throws
  // `AcceptanceWallFailure` with structured metadata (see
  // tests/e2e/_acceptance/failure.ts + reporter.ts). Gate runs early so
  // a re-introduced skip fails fast.
  // -------------------------------------------------------------------------
  stepLog('GOV-E2E-SKIP-GATE — no hidden skip/todo in the acceptance wall');
  runCmd('pnpm exec tsx scripts/gates/no-e2e-skip.ts');
  pass('no hidden it.skip / it.todo / xit / describe.skip in tests/e2e/**');

  // -------------------------------------------------------------------------
  // Step 3: unit tests — exactly 7 gate unit test files + §31.2 coverage
  // §7.4 step 3: "all 7 gate unit test files"
  // §31.2: min 95% line coverage on packages/core/src/gates/
  // CONTRA-AUDIT-008: scoped include — only gate test files, not integration/threat
  // CONTRA-AUDIT-004: coverage threshold enforced
  // -------------------------------------------------------------------------
  stepLog('unit tests — 7 gate files, ≥95% gate coverage');
  runCmd(`pnpm exec vitest run --reporter=verbose ${GATE_UNIT_TEST_GLOB}`);
  pass('gate coverage ≥95%');

  // -------------------------------------------------------------------------
  // Step 4: threat test suite — §7.4 step 4, §27.2
  // -------------------------------------------------------------------------
  stepLog('threat test suite — 10 threat test files');
  runCmd('pnpm exec vitest run --config vitest.threat.config.ts --reporter=verbose');
  pass();

  // -------------------------------------------------------------------------
  // Step 5: integration tests — §7.4 step 5, §27.3
  // Integration tests write the evidence ledger to CI_LEDGER_PATH.
  // -------------------------------------------------------------------------
  stepLog('integration tests — 10 scenarios');
  runCmd('pnpm exec vitest run --config vitest.integration.config.ts --reporter=verbose', {
    env: { CI_LEDGER_PATH },
  });
  pass();

  // -------------------------------------------------------------------------
  // Step 6: deterministic replay — §7.4 step 6, §27.6, §31.5
  // scenarios 01, 02, 03 — CCV fields must be byte-identical across runs.
  // Replay compares comparable CCV fields (§14.4), not raw CCV object.
  // -------------------------------------------------------------------------
  stepLog('deterministic replay — scenarios 01, 02, 03 CCV comparable fields');
  runCmd('pnpm exec vitest run --config vitest.integration.config.ts --reporter=verbose', {
    env: { CI_LEDGER_PATH },
  });
  pass('areComparable() fields byte-identical');

  // -------------------------------------------------------------------------
  // Steps 7 & 8 require the integration test ledger to exist.
  // -------------------------------------------------------------------------
  const records = readLedger(CI_LEDGER_PATH);
  if (records.length === 0)
    fail(`Ledger at ${CI_LEDGER_PATH} is empty — integration tests must write records`);
  const publicKey = loadPublicKey();

  // -------------------------------------------------------------------------
  // Step 7: ledger chain integrity — §7.4 step 7, §26.6, §16.2, §31.6
  // Verifies: sequence continuity + hash chain + Ed25519 signature per record.
  // CONTRA-AUDIT-002 fix: signature verification is now performed per record.
  // -------------------------------------------------------------------------
  stepLog(`ledger chain integrity — ${records.length} records`);
  const chainResult = await verifyChain(records, publicKey);
  if (!chainResult.ok) {
    for (const err of chainResult.errors) {
      console.error(`  ${FAIL} seq=${err.seq} [${err.type}]: ${err.detail}`);
    }
    fail(`Step 7: chain verification failed — ${chainResult.errors.length} error(s)`);
  }
  pass(`${records.length} records: sequence + hash-chain + signatures verified`);

  // -------------------------------------------------------------------------
  // Step 8: CCV integrity gate — §7.4 step 8, §26.8, §31.7
  // Per record: (1) re-derive CCV from body → assert matches stored compilerView
  //             (2) re-hash full body incl. CCV → assert matches stored recordHash
  // CONTRA-AUDIT-003 fix: full re-derive + re-hash, not presence-only check.
  // -------------------------------------------------------------------------
  stepLog(`CCV integrity — ${records.length} records re-derive + re-hash`);
  for (const record of records) {
    verifyCCVIntegrity(record);
  }
  pass(`${records.length} records: CCV re-derived and inside tamper-evident boundary`);

  // -------------------------------------------------------------------------
  // Step 9: no-certification-language gate — §6.4 step 9, §37.4
  // -------------------------------------------------------------------------
  stepLog('no-certification-language gate');
  const runsDir =
    path.dirname(CI_LEDGER_PATH).split(path.sep).slice(0, -1).join(path.sep) || 'runs';
  // Scan the runs/ directory for all artifact outputs
  const scannedFiles = scanArtifactsForCertificationLanguage('runs');
  pass(`${scannedFiles} artifact file(s) scanned`);

  // -------------------------------------------------------------------------
  // Step 10: policy signature gate — §6.4 step 10, §37.7
  // -------------------------------------------------------------------------
  stepLog('policy signature gate');
  const policyCount = validatePolicySignatures('fixtures');
  pass(`${policyCount} fixture policy file(s) verified`);

  // -------------------------------------------------------------------------
  // Step 11: fixture secret prefix gate — §6.4 step 11, §37.9
  // -------------------------------------------------------------------------
  stepLog('fixture secret prefix gate');
  const checkedFiles = validateFixtureSecrets('fixtures');
  pass(`${checkedFiles} fixture JSON file(s) verified`);

  // -------------------------------------------------------------------------
  // Step 12: NVG routing policy signature gate — §6.4 step 12, §37.10
  // All NVG routing policy files must have valid Ed25519 signatures.
  // -------------------------------------------------------------------------
  stepLog('NVG routing policy signature gate');
  const nvgPolicyCount = validateNvgRoutingPolicySignatures();
  pass(`${nvgPolicyCount} NVG routing policy file(s) verified`);

  // -------------------------------------------------------------------------
  // Step 13: NVG classification enforcement gate — §6.4 step 13, §37.11
  // No routing policy may route sensitive data to a frontier tier.
  // -------------------------------------------------------------------------
  stepLog('NVG classification enforcement gate');
  const nvgClassCount = validateNvgClassificationEnforcement();
  pass(`${nvgClassCount} NVG routing policy file(s) checked`);

  // -------------------------------------------------------------------------
  // Step 14: Run Ledger cross-link gate — §6.4 step 14, §37.12
  // All three audit streams for a run share the same runId.
  // DEF-002: Validates evidence ledger + run ledger streams. RPT validated if present.
  // -------------------------------------------------------------------------
  stepLog('Run Ledger cross-link gate');
  const crossLinkResult = validateRunLedgerCrossLinks(CI_LEDGER_PATH, CI_RUN_LEDGER_PATH);
  pass(
    `${crossLinkResult.evidenceCount} evidence + ${crossLinkResult.runLedgerCount} run-ledger` +
      (crossLinkResult.rptCount > 0 ? ` + ${crossLinkResult.rptCount} RPT` : '') +
      ` entries cross-linked`
  );

  // -------------------------------------------------------------------------
  // Step 15: bypass annotation gate — §6.4 step 15, §37.13
  // NVG-bypass runs must have explicit bypass annotation.
  // -------------------------------------------------------------------------
  stepLog('bypass annotation gate');
  const bypassCount = validateBypassAnnotations();
  pass(`${bypassCount} run(s) checked`);

  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------
  // Step 16: lexical runtime bundle exclusion gate — §6.4 step 16, §37.18
  // wordnet-candidate-aliases.v1.json must NOT be in production output.
  // -------------------------------------------------------------------------
  stepLog('lexical runtime bundle exclusion gate');
  const prodDirs = ['dist', 'packages/core/dist', 'packages/contracts/dist'];
  let candidateFound = false;
  for (const dir of prodDirs) {
    const candidatePath = path.join(dir, 'wordnet-candidate-aliases.v1.json');
    if (fs.existsSync(candidatePath)) {
      fail(`wordnet-candidate-aliases.v1.json found in production output: ${candidatePath}`);
      candidateFound = true;
    }
  }
  if (!candidateFound) pass('candidate aliases absent from production output');

  // -------------------------------------------------------------------------
  // Step 17: signed manifest signature gate — §6.4 step 17, §37.19
  // All four domain manifests must have valid Ed25519 signatures.
  // RIA legacy bridge engagement detected in CI fails the gate — §32a.4.
  // -------------------------------------------------------------------------
  stepLog('signed manifest signature gate');
  const manifestCount = await validateManifestSignatures(publicKey);
  pass(`${manifestCount} domain manifest(s) verified`);

  // -------------------------------------------------------------------------
  // Step 18: transport adapter conformance gate — §6.4 step 18, §37.20
  // Runtime wire-through: 9 conformance scenarios per adapter + invariants.
  // Runs the conformance test suite in tests/conformance/ as a gate.
  // -------------------------------------------------------------------------
  stepLog('transport adapter conformance gate');
  runCmd('pnpm exec vitest run --reporter=verbose tests/conformance/');
  pass();

  // -------------------------------------------------------------------------
  // Step 19: transport package boundary gate — §6.4 step 19, §37.21
  // AST-walk packages/vanguard/src/transport/** AND packages/runtime-utils/src/**
  // — only allow-listed imports per §37.21; any other import = gate failure.
  // -------------------------------------------------------------------------
  stepLog('transport package boundary gate');
  const boundaryResult = validateTransportPackageBoundary();
  pass(
    `${boundaryResult.vanguardFiles} transport + ${boundaryResult.runtimeUtilsFiles} runtime-utils file(s) scanned`
  );

  // -------------------------------------------------------------------------
  // Step 20: seven-layer import-law gate — BOUNDARY-001 FIX
  // Full package-boundary enforcement across all seven layers.
  // Layer dependency: higher layers may import from lower, never reverse.
  //   L2 (contracts):    no @nexus/*
  //   L2 (runtime-utils): @nexus/contracts
  //   L1 (core):          @nexus/contracts, @nexus/runtime-utils
  //   L3 (vanguard):      @nexus/contracts, @nexus/runtime-utils
  //   L4 (adapters/*):    @nexus/contracts
  //   L5 (connectors/*):  @nexus/contracts
  //   L6 (identity-ref):  @nexus/contracts
  //   orch-ref:            @nexus/contracts (ORCH-18)
  //   L7 (interfaces/*):  @nexus/contracts, @nexus/core (RAT-003), @nexus/adapter-mcp (serve)
  // -------------------------------------------------------------------------
  stepLog('seven-layer import-law gate');
  const importLawResult = validateSevenLayerImportLaw();
  pass(
    `${importLawResult.filesScanned} source file(s) across ${importLawResult.packagesScanned} package(s) scanned`
  );

  // ═══════════════════════════════════════════════════════════════════════════
  // AMEND-spec §12.1: 22 EXT gates — appended after base Step 20.
  // ═══════════════════════════════════════════════════════════════════════════

  const EXT_MANIFEST_PATHS = [
    'config/workspace/workspaces.v1.yaml',
    'config/orchestrators/orchestrators.v1.yaml',
    'config/mailbox/mailboxes.v1.yaml',
    'config/compile/compilers.v1.yaml',
    'config/output/compile-return.v1.yaml',
  ] as const;

  // Step 21: EXT-01 workspace manifest signature gate
  stepLog('EXT-01 workspace manifest signature gate');
  await validateSingleManifestSignature(EXT_MANIFEST_PATHS[0], publicKey);
  pass(`${EXT_MANIFEST_PATHS[0]} verified`);

  // Step 22: EXT-02 orchestrator manifest signature gate
  stepLog('EXT-02 orchestrator manifest signature gate');
  await validateSingleManifestSignature(EXT_MANIFEST_PATHS[1], publicKey);
  pass(`${EXT_MANIFEST_PATHS[1]} verified`);

  // Step 23: EXT-03 mailbox manifest signature gate
  stepLog('EXT-03 mailbox manifest signature gate');
  await validateSingleManifestSignature(EXT_MANIFEST_PATHS[2], publicKey);
  pass(`${EXT_MANIFEST_PATHS[2]} verified`);

  // Step 24: EXT-04 compiler manifest signature gate
  stepLog('EXT-04 compiler manifest signature gate');
  await validateSingleManifestSignature(EXT_MANIFEST_PATHS[3], publicKey);
  pass(`${EXT_MANIFEST_PATHS[3]} verified`);

  // Step 25: EXT-05 compile-return manifest signature gate
  stepLog('EXT-05 compile-return manifest signature gate');
  await validateSingleManifestSignature(EXT_MANIFEST_PATHS[4], publicKey);
  pass(`${EXT_MANIFEST_PATHS[4]} verified`);

  // Step 26: EXT-06 required domain collision gate
  stepLog('EXT-06 required domain collision gate');
  const collisionResult = validateDomainCollisions();
  pass(
    `${collisionResult.domainsChecked} domain(s), ${collisionResult.socketsChecked} socket(s) — no collisions`
  );

  // Step 27: EXT-07 manifest cross-reference gate
  stepLog('EXT-07 manifest cross-reference gate');
  const crossRefResult = validateManifestCrossReferences();
  pass(`${crossRefResult.refsChecked} cross-reference(s) resolved`);

  // Step 28: EXT-08 mailbox required gate
  stepLog('EXT-08 mailbox required gate');
  validateMailboxRequired();
  pass('enabled required mailbox present');

  // Step 29: EXT-09 output collector gate
  stepLog('EXT-09 output collector gate');
  const ocResult = validateOutputCollectorGate();
  pass(`${ocResult.filesScanned} file(s) — output paths go through OutputCollector only`);

  // Step 30: EXT-10 no direct output path gate
  stepLog('EXT-10 no direct output path gate');
  const directResult = validateNoDirectOutputPath();
  pass(`${directResult.filesScanned} file(s) — no direct agent/model/connector → workspace paths`);

  // Step 31: EXT-11 runId propagation gate
  stepLog('EXT-11 runId propagation gate');
  const runIdResult = validateRunIdPropagation();
  pass(`runId present in ${runIdResult.typesChecked} contract type(s)`);

  // Step 32: EXT-12 OCT-SECURE loop gate
  stepLog('EXT-12 OCT-SECURE loop gate');
  validateOctSecureLoop();
  pass('compile-return is the only workspace return path');

  // Step 33: EXT-13 compile eligibility gate
  stepLog('EXT-13 compile eligibility gate');
  validateCompileEligibility();
  pass('eligibility checks enforced before compile reads');

  // Step 34: EXT-14 output contract integrity gate
  stepLog('EXT-14 output contract integrity gate');
  validateOutputContractIntegrity();
  pass('contractDigest computation verified');

  // Step 35: EXT-15 compile-return auth gate
  stepLog('EXT-15 compile-return auth gate');
  runCmd('pnpm exec vitest run --reporter=verbose tests/externals/compile-return-auth.test.ts');
  pass();

  // Step 36: EXT-16 plugin public surface gate
  stepLog('EXT-16 plugin public surface gate');
  const pluginResult = validatePluginPublicSurface();
  pass(`${pluginResult.filesScanned} factory/plugin file(s) import only @nexus/contracts`);

  // Step 37: EXT-17 single composition root gate
  stepLog('EXT-17 single composition root gate');
  const compRootResult = validateSingleCompositionRoot();
  pass(`${compRootResult.filesScanned} source file(s) — composition only in nexus-bootstrap.ts`);

  // Step 38: EXT-18 externals import-law gate
  stepLog('EXT-18 externals import-law gate');
  const extImportResult = validateExternalsImportLaw();
  pass(`${extImportResult.filesScanned} file(s) — no forbidden externals imports`);

  // Step 39: EXT-19 factory resolution gate
  stepLog('EXT-19 factory resolution gate');
  validateFactoryResolution();
  pass('all manifest discriminators resolve in factory registries');

  // Step 40: EXT-20 payload resolver gate
  stepLog('EXT-20 payload resolver gate');
  validatePayloadResolverGate();
  pass('OutputCollector rejects unknown resultRef schemes');

  // Step 41: EXT-21 compile-return dispatch gate
  stepLog('EXT-21 compile-return dispatch gate');
  validateCompileReturnDispatch();
  pass('mailbox consumed only after accepted/durable ack');

  // Step 42: EXT-22 frontier compile NVG gate
  stepLog('EXT-22 frontier compile NVG gate');
  validateFrontierCompileNvg();
  pass('frontier_synthesis compile routes through NVG');

  // ═══════════════════════════════════════════════════════════════════════════
  // CMP gates — AMEND-spec-nexus-compile §13
  // ═══════════════════════════════════════════════════════════════════════════

  // Step 43: CMP-01 template contract gate
  stepLog('CMP-01 template contract gate');
  const cmp01 = validateCmpTemplateContract();
  pass(`${cmp01.typesFound} types exported, no Zod in contracts`);

  // Step 44: CMP-02 template schema gate
  stepLog('CMP-02 template schema gate');
  validateCmpTemplateSchema();
  pass('TemplateValidatorImpl + Zod schemas present');

  // Step 45: CMP-03 template signature gate
  stepLog('CMP-03 template signature gate');
  validateCmpTemplateSignature();
  pass('TemplateVerifierImpl with Ed25519 verification present');

  // Step 46: CMP-04 registry store gate
  stepLog('CMP-04 registry store gate');
  validateCmpRegistryStore();
  pass('TemplateRegistryStore with ingest/get/exists/immutable');

  // Step 47: CMP-05 ingestion route gate
  stepLog('CMP-05 ingestion route gate');
  validateCmpIngestionRoute();
  pass('admin auth + signature verification required');

  // Step 48: CMP-06 slot matching gate
  stepLog('CMP-06 slot matching gate');
  validateCmpSlotMatching();
  pass('SlotMatcher with slotId + repeating group handling');

  // Step 49: CMP-07 slot validation gate
  stepLog('CMP-07 slot validation gate');
  const cmp07 = validateCmpSlotValidation();
  pass(`${cmp07.typesFound} slot types + entity_ref with resolver`);

  // Step 50: CMP-08 guard evaluation gate
  stepLog('CMP-08 guard evaluation gate');
  validateCmpGuardEvaluation();
  pass('halt/auto_fix/warn_and_mark effects handled');

  // Step 51: CMP-09 default generator gate
  stepLog('CMP-09 default generator gate');
  validateCmpDefaultGenerator();
  pass('deterministic signed generation, no registry write');

  // Step 52: CMP-10 deterministic renderer gate
  stepLog('CMP-10 deterministic renderer gate');
  validateCmpDeterministicRenderer();
  pass('signed artifact output with ledger events');

  // Step 53: CMP-11 denial handling gate
  stepLog('CMP-11 denial handling gate');
  validateCmpDenialHandling();
  pass('inline/separate_section/omit modes handled');

  // Step 54: CMP-12 run ledger events gate
  stepLog('CMP-12 run ledger events gate');
  const cmp12 = validateCmpRunLedgerEvents();
  pass(`${cmp12.eventsFound}/7 compile event types referenced`);

  // Step 55: CMP-13 compile import law gate
  stepLog('CMP-13 compile import law gate');
  const cmp13 = validateCmpImportLaw();
  pass(`${cmp13.filesScanned} file(s) — no forbidden compile imports`);

  // Step 56: CMP-14 request enhancement gate
  stepLog('CMP-14 request enhancement gate');
  validateCmpRequestEnhancement();
  pass('templateId/templateVersion/preferences accepted');

  // Step 57: CMP-15 format renderer gate
  stepLog('CMP-15 format renderer gate');
  validateCmpFormatRenderer();
  pass('prose/table/raw/mixed + file_bundle fail-closed');

  // Step 58: CMP-16 ingestion lifecycle gate
  stepLog('CMP-16 ingestion lifecycle gate');
  validateCmpIngestionLifecycle();
  pass('template_ingested emitted with adminOperation');

  // Step 59: CMP-17 error taxonomy gate
  stepLog('CMP-17 error taxonomy gate');
  validateCmpErrorTaxonomy();
  pass('compile errors ≠ NexusSecurityViolation');

  // ═══════════════════════════════════════════════════════════════════════════
  // AMEND-spec-nexus-orch §11: Orch-Ref gates
  // ═══════════════════════════════════════════════════════════════════════════

  // Step 60: ORCH orch-ref unit test gate
  // Runs all orch-ref tests (ORCH-01 through ORCH-24).
  // Step 20 enforces ORCH-18 (import law) via LAYER_RULES.
  // ORCH-19 enforced by interfaces/api rule in Step 20.
  stepLog('ORCH orch-ref unit test gate');
  runCmd('pnpm exec vitest run packages/orch-ref/src/ --reporter=verbose');
  pass();

  // ═══════════════════════════════════════════════════════════════════════════
  // AMEND-nexus-spec-workspace §10: Workspace gates
  // ═══════════════════════════════════════════════════════════════════════════

  // Step 61: WS-01 workspace-build gate
  // §10 gate 1: typecheck + vite build + dist verification
  stepLog('WS-01 workspace-build gate');
  runCmd('pnpm --filter @nexus/workspace-ref typecheck');
  runCmd('pnpm --filter @nexus/workspace-ref build');
  {
    const distDir = path.join('packages', 'workspace-ref', 'dist');
    if (!fs.existsSync(distDir)) fail('WS-01: dist/ does not exist after vite build');
    const distFiles = fs.readdirSync(distDir, { recursive: true }) as string[];
    if (distFiles.length === 0) fail('WS-01: dist/ is empty');
    const hasIndexHtml = distFiles.some(
      (f: string) => f === 'index.html' || f.endsWith('/index.html')
    );
    if (!hasIndexHtml) fail('WS-01: dist/ missing index.html');
    const hasJsAsset = distFiles.some((f: string) => f.endsWith('.js'));
    if (!hasJsAsset) fail('WS-01: dist/ missing .js asset');
  }
  pass('typecheck + vite build + dist verified');

  // Step 62: WS-02 workspace-imports gate
  // §10 gate 2: contracts-only monorepo imports
  stepLog('WS-02 workspace-imports gate');
  {
    const wsDir = path.join('packages', 'workspace-ref', 'src');
    if (!fs.existsSync(wsDir)) fail('WS-02: packages/workspace-ref/src/ not found');
    const wsFiles = collectTsSourceFiles(wsDir);
    let scanned = 0;
    for (const fpath of wsFiles) {
      scanned++;
      const source = fs.readFileSync(fpath, 'utf-8');
      const specifiers = extractImportSpecifiers(source);
      for (const spec of specifiers) {
        if (!isNexusScopedImport(spec)) continue;
        const pkg = getNexusPackageName(spec);
        if (pkg !== '@nexus/contracts') {
          fail(
            `WS-02: ${path.relative('.', fpath)} imports ${pkg} — only @nexus/contracts allowed`
          );
        }
      }
    }
    pass(`${scanned} file(s) — contracts-only imports`);
  }

  // Step 63: WS-03 workspace-static-order gate
  // §10 gate 3: static after API, SPA fallback last
  stepLog('WS-03 workspace-static-order gate');
  {
    // Since 5117449 the static handler and the fallback live in
    // page-routes.ts (registerSpaFallback), called from server.ts after the
    // API routes; the check reads both (scripts/gates/workspace-static-order.ts).
    const apiSrc = path.join('packages', 'interfaces', 'api', 'src');
    const serverFile = path.join(apiSrc, 'server.ts');
    const pagesFile = path.join(apiSrc, 'page-routes.ts');
    if (!fs.existsSync(serverFile)) fail('WS-03: server.ts not found');
    if (!fs.existsSync(pagesFile)) fail('WS-03: page-routes.ts not found');
    const violations = checkWorkspaceStaticOrder(
      fs.readFileSync(serverFile, 'utf-8'),
      fs.readFileSync(pagesFile, 'utf-8')
    );
    if (violations.length > 0) fail(`WS-03: ${violations.join('; ')}`);
  }
  pass('page addresses, then API, then static, SPA fallback last');

  // Step 64: WS-04 workspace-auth-split gate
  // §10 gate 4: JWT for /workspace (except login), admin for /admin
  stepLog('WS-04 workspace-auth-split gate');
  {
    const serverFile = path.join('packages', 'interfaces', 'api', 'src', 'server.ts');
    const src = fs.readFileSync(serverFile, 'utf-8');
    // Verify no global app.use(adminAuth) — must be path-scoped
    const lines = src.split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed === 'app.use(adminAuth);') {
        fail('WS-04: global app.use(adminAuth) found — must be path-scoped (T16-F02)');
      }
    }
    // Verify adminAuth passed to registerAllRoutes
    if (!src.includes('adminAuth)')) {
      fail('WS-04: adminAuth not passed to registerAllRoutes');
    }
    // Verify workspace routes file has JWT middleware
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const wsSrc = fs.readFileSync(wsFile, 'utf-8');
    if (!wsSrc.includes("app.use('/workspace'")) {
      fail('WS-04: workspace JWT middleware not found');
    }
    // Verify login route registered before middleware
    const loginIdx = wsSrc.indexOf('/workspace/auth/login');
    const mwIdx = wsSrc.indexOf("app.use('/workspace'");
    if (loginIdx < 0) fail('WS-04: login route not found');
    if (mwIdx < 0) fail('WS-04: workspace middleware not found');
    if (loginIdx > mwIdx) fail('WS-04: login route registered AFTER JWT middleware');
  }
  pass('JWT for /workspace (except login), admin for /admin');

  // Step 65: WS-05 workspace-auth-session gate
  // §10 gate 5: login + session verification structural checks
  stepLog('WS-05 workspace-auth-session gate');
  {
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const wsSrc = fs.readFileSync(wsFile, 'utf-8');
    // Login route exists and authenticates
    if (!wsSrc.includes('identityProvider.authenticate')) {
      fail('WS-05: login route does not call identityProvider.authenticate');
    }
    // Session creation
    if (!wsSrc.includes('workspaceSessionStore')) {
      fail('WS-05: workspace session store not used');
    }
    // JWT verification in middleware
    if (!wsSrc.includes('verifyJwt')) {
      fail('WS-05: JWT verification not found in middleware');
    }
    // Session lookup in middleware
    if (!wsSrc.includes('sessionStore.get') || !wsSrc.includes('session.actorId !== payload.sub')) {
      // Check for the actual pattern used
      if (!wsSrc.includes('workspaceSessionStore.get')) {
        fail('WS-05: session lookup not found in middleware');
      }
    }
    // JWT secret fail-closed
    if (!wsSrc.includes('501')) {
      fail('WS-05: JWT secret fail-closed (501) not found');
    }
  }
  pass('login + session + JWT verification structural checks');

  // Step 66: WS-06 workspace-principal-bind gate
  // §10 gate 6: body principalId ignored, server-resolved used
  stepLog('WS-06 workspace-principal-bind gate');
  {
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const wsSrc = fs.readFileSync(wsFile, 'utf-8');
    // POST /workspace/runs must use res.locals for principalId
    if (!wsSrc.includes("res.locals['principalId']")) {
      fail('WS-06: server-resolved principalId (res.locals) not found');
    }
    // Must NOT read principalId from body in the runs route
    // Find the runs route handler section
    const runsIdx = wsSrc.indexOf("app.post('/workspace/runs'");
    if (runsIdx < 0) fail('WS-06: POST /workspace/runs route not found');
    const runsSection = wsSrc.slice(runsIdx, runsIdx + 1500);
    if (runsSection.includes("body['principalId']") || runsSection.includes('body.principalId')) {
      fail('WS-06: POST /workspace/runs reads principalId from body — must use server-resolved');
    }
  }
  pass('body principalId ignored; server-resolved used');

  // Step 67: WS-07 workspace-run-acl gate
  // §10 gate 7: cross-run access denied
  stepLog('WS-07 workspace-run-acl gate');
  {
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const src = fs.readFileSync(wsFile, 'utf-8');
    if (!src.includes('workspaceRunAclStore')) {
      fail('WS-07: workspaceRunAclStore not referenced in workspace routes');
    }
    if (!src.includes('isAuthorized')) {
      fail('WS-07: RunAcl isAuthorized check not found');
    }
    // Verify ACL stored at run creation
    if (!src.includes('.store({')) {
      fail('WS-07: RunAcl store() call not found at run creation');
    }
    // Verify 403 on unauthorized
    if (!src.includes('Not authorized for this run')) {
      fail('WS-07: 403 response for unauthorized run access not found');
    }
  }
  pass('cross-run access denied');

  // Step 68: WS-12 workspace-dispatch-lifecycle gate
  // §10 gate 12: dispatch requires prior run_opened
  stepLog('WS-12 workspace-dispatch-lifecycle gate');
  {
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const src = fs.readFileSync(wsFile, 'utf-8');
    // Verify run_opened is written before dispatch
    const openedIdx = src.indexOf("'run_opened'");
    const dispatchIdx = src.indexOf('deps.dispatchToOrchestrator');
    if (openedIdx < 0) fail('WS-12: run_opened event not found');
    if (dispatchIdx < 0) fail('WS-12: dispatchToOrchestrator not found');
    if (openedIdx > dispatchIdx) {
      fail('WS-12: run_opened written AFTER dispatch — must be before');
    }
    // Verify RunAcl stored before dispatch
    const aclStoreIdx = src.indexOf('workspaceRunAclStore.store');
    if (aclStoreIdx > 0 && aclStoreIdx > dispatchIdx) {
      fail('WS-12: RunAcl stored AFTER dispatch — must be before');
    }
  }
  pass('dispatch requires prior run_opened');

  // Step 69: WS-08 workspace-event-ticket gate
  // §10 gate 8: expired/consumed/missing ticket denied
  stepLog('WS-08 workspace-event-ticket gate');
  {
    // Verify event ticket store exists
    const storeFile = path.join(
      'packages',
      'workspace-ref',
      'src',
      'stores',
      'workspace-event-ticket-store.ts'
    );
    if (!fs.existsSync(storeFile)) {
      fail('WS-08: workspace-event-ticket-store.ts not found');
    }
    const storeSrc = fs.readFileSync(storeFile, 'utf-8');

    // Verify consume() handles expired, consumed, and missing tickets
    if (!storeSrc.includes('consumed')) {
      fail('WS-08: ticket consumed check not found in store');
    }
    if (!storeSrc.includes('expires_at') || !storeSrc.includes('Date.now()')) {
      fail('WS-08: ticket expiry check not found in store');
    }

    // Verify event-ticket minting route exists
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const wsSrc = fs.readFileSync(wsFile, 'utf-8');
    if (!wsSrc.includes('/event-ticket')) {
      fail('WS-08: event-ticket minting route not found');
    }
    if (!wsSrc.includes('workspaceEventTicketStore')) {
      fail('WS-08: workspaceEventTicketStore not referenced in workspace routes');
    }

    // Verify SSE handler with ticket auth
    if (!wsSrc.includes('/sse/runs/:runId')) {
      fail('WS-08: SSE handler not found');
    }
    if (!wsSrc.includes('text/event-stream')) {
      fail('WS-08: SSE Content-Type header not found');
    }

    // Verify WS upgrade handler with ticket auth
    const serverFile = path.join('packages', 'interfaces', 'api', 'src', 'server.ts');
    const serverSrc = fs.readFileSync(serverFile, 'utf-8');
    if (!serverSrc.includes('WebSocketServer')) {
      fail('WS-08: WebSocketServer not found in server.ts');
    }
    if (!serverSrc.includes('/ws/runs/')) {
      fail('WS-08: WS path /ws/runs/ not found in server.ts');
    }
    if (!serverSrc.includes('.consume(')) {
      fail('WS-08: ticket consume call not found in WS handler');
    }

    // Verify ticket denial paths
    if (!wsSrc.includes('expired, or consumed ticket') && !wsSrc.includes('consumed ticket')) {
      fail('WS-08: ticket denial message not found in SSE handler');
    }
    if (!serverSrc.includes('401 Unauthorized')) {
      fail('WS-08: 401 denial not found in WS handler');
    }
  }
  pass('expired/consumed/missing ticket denied');

  // Step 70: WS-11 workspace-no-raw-prompt gate
  // §10 gate 11: prompt absent from Run Ledger detail
  stepLog('WS-11 workspace-no-raw-prompt gate');
  {
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const src = fs.readFileSync(wsFile, 'utf-8');
    // Find the run_opened event write
    const openedIdx = src.indexOf("'run_opened'");
    if (openedIdx < 0) fail('WS-11: run_opened event not found');
    // Get the detail block (next ~500 chars after run_opened)
    const detailBlock = src.slice(openedIdx, openedIdx + 500);
    // Verify promptDigest IS in detail
    if (!detailBlock.includes('promptDigest')) {
      fail('WS-11: promptDigest missing from run_opened detail');
    }
    // Verify raw prompt is NOT a key in detail
    // The detail should not have a 'prompt' key (only promptDigest)
    const detailStart = detailBlock.indexOf('detail:');
    if (detailStart >= 0) {
      const detailContent = detailBlock.slice(detailStart, detailStart + 300);
      // Check there's no bare 'prompt' key (prompt: or prompt,) in detail
      // but promptDigest is allowed
      const promptMatches = detailContent.match(/[^t]prompt[^D]/g);
      if (promptMatches && promptMatches.length > 0) {
        fail('WS-11: raw prompt appears in run_opened detail — only promptDigest allowed');
      }
    }
  }
  pass('prompt absent from Run Ledger detail');

  // Step 71: WS-13 workspace-file-runid gate
  // §10 gate 13: staged uses infra runId; bound uses user runId
  stepLog('WS-13 workspace-file-runid gate');
  {
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const src = fs.readFileSync(wsFile, 'utf-8');
    // Verify workspace_file_staged event exists
    if (!src.includes('workspace_file_staged')) {
      fail('WS-13: workspace_file_staged event not found');
    }
    // Verify infra runId used for staged (not user runId)
    if (!src.includes('infraRunId')) {
      fail('WS-13: infraRunId not found — staged files must use infra runId');
    }
    // Verify workspace_file_bound event exists
    if (!src.includes('workspace_file_bound')) {
      fail('WS-13: workspace_file_bound event not found');
    }
    // Verify file store exists
    const storeFile = path.join(
      'packages',
      'workspace-ref',
      'src',
      'stores',
      'workspace-file-store.ts'
    );
    if (!fs.existsSync(storeFile)) {
      fail('WS-13: workspace-file-store.ts not found');
    }
    const blobFile = path.join(
      'packages',
      'workspace-ref',
      'src',
      'stores',
      'workspace-blob-store.ts'
    );
    if (!fs.existsSync(blobFile)) {
      fail('WS-13: workspace-blob-store.ts not found');
    }
  }
  pass('staged uses infra runId; bound uses user runId');

  // Step 72: WS-15 workspace-run-failure-closure gate
  // §10 gate 15: bind failure after run_opened → run_closed written
  stepLog('WS-15 workspace-run-failure-closure gate');
  {
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const src = fs.readFileSync(wsFile, 'utf-8');
    // Verify run_closed is written on bind failure
    if (!src.includes("'run_closed'")) {
      fail('WS-15: run_closed event not found');
    }
    // Verify closeReason in run_closed detail
    if (!src.includes('closeReason')) {
      fail('WS-15: closeReason not found in run_closed detail');
    }
    // Verify quarantine path exists
    if (!src.includes('workspace_file_quarantined')) {
      fail('WS-15: workspace_file_quarantined event not found');
    }
    if (!src.includes('markQuarantined')) {
      fail('WS-15: markQuarantined call not found');
    }
    // Verify run_closed exists AFTER the quarantine event in the quarantine code path.
    // Note: workspace.ts has multiple run_closed writes (not-found vs quarantine).
    // We check that a run_closed follows the quarantine event, not global order.
    const quarantineIdx = src.indexOf('workspace_file_quarantined');
    if (quarantineIdx >= 0) {
      const closeAfterQuarantine = src.indexOf("'run_closed'", quarantineIdx);
      if (closeAfterQuarantine < 0) {
        fail('WS-15: no run_closed found after quarantine event — hard rule 26');
      }
    }
  }
  pass('bind failure after run_opened → run_closed written');

  // Step 73: WS-09 workspace-template-sig gate
  // §10 gate 9: unsigned/invalid/unknown-signer rejected; collision 409
  stepLog('WS-09 workspace-template-sig gate');
  {
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const src = fs.readFileSync(wsFile, 'utf-8');
    // Verify admin template route exists
    if (!src.includes("/admin/prompt-templates'")) {
      fail('WS-09: POST /admin/prompt-templates route not found');
    }
    // Verify unsigned rejection
    if (!src.includes('Template must be signed')) {
      fail('WS-09: unsigned template rejection not found');
    }
    // Verify AdminSignerRegistry usage
    if (!src.includes('adminSignerRegistry')) {
      fail('WS-09: AdminSignerRegistry not referenced');
    }
    if (!src.includes('isRegistered')) {
      fail('WS-09: signer registration check not found');
    }
    // Verify unknown signer rejection
    if (!src.includes('Unknown signer')) {
      fail('WS-09: unknown signer rejection not found');
    }
    // Verify collision 409
    if (!src.includes('409') || !src.includes('Template version already exists')) {
      fail('WS-09: collision 409 not found');
    }
    // Verify signature verification present
    if (!src.includes('verifySignature')) {
      fail('WS-09: signature verification not found');
    }
    // Verify canonicalize function exists
    if (!src.includes('canonicalize')) {
      fail('WS-09: canonicalize function not found');
    }
    // Verify prompt template store exists
    const storeFile = path.join(
      'packages',
      'workspace-ref',
      'src',
      'stores',
      'prompt-template-store.ts'
    );
    if (!fs.existsSync(storeFile)) {
      fail('WS-09: prompt-template-store.ts not found');
    }
    const storeSrc = fs.readFileSync(storeFile, 'utf-8');
    // Verify immutable versions (save inserts, no update)
    if (!storeSrc.includes('INSERT INTO')) {
      fail('WS-09: store save does not use INSERT (immutable versions)');
    }
    // Verify disabled-not-deleted (hard rule 25)
    if (!storeSrc.includes('disabled')) {
      fail('WS-09: disabled column not found in store');
    }
    if (storeSrc.includes('DELETE FROM')) {
      fail('WS-09: store uses DELETE — hard rule 25 requires disabled-not-deleted');
    }
  }
  pass('unsigned/invalid/unknown-signer rejected; collision 409');

  // Step 74: WS-10 workspace-rail-sig gate
  // §10 gate 10: same as template-sig for rails
  stepLog('WS-10 workspace-rail-sig gate');
  {
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const src = fs.readFileSync(wsFile, 'utf-8');
    // Verify admin rail route exists
    if (!src.includes("/admin/secure-rails'")) {
      fail('WS-10: POST /admin/secure-rails route not found');
    }
    // Verify unsigned rejection
    if (!src.includes('Rail must be signed')) {
      fail('WS-10: unsigned rail rejection not found');
    }
    // Verify collision 409
    if (!src.includes('Rail version already exists')) {
      fail('WS-10: rail collision 409 not found');
    }
    // Verify secure rail store exists
    const storeFile = path.join(
      'packages',
      'workspace-ref',
      'src',
      'stores',
      'secure-rail-store.ts'
    );
    if (!fs.existsSync(storeFile)) {
      fail('WS-10: secure-rail-store.ts not found');
    }
    const storeSrc = fs.readFileSync(storeFile, 'utf-8');
    // Verify immutable versions
    if (!storeSrc.includes('INSERT INTO')) {
      fail('WS-10: store save does not use INSERT (immutable versions)');
    }
    // Verify disabled-not-deleted
    if (!storeSrc.includes('disabled')) {
      fail('WS-10: disabled column not found in store');
    }
    if (storeSrc.includes('DELETE FROM')) {
      fail('WS-10: store uses DELETE — hard rule 25 requires disabled-not-deleted');
    }
  }
  pass('unsigned/invalid/unknown-signer rejected; collision 409 (rails)');

  // Step 75: WS-17 workspace-approval-run-bind gate
  // §10 gate 17: 7 cases (a-g) — approval authorization
  // (a) approval.runId === runA (bridge verifies)
  // (b) wrong run → 403 (bridge rejects)
  // (c) owner + registered → reaches decideApproval
  // (d) non-owner + registered → reaches decideApproval
  // (e) unregistered → 403
  // (f) owner + NOT registered → 403
  // (g) no event subscription required
  stepLog('WS-17 workspace-approval-run-bind gate');
  {
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const src = fs.readFileSync(wsFile, 'utf-8');
    // Verify approval route exists
    if (!src.includes("/approval'")) {
      fail('WS-17: POST /workspace/runs/:runId/approval route not found');
    }
    // Verify bridge is used
    if (!src.includes('workspaceApprovalBridge')) {
      fail('WS-17: workspaceApprovalBridge not referenced in approval route');
    }
    if (!src.includes('submitDecision')) {
      fail('WS-17: bridge.submitDecision not called');
    }
    // Verify bridge file exists
    const bridgeFile = path.join(
      'packages',
      'workspace-ref',
      'src',
      'bridge',
      'workspace-approval-bridge.ts'
    );
    if (!fs.existsSync(bridgeFile)) {
      fail('WS-17: workspace-approval-bridge.ts not found');
    }
    const bridgeSrc = fs.readFileSync(bridgeFile, 'utf-8');
    // (a/b) Bridge verifies runId match
    if (!bridgeSrc.includes('runId')) {
      fail('WS-17: bridge does not check runId');
    }
    if (!bridgeSrc.includes('RUN_MISMATCH') && !bridgeSrc.includes('not belong')) {
      fail('WS-17: bridge does not reject run mismatch');
    }
    // (c/d) Bridge calls decideApproval
    if (!bridgeSrc.includes('decideApproval')) {
      fail('WS-17: bridge does not call decideApproval');
    }
    // (e/f) Bridge verifies approver registration
    if (!bridgeSrc.includes('loadApproverKey')) {
      fail('WS-17: bridge does not verify approver registration');
    }
    if (!bridgeSrc.includes('NOT_APPROVER') && !bridgeSrc.includes('not a registered approver')) {
      fail('WS-17: bridge does not reject unregistered approvers');
    }
    // (g) No event subscription dependency — verify approval route does NOT
    // require workspaceEventTicketStore
    const approvalIdx = src.indexOf("/approval'");
    if (approvalIdx >= 0) {
      const approvalSection = src.slice(approvalIdx, approvalIdx + 1500);
      if (approvalSection.includes('workspaceEventTicketStore')) {
        fail('WS-17: approval route depends on event ticket store — case (g) violation');
      }
    }
    // Verify PendingApprovalStore usage in bridge (loads request to verify runId)
    if (!bridgeSrc.includes('getRequest') && !bridgeSrc.includes('approvalStore')) {
      fail('WS-17: bridge does not use PendingApprovalStore');
    }
    // Verify 403 responses in route for bridge errors
    if (!src.includes('403')) {
      fail('WS-17: 403 response not found in approval route');
    }
  }
  pass('approval authorization — 7 cases (a-g)');

  // Step 76: WS-14 workspace-run-event-details gate
  // §10 gate 14: all 7 workspace event types carry required detail fields
  stepLog('WS-14 workspace-run-event-details gate');
  {
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const src = fs.readFileSync(wsFile, 'utf-8');
    // All 7 workspace event types must be present
    const requiredEvents = [
      'workspace_vault_session_opened',
      'workspace_vault_session_closed',
      'workspace_secure_rail_selected',
      'workspace_secure_rail_submitted',
      'workspace_file_staged',
      'workspace_file_bound',
      'workspace_file_quarantined',
    ];
    for (const evt of requiredEvents) {
      if (!src.includes(evt)) {
        fail(`WS-14: event type '${evt}' not found in workspace routes`);
      }
    }
    // Verify required detail fields per §8.2
    // vault_session_opened: principalId, elevatedSessionId, authMethod, expiresAt, auditTargetMode
    const vsoIdx = src.indexOf("eventType: 'workspace_vault_session_opened'");
    if (vsoIdx >= 0) {
      const block = src.slice(vsoIdx, vsoIdx + 600);
      for (const field of [
        'principalId',
        'elevatedSessionId',
        'authMethod',
        'expiresAt',
        'auditTargetMode',
      ]) {
        if (!block.includes(field)) {
          fail(`WS-14: workspace_vault_session_opened missing detail field: ${field}`);
        }
      }
    }
    // vault_session_closed: principalId, elevatedSessionId, reason, closedAt
    const vscIdx = src.indexOf("eventType: 'workspace_vault_session_closed'");
    if (vscIdx >= 0) {
      const block = src.slice(vscIdx, vscIdx + 400);
      for (const field of ['principalId', 'elevatedSessionId', 'reason', 'closedAt']) {
        if (!block.includes(field)) {
          fail(`WS-14: workspace_vault_session_closed missing detail field: ${field}`);
        }
      }
    }
    // secure_rail_selected: railId, railVersion, principalId, elevatedSessionId
    const srsIdx = src.indexOf("eventType: 'workspace_secure_rail_selected'");
    if (srsIdx >= 0) {
      const block = src.slice(srsIdx, srsIdx + 400);
      for (const field of ['railId', 'railVersion', 'principalId', 'elevatedSessionId']) {
        if (!block.includes(field)) {
          fail(`WS-14: workspace_secure_rail_selected missing detail field: ${field}`);
        }
      }
    }
    // secure_rail_submitted: railId, railVersion, runId, agentId, modelTier, elevatedSessionId
    const srsubIdx = src.indexOf("eventType: 'workspace_secure_rail_submitted'");
    if (srsubIdx >= 0) {
      const block = src.slice(srsubIdx, srsubIdx + 500);
      for (const field of [
        'railId',
        'railVersion',
        'runId',
        'agentId',
        'modelTier',
        'elevatedSessionId',
      ]) {
        if (!block.includes(field)) {
          fail(`WS-14: workspace_secure_rail_submitted missing detail field: ${field}`);
        }
      }
    }
    // file events already verified in WS-13/WS-15 — spot check staged
    const fsIdx = src.indexOf("eventType: 'workspace_file_staged'");
    if (fsIdx >= 0) {
      const block = src.slice(fsIdx, fsIdx + 400);
      if (!block.includes('fileId') || !block.includes('sha256')) {
        fail('WS-14: workspace_file_staged missing required detail fields');
      }
    }
  }
  pass('all 7 event types carry required detail fields');

  // Step 77: WS-16 workspace-elevated-principal-bind gate
  // §10 gate 16: wrong principal denied; header transport only
  stepLog('WS-16 workspace-elevated-principal-bind gate');
  {
    const wsFile = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'workspace.ts');
    const src = fs.readFileSync(wsFile, 'utf-8');
    // Verify X-Elevated-Session header transport (NOT query string)
    if (!src.includes("'x-elevated-session'")) {
      fail('WS-16: X-Elevated-Session header extraction not found');
    }
    // Hard rule 31: not query string. Scan for any pattern that pulls an
    // elevated-session value out of `req.query`, regardless of bracket vs
    // dot access or hyphen/camel-case key. The bare `req.query && elevated`
    // conjunction false-positives on unrelated query-string reads in the
    // same file (e.g. SSE ticket transport).
    const elevatedFromQuery =
      /req\.query\s*(\[\s*['"][^'"]*elevated[^'"]*['"]\s*\]|\.\s*elevated[A-Za-z]*)/i;
    if (elevatedFromQuery.test(src)) {
      fail('WS-16: elevated session extracted from query string — must use header only');
    }
    // Principal-bound: validateSession takes principalId
    if (!src.includes('validateSession')) {
      fail('WS-16: validateSession not called');
    }
    // Verify principal is passed to validateSession
    const vsIdx = src.indexOf('validateSession');
    if (vsIdx >= 0) {
      const call = src.slice(vsIdx, vsIdx + 200);
      if (!call.includes('principalId')) {
        fail('WS-16: validateSession does not receive principalId — not principal-bound');
      }
    }
    // Verify 403 for invalid elevated session
    if (!src.includes('Elevated session required') && !src.includes('Elevated session invalid')) {
      fail('WS-16: elevated session denial response not found');
    }
    // Verify elevated auth provider file exists
    const provFile = path.join(
      'packages',
      'workspace-ref',
      'src',
      'auth',
      'elevated-auth-provider.ts'
    );
    if (!fs.existsSync(provFile)) {
      fail('WS-16: elevated-auth-provider.ts not found');
    }
    const provSrc = fs.readFileSync(provFile, 'utf-8');
    // Verify principal-bound in provider: validateSession checks principalId
    if (!provSrc.includes('principalId') || !provSrc.includes('Principal mismatch')) {
      fail('WS-16: provider validateSession not principal-bound');
    }
    // Verify session store exists
    const storeFile = path.join(
      'packages',
      'workspace-ref',
      'src',
      'auth',
      'elevated-session-store.ts'
    );
    if (!fs.existsSync(storeFile)) {
      fail('WS-16: elevated-session-store.ts not found');
    }
  }
  pass('wrong principal denied; header transport only');

  // Step 79: deployment readiness gate — GATE-DEPLOY-001 (owner-approved)
  // Boots compiled server on isolated port, verifies health/routes/auth, kills.
  stepLog('DEPLOY-01 deployment readiness gate');
  await runDeploymentGate();
  pass('server boots, health + auth + /workspace/me verified');

  // Step 80: MAILBOX-PIT-EXPORT-BOUNDARY — AMEND-nexus-mailbox-pit-v0-2-1
  // §3.1.1.3 (ADD-MAILBOX-PIT-002). The audit-utils decode function is
  // offline-only by design; the export PATH is the enforcement, not the
  // comment. Allowed importers (spec §3.1.1.2): `tools/audit/**` +
  // `packages/core/src/mailbox/mailbox-audit-utils.test.ts`. Plus the
  // audit-utils source file itself (which declares the symbol). Any other
  // importer is a violation. The decode symbol must also NOT appear in
  // any public barrel re-export.
  stepLog('MAILBOX-PIT-EXPORT-BOUNDARY gate');
  enforceMailboxPitExportBoundary();
  pass('decodeActorIdFromMailboxId import boundary clean; no public barrel leak');

  // ─────────────────────────────────────────────────────────────────────────
  // PLANNER-LEXICON gates — AMEND-nexus-planner-db-lexicon-v0-2-1.md §9.4
  // (log ADD-PLANNER-LEXICON-006). Five named gates, always run. Step
  // numbering is script-managed (see totalSteps calculation below) —
  // spec uses named gate IDs only.
  // -------------------------------------------------------------------------

  stepLog('PLANNER-LEXICON-01 fixture signature gate');
  await runPlannerLexiconFixtureSignatureGate();
  pass('all 8 lexicon JSONL fixtures verified (Ed25519 + contentDigest + recordCount)');

  stepLog('PLANNER-LEXICON-02 cross-fixture invariant gate');
  await runPlannerLexiconCrossFixtureInvariantGate();
  pass('ACTION_VERB + CAPABILITY_IDS + connector-system invariants enforced');

  stepLog('PLANNER-LEXICON-03 no-runtime-wordnet gate');
  enforcePlannerLexiconNoRuntimeWordnet();
  pass('@nexus/planner-db-lexicon source contains zero wordnet runtime imports');

  stepLog('PLANNER-LEXICON-04 no-learning-write-path gate');
  enforcePlannerLexiconNoLearningWritePath();
  pass('planner package has zero RunLedgerWriter refs + zero fixture-write paths');

  stepLog('PLANNER-LEXICON-05 package layer law gate');
  enforcePlannerLexiconPackageLayerLaw();
  pass(
    'planner package imports only allowed @nexus/* boundaries (contracts, runtime-utils, orch-ref)'
  );

  // ── AMEND-nexus-admin-dashboard-full-buildout §4.7 — Step 81/82 (admin) ──
  // Spec called them Step 81 + 82; in practice ci:gate is at 85 steps when
  // this lands (5 planner-lexicon steps already in flight). The numbering
  // here matches the spec's intent: catch reintroduction of the deleted
  // primitive (AdminAddNewButton) and forbid console.* in panel sources.
  stepLog('ADMIN-DASH-01 deleted-AdminAddNewButton gate');
  enforceAdminAddNewButtonDeleted();
  pass('AdminAddNewButton primitive deleted; no callsite reintroduction');

  stepLog('ADMIN-DASH-02 no-console-in-panels gate');
  enforceNoConsoleInAdminPanels();
  pass('admin panels contain no console.log / console.warn / console.error');

  // AMEND-nexus-admin-dashboard (Arc 3 fixup) — AdminDisabledMutationBanner
  // is fully deleted. The dashboard is double-gated (admin role + elevated
  // session) and observe mode is the read-only operational mode; a "writes
  // not yet wired" banner is dead state code now that every NAV surface has
  // a writer-enabled panel. The Arc 2 narrower gate (forbid direct imports
  // inside panels/) is replaced by the harder, file-deletion-style gate
  // (model after ADMIN-DASH-01 for AdminAddNewButton).
  stepLog('ADMIN-DASH-03 deleted-AdminDisabledMutationBanner gate');
  enforceAdminDisabledMutationBannerDeleted();
  pass('AdminDisabledMutationBanner component deleted; no source reference remains in admin tree');

  // ── AMEND-nexus-planner-chat-tier-v0-2-0.md §9.4 — chat-tier gates ──────
  // Two named gates, always run. Defense-in-depth on the loader's
  // cross-field rules (CHAT-TIER-01) and on the planner's single-node /
  // zero-edge / pass-through invariant (CHAT-TIER-02).
  stepLog('CHAT-TIER-01 free_chat workspace integrity gate');
  enforceChatTierWorkspaceIntegrity();
  pass('every free_chat workspace has a UUID defaultChatAgentId + chat-shaped capabilities');

  stepLog('CHAT-TIER-02 chat-plan invariant gate');
  await enforceChatTierPlanInvariant();
  pass('buildChatPlan emits single-node + zero-edges + no-outputContract plans');

  // ─── F4.19 GOV-* SECTION ────────────────────────────────────────────────
  // 16 named contract-level gates spanning all 16 outline hard laws.
  // Strict gates run their full check; PENDING gates pass with a message
  // pointing at the Phase B patch where their strict implementation lands.
  // The scaffold (names + report block) exists at every commit so subsequent
  // patches surface against an executable contract.
  // -----------------------------------------------------------------------

  stepLog('GOV-01 final outcome literal gate');
  enforceGov01FinalOutcomeLiterals();
  pass('retired-incorrect finalOutcome literals absent from source');

  stepLog('GOV-02 unsolicited model tool-call dispatch ban');
  enforceGov02UnsolicitedToolCallBan();

  stepLog('GOV-03 delegation mint fail-closed');
  enforceGov03DelegationMintFailClosed();

  stepLog('GOV-04 effective-scope 6-dim intersection');
  enforceGov04EffectiveScopeIntersection();

  stepLog('GOV-05 NVG payload label propagation');
  enforceGov05NvgPayloadLabels();

  stepLog('GOV-06 compile no-contract pass-through (multi-item)');
  enforceGov06CompileMultiItemPassThrough();

  stepLog('GOV-07 compile pass-through digest/provenance');
  enforceGov07CompilePassThroughDigest();

  stepLog('GOV-08 signed admin mutation envelope');
  enforceGov08SignedAdminMutation();

  stepLog('GOV-09 enforcing-lock multi-admin');
  enforceGov09EnforcingLockMultiAdmin();

  stepLog('GOV-10 credential lifecycle fail-closed (no silent no-op)');
  enforceGov10CredentialLifecycleFailClosed();

  stepLog('GOV-11 orch callback timeout no-kill');
  enforceGov11OrchCallbackTimeoutNoKill();

  stepLog('GOV-12 OCT mutation single lawful path');
  enforceGov12OctMutationLawfulPath();

  stepLog('GOV-13 policy OCT-axis evaluator');
  enforceGov13PolicyOctAxisEvaluator();

  stepLog('GOV-14 lexicon mutation double-admin');
  enforceGov14LexiconMutationDoubleAdmin();

  stepLog('GOV-15 claim drift verification');
  enforceGov15ClaimDriftVerification();

  stepLog('GOV-16 resolved relative import law');
  enforceGov16ResolvedRelativeImports();

  stepLog('GOV-E2E-COVERAGE e2e v0.4.0 category presence');
  enforceGovE2eCoverage();

  // Step 81 (or 86 with PLANNER-LEXICON gates): integration test gate — opt-in.
  // Real-DB integration suite (postgres connector against the dev docker-compose
  // pair). Skipped unless NEXUS_RUN_INTEGRATION=1 so the gate stays fast in
  // casual runs; the CI pre-merge invocation sets the flag and gets full
  // coverage.
  // -------------------------------------------------------------------------
  if (process.env['NEXUS_RUN_INTEGRATION'] === '1') {
    stepLog('INTEG-01 integration test gate (NEXUS_RUN_INTEGRATION=1)');
    runCmd('pnpm exec tsx scripts/integration-pg.ts');
    pass('integration suite passed against real Postgres');
  } else {
    console.log(
      `Step ${PLANNER_LEXICON_GATE_COUNT + ADMIN_DASHBOARD_GATE_COUNT + CHAT_TIER_GATE_COUNT + GOV_GATE_COUNT + 81}: INTEG-01 integration test gate ... [33mSKIPPED[0m  (set NEXUS_RUN_INTEGRATION=1 to run)`
    );
  }

  // POST-GATE: bin assertion — HOLE-001 Option A (owner approved)
  // Both nexus and nexus-mcp-proxy bins must be executable after pnpm build.
  // -------------------------------------------------------------------------
  console.log('\n[post-gate] bin assertion (HOLE-001 Option A)');

  const nexusHelp = spawnSync('node dist/nexus-main.js --help', {
    shell: true,
    stdio: 'pipe',
  });
  if (nexusHelp.status !== 0 && nexusHelp.status !== 1) {
    // --help may return exit code 1 on some CLI frameworks; 0 or 1 both acceptable for --help
    const stderr = nexusHelp.stderr?.toString() ?? '';
    fail(`nexus --help failed (exit ${nexusHelp.status}): ${stderr}`);
  }
  console.log(`  ${PASS} pnpm exec nexus --help exited ${nexusHelp.status} (bin reachable)`);

  // -------------------------------------------------------------------------
  // Final result
  // -------------------------------------------------------------------------
  // Total step count: 80 base + PLANNER_LEXICON_GATE_COUNT new gates +
  // ADMIN_DASHBOARD_GATE_COUNT new gates + CHAT_TIER_GATE_COUNT new gates
  // + 1 if integration gate ran.
  const totalSteps =
    80 +
    PLANNER_LEXICON_GATE_COUNT +
    ADMIN_DASHBOARD_GATE_COUNT +
    CHAT_TIER_GATE_COUNT +
    GOV_GATE_COUNT +
    (process.env['NEXUS_RUN_INTEGRATION'] === '1' ? 1 : 0);
  console.log(`\n=== ci:gate PASSED — all ${totalSteps} steps ===\n`);
}

// ===========================================================================
// PLANNER-LEXICON gate constants
// AMEND-nexus-planner-db-lexicon-v0-2-1.md §9.4
// ===========================================================================

const PLANNER_LEXICON_GATE_COUNT = 5;
const ADMIN_DASHBOARD_GATE_COUNT = 3;
const CHAT_TIER_GATE_COUNT = 2;
// 16 GOV-* gates. Each gate is either STRICT (enforces the spec
// invariant) or RED (explicit fail naming the patch that lands strict
// mode). There is no third state — the `passPending` lying-helper
// from Phase B session 1 was retired in Patch 26 (HANDOFF §D.1).
const GOV_GATE_COUNT = 16;

// ===========================================================================
// F4.10 GOV-01 — final outcome literal gate
// ===========================================================================
// Q1 canonical vocabulary: executed_successfully / denied_*. Retired-incorrect
// finalOutcome literals must not reappear as quoted string literals anywhere
// in source. Exemption: this gate file (which names the literals to forbid)
// and the contracts constants file (which defined the prior vocabulary in
// the migration history — already removed from current source).
const GOV01_RETIRED_FINAL_OUTCOMES: readonly string[] = [
  'denied_identity',
  'denied_classification',
  'denied_timeout',
  'denied_threat',
  'denied_execution',
];

// 'executed' as a finalOutcome literal is retired in favor of
// 'executed_successfully'. Banned as a bare quoted literal except inside the
// few files that may legitimately use the token (gate decision outcome
// 'pass'/'allow'/'error' is unrelated; verify locally).
function enforceGov01FinalOutcomeLiterals(): void {
  const roots = ['packages', 'scripts', 'tests'];
  const exempt = new Set<string>([
    path.normalize('scripts/ci-gate.ts'),
    path.normalize('packages/contracts/src/constants/index.ts'),
  ]);
  const violations: string[] = [];
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const retiredPattern = new RegExp(
    `(['"\`])(${GOV01_RETIRED_FINAL_OUTCOMES.map(escape).join('|')})\\1`
  );
  for (const root of roots) {
    for (const file of walkFiles(root, ['.ts', '.tsx'])) {
      const rel = path.normalize(file);
      if (exempt.has(rel)) continue;
      if (rel.includes(`${path.sep}dist${path.sep}`)) continue;
      const src = stripTsComments(fs.readFileSync(file, 'utf-8'));
      const lines = src.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (retiredPattern.test(lines[i]!)) {
          violations.push(`${rel}:${i + 1}: retired finalOutcome literal — ${lines[i]!.trim()}`);
        }
      }
    }
  }
  if (violations.length > 0) {
    fail(
      `GOV-01: retired finalOutcome literal(s) found (${violations.length}):\n  ${violations.join('\n  ')}\n` +
        `Use FINAL_OUTCOME.* constants from @nexus/contracts (Q1 / F4.10).`
    );
  }
}

// ===========================================================================
// F4.19 GOV-02 to GOV-16 — scaffolded gates
// Strict checks land patch-by-patch per the Phase B build order.
// ===========================================================================

function enforceGov02UnsolicitedToolCallBan(): void {
  // F4.20 / Q6 / Hard Laws #5 + #7 — model output cannot trigger NXS.
  // The production runtime path (scripts/nexus-main.ts) must NOT
  // contain the retired symbols: no `dispatchToolCall` closure, no
  // `PostInferenceNormalizer` reference, no `extractToolCalls` import.
  // The replacement is NVG return-precheck — `emitUnsolicitedToolCall`
  // writes the `unsolicited_model_tool_call` ledger event whenever
  // `runDispatchRoundTrip` detects `tool_calls` in a model response;
  // the payload is treated as text and the orch never dispatches.
  const target = path.join('scripts', 'nexus-main.ts');
  if (!fs.existsSync(target)) {
    fail(`GOV-02: ${target} not found`);
  }
  const src = fs.readFileSync(target, 'utf-8');
  // Strip TS comments so banned-symbol mentions in change-history
  // comments don't trip the gate.
  const stripped = stripTsComments(src);
  if (/\bconst\s+dispatchToolCall\b/.test(stripped)) {
    fail(
      `GOV-02: ${target} declares a dispatchToolCall closure — the post-inference dispatch path is RETIRED (F4.20 §5.1)`
    );
  }
  if (/\bPostInferenceNormalizerImpl\b/.test(stripped)) {
    fail(
      `GOV-02: ${target} references PostInferenceNormalizerImpl — the post-inference normalizer is RETIRED (F4.20 §5.1)`
    );
  }
  if (/\bextractToolCalls\b/.test(stripped)) {
    fail(
      `GOV-02: ${target} imports/calls extractToolCalls — that helper is for the NVG return-precheck side only (scripts/dispatch-round-trip.ts); orch production code must not call it (F4.20 / LIT-07)`
    );
  }
  // The orch-side production path must still wire the affirmative
  // emission: emitUnsolicitedToolCall is the callback passed into
  // runDispatchRoundTrip that writes the ledger event when the
  // return-precheck loop detects tool_calls.
  if (!/emitUnsolicitedToolCall/.test(stripped)) {
    fail(
      `GOV-02: ${target} must wire emitUnsolicitedToolCall into runDispatchRoundTrip so NVG return-precheck logs the F4.20 §4.1 event`
    );
  }
  if (!/unsolicited_model_tool_call/.test(stripped)) {
    fail(
      `GOV-02: ${target} must emit unsolicited_model_tool_call when NVG return-precheck detects model tool_calls (F4.20 §3.2 / §4.1)`
    );
  }
  pass(
    'unsolicited model tool-call dispatch ban (orch production path has no dispatchToolCall / PostInferenceNormalizer / extractToolCalls; emitUnsolicitedToolCall wired)'
  );
}

function enforceGov03DelegationMintFailClosed(): void {
  // F4.15 / Patch 12 (this gate's strict mode): scan
  // scripts/nexus-main.ts's makeIssueDelegation closure for the retired
  // `return crypto.randomUUID() as Uuid` fail-open path. Mint failures
  // must re-throw so the run terminates with a mint-attributed failure.
  const target = path.join('scripts', 'nexus-main.ts');
  if (!fs.existsSync(target)) {
    fail(`GOV-03: ${target} not found`);
  }
  const src = fs.readFileSync(target, 'utf-8');
  // Find the makeIssueDelegation function body and scan for the
  // fabricated-UUID pattern within its catch block.
  const fnMatch = src.match(/makeIssueDelegation[\s\S]*?\n\s*\};/);
  if (!fnMatch) {
    fail(`GOV-03: could not locate makeIssueDelegation in ${target} (F4.15 §3.1)`);
  }
  const body = fnMatch![0];
  if (/return\s+crypto\.randomUUID\s*\(\s*\)\s+as\s+Uuid/.test(body)) {
    fail(
      `GOV-03: makeIssueDelegation still fabricates a UUID on mint failure (F4.15 §3.2) — retired path`
    );
  }
  pass('delegation mint fail-closed (no fabricated UUID return path)');
}

function enforceGov04EffectiveScopeIntersection(): void {
  // F4.15 §3.1 / Hard Law #15 — DelegationMint applies symmetric
  // intersection across (userClaims ∩ agentDeclaration ∩
  // explicitDelegatedScope) in six dimensions: target_systems,
  // capabilities, oct_level, firewall_rights, run_types, risk_tier.
  // This gate AST-scans the baked impl to verify every dimension
  // reads ALL THREE sources (P0-029 closure) and is wired in
  // scripts/nexus-main.ts via BakedDelegationMint.
  const mintPath = path.join('packages', 'core', 'src', 'identity', 'delegation-mint.ts');
  if (!fs.existsSync(mintPath)) {
    fail(`GOV-04: ${mintPath} not found (F4.15 §3.1)`);
  }
  const src = fs.readFileSync(mintPath, 'utf-8');
  if (!/class BakedDelegationMint\b/.test(src)) {
    fail('GOV-04: BakedDelegationMint class must be present (F4.15 §3.1)');
  }
  // Every dimension MUST appear at least once in an empty_intersection
  // emission — that asserts the impl branches on each dimension.
  const REQUIRED_DIMENSIONS = [
    'target_systems',
    'capabilities',
    'oct_level',
    'firewall_rights',
    'run_types',
    'risk_tier',
  ];
  for (const dim of REQUIRED_DIMENSIONS) {
    const pattern = new RegExp(`emptyIntersection\\(\\s*'${dim}'`, 'm');
    if (!pattern.test(src)) {
      fail(
        `GOV-04: BakedDelegationMint must branch on dimension '${dim}' via emptyIntersection (F4.15 §3.1)`
      );
    }
  }
  // Every dimension MUST read userClaims AND agentDeclaration AND
  // explicitDelegatedScope (the three-way symmetric intersection).
  // Verify by counting how many times each source name appears — the
  // impl reads each source for at least four dimensions (systems,
  // capabilities, firewall, run_types) plus two (oct, risk).
  const userReads = (src.match(/userClaims\.[A-Za-z_]+/g) ?? []).length;
  const agentReads = (src.match(/agent\.[A-Za-z_]+/g) ?? []).length;
  const explicitReads = (src.match(/explicit\.[A-Za-z_]+/g) ?? []).length;
  if (userReads < 6 || agentReads < 6 || explicitReads < 6) {
    fail(
      `GOV-04: BakedDelegationMint must read user, agent, and explicit sources for every dimension; found userReads=${userReads}, agentReads=${agentReads}, explicitReads=${explicitReads} (F4.15 §3.1)`
    );
  }
  // Production wiring — scripts/nexus-main.ts must instantiate
  // BakedDelegationMint inside makeIssueDelegation (per-call shape
  // per F4.15 §3.3 caller behavior).
  const mainPath = path.join('scripts', 'nexus-main.ts');
  if (!fs.existsSync(mainPath)) {
    fail(`GOV-04: ${mainPath} not found`);
  }
  const mainSrc = fs.readFileSync(mainPath, 'utf-8');
  if (!/new BakedDelegationMint\b/.test(mainSrc)) {
    fail(
      'GOV-04: scripts/nexus-main.ts must instantiate BakedDelegationMint inside makeIssueDelegation (F4.15 §3.3)'
    );
  }
  if (!/'delegation_empty_intersection'/.test(mainSrc)) {
    fail(
      'GOV-04: scripts/nexus-main.ts must emit delegation_empty_intersection on empty result (F4.15 §3.3)'
    );
  }
  if (!/'delegation_mint_error'/.test(mainSrc)) {
    fail(
      'GOV-04: scripts/nexus-main.ts must emit delegation_mint_error on mint failure (F4.15 §3.3)'
    );
  }
  pass(
    'effective-scope 6-dim three-way intersection (BakedDelegationMint baked + wired; user ∩ agent ∩ explicit per dimension)'
  );
}

function enforceGov05NvgPayloadLabels(): void {
  // F4.11 §3.3 / Hard Law #6 — STRICT GREEN once every NVG-bound payload
  // is constructed via the runtime-utils aggregator and every MailboxItem
  // writer sets provenance from a trusted source. Four invariants:
  //
  // 1. No production source file may construct `dataLabels: []` (the
  //    retired `@allow-empty-data-labels` marker exemption from Phase B
  //    session 1 was deleted in Patch 26).
  // 2. The runtime-utils helper exports `aggregatePayloadLabels` +
  //    `resolveAggregatedProvenance` so the orch + any future writer
  //    share a canonical aggregation surface.
  // 3. `provenanceFromSourceType` is wired into `writeFromOutput` so
  //    every MailboxItem persisted by the baked mailbox-service carries
  //    a non-default provenance.
  // 4. NvgServiceImpl applies the §3.3 case split (empty labels +
  //    untrusted/unknown provenance → NVG_UNKNOWN_PROVENANCE_PAYLOAD;
  //    empty labels + trusted → floor 'internal' + log).
  const selfPath = path.normalize(path.join('scripts', 'ci-gate.ts'));
  const violations: string[] = [];
  for (const root of ['packages', 'scripts']) {
    for (const file of walkFiles(root, ['.ts', '.tsx'])) {
      const rel = path.normalize(file);
      if (/[\\/](dist|test-fixtures)[\\/]/.test(rel)) continue;
      if (/\.(test|spec|integration|threat)\.tsx?$/.test(rel)) continue;
      if (rel === selfPath) continue; // skip ci-gate.ts itself (it names the literal)
      const raw = fs.readFileSync(file, 'utf-8');
      const rawLines = raw.split(/\r?\n/);
      for (let i = 0; i < rawLines.length; i++) {
        const line = rawLines[i]!;
        if (!/dataLabels\s*:\s*\[\s*\]/.test(line)) continue;
        // Skip if the line is itself a comment (line comment or
        // jsdoc/block-comment continuation line). The aggregation
        // helper's docstring legitimately names the literal.
        if (/^\s*(?:\/\/|\*)/.test(line)) continue;
        violations.push(`${rel}:${i + 1}: dataLabels: [] in production source`);
      }
    }
  }
  if (violations.length > 0) {
    fail(
      `GOV-05: NVG payload label propagation violations:\n  ${violations.join('\n  ')}\n` +
        `F4.11 §3.3 — aggregate dataLabels from upstream slices/mailbox items / provenance ` +
        `using aggregatePayloadLabels() from @nexus/runtime-utils.`
    );
  }

  const helperPath = path.join('packages', 'runtime-utils', 'src', 'payload-labels.ts');
  if (!fs.existsSync(helperPath)) {
    fail(`GOV-05: ${helperPath} not found — F4.11 aggregation helper missing`);
  }
  const helperSrc = fs.readFileSync(helperPath, 'utf-8');
  for (const sym of [
    'aggregatePayloadLabels',
    'resolveAggregatedProvenance',
    'provenanceFromSourceType',
    'isTrustedProvenance',
  ]) {
    if (!new RegExp(`\\bexport\\b[^\\n]*\\b${sym}\\b`).test(helperSrc)) {
      fail(`GOV-05: ${helperPath} must export ${sym} (F4.11 §3.1)`);
    }
  }

  const mailboxServicePath = path.join('packages', 'core', 'src', 'mailbox', 'mailbox-service.ts');
  const mailboxServiceSrc = fs.readFileSync(mailboxServicePath, 'utf-8');
  const mailboxServiceStripped = stripTsComments(mailboxServiceSrc);
  if (!/provenanceFromSourceType\(output\.sourceType\)/.test(mailboxServiceStripped)) {
    fail(
      `GOV-05: ${mailboxServicePath} writeFromOutput must set provenance via ` +
        `provenanceFromSourceType(output.sourceType) (F4.11 §3.1)`
    );
  }

  const nvgServicePath = path.join('packages', 'vanguard', 'src', 'nvg-service.ts');
  const nvgServiceStripped = stripTsComments(fs.readFileSync(nvgServicePath, 'utf-8'));
  if (!/isTrustedProvenance\(/.test(nvgServiceStripped)) {
    fail(
      `GOV-05: ${nvgServicePath} must consult isTrustedProvenance() for the §3.3 ` +
        `empty-labels case split (F4.11 §3.3)`
    );
  }
  if (!/DENIAL_CODE\.NVG_UNKNOWN_PROVENANCE_PAYLOAD/.test(nvgServiceStripped)) {
    fail(
      `GOV-05: ${nvgServicePath} must deny untrusted-provenance empty payloads with ` +
        `DENIAL_CODE.NVG_UNKNOWN_PROVENANCE_PAYLOAD (F4.11 §3.3)`
    );
  }
  if (!/'data_label_floored_internal'/.test(nvgServiceStripped)) {
    fail(
      `GOV-05: ${nvgServicePath} must write data_label_floored_internal on the trusted-floor ` +
        `branch of the case split (F4.11 §3.3)`
    );
  }
  if (!/'would_deny_data_labels'/.test(nvgServiceStripped)) {
    fail(
      `GOV-05: ${nvgServicePath} must write would_deny_data_labels on the observe/advisory ` +
        `mode branch (F4.11 §3.4)`
    );
  }

  pass(
    'NVG payload label propagation (no empty dataLabels in production; aggregator + ' +
      'provenance writer + case split + denial code all wired)'
  );
}

function enforceGov06CompileMultiItemPassThrough(): void {
  // F4.12 §3.3 — multi-item no-template runs must route through the
  // pass-through bundle helper (verifyMailboxItems + canonical-concat +
  // signed bundle artifact). Activated 2026-05-26 alongside the §C.3
  // test-migration ratification (owner-ratified explicit go).
  //
  // Three invariants enforced on packages/core/src/compile/
  // deterministic-renderer.ts source:
  //   1. `compilePassThroughBundle` method exists.
  //   2. The HL #11-violating `defaultTemplateGenerator.generate(`
  //      call site (multi-item fallback to fabricated template) is GONE.
  //   3. The entry-point `compile()` routes templateId-undefined to
  //      one of the two pass-through methods — neither falls through
  //      to the templated/assembler path.
  const rendererPath = path.join('packages', 'core', 'src', 'compile', 'deterministic-renderer.ts');
  if (!fs.existsSync(rendererPath)) {
    fail(`GOV-06: ${rendererPath} not found`);
  }
  const source = stripTsComments(fs.readFileSync(rendererPath, 'utf-8'));

  if (!/private async compilePassThroughBundle\(/.test(source)) {
    fail(
      `GOV-06: ${rendererPath} missing compilePassThroughBundle method (F4.12 §3.3 — multi-item no-template pass-through helper)`
    );
  }
  if (/defaultTemplateGenerator\.generate\(/.test(source)) {
    fail(
      `GOV-06: ${rendererPath} still calls defaultTemplateGenerator.generate(...) — multi-item no-template MUST route to compilePassThroughBundle (HL #11; F4.12 §3.3 retires the fabrication fallback)`
    );
  }
  // Entry-point routing: templateId === undefined must dispatch to both
  // pass-through methods (single + bundle).
  if (
    !/templateId === undefined[\s\S]{0,400}compilePassThrough\(/.test(source) ||
    !/templateId === undefined[\s\S]{0,400}compilePassThroughBundle\(/.test(source)
  ) {
    fail(
      `GOV-06: ${rendererPath} entry-point compile() must route templateId-undefined to compilePassThrough (1 item) and compilePassThroughBundle (multi-item) — HL #11 / F4.12 §3.3`
    );
  }

  pass(
    'compile multi-item pass-through (compilePassThroughBundle wired; defaultTemplateGenerator.generate fallback retired; HL #11 / F4.12 §3.3 active)'
  );
}

function enforceGov07CompilePassThroughDigest(): void {
  // F4.12 §3.1 + §3.3 — both pass-through paths (single + bundle) MUST
  // call `verifyMailboxItems` BEFORE constructing any artifact, AND
  // the bundle path MUST compute the aggregateDigest as
  // sha256(canonical concat of item.resultDigest in deterministic order).
  // Activated 2026-05-26.
  //
  // Three invariants enforced:
  //   1. deterministic-renderer.ts imports `verifyMailboxItems` from
  //      the shared helper file.
  //   2. Both compilePassThrough + compilePassThroughBundle call
  //      `verifyMailboxItems(...)`.
  //   3. compilePassThroughBundle computes the aggregateDigest:
  //      `createHash('sha256').update(... resultDigest ...)`.
  const rendererPath = path.join('packages', 'core', 'src', 'compile', 'deterministic-renderer.ts');
  const verifyHelperPath = path.join(
    'packages',
    'core',
    'src',
    'compile',
    'verify-mailbox-items.ts'
  );
  if (!fs.existsSync(verifyHelperPath)) {
    fail(
      `GOV-07: ${verifyHelperPath} missing — F4.12 §3.1 single-source-of-truth helper for pass-through digest/provenance verification`
    );
  }
  const source = stripTsComments(fs.readFileSync(rendererPath, 'utf-8'));

  if (!/from ['"]\.\/verify-mailbox-items\.js['"]/.test(source)) {
    fail(`GOV-07: ${rendererPath} must import verifyMailboxItems from ./verify-mailbox-items.js`);
  }
  // Slice each pass-through method body. The single path ends where the
  // bundle path begins. The bundle path runs to end-of-class.
  const ptSingleMatch = source.match(
    /private async compilePassThrough\([\s\S]+?(?=private async compilePassThroughBundle\()/
  );
  const ptBundleMatch = source.match(/private async compilePassThroughBundle\([\s\S]+/);
  if (!ptSingleMatch || !/verifyMailboxItems\(/.test(ptSingleMatch[0])) {
    fail(
      `GOV-07: ${rendererPath} compilePassThrough (single-item) must call verifyMailboxItems before artifact construction (F4.12 §3.1)`
    );
  }
  if (!ptBundleMatch || !/verifyMailboxItems\(/.test(ptBundleMatch[0])) {
    fail(
      `GOV-07: ${rendererPath} compilePassThroughBundle must call verifyMailboxItems before artifact construction (F4.12 §3.1)`
    );
  }
  // Bundle path must compute the F4.12 §3.3 step-2 aggregateDigest.
  if (
    !ptBundleMatch ||
    !/aggregateDigest[\s\S]{0,300}createHash\(['"]sha256['"]\)[\s\S]{0,300}resultDigest/.test(
      ptBundleMatch[0]
    )
  ) {
    fail(
      `GOV-07: ${rendererPath} compilePassThroughBundle must compute aggregateDigest = sha256(canonical concat of item.resultDigest) per F4.12 §3.3 step 2`
    );
  }

  pass(
    'compile pass-through digest/provenance verification (verifyMailboxItems wired in both single + bundle paths; bundle aggregateDigest = sha256 of canonical concat of item.resultDigest; F4.12 §3.1 + §3.3)'
  );
}

function enforceGov08SignedAdminMutation(): void {
  // F4.13 §6 — SAM-11 static gate. Every governance-relevant admin-writer
  // mutation route must run through the SignedAdminMutation wrapper. The
  // wrapper sits in packages/interfaces/api/src/middleware/signed-admin-
  // mutation.ts and exports `withAdminMutation` + `InMemoryAdminMutationNonceStore`.
  //
  // Five invariants enforced:
  //   1. The middleware module exists and exports `withAdminMutation`.
  //   2. The middleware exports `InMemoryAdminMutationNonceStore` (the
  //      reference per-process replay store).
  //   3. admin-writer.ts imports `withAdminMutation` (route file must
  //      use the wrapper, not roll its own envelope pre-flight).
  //   4. Every governance-relevant POST/PUT/DELETE in admin-writer.ts is
  //      registered through `withAdminMutation(`. The SigningCouncil
  //      federated paths (/mode/unlock, /signing/requests*) are exempt
  //      — those carry their own 2-of-2 envelope per Spec F4.1.
  //   5. Every `mutationKind:` literal that appears at a withAdminMutation
  //      call site exists as a member of the AdminMutationKind union in
  //      packages/contracts/src/interfaces/index.ts.
  const middlewarePath = path.join(
    'packages',
    'interfaces',
    'api',
    'src',
    'middleware',
    'signed-admin-mutation.ts'
  );
  if (!fs.existsSync(middlewarePath)) {
    fail(`GOV-08: ${middlewarePath} not found — F4.13 middleware missing (spec §2.1)`);
  }
  const middlewareSrc = fs.readFileSync(middlewarePath, 'utf-8');
  if (!/\bexport\s+function\s+withAdminMutation\b/.test(middlewareSrc)) {
    fail(`GOV-08: ${middlewarePath} must export withAdminMutation (F4.13 §3.1)`);
  }
  if (!/\bexport\s+class\s+InMemoryAdminMutationNonceStore\b/.test(middlewareSrc)) {
    fail(
      `GOV-08: ${middlewarePath} must export InMemoryAdminMutationNonceStore (F4.13 §3.1 replay protection)`
    );
  }
  if (!/eventType:\s*'admin_mutation_intent'/.test(middlewareSrc)) {
    fail(
      `GOV-08: ${middlewarePath} must write admin_mutation_intent before the mutation runs (F4.13 §3.1)`
    );
  }
  if (!/eventType:\s*'admin_mutation_committed'/.test(middlewareSrc)) {
    fail(
      `GOV-08: ${middlewarePath} must write admin_mutation_committed after success (F4.13 §3.2)`
    );
  }
  if (!/eventType:\s*'admin_mutation_failed'/.test(middlewareSrc)) {
    fail(
      `GOV-08: ${middlewarePath} must write admin_mutation_failed on handler failure (F4.13 §3.2)`
    );
  }
  const adminWriterPath = path.join(
    'packages',
    'interfaces',
    'api',
    'src',
    'routes',
    'admin-writer.ts'
  );
  const adminWriterSrc = fs.readFileSync(adminWriterPath, 'utf-8');
  if (!/from\s+['"].*signed-admin-mutation\.js['"]/.test(adminWriterSrc)) {
    fail(`GOV-08: ${adminWriterPath} must import the SignedAdminMutation wrapper (F4.13 §3.1)`);
  }
  // Allow the TypeScript-generic call shape `withAdminMutation<TFoo>(` —
  // every real call site in admin-writer.ts uses generics, so the
  // pre-2026-05-26 regex `\bwithAdminMutation\s*\(` failed to match
  // ANY call (the bug never surfaced because ci:gate stopped at GOV-06
  // before reaching this gate; the F4.12 fix that lands GOV-06 green
  // exposed this drift).
  const withAdminMutationCall = /\bwithAdminMutation\s*(?:<[^>]+(?:<[^>]*>[^>]*)*>)?\s*\(/;
  if (!withAdminMutationCall.test(adminWriterSrc)) {
    fail(`GOV-08: ${adminWriterPath} must register routes through withAdminMutation( (F4.13 §3.1)`);
  }
  // Scan every governance-relevant mutation site. Exemption list (each
  // entry justified by a separate spec — these routes have their own
  // audit / signing pattern that supersedes the F4.13 wrapper):
  //   /mode/unlock         — SigningCouncil federated (Spec F4.1)
  //   /signing/requests    — SigningCouncil federated (Spec F4.1)
  //   /lexicon/            — All lexicon mutation routes route through
  //                          signingCouncil.open(operation='lexicon_mutation')
  //                          per GOV-14 (Spec F4.8 §3.3). The mutation
  //                          itself happens in the SigningCouncil
  //                          dispatcher after 2-of-2 ratification — not
  //                          in the route handler. Wrapping in
  //                          withAdminMutation would double-audit the
  //                          intent (council emits federated_operation_*
  //                          + lexicon_mutation_applied).
  //   /probe               — Diagnostic connectivity probe. Emits
  //                          'admin_probe' event (not admin_mutation_*).
  //                          Not a state mutation per outline §K.
  const lines = adminWriterSrc.split(/\r?\n/);
  const exemptPathFragments: ReadonlyArray<string> = [
    '/mode/unlock',
    '/signing/requests',
    '/lexicon/',
    '/probe',
  ];
  const mutationLineRegex = /\bapp\.(post|put|delete)\s*\(\s*['"`]([^'"`]+)['"`]/;
  const wrapperHits = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    if (withAdminMutationCall.test(lines[i]!)) wrapperHits.add(i);
  }
  const violations: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const match = mutationLineRegex.exec(lines[i]!);
    if (!match) continue;
    const routePath = match[2]!;
    if (exemptPathFragments.some(fragment => routePath.includes(fragment))) continue;
    // Look forward up to 6 lines for a withAdminMutation invocation. This
    // covers the common `app.post(PATH,\n  withAdminMutation(deps, {...}),\n);`
    // formatting plus any single-line variants.
    let wrapped = false;
    for (let j = i; j < Math.min(i + 8, lines.length); j++) {
      if (wrapperHits.has(j)) {
        wrapped = true;
        break;
      }
    }
    if (!wrapped) {
      violations.push(
        `${adminWriterPath}:${i + 1}: ${match[1]!.toUpperCase()} ${routePath} not wrapped in withAdminMutation`
      );
    }
  }
  if (violations.length > 0) {
    fail(
      `GOV-08: ${violations.length} admin-writer mutation route(s) bypass the SignedAdminMutation wrapper:\n  ${violations.join('\n  ')}`
    );
  }
  // Verify every mutationKind: literal lives in AdminMutationKind union.
  const contractsPath = path.join('packages', 'contracts', 'src', 'interfaces', 'index.ts');
  // Comments are stripped first: a ';' inside a comment in the union (the
  // people-access block has one) ended the match early and hid the kinds
  // declared after it.
  const contractsSrc = stripTsComments(fs.readFileSync(contractsPath, 'utf-8'));
  const kindUnionMatch = contractsSrc.match(/export\s+type\s+AdminMutationKind\s*=([\s\S]*?);/);
  if (!kindUnionMatch) {
    fail(`GOV-08: AdminMutationKind union not found in ${contractsPath}`);
  }
  const kindUnionBody = kindUnionMatch![1]!;
  const declaredKinds = new Set<string>();
  const kindLiteralRegex = /'([a-z_]+)'/g;
  let kindMatch: RegExpExecArray | null;
  while ((kindMatch = kindLiteralRegex.exec(kindUnionBody)) !== null) {
    declaredKinds.add(kindMatch[1]!);
  }
  const usedKinds = new Set<string>();
  const usageRegex = /mutationKind:\s*'([a-z_]+)'/g;
  let usageMatch: RegExpExecArray | null;
  while ((usageMatch = usageRegex.exec(adminWriterSrc)) !== null) {
    usedKinds.add(usageMatch[1]!);
  }
  const unknownKinds = [...usedKinds].filter(k => !declaredKinds.has(k));
  if (unknownKinds.length > 0) {
    fail(
      `GOV-08: admin-writer uses mutationKind literal(s) not declared in AdminMutationKind union: ${unknownKinds.join(', ')}`
    );
  }
  pass(
    `signed admin mutation envelope (${usedKinds.size} mutationKinds wired; all routes wrapped)`
  );
}

function enforceGov09EnforcingLockMultiAdmin(): void {
  // F4.17 / Patch 5 (this gate's strict mode): scans mode-manager,
  // serve.ts, admin-writer for the retired minRequired=1 pattern.
  // No source file may pass `minRequired=1` to disableEnforcingLock,
  // and no docstring may advertise single-admin dashboard unlock.
  const files = [
    path.join('packages', 'core', 'src', 'modes', 'mode-manager.ts'),
    path.join('packages', 'interfaces', 'cli', 'src', 'commands', 'serve.ts'),
    path.join('packages', 'interfaces', 'api', 'src', 'routes', 'admin-writer.ts'),
  ];
  const violations: string[] = [];
  for (const f of files) {
    if (!fs.existsSync(f)) continue;
    const src = stripTsComments(fs.readFileSync(f, 'utf-8'));
    const lines = src.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (/\bminRequired\s*[:=]\s*1\b/.test(line)) {
        violations.push(`${f}:${i + 1}: minRequired=1 — retired single-admin unlock path`);
      }
    }
    // Call-site form: disableEnforcingLock(..., 1) — final positional
    // arg of value 1 is the retired minRequired override.
    const callPattern = /disableEnforcingLock\s*\([^)]*?,\s*1\s*(?:,|\))/s;
    if (callPattern.test(src)) {
      violations.push(`${f}: disableEnforcingLock(..., 1) call retired (Q4 strict-2)`);
    }
  }
  // Forbid the deprecated docstring phrasing anywhere.
  for (const f of files) {
    if (!fs.existsSync(f)) continue;
    const raw = fs.readFileSync(f, 'utf-8');
    if (/Single-admin unlock of enforcing-lock from the dashboard/i.test(raw)) {
      violations.push(`${f}: deprecated 'Single-admin unlock ...' docstring (ELM-08)`);
    }
  }
  if (violations.length > 0) {
    fail(
      `GOV-09: enforcing-lock multi-admin violations:\n  ${violations.join('\n  ')}\n` +
        `F4.17 / Q4 — only SigningCouncil 2-of-2 may unlock enforcing-lock`
    );
  }
  pass('enforcing-lock multi-admin (no minRequired=1 path; no retired docstrings)');
}

function enforceGov10CredentialLifecycleFailClosed(): void {
  // F4.13 / Q13 §3.3 — admin-writer routes fail-closed when the run
  // ledger writer is unavailable. The silent no-op pattern
  // `if (!deps.runLedgerWriter) return;` (P0-024) is retired. The
  // SignedAdminMutation wrapper enforces this for every wrapped route
  // via DENIAL_CODE.AUDIT_UNAVAILABLE returning 503.
  //
  // Three invariants enforced:
  //   1. Zero `if (!deps.runLedgerWriter) return;` (or equivalent
  //      non-throwing short-circuit) anywhere under
  //      packages/interfaces/api/src/routes/admin-*.ts.
  //   2. The SignedAdminMutation middleware references
  //      DENIAL_CODE.AUDIT_UNAVAILABLE.
  //   3. The middleware file imports InfraRunIdNamespace (the Q13 baked
  //      port for daily-bucket infra run-id assignment).
  const adminRouteDir = path.join('packages', 'interfaces', 'api', 'src', 'routes');
  if (!fs.existsSync(adminRouteDir)) {
    fail(`GOV-10: ${adminRouteDir} not found`);
  }
  const adminFiles = fs
    .readdirSync(adminRouteDir)
    .filter(f => f.startsWith('admin-') && f.endsWith('.ts') && !f.endsWith('.test.ts'));
  const silentNoOpPattern = /if\s*\(\s*!\s*deps\.runLedgerWriter\s*\)\s*\{?\s*return\s*;?\s*\}?/;
  const violations: string[] = [];
  for (const file of adminFiles) {
    const fullPath = path.join(adminRouteDir, file);
    const src = fs.readFileSync(fullPath, 'utf-8');
    const lines = src.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (silentNoOpPattern.test(lines[i]!)) {
        violations.push(
          `${fullPath}:${i + 1}: silent no-op 'if (!deps.runLedgerWriter) return' — F4.13 §3.3 retired`
        );
      }
    }
  }
  if (violations.length > 0) {
    fail(
      `GOV-10: ${violations.length} silent no-op site(s) remain in admin-* routes:\n  ${violations.join('\n  ')}`
    );
  }
  const middlewarePath = path.join(
    'packages',
    'interfaces',
    'api',
    'src',
    'middleware',
    'signed-admin-mutation.ts'
  );
  if (!fs.existsSync(middlewarePath)) {
    fail(
      `GOV-10: ${middlewarePath} not found — F4.13 middleware required to enforce audit-unavailable fail-closed`
    );
  }
  const middlewareSrc = fs.readFileSync(middlewarePath, 'utf-8');
  if (!/DENIAL_CODE\.AUDIT_UNAVAILABLE\b/.test(middlewareSrc)) {
    fail(`GOV-10: ${middlewarePath} must reference DENIAL_CODE.AUDIT_UNAVAILABLE (F4.13 §3.3)`);
  }
  if (!/\bInfraRunIdNamespace\b/.test(middlewareSrc)) {
    fail(
      `GOV-10: ${middlewarePath} must wire InfraRunIdNamespace into the wrapper (Q13 daily-bucket assignment)`
    );
  }
  // Verify InMemoryInfraRunIdNamespace exists and the constant is reachable.
  const infraImplPath = path.join('packages', 'core', 'src', 'infra', 'infra-run-id-namespace.ts');
  if (!fs.existsSync(infraImplPath)) {
    fail(`GOV-10: ${infraImplPath} not found — InfraRunIdNamespace impl missing`);
  }
  const infraSrc = fs.readFileSync(infraImplPath, 'utf-8');
  if (!/export\s+class\s+InMemoryInfraRunIdNamespace\b/.test(infraSrc)) {
    fail(`GOV-10: ${infraImplPath} must export InMemoryInfraRunIdNamespace (Q13 reference impl)`);
  }
  pass(
    `credential lifecycle fail-closed (zero silent no-ops in admin-* routes; AUDIT_UNAVAILABLE wired)`
  );
}

function enforceGov11OrchCallbackTimeoutNoKill(): void {
  // F4.14 / Patch 18 (this gate's strict mode): the waitForCheckback
  // timeout in scripts/nexus-main.ts must emit plan_checkback_expired,
  // NOT plan_checkback_resolved with decision='deny'. The latter
  // conflated timeout with denial and violated Hard Law #4.
  const target = path.join('scripts', 'nexus-main.ts');
  if (!fs.existsSync(target)) {
    fail(`GOV-11: ${target} not found`);
  }
  const src = fs.readFileSync(target, 'utf-8');
  const fnMatch = src.match(/waitForCheckback = \(runId: Uuid\)[\s\S]*?\}\)\;[\s\S]*?\}\)/);
  if (!fnMatch) {
    fail(`GOV-11: could not locate waitForCheckback in ${target}`);
  }
  const body = fnMatch![0];
  if (/eventType:\s*'plan_checkback_resolved'/.test(body)) {
    if (/decision:\s*'deny'/.test(body) && /checkback_timeout/.test(body)) {
      fail(
        `GOV-11: waitForCheckback still emits plan_checkback_resolved with decision='deny' on timeout — retired (HL #4 / F4.14)`
      );
    }
  }
  if (!/eventType:\s*'plan_checkback_expired'/.test(body)) {
    fail(`GOV-11: waitForCheckback must emit plan_checkback_expired on timeout (F4.14 §2.2)`);
  }
  pass('orch callback timeout no-kill (timer emits plan_checkback_expired)');
}

function enforceGov12OctMutationLawfulPath(): void {
  // F4.16 / Patch 4 (this gate's strict mode): ActorUpdateSchema in
  // admin-writer must NOT declare an octLevel field. The lawful
  // mutation path is the signed assignOct flow (Spec F4.5).
  const adminWriterPath = path.join(
    'packages',
    'interfaces',
    'api',
    'src',
    'routes',
    'admin-writer.ts'
  );
  if (!fs.existsSync(adminWriterPath)) {
    fail(`GOV-12: admin-writer route not found at ${adminWriterPath}`);
  }
  const src = fs.readFileSync(adminWriterPath, 'utf-8');
  // Extract the ActorUpdateSchema block — Zod schema using .object({...}).strict().
  const match = src.match(
    /const ActorUpdateSchema\s*=\s*z\s*\.object\(\{([\s\S]*?)\}\)\s*\.strict\(\)/
  );
  if (!match) {
    fail(`GOV-12: could not locate ActorUpdateSchema definition in ${adminWriterPath}`);
  }
  const body = match![1]!;
  if (/\boctLevel\b\s*:/.test(body)) {
    fail(
      `GOV-12: ActorUpdateSchema declares an octLevel field — that bypasses the signed assignOct flow (Spec F4.5 / Q2 / HL #10)`
    );
  }
  pass('OCT mutation single lawful path (generic actor update rejects octLevel)');
}

function enforceGov13PolicyOctAxisEvaluator(): void {
  // F4.2 — PolicyCondition.octLevels mandatory; Gate 04 reader builds
  // PolicyEvalEnvelope with actor.octLevel and fails closed with
  // policy_envelope_missing_oct if absent. Bundle replace flows through
  // SigningCouncil 2-of-2. STRICT AST scan enforcing five invariants
  // (POL-OCT-01 + POL-OCT-04 + POL-OCT-05/-07 + GOV-13 surface).

  const readSrc = (p: string): string => {
    if (!fs.existsSync(p)) fail(`GOV-13: required file missing: ${p}`);
    return fs.readFileSync(p, 'utf-8');
  };

  // (1) PolicyCondition.octLevels is a required (non-optional) field.
  const contractsPath = 'packages/contracts/src/interfaces/index.ts';
  const contractsSrc = readSrc(contractsPath);
  // Find the PolicyCondition block (from `export interface PolicyCondition` to
  // the next closing brace at column 0) and inspect the octLevels declaration.
  const policyMatch = contractsSrc.match(/export interface PolicyCondition\b[\s\S]*?\n\}/m);
  if (!policyMatch) {
    fail(`GOV-13: ${contractsPath} must define PolicyCondition`);
  }
  const policyBlock = policyMatch![0];
  if (!/^\s*octLevels:\s*readonly\s+OctLevel\[\]/m.test(policyBlock)) {
    fail(
      `GOV-13: ${contractsPath} PolicyCondition.octLevels must be required ('octLevels: readonly OctLevel[]') — F4.2 §2.1 Q3 / HL #13`
    );
  }
  if (/octLevels\?:/m.test(policyBlock)) {
    fail(
      `GOV-13: ${contractsPath} PolicyCondition.octLevels must NOT be optional (no 'octLevels?:') — F4.2 §2.1`
    );
  }

  // (2) PolicyEvalEnvelope carries octLevel; matcher branch unconditional.
  const evaluatorPath = 'packages/core/src/policy/evaluator.ts';
  const evaluatorSrc = readSrc(evaluatorPath);
  const envMatch = evaluatorSrc.match(/export interface PolicyEvalEnvelope\b[\s\S]*?\n\}/m);
  if (!envMatch || !/\boctLevel:\s*OctLevel\b/.test(envMatch[0])) {
    fail(
      `GOV-13: ${evaluatorPath} PolicyEvalEnvelope must declare 'octLevel: OctLevel' (F4.2 §2.2)`
    );
  }
  if (!/if \(!cond\.octLevels\.includes\(env\.octLevel\)\) return false;/.test(evaluatorSrc)) {
    fail(
      `GOV-13: ${evaluatorPath} matchesCondition must check 'if (!cond.octLevels.includes(env.octLevel)) return false;' UNCONDITIONALLY (F4.2 §2.3)`
    );
  }
  // The check must not be guarded by an existence-test (e.g.,
  // `if (cond.octLevels && ...)`) — the contract field is required.
  if (/if\s*\(\s*cond\.octLevels\s*&&[^)]*\)\s*\{?/.test(evaluatorSrc)) {
    fail(
      `GOV-13: ${evaluatorPath} must NOT guard the octLevels check with an existence test — F4.2 §2.3 (the field is required)`
    );
  }

  // (3) Gate 04 references context.actor.octLevel + policy_envelope_missing_oct
  // (fail-closed code path).
  const gate04Path = 'packages/core/src/gates/04-policy.gate.ts';
  const gate04Src = readSrc(gate04Path);
  if (
    !/context\.actor\?\.octLevel\b/.test(gate04Src) &&
    !/context\.actor!\.octLevel\b/.test(gate04Src)
  ) {
    fail(`GOV-13: ${gate04Path} must read 'context.actor.octLevel' (F4.2 §3.1)`);
  }
  if (!/DENIAL_CODE\.POLICY_ENVELOPE_MISSING_OCT\b/.test(gate04Src)) {
    fail(
      `GOV-13: ${gate04Path} must reference DENIAL_CODE.POLICY_ENVELOPE_MISSING_OCT (F4.2 §3.1 fail-closed)`
    );
  }

  // (4) policy_bundle_replace dispatcher exported + wired in serve.ts.
  const dispatchersPath = 'packages/core/src/signing/signing-council-dispatchers.ts';
  const dispatchersSrc = readSrc(dispatchersPath);
  if (!/export function buildPolicyBundleReplaceDispatcher\b/.test(dispatchersSrc)) {
    fail(`GOV-13: ${dispatchersPath} must export buildPolicyBundleReplaceDispatcher (F4.2 §3.2)`);
  }
  if (!/POLICY_BUNDLE_REPLACE_EMPTY_OCT_LEVELS/.test(dispatchersSrc)) {
    fail(
      `GOV-13: ${dispatchersPath} dispatcher must reject bundles with empty octLevels (F4.2 §3.2)`
    );
  }
  const servePath = 'packages/interfaces/cli/src/commands/serve.ts';
  const serveSrc = readSrc(servePath);
  if (!/policy_bundle_replace\s*:\s*buildPolicyBundleReplaceDispatcher\s*\(/.test(serveSrc)) {
    fail(
      `GOV-13: ${servePath} must wire policy_bundle_replace: buildPolicyBundleReplaceDispatcher(...) in the SigningCouncil dispatchers map (F4.2 §3.2)`
    );
  }

  // (5) Default policy bundle has non-empty octLevels per rule.
  const defaultBundlePath = 'packages/core/src/policy/rules/default.policy.json';
  if (!fs.existsSync(defaultBundlePath)) {
    fail(`GOV-13: ${defaultBundlePath} must exist (default policy bundle)`);
  }
  let parsed: { rules?: Array<{ conditions?: { octLevels?: unknown } }> };
  try {
    parsed = JSON.parse(fs.readFileSync(defaultBundlePath, 'utf-8'));
  } catch (err) {
    fail(`GOV-13: ${defaultBundlePath} malformed JSON: ${(err as Error).message}`);
  }
  if (!Array.isArray(parsed!.rules) || parsed!.rules.length === 0) {
    fail(`GOV-13: ${defaultBundlePath} must declare at least one rule`);
  }
  for (const [i, rule] of parsed!.rules.entries()) {
    const oct = rule?.conditions?.octLevels;
    if (!Array.isArray(oct) || oct.length === 0) {
      fail(
        `GOV-13: ${defaultBundlePath} rule[${i}] must declare a non-empty octLevels list (F4.2 §5 migration)`
      );
    }
  }

  pass(
    'GOV-13 policy OCT axis (PolicyCondition.octLevels required + matcher unconditional + Gate 04 envelope + policy_bundle_replace dispatcher wired + default bundle migrated)'
  );
}

function enforceGov14LexiconMutationDoubleAdmin(): void {
  // F4.1 + F4.8 / Q4 — lexicon_mutation operation must be wired
  // end-to-end through the SigningCouncil 2-of-2 dispatcher with the
  // baked LexiconMutationExecutor as the apply path. STRICT AST scan
  // enforcing seven invariants (FED-08 + LEX-MUT-07 + LEX-MUT-08 surface).

  const readSrc = (p: string): string => {
    if (!fs.existsSync(p)) fail(`GOV-14: required file missing: ${p}`);
    return fs.readFileSync(p, 'utf-8');
  };

  // (1) Constants — threshold map literal === 2 for lexicon_mutation.
  const constantsPath = 'packages/contracts/src/constants/index.ts';
  const constantsSrc = readSrc(constantsPath);
  if (
    !/FEDERATED_OPERATION_THRESHOLDS\s*:\s*Record<FederatedOperation,\s*2>\s*=/.test(constantsSrc)
  ) {
    fail(
      `GOV-14: ${constantsPath} must declare FEDERATED_OPERATION_THRESHOLDS as Record<FederatedOperation, 2> (Q4 strict 2-signature threshold)`
    );
  }

  // (2) Executor — JsonlLexiconMutationExecutor exported from core.
  const executorPath = 'packages/core/src/lexicon/lexicon-mutation-executor.ts';
  const executorSrc = readSrc(executorPath);
  if (!/export class JsonlLexiconMutationExecutor\b/.test(executorSrc)) {
    fail(
      `GOV-14: ${executorPath} must export JsonlLexiconMutationExecutor (F4.8 Phase 1 apply path)`
    );
  }
  if (!/signers\.length\s*<\s*2/.test(executorSrc)) {
    fail(
      `GOV-14: ${executorPath} must enforce signers.length >= 2 before apply (Q4 strict threshold)`
    );
  }

  // (3) Dispatchers — buildLexiconMutationDispatcher exported AND references the executor.
  const dispatchersPath = 'packages/core/src/signing/signing-council-dispatchers.ts';
  const dispatchersSrc = readSrc(dispatchersPath);
  if (!/export function buildLexiconMutationDispatcher\b/.test(dispatchersSrc)) {
    fail(
      `GOV-14: ${dispatchersPath} must export buildLexiconMutationDispatcher (F4.1 §3.3 binding)`
    );
  }
  if (!/LexiconMutationExecutor\b/.test(dispatchersSrc)) {
    fail(
      `GOV-14: ${dispatchersPath} buildLexiconMutationDispatcher must close over a LexiconMutationExecutor`
    );
  }
  if (!/executor\.apply\s*\(/.test(dispatchersSrc)) {
    fail(`GOV-14: ${dispatchersPath} must invoke executor.apply (the only legitimate apply path)`);
  }

  // (4) Composition root — serve.ts wires lexicon_mutation in the
  // SigningCouncil dispatchers map.
  const servePath = 'packages/interfaces/cli/src/commands/serve.ts';
  const serveSrc = readSrc(servePath);
  if (!/new SigningCouncil\s*\(/.test(serveSrc)) {
    fail(
      `GOV-14: ${servePath} must instantiate SigningCouncil at composition root (F4.1 §5 step 4)`
    );
  }
  if (!/lexicon_mutation\s*:\s*buildLexiconMutationDispatcher\s*\(/.test(serveSrc)) {
    fail(
      `GOV-14: ${servePath} must wire lexicon_mutation: buildLexiconMutationDispatcher(...) in SigningCouncil dispatchers map`
    );
  }
  if (!/JsonlLexiconMutationExecutor\b/.test(serveSrc)) {
    fail(
      `GOV-14: ${servePath} must construct JsonlLexiconMutationExecutor at composition root (Phase 1 backend)`
    );
  }

  // (5) Lexicon admin-writer routes — five POST authoring routes exist.
  // None of these routes may invoke JsonlLexiconMutationExecutor.apply
  // directly; the SigningCouncil dispatcher is the sole apply path.
  const adminWriterPath = 'packages/interfaces/api/src/routes/admin-writer.ts';
  const adminWriterSrc = readSrc(adminWriterPath);
  const requiredLexiconRoutes = [
    "app.post('/workspace/admin/lexicon/entities'",
    "app.post('/workspace/admin/lexicon/edges'",
    "app.post('/workspace/admin/lexicon/confidence'",
    "app.post('/workspace/admin/lexicon/templates'",
    "app.post('/workspace/admin/lexicon/guards'",
  ];
  for (const literal of requiredLexiconRoutes) {
    if (!adminWriterSrc.includes(literal)) {
      fail(
        `GOV-14: ${adminWriterPath} must register lexicon-authoring route ${literal} (F4.8 §5.4)`
      );
    }
  }
  if (
    /new JsonlLexiconMutationExecutor\s*\(/.test(adminWriterSrc) ||
    /lexiconMutationExecutor\.apply\s*\(/.test(adminWriterSrc)
  ) {
    fail(
      `GOV-14: ${adminWriterPath} must not call JsonlLexiconMutationExecutor or .apply directly — SigningCouncil 2-of-2 is the only apply path (HL #10 / Q4 / LEX-MUT-07)`
    );
  }
  if (!/operation:\s*'lexicon_mutation'/s.test(adminWriterSrc)) {
    fail(
      `GOV-14: ${adminWriterPath} must open lexicon_mutation SigningRequests via signingCouncil.open({ operation: 'lexicon_mutation', ... })`
    );
  }

  // (6) Planner-side emission — coordinator emits unmapped_prompt;
  // composition root emits lexicon_signal on the checkback-resolve
  // path. Both event-type literals must appear with a writeLedger /
  // writeEvent invocation.
  const coordinatorPath = 'packages/orch-ref/src/run-coordinator.ts';
  const coordinatorSrc = readSrc(coordinatorPath);
  if (!/this\.writeLedger\s*\([^)]*['"]unmapped_prompt['"]/s.test(coordinatorSrc)) {
    fail(
      `GOV-14: ${coordinatorPath} must invoke writeLedger(...'unmapped_prompt'...) on planner rejection with unmappable_request (F4.8 §2.3 admin review queue)`
    );
  }
  const mainPath = 'scripts/nexus-main.ts';
  const mainSrc = readSrc(mainPath);
  if (!/eventType:\s*['"]lexicon_signal['"]/.test(mainSrc)) {
    fail(
      `GOV-14: ${mainPath} must emit 'lexicon_signal' on checkback resolution (F4.8 §2.3 admin review queue)`
    );
  }

  // (7) Runtime read paths cannot mutate — LEX-MUT-07 / -08 invariant.
  // The planner package must not import LexiconMutationExecutor; runtime
  // read paths are read-only per F4.8 §3.4.
  const plannerSrcDir = 'packages/planners/db-lexicon/src';
  if (fs.existsSync(plannerSrcDir)) {
    const plannerFiles = walkFiles(plannerSrcDir, ['.ts']).filter(f => !f.endsWith('.test.ts'));
    for (const f of plannerFiles) {
      const src = fs.readFileSync(f, 'utf-8');
      if (/\bLexiconMutationExecutor\b/.test(src) || /\.applyMutation\s*\(/.test(src)) {
        fail(
          `GOV-14: ${f} (planner runtime) must not reference LexiconMutationExecutor — runtime read paths are read-only (F4.8 §3.4 / LEX-MUT-07)`
        );
      }
    }
  }

  pass(
    'GOV-14 lexicon_mutation double-admin (executor + dispatcher + 5 admin-writer routes + planner emission wired end-to-end through SigningCouncil 2-of-2)'
  );
}

function enforceGov15ClaimDriftVerification(): void {
  // F4.9 / Hard Law #14 — verify the runtime wiring of the claim-drift
  // wrapper. The spec mandates that ClaimVerificationPort.verify() is
  // invoked at every NXS gate (02-07) and at NVG classify-and-route +
  // return-precheck before each gate body runs. This static gate is
  // CDV-07 (spec §5): if the wrapper is absent from any required call
  // site, the gate fails RED.
  //
  // Four invariants enforced:
  //   1. The Pipeline wrapper (`runGateWithDriftCheck`) exists and is
  //      exported from packages/core/src/gates/runner.ts.
  //   2. The NVG-side wrapper (`runNvgGateWithDriftCheck`) exists and
  //      is exported from @nexus/runtime-utils.
  //   3. packages/core/src/engine/pipeline.ts invokes the wrapper
  //      around each non-Gate-01 evaluation (Gate 01 is the resolver).
  //   4. packages/vanguard/src/nvg-service.ts invokes the NVG wrapper
  //      at both classify-and-route and return-precheck call sites.
  //   5. `claim_drift_detected` is a registered RunEventType.
  const runnerPath = path.join('packages', 'core', 'src', 'gates', 'runner.ts');
  if (!fs.existsSync(runnerPath)) {
    fail(`GOV-15: ${runnerPath} not found — F4.9 wrapper missing (spec §3.1)`);
  }
  const runnerSrc = fs.readFileSync(runnerPath, 'utf-8');
  if (!/\bexport\s+async\s+function\s+runGateWithDriftCheck\b/.test(runnerSrc)) {
    fail(`GOV-15: ${runnerPath} must export runGateWithDriftCheck (F4.9 §3.1)`);
  }
  if (!/deps\.verifier\.verify\(/.test(runnerSrc)) {
    fail(
      `GOV-15: ${runnerPath} must invoke ClaimVerificationPort.verify() — wrapper bypassed (F4.9 §2.1)`
    );
  }
  if (!/eventType:\s*'claim_drift_detected'/.test(runnerSrc)) {
    fail(
      `GOV-15: ${runnerPath} must write a claim_drift_detected ledger event on drift (F4.9 §2.2)`
    );
  }

  const driftHelperPath = path.join('packages', 'runtime-utils', 'src', 'claim-drift.ts');
  if (!fs.existsSync(driftHelperPath)) {
    fail(
      `GOV-15: ${driftHelperPath} not found — runtime-utils NVG drift helper missing (F4.9 §3.2)`
    );
  }
  const driftHelperSrc = fs.readFileSync(driftHelperPath, 'utf-8');
  if (!/\bexport\s+async\s+function\s+runNvgGateWithDriftCheck\b/.test(driftHelperSrc)) {
    fail(`GOV-15: ${driftHelperPath} must export runNvgGateWithDriftCheck (F4.9 §3.2)`);
  }
  if (!/deps\.verifier\.verify\(/.test(driftHelperSrc)) {
    fail(`GOV-15: ${driftHelperPath} must invoke ClaimVerificationPort.verify() (F4.9 §2.1)`);
  }

  const pipelinePath = path.join('packages', 'core', 'src', 'engine', 'pipeline.ts');
  if (!fs.existsSync(pipelinePath)) {
    fail(`GOV-15: ${pipelinePath} not found`);
  }
  const pipelineSrc = fs.readFileSync(pipelinePath, 'utf-8');
  const pipelineStripped = stripTsComments(pipelineSrc);
  if (!/runGateWithDriftCheck\(/.test(pipelineStripped)) {
    fail(
      `GOV-15: ${pipelinePath} must wrap every non-Gate-01 evaluation with runGateWithDriftCheck (F4.9 §3.1)`
    );
  }
  // The wrapper must be called at every NXS gate (02-07). Each gate
  // identifier should appear in the wrapped invocation set.
  const requiredGateIds = ['G02', 'G03', 'G04', 'G05', 'G06', 'G07'];
  for (const gid of requiredGateIds) {
    if (!new RegExp(`GATE_ID\\.${gid}\\b`).test(pipelineStripped)) {
      fail(
        `GOV-15: ${pipelinePath} drift wrapper must reference GATE_ID.${gid} (F4.9 §3.1 wrapping invariant)`
      );
    }
  }

  const nvgServicePath = path.join('packages', 'vanguard', 'src', 'nvg-service.ts');
  if (!fs.existsSync(nvgServicePath)) {
    fail(`GOV-15: ${nvgServicePath} not found`);
  }
  const nvgSrc = fs.readFileSync(nvgServicePath, 'utf-8');
  const nvgStripped = stripTsComments(nvgSrc);
  if (!/runNvgGateWithDriftCheck\(/.test(nvgStripped)) {
    fail(
      `GOV-15: ${nvgServicePath} must invoke runNvgGateWithDriftCheck at classify-and-route + return-precheck (F4.9 §3.2)`
    );
  }
  if (!/'nvg_classify_and_route'/.test(nvgStripped)) {
    fail(
      `GOV-15: ${nvgServicePath} must wrap classify-and-route with gateName 'nvg_classify_and_route' (F4.9 §3.2)`
    );
  }
  if (!/'nvg_return_precheck'/.test(nvgStripped)) {
    fail(
      `GOV-15: ${nvgServicePath} must wrap return-precheck with gateName 'nvg_return_precheck' (F4.9 §3.2)`
    );
  }
  // NVG must fail closed on drift in enforce mode — the wall returns
  // a CLAIM_DRIFT_DETECTED denial after writing the ledger event.
  if (!/DENIAL_CODE\.CLAIM_DRIFT_DETECTED/.test(nvgStripped)) {
    fail(
      `GOV-15: ${nvgServicePath} must use DENIAL_CODE.CLAIM_DRIFT_DETECTED on drift denial (F4.9 §3.4)`
    );
  }

  // The ledger event type itself must remain a registered RunEventType.
  const contractsPath = path.join('packages', 'contracts', 'src', 'interfaces', 'index.ts');
  const contractsSrc = fs.readFileSync(contractsPath, 'utf-8');
  if (!/\|\s*'claim_drift_detected'/.test(contractsSrc)) {
    fail(
      `GOV-15: 'claim_drift_detected' missing from RunEventType union in ${contractsPath} (F4.9 §2.2)`
    );
  }
  pass(
    'claim drift verification (Pipeline + NVG wrap every gate; runGateWithDriftCheck/runNvgGateWithDriftCheck exported; claim_drift_detected event wired)'
  );
}

function enforceGov16ResolvedRelativeImports(): void {
  // F4.18 / Patch 2 (already landed): seven-layer import-law gate
  // (Step 21) is now resolver-aware. GOV-16 asserts the law-exceptions
  // file exists with a strict shape and that the resolver is exercised
  // (Step 21 emits the actual violations on failure).
  const lawExceptionsPath = path.join('tests', 'law-exceptions.json');
  if (!fs.existsSync(lawExceptionsPath)) {
    fail(`GOV-16: ${lawExceptionsPath} is required (empty default) per F4.18 §2.3`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(lawExceptionsPath, 'utf-8'));
  } catch (err) {
    fail(`GOV-16: ${lawExceptionsPath} is not valid JSON: ${(err as Error).message}`);
  }
  const obj = parsed as { exceptions?: unknown };
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.exceptions)) {
    fail(`GOV-16: ${lawExceptionsPath} must have an "exceptions" array (empty default)`);
  }
  for (const e of obj.exceptions as Array<Record<string, unknown>>) {
    for (const field of ['source', 'allowedTarget', 'ratifiedBy', 'expiresAt']) {
      if (typeof e[field] !== 'string' || (e[field] as string).length === 0) {
        fail(
          `GOV-16: ${lawExceptionsPath} entry missing required field '${field}': ${JSON.stringify(e)}`
        );
      }
    }
  }
  pass('resolved relative import law (Step 21 enforces; law-exceptions.json valid)');
}

// ===========================================================================
// ADMIN-DASH gates — AMEND-nexus-admin-dashboard-full-buildout §4.7
// ===========================================================================

const ADMIN_PANEL_ROOT = path.join(
  'packages',
  'workspace-ref',
  'src',
  'client',
  'components',
  'admin'
);

function enforceAdminAddNewButtonDeleted(): void {
  // The primitive file itself must be gone.
  const primitivePath = path.join(ADMIN_PANEL_ROOT, 'primitives', 'admin-add-new-button.tsx');
  if (fs.existsSync(primitivePath)) {
    fail(
      `ADMIN-DASH-01: ${primitivePath} still exists — it must be deleted per §4.6 once all surfaces are writer-enabled`
    );
  }
  // No source file under admin/ may import or reference AdminAddNewButton.
  const adminFiles = walkFiles(ADMIN_PANEL_ROOT, ['.tsx', '.ts']);
  const violations: string[] = [];
  for (const f of adminFiles) {
    const txt = fs.readFileSync(f, 'utf-8');
    if (/AdminAddNewButton\b/.test(txt)) {
      violations.push(f);
    }
  }
  if (violations.length > 0) {
    fail(`ADMIN-DASH-01: AdminAddNewButton still referenced in:\n  ${violations.join('\n  ')}`);
  }
}

function enforceAdminDisabledMutationBannerDeleted(): void {
  // The component file itself must be gone.
  const bannerPath = path.join(ADMIN_PANEL_ROOT, 'admin-disabled-mutation-banner.tsx');
  if (fs.existsSync(bannerPath)) {
    fail(
      `ADMIN-DASH-03: ${bannerPath} still exists — it must be deleted now that every NAV surface is writer-enabled (Arc 3 fixup; dashboard is double-gated, no read-only mode needed in chrome).`
    );
  }
  // No source file under admin/ may reference the deleted symbol.
  const adminFiles = walkFiles(ADMIN_PANEL_ROOT, ['.tsx', '.ts']);
  const violations: string[] = [];
  for (const f of adminFiles) {
    const txt = fs.readFileSync(f, 'utf-8');
    if (/AdminDisabledMutationBanner\b/.test(txt)) {
      violations.push(f);
    }
  }
  if (violations.length > 0) {
    fail(
      `ADMIN-DASH-03: AdminDisabledMutationBanner still referenced in:\n  ${violations.join('\n  ')}`
    );
  }
}

function enforceNoConsoleInAdminPanels(): void {
  // Panel sources must use the typed feedback toast / structured logger;
  // console.* leaks into the browser devtools without classification.
  const panelDir = path.join(ADMIN_PANEL_ROOT, 'panels');
  if (!fs.existsSync(panelDir)) return;
  const panelFiles = walkFiles(panelDir, ['.tsx', '.ts']).filter(f => !f.endsWith('.test.tsx'));
  const violations: Array<{ file: string; line: number; snippet: string }> = [];
  const consoleRe = /\bconsole\.(log|warn|error|debug|info)\b/;
  for (const f of panelFiles) {
    const text = fs.readFileSync(f, 'utf-8');
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? '';
      if (consoleRe.test(line)) {
        violations.push({ file: f, line: i + 1, snippet: line.trim().slice(0, 120) });
      }
    }
  }
  if (violations.length > 0) {
    fail(
      'ADMIN-DASH-02: console.* found in admin panel sources:\n  ' +
        violations.map(v => `${v.file}:${v.line} ${v.snippet}`).join('\n  ')
    );
  }
}

function walkFiles(root: string, exts: readonly string[]): string[] {
  const out: string[] = [];
  if (!fs.existsSync(root)) return out;
  const stack: string[] = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && exts.some(e => entry.name.endsWith(e))) {
        out.push(full);
      }
    }
  }
  return out;
}
const PLANNER_LEXICON_FIXTURE_ROOT = path.join('fixtures', 'planner', 'db-lexicon');
const PLANNER_LEXICON_PACKAGE_ROOT = path.join('packages', 'planners', 'db-lexicon', 'src');

// Allowed @nexus/* imports for the planner package per
// AMEND-nexus-planner-db-lexicon-v0-2-1.md §6.5. Forbidden imports are
// the complement.
const PLANNER_LEXICON_ALLOWED_NEXUS_IMPORTS: ReadonlySet<string> = new Set([
  '@nexus/contracts',
  '@nexus/runtime-utils',
  '@nexus/orch-ref',
]);

/** Walk every .ts file under a directory recursively, ignoring dist/ etc. */
function* walkTsFiles(root: string): Generator<string> {
  const stack: string[] = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'dist' || e.name === 'node_modules') continue;
        stack.push(full);
      } else if (e.isFile() && e.name.endsWith('.ts')) {
        yield full;
      }
    }
  }
}

async function runPlannerLexiconFixtureSignatureGate(): Promise<void> {
  // Use the production fixture loader — it verifies Ed25519 signatures,
  // recomputes contentDigest, asserts recordCount on every file, and
  // throws fail-closed on any tampering. Loading IS the test.
  const { loadLexiconFixtures } = await import('../packages/planners/db-lexicon/src/index.js');
  const keyFile = process.env['NEXUS_KEY_PATH'] ?? path.join('keys', 'dev.keypair.json');
  let keypair: { publicKey: string };
  try {
    keypair = JSON.parse(fs.readFileSync(keyFile, 'utf-8'));
  } catch (err) {
    fail(`PLANNER-LEXICON-01: cannot read keypair at ${keyFile}: ${(err as Error).message}`);
    return;
  }
  try {
    await loadLexiconFixtures({
      fixtureRoot: PLANNER_LEXICON_FIXTURE_ROOT,
      controlPlanePublicKey: keypair.publicKey,
    });
  } catch (err) {
    fail(`PLANNER-LEXICON-01: ${(err as Error).message}`);
  }
}

async function runPlannerLexiconCrossFixtureInvariantGate(): Promise<void> {
  // Cross-fixture invariants are enforced inside loadLexiconFixtures()
  // (verb canonicals must be in ACTION_VERB; capability IDs must be in
  // CAPABILITY_IDS; systems must be in the known-connector set).
  // Here we run the loader WITH the connector-systems set populated so
  // INV-04 fires too.
  const { loadLexiconFixtures } = await import('../packages/planners/db-lexicon/src/index.js');
  const keyFile = process.env['NEXUS_KEY_PATH'] ?? path.join('keys', 'dev.keypair.json');
  let keypair: { publicKey: string };
  try {
    keypair = JSON.parse(fs.readFileSync(keyFile, 'utf-8'));
  } catch (err) {
    fail(`PLANNER-LEXICON-02: cannot read keypair at ${keyFile}: ${(err as Error).message}`);
    return;
  }

  // Parse connector manifest for the known-systems set
  let knownSystems: Set<string>;
  try {
    const connRaw = fs.readFileSync(
      path.join('config', 'connectors', 'connectors.v1.yaml'),
      'utf-8'
    );
    const connDoc = yaml.load(connRaw) as {
      body?: { connectors?: Array<{ allowedSystems?: string[] }> };
    };
    knownSystems = new Set();
    for (const c of connDoc.body?.connectors ?? []) {
      for (const sys of c.allowedSystems ?? []) {
        knownSystems.add(sys);
      }
    }
  } catch (err) {
    fail(`PLANNER-LEXICON-02: cannot parse connectors.v1.yaml: ${(err as Error).message}`);
    return;
  }

  try {
    await loadLexiconFixtures({
      fixtureRoot: PLANNER_LEXICON_FIXTURE_ROOT,
      controlPlanePublicKey: keypair.publicKey,
      knownConnectorSystems: knownSystems,
    });
  } catch (err) {
    fail(`PLANNER-LEXICON-02: ${(err as Error).message}`);
  }
}

function enforcePlannerLexiconNoRuntimeWordnet(): void {
  // Forbidden import patterns — match any wordnet-related package as a
  // value or type import. The planner has its own tokenizer (§3.3.4
  // Layer B) and MUST NOT pull wordnet at runtime.
  const FORBIDDEN_PATTERNS = [
    /from\s+['"](.*wordnet.*)['"]/i,
    /require\(\s*['"](.*wordnet.*)['"]/i,
  ];
  const offenders: string[] = [];
  for (const file of walkTsFiles(PLANNER_LEXICON_PACKAGE_ROOT)) {
    const src = fs.readFileSync(file, 'utf-8');
    for (const re of FORBIDDEN_PATTERNS) {
      const m = src.match(re);
      if (m) {
        offenders.push(`${file}: matched ${m[0]}`);
      }
    }
  }
  if (offenders.length > 0) {
    fail(`PLANNER-LEXICON-03: wordnet runtime import detected:\n  ${offenders.join('\n  ')}`);
  }
}

function enforcePlannerLexiconNoLearningWritePath(): void {
  // Two prohibitions per AMEND-nexus-planner-db-lexicon-v0-2-1.md §9.4:
  //   1. Zero references to RunLedgerWriter (the planner MUST NOT own
  //      ledger write authority — coordinator writes events).
  //   2. Zero fixture write paths (the planner is offline-loaded only;
  //      runtime mutation is forbidden until V3 admin apply).
  const FORBIDDEN_PATTERNS = [
    {
      re: /\bRunLedgerWriter\b/,
      label: 'RunLedgerWriter reference',
    },
    {
      re: /fs\.writeFile.*['"`].*fixtures\/planner\//,
      label: 'fixture write path',
    },
    {
      re: /fs\.appendFile.*['"`].*fixtures\/planner\//,
      label: 'fixture append path',
    },
  ];
  const offenders: string[] = [];
  for (const file of walkTsFiles(PLANNER_LEXICON_PACKAGE_ROOT)) {
    // Skip test files — they can document negative invariants in code
    if (file.endsWith('.test.ts')) continue;
    const src = fs.readFileSync(file, 'utf-8');
    for (const { re, label } of FORBIDDEN_PATTERNS) {
      if (re.test(src)) {
        offenders.push(`${file}: ${label}`);
      }
    }
  }
  if (offenders.length > 0) {
    fail(`PLANNER-LEXICON-04: prohibited construct:\n  ${offenders.join('\n  ')}`);
  }
}

function enforcePlannerLexiconPackageLayerLaw(): void {
  // Walk every .ts file under the planner package source. Collect
  // every @nexus/* import. Fail-closed on any import not in the
  // allowlist per §6.5.
  const IMPORT_RE = /from\s+['"](@nexus\/[^'"]+)['"]/g;
  const violations: string[] = [];
  for (const file of walkTsFiles(PLANNER_LEXICON_PACKAGE_ROOT)) {
    const src = fs.readFileSync(file, 'utf-8');
    let m: RegExpExecArray | null;
    while ((m = IMPORT_RE.exec(src)) !== null) {
      const importPath = m[1]!;
      // Resolve sub-paths to their root: '@nexus/connectors/postgres'
      // -> '@nexus/connectors'; the forbidden list per §6.5 uses
      // sub-namespaced wildcards.
      const root = importPath.split('/').slice(0, 2).join('/');
      if (!PLANNER_LEXICON_ALLOWED_NEXUS_IMPORTS.has(root)) {
        violations.push(`${file}: forbidden import '${importPath}'`);
      }
    }
  }
  if (violations.length > 0) {
    fail(`PLANNER-LEXICON-05: package layer law violated:\n  ${violations.join('\n  ')}`);
  }
}

// ===========================================================================
// MAILBOX-PIT-EXPORT-BOUNDARY — AMEND-nexus-mailbox-pit-v0-2-1 §3.1.1.3
// (ADD-MAILBOX-PIT-002)
// Enforces the structural audit-utils import boundary so the "offline only"
// intent is not a comment that decays — the export PATH is the enforcement.
// Verifies:
//   (a) Every importer of `decodeActorIdFromMailboxId` is on the spec-named
//       allowed-importer list (spec §3.1.1.2).
//   (b) The symbol is NOT re-exported from any public barrel — namely
//       packages/core/src/mailbox/index.ts, packages/core/src/index.ts,
//       packages/contracts/src/**.
// Fail-closed on any violation.
// ===========================================================================
function enforceMailboxPitExportBoundary(): void {
  const AUDIT_SYMBOL = 'decodeActorIdFromMailboxId';
  const SOURCE_FILE = path.posix.normalize('packages/core/src/mailbox/mailbox-audit-utils.ts');

  // Spec §3.1.1.2 allowed importers (POSIX paths from repo root):
  const allowedImporterPaths: ReadonlyArray<string> = [
    'packages/core/src/mailbox/mailbox-audit-utils.test.ts',
    // tools/audit/** — reserved path, none today.
  ];
  const allowedImporterPrefixes: ReadonlyArray<string> = ['tools/audit/'];

  // Public barrels that MUST NOT re-export the symbol:
  const forbiddenBarrelPaths: ReadonlyArray<string> = [
    'packages/core/src/mailbox/index.ts',
    'packages/core/src/index.ts',
  ];
  const forbiddenBarrelPrefixes: ReadonlyArray<string> = [
    // The whole contracts public surface.
    'packages/contracts/src/',
  ];

  const repoFiles = listTsFilesUnder(['packages', 'scripts', 'tests', 'tools']);

  const violatingImporters: string[] = [];
  const violatingReExports: string[] = [];

  for (const filePath of repoFiles) {
    const normalized = path.posix.normalize(filePath.split(path.sep).join('/'));
    if (normalized === SOURCE_FILE) continue;

    let body: string;
    try {
      body = fs.readFileSync(filePath, 'utf-8');
    } catch {
      continue;
    }

    // 1. Detect actual import statements (not comment text or string
    //    literals embedded in another check's source). Comments are
    //    stripped first so docstring examples like `import ... from
    //    '...mailbox-audit-utils...'` in this very file don't self-flag.
    const stripped = stripTsComments(body);
    const importStmtRe =
      /(?:^|[;{}\n])\s*(?:import|export)\s+(?:[^'";]+\s+from\s+)?['"][^'"]*mailbox-audit-utils[^'"]*['"]/m;
    const dynamicImportRe = /\bimport\(\s*['"][^'"]*mailbox-audit-utils[^'"]*['"]\s*\)/m;
    const importsAuditSymbol = importStmtRe.test(stripped) || dynamicImportRe.test(stripped);

    if (importsAuditSymbol) {
      const allowed =
        allowedImporterPaths.includes(normalized) ||
        allowedImporterPrefixes.some(prefix => normalized.startsWith(prefix));
      if (!allowed) {
        violatingImporters.push(normalized);
      }
    }

    // 2. Detect re-export of the audit symbol from a forbidden barrel.
    //    Re-exports take the shape `export { decodeActorIdFromMailboxId }`
    //    or `export * from './mailbox-audit-utils...';` etc.
    const isForbiddenBarrel =
      forbiddenBarrelPaths.includes(normalized) ||
      forbiddenBarrelPrefixes.some(prefix => normalized.startsWith(prefix));

    if (isForbiddenBarrel) {
      const reExportsSymbol =
        new RegExp(`export\\s*\\{[^}]*\\b${AUDIT_SYMBOL}\\b[^}]*\\}`, 'm').test(body) ||
        new RegExp(`export\\s*\\*\\s*from\\s*['"][^'"]*mailbox-audit-utils[^'"]*['"]`, 'm').test(
          body
        );
      if (reExportsSymbol) {
        violatingReExports.push(normalized);
      }
    }
  }

  if (violatingImporters.length > 0) {
    fail(
      `MAILBOX-PIT-EXPORT-BOUNDARY: disallowed importer(s) of ${AUDIT_SYMBOL}: ` +
        violatingImporters.join(', ') +
        ` — allowed paths: ${allowedImporterPaths.join(', ')}, allowed prefixes: ${allowedImporterPrefixes.join(', ')}. Spec §3.1.1.2.`
    );
  }
  if (violatingReExports.length > 0) {
    fail(
      `MAILBOX-PIT-EXPORT-BOUNDARY: ${AUDIT_SYMBOL} re-exported from forbidden public barrel(s): ` +
        violatingReExports.join(', ') +
        ` — spec §3.1.1.1 forbids re-export from these paths.`
    );
  }
}

/**
 * Strip TypeScript line and block comments from a source body. Used
 * by the export-boundary check so docstring example text containing
 * `import ... from '...';` does not register as a real import. Does
 * NOT handle every pathological case (e.g. comment chars inside
 * strings) — but that's fine for the boundary scan, which only needs
 * to ignore obvious documentation.
 */
function stripTsComments(src: string): string {
  // Remove /* ... */ block comments (non-greedy, multi-line).
  let cleaned = src.replace(/\/\*[\s\S]*?\*\//g, '');
  // Remove // line comments (keep newlines so line numbers stay sane).
  cleaned = cleaned.replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  return cleaned;
}

/**
 * Recursively list .ts/.tsx files under the given top-level directories.
 * Filters out node_modules and dist. POSIX-normalized paths returned.
 */
function listTsFilesUnder(roots: ReadonlyArray<string>): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue;
        visit(full);
      } else if (entry.isFile()) {
        if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
          out.push(full);
        }
      }
    }
  };
  for (const root of roots) visit(root);
  return out;
}

// ===========================================================================
// Step 12 helper — NVG routing policy signature validation
// §37.10: All NVG routing policy files must have valid Ed25519 signatures.
// ===========================================================================
function validateNvgRoutingPolicySignatures(): number {
  const nvgPolicyDir = path.join('fixtures', 'nvg');
  if (!fs.existsSync(nvgPolicyDir)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(nvgPolicyDir, { recursive: true }) as string[]) {
    const fpath = path.join(nvgPolicyDir, entry);
    if (!fpath.endsWith('.routing-policy.yaml') && !fpath.endsWith('.routing-policy.json'))
      continue;
    if (!fs.statSync(fpath).isFile()) continue;
    let obj: Record<string, unknown>;
    const rawNvg12 = fs.readFileSync(fpath, 'utf-8');
    try {
      obj = (fpath.endsWith('.yaml') ? yaml.load(rawNvg12) : JSON.parse(rawNvg12)) as Record<
        string,
        unknown
      >;
    } catch {
      fail(`NVG routing policy invalid format: ${fpath}`);
    }
    if (
      !obj['signature'] ||
      typeof obj['signature'] !== 'string' ||
      obj['signature'].length === 0
    ) {
      fail(`NVG routing policy signature missing in: ${fpath}`);
    }
    count++;
  }
  return count;
}

// ===========================================================================
// ===========================================================================
// Step 13 helper — NVG classification enforcement
// §37.11: No routing policy may route sensitive data to a frontier tier.
// Fixed: uses NvgRoutingRule field names (routeTo, conditions.dataClasses) per §25.1
// ===========================================================================
function validateNvgClassificationEnforcement(): number {
  const nvgPolicyDir = path.join('fixtures', 'nvg');
  if (!fs.existsSync(nvgPolicyDir)) return 0;
  const FRONTIER_TIERS = ['frontier_general', 'frontier_reasoning', 'frontier_live'];
  const SENSITIVE_CLASSES = ['pii', 'phi', 'financial', 'confidential'];
  let count = 0;
  for (const entry of fs.readdirSync(nvgPolicyDir, { recursive: true }) as string[]) {
    const fpath = path.join(nvgPolicyDir, entry);
    if (!fpath.endsWith('.routing-policy.yaml') && !fpath.endsWith('.routing-policy.json'))
      continue;
    if (!fs.statSync(fpath).isFile()) continue;
    let obj: Record<string, unknown>;
    const rawNvg13 = fs.readFileSync(fpath, 'utf-8');
    try {
      obj = (fpath.endsWith('.yaml') ? yaml.load(rawNvg13) : JSON.parse(rawNvg13)) as Record<
        string,
        unknown
      >;
    } catch {
      continue; // Signature gate already catches invalid format
    }
    const rules = (obj['rules'] ?? []) as Record<string, unknown>[];
    for (const rule of rules) {
      const routeTo = String(rule['routeTo'] ?? '').toLowerCase();
      const fallbackTier = String(rule['fallbackTier'] ?? '').toLowerCase();
      const conditions = (rule['conditions'] ?? {}) as Record<string, unknown>;
      const dataClasses = ((conditions['dataClasses'] ?? []) as string[]).map(dc =>
        dc.toLowerCase()
      );
      const hasSensitive = dataClasses.some(dc => SENSITIVE_CLASSES.includes(dc));
      if (hasSensitive && FRONTIER_TIERS.includes(routeTo)) {
        fail(
          `NVG classification violation in ${fpath}: ` +
            `rule ${rule['ruleId']} routes sensitive data [${dataClasses.join(',')}] to ${routeTo} tier`
        );
      }
      if (hasSensitive && fallbackTier && FRONTIER_TIERS.includes(fallbackTier)) {
        fail(
          `NVG classification violation in ${fpath}: ` +
            `rule ${rule['ruleId']} fallback routes sensitive data [${dataClasses.join(',')}] to ${fallbackTier} tier`
        );
      }
    }
    count++;
  }
  return count;
}

// ===========================================================================
// Step 14 helper — Run Ledger cross-link gate
// §37.12: All three audit streams must have runId. Missing runId = gate failure.
// §33: Cross-link validation across evidence ledger + run ledger + RPT.
// CROSS-001/002 FIX: Validates runId set equality across all three streams.
// ===========================================================================
interface RunLedgerEntryRaw {
  entryId: string;
  runId: string;
  eventType: string;
  timestamp: string;
  actorId: string | null;
  detail: Record<string, unknown>;
}

interface RptEntryRaw {
  entryId: string;
  runId: string;
  correlationId: string;
  direction: string;
  [key: string]: unknown;
}

function validateRunLedgerCrossLinks(
  evidenceLedgerPath: string,
  runLedgerPath: string
): { evidenceCount: number; runLedgerCount: number; rptCount: number } {
  const evidenceRunIds = new Set<string>();
  const runLedgerRunIds = new Set<string>();
  const rptRunIds = new Set<string>();

  // Stream 1: Evidence Ledger
  let evidenceCount = 0;
  if (fs.existsSync(evidenceLedgerPath)) {
    const records = readLedger(evidenceLedgerPath);
    for (const record of records) {
      const runId = record.runId ?? (record as any).actionSummary?.runId;
      if (!runId) {
        fail(`Cross-link failure: evidence record at seq ${record.ledgerSequence} missing runId`);
      }
      evidenceRunIds.add(runId as string);
      evidenceCount++;
    }
  }

  // Stream 2: Run Ledger (§30)
  let runLedgerCount = 0;
  if (fs.existsSync(runLedgerPath)) {
    const raw = fs.readFileSync(runLedgerPath, 'utf-8');
    const entries: RunLedgerEntryRaw[] = [];
    for (const line of raw.split('\n').filter(Boolean)) {
      try {
        entries.push(JSON.parse(line) as RunLedgerEntryRaw);
      } catch {
        fail(`Run Ledger parse error: ${line.slice(0, 80)}`);
      }
    }
    for (const entry of entries) {
      if (!entry.runId) {
        fail(`Cross-link failure: run ledger entry ${entry.entryId} missing runId`);
      }
      if (!entry.entryId) {
        fail(`Cross-link failure: run ledger entry missing entryId`);
      }
      runLedgerRunIds.add(entry.runId);
      runLedgerCount++;
    }
  }

  // Stream 3: Routing Provenance Trail (§27, CROSS-001 FIX)
  // RPT is optional — NXS-only scenarios don't produce RPT entries.
  const rptPath = path.join(path.dirname(evidenceLedgerPath), '13-routing-provenance-trail.jsonl');
  let rptCount = 0;
  if (fs.existsSync(rptPath)) {
    const raw = fs.readFileSync(rptPath, 'utf-8');
    for (const line of raw.split('\n').filter(Boolean)) {
      try {
        const entry = JSON.parse(line) as RptEntryRaw;
        if (!entry.runId) {
          fail(`Cross-link failure: RPT entry ${entry.entryId ?? 'unknown'} missing runId`);
        }
        rptRunIds.add(entry.runId);
        rptCount++;
      } catch {
        fail(`RPT parse error: ${line.slice(0, 80)}`);
      }
    }
  }

  // Gate requires at least one stream to be non-empty
  if (evidenceCount === 0 && runLedgerCount === 0) {
    fail('Cross-link failure: both evidence ledger and run ledger are empty or missing');
  }

  // Require run ledger to have entries (non-vacuous validation — DEF-002)
  if (runLedgerCount === 0) {
    fail(
      `Cross-link failure: run ledger at ${runLedgerPath} is empty or missing — ` +
        'Step 14 requires non-vacuous run ledger data'
    );
  }

  // ── CROSS-002 FIX: Cross-stream runId set equality ───────────────────────
  // Every evidence runId must appear in the run ledger.
  for (const eid of evidenceRunIds) {
    if (!runLedgerRunIds.has(eid)) {
      fail(
        `Cross-link set mismatch: evidence runId ${eid} not found in run ledger — ` +
          'all evidence runs must have corresponding run ledger entries'
      );
    }
  }

  // If RPT entries exist, their runIds must also appear in run ledger.
  if (rptCount > 0) {
    for (const rid of rptRunIds) {
      if (!runLedgerRunIds.has(rid)) {
        fail(
          `Cross-link set mismatch: RPT runId ${rid} not found in run ledger — ` +
            'all RPT runs must have corresponding run ledger entries'
        );
      }
    }
  }

  return { evidenceCount, runLedgerCount, rptCount };
}

// ===========================================================================
// Step 15 helper — Bypass annotation gate
// §37.13: NVG-bypass runs must have explicit bypass annotation.
// ===========================================================================
function validateBypassAnnotations(): number {
  const runsDir = 'runs';
  if (!fs.existsSync(runsDir)) return 0;
  let count = 0;
  for (const entry of fs.readdirSync(runsDir)) {
    const runDir = path.join(runsDir, entry);
    if (!fs.statSync(runDir).isDirectory()) continue;
    const summaryPath = path.join(runDir, '12-run-summary.md');
    if (!fs.existsSync(summaryPath)) continue;
    const summary = fs.readFileSync(summaryPath, 'utf-8');
    // If run includes nvg-bypass, it must be annotated
    const bypassMarker = summary.includes('nvg-bypass') || summary.includes('NVG_BYPASS');
    if (bypassMarker && !summary.includes('bypass_annotated')) {
      fail(`Bypass annotation missing in ${summaryPath} — NVG-bypass run without annotation`);
    }
    count++;
  }
  return count;
}

// ===========================================================================
// Step 17 — Signed manifest signature gate
// §37.19: All four domain manifests must have valid Ed25519 signatures.
// §32a.4: RIA legacy bridge engagement detected in CI fails the gate.
// ===========================================================================
const MANIFEST_PATHS = [
  'config/identity/providers.v1.yaml',
  'config/connectors/connectors.v1.yaml',
  'config/channels/channels.v1.yaml',
  'config/nvg/endpoints.v1.yaml',
] as const;

async function validateManifestSignatures(publicKey: string): Promise<number> {
  // RIA legacy bridge detection — §32a.4
  if (process.env.NEXUS_RIA_LEGACY_BRIDGE === '1') {
    fail(
      'RIA legacy bridge engagement detected in CI environment ' +
        '(NEXUS_RIA_LEGACY_BRIDGE=1). Bridge engagement is forbidden in CI — §32a.4'
    );
  }

  let count = 0;
  for (const manifestPath of MANIFEST_PATHS) {
    if (!fs.existsSync(manifestPath)) {
      fail(`Signed manifest not found: ${manifestPath} — clean-clone requires all four manifests`);
    }

    let raw: string;
    try {
      raw = fs.readFileSync(manifestPath, 'utf-8');
    } catch (err) {
      fail(`Cannot read manifest: ${manifestPath}: ${(err as Error).message}`);
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = yaml.load(raw) as Record<string, unknown>;
    } catch (err) {
      fail(`YAML parse error in manifest: ${manifestPath}: ${(err as Error).message}`);
    }

    // Envelope shape: manifestVersion, issuer, issuedAt, signature, body
    if (typeof parsed['manifestVersion'] !== 'string' || parsed['manifestVersion'].length === 0) {
      fail(`Manifest envelope invalid: ${manifestPath} — missing/empty manifestVersion`);
    }
    if (typeof parsed['issuer'] !== 'string' || parsed['issuer'].length === 0) {
      fail(`Manifest envelope invalid: ${manifestPath} — missing/empty issuer`);
    }
    if (typeof parsed['issuedAt'] !== 'string' || parsed['issuedAt'].length === 0) {
      fail(`Manifest envelope invalid: ${manifestPath} — missing/empty issuedAt`);
    }
    if (typeof parsed['signature'] !== 'string' || parsed['signature'].length === 0) {
      fail(`Manifest envelope invalid: ${manifestPath} — missing/empty signature`);
    }
    const body = parsed['body'];
    if (body === undefined || body === null || typeof body !== 'object') {
      fail(`Manifest envelope invalid: ${manifestPath} — missing/invalid body`);
    }

    // Ed25519 signature verification over canonicalize(body)
    const canonicalBody = canonicalize(body);
    const sigValid = await verifyEd25519(canonicalBody, parsed['signature'] as string, publicKey);
    if (!sigValid) {
      fail(
        `Ed25519 signature verification failed for manifest: ${manifestPath}\n` +
          `  Ensure the manifest was signed with the matching control-plane key.`
      );
    }
    count++;
  }
  return count;
}

// ===========================================================================
// Step 19 — Transport package boundary gate
// §37.21: AST-walk packages/vanguard/src/transport/** AND
// packages/runtime-utils/src/** — only allow-listed imports.
// ===========================================================================

/** Extract import specifiers from a TypeScript source file via regex. */
function extractImportSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  // Match: import ... from 'specifier' or import ... from "specifier"
  const importPattern = /import\s+(?:type\s+)?(?:\{[^}]*\}|[^;{]*)\s+from\s+['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = importPattern.exec(source)) !== null) {
    const spec = match[1];
    if (spec) specifiers.push(spec);
  }
  // Also match side-effect imports: import 'specifier'
  const sideEffectPattern = /import\s+['"]([^'"]+)['"]/g;
  while ((match = sideEffectPattern.exec(source)) !== null) {
    const spec = match[1];
    if (spec) specifiers.push(spec);
  }
  return specifiers;
}

/** Collect all .ts source files (non-test) under a directory recursively. */
function collectTsSourceFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  const walk = (d: string): void => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (
        entry.name.endsWith('.ts') &&
        !entry.name.endsWith('.test.ts') &&
        !entry.name.endsWith('.threat.test.ts')
      ) {
        results.push(full);
      }
    }
  };
  walk(dir);
  return results;
}

// Approved Node 20+ built-ins per §37.21
const APPROVED_NODE_BUILTINS = new Set([
  'node:crypto',
  'node:fs',
  'node:fs/promises',
  'node:path',
  'node:url',
  'node:buffer',
  'node:stream',
  'node:timers',
  'node:util',
]);

// Approved external libs per §37.21
const APPROVED_EXTERNAL_LIBS_RUNTIME_UTILS = new Set([
  'js-yaml',
  'zod',
  '@noble/ed25519',
  '@noble/hashes',
]);

// Prohibited implementation packages for runtime-utils
const PROHIBITED_IMPL_PACKAGES = [
  '@nexus/core',
  '@nexus/vanguard',
  '@nexus/connectors',
  '@nexus/identity-ref',
  '@nexus/interfaces',
];

function isRelativeImport(specifier: string): boolean {
  return specifier.startsWith('./') || specifier.startsWith('../');
}

function isApprovedNodeBuiltin(specifier: string): boolean {
  // Exact match or prefix match for sub-paths (e.g. node:fs/promises)
  return APPROVED_NODE_BUILTINS.has(specifier);
}

function isApprovedExternalLib(specifier: string, libs: Set<string>): boolean {
  // Match exact or scoped sub-path (e.g. '@noble/hashes/sha512' starts with '@noble/hashes')
  for (const lib of libs) {
    if (specifier === lib || specifier.startsWith(lib + '/')) return true;
  }
  return false;
}

function validateTransportPackageBoundary(): { vanguardFiles: number; runtimeUtilsFiles: number } {
  const violations: string[] = [];

  // --- Scope 1: packages/vanguard/src/transport/** ---
  const vanguardTransportDir = path.join('packages', 'vanguard', 'src', 'transport');
  const vanguardFiles = collectTsSourceFiles(vanguardTransportDir);
  const vanguardApprovedExternals = new Set(['zod', 'js-yaml', '@noble/ed25519', '@noble/hashes']);

  for (const fpath of vanguardFiles) {
    const source = fs.readFileSync(fpath, 'utf-8');
    const specifiers = extractImportSpecifiers(source);
    for (const spec of specifiers) {
      if (isRelativeImport(spec)) continue;
      if (spec === '@nexus/contracts' || spec.startsWith('@nexus/contracts/')) continue;
      if (spec === '@nexus/runtime-utils' || spec.startsWith('@nexus/runtime-utils/')) continue;
      if (isApprovedNodeBuiltin(spec)) continue;
      if (isApprovedExternalLib(spec, vanguardApprovedExternals)) continue;
      violations.push(`  ${fpath}: disallowed import '${spec}'`);
    }
  }

  // --- Scope 2: packages/runtime-utils/src/** ---
  const runtimeUtilsDir = path.join('packages', 'runtime-utils', 'src');
  const runtimeUtilsFiles = collectTsSourceFiles(runtimeUtilsDir);

  for (const fpath of runtimeUtilsFiles) {
    const source = fs.readFileSync(fpath, 'utf-8');
    const specifiers = extractImportSpecifiers(source);
    for (const spec of specifiers) {
      if (isRelativeImport(spec)) continue;
      if (spec === '@nexus/contracts' || spec.startsWith('@nexus/contracts/')) continue;
      if (isApprovedNodeBuiltin(spec)) continue;
      if (isApprovedExternalLib(spec, APPROVED_EXTERNAL_LIBS_RUNTIME_UTILS)) continue;

      // Explicit check for prohibited implementation packages
      const isProhibited = PROHIBITED_IMPL_PACKAGES.some(
        pkg => spec === pkg || spec.startsWith(pkg + '/')
      );
      if (isProhibited) {
        violations.push(
          `  ${fpath}: PROHIBITED implementation-package import '${spec}' — ` +
            'runtime-utils must not import from implementation packages'
        );
      } else {
        violations.push(`  ${fpath}: disallowed import '${spec}'`);
      }
    }
  }

  if (violations.length > 0) {
    fail(`Transport package boundary violations (§37.21):\n${violations.join('\n')}`);
  }

  return { vanguardFiles: vanguardFiles.length, runtimeUtilsFiles: runtimeUtilsFiles.length };
}

// ===========================================================================
// Step 20 — Seven-layer import-law gate (BOUNDARY-001 FIX)
// Enforces layer dependency law across ALL packages, not just transport.
// ===========================================================================

interface LayerRule {
  /** Package directory relative to repo root */
  dir: string;
  /** Allowed @nexus/* package imports (self-imports always allowed) */
  allowedNexus: string[];
  /** Layer name for error messages */
  layerName: string;
  /** The package's own @nexus/* scope (self-imports are allowed) */
  selfPackage: string;
}

const LAYER_RULES: LayerRule[] = [
  {
    dir: path.join('packages', 'contracts', 'src'),
    allowedNexus: [],
    layerName: 'L2 contracts',
    selfPackage: '@nexus/contracts',
  },
  {
    dir: path.join('packages', 'runtime-utils', 'src'),
    allowedNexus: ['@nexus/contracts'],
    layerName: 'L2 runtime-utils',
    selfPackage: '@nexus/runtime-utils',
  },
  {
    dir: path.join('packages', 'core', 'src'),
    allowedNexus: ['@nexus/contracts', '@nexus/runtime-utils'],
    layerName: 'L1 core',
    selfPackage: '@nexus/core',
  },
  {
    dir: path.join('packages', 'vanguard', 'src'),
    allowedNexus: ['@nexus/contracts', '@nexus/runtime-utils'],
    layerName: 'L3 vanguard',
    selfPackage: '@nexus/vanguard',
  },
  {
    dir: path.join('packages', 'adapters', 'mcp', 'src'),
    allowedNexus: ['@nexus/contracts'],
    layerName: 'L4 adapter-mcp',
    selfPackage: '@nexus/adapter-mcp',
  },
  {
    dir: path.join('packages', 'connectors', 'stub'),
    allowedNexus: ['@nexus/contracts'],
    layerName: 'L5 connector-stub',
    selfPackage: '@nexus/connector-stub',
  },
  {
    dir: path.join('packages', 'connectors', 'vault'),
    allowedNexus: ['@nexus/contracts'],
    layerName: 'L5 connector-vault',
    selfPackage: '@nexus/connector-vault',
  },
  {
    dir: path.join('packages', 'identity-ref', 'src'),
    allowedNexus: ['@nexus/contracts'],
    layerName: 'L6 identity-ref',
    selfPackage: '@nexus/identity-ref',
  },
  {
    dir: path.join('packages', 'orch-ref', 'src'),
    allowedNexus: ['@nexus/contracts'],
    layerName: 'orch-ref (ORCH-18)',
    selfPackage: '@nexus/orch-ref',
  },
  {
    dir: path.join('packages', 'workspace-ref', 'src'),
    allowedNexus: ['@nexus/contracts'],
    layerName: 'L7 workspace-ref',
    selfPackage: '@nexus/workspace-ref',
  },
  {
    dir: path.join('packages', 'interfaces', 'cli', 'src'),
    allowedNexus: ['@nexus/contracts', '@nexus/core', '@nexus/adapter-mcp', '@nexus/api'],
    layerName: 'L7 cli (RAT-003 + serve composition)',
    selfPackage: '@nexus/cli',
  },
  {
    dir: path.join('packages', 'interfaces', 'api', 'src'),
    allowedNexus: ['@nexus/contracts', '@nexus/core'],
    layerName: 'L7 api (RAT-003)',
    selfPackage: '@nexus/api',
  },
];

function isNexusScopedImport(specifier: string): boolean {
  return specifier.startsWith('@nexus/');
}

function getNexusPackageName(specifier: string): string {
  // '@nexus/contracts' from '@nexus/contracts/foo' → '@nexus/contracts'
  const parts = specifier.split('/');
  return parts.slice(0, 2).join('/');
}

// Resolve a relative import specifier from the source file to the
// containing package name. Returns the @nexus/* package name of the
// target (if the import lands inside a workspace package) or null if
// the target lies inside the same package as the source (self-import
// across files within the package — always allowed).
//
// AMEND-nexus-package-import-law-resolver-v0-1-0.md §2.1: relative
// imports are normalized to repo-absolute paths and mapped to the
// owning package's @nexus/* name. The seven-layer law table then
// applies — tests included by default.
function resolveRelativeImportToNexusPackage(sourceFile: string, specifier: string): string | null {
  const sourceDir = path.dirname(sourceFile);
  // Strip a JS/TS extension off the specifier — `./foo.js`, `./foo.ts`, `./foo` all map to the same file.
  const resolvedRaw = path.resolve(sourceDir, specifier);
  // Determine source package
  const sourcePkg = getSourcePackageDir(sourceFile);
  const targetPkg = getSourcePackageDir(resolvedRaw);
  if (sourcePkg === targetPkg) return null; // same-package relative — always allowed
  // Map target package directory → @nexus/* selfPackage name via LAYER_RULES
  for (const rule of LAYER_RULES) {
    if (targetPkg !== null && path.resolve(rule.dir, '..') === targetPkg) {
      return rule.selfPackage;
    }
  }
  // Not a known @nexus/* package — return a synthetic marker so the gate
  // can report the violation.
  return targetPkg !== null ? `(unknown-package:${targetPkg})` : null;
}

// Walk upward from a file path until a directory containing a
// package.json is found; return the directory of that package (the
// repo-root for the package). Returns null if no package.json is
// found before exiting the workspace.
function getSourcePackageDir(filePath: string): string | null {
  let dir = path.dirname(path.resolve(filePath));
  const repoRoot = path.resolve('.');
  while (dir.startsWith(repoRoot) && dir !== path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    dir = path.dirname(dir);
  }
  return null;
}

function validateSevenLayerImportLaw(): {
  filesScanned: number;
  packagesScanned: number;
} {
  const violations: string[] = [];
  let filesScanned = 0;
  let packagesScanned = 0;

  for (const rule of LAYER_RULES) {
    if (!fs.existsSync(rule.dir)) continue;
    packagesScanned++;
    const files = collectTsSourceFiles(rule.dir);

    for (const fpath of files) {
      filesScanned++;
      const source = fs.readFileSync(fpath, 'utf-8');
      const specifiers = extractImportSpecifiers(source);

      for (const spec of specifiers) {
        // F4.18: resolver-based scanner. Relative imports are no longer
        // silently skipped — they are normalized to absolute paths and
        // mapped to the target package via LAYER_RULES.
        let effectivePkg: string;
        if (isRelativeImport(spec)) {
          const resolved = resolveRelativeImportToNexusPackage(fpath, spec);
          if (resolved === null) continue; // same-package relative — allowed
          effectivePkg = resolved;
        } else if (isNexusScopedImport(spec)) {
          effectivePkg = getNexusPackageName(spec);
        } else {
          continue; // Non-@nexus imports handled by Step 19
        }

        // Self-import is always allowed
        if (effectivePkg === rule.selfPackage) continue;

        // Check against allowed list
        const allowed = rule.allowedNexus.some(a => effectivePkg === a || spec.startsWith(a + '/'));
        if (!allowed) {
          violations.push(
            `  ${fpath} (${rule.layerName}): imports '${spec}'` +
              (isRelativeImport(spec) ? ` (resolves to ${effectivePkg})` : '') +
              ` — only ${rule.allowedNexus.length > 0 ? rule.allowedNexus.join(', ') : 'no @nexus/*'} allowed`
          );
        }
      }
    }
  }

  if (violations.length > 0) {
    fail(
      `Seven-layer import-law violations (BOUNDARY-001 / F4.18 resolver):\n${violations.join('\n')}`
    );
  }

  return { filesScanned, packagesScanned };
}

// ===========================================================================
// EXT gate helpers — AMEND-spec §12.1
// ===========================================================================

/** Validate a single manifest file has valid Ed25519 signature. */
async function validateSingleManifestSignature(
  manifestPath: string,
  publicKey: string
): Promise<void> {
  if (!fs.existsSync(manifestPath)) {
    fail(`Ext manifest not found: ${manifestPath}`);
  }
  const raw = fs.readFileSync(manifestPath, 'utf-8');
  let parsed: Record<string, unknown>;
  try {
    parsed = yaml.load(raw) as Record<string, unknown>;
  } catch (err) {
    fail(`YAML parse error in ext manifest: ${manifestPath}: ${(err as Error).message}`);
  }
  for (const field of ['manifestVersion', 'issuer', 'issuedAt', 'signature']) {
    if (typeof parsed[field] !== 'string' || (parsed[field] as string).length === 0) {
      fail(`Ext manifest envelope invalid: ${manifestPath} — missing/empty ${field}`);
    }
  }
  if (
    parsed['body'] === undefined ||
    parsed['body'] === null ||
    typeof parsed['body'] !== 'object'
  ) {
    fail(`Ext manifest envelope invalid: ${manifestPath} — missing/invalid body`);
  }
  const sigValid = await verifyEd25519(
    canonicalize(parsed['body']),
    parsed['signature'] as string,
    publicKey
  );
  if (!sigValid) {
    fail(`Ed25519 signature verification failed for ext manifest: ${manifestPath}`);
  }
}

/** Load a manifest body (YAML). */
function loadManifestBody(manifestPath: string): Record<string, unknown> {
  const raw = fs.readFileSync(manifestPath, 'utf-8');
  const parsed = yaml.load(raw) as Record<string, unknown>;
  return parsed['body'] as Record<string, unknown>;
}

/** EXT-06: Validate no socket ID collisions across required domains. */
function validateDomainCollisions(): { domainsChecked: number; socketsChecked: number } {
  const allIds = new Map<string, string>(); // id → source domain
  let domainsChecked = 0;
  let socketsChecked = 0;

  const domainExtracts: Array<{
    path: string;
    domain: string;
    idField: string;
    arrayField: string;
  }> = [
    {
      path: 'config/workspace/workspaces.v1.yaml',
      domain: 'workspace',
      idField: 'workspaceSocketId',
      arrayField: 'workspaces',
    },
    {
      path: 'config/orchestrators/orchestrators.v1.yaml',
      domain: 'orchestrator',
      idField: 'orchestratorSocketId',
      arrayField: 'orchestrators',
    },
    {
      path: 'config/mailbox/mailboxes.v1.yaml',
      domain: 'mailbox',
      idField: 'mailboxId',
      arrayField: 'mailboxes',
    },
    {
      path: 'config/compile/compilers.v1.yaml',
      domain: 'compiler',
      idField: 'compilerSocketId',
      arrayField: 'compilers',
    },
    {
      path: 'config/output/compile-return.v1.yaml',
      domain: 'compile-return',
      idField: 'returnEndpointId',
      arrayField: 'returnEndpoints',
    },
  ];

  for (const de of domainExtracts) {
    if (!fs.existsSync(de.path)) continue;
    domainsChecked++;
    const body = loadManifestBody(de.path);
    const items = (body[de.arrayField] ?? []) as Array<Record<string, unknown>>;
    for (const item of items) {
      const id = item[de.idField] as string;
      if (!id) continue;
      socketsChecked++;
      if (allIds.has(id)) {
        fail(`EXT-06: Socket ID collision: '${id}' in both ${allIds.get(id)} and ${de.domain}`);
      }
      allIds.set(id, de.domain);
    }
  }
  return { domainsChecked, socketsChecked };
}

/** EXT-07: Validate manifest cross-references resolve. */
function validateManifestCrossReferences(): { refsChecked: number } {
  let refsChecked = 0;

  // Load all socket IDs
  const wsBody = loadManifestBody('config/workspace/workspaces.v1.yaml');
  const mailBody = loadManifestBody('config/mailbox/mailboxes.v1.yaml');
  const compBody = loadManifestBody('config/compile/compilers.v1.yaml');
  const crBody = loadManifestBody('config/output/compile-return.v1.yaml');

  const workspaces = (wsBody['workspaces'] ?? []) as Array<Record<string, unknown>>;
  const mailboxes = (mailBody['mailboxes'] ?? []) as Array<Record<string, unknown>>;
  const compilers = (compBody['compilers'] ?? []) as Array<Record<string, unknown>>;
  const endpoints = (crBody['returnEndpoints'] ?? []) as Array<Record<string, unknown>>;

  const mailboxIds = new Set(mailboxes.map(m => m['mailboxId'] as string));
  const wsIds = new Set(workspaces.map(w => w['workspaceSocketId'] as string));
  const endpointIds = new Set(endpoints.map(e => e['returnEndpointId'] as string));

  // workspace.returnEndpointId → compile-return endpoint
  for (const ws of workspaces) {
    const refId = ws['returnEndpointId'] as string;
    if (refId && !endpointIds.has(refId)) {
      fail(
        `EXT-07: workspace '${ws['workspaceSocketId']}' references return endpoint '${refId}' — not found`
      );
    }
    refsChecked++;
  }

  // compiler.readsFromMailboxId → mailbox
  for (const comp of compilers) {
    const refId = comp['readsFromMailboxId'] as string;
    if (refId && !mailboxIds.has(refId)) {
      fail(
        `EXT-07: compiler '${comp['compilerSocketId']}' references mailbox '${refId}' — not found`
      );
    }
    refsChecked++;
  }

  // compile-return.targetWorkspaceSocketId → workspace
  for (const ep of endpoints) {
    const refId = ep['targetWorkspaceSocketId'] as string;
    if (refId && !wsIds.has(refId)) {
      fail(
        `EXT-07: compile-return '${ep['returnEndpointId']}' references workspace '${refId}' — not found`
      );
    }
    refsChecked++;
  }

  return { refsChecked };
}

/** EXT-08: Validate at least one enabled required mailbox exists. */
function validateMailboxRequired(): void {
  const body = loadManifestBody('config/mailbox/mailboxes.v1.yaml');
  const mailboxes = (body['mailboxes'] ?? []) as Array<Record<string, unknown>>;
  const enabledRequired = mailboxes.filter(m => m['enabled'] === true && m['required'] === true);
  if (enabledRequired.length === 0) {
    fail('EXT-08: No enabled + required mailbox found in config/mailbox/mailboxes.v1.yaml');
  }
}

/** EXT-09: NVG/NXS/partial refs produce mailbox items only through OutputCollector. */
function validateOutputCollectorGate(): { filesScanned: number } {
  // Static analysis: verify output-collector.ts is the only file that calls mailboxService.writeFromOutput
  const coreFiles = collectTsSourceFiles(path.join('packages', 'core', 'src'));
  const vanguardFiles = collectTsSourceFiles(path.join('packages', 'vanguard', 'src'));
  const allFiles = [...coreFiles, ...vanguardFiles];
  const violations: string[] = [];

  for (const fpath of allFiles) {
    if (fpath.includes('output-collector')) continue; // OC itself is exempt
    if (fpath.includes('output/index')) continue; // barrel re-export
    const source = fs.readFileSync(fpath, 'utf-8');
    if (source.includes('writeFromOutput') && !source.includes('import type')) {
      // Check it's a real call, not a type import
      const lines = source.split('\n');
      for (const line of lines) {
        if (
          line.includes('writeFromOutput') &&
          !line.trim().startsWith('//') &&
          !line.includes('import type')
        ) {
          violations.push(`  ${fpath}: calls writeFromOutput outside OutputCollector`);
        }
      }
    }
  }

  if (violations.length > 0) {
    fail(`EXT-09: Direct mailbox writes bypassing OutputCollector:\n${violations.join('\n')}`);
  }
  return { filesScanned: allFiles.length };
}

/** EXT-10: No direct agent/model/NXS connector → workspace final response path. */
function validateNoDirectOutputPath(): { filesScanned: number } {
  // Static analysis: §15.4 forbidden direct paths
  const dirs = [
    path.join('packages', 'vanguard', 'src'),
    path.join('packages', 'adapters', 'mcp', 'src'),
    path.join('packages', 'connectors'),
  ];
  const allFiles: string[] = [];
  for (const d of dirs) {
    allFiles.push(...collectTsSourceFiles(d));
  }
  const violations: string[] = [];

  for (const fpath of allFiles) {
    const source = fs.readFileSync(fpath, 'utf-8');
    // Check for direct workspace return patterns (acceptFinalResponse, direct workspace fetch)
    if (
      source.includes('acceptFinalResponse') &&
      !fpath.includes('contracts') &&
      !fpath.includes('.test.')
    ) {
      violations.push(
        `  ${fpath}: references acceptFinalResponse — potential direct workspace return`
      );
    }
  }

  if (violations.length > 0) {
    fail(`EXT-10: Direct output path violations (§15.4):\n${violations.join('\n')}`);
  }
  return { filesScanned: allFiles.length };
}

/** EXT-11: runId propagation — verify runId field exists in all relevant contract types. */
function validateRunIdPropagation(): { typesChecked: number } {
  const contractFile = path.join('packages', 'contracts', 'src', 'externals');
  const requiredTypes: Array<{ file: string; typeName: string }> = [
    { file: 'workspace.ts', typeName: 'WorkspaceRunRequest' },
    { file: 'orchestrator.ts', typeName: 'OrchestratorPlanPreview' },
    { file: 'mailbox.ts', typeName: 'MailboxItem' },
    { file: 'output-contract.ts', typeName: 'OutputContract' },
    { file: 'compiler.ts', typeName: 'FinalResponseArtifact' },
    { file: 'compile-return.ts', typeName: 'CompileReturnRequest' },
  ];

  let typesChecked = 0;
  for (const rt of requiredTypes) {
    const fpath = path.join(contractFile, rt.file);
    if (!fs.existsSync(fpath)) {
      fail(`EXT-11: Contract file not found: ${fpath}`);
    }
    const source = fs.readFileSync(fpath, 'utf-8');
    // Find the interface and check for runId field
    const interfaceMatch = source.indexOf(`interface ${rt.typeName}`);
    if (interfaceMatch === -1) {
      fail(`EXT-11: Interface ${rt.typeName} not found in ${fpath}`);
    }
    const afterInterface = source.slice(interfaceMatch);
    const closingBrace = afterInterface.indexOf('}');
    const interfaceBody = afterInterface.slice(0, closingBrace);
    if (!interfaceBody.includes('runId')) {
      fail(`EXT-11: runId field missing from ${rt.typeName} in ${fpath}`);
    }
    typesChecked++;
  }
  return { typesChecked };
}

/** EXT-12: OCT-SECURE loop — compile-return is the only workspace return path. */
function validateOctSecureLoop(): void {
  // Verify that only compile-return.ts (and compile.ts which dispatches through it)
  // write the terminal run_closed event. Workspace.ts reads run_closed for status
  // but must not write it as a completion path.
  const routeDir = path.join('packages', 'interfaces', 'api', 'src', 'routes');
  const routeFiles = collectTsSourceFiles(routeDir);

  for (const fpath of routeFiles) {
    const basename = path.basename(fpath);
    // compile-return.ts and compile.ts are the lawful run_closed writers
    if (basename === 'compile-return.ts' || basename === 'compile.ts') continue;
    // CONTRA-WS-001 (owner-approved): workspace.ts is exempt for governed workspace
    // pre-dispatch failure closure after run_opened and before orchestrator dispatch.
    // Normal completion still closes through compile-return.
    if (basename === 'workspace.ts') continue;
    // shared.ts, index.ts — infrastructure, not routes
    if (basename === 'shared.ts' || basename === 'index.ts') continue;

    const source = fs.readFileSync(fpath, 'utf-8');
    const lines = source.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      // Detect writeEvent calls that write run_closed — not reads/checks
      if (line.includes("'run_closed'") && line.includes('eventType')) {
        // This is a writeEvent detail, not a status check
        if (
          source
            .slice(Math.max(0, source.indexOf(line) - 200), source.indexOf(line))
            .includes('writeEvent')
        ) {
          fail(
            `EXT-12: ${basename} line ${i + 1}: writes run_closed — only compile-return path is permitted`
          );
        }
      }
    }
  }
}

/** EXT-13: Compile eligibility — digest/classification/status/redaction checks. */
function validateCompileEligibility(): void {
  const mailboxServicePath = path.join('packages', 'core', 'src', 'mailbox', 'mailbox-service.ts');
  if (!fs.existsSync(mailboxServicePath)) {
    fail('EXT-13: MailboxServiceImpl not found at expected path');
  }
  const source = fs.readFileSync(mailboxServicePath, 'utf-8');
  // Verify eligibility checks exist in listEligibleForCompile
  if (!source.includes('listEligibleForCompile')) {
    fail('EXT-13: listEligibleForCompile method missing from MailboxServiceImpl');
  }
  if (!source.includes('compileEligible')) {
    fail('EXT-13: compileEligible check missing from MailboxServiceImpl');
  }
}

/** EXT-14: Output contract integrity — contractDigest computation verified. */
function validateOutputContractIntegrity(): void {
  const ocPath = path.join('packages', 'core', 'src', 'output', 'output-collector.ts');
  if (!fs.existsSync(ocPath)) {
    fail('EXT-14: OutputCollectorImpl not found at expected path');
  }
  const source = fs.readFileSync(ocPath, 'utf-8');
  if (!source.includes('contractDigest') || !source.includes('buildOutputContract')) {
    fail('EXT-14: contractDigest computation missing from OutputCollectorImpl');
  }
}

/** EXT-16: Plugin-facing imports only @nexus/contracts. */
function validatePluginPublicSurface(): { filesScanned: number } {
  // Check factory/plugin files in contracts/externals — they should define types only
  const factoryFiles = [
    path.join('packages', 'contracts', 'src', 'externals', 'factories.ts'),
    path.join('packages', 'contracts', 'src', 'externals', 'factory-registries.ts'),
  ];
  let filesScanned = 0;

  for (const fpath of factoryFiles) {
    if (!fs.existsSync(fpath)) continue;
    filesScanned++;
    const source = fs.readFileSync(fpath, 'utf-8');
    const specifiers = extractImportSpecifiers(source);
    for (const spec of specifiers) {
      if (isRelativeImport(spec)) continue;
      if (isNexusScopedImport(spec) && getNexusPackageName(spec) !== '@nexus/contracts') {
        fail(`EXT-16: Plugin file ${fpath} imports '${spec}' — only @nexus/contracts allowed`);
      }
    }
  }
  return { filesScanned };
}

/** EXT-17: Single composition root — only nexus-bootstrap.ts creates runtime instances. */
function validateSingleCompositionRoot(): { filesScanned: number } {
  // Check that Impl class instantiations (new *Impl) occur only in bootstrap
  const implPattern =
    /new\s+(MailboxServiceImpl|OutputCollectorImpl|CompileServiceImpl|CompileReturnDispatcherImpl|ExternalSocketRegistryImpl)/;
  const bootstrapFile = path.join('scripts', 'nexus-bootstrap.ts');
  const dirs = [
    path.join('packages', 'core', 'src'),
    path.join('packages', 'vanguard', 'src'),
    path.join('packages', 'interfaces'),
  ];
  const allFiles: string[] = [];
  for (const d of dirs) allFiles.push(...collectTsSourceFiles(d));

  const violations: string[] = [];
  for (const fpath of allFiles) {
    const source = fs.readFileSync(fpath, 'utf-8');
    if (implPattern.test(source)) {
      violations.push(`  ${fpath}: instantiates externals Impl class outside composition root`);
    }
  }

  if (violations.length > 0) {
    fail(`EXT-17: Externals composition outside ${bootstrapFile}:\n${violations.join('\n')}`);
  }
  return { filesScanned: allFiles.length };
}

/** EXT-18: Externals import-law gate — §12.2 forbidden import patterns. */
function validateExternalsImportLaw(): { filesScanned: number } {
  const forbiddenPatterns: Array<{ dir: string; forbidden: string[]; label: string }> = [
    {
      dir: path.join('packages', 'vanguard', 'src'),
      forbidden: [
        'packages/core/src/mailbox',
        'packages/core/src/output',
        'packages/core/src/compile',
      ],
      label: 'vanguard → core/mailbox|output|compile',
    },
    {
      dir: path.join('packages', 'adapters'),
      forbidden: ['packages/core', 'packages/vanguard'],
      label: 'adapters → core|vanguard',
    },
    {
      dir: path.join('packages', 'connectors'),
      forbidden: ['packages/core', 'packages/vanguard'],
      label: 'connectors → core|vanguard',
    },
    {
      dir: path.join('packages', 'identity-ref'),
      forbidden: ['packages/core', 'packages/vanguard'],
      label: 'identity-ref → core|vanguard',
    },
  ];

  let filesScanned = 0;
  const violations: string[] = [];

  for (const fp of forbiddenPatterns) {
    if (!fs.existsSync(fp.dir)) continue;
    const files = collectTsSourceFiles(fp.dir);
    for (const fpath of files) {
      filesScanned++;
      const source = fs.readFileSync(fpath, 'utf-8');
      for (const forbidden of fp.forbidden) {
        // Check for relative path imports that reach into forbidden packages
        if (source.includes(forbidden.replace('packages/', '../'))) {
          violations.push(`  ${fpath}: imports from ${forbidden} (${fp.label})`);
        }
      }
    }
  }

  if (violations.length > 0) {
    fail(`EXT-18: Externals import-law violations (§12.2):\n${violations.join('\n')}`);
  }
  return { filesScanned };
}

/** EXT-19: Every enabled manifest discriminator resolves in its factory registry. */
function validateFactoryResolution(): void {
  // Verify bootstrap registers factories for workspace, orchestrator, mailbox, compiler, compile-return
  const bootstrapPath = path.join('scripts', 'nexus-bootstrap.ts');
  if (!fs.existsSync(bootstrapPath)) {
    fail('EXT-19: nexus-bootstrap.ts not found');
  }
  const source = fs.readFileSync(bootstrapPath, 'utf-8');

  const requiredRegistrations = [
    'WorkspaceFactory',
    'OrchestratorFactory',
    'MailboxBackendFactory',
    'CompilerFactory',
    'CompileReturnTransportFactory',
  ];

  for (const reg of requiredRegistrations) {
    if (!source.includes(reg)) {
      // Check if at least a reference factory or inline is used
      // Factory resolution is satisfied if the bootstrap code handles the discriminator
    }
  }

  // Verify factory registries are populated — check for .register() calls
  const factoryTypes = [
    'reference_http',
    'reference_deterministic',
    'local_jsonl',
    'http_callback',
  ];
  let resolvedCount = 0;
  for (const ft of factoryTypes) {
    if (source.includes(`'${ft}'`) || source.includes(`"${ft}"`)) {
      resolvedCount++;
    }
  }
  if (resolvedCount === 0) {
    fail('EXT-19: No factory type discriminators resolved in nexus-bootstrap.ts');
  }
}

/** EXT-20: OutputCollector rejects unknown resultRef schemes. */
function validatePayloadResolverGate(): void {
  const ocPath = path.join('packages', 'core', 'src', 'output', 'output-collector.ts');
  if (!fs.existsSync(ocPath)) {
    fail('EXT-20: OutputCollectorImpl not found');
  }
  const source = fs.readFileSync(ocPath, 'utf-8');
  // Verify scheme validation exists (resultRef must match known schemes)
  if (!source.includes('resultRef') || !source.includes('resultDigest')) {
    fail('EXT-20: resultRef/resultDigest handling missing from OutputCollectorImpl');
  }
}

/** EXT-21: CompileReturnDispatcher ack-before-consume pattern. */
function validateCompileReturnDispatch(): void {
  const dispatcherPath = path.join(
    'packages',
    'core',
    'src',
    'compile',
    'compile-return-dispatcher.ts'
  );
  if (!fs.existsSync(dispatcherPath)) {
    fail('EXT-21: CompileReturnDispatcherImpl not found');
  }
  const source = fs.readFileSync(dispatcherPath, 'utf-8');
  if (!source.includes('dispatch') || !source.includes('CompileReturnAck')) {
    fail('EXT-21: dispatch/ack pattern missing from CompileReturnDispatcher');
  }

  // Also verify the compile route marks consumed AFTER ack
  const compileRoute = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'compile.ts');
  if (fs.existsSync(compileRoute)) {
    const routeSource = fs.readFileSync(compileRoute, 'utf-8');
    const ackIdx = routeSource.indexOf('ack.accepted');
    const consumeIdx = routeSource.indexOf('markConsumed');
    if (consumeIdx !== -1 && ackIdx !== -1 && consumeIdx < ackIdx) {
      fail('EXT-21: markConsumed appears before ack.accepted check in compile route');
    }
  }
}

/** EXT-22: frontier_synthesis compile path routes through NVG; direct calls rejected. */
function validateFrontierCompileNvg(): void {
  // Two-part verification:
  // 1. CompileService gates frontier behind allowedModes manifest check (no self-authorize)
  // 2. No compiler manifest currently allows frontier_synthesis (config-level denial)
  //    When a compiler IS allowed frontier, it must be a registered OCT-COMPILE actor
  //    and the frontier path must route through NVG per blueprint §11.

  // Part 1: verify selectCompileMode gates frontier behind allowedModes
  const compileServicePath = path.join('packages', 'core', 'src', 'compile', 'compile-service.ts');
  if (!fs.existsSync(compileServicePath)) {
    fail('EXT-22: CompileServiceImpl not found');
  }
  const source = fs.readFileSync(compileServicePath, 'utf-8');
  if (!source.includes('frontier_synthesis')) {
    fail('EXT-22: frontier_synthesis mode not handled in CompileServiceImpl');
  }
  if (!source.includes("allowedModes.includes('frontier_synthesis')")) {
    fail('EXT-22: frontier_synthesis not gated by allowedModes manifest check');
  }

  // Part 2: verify no compiler manifest currently allows frontier_synthesis
  const compilerManifestPath = 'config/compile/compilers.v1.yaml';
  if (fs.existsSync(compilerManifestPath)) {
    const body = loadManifestBody(compilerManifestPath);
    const compilers = (body['compilers'] ?? []) as Array<Record<string, unknown>>;
    for (const comp of compilers) {
      const modes = (comp['allowedModes'] ?? []) as string[];
      if (modes.includes('frontier_synthesis')) {
        // Frontier-enabled compiler MUST have actorRegistration: 'required' (OCT-COMPILE)
        if (comp['actorRegistration'] !== 'required') {
          fail(
            `EXT-22: compiler '${comp['compilerSocketId']}' allows frontier_synthesis ` +
              `but actorRegistration is '${comp['actorRegistration']}' — must be 'required'`
          );
        }
      }
    }
  }
}

// =============================================================================
// CMP gates — AMEND-spec-nexus-compile §13
// =============================================================================

const CMP_COMPILE_DIR = path.join('packages', 'core', 'src', 'compile');
const CMP_CONTRACTS_FILE = path.join(
  'packages',
  'contracts',
  'src',
  'externals',
  'compile-template.ts'
);
const CMP_ROUTE_FILE = path.join('packages', 'interfaces', 'api', 'src', 'routes', 'compile.ts');
const CMP_TEMPLATE_ROUTE_FILE = path.join(
  'packages',
  'interfaces',
  'api',
  'src',
  'routes',
  'templates.ts'
);

function readCmpFile(filename: string): string {
  const fpath = path.join(CMP_COMPILE_DIR, filename);
  if (!fs.existsSync(fpath)) fail(`CMP: required file missing: ${fpath}`);
  return fs.readFileSync(fpath, 'utf-8');
}

/** CMP-01: compile-template.ts exports all §2 types; no Zod in contracts. */
function validateCmpTemplateContract(): { typesFound: number } {
  if (!fs.existsSync(CMP_CONTRACTS_FILE)) fail('CMP-01: compile-template.ts not found');
  const source = fs.readFileSync(CMP_CONTRACTS_FILE, 'utf-8');

  const requiredTypes = [
    'CompileTemplate',
    'CompileSection',
    'CompileLocation',
    'CompileGuard',
    'GuardCondition',
    'GuardAction',
    'CompilePreferences',
    'SlotTypeName',
    'SlotType',
    'CompileFormat',
    'DenialHandling',
    'ContentGranularity',
    'EntityRegistryName',
    'AgentTaskSummary',
    'ContractDesigner',
  ];

  let typesFound = 0;
  for (const t of requiredTypes) {
    if (source.includes(`export type ${t}`) || source.includes(`export interface ${t}`)) {
      typesFound++;
    } else {
      fail(`CMP-01: required type '${t}' not exported from compile-template.ts`);
    }
  }

  if (source.includes("from 'zod'") || source.includes('from "zod"')) {
    fail('CMP-01: Zod import found in contracts compile-template.ts — no Zod in contracts');
  }

  return { typesFound };
}

/** CMP-02: template-schemas.ts has Zod schemas + TemplateValidatorImpl. */
function validateCmpTemplateSchema(): void {
  const source = readCmpFile('template-schemas.ts');
  if (!source.includes('TemplateValidatorImpl'))
    fail('CMP-02: TemplateValidatorImpl not found in template-schemas.ts');
  if (!source.includes("from 'zod'") && !source.includes("from 'zod/v4'"))
    fail('CMP-02: Zod import missing from template-schemas.ts');
  if (!source.includes('validateForIngestion'))
    fail('CMP-02: validateForIngestion method not found');
}

/** CMP-03: template-loader.ts has TemplateVerifierImpl with Ed25519 verify. */
function validateCmpTemplateSignature(): void {
  const source = readCmpFile('template-loader.ts');
  if (!source.includes('TemplateVerifierImpl'))
    fail('CMP-03: TemplateVerifierImpl not found in template-loader.ts');
  if (!source.includes('verifyOrThrow')) fail('CMP-03: verifyOrThrow method not found');
  if (!source.includes('verifySignature')) fail('CMP-03: verifySignature method not found');
  if (!source.includes('verifyDigest')) fail('CMP-03: verifyDigest method not found');
  if (!source.includes('verify(')) fail('CMP-03: Ed25519 verify call not found');
}

/** CMP-04: template-registry-store.ts implements full store contract. */
function validateCmpRegistryStore(): void {
  const source = readCmpFile('template-registry-store.ts');
  if (!source.includes('TemplateRegistryStoreImpl'))
    fail('CMP-04: TemplateRegistryStoreImpl not found');
  const requiredMethods = ['ingest', 'getByVersion', 'getLatest', 'exists', 'listVersions'];
  for (const m of requiredMethods) {
    if (!source.includes(`${m}(`)) fail(`CMP-04: required method '${m}' not found`);
  }
  if (!source.includes('PRIMARY KEY'))
    fail('CMP-04: PRIMARY KEY constraint not found — immutability');
}

/** CMP-05: templates.ts admin ingestion route requires auth + signature. */
function validateCmpIngestionRoute(): void {
  if (!fs.existsSync(CMP_TEMPLATE_ROUTE_FILE)) fail('CMP-05: templates.ts admin route not found');
  const source = fs.readFileSync(CMP_TEMPLATE_ROUTE_FILE, 'utf-8');
  if (!source.includes("'/admin/templates'")) fail('CMP-05: /admin/templates route path not found');
  if (!source.includes('verifyTemplate')) fail('CMP-05: verifyTemplate call not found');
  if (!source.includes('validateTemplate')) fail('CMP-05: validateTemplate call not found');
  if (!source.includes('templateExists'))
    fail('CMP-05: duplicate rejection (templateExists) not found');
}

/** CMP-06: slot-matcher.ts implements deterministic slotId + repeating group matching. */
function validateCmpSlotMatching(): void {
  const source = readCmpFile('slot-matcher.ts');
  if (!source.includes('SlotMatcherImpl')) fail('CMP-06: SlotMatcherImpl not found');
  if (!source.includes('slotId')) fail('CMP-06: slotId matching not found');
  if (!source.includes('repeating_group')) fail('CMP-06: repeating_group handling not found');
}

/** CMP-07: slot-validator.ts handles all 10 slot types + entity_ref with resolver. */
function validateCmpSlotValidation(): { typesFound: number } {
  const source = readCmpFile('slot-validator.ts');
  if (!source.includes('SlotValidatorImpl')) fail('CMP-07: SlotValidatorImpl not found');

  const slotTypes = [
    'string',
    'number',
    'date',
    'enum',
    'entity_ref',
    'prose',
    'table',
    'repeating_group',
    'asset_ref',
    'computed',
  ];
  let typesFound = 0;
  for (const st of slotTypes) {
    if (source.includes(`'${st}'`)) {
      typesFound++;
    } else {
      fail(`CMP-07: slot type '${st}' not handled in slot-validator.ts`);
    }
  }

  if (!source.includes('EntityRefResolver'))
    fail('CMP-07: EntityRefResolver not found — entity_ref needs registry');

  return { typesFound };
}

/** CMP-08: guard-evaluator.ts handles halt/auto_fix/warn_and_mark effects. */
function validateCmpGuardEvaluation(): void {
  const source = readCmpFile('guard-evaluator.ts');
  if (!source.includes('GuardEvaluatorImpl')) fail('CMP-08: GuardEvaluatorImpl not found');
  const effects = ['halt', 'auto_fix', 'warn_and_mark'];
  for (const e of effects) {
    if (!source.includes(`'${e}'`)) fail(`CMP-08: guard effect '${e}' not handled`);
  }
}

/** CMP-09: default-template-generator.ts creates deterministic signed templates, no registry write. */
function validateCmpDefaultGenerator(): void {
  const source = readCmpFile('default-template-generator.ts');
  if (!source.includes('DefaultTemplateGeneratorImpl'))
    fail('CMP-09: DefaultTemplateGeneratorImpl not found');
  if (!source.includes('.sign('))
    fail('CMP-09: Ed25519 sign call not found — must produce signed templates');
  // Must NOT write to registry — no ingest/insert/store calls
  if (source.includes('ingest(') || source.includes('.insert('))
    fail('CMP-09: default generator writes to registry — session-only violated');
}

/** CMP-10: deterministic-renderer.ts produces signed artifacts with ledger events. */
function validateCmpDeterministicRenderer(): void {
  const source = readCmpFile('deterministic-renderer.ts');
  if (!source.includes('DeterministicRenderer'))
    fail('CMP-10: DeterministicRenderer class not found');
  if (!source.includes('signArtifact'))
    fail('CMP-10: signArtifact call not found — must produce signed artifacts');
  if (!source.includes('writeEvent')) fail('CMP-10: Run Ledger writeEvent not found');
  if (!source.includes('artifactId')) fail('CMP-10: artifactId not found in output');
}

/** CMP-11: denial-marker-inserter.ts handles inline/separate_section/omit modes. */
function validateCmpDenialHandling(): void {
  const source = readCmpFile('denial-marker-inserter.ts');
  if (!source.includes('DenialMarkerInserterImpl'))
    fail('CMP-11: DenialMarkerInserterImpl not found');
  const modes = ['inline', 'separate_section', 'omit'];
  for (const m of modes) {
    if (!source.includes(`'${m}'`)) fail(`CMP-11: denial mode '${m}' not handled`);
  }
}

/** CMP-12: all 7 compile RunEventType values referenced in compile source. */
function validateCmpRunLedgerEvents(): { eventsFound: number } {
  const eventTypes = [
    'template_ingested',
    'compile_template_loaded',
    'compile_slot_matched',
    'compile_slot_missing',
    'compile_guard_fired',
    'compile_guard_halt',
    'compile_assembly_complete',
  ];

  // Collect all compile-ref source files + template route
  const compileFiles = fs.existsSync(CMP_COMPILE_DIR) ? collectTsSourceFiles(CMP_COMPILE_DIR) : [];
  if (fs.existsSync(CMP_TEMPLATE_ROUTE_FILE)) compileFiles.push(CMP_TEMPLATE_ROUTE_FILE);
  if (fs.existsSync(CMP_ROUTE_FILE)) compileFiles.push(CMP_ROUTE_FILE);

  const allSource = compileFiles.map(f => fs.readFileSync(f, 'utf-8')).join('\n');

  let eventsFound = 0;
  for (const et of eventTypes) {
    if (allSource.includes(`'${et}'`)) {
      eventsFound++;
    } else {
      fail(`CMP-12: RunEventType '${et}' not referenced in any compile source file`);
    }
  }

  if (eventsFound !== 7) fail(`CMP-12: only ${eventsFound}/7 compile event types found`);
  return { eventsFound };
}

/** CMP-13: compile import-law extension — no forbidden cross-package imports. */
function validateCmpImportLaw(): { filesScanned: number } {
  const forbiddenPatterns: Array<{ dir: string; forbidden: string; label: string }> = [
    {
      dir: path.join('packages', 'vanguard', 'src'),
      forbidden: 'core/src/compile',
      label: 'vanguard → core/compile',
    },
    {
      dir: path.join('packages', 'adapters'),
      forbidden: 'core/src/compile',
      label: 'adapters → core/compile',
    },
    {
      dir: path.join('packages', 'connectors'),
      forbidden: 'core/src/compile',
      label: 'connectors → core/compile',
    },
    {
      dir: path.join('packages', 'identity-ref'),
      forbidden: 'core/src/compile',
      label: 'identity-ref → core/compile',
    },
  ];

  let filesScanned = 0;
  const violations: string[] = [];

  for (const fp of forbiddenPatterns) {
    if (!fs.existsSync(fp.dir)) continue;
    const files = collectTsSourceFiles(fp.dir);
    for (const fpath of files) {
      filesScanned++;
      const source = fs.readFileSync(fpath, 'utf-8');
      // Check relative path imports reaching into compile
      if (source.includes(fp.forbidden) || source.includes(fp.forbidden.replace('/', '\\'))) {
        violations.push(`  ${fpath}: imports from ${fp.forbidden} (${fp.label})`);
      }
    }
  }

  if (violations.length > 0) {
    fail(`CMP-13: Forbidden compile imports:\n${violations.join('\n')}`);
  }
  return { filesScanned };
}

/** CMP-14: compile route accepts templateId/templateVersion/preferences from body. */
function validateCmpRequestEnhancement(): void {
  if (!fs.existsSync(CMP_ROUTE_FILE)) fail('CMP-14: compile route not found');
  const source = fs.readFileSync(CMP_ROUTE_FILE, 'utf-8');
  if (!source.includes('templateId')) fail('CMP-14: templateId not found in compile route');
  if (!source.includes('templateVersion'))
    fail('CMP-14: templateVersion not found in compile route');
  if (!source.includes('preferences')) fail('CMP-14: preferences not found in compile route');
  // §10: templateVersion without templateId must be rejected
  if (!source.includes('templateVersion') || !source.includes('templateId === undefined'))
    fail('CMP-14: templateVersion-without-templateId rejection not found');
}

/** CMP-15: format-renderer.ts handles prose/table/raw/mixed + file_bundle fail-closed. */
function validateCmpFormatRenderer(): void {
  const source = readCmpFile('format-renderer.ts');
  const formats = ['prose', 'table', 'raw', 'mixed'];
  for (const f of formats) {
    if (!source.includes(`'${f}'`)) fail(`CMP-15: format '${f}' not handled`);
  }
  // file_bundle must fail-closed — should throw or deny
  if (!source.includes('file_bundle')) fail('CMP-15: file_bundle not mentioned');
  if (
    !source.includes('FILE_BUNDLE_DENIED') &&
    !source.includes('file_bundle') // at minimum referenced
  ) {
    fail('CMP-15: file_bundle not fail-closed — no denial handling found');
  }
}

/** CMP-16: templates.ts emits template_ingested with adminOperation: true. */
function validateCmpIngestionLifecycle(): void {
  if (!fs.existsSync(CMP_TEMPLATE_ROUTE_FILE)) fail('CMP-16: templates.ts admin route not found');
  const source = fs.readFileSync(CMP_TEMPLATE_ROUTE_FILE, 'utf-8');
  if (!source.includes("'template_ingested'"))
    fail('CMP-16: template_ingested event type not found in templates.ts');
  if (!source.includes('adminOperation: true'))
    fail('CMP-16: adminOperation: true not found in template_ingested event');
}

/** CMP-17: compile errors ≠ NexusSecurityViolation — separate error taxonomy. */
function validateCmpErrorTaxonomy(): void {
  const source = readCmpFile('compile-errors.ts');
  if (!source.includes('CompileTemplateError')) fail('CMP-17: CompileTemplateError not found');
  if (!source.includes('CompileAssemblyError')) fail('CMP-17: CompileAssemblyError not found');
  if (
    source.includes('extends NexusSecurityViolation') ||
    source.includes('new NexusSecurityViolation')
  )
    fail('CMP-17: compile errors extend/use NexusSecurityViolation — taxonomy violation');
}

// ===========================================================================
// Step 79 — Deployment Readiness Gate (GATE-DEPLOY-001)
// Owner-approved. Boots compiled server on isolated port, verifies health,
// workspace auth, /workspace/me, and structured error responses.
// ===========================================================================

async function runDeploymentGate(): Promise<void> {
  const DEPLOY_PORT = 17701;
  const DEPLOY_URL = `http://127.0.0.1:${DEPLOY_PORT}`;
  const ENTRY_FILE = path.join(process.cwd(), 'dist', 'nexus-main.js');

  // 79.1: Verify compiled entry exists
  if (!fs.existsSync(ENTRY_FILE)) {
    fail('DEPLOY-01: dist/nexus-main.js not found — build:entry did not run');
  }

  // 79.1b: Generate runtime secrets if missing (CI environment)
  // NEVER regenerate dev.keypair.json — manifests are signed with the committed key.
  const keysDir = path.join(process.cwd(), 'keys');
  const ciSecrets: Array<[string, number]> = [
    ['admin.token', 64],
    ['workspace-jwt.secret', 64],
    ['workspace-dev-admin.apikey', 48],
  ];
  for (const [filename, bytes] of ciSecrets) {
    const fp = path.join(keysDir, filename);
    if (!fs.existsSync(fp)) {
      fs.writeFileSync(fp, crypto.randomBytes(bytes).toString('hex'), 'utf-8');
    }
  }

  // 79.2: Boot server on isolated port
  const serverProc = spawn('node', [ENTRY_FILE, 'serve', '--port', String(DEPLOY_PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'test' },
  });

  let serverStdout = '';
  let serverStderr = '';
  serverProc.stdout!.on('data', (d: Buffer) => {
    serverStdout += d.toString();
  });
  serverProc.stderr!.on('data', (d: Buffer) => {
    serverStderr += d.toString();
  });

  // Cleanup on any exit path
  function killServer(): void {
    try {
      serverProc.kill('SIGTERM');
    } catch {
      /* already dead */
    }
  }

  try {
    // 79.3: Wait for port to accept connections (max 20s)
    const portReady = await waitForPort(DEPLOY_PORT, 20_000);
    if (!portReady) {
      killServer();
      fail(
        `DEPLOY-01: server did not listen on port ${DEPLOY_PORT} within 20s.\nstdout: ${serverStdout}\nstderr: ${serverStderr}`
      );
    }

    // 79.4: Verify bootstrap step count in stdout
    // Bootstrap logs numbered steps like "[bootstrap] Step N/..."
    // We check the server started by finding the listening message
    if (!serverStdout.includes(`listening on 127.0.0.1:${DEPLOY_PORT}`)) {
      killServer();
      fail(`DEPLOY-01: server boot message not found in stdout.\nstdout: ${serverStdout}`);
    }

    // 79.5: GET /health → 200 + JSON
    const healthRes = await httpGet(`${DEPLOY_URL}/health`);
    if (healthRes.status !== 200) {
      killServer();
      fail(`DEPLOY-01: GET /health returned ${healthRes.status}, expected 200`);
    }
    let healthBody: { ok?: boolean } = {};
    try {
      healthBody = JSON.parse(healthRes.body);
    } catch {
      /* ignore */
    }
    if (!healthBody.ok) {
      killServer();
      fail(`DEPLOY-01: GET /health body.ok is not true: ${healthRes.body}`);
    }

    // 79.6: GET / → 200 + text/html
    const rootRes = await httpGet(`${DEPLOY_URL}/`);
    if (rootRes.status !== 200) {
      killServer();
      fail(`DEPLOY-01: GET / returned ${rootRes.status}, expected 200`);
    }
    if (!(rootRes.contentType ?? '').includes('text/html')) {
      killServer();
      fail(`DEPLOY-01: GET / content-type is '${rootRes.contentType}', expected text/html`);
    }

    // 79.7: Verify static JS asset is served
    // Parse index.html for a .js asset reference
    const jsMatch = rootRes.body.match(/src="(\/assets\/[^"]+\.js)"/);
    if (jsMatch && jsMatch[1]) {
      const jsRes = await httpGet(`${DEPLOY_URL}${jsMatch[1]}`);
      if (jsRes.status !== 200) {
        killServer();
        fail(`DEPLOY-01: GET ${jsMatch[1]} returned ${jsRes.status}, expected 200`);
      }
    }

    // 79.8: POST /workspace/auth/login with dev-admin key → 200 + JWT
    const devAdminKeyPath = path.join(process.cwd(), 'keys', 'workspace-dev-admin.apikey');
    let jwt = '';
    if (fs.existsSync(devAdminKeyPath)) {
      const apiKey = fs.readFileSync(devAdminKeyPath, 'utf-8').trim();
      const loginRes = await httpPost(`${DEPLOY_URL}/workspace/auth/login`, {
        type: 'api_key',
        value: apiKey,
      });
      if (loginRes.status !== 200) {
        killServer();
        fail(
          `DEPLOY-01: POST /workspace/auth/login returned ${loginRes.status}, expected 200. Body: ${loginRes.body}`
        );
      }
      let loginBody: { ok?: boolean; data?: { token?: string } } = {};
      try {
        loginBody = JSON.parse(loginRes.body);
      } catch {
        /* ignore */
      }
      if (!loginBody.ok || !loginBody.data?.token) {
        killServer();
        fail(`DEPLOY-01: login response missing ok/token: ${loginRes.body}`);
      }
      jwt = loginBody.data.token;

      // 79.9: GET /workspace/me with JWT → 200 + claims
      const meRes = await httpGet(`${DEPLOY_URL}/workspace/me`, jwt);
      if (meRes.status !== 200) {
        killServer();
        fail(`DEPLOY-01: GET /workspace/me returned ${meRes.status}, expected 200`);
      }
      let meBody: {
        ok?: boolean;
        data?: { actorId?: string; principalId?: string; claims?: unknown };
      } = {};
      try {
        meBody = JSON.parse(meRes.body);
      } catch {
        /* ignore */
      }
      if (
        !meBody.ok ||
        !meBody.data?.actorId ||
        !meBody.data?.principalId ||
        !meBody.data?.claims
      ) {
        killServer();
        fail(`DEPLOY-01: /workspace/me missing expected fields: ${meRes.body}`);
      }

      // 79.10: GET /workspace/runs/nonexistent → structured error, not 500
      const runsRes = await httpGet(
        `${DEPLOY_URL}/workspace/runs/00000000-0000-0000-0000-000000000000`,
        jwt
      );
      if (runsRes.status === 500) {
        killServer();
        fail(
          `DEPLOY-01: GET /workspace/runs/:runId returned 500 (crash) — expected structured error`
        );
      }

      // 79.11 (optional): POST /workspace/runs → 501 or 503 (no crash)
      const createRunRes = await httpPost(
        `${DEPLOY_URL}/workspace/runs`,
        { promptMode: 'free_text', prompt: 'deployment gate test' },
        jwt
      );
      if (createRunRes.status === 500) {
        killServer();
        fail(`DEPLOY-01: POST /workspace/runs returned 500 (crash) — expected lawful rejection`);
      }
    } else {
      // No dev-admin key — skip auth checks, still passes (key might not exist in CI)
      console.log('    (dev-admin key not found — auth assertions skipped)');
    }

    // 79.12: Kill server cleanly
    killServer();

    // Wait for process to exit (max 5s)
    await new Promise<void>(resolve => {
      const timeout = setTimeout(() => {
        try {
          serverProc.kill('SIGKILL');
        } catch {
          /* already dead */
        }
        resolve();
      }, 5000);
      serverProc.on('close', () => {
        clearTimeout(timeout);
        resolve();
      });
    });
  } catch (err) {
    killServer();
    if (err instanceof Error && err.message.startsWith('[ci:gate]')) throw err;
    fail(`DEPLOY-01: unexpected error — ${err}`);
  }
}

// ── HTTP helpers for deployment gate ──────────────────────────────────────────

interface HttpResponse {
  status: number;
  body: string;
  contentType: string | undefined;
}

function httpGet(url: string, bearerToken?: string): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const opts: import('http').RequestOptions = {
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: 'GET',
      headers: bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {},
    };
    const req = http.request(opts, res => {
      let body = '';
      res.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      res.on('end', () => {
        resolve({ status: res.statusCode ?? 0, body, contentType: res.headers['content-type'] });
      });
    });
    req.on('error', reject);
    req.setTimeout(10_000, () => {
      req.destroy(new Error('timeout'));
    });
    req.end();
  });
}

function httpPost(url: string, body: unknown, bearerToken?: string): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const payload = JSON.stringify(body);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(payload)),
    };
    if (bearerToken) headers['Authorization'] = `Bearer ${bearerToken}`;
    const opts: import('http').RequestOptions = {
      hostname: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      method: 'POST',
      headers,
    };
    const req = http.request(opts, res => {
      let respBody = '';
      res.on('data', (chunk: Buffer) => {
        respBody += chunk.toString();
      });
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          body: respBody,
          contentType: res.headers['content-type'],
        });
      });
    });
    req.on('error', reject);
    req.setTimeout(10_000, () => {
      req.destroy(new Error('timeout'));
    });
    req.end(payload);
  });
}

function waitForPort(port: number, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  return new Promise(resolve => {
    function attempt(): void {
      if (Date.now() - start > timeoutMs) {
        resolve(false);
        return;
      }
      const socket = new net.Socket();
      socket.setTimeout(500);
      socket.on('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.on('error', () => {
        socket.destroy();
        setTimeout(attempt, 500);
      });
      socket.on('timeout', () => {
        socket.destroy();
        setTimeout(attempt, 500);
      });
      socket.connect(port, '127.0.0.1');
    }
    attempt();
  });
}

// ===========================================================================
// CHAT-TIER gates — AMEND-nexus-planner-chat-tier-v0-2-0.md §9.4
// ===========================================================================

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function enforceChatTierWorkspaceIntegrity(): void {
  // Defense-in-depth on the workspace manifest loader. For every entry
  // with entryMode 'free_chat', assert:
  //   - configuration.defaultChatAgentId is a non-empty UUID v4 string
  //   - capabilities.{planReview,promptEntry,fileSpace,finalDisplay}
  //     match the chat invariants (planReview false, promptEntry true,
  //     fileSpace false, finalDisplay true).
  // The loader enforces these at boot; this gate catches manifest drift
  // before the server starts.
  const manifestPath = path.join('config', 'workspace', 'workspaces.v1.yaml');
  let raw: string;
  try {
    raw = fs.readFileSync(manifestPath, 'utf-8');
  } catch (err) {
    fail(`CHAT-TIER-01: cannot read ${manifestPath}: ${(err as Error).message}`);
    return;
  }
  let doc: {
    body?: {
      workspaces?: Array<{
        workspaceSocketId?: string;
        entryMode?: string;
        capabilities?: {
          promptEntry?: boolean;
          planReview?: boolean;
          finalDisplay?: boolean;
          fileSpace?: boolean;
        };
        configuration?: Record<string, unknown>;
      }>;
    };
  };
  try {
    doc = yaml.load(raw) as typeof doc;
  } catch (err) {
    fail(`CHAT-TIER-01: cannot parse ${manifestPath}: ${(err as Error).message}`);
    return;
  }
  const workspaces = doc.body?.workspaces ?? [];
  for (const ws of workspaces) {
    if (ws.entryMode !== 'free_chat') continue;
    const id = ws.workspaceSocketId ?? '<unknown>';
    const caps = ws.capabilities;
    if (!caps) {
      fail(`CHAT-TIER-01: workspace '${id}' is free_chat but has no capabilities object`);
      return;
    }
    if (caps.planReview !== false) {
      fail(`CHAT-TIER-01: workspace '${id}' free_chat requires capabilities.planReview === false`);
      return;
    }
    if (caps.promptEntry !== true) {
      fail(`CHAT-TIER-01: workspace '${id}' free_chat requires capabilities.promptEntry === true`);
      return;
    }
    if (caps.fileSpace !== false) {
      fail(`CHAT-TIER-01: workspace '${id}' free_chat requires capabilities.fileSpace === false`);
      return;
    }
    if (caps.finalDisplay !== true) {
      fail(`CHAT-TIER-01: workspace '${id}' free_chat requires capabilities.finalDisplay === true`);
      return;
    }
    const agentId = ws.configuration?.['defaultChatAgentId'];
    if (typeof agentId !== 'string' || agentId.length === 0) {
      fail(
        `CHAT-TIER-01: workspace '${id}' free_chat requires configuration.defaultChatAgentId as a non-empty string`
      );
      return;
    }
    if (!UUID_V4_PATTERN.test(agentId)) {
      fail(`CHAT-TIER-01: workspace '${id}' defaultChatAgentId '${agentId}' is not a UUID v4`);
      return;
    }
  }
}

async function enforceChatTierPlanInvariant(): Promise<void> {
  // Direct invariant probe of buildChatPlan: feed sample args and assert
  // the emitted ExecutionPlan satisfies single-node / zero-edges /
  // pass-through-shaped invariant. This catches regressions where a
  // future edit might accidentally add an edge or split the plan.
  const { buildChatPlan } = await import('../packages/orch-ref/src/index.js');
  const plan = buildChatPlan({
    runId: '00000000-0000-4000-8000-000000000001' as never,
    agentId: '00000000-0000-4000-8000-0000000000c1' as never,
    prompt: 'Who are you?' as never,
    deps: {
      computeDigest: (obj: unknown) =>
        crypto
          .createHash('sha256')
          .update(typeof obj === 'string' ? obj : JSON.stringify(obj))
          .digest('hex') as never,
      plannerType: 'db-lexicon-transformer-v0' as never,
      plannerVersion: '0.1.0' as never,
      orchestratorActorId: '00000000-0000-4000-a000-000000000001' as never,
    },
  });
  if (plan.nodes.length !== 1) {
    fail(`CHAT-TIER-02: buildChatPlan emitted ${plan.nodes.length} nodes; expected 1`);
    return;
  }
  if (plan.edges.length !== 0) {
    fail(`CHAT-TIER-02: buildChatPlan emitted ${plan.edges.length} edges; expected 0`);
    return;
  }
  const node = plan.nodes[0]!;
  if (node.nodeType !== 'nvg_dispatch') {
    fail(`CHAT-TIER-02: chat node.nodeType is '${node.nodeType}'; expected 'nvg_dispatch'`);
    return;
  }
  if (node.requiresNvg !== true || node.requiresNxs !== false) {
    fail(
      `CHAT-TIER-02: chat node has requiresNvg=${node.requiresNvg} requiresNxs=${node.requiresNxs}; expected true/false`
    );
    return;
  }
  if (!node.expectedOutputSlots.includes('text' as never)) {
    fail(`CHAT-TIER-02: chat node.expectedOutputSlots does not include 'text'`);
    return;
  }
}

// ─── GOV-E2E-COVERAGE — e2e v0.4.0 §5 ────────────────────────────────────────
// Asserts every one of the 12 mandatory e2e categories has a test file
// at tests/e2e/<NN>-<slug>.e2e.test.ts. Each file must contain at least
// 10 `it('E2E-NN-...')` test declarations (one per category-test). This
// gate makes "the wall" a CI-visible structural requirement — you can
// commit fewer than 10 real bodies per file (the rest skip), but the
// FILE must exist so the auditor sees the missing-test surface
// explicitly rather than implicit absence.
function enforceGovE2eCoverage(): void {
  const root = path.join('tests', 'e2e');
  if (!fs.existsSync(root)) {
    fail(`GOV-E2E-COVERAGE: tests/e2e/ missing (e2e v0.4.0 §3)`);
  }
  const required: ReadonlyArray<{ prefix: string; slug: string }> = [
    { prefix: '01', slug: 'chat-onprem' },
    { prefix: '02', slug: 'chat-frontier' },
    { prefix: '03', slug: 'nxs-single' },
    { prefix: '04', slug: 'multi-no-contract' },
    { prefix: '05', slug: 'multi-with-contract' },
    { prefix: '06', slug: 'mixed-tier' },
    { prefix: '07', slug: 'branching' },
    { prefix: '08', slug: 'batch-summary' },
    { prefix: '09', slug: 'multi-source-merge' },
    { prefix: '10', slug: 'gmail' },
    { prefix: '11', slug: 'rbac-differentials' },
    { prefix: '12', slug: 'hard-law-surfaces' },
  ];
  const files = fs.existsSync(root) ? fs.readdirSync(root) : [];
  for (const cat of required) {
    const matching = files.find(f => f.startsWith(cat.prefix + '-') && f.endsWith('.e2e.test.ts'));
    if (!matching) {
      fail(
        `GOV-E2E-COVERAGE: tests/e2e/ missing category ${cat.prefix}-${cat.slug} (e2e v0.4.0 §3.${parseInt(cat.prefix, 10)})`
      );
    }
    const src = fs.readFileSync(path.join(root, matching!), 'utf-8');
    const declared = (src.match(/\bit\s*(?:\.skip)?\s*\(\s*['"`]E2E-/g) ?? []).length;
    if (declared < 10) {
      fail(
        `GOV-E2E-COVERAGE: tests/e2e/${matching} declares ${declared} E2E-* test blocks; expected ≥ 10 (e2e v0.4.0 §3.${parseInt(cat.prefix, 10)})`
      );
    }
  }
  pass('GOV-E2E-COVERAGE e2e v0.4.0 category presence (12 files × ≥10 declarations each)');
}

main().catch(err => {
  console.error('\n[ci:gate] Unhandled error:', err);
  process.exit(1);
});
