// packages/contracts/src/externals/planner.ts
// AMEND-spec-nexus-orch §2 — Planner Socket Interface
// Layer 2 — pluggable planner contract.
//
// Planner authority bounds [blueprint-K §11.4.5]:
// - Planner MAY reject for orchestration feasibility reasons
// - Planner MUST NOT perform authorization, risk adjudication, policy deny,
//   OCT enforcement, or substitute for NXS/NVG decisions
// - Planner uses identity-provider ceiling as catalog visibility filter,
//   not authorization [blueprint-K §11.7.1]

import type { Sha256Hex, Uuid, NonEmpty, IsoTimestamp } from '../types/index.js';
import type {
  ExecutionPlan,
  PlanRejection,
  PlanRejectionReason,
  SlotReadRef,
  NxsActionTemplate,
} from './execution-plan.js';

// ─── PromptVisibilityTier ───
// [blueprint-K §11.5, §11.5.4]
// OCT floor is non-negotiable. Policy can elevate, never lower.

export type PromptVisibilityTier = 'normal' | 'metadata' | 'oct_secure' | 'chat';

// ─── AgentRegistryReader ───
// Read-only view of agent registry for planner consultation.
// Planner never mutates the registry [blueprint-K §11.4.3].

export interface AgentCapabilityEntry {
  agentId: Uuid;
  actorClass: NonEmpty;
  capabilities: NonEmpty[];
  /**
   * Target systems this agent may touch (`Actor.allowedSystems`). The
   * planner assigns a system node only to an agent that lists the node's
   * system — equality, no wildcard, as at the delegation mint
   * (AMEND-nexus-planner-agent-assignment-v0-1-0 Law 2).
   */
  allowedSystems: NonEmpty[];
  octTier: NonEmpty;
  environment: NonEmpty;
  enabled: boolean;
}

export interface AgentRegistryReader {
  findByCapability(capability: NonEmpty): Promise<AgentCapabilityEntry[]>;
  getById(agentId: Uuid): Promise<AgentCapabilityEntry | null>;
  listVisible(capabilityCeiling: NonEmpty[]): Promise<AgentCapabilityEntry[]>;
}

// ─── PlannerRequest — visibility-safe union ───
// Type-level enforcement: oct_secure physically cannot carry prompt content.
// [blueprint-K §11.5.1–§11.5.3]

export interface NormalPlannerRequest {
  tier: 'normal';
  runId: Uuid;
  userId: NonEmpty;
  principalId: Uuid;
  prompt: NonEmpty;
  selectedAgentIds: Uuid[];
  requiredCapabilities: NonEmpty[];
  edgeHints: EdgeHint[];
  workspaceSocketId: NonEmpty;
  planCheckbackRequested: boolean;
  enteredAt: IsoTimestamp;
  /**
   * CLAUDE-CODE-MODEL-SELECTION-SPEC §2a. EndpointId surfaced from the
   * workspace model dropdown. Carried through PlannerRequest so the
   * downstream node-dispatch pipeline can hand it to NVG for biased
   * endpoint selection. Planner itself does NOT use this field for
   * scheduling — endpoint selection is NVG's responsibility, not the
   * planner's. `null` = Auto (policy).
   */
  preferredEndpointId: NonEmpty | null;
  /**
   * AMEND-spec-nexus-orch §5 extension — multi-node planning.
   * When non-null, the planner emits one node per sub-task instead of
   * one node per agent. `selectedAgentIds`, `requiredCapabilities`, and
   * `edgeHints` are ignored under the sub-task path; the planner reads
   * agent identity, per-node taskSummary/taskPrompt/expectedOutputSlots/
   * inputSlotReads/actionTemplate from `subTasks[]` and edges from
   * `subTaskEdges[]`. Null preserves the legacy single-prompt behavior.
   */
  subTasks?: SubTaskDecl[] | null;
  /** Edges between sub-tasks. Keyed by `subTaskKey`, not agentId, so
   *  same-agent multi-step plans are addressable. Ignored when
   *  subTasks is null. */
  subTaskEdges?: SubTaskEdgeHint[] | null;
}

export interface MetadataPlannerRequest {
  tier: 'metadata';
  runId: Uuid;
  userId: NonEmpty;
  principalId: Uuid;
  // NO prompt field — planner sees structured metadata only
  requiredCapabilities: NonEmpty[];
  requiredSystemTargets: NonEmpty[];
  selectedAgentIds: Uuid[];
  edgeHints: EdgeHint[];
  templateRef: NonEmpty | null;
  taskShape: { subTaskCount: number; expectedOutputTypes: NonEmpty[] };
  workspaceSocketId: NonEmpty;
  planCheckbackRequested: boolean;
  enteredAt: IsoTimestamp;
  /**
   * CLAUDE-CODE-MODEL-SELECTION-SPEC §2a. EndpointId surfaced from the
   * workspace dropdown — visibility-safe (metadata only, no prompt content).
   * `null` = Auto (policy).
   */
  preferredEndpointId: NonEmpty | null;
  /** AMEND-spec-nexus-orch §5 extension — multi-node planning. See
   *  NormalPlannerRequest.subTasks for semantics. Sub-task taskPrompts
   *  may carry user content; metadata-tier requests still type-permit
   *  this because the workspace's metadata-tier path is itself the
   *  prompt-decomposing layer. */
  subTasks?: SubTaskDecl[] | null;
  subTaskEdges?: SubTaskEdgeHint[] | null;
}

export interface OctSecurePlannerRequest {
  tier: 'oct_secure';
  runId: Uuid;
  userId: NonEmpty;
  principalId: Uuid;
  // NO prompt, NO metadata, NO capabilities, NO task shape
  // Planner sees auth identity only [blueprint-K §11.5.3]
  secureAgentId: Uuid;
  workspaceSocketId: NonEmpty;
  enteredAt: IsoTimestamp;
}

// AMEND-nexus-planner-chat-tier-v0-2-0.md §2.1 — Branch 0 chat tier.
// Two-axis architecture closure: prompts that target no NXS-connected
// system at all. Workspace.entryMode === 'free_chat' is the signed source
// of truth that drives this tier; UI tier value is advisory. Cardinality
// of selectedAgentIds is type-enforced as exactly one — chat is
// single-agent by definition. preferredEndpointId is traced, not
// adjudicated (same convention as Branches 1–4). checkbackSourceRunId
// carries through for symmetric Branch 3-style checkback reissue.

export interface ChatPlannerRequest {
  tier: 'chat';
  runId: Uuid;
  userId: NonEmpty;
  principalId: Uuid;
  workspaceSocketId: NonEmpty;
  prompt: NonEmpty;
  /** EXACTLY one agent — tuple type enforces cardinality at the type level. */
  selectedAgentIds: readonly [Uuid];
  /** Operator's preferred endpoint — traced, NOT adjudicated. `null` = Auto (policy). */
  preferredEndpointId: NonEmpty | null;
  /** Carry-over from prior rejected run when operator clicked Accept-Suggestions on the symmetric checkback modal. */
  checkbackSourceRunId: Uuid | null;
  enteredAt: IsoTimestamp;
}

// Outline §5 (Run Types) + §D (Orchestrator responsibilities):
// Sectioned runs are the structured-template-driven path. The user MAY
// pre-pick a templateId on the workspace POST (carried as
// `userOutputContractTemplate` here); when the user did NOT pick, the
// planner picks via the prompt->templateId lexicon and emits the choice
// on `ExecutionPlan.outputContractTemplateId`. When the user DID pick
// and the planner thinks a different template is better, the planner
// surfaces a suggestion via the same `plan_checkback_sent` callback flow
// the planner_infeasible path already uses (Q5 / §HL #4 — orch cannot
// kill or override; it suggests + waits for user accept/deny/cancel).

export interface SectionedPlannerRequest {
  tier: 'sectioned';
  runId: Uuid;
  userId: NonEmpty;
  principalId: Uuid;
  workspaceSocketId: NonEmpty;
  prompt: NonEmpty;
  selectedAgentIds: Uuid[];
  preferredEndpointId: NonEmpty | null;
  planCheckbackRequested: boolean;
  checkbackSourceRunId: Uuid | null;
  enteredAt: IsoTimestamp;
  /** User's pre-picked output contract template. Null when the user
   *  left the template field blank on the sectioned tab — planner
   *  picks via prompt->templateId lexicon and emits the choice on
   *  ExecutionPlan.outputContractTemplateId. */
  userOutputContractTemplate: {
    readonly templateId: NonEmpty;
    readonly templateVersion: NonEmpty;
    readonly outputFormat?: NonEmpty;
    readonly executionMode?: 'human_in_the_loop' | 'autonomous';
  } | null;
  /** Sectioned runs may submit an explicit sub-task DAG (same shape as
   *  NormalPlannerRequest). When null, planner emits 1-node-per-agent. */
  subTasks?: SubTaskDecl[] | null;
  subTaskEdges?: SubTaskEdgeHint[] | null;
}

export type PlannerRequest =
  | ChatPlannerRequest
  | NormalPlannerRequest
  | SectionedPlannerRequest
  | MetadataPlannerRequest
  | OctSecurePlannerRequest;

// ─── EdgeHint ───
// User-provided dependency hints. Optional [OD-ORCH-02].
// Absent → all-parallel. Present → validated as DAG.

export interface EdgeHint {
  sourceAgentId: Uuid;
  targetAgentId: Uuid;
  edgeType: 'data_dependency' | 'conditional' | 'sequential';
  conditionSpec: { sourceField: NonEmpty; operator: string; value: unknown } | null;
  outputSlotRef: NonEmpty | null;
}

// EdgeHint normalization law:
// - conditionSpec.operator MUST be one of PlanConditionOperator.
// - conditionSpec.value MUST be string | number | boolean | null.
// - Conditional edge requires non-null conditionSpec.
// - Non-conditional edge requires conditionSpec === null.
// - Invalid conditionSpec rejects plan as malformed_request.
// Planner validates all EdgeHints before constructing PlanEdges.

// ─── SubTaskDecl (multi-node planning) ───
// AMEND-spec-nexus-orch §5 extension.
//
// A discriminated union over the three dispatchable node kinds. Caller
// decides per sub-task whether the node thinks (nvg / secure_handoff)
// or fires a deterministic action (nxs). The planner stamps the
// `kind` onto PlanNode.nodeType and propagates the per-node fields so
// the executor + composition root dispatch each node according to its
// kind.

interface SubTaskDeclBase {
  /** Stable user-facing key. Edge refs + slot reads address sub-tasks
   *  by this key so two sub-tasks running on the same agent can be
   *  distinguished. MUST be unique within a single PlannerRequest. */
  subTaskKey: NonEmpty;
  agentId: Uuid;
  /** Short human-readable summary — surfaced in plan preview / checkback
   *  / run ledger node events. Per-node, NOT shared. */
  taskSummary: NonEmpty;
  /** Slots this node will WRITE on success. Drives OutputCollector
   *  slot validation + downstream `inputSlotReads` resolution. */
  expectedOutputSlots: NonEmpty[];
  /** Slots this node READS from upstream sub-tasks. Empty for roots. */
  inputSlotReads: SlotReadRef[];
}

/** LLM-driven sub-task. Composes into the round-trip loop with
 *  inputSlotReads seeded as user messages before turn 0. */
export interface NvgSubTask extends SubTaskDeclBase {
  kind: 'nvg';
  /** Per-node prompt. When null the dispatch falls back to the
   *  request-level prompt (useful for fan-out shapes where every
   *  branch sees the same instruction). */
  taskPrompt: NonEmpty | null;
}

/** Deterministic action — no LLM call. Composition root builds an
 *  AgentAction from `actionTemplate` + the agent's identity context
 *  and dispatches it through the 7-gate pipeline directly. */
export interface NxsSubTask extends SubTaskDeclBase {
  kind: 'nxs';
  actionTemplate: NxsActionTemplate;
}

/** Like `nvg` but with octLevel-aware redaction at slot-read
 *  boundaries. Phase 1: hard-deny on octLevel mismatch.
 *  Phase 2: real bidirectional redaction at the slot read. */
export interface SecureHandoffSubTask extends SubTaskDeclBase {
  kind: 'secure_handoff';
  taskPrompt: NonEmpty | null;
}

export type SubTaskDecl = NvgSubTask | NxsSubTask | SecureHandoffSubTask;

// ─── SubTaskEdgeHint ───
// Sibling of `EdgeHint` for multi-node plans. Address by subTaskKey
// instead of agentId so same-agent multi-step DAGs are well-formed.

export interface SubTaskEdgeHint {
  sourceSubTaskKey: NonEmpty;
  targetSubTaskKey: NonEmpty;
  edgeType: 'data_dependency' | 'conditional' | 'sequential';
  conditionSpec: { sourceField: NonEmpty; operator: string; value: unknown } | null;
  outputSlotRef: NonEmpty | null;
}

// ─── PlannerContext ───

export interface PlannerContext {
  registry: AgentRegistryReader;
  /**
   * The capabilities the user may have planned into THIS run: their
   * claims' capability ceiling (outline §B line 277; engineering spec
   * §10.2 `CapabilityCeiling.allowedCapabilities`). Empty admits nothing.
   */
  capabilityCeiling: NonEmpty[];
  /**
   * The target systems the user may have planned into THIS run
   * (`CapabilityCeiling.allowedSystems`). Empty admits no system.
   */
  allowedSystems: NonEmpty[];
  maxSplitDepth: number;
}

// ─── Planner ───

export interface Planner {
  readonly plannerType: NonEmpty;
  readonly plannerVersion: NonEmpty;
  plan(request: PlannerRequest, context: PlannerContext): Promise<ExecutionPlan | PlanRejection>;
}

// ─── PlannerPlanTrace — explainability event detail ───
// AMEND-nexus-planner-db-lexicon-v0-2-1.md §3.6, log
// ADD-PLANNER-LEXICON-001. Written as the `planner_plan_trace`
// `RunEventType` event by the coordinator (NOT by the planner) after
// reading via `PlannerTraceReader.getLastTrace()`.
//
// Two-enum distinction (DIFF-PLANNER-LEXICON-001):
//   - `rejectionReason` is the CONTRACT-level `PlanRejectionReason` enum
//     (6 values) and matches whatever the planner returned on the
//     `PlanRejection.reason` wire field.
//   - `planOutcome` is a SEPARATE, richer ledger-internal enum that we
//     own; it can carry `'plan_rejected_ambiguous'` even though
//     `PlanRejectionReason` collapses ambiguity to `'unmappable_request'`.
//
// Carries `promptDigest` only — NEVER raw prompt text.

export interface PlannerPlanTrace {
  runId: Uuid;
  plannerType: NonEmpty;
  plannerVersion: NonEmpty;
  /** Hash of the prompt that drove the plan attempt. `null` for the
   *  `oct_secure` branch (no prompt is visible at planner-tier). */
  promptDigest: Sha256Hex | null;
  branch:
    | 'oct_secure'
    | 'pre_resolved_sub_tasks'
    | 'preflight_preferred_agents'
    | 'lexical_decomposition'
    | 'chat';
  /** Operator intent — preference data flowed through the trace for audit
   *  even when the branch did not adjudicate it. Null when neither
   *  selectedAgentIds nor preferredEndpointId were supplied. */
  operatorPreference: {
    selectedAgentIds: Uuid[];
    preferredEndpointId: NonEmpty | null;
  } | null;
  /** Result of the preflight branch (Branch 3) feasibility check. */
  preflightOutcome:
    | 'preferred_agents_satisfy'
    | 'preferred_agents_insufficient_alternatives_suggested'
    | 'not_applicable'
    | null;
  /** Lexical chain that produced the candidate intents — empty for
   *  branches that did not run lexical resolution. */
  lexicalMatches: ReadonlyArray<{
    rawTerm: string;
    canonicalTerm: string;
    phraseClass: 'verb' | 'noun' | 'business_phrase';
    aliasRule?: 'approved' | 'blocked' | 'review_required';
  }>;
  candidateIntents: NonEmpty[];
  selectedIntent: NonEmpty | null;
  candidateTemplates: NonEmpty[];
  selectedTemplate: NonEmpty | null;
  requiredCapabilities: NonEmpty[];
  candidateAgents: ReadonlyArray<{ capability: NonEmpty; agentIds: Uuid[] }>;
  /** Ledger-internal richer enum (see two-enum distinction above). */
  planOutcome:
    | 'plan_created'
    | 'plan_rejected_ambiguous'
    | 'plan_rejected_no_capable_agent'
    | 'plan_rejected_capability_outside_ceiling'
    | 'plan_rejected_max_split_exceeded'
    | 'plan_rejected_malformed';
  /** Contract-level rejection reason (matches `PlanRejection.reason`). */
  rejectionReason: PlanRejectionReason | null;
  rejectionDetail: NonEmpty | null;
  emittedAt: IsoTimestamp;
}

// ─── PlannerTraceReader — additive, optional co-implementation ───
// AMEND-nexus-planner-db-lexicon-v0-2-1.md §3.2, log
// DIFF-PLANNER-LEXICON-CONTRACT-001.
//
// Planner implementations that produce explainability traces MAY also
// implement this interface. The coordinator detects via duck-type
// check (`'getLastTrace' in planner`) immediately after `plan()`
// returns and emits the `planner_plan_trace` event when the reader is
// present and returns non-null.
//
// Planners that do not produce traces (e.g., the legacy
// `RefDeterministicPlanner`) simply do not implement this interface;
// the coordinator skips ledger emission silently.

export interface PlannerTraceReader {
  /**
   * Returns the trace payload from the most recent `plan()` call.
   * Returns null if no plan has been issued yet (planner just
   * constructed) OR if the most recent plan() invocation chose not to
   * emit a trace. The coordinator reads this immediately after
   * `plan()` returns; another `plan()` call MUST NOT be interleaved.
   */
  getLastTrace(): PlannerPlanTrace | null;
}
