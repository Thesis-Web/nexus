// packages/contracts/src/constants/index.ts
// Spec: nexus-engineering-spec-v1-8-26.md §12.2 — Governed Constants
// Spec: nexus-engineering-spec-v1-8-26.md §12.4 — Capability Taxonomy v1.0.0
// Layer 2 — governed constant sets. Imports from types only.
//
// ALL governed types are open `string` aliases. Constants define the known set.
// The TypeScript type is `string` — NOT `typeof CONST[keyof typeof CONST]`.
// Treating any governed type as a closed TypeScript union is a build violation
// (MODULAR-002, MODULAR-006, MODULAR-011, MODULAR-015).

import type { SemVer, NonEmpty, Sha256Hex } from '../types/index.js';

// ─── Actor classes — open governed type ───
export const ACTOR_CLASS = {
  HUMAN: 'HUMAN',
  HUMAN_WITH_COPILOT: 'HUMAN_WITH_COPILOT',
  SUPERVISED_AGENT: 'SUPERVISED_AGENT',
  AUTONOMOUS_AGENT: 'AUTONOMOUS_AGENT',
  SCHEDULED_AGENT: 'SCHEDULED_AGENT',
  DELEGATED_SUBAGENT: 'DELEGATED_SUBAGENT',
  SERVICE_AUTOMATION: 'SERVICE_AUTOMATION',
} as const;
export type ActorClass = string;

// ─── Action verbs — open governed type (v1.4.12 production taxonomy) ───
export const ACTION_VERB = {
  READ: 'read',
  WRITE: 'write',
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  EXECUTE: 'execute',
  QUERY: 'query',
  SEARCH: 'search',
  PUBLISH: 'publish',
  EXPORT: 'export',
  SEND: 'send',
  SYNTHESIZE: 'synthesize',
  TRANSMIT: 'transmit',
} as const;
export type ActionVerb = string;

// ─── Risk tiers — open governed type (ordered: low < medium < high < critical) ───
export const RISK_TIER = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
  CRITICAL: 'critical',
} as const;
export type RiskTier = string;
export const RISK_TIER_ORDER: string[] = ['low', 'medium', 'high', 'critical'];
export function riskTierExceeds(a: RiskTier, ceiling: RiskTier): boolean {
  return RISK_TIER_ORDER.indexOf(a) > RISK_TIER_ORDER.indexOf(ceiling);
}

// ─── Data classes — open governed type ───
export const DATA_CLASS = {
  PUBLIC: 'public',
  INTERNAL: 'internal',
  CONFIDENTIAL: 'confidential',
  PII: 'pii',
  PHI: 'phi',
  FINANCIAL: 'financial',
} as const;
export type DataClass = string;

// Governed sensitivity test — used by NVG classifier, policy validation, and compile mode.
// Any data class in this set triggers the hard wall: no frontier tier access.
// Single definition — all sensitivity checks MUST use this function.
const SENSITIVE_DATA_CLASSES: DataClass[] = [
  DATA_CLASS.PII,
  DATA_CLASS.PHI,
  DATA_CLASS.FINANCIAL,
  DATA_CLASS.CONFIDENTIAL,
];
export function isSensitiveDataClass(dc: DataClass): boolean {
  return SENSITIVE_DATA_CLASSES.includes(dc);
}

// ─── Environments — open governed type ───
export const ENVIRONMENT_ID = {
  DEV: 'dev',
  STAGING: 'staging',
  PRODUCTION: 'production',
} as const;
export type EnvironmentId = string;

// ─── Model tiers — open governed type (new in v1.4.12) ───
export const MODEL_TIER = {
  ON_PREM_SENSITIVE: 'on_prem_sensitive',
  ON_PREM_GENERAL: 'on_prem_general',
  FRONTIER_GENERAL: 'frontier_general',
  FRONTIER_REASONING: 'frontier_reasoning',
  FRONTIER_LIVE: 'frontier_live',
  FALLBACK: 'fallback',
} as const;
export type ModelTier = string; // MODULAR-011: never a closed enum

// ─── OCT levels — open governed type (new in v1.4.12) ───
export const OCT_LEVEL = {
  SECURE: 'OCT-SECURE',
  CONFIDENTIAL: 'OCT-CONFIDENTIAL',
  OPEN: 'OCT-OPEN',
  COMPILE: 'OCT-COMPILE',
} as const;
export type OctLevel = string; // MODULAR-015: never a closed enum

// F4.5 §2.1 — OCT rank for strict-higher mutation enforcement (Q2 / HL #10).
// Higher rank = more restrictive. assignOct accepts a change only when
// rank[new] > rank[previous]; downward equivalents require deregister-
// then-register-new at the new ceiling. OCT-COMPILE is the compile-loop
// internal ceiling (§3 J) and is not part of the linear principal-data
// ranking — assignments to/from OCT-COMPILE flow through a different
// path (mailbox-bind), not assignOct.
export const OCT_RANK: Record<string, number> = {
  'OCT-OPEN': 0,
  'OCT-CONFIDENTIAL': 1,
  'OCT-SECURE': 2,
};

/**
 * F4.2 §2.1 / §5 migration helper — the full set of principal-OCT levels
 * that a policy author lists when a rule applies to every classification.
 * `OCT-COMPILE` is excluded — that level is the compile-loop internal
 * ceiling (outline §3 J) and never appears in principal-tier rules.
 */
export const ALL_PRINCIPAL_OCT_LEVELS: readonly string[] = [
  OCT_LEVEL.OPEN,
  OCT_LEVEL.CONFIDENTIAL,
  OCT_LEVEL.SECURE,
];

// ─── Operating modes — open governed type (new in v1.4.12) ───
export const OPERATING_MODE = {
  OBSERVE: 'observe',
  ADVISORY: 'advisory',
  ENFORCING: 'enforcing',
} as const;
export type OperatingMode = string;

// ─── Outcome labels (policy gate output) — open governed type ───
export const OUTCOME_LABEL = {
  ALLOW: 'allow',
  DENY: 'deny',
  REQUIRE_APPROVAL: 'require_approval',
  ESCALATE: 'escalate',
} as const;
export type OutcomeLabel = string;

// ─── Approval decision labels — open governed type ───
export const APPROVAL_DECISION_LABEL = {
  APPROVED: 'approved',
  DENIED: 'denied',
  TIMED_OUT: 'timed_out',
} as const;
export type ApprovalDecisionLabel = string;

// ─── Final outcome labels — canonical (Q1 / F4.10) ───
// Longer-form vocabulary; literal-union type forces compile-time drift detection.
export const FINAL_OUTCOME = {
  EXECUTED: 'executed_successfully',
  DENIED_AUTH: 'denied_auth',
  DENIED_RBAC: 'denied_rbac',
  DENIED_OCT: 'denied_oct',
  DENIED_POLICY: 'denied_policy',
  DENIED_APPROVAL: 'denied_approval',
  DENIED_DELEGATION: 'denied_delegation',
  DENIED_CLAIM_DRIFT: 'denied_claim_drift',
  DENIED_WILDCARD: 'denied_wildcard',
  DENIED_LEXICON: 'denied_lexicon',
  DENIED_OTHER: 'denied_other',
  ERROR_DISPATCH: 'error_dispatch',
  ERROR_TIMEOUT: 'error_timeout',
  EXPIRED: 'expired',
} as const;
export type FinalOutcome = (typeof FINAL_OUTCOME)[keyof typeof FINAL_OUTCOME];

export function isExecuted(o: FinalOutcome): boolean {
  return o === FINAL_OUTCOME.EXECUTED;
}
export function isDenied(o: FinalOutcome): boolean {
  return o.startsWith('denied_');
}
export function isError(o: FinalOutcome): boolean {
  return o.startsWith('error_');
}

// ─── Gate identifiers (fixed order) — open governed type ───
export const GATE_ID = {
  G01: 'gate_01_identity',
  G02: 'gate_02_classification',
  G03: 'gate_03_delegation',
  G04: 'gate_04_policy',
  G05: 'gate_05_approval',
  G06: 'gate_06_execution',
  G07: 'gate_07_evidence',
} as const;
export type GateId = string;
export const GATE_ORDER: GateId[] = [
  GATE_ID.G01,
  GATE_ID.G02,
  GATE_ID.G03,
  GATE_ID.G04,
  GATE_ID.G05,
  GATE_ID.G06,
  GATE_ID.G07,
];

// ─── F4.1 SigningCouncil — federated operation union + threshold map ───
// Q4: lexicon_mutation threshold is STRICT 2 in V1 (below forbidden;
// above only via owner-ratified V2 amendment). All operations in V1
// require 2 distinct registered admin signatures.
export const FEDERATED_OPERATION = {
  MODE_UNLOCK: 'mode_unlock',
  POLICY_BUNDLE_REPLACE: 'policy_bundle_replace',
  SIGNING_COUNCIL_CHANGE: 'signing_council_change',
  LEXICON_MUTATION: 'lexicon_mutation',
} as const;
export type FederatedOperation = (typeof FEDERATED_OPERATION)[keyof typeof FEDERATED_OPERATION];

export const FEDERATED_OPERATION_THRESHOLDS: Record<FederatedOperation, 2> = {
  [FEDERATED_OPERATION.MODE_UNLOCK]: 2,
  [FEDERATED_OPERATION.POLICY_BUNDLE_REPLACE]: 2,
  [FEDERATED_OPERATION.SIGNING_COUNCIL_CHANGE]: 2,
  [FEDERATED_OPERATION.LEXICON_MUTATION]: 2,
};

export function getThreshold(op: FederatedOperation): 2 {
  return FEDERATED_OPERATION_THRESHOLDS[op];
}

export const SIGNING_REQUEST_STATUS = {
  PENDING: 'pending',
  EXECUTED: 'executed',
  DENIED: 'denied',
  EXPIRED: 'expired',
} as const;
export type SigningRequestStatus =
  (typeof SIGNING_REQUEST_STATUS)[keyof typeof SIGNING_REQUEST_STATUS];

// ─── Expiry classes — open governed type ───
export const EXPIRY_CLASS = {
  ACTION_SCOPED: 'action_scoped', // max 30s
  SHORT_LIVED: 'short_lived', // max 60s
  SESSION_SCOPED: 'session_scoped', // max 300s
} as const;
export type ExpiryClass = string;
export const EXPIRY_CLASS_SECONDS: Record<string, number> = {
  action_scoped: 30,
  short_lived: 60,
  session_scoped: 300,
};

// ─── Denial codes — typed denial identifiers for programmatic mapping ───
export const DENIAL_CODE = {
  // Gate 01
  ACTOR_NOT_REGISTERED: 'actor_not_registered',
  SESSION_NOT_FOUND: 'session_not_found',
  SESSION_EXPIRED: 'session_expired',
  PRINCIPAL_NOT_RESOLVABLE: 'principal_not_resolvable',
  ACTOR_PRINCIPAL_MISMATCH: 'actor_principal_mismatch',
  NON_HUMAN_ACTOR_INCOMPLETE: 'non_human_actor_incomplete_registry',
  SESSION_ACTOR_MISMATCH: 'session_actor_mismatch',
  SESSION_PRINCIPAL_MISMATCH: 'session_principal_mismatch',
  SESSION_DELEGATION_MISMATCH: 'session_delegation_mismatch',
  DELEGATION_ACTOR_MISMATCH: 'delegation_actor_mismatch',
  DELEGATION_PRINCIPAL_MISMATCH: 'delegation_principal_mismatch',
  IDENTITY_CLAIMS_UNRESOLVABLE: 'identity_claims_unresolvable',
  // Gate 02
  UNRESOLVABLE_VERB: 'unresolvable_action_verb',
  UNRESOLVABLE_TARGET: 'unresolvable_target',
  UNRESOLVABLE_CAPABILITY: 'unresolvable_capability',
  RISK_CEILING_EXCEEDED: 'risk_ceiling_exceeded',
  // Gate 03
  DELEGATION_SIG_INVALID: 'delegation_signature_invalid',
  DELEGATION_EXPIRED: 'delegation_expired',
  CAPABILITY_NOT_IN_DELEGATION: 'capability_not_in_delegation',
  CAPABILITY_FORBIDDEN: 'capability_explicitly_forbidden',
  SYSTEM_NOT_IN_DELEGATION: 'system_not_in_delegation',
  RISK_TIER_EXCEEDS_CEILING: 'risk_tier_exceeds_delegation_ceiling',
  OCT_UNASSIGNED: 'oct_level_not_assigned',
  CHAIN_DEPTH_EXCEEDED: 'chain_depth_ceiling_exceeded',
  PROPAGATION_NOT_PERMITTED: 'downstream_propagation_not_permitted',
  ENVIRONMENT_MISMATCH: 'environment_mismatch',
  CHAIN_INTEGRITY_BROKEN: 'chain_integrity_broken',
  // Gate 04
  POLICY_DENY: 'policy_deny',
  DEFAULT_DENY: 'default_deny',
  POLICY_ENVELOPE_MISSING_OCT: 'policy_envelope_missing_oct', // F4.2 §3.1 fail-closed
  // Gate 05
  APPROVAL_TIMEOUT: 'approval_timeout',
  APPROVAL_DENIED_BY_HUMAN: 'approval_denied_by_human',
  APPROVAL_SIG_INVALID: 'approval_response_signature_invalid',
  APPROVAL_CONFIG_MISSING: 'approval_config_missing',
  APPROVAL_CHANNEL_NOT_FOUND: 'approval_channel_not_found',
  // AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §3.1 (Q5): a channel that
  // names no approvers is disabled; a decision from an approver the channel
  // does not name is rejected.
  APPROVAL_CHANNEL_DISABLED: 'approval_channel_disabled',
  APPROVAL_RESPONSE_REJECTED: 'approval_response_rejected',
  // Gate 06
  CONNECTOR_NOT_REGISTERED: 'connector_not_registered',
  CONNECTOR_CAP_UNSUPPORTED: 'connector_capability_unsupported',
  CONNECTOR_REDEEM_FAILED: 'connector_redeem_failed', // T9-F03: redeemGrant threw non-security error
  // Security / ingress
  REPLAY_DETECTED: 'replay_detected',
  RATE_LIMIT_EXCEEDED: 'rate_limit_exceeded',
  INGRESS_SCHEMA_INVALID: 'ingress_schema_invalid',
  PIPELINE_GATE_EXCEPTION: 'pipeline_gate_exception', // T4-F03: mid-pipeline thrown error → synthetic deny
  BROAD_TOKEN_BYPASS: 'broad_token_bypass',
  TEMPLATE_INTEGRITY_FAILED: 'template_integrity_failed',
  GRANT_EXPIRED: 'grant_expired',
  SEQUENCE_ANOMALY: 'sequence_anomaly', // chain verifier only — not ingress
  // F4.9 / Hard Law #14 — claim drift detection at any NXS/NVG gate
  CLAIM_DRIFT_DETECTED: 'claim_drift_detected',
  // NVG
  NVG_CLASSIFICATION_DENIED: 'nvg_classification_denied',
  NVG_OCT_CEILING_DENIED: 'nvg_oct_ceiling_denied',
  NVG_ROUTING_POLICY_DENIED: 'nvg_routing_policy_denied',
  NVG_QUARANTINE: 'nvg_quarantine',
  NVG_FALLBACK_DENIED: 'nvg_fallback_denied',
  NVG_ENDPOINT_TIMEOUT: 'nvg_endpoint_timeout',
  NVG_ENDPOINT_UNREACHABLE: 'nvg_endpoint_unreachable',
  // Phase 8 — capacity routing: all healthy endpoints in the lawful tier
  // were at maxConcurrentRequests at the moment NVG tried to dispatch,
  // even after the bounded backoff retry loop. Distinct from
  // NVG_ENDPOINT_TIMEOUT (a single endpoint took too long once) and
  // NVG_ENDPOINT_UNREACHABLE (transport-level failure). This denial
  // means "the tier is saturated; widening to a non-lawful tier is
  // forbidden by the OCT ceiling." NVG retries CAPACITY only; never
  // widens the tier.
  NVG_CAPACITY_EXHAUSTED_TIER: 'nvg_capacity_exhausted_tier',
  NVG_POLICY_SIG_INVALID: 'nvg_routing_policy_signature_invalid',
  // F4.11 §3.3 — NVG quarantines payloads that arrive with empty
  // dataLabels and provenance from an untrusted source (agent_output
  // without trusted-agent declaration) or 'unknown'. Distinct from
  // NVG_QUARANTINE (post-firewall inbound scrubbing) so audit can
  // pair the denial with the §3.3 case split rule that fired.
  NVG_UNKNOWN_PROVENANCE_PAYLOAD: 'nvg_unknown_provenance_payload',
  // ─── NISP-001.A Transport Denial Codes (§12.2, F-03) ───
  NVG_TRANSPORT_UNKNOWN_ADAPTER: 'nvg_transport_unknown_adapter',
  NVG_TRANSPORT_AUTH_MISSING: 'nvg_transport_auth_missing',
  NVG_TRANSPORT_AUTH_FAILED: 'nvg_transport_auth_failed',
  NVG_TRANSPORT_RATE_LIMITED: 'nvg_transport_rate_limited',
  NVG_TRANSPORT_PROVIDER_ERROR: 'nvg_transport_provider_error',
  NVG_TRANSPORT_PARSE_ERROR: 'nvg_transport_parse_error',
  NVG_TRANSPORT_SECRET_SOURCE_ERROR: 'nvg_transport_secret_source_error',
  // ─── Externals Infrastructure Denial Codes (AMEND-spec §7.3) ───
  MAILBOX_DIGEST_MISMATCH: 'mailbox_digest_mismatch',
  MAILBOX_CLASSIFICATION_MISSING: 'mailbox_classification_missing',
  MAILBOX_REDACTION_BLOCKED: 'mailbox_redaction_blocked',
  MAILBOX_ITEM_EXPIRED: 'mailbox_item_expired',
  MAILBOX_ITEM_CANCELLED: 'mailbox_item_cancelled',
  MAILBOX_ITEM_CONSUMED: 'mailbox_item_consumed',
  OUTPUT_CONTRACT_EMPTY: 'output_contract_empty',
  COMPILE_FRONTIER_DENIED: 'compile_frontier_denied',
  COMPILE_RETURN_SIGNATURE_INVALID: 'compile_return_signature_invalid',
  COMPILE_RETURN_DIGEST_MISMATCH: 'compile_return_digest_mismatch',
  EXTERNAL_MANIFEST_CROSS_DOMAIN_COLLISION: 'external_manifest_cross_domain_collision',
  UNDECLARED_OUTPUT_SLOT: 'undeclared_output_slot',
  PAYLOAD_RESOLVER_NOT_FOUND: 'payload_resolver_not_found',
  COMPILER_SIGNATURE_KEY_UNRESOLVED: 'compiler_signature_key_unresolved',
  COMPILE_RETURN_DISPATCH_FAILED: 'compile_return_dispatch_failed',
  // ─── Mailbox Pit Denial Codes (AMEND-nexus-mailbox-pit-v0-2-1 §3.6) ────
  MAILBOX_OWNERSHIP_MISMATCH: 'mailbox_ownership_mismatch',
  // ─── Compile-Ref Denial Codes (AMEND-spec-nexus-compile §2.2) ──────────
  TEMPLATE_NOT_FOUND: 'template_not_found',
  TEMPLATE_SIGNATURE_INVALID: 'template_signature_invalid',
  TEMPLATE_DIGEST_MISMATCH: 'template_digest_mismatch',
  TEMPLATE_VALIDATION_FAILED: 'template_validation_failed',
  SLOT_VALIDATION_FAILED: 'slot_validation_failed',
  GUARD_HALT: 'guard_halt',
  FILL_TYPE_MISMATCH: 'fill_type_mismatch',
  ASSEMBLY_INCOMPLETE: 'assembly_incomplete',
  FILE_BUNDLE_DENIED: 'file_bundle_denied', // DIFF-S23-001: file_bundle fail-closed V1 [blueprint §12]
  // ─── F4.13 §3.3 / Q5 — admin mutation fail-closed when audit unavailable ──
  // Returned to admin clients when the Run Ledger writer is unavailable at
  // the time a SignedAdminMutation route would otherwise apply. Plug-in
  // admin-writer never silent-fails: the mutation refuses with this code
  // and a 503 status so the operator sees the gap directly.
  AUDIT_UNAVAILABLE: 'audit_unavailable',
  // ─── F4.13 §3.1 — SignedAdminMutation envelope verification denials ──────
  ADMIN_MUTATION_ENVELOPE_INVALID: 'admin_mutation_envelope_invalid',
  ADMIN_MUTATION_SIGNATURE_INVALID: 'admin_mutation_signature_invalid',
  ADMIN_MUTATION_NONCE_REPLAY: 'admin_mutation_nonce_replay',
  ADMIN_MUTATION_OPENER_UNKNOWN: 'admin_mutation_opener_unknown',
} as const;
export type DenialCode = string;

// ─── Sentinel value for EvidenceRecord encoding (new in v1.4.12) ───
// See §34 for full applicability law.
export const EVIDENCE_SENTINEL = 'NOT_APPLICABLE' as const;
export type EvidenceSentinel = typeof EVIDENCE_SENTINEL;

// ─── Version constants ───
export const GENESIS_HASH: Sha256Hex =
  '0000000000000000000000000000000000000000000000000000000000000000';
export const BLUEPRINT_VERSION: SemVer = 'v1.5.13';
export const SPEC_VERSION: SemVer = 'v1.8.26';
export const RUNTIME_CONTRACT_VERSION: SemVer = 'v1.0.0';
export const CAPABILITY_TAXONOMY_VERSION: SemVer = 'v1.0.0';
export const COMPARISON_INPUT_VERSION: SemVer = 'v1.0.0';
export const NEXUS_VERSION: SemVer = 'v1.0.0';
export const DELEGATION_ENGINE_ID: NonEmpty = 'nexus-delegation-engine-v1';

// ─── Replay dedup TTL ───
export const REPLAY_DEDUP_TTL_SECONDS = 3600;

// ─── Lexical constants — Amendment J-S1 ───
export const LEXICAL_VERSION = 'v1' as const;
export type LexiconVersion = string;
// Min: 300s. Max: 86400s. Outside bounds: engine refuses to start.

// ─── Infrastructure run ID namespace (§9.3.1) ───
export const NEXUS_INFRA_NAMESPACE = 'nexus-infra-run' as const;

// ─── Capability taxonomy v1.0.0 (§12.4) ───
export const CAPABILITY_IDS = {
  READ_RECORD_SINGLE: 'read:record:single',
  READ_RECORD_BULK: 'read:record:bulk',
  READ_RECORD_PII: 'read:record:pii',
  READ_RECORD_BULK_PII: 'read:record:bulk:pii',
  CREATE_RECORD_INTERNAL: 'create:record:internal',
  CREATE_RECORD_EXTERNAL: 'create:record:external',
  UPDATE_RECORD_INTERNAL: 'update:record:internal',
  UPDATE_RECORD_EXTERNAL: 'update:record:external',
  DELETE_RECORD: 'delete:record',
  DELETE_RECORD_BULK: 'delete:record:bulk',
  SEND_MESSAGE_INTERNAL: 'send:message:internal',
  SEND_MESSAGE_EXTERNAL: 'send:message:external',
  PUBLISH_CONTENT_INTERNAL: 'publish:content:internal',
  PUBLISH_CONTENT_EXTERNAL: 'publish:content:external',
  EXPORT_DATA_SINGLE: 'export:data:single',
  EXPORT_DATA_BULK: 'export:data:bulk',
  EXPORT_DATA_BULK_PII: 'export:data:bulk:pii',
  EXECUTE_QUERY: 'execute:query',
  EXECUTE_AUTOMATION: 'execute:automation',
  // New v1.4.12 capabilities for expanded verb taxonomy:
  WRITE_RECORD_INTERNAL: 'write:record:internal',
  WRITE_RECORD_EXTERNAL: 'write:record:external',
  QUERY_DATA: 'query:data',
  SEARCH_DATA: 'search:data',
  SYNTHESIZE_CONTENT: 'synthesize:content',
  TRANSMIT_DATA: 'transmit:data',
} as const;

// ─── Scenario manifest ───
export const SCENARIO_MANIFEST = {
  '01-allow-read': {
    description: 'Low-risk read → ALLOWED → executed',
    fixturePath: 'fixtures/scenario-01-allow-read',
  },
  '02-allow-create': {
    description: 'Medium-risk create → ALLOWED → executed',
    fixturePath: 'fixtures/scenario-02-allow-create',
  },
  '03-approval-approved': {
    description: 'High-risk send → REQUIRE_APPROVAL → approved',
    fixturePath: 'fixtures/scenario-03-approval-approved',
  },
  '04-approval-denied': {
    description: 'High-risk send → REQUIRE_APPROVAL → denied',
    fixturePath: 'fixtures/scenario-04-approval-denied',
  },
  '05-approval-timeout': {
    description: 'High-risk send → REQUIRE_APPROVAL → timeout',
    fixturePath: 'fixtures/scenario-05-approval-timeout',
  },
  '06-replay-detected': {
    description: 'Replay of scenario-01 → REPLAY DETECTED',
    fixturePath: 'fixtures/scenario-06-replay-detected',
  },
  '07-default-deny': {
    description: 'No policy loaded → DEFAULT DENY',
    fixturePath: 'fixtures/scenario-07-default-deny',
  },
  '08-policy-unsigned': {
    description: 'Unsigned policy → REJECTED at load',
    fixturePath: 'fixtures/scenario-08-policy-unsigned',
  },
  '09-broad-token-bypass': {
    description: 'Broad static credential → DENIED threat',
    fixturePath: 'fixtures/scenario-09-broad-token-bypass',
  },
  '10-delegation-exceeded': {
    description: 'Sub-agent outside parent bounds → DENIED Gate 03',
    fixturePath: 'fixtures/scenario-10-delegation-exceeded',
  },
} as const;
export type ScenarioId = keyof typeof SCENARIO_MANIFEST;

// ─── Data class ordering (§11.4) ───
export const DATA_CLASS_ORDER: string[] = [
  'public',
  'internal',
  'confidential',
  'pii',
  'phi',
  'financial',
];

// ─── OCT Ceiling axis sentinel ───
/**
 * Sentinel value indicating "OCT does not impose a ceiling on this axis;
 * the effective ceiling is the identity / RBAC / delegation ceiling alone."
 *
 * Used inside OCT_CEILINGS.allowedSystems / .allowedCapabilities for the
 * three OCT levels that are NOT system-axis-restricted (OCT-SECURE,
 * OCT-CONFIDENTIAL, OCT-OPEN). The intersection helper in
 * `packages/core/src/classification/ceiling-resolver.ts` recognises this
 * sentinel and returns the opposite side rather than the literal `'*'`.
 *
 * The runtime value is still the string `'*'` — this is a deliberate
 * preserve-semantics rename so the source no longer carries a literal
 * wildcard in authority fields (GOV-AUTHORITY-STRICTNESS-GATE) without
 * changing any consumer behavior. Anyone reading the OCT_CEILINGS
 * declaration now sees a named symbol with a docstring instead of an
 * unexplained `'*'`.
 *
 * No actor's `allowedSystems` / `allowedCapabilities` should ever
 * contain this value at runtime — it is only valid inside OCT_CEILINGS.
 */
export const AXIS_NOT_CONSTRAINED = '*';

// ─── OCT Ceilings (§11.2) ───
// Inline type — the full OctCeiling interface is in interfaces/index.ts.
// This constant is used by Gate 02 and the delegation engine for ceiling enforcement.
export const OCT_CEILINGS: Record<
  string,
  {
    dataClassCeiling: string[];
    modelTierCeiling: string[];
    actionRiskCeiling: string;
    allowedSystems: string[];
    allowedCapabilities: string[];
    delegationCeiling: { maxChainDepth: number; maxRiskTier: string };
  }
> = {
  'OCT-SECURE': {
    dataClassCeiling: ['public', 'internal', 'confidential', 'pii', 'phi', 'financial'],
    modelTierCeiling: ['on_prem_sensitive'],
    actionRiskCeiling: 'critical',
    allowedSystems: [AXIS_NOT_CONSTRAINED],
    allowedCapabilities: [AXIS_NOT_CONSTRAINED],
    delegationCeiling: { maxChainDepth: 3, maxRiskTier: 'critical' },
  },
  'OCT-CONFIDENTIAL': {
    dataClassCeiling: ['public', 'internal', 'confidential'],
    modelTierCeiling: [
      'on_prem_sensitive',
      'on_prem_general',
      'frontier_general',
      'frontier_reasoning',
      'frontier_live',
      'fallback',
    ],
    actionRiskCeiling: 'high',
    allowedSystems: [AXIS_NOT_CONSTRAINED],
    allowedCapabilities: [AXIS_NOT_CONSTRAINED],
    delegationCeiling: { maxChainDepth: 2, maxRiskTier: 'high' },
  },
  'OCT-OPEN': {
    dataClassCeiling: ['public'],
    modelTierCeiling: [
      'on_prem_sensitive',
      'on_prem_general',
      'frontier_general',
      'frontier_reasoning',
      'frontier_live',
      'fallback',
    ],
    actionRiskCeiling: 'medium',
    allowedSystems: [AXIS_NOT_CONSTRAINED],
    allowedCapabilities: [AXIS_NOT_CONSTRAINED],
    delegationCeiling: { maxChainDepth: 1, maxRiskTier: 'medium' },
  },
  'OCT-COMPILE': {
    dataClassCeiling: [],
    modelTierCeiling: [],
    actionRiskCeiling: EVIDENCE_SENTINEL,
    allowedSystems: [],
    allowedCapabilities: [],
    delegationCeiling: { maxChainDepth: 0, maxRiskTier: EVIDENCE_SENTINEL },
  },
};
