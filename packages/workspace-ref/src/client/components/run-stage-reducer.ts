// packages/workspace-ref/src/client/components/run-stage-reducer.ts
//
// Pure reducer: RunEvent[] (as produced by the SSE bus / replay) → RunStage[]
// for the workspace play-by-play timeline.
//
// SPEC: CLAUDE-CODE-PLAY-BY-PLAY-SPEC.md §"THE RUN LEDGER EVENT SEQUENCE",
// §"Stage Mapping", §"WHAT'S FORBIDDEN" (no fabricated events, no fake data).
//
// The reducer is deterministic and has no side effects. It can be called on
// any prefix of the event stream — pending stages stay 'pending' until their
// first event lands. SSE replay on resubscribe re-delivers prior events, so
// running the reducer over the replayed prefix reconstructs the full timeline.
//
// Event taxonomy authority: packages/contracts/src/interfaces/index.ts
// (RunEventType union — §30 / §6.4 of the engineering spec). New event types
// that fall outside the stage map are buffered onto the closest stage but
// never crash the timeline.
//
// Failure rendering (spec §"Denial Rendering") — HL#4 canonical names:
//   - node_failed with governanceDenied=true   → 'denied' at NVG Wall
//   - node_failed with governanceDenied=false  → 'error'  at NVG Wall
//   - planner_infeasible                       → 'denied' at Planning
//   - dag_step_error                           → 'error'  at Agent Response
//   - compile_not_applicable                   → 'skipped' at Compile
//   - compile_guard_halt                       → 'error'  at Compile
//   - run_closed with closeReason !== 'completed' → 'error' at Run Closed
//
// HL#4 revision (component outline §HL #4, Owner-Ratified 2026-05-23 +
// fix-spec post-consolidation 2026-05-23): the legacy aliases
// `plan_rejected`, `dag_failed`, `compile_skipped`, `run_cancelled` were
// REMOVED from RunEventType. Historical ledger files (pre-2026-05-23) may
// still contain those strings; they flow through the unknown-event
// fallback path in this reducer (no stage match → buffered onto closest
// stage, no crash) rather than being explicit cases. Do NOT add the legacy
// names back to make historical rendering "look nicer" — the fallback is
// the contract.
//
// Layer rule: this file lives in workspace-ref/client and depends on the
// workspace SSE event shape (use-run-events.ts) and the Layer 2 RunEventType
// taxonomy (via string literals). It MUST NOT import from packages/core or
// packages/orch-ref (workspace layer firewall — spec §"WHAT'S FORBIDDEN" #8).

import type { RunEvent } from '../hooks/use-run-events.js';
import { shortId as shortIdOf } from '../short-id.js';

export type StageStatus = 'pending' | 'active' | 'complete' | 'denied' | 'error' | 'skipped';

export type StageId =
  | 'prompt_received'
  | 'planning'
  | 'plan_review'
  | 'delegation'
  | 'nvg_wall'
  | 'agent_response'
  | 'compile'
  | 'final_response'
  | 'run_closed';

export interface RunStage {
  id: StageId;
  label: string;
  status: StageStatus;
  startedAt: string | null;
  completedAt: string | null;
  /** Human-readable summary lines extracted from the event details. */
  detailLines: string[];
  /** Denial / error code for denied|error stages, otherwise null. */
  failureCode: string | null;
  /** Denial / error message for denied|error stages, otherwise null. */
  failureMessage: string | null;
  /** Raw events that landed in this stage, preserved for debug / inspection. */
  events: RunEvent[];
}

export interface RunTimelineState {
  stages: RunStage[];
  /** ISO timestamp of the first event in the run (used as stage-relative t=0). */
  runStartedAt: string | null;
  /** ISO timestamp of run_closed (or last event if no run_closed). */
  runEndedAt: string | null;
  /** True iff a terminal event (run_closed or user_cancelled_run) has landed. */
  closed: boolean;
  /**
   * The run is open and cannot go on until the person decides: a model-tier
   * review is pending, or the planner could not plan the request. By Hard
   * Law 4 such a run is not denied and not closed.
   */
  awaitingUser: boolean;
  /** The person closed the run (Cancel Run). Not a refusal and not an error. */
  cancelledByUser: boolean;
  /** Set when the run terminated abnormally — drives the denial card. */
  failure: {
    stageId: StageId;
    code: string;
    message: string;
    governanceDenied: boolean;
    /**
     * The run stopped at a governed action (the NXS gates or the target
     * system's connector), not at a model call. The card must not then
     * speak of the model wall.
     */
    viaNxs: boolean;
  } | null;
  /**
   * If the last event we know about is a `final_response`, its body is here
   * so the timeline can hand it back to the existing Governed Response card.
   */
  finalResponseBody: string | null;
  /** Final-response artifact id (when present). */
  finalArtifactId: string | null;
  /**
   * CHECKBACK-spec — when a plan_checkback_required event has landed and no
   * matching plan_checkback_resolved has yet, this carries the detail the
   * checkback card needs to render. Null otherwise.
   */
  pendingCheckback: PendingCheckback | null;
  /**
   * AMEND-nexus-planner-db-lexicon-v0-2-1.md §3.7 — when the planner
   * rejected a preferred-agents preflight with usable alternatives, the
   * coordinator emits `plan_checkback_sent` carrying the full
   * `RejectionCheckbackPayload` in detail.checkbackPayload. This field
   * carries the payload so the `PlanCheckbackModal` can render the
   * Accept-Suggestions / Cancel-Run UI. Null on success paths and on
   * the legacy NVG-tier checkback path (which uses `pendingCheckback`
   * above).
   */
  pendingPlannerCheckback: PlannerCheckbackPayload | null;
  /**
   * AMEND-spec-nexus-orch §5 extension — multi-node planner DAG. Populated
   * from `orchestrator_dispatched.detail.selectedAgents[]` + `edges[]` and
   * the per-node lifecycle events. Null until the dispatch event lands;
   * `isMultiNode === false` for legacy single-prompt runs (or when the
   * planner emitted only one node) so the run-display can fall back to
   * the existing single-stage timeline view.
   */
  dag: RunDagState | null;
}

// ─── Multi-node planner DAG (AMEND-spec-nexus-orch §5) ─────────────────────

export type DagNodeStatus =
  | 'pending'
  | 'dispatched'
  | 'completed'
  | 'failed'
  | 'skipped'
  | 'timed_out';

export type DagNodeType =
  | 'nvg_dispatch'
  | 'nxs_dispatch'
  | 'local_control'
  | 'secure_agent_handoff';

export interface RunDagNode {
  nodeId: string;
  /** Multi-node planner sub-task key. Null for legacy single-prompt
   *  nodes (which still flow through the DAG state for uniformity). */
  subTaskKey: string | null;
  taskSummary: string;
  nodeType: DagNodeType;
  agentId: string;
  expectedOutputSlots: string[];
  inputSlotReads: { fromSubTaskKey: string; slotId: string }[];
  planOrderIndex: number;
  status: DagNodeStatus;
  failureReason: string | null;
  governanceDenied: boolean;
  /** From node_completed.completionMetadata (round-trip work). Null when
   *  the node hasn't completed yet, or wasn't an nvg dispatch. The
   *  toolTurnCount / toolCallsPerTurn / capReached fields are vestigial
   *  after F4.20 — they used to describe the retired multi-turn dispatch
   *  loop; the round-trip is now single-turn and these stay null/false.
   *  unsolicitedToolCallNames carries the F4.20 detection result: the
   *  list of tool names the model returned but NVG treated as text. */
  toolTurnCount: number | null;
  toolCallsPerTurn: number[] | null;
  capReached: boolean;
  unsolicitedToolCallNames: string[] | null;
  /** Most recent mailbox slot the node wrote (from partial_result events). */
  writtenSlots: string[];
  dispatchedAt: string | null;
  completedAt: string | null;
  /**
   * The approval channel this governed-action step is waiting on at Gate 05
   * (AMEND approval-ux §3.4); null when it is not waiting. Gate 05's record
   * names no step, so it is the one governed-action step dispatched and not
   * finished when the approval was asked for.
   */
  awaitingApprovalOn: string | null;
}

export interface RunDagEdge {
  edgeId: string;
  sourceNodeId: string;
  targetNodeId: string;
  edgeType: 'data_dependency' | 'conditional' | 'sequential';
  outputSlotRef: string | null;
}

export interface RunDagState {
  nodes: RunDagNode[];
  edges: RunDagEdge[];
  /** True when the planner emitted multiple nodes OR any node carries a
   *  subTaskKey. Drives the dashboard's switch between single-stage and
   *  per-node DAG rendering. */
  isMultiNode: boolean;
}

export interface PendingCheckback {
  primaryTier: string | null;
  primaryHealthy: boolean;
  fallbackTier: string | null;
  fallbackHealthy: boolean;
  alternativeTier: string | null;
  alternativeEndpoint: { endpointId: string; modelName: string; tier: string } | null;
  message: string;
  denialReason: string | null;
}

// ─── PlannerCheckbackPayload — planner-level preflight rejection ───
// AMEND-nexus-planner-db-lexicon-v0-2-1.md §3.7.
// Mirrors the RejectionCheckbackPayload contract type in
// @nexus/contracts; declared locally here so workspace-ref's client
// code doesn't import from server-only contract types. Wire-level
// match is enforced by tests.

export interface PlannerCheckbackSuggestedAgent {
  agentId: string;
  capability: string;
  reason: string;
}

export interface PlannerCheckbackPayload {
  reason: string;
  reasonDetail: string;
  missingCapabilities: string[];
  rejectedSelectedAgentIds: string[];
  recommendedSelectedAgentIds: string[];
  alternativesByCapability: Record<string, PlannerCheckbackSuggestedAgent[]>;
}

// ─── Stage definitions — strict event → stage map ──────────────────────────
// Each event type belongs to exactly one stage. Unknown types fall into
// `unknownStageEvents` (returned as-is on the closest stage they share a
// prefix with) so the timeline never crashes on a new event type.

interface StageDef {
  id: StageId;
  label: string;
  /** Event types whose presence triggers / belongs to this stage. */
  events: ReadonlySet<string>;
}

const STAGE_DEFS: ReadonlyArray<StageDef> = [
  {
    id: 'prompt_received',
    label: 'Prompt received',
    events: new Set(['run_opened']),
  },
  {
    id: 'planning',
    label: 'Planning execution',
    events: new Set([
      'plan_created',
      'plan_checkback_sent',
      'plan_confirmed',
      'planner_infeasible', // HL#4 canonical (legacy `plan_rejected` removed 2026-05-23)
      // The planner's own record of the branch it took, and its note to
      // the admins that the words matched no action. Both are planning.
      'planner_plan_trace',
      'unmapped_prompt',
    ]),
  },
  {
    id: 'plan_review',
    label: 'Plan Review Required',
    // Stage stays 'pending' (and visually skipped) when no checkback fires.
    // Becomes 'active' on plan_checkback_required and resolves on
    // plan_checkback_resolved (decision: allow|deny).
    events: new Set(['plan_checkback_required', 'plan_checkback_resolved']),
  },
  {
    id: 'delegation',
    label: 'Delegation issued',
    events: new Set(['orchestrator_dispatched', 'delegation_issued']),
  },
  {
    id: 'nvg_wall',
    label: 'NVG Wall — Model invocation',
    // `nxs_action` is the action gates' own record of a governed action
    // node; a model node writes none. See `nodeStageLabel`.
    events: new Set([
      'node_dispatched',
      'node_failed',
      'node_timed_out',
      'node_skipped',
      'nxs_action',
      // Gate 05 asked a person; the action is decided by an approver.
      'gate_05_require_approval',
    ]),
  },
  {
    id: 'agent_response',
    label: 'Agent response received',
    events: new Set([
      'partial_result',
      'node_completed',
      'dag_completed',
      'dag_step_error', // HL#4 canonical (legacy `dag_failed` removed 2026-05-23)
      'dag_partial_complete',
    ]),
  },
  {
    id: 'compile',
    label: 'Compiling governed response',
    events: new Set([
      'compile_triggered',
      'compile_started',
      'compile_mode_selected',
      'compile_template_loaded',
      'compile_slot_matched',
      'compile_slot_missing',
      'compile_guard_fired',
      'compile_guard_halt',
      'compile_assembly_complete',
      'compile_not_applicable', // HL#4 canonical (legacy `compile_skipped` removed 2026-05-23)
    ]),
  },
  {
    id: 'final_response',
    label: 'Governed Response',
    events: new Set(['final_response']),
  },
  {
    id: 'run_closed',
    label: 'Run closed',
    // `user_cancelled_run` is the HL#4 canonical user-cancel terminal event;
    // it pairs with `run_closed` in the same lifecycle position so it lives
    // on this stage. (Legacy `run_cancelled` alias removed 2026-05-23 —
    // historical replays fall through the unknown-event fallback.)
    events: new Set(['run_closed', 'user_cancelled_run']),
  },
];

// ─── Helpers ───────────────────────────────────────────────────────────────

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

function shortId(value: unknown): string {
  const s = str(value);
  return s ? shortIdOf(s) : '';
}

/** Split a "<code>: <message>" failureReason into its parts. */
function splitFailure(reason: string | null): { code: string; message: string } {
  if (!reason) return { code: 'unknown', message: '' };
  const idx = reason.indexOf(':');
  if (idx < 0) return { code: reason.trim(), message: '' };
  return {
    code: reason.slice(0, idx).trim(),
    message: reason.slice(idx + 1).trim(),
  };
}

function bucketEvents(events: RunEvent[]): Map<StageId, RunEvent[]> {
  const buckets = new Map<StageId, RunEvent[]>();
  for (const def of STAGE_DEFS) buckets.set(def.id, []);

  // The stage the most recent known event landed on. An event the page
  // does not know rides there, so it can never open a later stage.
  let lastTouched: StageId = 'prompt_received';
  for (const ev of events) {
    let placed = false;
    for (const def of STAGE_DEFS) {
      if (def.events.has(ev.type)) {
        buckets.get(def.id)!.push(ev);
        lastTouched = def.id;
        placed = true;
        break;
      }
    }
    if (!placed) {
      // Unknown event type — preserve under the closest known prefix so it
      // surfaces somewhere in the timeline rather than vanishing. The rule:
      // anything that starts with `compile_` rides Stage 6; anything starting
      // with `node_`/`dag_` rides Stage 4 or 5; otherwise it goes onto the
      // last-touched stage (best-effort visibility, never crash).
      // Spec §"WHAT'S FORBIDDEN" #2: log unknown types, do not crash.
      // eslint-disable-next-line no-console
      console.warn('[run-timeline] unknown event type — surfacing on last stage:', ev.type);
      const fallback: StageId = ev.type.startsWith('compile_')
        ? 'compile'
        : ev.type.startsWith('dag_')
          ? 'agent_response'
          : ev.type.startsWith('node_')
            ? 'nvg_wall'
            : lastTouched;
      buckets.get(fallback)!.push(ev);
    }
  }
  return buckets;
}

// ─── Per-stage detail extraction ───────────────────────────────────────────
// Each branch reads ONLY the keys the producer actually writes (verified
// against runs/infra.run-ledger.jsonl). Missing keys fall back to dashes —
// never invent data (spec §"WHAT'S FORBIDDEN" #1, #6).

function describePrompt(events: RunEvent[]): string[] {
  const opened = events.find(e => e.type === 'run_opened');
  if (!opened?.detail) return [];
  const lines: string[] = [];
  const agentIds = opened.detail['selectedAgentIds'];
  if (Array.isArray(agentIds) && agentIds.length > 0) {
    lines.push(
      `Agent: ${shortId(agentIds[0])}${agentIds.length > 1 ? ` (+${agentIds.length - 1})` : ''}`
    );
  }
  const principalId = str(opened.detail['principalId']);
  if (principalId) lines.push(`Principal: ${shortId(principalId)}`);
  return lines;
}

function describePlanning(events: RunEvent[]): string[] {
  const created = events.find(e => e.type === 'plan_created');
  const lines: string[] = [];
  if (created?.detail) {
    const nodeCount = num(created.detail['nodeCount']);
    const planId = str(created.detail['planId']);
    if (planId) lines.push(`Plan: ${shortId(planId)}`);
    if (nodeCount !== null) lines.push(`Nodes: ${nodeCount}`);
  }
  return lines;
}

function describePlanReview(events: RunEvent[]): string[] {
  const required = events.find(e => e.type === 'plan_checkback_required');
  const resolved = events.find(e => e.type === 'plan_checkback_resolved');
  const lines: string[] = [];
  if (required?.detail) {
    const primary = str(required.detail['primaryTier']);
    const alt = str(required.detail['alternativeTier']);
    if (primary) lines.push(`Selected: ${primary}`);
    if (alt) lines.push(`Alternative: ${alt}`);
  }
  if (resolved?.detail) {
    const decision = str(resolved.detail['decision']);
    if (decision) lines.push(`Decision: ${decision}`);
    const reason = str(resolved.detail['reason']);
    if (reason) lines.push(`Reason: ${reason}`);
  }
  return lines;
}

function extractPendingPlannerCheckback(events: RunEvent[]): PlannerCheckbackPayload | null {
  // AMEND-nexus-planner-db-lexicon-v0-2-1.md §3.7.
  //
  // The "pending" planner checkback is the most recent
  // `plan_checkback_sent` event whose detail carries the planner-shape
  // payload (distinguishable from the legacy NVG-tier `plan_checkback_sent`
  // by the presence of `checkbackPayload`). Cleared by the next
  // `plan_created` (operator accepted suggestions → new run took over),
  // `run_closed`, or `user_cancelled_run` — the HL#4 canonical clearing
  // events. The legacy `run_cancelled` alias was removed from RunEventType
  // 2026-05-23; historical ledgers carrying it pair with `run_closed`
  // (which IS in the clearing set), so playback ends with the modal cleared.
  let lastPlannerCheckback: RunEvent | null = null;
  for (const ev of events) {
    if (
      ev.type === 'plan_checkback_sent' &&
      ev.detail &&
      ev.detail['checkbackPayload'] !== undefined
    ) {
      lastPlannerCheckback = ev;
    } else if (
      ev.type === 'plan_created' ||
      ev.type === 'run_closed' ||
      ev.type === 'user_cancelled_run'
    ) {
      lastPlannerCheckback = null;
    }
  }
  if (!lastPlannerCheckback || !lastPlannerCheckback.detail) return null;
  const payload = lastPlannerCheckback.detail['checkbackPayload'] as Record<string, unknown>;
  if (!payload || typeof payload !== 'object') return null;
  return {
    reason: String(payload['reason'] ?? ''),
    reasonDetail: String(payload['reasonDetail'] ?? ''),
    missingCapabilities: Array.isArray(payload['missingCapabilities'])
      ? (payload['missingCapabilities'] as string[]).filter(s => typeof s === 'string')
      : [],
    rejectedSelectedAgentIds: Array.isArray(payload['rejectedSelectedAgentIds'])
      ? (payload['rejectedSelectedAgentIds'] as string[]).filter(s => typeof s === 'string')
      : [],
    recommendedSelectedAgentIds: Array.isArray(payload['recommendedSelectedAgentIds'])
      ? (payload['recommendedSelectedAgentIds'] as string[]).filter(s => typeof s === 'string')
      : [],
    alternativesByCapability:
      typeof payload['alternativesByCapability'] === 'object' &&
      payload['alternativesByCapability'] !== null
        ? (payload['alternativesByCapability'] as Record<string, PlannerCheckbackSuggestedAgent[]>)
        : {},
  };
}

function extractPendingCheckback(events: RunEvent[]): PendingCheckback | null {
  // The "pending" checkback is the most recent plan_checkback_required that
  // does NOT have a corresponding plan_checkback_resolved after it. Multiple
  // checkbacks per run are not expected today, but the resolver-after-marker
  // logic is correct for any sequence.
  let lastRequired: RunEvent | null = null;
  for (const ev of events) {
    if (ev.type === 'plan_checkback_required') lastRequired = ev;
    else if (ev.type === 'plan_checkback_resolved') lastRequired = null;
  }
  if (!lastRequired || !lastRequired.detail) return null;
  const detail = lastRequired.detail;
  // The same event type carries two different requests. The model-tier
  // review (written after a plan exists) names tiers. The planner's
  // "cannot plan this" signal names a reason and no tier; the planner
  // cards answer that one, so it is not a tier review.
  if (!('primaryTier' in detail) && !('alternativeTier' in detail)) return null;
  const altEp = detail['alternativeEndpoint'] as
    | { endpointId?: unknown; modelName?: unknown; tier?: unknown }
    | null
    | undefined;
  return {
    primaryTier: str(detail['primaryTier']),
    primaryHealthy: detail['primaryHealthy'] === true,
    fallbackTier: str(detail['fallbackTier']),
    fallbackHealthy: detail['fallbackHealthy'] === true,
    alternativeTier: str(detail['alternativeTier']),
    alternativeEndpoint:
      altEp && typeof altEp === 'object'
        ? {
            endpointId: str(altEp.endpointId) ?? '',
            modelName: str(altEp.modelName) ?? '',
            tier: str(altEp.tier) ?? '',
          }
        : null,
    message: str(detail['message']) ?? 'Plan review required.',
    denialReason: str(detail['denialReason']),
  };
}

function describeDelegation(events: RunEvent[]): string[] {
  const dispatched = events.find(e => e.type === 'orchestrator_dispatched');
  const issued = events.find(e => e.type === 'delegation_issued');
  const lines: string[] = [];
  if (dispatched?.detail) {
    const agents = dispatched.detail['selectedAgents'];
    if (Array.isArray(agents) && agents.length > 0) {
      const a0 = agents[0] as Record<string, unknown> | undefined;
      const agentId = str(a0?.['agentId']);
      const slots = a0?.['expectedOutputSlots'];
      if (agentId) lines.push(`Agent: ${shortId(agentId)}`);
      if (Array.isArray(slots) && slots.length > 0) {
        lines.push(`Slots: [${slots.map(s => str(s) ?? '?').join(', ')}]`);
      }
    }
  }
  if (issued?.detail) {
    const delegationId = str(issued.detail['delegationId']);
    if (delegationId) lines.push(`Delegation: ${shortId(delegationId)}`);
  }
  return lines;
}

/**
 * CLAUDE-CODE-MODEL-PREFERENCE-TRANSPARENCY §4 — extract preference-vs-actual
 * model selection from `node_completed.completionMetadata`. Returns `null`
 * when no preference was supplied or the preference was honored — only the
 * substituted case produces detail. The metadata is written by
 * makeDispatchToGovernance (scripts/nexus-main.ts §5) and is on the wire
 * already; this reader is the UI surface for the operator.
 */
function describePreferenceSubstitution(completed: RunEvent | undefined, prefix: string): string[] {
  if (!completed?.detail) return [];
  const meta = completed.detail['completionMetadata'];
  if (!meta || typeof meta !== 'object') return [];
  const m = meta as Record<string, unknown>;
  if (m['preferenceHonored'] !== false) return [];
  const lines: string[] = [];
  const preferred = str(m['preferredEndpointId']);
  const actual = str(m['actualEndpointId']);
  const reason = str(m['switchReason']);
  if (prefix === 'nvg_wall') {
    if (preferred) lines.push(`Preferred: ${preferred}`);
    if (actual) lines.push(`Actual: ${actual}`);
    if (reason) lines.push(`Reason: ${reason.replace(/_/g, ' ')}`);
  } else {
    // agent_response stage: shorter signal, the NVG wall has the full breakdown.
    if (actual) lines.push(`⚠ Model substituted: ${actual}`);
  }
  return lines;
}

function describeNvg(
  events: RunEvent[],
  partial: RunEvent | undefined,
  completed: RunEvent | undefined
): string[] {
  const dispatched = events.find(e => e.type === 'node_dispatched');
  const lines: string[] = [];
  if (dispatched?.detail) {
    const agentId = str(dispatched.detail['agentId']);
    if (agentId) lines.push(`Agent: ${shortId(agentId)}`);
  }
  if (partial?.detail) {
    const classes = partial.detail['resultClassifications'];
    if (Array.isArray(classes) && classes.length > 0) {
      lines.push(`Classification: ${classes.map(c => str(c) ?? '?').join(', ')}`);
    }
    const responseSize = num(partial.detail['responseSize']);
    if (responseSize !== null) lines.push(`Response: ${responseSize} bytes`);
  }
  // Preference substitution surfaces under the green check — Option A.
  lines.push(...describePreferenceSubstitution(completed, 'nvg_wall'));
  return lines;
}

function describeAgentResponse(events: RunEvent[]): string[] {
  const partial = events.find(e => e.type === 'partial_result');
  const dag = events.find(e => e.type === 'dag_completed');
  const completed = events.find(e => e.type === 'node_completed');
  const lines: string[] = [];
  if (partial?.detail) {
    const mailboxItemId = str(partial.detail['mailboxItemId']);
    const slotId = str(partial.detail['slotId']);
    if (slotId) lines.push(`Slot: ${slotId}`);
    if (mailboxItemId) lines.push(`Mailbox: ${shortId(mailboxItemId)}`);
  }
  if (dag?.detail) {
    const completed = num(dag.detail['completedCount']);
    if (completed !== null) lines.push(`Nodes completed: ${completed}`);
  }
  lines.push(...describePreferenceSubstitution(completed, 'agent_response'));
  return lines;
}

function describeCompile(events: RunEvent[]): string[] {
  const modeSel = events.find(e => e.type === 'compile_mode_selected');
  const template = events.find(e => e.type === 'compile_template_loaded');
  const assembly = events.find(e => e.type === 'compile_assembly_complete');
  const skipped = events.find(e => e.type === 'compile_not_applicable');
  const lines: string[] = [];
  if (skipped?.detail) {
    const reason = str(skipped.detail['reason']);
    if (reason) lines.push(`Skipped: ${reason}`);
    return lines;
  }
  if (modeSel?.detail) {
    const mode = str(modeSel.detail['compileMode']);
    if (mode) lines.push(`Mode: ${mode}`);
  }
  if (template?.detail) {
    const tplId = str(template.detail['templateId']);
    if (tplId) lines.push(`Template: ${shortId(tplId)}`);
  }
  if (assembly?.detail) {
    const format = str(assembly.detail['format']);
    if (format) lines.push(`Format: ${format}`);
  }
  return lines;
}

/**
 * The outcome of a run whose final_response event carries no response
 * (no artifact, no body, and an outcome other than completed); null when
 * a response exists.
 */
function noResponseOutcome(events: RunEvent[]): string | null {
  const final = events.find(e => e.type === 'final_response');
  if (!final?.detail) return null;
  if (str(final.detail['artifactId']) || str(final.detail['body'])) return null;
  const outcome = str(final.detail['outcome']);
  return outcome && outcome !== 'completed' ? outcome : null;
}

/** The final outcome of a governed action that did not execute; null if none. */
function nxsStoppedOutcome(events: RunEvent[]): string | null {
  for (const e of events) {
    if (e.type !== 'nxs_action') continue;
    const outcome = str(e.detail?.['finalOutcome']);
    if (outcome && (outcome.startsWith('denied_') || outcome.startsWith('error'))) return outcome;
  }
  return null;
}

const MODEL_STAGE_LABEL = 'NVG Wall — Model invocation';
const ACTION_STAGE_LABEL = 'NXS gates — Governed action';

/**
 * The node-execution step is named for what ran. A governed action goes
 * through the NXS gates and writes `nxs_action`; a model call goes through
 * the NVG wall and writes none.
 */
function nodeStageLabel(own: RunEvent[]): string {
  // An action waiting at Gate 05 is a governed action before it has an
  // nxs_action record.
  const actions = Math.max(
    own.filter(e => e.type === 'nxs_action').length,
    own.filter(e => e.type === 'gate_05_require_approval').length
  );
  if (actions === 0) return MODEL_STAGE_LABEL;
  const nodes = own.filter(e => e.type === 'node_dispatched').length;
  return actions >= nodes ? ACTION_STAGE_LABEL : 'NXS gates and NVG Wall — Actions and model calls';
}

function describeFinalResponse(events: RunEvent[]): {
  lines: string[];
  body: string | null;
  artifactId: string | null;
} {
  const final = events.find(e => e.type === 'final_response');
  if (!final?.detail) return { lines: [], body: null, artifactId: null };
  const none = noResponseOutcome(events);
  if (none !== null) {
    return { lines: [`No governed response: ${none}`], body: null, artifactId: null };
  }
  const lines: string[] = [];
  const artifactId = str(final.detail['artifactId']);
  if (artifactId) lines.push(`Artifact: ${shortId(artifactId)}`);
  const compileMode = str(final.detail['compileMode']);
  if (compileMode) lines.push(`Mode: ${compileMode}`);
  return {
    lines,
    body: str(final.detail['body']),
    artifactId,
  };
}

/** The person closed the run: `user_cancelled_run`, or a close that says so. */
function isUserCancel(closingEvents: RunEvent[]): boolean {
  return closingEvents.some(
    e =>
      e.type === 'user_cancelled_run' ||
      (e.type === 'run_closed' && str(e.detail?.['closeReason']) === 'user_cancelled')
  );
}

function describeRunClosed(
  closedEvent: RunEvent | undefined,
  cancelledByUser: boolean
): {
  lines: string[];
  status: StageStatus;
  failureCode: string | null;
  failureMessage: string | null;
} {
  if (!closedEvent?.detail) {
    return { lines: [], status: 'pending', failureCode: null, failureMessage: null };
  }
  if (cancelledByUser) {
    // The run closed because the person closed it. That is the run ending
    // as asked, not a failure of the run.
    return {
      lines: ['Cancelled by you'],
      status: 'complete',
      failureCode: null,
      failureMessage: null,
    };
  }
  const closeReason = str(closedEvent.detail['closeReason']);
  const closeReasonDetail = str(closedEvent.detail['closeReasonDetail']);
  const reason = str(closedEvent.detail['reason']);
  const error = str(closedEvent.detail['error']);
  const isSuccess = closeReason === 'completed' || closeReason === 'success';
  const lines: string[] = [];
  // HOLE-LIFECYCLE-001: the canonical machine value lives in `closeReason`
  // (always one of the small canonical-machine set after the workspace
  // refactor). The human-readable diagnostic, when present, lives in
  // `closeReasonDetail`. Show the detail first when both are present so
  // the user sees "Attachment X not found" instead of "Reason: error".
  if (closeReasonDetail) lines.push(`Reason: ${closeReasonDetail}`);
  else if (closeReason) lines.push(`Reason: ${closeReason}`);
  else if (reason) lines.push(`Reason: ${reason}`);
  if (error) lines.push(error);
  if (isSuccess) {
    return { lines, status: 'complete', failureCode: null, failureMessage: null };
  }
  // Non-success closure → error stage. The CODE is the canonical machine
  // closeReason (or its legacy fallback); the MESSAGE prefers the human
  // detail when present.
  const code = closeReason ?? reason ?? 'error';
  const message = error ?? closeReasonDetail ?? reason ?? closeReason ?? '';
  return {
    lines,
    status: 'error',
    failureCode: code,
    failureMessage: message,
  };
}

// ─── Status determination ──────────────────────────────────────────────────

interface StageStatusContext {
  /** Stage events for this stage. */
  own: RunEvent[];
  /** Whether any later stage has at least one event. */
  hasLaterEvents: boolean;
  /** Whether any later stage other than the closing one has an event. */
  hasLaterWorkEvents: boolean;
  /** Whether run_closed has landed. */
  runClosed: boolean;
  /** Whether the run failed somewhere (anywhere in the timeline). */
  runFailed: boolean;
}

function statusForStage(stageId: StageId, ctx: StageStatusContext): StageStatus {
  const { own, hasLaterEvents, runClosed, runFailed } = ctx;

  // Stage-specific failure detection comes first — failure events are
  // unambiguous and must override the implicit-completion logic below.
  switch (stageId) {
    case 'planning': {
      if (own.some(e => e.type === 'planner_infeasible')) return 'denied';
      break;
    }
    case 'plan_review': {
      const resolved = own.find(e => e.type === 'plan_checkback_resolved');
      if (resolved) {
        const decision = str(resolved.detail?.['decision']);
        if (decision === 'allow') return 'complete';
        if (decision === 'deny') return 'denied';
      }
      // plan_checkback_required without a resolution = active (waiting on
      // user), until the run closes without one (the person cancelled).
      if (own.some(e => e.type === 'plan_checkback_required')) {
        return runClosed ? 'skipped' : 'active';
      }
      break;
    }
    case 'nvg_wall': {
      const failed = own.find(e => e.type === 'node_failed');
      if (failed) {
        const governanceDenied =
          (failed.detail?.['governanceDenied'] as boolean | undefined) === true;
        return governanceDenied ? 'denied' : 'error';
      }
      if (own.some(e => e.type === 'node_timed_out')) return 'error';
      // An action the gates refused or the connector failed, with no node
      // event to say so (an action run outside a plan).
      const stopped = nxsStoppedOutcome(own);
      if (stopped) return stopped.startsWith('denied_') ? 'denied' : 'error';
      if (own.some(e => e.type === 'node_skipped')) return 'skipped';
      break;
    }
    case 'agent_response': {
      if (own.some(e => e.type === 'dag_step_error')) return 'error';
      break;
    }
    case 'compile': {
      if (own.some(e => e.type === 'compile_guard_halt')) return 'error';
      if (own.some(e => e.type === 'compile_not_applicable')) return 'skipped';
      break;
    }
    case 'final_response': {
      // A final_response event that carries no response (the run had
      // nothing to compile) is not a governed response.
      if (own.length > 0 && noResponseOutcome(own) !== null) return 'skipped';
      break;
    }
    default:
      break;
  }

  // plan_review is opt-in: if no own events ever land for it, the stage is
  // 'skipped' (the orchestrator auto-approved without asking). Don't promote
  // it to 'complete' just because later stages have events.
  if (stageId === 'plan_review' && own.length === 0) {
    return hasLaterEvents ? 'skipped' : runClosed ? 'skipped' : 'pending';
  }

  // Implicit completion: a stage that began, with a later stage having
  // events, was passed through cleanly (the orchestrator only advances on
  // success). A stage with no events of its own never ran, so it is never
  // ticked: it was skipped if later work happened, otherwise not reached.
  if (hasLaterEvents && own.length > 0) return 'complete';
  if (ctx.hasLaterWorkEvents) return 'skipped';

  // Stage-specific completion markers when no later stage has fired yet.
  if (own.length > 0) {
    switch (stageId) {
      case 'prompt_received':
        return 'complete'; // run_opened is a one-shot stage marker
      case 'planning':
        if (own.some(e => e.type === 'plan_confirmed')) return 'complete';
        return 'active';
      case 'delegation':
        if (own.some(e => e.type === 'delegation_issued')) return 'complete';
        return 'active';
      case 'nvg_wall':
        // node_dispatched fired but no terminal event yet → in-flight
        return 'active';
      case 'agent_response':
        if (own.some(e => e.type === 'dag_completed')) return 'complete';
        if (own.some(e => e.type === 'dag_partial_complete')) return 'complete';
        return 'active';
      case 'compile':
        if (own.some(e => e.type === 'compile_assembly_complete')) return 'complete';
        return 'active';
      case 'final_response':
        return 'complete';
      case 'run_closed':
        // Decided by describeRunClosed elsewhere; placeholder here.
        return 'complete';
    }
  }

  // No events for this stage. If the run failed earlier OR closed without
  // reaching here, this stage is 'pending' visually (gray). When the run
  // closed cleanly without us, treat as 'skipped' (e.g. compile_not_applicable
  // path can leave compile/final_response empty).
  if (runClosed && runFailed) return 'pending';
  if (runClosed) return 'skipped';
  return 'pending';
}

// ─── DAG state extraction (multi-node planner) ────────────────────────────
// Walks the run-ledger events ONCE and produces the per-node DAG state
// the dashboard renders. Defensive against missing fields — the new
// `orchestrator_dispatched` extensions (subTaskKey, inputSlotReads, edges)
// are absent on legacy single-prompt runs and on events written by older
// orchestrator versions; we treat their absence as "single-node legacy
// shape" rather than crashing.

function extractDagState(events: RunEvent[]): RunDagState | null {
  const dispatched = events.find(e => e.type === 'orchestrator_dispatched');
  if (!dispatched?.detail) return null;

  const selectedAgents = dispatched.detail['selectedAgents'];
  if (!Array.isArray(selectedAgents)) return null;

  const nodes: RunDagNode[] = [];
  for (const a of selectedAgents) {
    if (a === null || typeof a !== 'object') continue;
    const rec = a as Record<string, unknown>;
    const taskId = str(rec['taskId']);
    if (taskId === null) continue;
    const slots = Array.isArray(rec['expectedOutputSlots'])
      ? (rec['expectedOutputSlots'] as unknown[]).map(s => str(s) ?? '').filter(s => s.length > 0)
      : [];
    const inputSlotReadsRaw = rec['inputSlotReads'];
    const inputSlotReads: RunDagNode['inputSlotReads'] = Array.isArray(inputSlotReadsRaw)
      ? (inputSlotReadsRaw as unknown[])
          .map(r => {
            if (r === null || typeof r !== 'object') return null;
            const rr = r as Record<string, unknown>;
            const fromKey = str(rr['fromSubTaskKey']);
            const slotId = str(rr['slotId']);
            if (fromKey === null || slotId === null) return null;
            return { fromSubTaskKey: fromKey, slotId };
          })
          .filter((x): x is RunDagNode['inputSlotReads'][number] => x !== null)
      : [];
    nodes.push({
      nodeId: taskId,
      subTaskKey: str(rec['subTaskKey']),
      taskSummary: str(rec['taskSummary']) ?? '(no summary)',
      nodeType: (str(rec['nodeType']) as DagNodeType) ?? 'nvg_dispatch',
      agentId: str(rec['agentId']) ?? '',
      expectedOutputSlots: slots,
      inputSlotReads,
      planOrderIndex: num(rec['planOrderIndex']) ?? 0,
      status: 'pending',
      failureReason: null,
      governanceDenied: false,
      toolTurnCount: null,
      toolCallsPerTurn: null,
      capReached: false,
      unsolicitedToolCallNames: null,
      writtenSlots: [],
      dispatchedAt: null,
      completedAt: null,
      awaitingApprovalOn: null,
    });
  }

  // Edges. Absent for legacy plans; the dashboard handles an empty array.
  const edges: RunDagEdge[] = [];
  const edgesRaw = dispatched.detail['edges'];
  if (Array.isArray(edgesRaw)) {
    for (const e of edgesRaw) {
      if (e === null || typeof e !== 'object') continue;
      const er = e as Record<string, unknown>;
      const edgeId = str(er['edgeId']);
      const sourceNodeId = str(er['sourceNodeId']);
      const targetNodeId = str(er['targetNodeId']);
      const edgeType = str(er['edgeType']);
      if (edgeId === null || sourceNodeId === null || targetNodeId === null || edgeType === null) {
        continue;
      }
      edges.push({
        edgeId,
        sourceNodeId,
        targetNodeId,
        edgeType: edgeType as RunDagEdge['edgeType'],
        outputSlotRef: str(er['outputSlotRef']),
      });
    }
  }

  // ── Walk per-node lifecycle events to update each node's status. ──
  // Order: latest event for a given (nodeId, eventType) wins. This
  // matches replay semantics — the most recent event reflects current
  // state.
  const nodesByNodeId = new Map<string, RunDagNode>();
  for (const n of nodes) nodesByNodeId.set(n.nodeId, n);

  for (const ev of events) {
    if (ev.type === 'gate_05_require_approval') {
      const asking = nodes.filter(n => n.nodeType === 'nxs_dispatch' && n.status === 'dispatched');
      const channel = str(ev.detail?.['channelId']);
      if (asking.length === 1 && channel !== null) asking[0]!.awaitingApprovalOn = channel;
      continue;
    }
    if (
      ev.type !== 'node_dispatched' &&
      ev.type !== 'node_completed' &&
      ev.type !== 'node_failed' &&
      ev.type !== 'node_skipped' &&
      ev.type !== 'node_timed_out' &&
      ev.type !== 'partial_result'
    ) {
      continue;
    }
    const detail = ev.detail ?? {};
    const nodeId = ev.type === 'partial_result' ? str(detail['taskId']) : str(detail['nodeId']);
    if (nodeId === null) continue;
    const n = nodesByNodeId.get(nodeId);
    if (!n) continue;

    const ts = ev.timestamp ?? null;
    if (ev.type === 'node_dispatched') {
      n.status = 'dispatched';
      n.dispatchedAt = ts;
    } else if (ev.type === 'node_completed') {
      n.status = 'completed';
      n.awaitingApprovalOn = null;
      n.completedAt = ts;
      const meta = detail['completionMetadata'];
      if (meta !== null && meta !== undefined && typeof meta === 'object') {
        const m = meta as Record<string, unknown>;
        const turns = m['toolTurnCount'];
        if (typeof turns === 'number') n.toolTurnCount = turns;
        const perTurn = m['toolCallsPerTurn'];
        if (Array.isArray(perTurn)) {
          n.toolCallsPerTurn = perTurn
            .map(v => (typeof v === 'number' ? v : null))
            .filter((v): v is number => v !== null);
        }
        if (m['capReached'] === true) n.capReached = true;
        // F4.20 — unsolicited model tool-call detection. Populated when
        // NVG return-precheck found `tool_calls` in the model response;
        // the payload was treated as text per Spec F4.20 §4.1.
        const unsolicited = m['unsolicitedToolCallNames'];
        if (Array.isArray(unsolicited) && unsolicited.length > 0) {
          n.unsolicitedToolCallNames = unsolicited.filter(
            (v): v is string => typeof v === 'string'
          );
        }
      }
    } else if (ev.type === 'node_failed') {
      n.status = 'failed';
      n.awaitingApprovalOn = null;
      n.completedAt = ts;
      n.failureReason = str(detail['failureReason']);
      if (detail['governanceDenied'] === true) n.governanceDenied = true;
    } else if (ev.type === 'node_skipped') {
      n.status = 'skipped';
      n.awaitingApprovalOn = null;
      n.completedAt = ts;
      n.failureReason = str(detail['reason']) ?? str(detail['failureReason']);
    } else if (ev.type === 'node_timed_out') {
      n.status = 'timed_out';
      n.awaitingApprovalOn = null;
      n.completedAt = ts;
    } else if (ev.type === 'partial_result') {
      const slotId = str(detail['slotId']);
      if (slotId !== null && !n.writtenSlots.includes(slotId)) {
        n.writtenSlots.push(slotId);
      }
    }
  }

  // Sort by planOrderIndex for deterministic rendering.
  nodes.sort((a, b) => a.planOrderIndex - b.planOrderIndex);

  // Multi-node detection: more than one node OR any node has subTaskKey
  // (a single-sub-task multi-node plan is still "multi-node" semantically —
  // it carries inputSlotReads, kind discrimination, etc.).
  const isMultiNode = nodes.length > 1 || nodes.some(n => n.subTaskKey !== null);

  return { nodes, edges, isMultiNode };
}

// ─── Public entrypoint ─────────────────────────────────────────────────────

export function computeRunTimeline(events: RunEvent[]): RunTimelineState {
  const buckets = bucketEvents(events);

  // Detect run-closed early so per-stage status can take it into account.
  const closedEvents = buckets.get('run_closed') ?? [];
  const closedEvent = closedEvents[closedEvents.length - 1];
  const runClosed = closedEvent !== undefined;
  const cancelledByUser = isUserCancel(closedEvents);

  // Determine whether the run failed anywhere — used to greyscale unreached
  // stages instead of marking them 'skipped'.
  const failureSignals = (() => {
    if (closedEvent) {
      const closeReason = str(closedEvent.detail?.['closeReason']);
      const reason = str(closedEvent.detail?.['reason']);
      if (closeReason && closeReason !== 'completed' && closeReason !== 'success') return true;
      if (!closeReason && reason && reason !== 'completed' && reason !== 'success') return true;
    }
    if ((buckets.get('planning') ?? []).some(e => e.type === 'planner_infeasible')) return true;
    // Plan-review denial = user clicked Deny on the checkback card.
    if (
      (buckets.get('plan_review') ?? []).some(
        e => e.type === 'plan_checkback_resolved' && str(e.detail?.['decision']) === 'deny'
      )
    )
      return true;
    if (
      (buckets.get('nvg_wall') ?? []).some(
        e => e.type === 'node_failed' || e.type === 'node_timed_out'
      )
    )
      return true;
    if ((buckets.get('agent_response') ?? []).some(e => e.type === 'dag_step_error')) return true;
    if ((buckets.get('compile') ?? []).some(e => e.type === 'compile_guard_halt')) return true;
    return false;
  })();

  const stages: RunStage[] = [];
  let firstFailure: RunTimelineState['failure'] = null;

  STAGE_DEFS.forEach((def, idx) => {
    const own = buckets.get(def.id) ?? [];
    const hasLaterEvents = STAGE_DEFS.slice(idx + 1).some(
      later => (buckets.get(later.id) ?? []).length > 0
    );

    const hasLaterWorkEvents = STAGE_DEFS.slice(idx + 1).some(
      later => later.id !== 'run_closed' && (buckets.get(later.id) ?? []).length > 0
    );

    let status = statusForStage(def.id, {
      own,
      hasLaterEvents,
      hasLaterWorkEvents,
      runClosed,
      runFailed: failureSignals,
    });

    // Detail extraction per stage.
    let detailLines: string[] = [];
    let failureCode: string | null = null;
    let failureMessage: string | null = null;
    let label = def.label;
    let viaNxs = false;

    switch (def.id) {
      case 'prompt_received':
        detailLines = describePrompt(own);
        break;
      case 'planning': {
        detailLines = describePlanning(own);
        if (status === 'denied') {
          const rejected = own.find(e => e.type === 'planner_infeasible');
          const reason = str(rejected?.detail?.['reason']);
          const reasonDetail = str(rejected?.detail?.['reasonDetail']);
          failureCode = reason ?? 'planner_infeasible';
          failureMessage = reasonDetail ?? '';
        }
        break;
      }
      case 'plan_review': {
        detailLines = describePlanReview(own);
        if (status === 'denied') {
          const resolved = own.find(e => e.type === 'plan_checkback_resolved');
          failureCode = str(resolved?.detail?.['reason']) ?? 'user_denied';
          const required = own.find(e => e.type === 'plan_checkback_required');
          failureMessage = str(required?.detail?.['message']) ?? '';
        }
        break;
      }
      case 'delegation':
        detailLines = describeDelegation(own);
        break;
      case 'nvg_wall': {
        const agentResponseBucket = buckets.get('agent_response') ?? [];
        const partial = agentResponseBucket.find(e => e.type === 'partial_result');
        // node_completed lives on the agent_response stage but its
        // completionMetadata describes what happened *at* the NVG wall — pass
        // it through so the model-substitution warning lands where the user
        // expects to see it (next to the "Classification / Response" lines).
        const completed = agentResponseBucket.find(e => e.type === 'node_completed');
        detailLines = describeNvg(own, partial, completed);
        const stageLabel = nodeStageLabel(own);
        label = stageLabel;
        if (status === 'denied' || status === 'error') {
          const failed = own.find(e => e.type === 'node_failed' || e.type === 'node_timed_out');
          const stopped = nxsStoppedOutcome(own);
          if (failed) {
            const split = splitFailure(str(failed.detail?.['failureReason']) ?? '');
            failureCode = split.code || failed.type;
            failureMessage = split.message;
          } else {
            failureCode = stopped ?? 'node_failure';
            failureMessage = '';
          }
          viaNxs = failureCode.startsWith('nxs_dispatch') || (!failed && stopped !== null);
        }
        if (status === 'active' && own.length > 0) {
          // While we wait: show the in-flight phases of what is running. An
          // approval asked for and not yet followed by the action's record
          // is a wait on a person (AMEND approval-ux §3.4).
          const asked = own.filter(e => e.type === 'gate_05_require_approval');
          const decided = own.filter(e => e.type === 'nxs_action').length;
          const open = asked.length > decided ? asked[asked.length - 1] : undefined;
          detailLines = [
            ...detailLines,
            open
              ? `Waiting for approval on channel ${str(open.detail?.['channelId']) ?? 'unknown'}: an approver named on it decides`
              : stageLabel === MODEL_STAGE_LABEL
                ? 'Classifying → Routing → Invoking model…'
                : 'Passing the action gates…',
          ];
        }
        break;
      }
      case 'agent_response': {
        detailLines = describeAgentResponse(own);
        if (status === 'error') {
          const failed = own.find(e => e.type === 'dag_step_error');
          const reason = str(failed?.detail?.['reason']);
          failureCode = reason ?? 'dag_step_error';
          failureMessage = '';
        }
        break;
      }
      case 'compile': {
        detailLines = describeCompile(own);
        if (status === 'error') {
          const halt = own.find(e => e.type === 'compile_guard_halt');
          const haltReason = str(halt?.detail?.['reason']);
          failureCode = haltReason ?? 'compile_guard_halt';
          failureMessage = '';
        } else if (status === 'skipped') {
          const skipped = own.find(e => e.type === 'compile_not_applicable');
          const reason = str(skipped?.detail?.['reason']);
          failureCode = reason ?? 'compile_not_applicable';
          failureMessage = '';
        }
        break;
      }
      case 'final_response': {
        const fr = describeFinalResponse(own);
        detailLines = fr.lines;
        break;
      }
      case 'run_closed': {
        const rc = describeRunClosed(closedEvent, cancelledByUser);
        detailLines = rc.lines;
        if (own.length > 0 || runClosed) status = rc.status;
        if (rc.status === 'error') {
          failureCode = rc.failureCode;
          failureMessage = rc.failureMessage;
        }
        break;
      }
    }

    const startedAt = own.length > 0 ? (own[0]?.timestamp ?? null) : null;
    const completedAt =
      status === 'complete' || status === 'denied' || status === 'error' || status === 'skipped'
        ? (own[own.length - 1]?.timestamp ?? null)
        : null;

    if (firstFailure === null && (status === 'denied' || status === 'error')) {
      firstFailure = {
        stageId: def.id,
        code: failureCode ?? def.id,
        message: failureMessage ?? '',
        governanceDenied: status === 'denied',
        viaNxs,
      };
    }

    stages.push({
      id: def.id,
      label,
      status,
      startedAt,
      completedAt,
      detailLines,
      failureCode,
      failureMessage,
      events: own,
    });
  });

  // Run start / end timestamps for relative-time display.
  const allEvents = events.filter(e => typeof e.timestamp === 'string');
  const runStartedAt = allEvents[0]?.timestamp ?? null;
  const runEndedAt = closedEvent?.timestamp ?? allEvents[allEvents.length - 1]?.timestamp ?? null;

  // Final-response body / artifact id, threaded so the existing Governed
  // Response card can keep rendering the inline body without re-fetching.
  const finalDescribe = describeFinalResponse(buckets.get('final_response') ?? []);
  const pendingCheckback = extractPendingCheckback(events);
  const pendingPlannerCheckback = extractPendingPlannerCheckback(events);
  const plannerCouldNotPlan = (buckets.get('planning') ?? []).some(
    e => e.type === 'planner_infeasible'
  );

  return {
    stages,
    runStartedAt: runStartedAt ?? null,
    runEndedAt: runEndedAt ?? null,
    closed: runClosed,
    awaitingUser:
      !runClosed &&
      (pendingCheckback !== null || pendingPlannerCheckback !== null || plannerCouldNotPlan),
    cancelledByUser,
    failure: firstFailure,
    finalResponseBody: finalDescribe.body,
    finalArtifactId: finalDescribe.artifactId,
    pendingCheckback,
    pendingPlannerCheckback,
    dag: extractDagState(events),
  };
}

/** Format milliseconds since runStartedAt as `Xs` (e.g. "0.0s", "4.1s"). */
export function formatStageOffset(
  stageStartIso: string | null,
  runStartIso: string | null
): string {
  if (!stageStartIso || !runStartIso) return '';
  const start = new Date(runStartIso).getTime();
  const at = new Date(stageStartIso).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(at)) return '';
  const seconds = Math.max(0, (at - start) / 1000);
  return seconds.toFixed(seconds < 10 ? 1 : 0) + 's';
}

/** Format an in-flight elapsed duration (used while a stage is 'active'). */
export function formatElapsed(stageStartIso: string | null, nowMs: number): string {
  if (!stageStartIso) return '';
  const start = new Date(stageStartIso).getTime();
  if (!Number.isFinite(start)) return '';
  const seconds = Math.max(0, (nowMs - start) / 1000);
  return seconds.toFixed(1) + 's elapsed';
}
