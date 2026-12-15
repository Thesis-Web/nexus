/**
 * @nexus/core — public barrel
 * Spec: nexus-engineering-spec-v1-8-26.md §12-§20
 */

// §12 — All contracts (includes utilities moved to contracts per DEF-001)
export * from './types/index.js';

// §15 — Crypto
export * from './crypto/canonicalize.js';
export * from './crypto/signer.js';
export * from './crypto/verifier.js';
export * from './crypto/key-manager.js';

// §20.1 — SQLite schema
export * from './db/schema.js';

// §17 — Security
export * from './security/replay-detector.js';
export * from './security/injection-guard.js';
export * from './security/rate-limiter.js';
export * from './security/threat-log.js';
export { validateActionSchema } from './security/ingress-validator.js';

// §20 — Identity registries
export { SqliteActorRegistry } from './identity/actor-registry.js';
export { SqlitePrincipalRegistry } from './identity/principal-registry.js';
export { SqliteActorCredentialStore } from './identity/actor-credential-store.js';
export { SqliteApproverRegistry } from './identity/approver-registry.js';
export { SqliteSessionStore } from './identity/session-store.js';
export { SqliteDelegationStore, nextSequence } from './identity/delegation-store.js';
export { mintRootDelegation, mintSubDelegation } from './identity/delegation-engine.js';
export type { RootDelegationParams, SubDelegationParams } from './identity/delegation-engine.js';
export { RegistryBackedIdentityProvider } from './identity/registry-identity-provider.js';

// §13.3 — Classification
export { VerbNormalizer } from './classification/verb-normalizer.js';
export { LexicalVerbResolver } from './classification/lexical-verb-resolver.js';
export { TargetNormalizer } from './classification/target-normalizer.js';
export { CapabilityRegistry, resolveCapability } from './classification/capability-registry.js';
export type { CapabilityEntry } from './classification/capability-registry.js';
export { DataClassifier } from './classification/data-classifier.js';
export { RiskClassifier } from './classification/risk-classifier.js';

// §13.5 — Policy
export { matchesCondition } from './policy/evaluator.js';
export { loadPolicyFile, computePolicyBundleHash } from './policy/rule-loader.js';
export {
  loadPolicyBundleSet,
  composePolicyBundles,
  type LoadPolicyBundleSetOptions,
  type LoadedPolicyBundleSet,
} from './policy/bundle-loader.js';
export {
  buildGrantTemplate,
  templateFingerprintPayload,
  assertTemplateIntegrity,
} from './policy/grant-template-builder.js';

// §13.6 — Approval
export {
  buildSignedApprovalRequest,
  buildActionSummaryText,
  computeEstimatedImpact,
} from './approval/packager.js';
export { decideApproval } from './approval/decision-service.js';
export { SqlitePendingApprovalStore } from './approval/pending-approval-store.js';
export { CliApprovalChannel, StoreApprovalChannel } from './approval/channels/cli.channel.js';
export {
  buildStoreApprovalChannels,
  registerStoreChannelKinds,
  STORE_CHANNEL_KINDS,
} from './approval/channels/store-channels.js';
export { loadChannelManifest } from './manifest/channels/channel-manifest-loader.js';
export { provisionApprover } from './approval/provision-approver.js';
export type { ProvisionApproverDeps } from './approval/provision-approver.js';
export { pendingApprovalsFor } from './approval/pending-for-approver.js';
export type { PendingForApproverDeps } from './approval/pending-for-approver.js';
export { ApprovalChannelFactoryRegistry } from './manifest/channels/channel-factory-registry.js';
export type { StoreApprovalChannelOptions } from './approval/channels/store-channels.js';

// §13.7 — Execution
export { mintGrant } from './execution/grant-minter.js';
export {
  setGrantSecret,
  getGrantSecret,
  clearGrantSecret,
  assertGrantPresent,
  assertGrantNotExpired,
  pruneExpiredGrants,
  getActiveGrantCount,
  GrantVaultImpl,
  grantVault,
} from './execution/grant-vault.js';

// §18 — Redaction
export { redactExecutionResult } from './redaction/redactor.js';

// §14 — CCV
export { buildCCV } from './compiler-view/ccv-builder.js';

// §16 — Ledger
export { verifyChain } from './ledger/chain-verifier.js';
export { JsonlLedgerBackend } from './ledger/backends/jsonl.backend.js';

// §30 — Run Ledger (DEF-002)
export { JsonlRunLedgerWriter } from './ledger/run-ledger.js';

// §9 — Operating Modes (DEF-006)
export {
  loadModeConfig,
  saveModeConfig,
  changeMode,
  disableEnforcingLock,
  getInfraRunId,
  emitInfrastructureAuditEvent,
  loadAdminPublicKey,
  createDefaultModeConfig,
} from './modes/mode-manager.js';

// §10.4 — Ceiling Resolver
export {
  resolveEffectiveCeiling,
  riskTierMin,
  intersect,
} from './classification/ceiling-resolver.js';

// §9.1 — Mode Runtime (MODE-001)
export { getRuntimeMode, shouldEnforce, resolveDisposition } from './modes/mode-runtime.js';

// §11.3 — OCT Manager
export { assignOct } from './identity/oct-manager.js';
export type { SignedOctAssignmentRequest } from './identity/oct-manager.js';

// F4.1 — SigningCouncil (federated mutation aggregator)
export { SigningCouncil, InMemorySigningCouncilRequestStore } from './signing/signing-council.js';
export type { SigningCouncilDeps, SigningCouncilRequestStore } from './signing/signing-council.js';

// F4.1 / F4.8 / F4.17 / F4.2 — SigningCouncil dispatchers
// (lexicon_mutation, mode_unlock, signing_council_change,
// policy_bundle_replace). Bound at composition root and registered in
// SigningCouncilDeps.dispatchers — all four V1 operations now wired.
export {
  buildLexiconMutationDispatcher,
  buildModeUnlockDispatcher,
  buildSigningCouncilChangeDispatcher,
  buildPolicyBundleReplaceDispatcher,
} from './signing/signing-council-dispatchers.js';
export type {
  ModeUnlockDispatcherDeps,
  SigningCouncilChangeDispatcherDeps,
  SigningCouncilChangePayload,
  PolicyBundleReplaceDispatcherDeps,
  PolicyBundleReplacePayload,
} from './signing/signing-council-dispatchers.js';

// F4.8 — LexiconMutationExecutor (Phase 1 JSONL append)
export { JsonlLexiconMutationExecutor } from './lexicon/lexicon-mutation-executor.js';
export type { JsonlLexiconMutationExecutorDeps } from './lexicon/lexicon-mutation-executor.js';

// F4.17 — mode unlock trusted apply (called by mode_unlock dispatcher)
export { applyDisableEnforcingLockTrusted } from './modes/mode-manager.js';

// F4.9 — Claim Drift Verification (Hard Law #14)
export { ReferenceClaimVerifier } from './identity/claim-verifier.js';
export type { ClaimResolver } from './identity/claim-verifier.js';

// F4.13 / Q13 — InfraRunIdNamespace (daily bucket + monotonic seq)
export { InMemoryInfraRunIdNamespace } from './infra/infra-run-id-namespace.js';
export type { InfraRunIdNamespaceDeps } from './infra/infra-run-id-namespace.js';

// §13.1 — Pipeline
export { Pipeline, SimpleConnectorRegistry, SimpleChannelRegistry } from './engine/pipeline.js';
export type { PipelineGates, PipelineDriftDeps } from './engine/pipeline.js';

// F4.9 — Gate runner wrapper that wires the claim-drift verifier into
// each NXS gate evaluation (Hard Law #14). Pipeline uses this; tests
// may also import it for direct wrapper verification.
export {
  runGateWithDriftCheck,
  type DriftWrapperDeps,
  type DriftGateName,
} from './gates/runner.js';

// §13.2-§13.8 — Gates
export { IdentityGate } from './gates/01-identity.gate.js';
export { ClassificationGate } from './gates/02-classification.gate.js';
export { DelegationGate } from './gates/03-delegation.gate.js';
export { PolicyGate } from './gates/04-policy.gate.js';
export { ApprovalGate } from './gates/05-approval.gate.js';
export { ExecutionGate } from './gates/06-execution.gate.js';
export { EvidenceGate } from './gates/07-evidence.gate.js';

// §SPEC-ADMIN-WRITER §3 — Generic manifest YAML writer
export { ManifestWriterService } from './manifest/manifest-writer-service.js';
export type { ManifestWriterConfig } from './manifest/manifest-writer-service.js';
// AMEND-nexus-admin-connector-wiring Law 2 — write-side connector entry validation
export { validateConnectorManifestEntry } from './manifest/connectors/connector-entry-validation.js';
export type { ConnectorEntryValidationResult } from './manifest/connectors/connector-entry-validation.js';

// §28.2 — Lexical Normalizer (verb cleanup helper, still load-bearing for
// the planner's deterministic verb resolution). The post-inference
// normalizer it formerly fed is RETIRED per F4.20 / Q6 — model output
// cannot trigger NXS; targeted-system actions take the planner-authored
// nxs_dispatch path only.
export { LexicalNormalizer } from './normalization/lexical-normalizer.js';

// F4.15 — Baked DelegationMint with three-way symmetric intersection
// (Hard Law #15). Orch composition roots construct one BakedDelegationMint
// per process and wire it into makeIssueDelegation; the port owns the
// intersection arithmetic + signing surface.
export {
  BakedDelegationMint,
  intersectStrings,
  lesserOct,
  lesserRisk,
  type DelegationSigner,
  type DelegationPersister,
  type BakedDelegationMintDeps,
} from './identity/delegation-mint.js';
