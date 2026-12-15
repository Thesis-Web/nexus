// packages/planners/db-lexicon/src/internal/preflight.ts
// AMEND-nexus-planner-db-lexicon-v0-2-1.md §3.3.3.
//
// Branch 3 — preferred-agents preflight feasibility check.
//
// Triggers when the workspace populated `selectedAgentIds` (operator
// preference path). Amended by
// AMEND-nexus-planner-agent-assignment-v0-1-0: a picked agent decides who
// does the work, never what work is done.
//
//   1. Every picked agent must be registered.
//   2. A prompt and no explicit capabilities (the workspace path): the
//      prompt is decomposed exactly as on Branch 4, with the nodes
//      assigned among the picked agents. PASS → the template's sub-task
//      DAG goes to `plan-assembly.planFromSubTasks`; a system node stays
//      a system node.
//   3. Explicit `requiredCapabilities` (API / metadata tier): each must
//      be covered by a picked agent. PASS → `plan-assembly.planStandard`.
//   4. FAIL (either path) → a `RejectionCheckbackPayload` naming what is
//      missing and the agents that could take it. Coordinator surfaces
//      this via `plan_checkback_sent` + `OrchestratorPlanPreview.rejection`.
//
// Authority scope reminder (§1.3, F06):
//   - Planner adjudicates AGENT / CAPABILITY feasibility only.
//   - `preferredEndpointId` flows through the trace but is NOT
//     adjudicated here. NVG owns model / endpoint selection.

import type {
  ExecutionPlan,
  MetadataPlannerRequest,
  NonEmpty,
  NormalPlannerRequest,
  PlanRejection,
  PlannerContext,
  RejectionCheckbackPayload,
  Sha256Hex,
  SuggestedAgent,
  Uuid,
} from '@nexus/contracts';
import { isVisible, planFromSubTasks, planStandard, type PlanAssemblyDeps } from '@nexus/orch-ref';
import {
  decomposeLexically,
  describeUnassigned,
  type LexicalDecompositionNoAgent,
  type LexicalDecompositionUnmappable,
} from './lexical-decomposition.js';
import { resolveLexical } from './lexical-resolver.js';
import type { LexicalResolutionResult, LexiconTablesV1 } from './types.js';

// ─── Result discriminated union ───

/**
 * What the decomposition matched, for the trace
 * (AMEND-nexus-planner-agent-assignment-v0-1-0 Law 5). Present whenever
 * the plan or the refusal came from the prompt.
 */
export interface PreflightLexicalTrace {
  resolution: LexicalResolutionResult;
  candidateIntents: NonEmpty[];
  selectedIntent: NonEmpty;
  candidateTemplates: NonEmpty[];
  selectedTemplate: NonEmpty;
}

export interface PreflightPassResult {
  kind: 'pass';
  plan: ExecutionPlan;
  // Trace data
  requiredCapabilities: NonEmpty[];
  candidateAgents: ReadonlyArray<{ capability: NonEmpty; agentIds: Uuid[] }>;
  lexical?: PreflightLexicalTrace;
}

export interface PreflightRejectWithSuggestions {
  kind: 'reject_with_suggestions';
  rejection: PlanRejection;
  checkback: RejectionCheckbackPayload;
  // Trace data
  requiredCapabilities: NonEmpty[];
  missingCapabilities: NonEmpty[];
  candidateAgents: ReadonlyArray<{ capability: NonEmpty; agentIds: Uuid[] }>;
  lexical?: PreflightLexicalTrace;
}

export interface PreflightRejectMalformed {
  kind: 'reject_malformed';
  rejection: PlanRejection;
}

/**
 * The words name no action this workspace knows (no intent, an ambiguous
 * intent, or a blocked alias). The planner answers exactly as Branch 4
 * does for the same words: a pick decides who, never what
 * (AMEND-nexus-planner-agent-assignment-v0-1-0 Law 1).
 */
export interface PreflightUnmappable {
  kind: 'unmappable';
  resolution: LexicalResolutionResult;
  decomposed: LexicalDecompositionUnmappable;
}

export interface PreflightRejectFromAssembly {
  kind: 'reject_from_assembly';
  rejection: PlanRejection;
}

export type PreflightResult =
  | PreflightPassResult
  | PreflightRejectWithSuggestions
  | PreflightRejectMalformed
  | PreflightUnmappable
  | PreflightRejectFromAssembly;

// ─── Helpers ───

/**
 * Build the per-capability candidate-agent map for the trace and for
 * counter-suggestions. Queries the registry by capability + filters by
 * ceiling.
 */
async function findCandidatesByCapability(
  capabilities: ReadonlyArray<NonEmpty>,
  context: PlannerContext
): Promise<Map<NonEmpty, Uuid[]>> {
  const out = new Map<NonEmpty, Uuid[]>();
  for (const cap of capabilities) {
    const found = await context.registry.findByCapability(cap);
    const visible = found.filter(a => a.enabled && isVisible(a, context.capabilityCeiling));
    out.set(
      cap,
      visible.map(a => a.agentId as Uuid)
    );
  }
  return out;
}

/**
 * Build the executable replacement set for `RejectionCheckbackPayload`.
 * Picks the first visible candidate per missing capability. Returns
 * an empty array if any missing capability has zero candidates — the
 * caller should still produce the rejection but with an empty
 * recommendedSelectedAgentIds (workspace surfaces "no usable
 * alternative" UI state).
 */
function buildRecommendedAgents(
  missing: ReadonlyArray<NonEmpty>,
  candidatesByCap: Map<NonEmpty, Uuid[]>
): { recommended: Uuid[]; alternatives: Record<string, SuggestedAgent[]> } {
  const recommended: Uuid[] = [];
  const seen = new Set<string>();
  const alternatives: Record<string, SuggestedAgent[]> = {};

  for (const cap of missing) {
    const candidates = candidatesByCap.get(cap) ?? [];
    const suggestions: SuggestedAgent[] = candidates.map(agentId => ({
      agentId,
      capability: cap,
      reason: `Agent has capability '${cap}'` as NonEmpty,
    }));
    alternatives[cap] = suggestions;
    // Take the first candidate as the executable pick; dedupe by
    // agentId so a single agent covering multiple missing capabilities
    // appears once in `recommended`.
    if (candidates.length > 0) {
      const pick = candidates[0]!;
      if (!seen.has(pick)) {
        seen.add(pick);
        recommended.push(pick);
      }
    }
  }

  return { recommended, alternatives };
}

// ─── Entry point ───

export interface PreflightInput {
  request: NormalPlannerRequest | MetadataPlannerRequest;
  context: PlannerContext;
  tables: LexiconTablesV1;
  computeDigest: (obj: unknown) => Sha256Hex;
  plannerType: NonEmpty;
  plannerVersion: NonEmpty;
  orchestratorActorId: Uuid;
}

function malformed(detail: string): PreflightRejectMalformed {
  return {
    kind: 'reject_malformed',
    rejection: {
      rejected: true,
      reason: 'malformed_request',
      reasonDetail: `preflight_preferred_agents: ${detail}` as NonEmpty,
      suggestedAlternatives: [],
    },
  };
}

function assemblyDeps(input: PreflightInput): PlanAssemblyDeps {
  return {
    computeDigest: input.computeDigest,
    plannerType: input.plannerType,
    plannerVersion: input.plannerVersion,
    orchestratorActorId: input.orchestratorActorId,
  };
}

/**
 * Run Branch 3 (preferred-agents preflight) end-to-end.
 *
 * Returns a discriminated `PreflightResult` consumed by the planner's
 * tier dispatch. The caller (db-lexicon-planner.ts) translates the
 * result into the contract return type (ExecutionPlan | PlanRejection)
 * + trace stash + (on `reject_with_suggestions`) checkback stash.
 */
export async function runPreflight(input: PreflightInput): Promise<PreflightResult> {
  const { request, context } = input;

  // ── Step 1: every picked agent must be registered ──
  const agentCapabilities = new Map<Uuid, NonEmpty[]>();
  for (const agentId of request.selectedAgentIds) {
    const agent = await context.registry.getById(agentId);
    if (!agent) {
      return malformed(`selectedAgentId '${agentId}' not found in registry`);
    }
    agentCapabilities.set(agentId, [...agent.capabilities]);
  }

  // ── Step 2: what work is asked for ──
  if (request.requiredCapabilities.length > 0) {
    return preflightExplicitCapabilities(input, agentCapabilities);
  }
  if (request.tier === 'normal' && request.prompt) {
    return preflightFromPrompt(input, request);
  }
  return malformed(
    'metadata-tier request with non-empty selectedAgentIds requires non-empty requiredCapabilities in V1'
  );
}

/**
 * The workspace path: a prompt and picked agents. The prompt decides the
 * work (the same decomposition as Branch 4); the picks decide who does it.
 */
async function preflightFromPrompt(
  input: PreflightInput,
  request: NormalPlannerRequest
): Promise<PreflightResult> {
  const { context, tables } = input;
  const resolution = resolveLexical(request.prompt, tables);
  const decomposed = await decomposeLexically(request.prompt, resolution, tables, context, {
    preferredAgentIds: request.selectedAgentIds,
  });

  if (decomposed.kind === 'no_agent') {
    return rejectUnassigned(request, resolution, decomposed);
  }
  if (decomposed.kind !== 'plan') {
    // No intent, an ambiguous intent or a blocked alias: there is no
    // work to hand to the picked agents.
    return { kind: 'unmappable', resolution, decomposed };
  }

  const lexical: PreflightLexicalTrace = {
    resolution,
    candidateIntents: decomposed.candidateIntents,
    selectedIntent: decomposed.selectedIntent,
    candidateTemplates: decomposed.candidateTemplates,
    selectedTemplate: decomposed.selectedTemplate,
  };
  const derivedRequest: NormalPlannerRequest = {
    ...request,
    requiredCapabilities: [...decomposed.requiredCapabilities],
    subTasks: decomposed.subTasks,
    subTaskEdges: decomposed.subTaskEdges,
  };
  const result = await planFromSubTasks(derivedRequest, context, assemblyDeps(input));
  if ('rejected' in result) {
    return { kind: 'reject_from_assembly', rejection: result };
  }
  return {
    kind: 'pass',
    plan: result,
    requiredCapabilities: [...decomposed.requiredCapabilities],
    candidateAgents: decomposed.candidateAgents,
    lexical,
  };
}

/**
 * The picked agents cannot take every node: refuse, and offer the agents
 * that can (Law 4). A node nobody at all can take is named with nothing
 * to offer.
 */
function rejectUnassigned(
  request: NormalPlannerRequest,
  resolution: LexicalResolutionResult,
  decomposed: LexicalDecompositionNoAgent
): PreflightRejectWithSuggestions {
  const recommended: Uuid[] = [];
  const alternatives: Record<string, SuggestedAgent[]> = {};
  for (const node of decomposed.unassignedNodes) {
    const offered = (alternatives[node.capability] ??= []);
    for (const agentId of node.eligibleAgentIds) {
      if (offered.some(suggestion => suggestion.agentId === agentId)) continue;
      offered.push({
        agentId,
        capability: node.capability,
        reason: (node.system === null
          ? `Agent has capability '${node.capability}'`
          : `Agent has capability '${node.capability}' on system '${node.system}'`) as NonEmpty,
      });
    }
    const pick = node.eligibleAgentIds[0];
    if (pick !== undefined && !recommended.includes(pick)) recommended.push(pick);
  }
  // The EXECUTABLE replacement set (AMEND-nexus-planner-db-lexicon-v0-2-1
  // §3.3.3 step 5, §0.6 row 4): a step the picks took that no recommended
  // agent can take keeps the picked agent.
  for (const node of decomposed.assignedNodes) {
    if (recommended.some(agentId => node.eligibleAgentIds.includes(agentId))) continue;
    if (!recommended.includes(node.agentId)) recommended.push(node.agentId);
  }

  const reasonDetail = `preflight_preferred_agents_insufficient: ${decomposed.unassignedNodes
    .map(describeUnassigned)
    .join(
      ', '
    )} uncovered by selectedAgentIds [${request.selectedAgentIds.join(', ')}]` as NonEmpty;

  return {
    kind: 'reject_with_suggestions',
    rejection: {
      rejected: true,
      reason: 'no_capable_agent',
      reasonDetail,
      suggestedAlternatives: Object.values(alternatives).flat(),
    },
    checkback: {
      reason: 'no_capable_agent',
      reasonDetail,
      missingCapabilities: [...decomposed.missingCapabilities],
      rejectedSelectedAgentIds: [...request.selectedAgentIds],
      recommendedSelectedAgentIds: recommended,
      alternativesByCapability: alternatives,
    },
    requiredCapabilities: [...decomposed.requiredCapabilities],
    missingCapabilities: [...decomposed.missingCapabilities],
    candidateAgents: decomposed.candidateAgents,
    lexical: {
      resolution,
      candidateIntents: decomposed.candidateIntents,
      selectedIntent: decomposed.selectedIntent,
      candidateTemplates: decomposed.candidateTemplates,
      selectedTemplate: decomposed.selectedTemplate,
    },
  };
}

/**
 * The API / metadata path: the caller named the capabilities. There is
 * no template to assign, so the legacy single-node-per-agent assembly
 * (`planStandard`) is kept.
 */
async function preflightExplicitCapabilities(
  input: PreflightInput,
  agentCapabilities: ReadonlyMap<Uuid, NonEmpty[]>
): Promise<PreflightResult> {
  const { request, context } = input;
  const requiredCapabilities: NonEmpty[] = [...request.requiredCapabilities];

  // ── Feasibility: every capability covered by a picked agent ──
  const missing: NonEmpty[] = [];
  for (const cap of requiredCapabilities) {
    let covered = false;
    for (const caps of agentCapabilities.values()) {
      if (caps.includes(cap)) {
        covered = true;
        break;
      }
    }
    if (!covered) missing.push(cap);
  }

  // Per-capability candidate-agents map for the trace
  const candidatesByCap = await findCandidatesByCapability(requiredCapabilities, context);
  const candidateAgents: { capability: NonEmpty; agentIds: Uuid[] }[] = [];
  for (const cap of requiredCapabilities) {
    candidateAgents.push({
      capability: cap,
      agentIds: [...(candidatesByCap.get(cap) ?? [])],
    });
  }

  // ── PASS: emit plan with operator's preferred agents ──
  if (missing.length === 0) {
    const result = await planStandard(request, context, assemblyDeps(input));
    if ('rejected' in result) {
      return {
        kind: 'reject_from_assembly',
        rejection: result,
      };
    }
    return {
      kind: 'pass',
      plan: result,
      requiredCapabilities,
      candidateAgents,
    };
  }

  // ── FAIL: rejection with counter-suggestion ──
  const { recommended, alternatives } = buildRecommendedAgents(missing, candidatesByCap);
  // The recommendation is the EXECUTABLE replacement set (AMEND-nexus-
  // planner-db-lexicon-v0-2-1 §3.3.3 step 5, §0.6 row 4): a capability the
  // picks covered and no recommended agent holds keeps the pick that has it.
  for (const cap of requiredCapabilities) {
    if (missing.includes(cap)) continue;
    const holders = candidatesByCap.get(cap) ?? [];
    if (recommended.some(agentId => holders.includes(agentId))) continue;
    const pick = request.selectedAgentIds.find(agentId =>
      (agentCapabilities.get(agentId) ?? []).includes(cap)
    );
    if (pick !== undefined && !recommended.includes(pick)) recommended.push(pick);
  }

  const rejection: PlanRejection = {
    rejected: true,
    reason: 'no_capable_agent',
    reasonDetail:
      `preflight_preferred_agents_insufficient: ${missing.join(', ')} uncovered by selectedAgentIds [${request.selectedAgentIds.join(', ')}]` as NonEmpty,
    // The contract `suggestedAlternatives` is the flat list — flatten
    // alternatives map into one stream. The richer per-capability
    // grouping lives on the RejectionCheckbackPayload below.
    suggestedAlternatives: Object.values(alternatives).flat(),
  };

  const checkback: RejectionCheckbackPayload = {
    reason: 'no_capable_agent',
    reasonDetail: rejection.reasonDetail,
    missingCapabilities: missing,
    rejectedSelectedAgentIds: [...request.selectedAgentIds],
    recommendedSelectedAgentIds: recommended,
    alternativesByCapability: alternatives,
  };

  return {
    kind: 'reject_with_suggestions',
    rejection,
    checkback,
    requiredCapabilities,
    missingCapabilities: missing,
    candidateAgents,
  };
}
