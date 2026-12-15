// packages/planners/db-lexicon/src/internal/types.ts
// AMEND-nexus-planner-db-lexicon-v0-2-1.md §2.1, §2.3.
//
// Internal record shapes for the 10 conceptual lexicon tables (8 on
// disk; `planner_agent_capability` is a runtime projection per §2.3;
// `planner_plan_trace` is a ledger event per §3.6, not a table).
//
// `LexiconTablesV1` is what the bootstrap-time fixture loader produces
// and the factory constructor receives. The loader builds raw record
// arrays AS AUTHORED (preserved order — part of the signed payload per
// §2.2) plus derived lookup indexes for fast per-plan-call access.

import type { NonEmpty, Uuid } from '@nexus/contracts';

// ─── Record shapes (per spec §2.1) ───

export type PhraseClass = 'verb' | 'noun' | 'business_phrase';
export type AliasStatus = 'approved' | 'blocked' | 'review_required';
export type WorkflowNodeKind = 'nxs' | 'nvg' | 'secure_handoff';
export type WorkflowEdgeType = 'data_dependency' | 'conditional' | 'sequential';
export type ResourceScope = 'single' | 'bulk' | 'collection' | 'system';

export interface PlannerLexicalTerm {
  rawTerm: string;
  canonicalTerm: string;
  phraseClass: PhraseClass;
  source: NonEmpty;
}

export interface PlannerAliasRule {
  rawTerm: string;
  canonicalTerm: string;
  status: AliasStatus;
  reason: NonEmpty;
}

export interface PlannerTaskIntent {
  intentId: NonEmpty;
  name: NonEmpty;
  description: NonEmpty;
}

export interface PlannerTaskCapability {
  intentId: NonEmpty;
  requiredCapabilities: NonEmpty[];
}

export interface PlannerTargetCatalog {
  businessTerm: string;
  system: NonEmpty;
  resourceType: NonEmpty;
  resourceScope: ResourceScope;
}

export interface PlannerWorkflowTemplate {
  templateId: NonEmpty;
  name: NonEmpty;
  description: NonEmpty;
  intentId: NonEmpty;
  nodeIds: NonEmpty[];
}

export interface PlannerWorkflowNode {
  templateId: NonEmpty;
  nodeKey: NonEmpty;
  capability: NonEmpty;
  kind: WorkflowNodeKind;
  expectedOutputSlots: NonEmpty[];
  /**
   * What the NXS node's connector receives, field by field
   * (AMEND-nexus-lexicon-operation-forms-v0-1-0, DRAFT pending owner
   * ratification, Law 1). NXS nodes only. Absent: the node keeps the
   * generic payload until its form is written (Law 6).
   */
  operationForm?: OperationForm;
}

// ─── Operation forms (AMEND-nexus-lexicon-operation-forms-v0-1-0, DRAFT) ───

/** Law 4: the closed set of value classes the words may carry. */
export type OperationValueClass = 'email_address' | 'text';

/** A value written in the lexicon itself (signed with the fixture). */
export interface OperationLiteralField {
  path: NonEmpty;
  source: 'literal';
  literal: unknown;
}

/** A value the user's words carry, right after one of the role words. */
export interface OperationValueField {
  path: NonEmpty;
  source: 'value';
  valueClass: OperationValueClass;
  /** Role words, lower case, one word each (e.g. "to", "from"). */
  after: NonEmpty[];
  /** Law 3: a required value the words do not carry stops the plan. */
  required: boolean;
  /** email_address only: more than one address is given as a list. */
  many?: boolean;
  /** Optional fields only: the literal used when the words carry none. */
  whenAbsent?: string;
}

/** An upstream node's output slot, by an edge the template declares. */
export interface OperationSlotField {
  path: NonEmpty;
  source: 'slot';
  fromNodeKey: NonEmpty;
  slotId: NonEmpty;
}

export type OperationField = OperationLiteralField | OperationValueField | OperationSlotField;

export interface OperationForm {
  fields: OperationField[];
}

export interface PlannerWorkflowEdge {
  templateId: NonEmpty;
  sourceNodeKey: NonEmpty;
  targetNodeKey: NonEmpty;
  edgeType: WorkflowEdgeType;
  outputSlotRef: NonEmpty | null;
}

// ─── Signed fixture header (per spec §2.2) ───

export interface LexiconFixtureHeader {
  schemaVersion: 'v1';
  signedAt: string; // ISO timestamp
  recordCount: number;
  contentDigest: string; // hex sha256
  signature: string; // base64url Ed25519
}

// ─── In-memory tables + derived indexes ───
//
// Loader builds raw arrays AS AUTHORED (record order preserved per §2.2)
// plus derived lookup indexes for per-plan-call access. Indexes are pure
// derivations — they can be rebuilt from raw arrays at any time.

export interface LexiconTablesV1 {
  // Raw records (authored order)
  readonly lexicalTerms: ReadonlyArray<PlannerLexicalTerm>;
  readonly aliasRules: ReadonlyArray<PlannerAliasRule>;
  readonly taskIntents: ReadonlyArray<PlannerTaskIntent>;
  readonly taskCapabilities: ReadonlyArray<PlannerTaskCapability>;
  readonly targetCatalog: ReadonlyArray<PlannerTargetCatalog>;
  readonly workflowTemplates: ReadonlyArray<PlannerWorkflowTemplate>;
  readonly workflowNodes: ReadonlyArray<PlannerWorkflowNode>;
  readonly workflowEdges: ReadonlyArray<PlannerWorkflowEdge>;

  // Derived indexes (built once at load; immutable thereafter)
  readonly termByRaw: ReadonlyMap<string, ReadonlyArray<PlannerLexicalTerm>>;
  readonly aliasByRaw: ReadonlyMap<string, PlannerAliasRule>;
  readonly intentById: ReadonlyMap<string, PlannerTaskIntent>;
  readonly capabilitiesByIntent: ReadonlyMap<string, ReadonlyArray<NonEmpty>>;
  readonly targetByBusinessTerm: ReadonlyMap<string, PlannerTargetCatalog>;
  readonly templateById: ReadonlyMap<string, PlannerWorkflowTemplate>;
  readonly templatesByIntent: ReadonlyMap<string, ReadonlyArray<PlannerWorkflowTemplate>>;
  readonly nodesByTemplate: ReadonlyMap<string, ReadonlyArray<PlannerWorkflowNode>>;
  readonly edgesByTemplate: ReadonlyMap<string, ReadonlyArray<PlannerWorkflowEdge>>;
}

// ─── Lexical resolver output shape (per spec §3.3.4 Layer B) ───
//
// Three distinct streams — verbs, targets, operands. NOT dotted
// compound canonicals like `read.target`. This is what Layer B feeds
// to Layer C.

export interface ResolvedVerb {
  rawTerm: string;
  canonicalVerb: NonEmpty;
  aliasRule: AliasStatus | null;
}

export interface ResolvedTarget {
  rawTerm: string;
  targetTerm: string;
  /** Optional filter value embedded in the phrase, e.g. 'product A' → 'A'. */
  value: string | null;
}

export interface ResolvedOperand {
  rawTerm: string;
  operand: string;
}

export interface LexicalResolutionResult {
  verbs: ReadonlyArray<ResolvedVerb>;
  targets: ReadonlyArray<ResolvedTarget>;
  operands: ReadonlyArray<ResolvedOperand>;
  /** Unmatched tokens (after greedy phrase matching). Empty when every
   *  meaningful token resolved to verb/target/operand or was a stop-word. */
  unmatched: ReadonlyArray<string>;
  /** Convenience flag — true when any alias rule status is `'blocked'`. */
  hasBlockedAlias: boolean;
}

// ─── Layer C output shape ───

export interface IntentCandidate {
  intentId: NonEmpty;
  requiredCapabilities: ReadonlyArray<NonEmpty>;
}

// ─── Layer D output shape ───

export interface ExpandedTemplate {
  template: PlannerWorkflowTemplate;
  nodes: ReadonlyArray<PlannerWorkflowNode>;
  edges: ReadonlyArray<PlannerWorkflowEdge>;
  /**
   * The system the template's `nxs` nodes act on: the first resolved
   * target-catalog entry's system, or null when the prompt resolved no
   * target.
   */
  targetSystem: NonEmpty | null;
  /**
   * Per node, every agent that could take it: enabled, inside the
   * capability ceiling, holding the node's capability and, for an `nxs`
   * node with a resolved target, listing its system. Agents of the
   * target system come first, then registry order
   * (AMEND-nexus-planner-agent-assignment-v0-1-0 Laws 2, 3).
   */
  eligibleByNodeKey: ReadonlyMap<string, ReadonlyArray<Uuid>>;
  /**
   * Per node, the agents it may be assigned to: the eligible ones,
   * narrowed to the operator's picks when there are picks (Law 1). An
   * empty array means the node cannot be assigned.
   */
  agentsByNodeKey: ReadonlyMap<string, ReadonlyArray<Uuid>>;
}
