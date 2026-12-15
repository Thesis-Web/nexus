// packages/orch-ref/src/orch-lifecycle.test.ts
// AMEND-spec-nexus-orch §9, §10 — Orch Lifecycle + Assembly Tests
// Gates: ORCH-15, ORCH-16, ORCH-17, ORCH-23

import { describe, it, expect, vi } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type {
  Uuid,
  NonEmpty,
  Sha256Hex,
  IsoTimestamp,
  PlanNode,
  ExecutionPlan,
  PlanRejection,
  RunDagState,
  OrchestratorPlanPreview,
  OrchestratorManifestRecord,
  WorkspaceRunRequest,
  Planner,
  PlannerRequest,
  PlannerContext,
  Orchestrator,
  RunLedgerWriter,
  RunLedgerEntry,
  MailboxService,
  OutputCollector,
} from '@nexus/contracts';

import { EVIDENCE_SENTINEL, nowIso } from '@nexus/contracts';

import { RefOrchestrator } from './ref-orchestrator.js';
import { RefRunCoordinator } from './run-coordinator.js';
import type { RunCoordinatorDeps, DelegationScope } from './run-coordinator.js';
import { RefDagExecutor } from './dag-executor.js';
import type { NodeDispatchResult } from './dag-executor.js';
import { evaluateCondition } from './condition-evaluator.js';
import {
  planFromSubTasks,
  planOctSecure,
  planStandard,
  type PlanAssemblyDeps,
} from './plan-assembly.js';
import type {
  AgentCapabilityEntry,
  MetadataPlannerRequest,
  NormalPlannerRequest,
} from '@nexus/contracts';

// ─── StubPlanner ───
//
// AMEND-nexus-planner-db-lexicon-v0-2-1.md §6.2 Commit 6 — local test
// stub replacing `RefDeterministicPlanner` after its deletion.
// Delegates directly to the extracted `plan-assembly` primitives so
// these coordinator-lifecycle tests stay focused on coordinator
// behavior (event sequencing, dispatch, compile-trigger) rather than
// planner internals. The new `DbLexiconTransformerPlanner` is the
// production planner; orch-ref unit tests use this thin stub to avoid
// a layer-up dependency on `@nexus/planner-db-lexicon`.

class StubPlanner implements Planner {
  readonly plannerType: NonEmpty = 'test-stub' as NonEmpty;
  readonly plannerVersion: NonEmpty = '0.0.0' as NonEmpty;

  constructor(
    private readonly computeDigestFn: (obj: unknown) => Sha256Hex,
    private readonly orchestratorActorId: Uuid
  ) {}

  async plan(
    request: PlannerRequest,
    context: PlannerContext
  ): Promise<ExecutionPlan | PlanRejection> {
    const deps: PlanAssemblyDeps = {
      computeDigest: this.computeDigestFn,
      plannerType: this.plannerType,
      plannerVersion: this.plannerVersion,
      orchestratorActorId: this.orchestratorActorId,
    };
    if (request.tier === 'oct_secure') return planOctSecure(request, context, deps);
    const reqNM = request as NormalPlannerRequest | MetadataPlannerRequest;
    if (reqNM.subTasks && reqNM.subTasks.length > 0) {
      return planFromSubTasks(reqNM, context, deps);
    }
    return planStandard(reqNM, context, deps);
  }
}

// ─── Helpers ───

function uuid(): Uuid {
  return randomUUID() as Uuid;
}

function computeDigest(obj: unknown): Sha256Hex {
  const json = JSON.stringify(obj);
  return createHash('sha256').update(json).digest('hex') as Sha256Hex;
}

const orchestratorActorId = uuid();

function makeManifest(): OrchestratorManifestRecord {
  return {
    orchestratorSocketId: 'ref-orch-v1' as NonEmpty,
    orchestratorType: 'reference_deterministic' as NonEmpty,
    enabled: true,
    orchestratorActorId,
    plannerMode: 'deterministic_first',
    maxSplitDepth: 10,
    planCheckbackDefault: false,
    secureMode: {
      octSecureDefault: 'single_agent_no_helper',
      allowSecureMultiAgentOnlyBySignedPolicy: false,
    },
    retryPolicy: { transientAutoRetryCount: 0 },
    timeouts: { systemActionMs: 30000, modelCallMs: 60000 },
    outputSlotPolicy: 'advisory_declared_slots',
    configuration: {},
    plannerType: 'db-lexicon-transformer-v0' as NonEmpty,
    plannerVersion: '1.0.0' as NonEmpty,
    plannerConfiguration: {},
    planAmendment: {
      enabled: true,
      maxAmendments: 3,
      requiresCheckback: false,
    },
    partialCompletion: {
      enabled: false,
      minRequiredCompletedNodes: 0,
      compileOnPartial: false,
    },
    maxToolTurnsPerNode: 6,
  } as OrchestratorManifestRecord;
}

// The test user's ceiling admits what the test agent holds: capability
// 'default' on system 'stub' (outline §B line 277).
function makeClaims(
  capabilities: string[] = ['default'],
  systems: string[] = ['stub']
): WorkspaceRunRequest['claims'] {
  return {
    principalIdentity: 'principal-1' as NonEmpty,
    roleAssignments: [],
    capabilityCeilings: [
      { allowedSystems: systems, allowedCapabilities: capabilities, maxRiskTier: 'medium' },
    ],
    environmentContext: 'development',
    actorClass: 'HUMAN',
  };
}

function makeRequest(
  agentIds: Uuid[],
  claims: WorkspaceRunRequest['claims'] = makeClaims()
): WorkspaceRunRequest {
  const runId = uuid();
  return {
    claims,
    runId,
    userId: 'user-1' as NonEmpty,
    principalId: uuid(),
    authenticatedBy: 'ref-identity' as NonEmpty,
    enteredAt: nowIso(),
    prompt: 'test prompt' as NonEmpty,
    promptDigest: computeDigest({ prompt: 'test prompt' }),
    promptRef: null,
    selectedAgentIds: agentIds,
    workspaceSocketId: 'ref-workspace-v1' as NonEmpty,
    planCheckbackRequested: false,
    preferredEndpointId: null,
    attachedFiles: [],
    subTasks: null,
    subTaskEdges: null,
  };
}

function makeAgent(agentId: Uuid): AgentCapabilityEntry {
  return {
    agentId,
    actorClass: 'ai_agent' as NonEmpty,
    capabilities: ['default' as NonEmpty],
    allowedSystems: ['stub' as NonEmpty],
    octTier: 'oct_open' as NonEmpty,
    environment: 'development' as NonEmpty,
    enabled: true,
  };
}

function makeLedgerWriter(): RunLedgerWriter & { events: Array<Omit<RunLedgerEntry, 'entryId'>> } {
  const events: Array<Omit<RunLedgerEntry, 'entryId'>> = [];
  return {
    events,
    writeEvent: vi.fn(async (entry: Omit<RunLedgerEntry, 'entryId'>) => {
      events.push(entry);
    }),
    getByRunId: vi.fn(async () => []),
    tail: vi.fn(async () => []),
    getLatestRunId: vi.fn(async () => null),
  };
}

function buildCoordinatorDeps(
  overrides: Partial<RunCoordinatorDeps> = {},
  agents: AgentCapabilityEntry[] = []
): RunCoordinatorDeps {
  const planner = new StubPlanner(computeDigest, orchestratorActorId);
  const executor = new RefDagExecutor({ enabled: false, minRequiredCompletedNodes: 0 });
  const ledgerWriter = makeLedgerWriter();

  const registry = {
    findByCapability: vi.fn(async (cap: NonEmpty) =>
      agents.filter(a => a.capabilities.includes(cap))
    ),
    getById: vi.fn(async (id: Uuid) => agents.find(a => a.agentId === id) ?? null),
    listVisible: vi.fn(async () => agents),
  };

  return {
    planner: overrides.planner ?? planner,
    dagExecutor: overrides.dagExecutor ?? executor,
    runLedgerWriter: overrides.runLedgerWriter ?? ledgerWriter,
    mailboxService: {
      // Legacy mock surface — unused by these coordinator unit tests but
      // retained for shape compat with older callsites.
      deliver: vi.fn(),
      consume: vi.fn(),
      ack: vi.fn(),
      // Mailbox-pit V1 — AMEND-nexus-mailbox-pit-v0-2-1 §3.2. Coordinator
      // calls allocateForRun in step 3.6; provide a no-op that returns an
      // empty map so the coordinator path doesn't throw. The lifecycle
      // tests do not exercise dispatch (the dispatcher is stubbed below),
      // so the empty allocation map is harmless.
      allocateForRun: vi.fn(async () => new Map<Uuid, NonEmpty>()),
      getMailboxForActor: vi.fn(async () => null),
      listMailboxesForRun: vi.fn(async () => new Map<Uuid, NonEmpty>()),
      resolveMailboxProvenance: vi.fn(async () => null),
      assertMailboxBelongsToActor: vi.fn(async () => undefined),
    } as unknown as MailboxService,
    outputCollector: { collect: vi.fn(), resolve: vi.fn() } as unknown as OutputCollector,
    computeDigest,
    dispatchToGovernance:
      overrides.dispatchToGovernance ??
      vi.fn(
        async (): Promise<NodeDispatchResult> => ({
          success: true,
          completionMetadata: { result: 'ok' },
          failureReason: null,
          governanceDenied: false,
        })
      ),
    issueDelegation: overrides.issueDelegation ?? vi.fn(async () => uuid()),
    triggerCompile: overrides.triggerCompile ?? vi.fn(async () => {}),
    sendPlanCheckback: vi.fn(async () => true),
    buildPlannerRequest:
      overrides.buildPlannerRequest ??
      ((request: WorkspaceRunRequest): PlannerRequest => ({
        tier: 'normal' as const,
        runId: request.runId,
        userId: request.userId,
        principalId: request.principalId,
        prompt: request.prompt,
        selectedAgentIds: request.selectedAgentIds,
        requiredCapabilities: request.selectedAgentIds.length > 0 ? [] : ['default' as NonEmpty],
        edgeHints: [],
        workspaceSocketId: request.workspaceSocketId,
        planCheckbackRequested: request.planCheckbackRequested,
        enteredAt: request.enteredAt,
        preferredEndpointId: request.preferredEndpointId,
      })),
    agentRegistry: overrides.agentRegistry ?? registry,
    maxSplitDepth: overrides.maxSplitDepth ?? 10,
  };
}

// ─── ORCH-15: Full lifecycle ───

describe('ORCH-15: Full lifecycle', () => {
  it('request → plan → dispatch → collect → compile_triggered', async () => {
    const agentId = uuid();
    const agent = makeAgent(agentId);
    const manifest = makeManifest();
    const deps = buildCoordinatorDeps({}, [agent]);
    const coordinator = new RefRunCoordinator(manifest, deps, orchestratorActorId);
    const orch = new RefOrchestrator('ref-orch-v1' as NonEmpty, '1.0.0' as NonEmpty, coordinator);

    const request = makeRequest([agentId]);
    const { preview, terminal } = await orch.dispatch(request);

    expect(preview.runId).toBe(request.runId);
    expect(preview.plan).not.toBeNull();
    expect(preview.selectedAgents).toHaveLength(1);

    // triggerCompile should have been called (all nodes succeeded)
    expect(deps.triggerCompile).toHaveBeenCalledWith(request.runId);

    // HOLE-LIFECYCLE-001: success-path terminal is `compile_dispatched`
    // so the workspace knows compile-return will own the run_closed.
    expect(terminal).not.toBeNull();
    expect(terminal!.kind).toBe('compile_dispatched');
  });

  it('compile_not_applicable does NOT call triggerCompile', async () => {
    const agentId = uuid();
    const agent = makeAgent(agentId);
    const manifest = makeManifest();
    const deps = buildCoordinatorDeps(
      {
        dispatchToGovernance: vi.fn(
          async (): Promise<NodeDispatchResult> => ({
            success: false,
            completionMetadata: null,
            failureReason: 'agent_error' as NonEmpty,
            governanceDenied: false,
          })
        ),
      },
      [agent]
    );
    const coordinator = new RefRunCoordinator(manifest, deps, orchestratorActorId);
    const orch = new RefOrchestrator('ref-orch-v1' as NonEmpty, '1.0.0' as NonEmpty, coordinator);

    const request = makeRequest([agentId]);
    await orch.dispatch(request);

    // All nodes failed — compile should be skipped
    expect(deps.triggerCompile).not.toHaveBeenCalled();
  });
});

// ─── ORCH-16: Run Ledger events ───

describe('ORCH-16: Run Ledger events', () => {
  it('emits events in correct sequence for successful run', async () => {
    const agentId = uuid();
    const agent = makeAgent(agentId);
    const manifest = makeManifest();
    const ledger = makeLedgerWriter();
    const deps = buildCoordinatorDeps({ runLedgerWriter: ledger }, [agent]);
    const coordinator = new RefRunCoordinator(manifest, deps, orchestratorActorId);
    const orch = new RefOrchestrator('ref-orch-v1' as NonEmpty, '1.0.0' as NonEmpty, coordinator);

    const request = makeRequest([agentId]);
    await orch.dispatch(request);

    const eventTypes = ledger.events.map(e => e.eventType);

    // Expected sequence: plan_created → plan_confirmed → delegation_issued →
    // node events → dag_completed → compile_triggered
    expect(eventTypes).toContain('plan_created');
    expect(eventTypes).toContain('plan_confirmed');
    expect(eventTypes).toContain('delegation_issued');
    expect(eventTypes).toContain('dag_completed');
    expect(eventTypes).toContain('compile_triggered');

    // plan_created must come before plan_confirmed
    const planCreatedIdx = eventTypes.indexOf('plan_created');
    const planConfirmedIdx = eventTypes.indexOf('plan_confirmed');
    expect(planCreatedIdx).toBeLessThan(planConfirmedIdx);

    // dag_completed must come before compile_triggered
    const dagCompletedIdx = eventTypes.indexOf('dag_completed');
    const compileTriggeredIdx = eventTypes.indexOf('compile_triggered');
    expect(dagCompletedIdx).toBeLessThan(compileTriggeredIdx);
  });

  it('emits compile_not_applicable + final_response + returns terminal=no_compile_inputs for failed DAG', async () => {
    const agentId = uuid();
    const agent = makeAgent(agentId);
    const manifest = makeManifest();
    const ledger = makeLedgerWriter();
    const deps = buildCoordinatorDeps(
      {
        runLedgerWriter: ledger,
        dispatchToGovernance: vi.fn(
          async (): Promise<NodeDispatchResult> => ({
            success: false,
            completionMetadata: null,
            failureReason: 'fail' as NonEmpty,
            governanceDenied: false,
          })
        ),
      },
      [agent]
    );
    const coordinator = new RefRunCoordinator(manifest, deps, orchestratorActorId);
    const orch = new RefOrchestrator('ref-orch-v1' as NonEmpty, '1.0.0' as NonEmpty, coordinator);

    const request = makeRequest([agentId]);
    const { terminal } = await orch.dispatch(request);

    const eventTypes = ledger.events.map(e => e.eventType);

    // HL#4 revision (component outline §HL #4, Owner-Ratified 2026-05-23):
    // canonical names are dag_step_error / compile_not_applicable. Legacy
    // names retained in RunEventType as aliases but no longer emitted.
    expect(eventTypes).toContain('dag_step_error');
    expect(eventTypes).toContain('compile_not_applicable');
    expect(eventTypes).toContain('final_response');
    expect(eventTypes).not.toContain('compile_triggered');

    // HOLE-LIFECYCLE-001: orch is a plug-and-play package; it MUST NOT
    // write the terminal `run_closed` event. The workspace owns
    // lifecycle authority (component outline §3 / §HL #4).
    expect(eventTypes, 'orch must not write run_closed').not.toContain('run_closed');
    // The typed terminal carries `no_compile_inputs` so the workspace
    // can write the canonical close itself.
    expect(terminal).not.toBeNull();
    expect(terminal!.kind).toBe('no_compile_inputs');
  });
});

// ─── ORCH-17: Two-level replacement ───

describe('ORCH-17: Two-level replacement', () => {
  it('whole-orch swap: custom Orchestrator replaces RefOrchestrator', async () => {
    // Custom orchestrator that returns a fixed preview
    const customPreview: OrchestratorPlanPreview = {
      runId: uuid(),
      orchestratorSocketId: 'custom-orch' as NonEmpty,
      orchestratorActorId: uuid(),
      plannerMode: 'deterministic',
      selectedAgents: [],
      requiresUserApproval: false,
      planDigest: 'custom-digest' as Sha256Hex,
      plan: null,
    };

    const customOrch: Orchestrator = {
      orchestratorSocketId: 'custom-orch' as NonEmpty,
      orchestratorVersion: '2.0.0' as NonEmpty,
      // HOLE-LIFECYCLE-001: dispatch returns OrchestratorDispatchResult.
      // A custom orch may still be empty-terminal (no terminal) — the
      // workspace treats that as "still running" and does not auto-close.
      dispatch: vi.fn(async () => ({ preview: customPreview, terminal: null })),
      cancel: vi.fn(async () => {}),
    };

    // The contract is the same shape — dispatch returns
    // OrchestratorDispatchResult; the preview lives at result.preview.
    const request = makeRequest([]);
    const result = await customOrch.dispatch(request);

    expect(result.preview.orchestratorSocketId).toBe('custom-orch');
    expect(customOrch.dispatch).toHaveBeenCalled();
  });

  it('planner-only swap: custom Planner plugged into RefRunCoordinator', async () => {
    const agentId = uuid();
    const agent = makeAgent(agentId);
    const manifest = makeManifest();

    // Custom planner that uses a different algorithm
    const customPlanner: Planner = {
      plannerType: 'custom-ml' as NonEmpty,
      plannerVersion: '3.0.0' as NonEmpty,
      plan: vi.fn(async (request: PlannerRequest, context: PlannerContext) => {
        // Custom logic — but returns same ExecutionPlan shape
        const nodeId = uuid();
        const nodes: PlanNode[] = [
          {
            nodeId,
            planOrderIndex: 0,
            agentId,
            taskSummary: 'custom-planned-task' as NonEmpty,
            requiresNvg: false,
            requiresNxs: true,
            nodeType: 'nxs_dispatch',
            declaredRiskHint: EVIDENCE_SENTINEL,
            expectedOutputSlots: ['default' as NonEmpty],
            timeoutMs: 30000,
            // An NXS step names what it runs, inside the test user's
            // ceiling (capability 'default' on 'stub').
            actionTemplate: {
              capability: 'default' as NonEmpty,
              target: {
                system: 'stub' as NonEmpty,
                resourceType: 'record' as NonEmpty,
                resourceScope: 'single' as NonEmpty,
              },
              rawPayload: {},
            },
          },
        ];
        const planId = uuid();
        const planDigest = computeDigest({
          planId,
          runId: request.runId,
          nodes,
          edges: [],
          plannerType: 'custom-ml',
          plannerVersion: '3.0.0',
        });
        return {
          planId,
          runId: request.runId,
          planDigest,
          nodes,
          edges: [],
          plannerType: 'custom-ml' as NonEmpty,
          plannerVersion: '3.0.0' as NonEmpty,
          createdAt: nowIso(),
        } satisfies ExecutionPlan;
      }),
    };

    const deps = buildCoordinatorDeps({ planner: customPlanner }, [agent]);
    const coordinator = new RefRunCoordinator(manifest, deps, orchestratorActorId);
    const orch = new RefOrchestrator('ref-orch-v1' as NonEmpty, '1.0.0' as NonEmpty, coordinator);

    const request = makeRequest([agentId]);
    const { preview } = await orch.dispatch(request);

    // Custom planner was invoked
    expect(customPlanner.plan).toHaveBeenCalled();
    // Plan preview was produced
    expect(preview.plan).not.toBeNull();
  });
});

// ─── ORCH-23: API cancel route ───

// Resolve route file from repo root (process.cwd() = repo root during vitest)
const ORCH_ROUTE_PATH = resolve(
  process.cwd(),
  'packages/interfaces/api/src/routes/orchestrator.ts'
);

describe('ORCH-23: API cancel route', () => {
  it('orchestrator route does not import @nexus/orch-ref or use RunDagState', () => {
    const content = readFileSync(ORCH_ROUTE_PATH, 'utf-8');

    // ORCH-19 + ORCH-23: must not import @nexus/orch-ref
    expect(content).not.toContain("from '@nexus/orch-ref'");
    expect(content).not.toContain('from "@nexus/orch-ref"');

    // Must not access RunDagState in code — comments documenting the
    // prohibition are acceptable, actual imports/types are not.
    const codeOnly = content
      .replace(/\/\/.*$/gm, '') // strip single-line comments
      .replace(/\/\*[\s\S]*?\*\//g, ''); // strip multi-line comments
    expect(codeOnly).not.toContain('RunDagState');
  });

  it('orchestrator route imports Orchestrator from @nexus/contracts', () => {
    const content = readFileSync(ORCH_ROUTE_PATH, 'utf-8');

    // Must import Orchestrator type from contracts
    expect(content).toContain('Orchestrator');
    expect(content).toContain('@nexus/contracts');
  });

  it('cancel route calls orchestrator.cancel(runId)', () => {
    const content = readFileSync(ORCH_ROUTE_PATH, 'utf-8');

    // Cancel route must exist and call orchestrator.cancel
    expect(content).toContain('/orchestrator/cancel');
    expect(content).toContain('.cancel(');
  });
});

// ─── HL#4 canonical event names (fix-spec post-consolidation 2026-05-23 §6) ───
//
// Negative-coverage suite. The canonical-law session (commits b59a020..a59b978)
// renamed terminal events. The fix-spec post-consolidation session removed
// the legacy aliases from the RunEventType union. These tests pin the
// coordinator's actual ledger emissions so a future refactor cannot
// accidentally re-introduce a legacy name — they assert BOTH that the
// canonical event fires AND that the legacy alias does NOT appear in the
// emission set.

class RejectingPlanner implements Planner {
  readonly plannerType: NonEmpty = 'rejection-stub' as NonEmpty;
  readonly plannerVersion: NonEmpty = '0.0.0' as NonEmpty;
  async plan(): Promise<ExecutionPlan | PlanRejection> {
    return {
      rejected: true,
      reason: 'no_capable_agent',
      reasonDetail: 'RejectingPlanner — capability ceiling miss for HL#4 test' as NonEmpty,
      suggestedAlternatives: [],
    };
  }
}

describe('HL#4 canonical event names', () => {
  it('planner infeasibility emits planner_infeasible, never plan_rejected', async () => {
    const agentId = uuid();
    const agent = makeAgent(agentId);
    const manifest = makeManifest();
    const ledger = makeLedgerWriter();
    const deps = buildCoordinatorDeps(
      { planner: new RejectingPlanner(), runLedgerWriter: ledger },
      [agent]
    );
    const coordinator = new RefRunCoordinator(manifest, deps, orchestratorActorId);
    const orch = new RefOrchestrator('ref-orch-v1' as NonEmpty, '1.0.0' as NonEmpty, coordinator);

    const { terminal } = await orch.dispatch(makeRequest([agentId]));

    const eventTypes = ledger.events.map(e => e.eventType);
    expect(eventTypes).toContain('planner_infeasible');
    // The legacy alias was removed from RunEventType 2026-05-23; the assertion
    // is a string match (not type-narrowed) so a regression that re-introduced
    // the alias would still be caught here.
    expect(eventTypes).not.toContain('plan_rejected');
    // HOLE-LIFECYCLE-001: orch must not write `run_closed`. The run stays
    // OPEN on planner_infeasible until the user explicitly cancels.
    expect(eventTypes, 'orch must not write run_closed').not.toContain('run_closed');
    expect(terminal).not.toBeNull();
    expect(terminal!.kind).toBe('planner_infeasible');
  });

  it('executor error emits dag_step_error, never dag_failed', async () => {
    const agentId = uuid();
    const agent = makeAgent(agentId);
    const manifest = makeManifest();
    const ledger = makeLedgerWriter();
    const deps = buildCoordinatorDeps(
      {
        runLedgerWriter: ledger,
        dispatchToGovernance: vi.fn(
          async (): Promise<NodeDispatchResult> => ({
            success: false,
            completionMetadata: null,
            failureReason: 'agent_error' as NonEmpty,
            governanceDenied: false,
          })
        ),
      },
      [agent]
    );
    const coordinator = new RefRunCoordinator(manifest, deps, orchestratorActorId);
    const orch = new RefOrchestrator('ref-orch-v1' as NonEmpty, '1.0.0' as NonEmpty, coordinator);

    const { terminal } = await orch.dispatch(makeRequest([agentId]));

    const eventTypes = ledger.events.map(e => e.eventType);
    expect(eventTypes).toContain('dag_step_error');
    expect(eventTypes).not.toContain('dag_failed');
    // HOLE-LIFECYCLE-001: orch must not write `run_closed` — workspace
    // owns the terminal close via the typed terminal handoff.
    expect(eventTypes, 'orch must not write run_closed').not.toContain('run_closed');
    expect(terminal).not.toBeNull();
    // Executor-error path returns a terminal of either `executor_error`
    // (thrown) or `no_compile_inputs` (failed dispatches but no throw).
    // This test uses the no-throw failing-dispatch pattern.
    expect(['executor_error', 'no_compile_inputs']).toContain(terminal!.kind);
  });

  it('no-eligible-results emits compile_not_applicable, never compile_skipped', async () => {
    const agentId = uuid();
    const agent = makeAgent(agentId);
    const manifest = makeManifest();
    const ledger = makeLedgerWriter();
    const deps = buildCoordinatorDeps(
      {
        runLedgerWriter: ledger,
        // Same dispatch-fails pattern as ORCH-16's failed-DAG test — no
        // node produces eligible output, so compile is not applicable.
        dispatchToGovernance: vi.fn(
          async (): Promise<NodeDispatchResult> => ({
            success: false,
            completionMetadata: null,
            failureReason: 'fail' as NonEmpty,
            governanceDenied: false,
          })
        ),
      },
      [agent]
    );
    const coordinator = new RefRunCoordinator(manifest, deps, orchestratorActorId);
    const orch = new RefOrchestrator('ref-orch-v1' as NonEmpty, '1.0.0' as NonEmpty, coordinator);

    const { terminal } = await orch.dispatch(makeRequest([agentId]));

    const eventTypes = ledger.events.map(e => e.eventType);
    expect(eventTypes).toContain('compile_not_applicable');
    expect(eventTypes).not.toContain('compile_skipped');
    // HOLE-LIFECYCLE-001: orch returns typed terminal; does NOT close.
    expect(eventTypes, 'orch must not write run_closed').not.toContain('run_closed');
    expect(terminal).not.toBeNull();
    expect(terminal!.kind).toBe('no_compile_inputs');
  });

  it('user cancel emits user_cancelled_run, never run_cancelled', async () => {
    const agentId = uuid();
    const agent = makeAgent(agentId);
    const manifest = makeManifest();
    const ledger = makeLedgerWriter();
    // buildCoordinatorDeps does not honor sendPlanCheckback as an override
    // slot today (the overrides whitelist only covers planner, ledger,
    // dispatchToGovernance, issueDelegation, triggerCompile, planner-request
    // builder, agentRegistry, capabilityCeiling, maxSplitDepth). Patch the
    // dep on the returned object so the deny-the-plan path fires.
    const deps = buildCoordinatorDeps({ runLedgerWriter: ledger }, [agent]);
    (deps as { sendPlanCheckback: () => Promise<boolean> }).sendPlanCheckback = vi.fn(
      async () => false
    );
    const coordinator = new RefRunCoordinator(manifest, deps, orchestratorActorId);
    const orch = new RefOrchestrator('ref-orch-v1' as NonEmpty, '1.0.0' as NonEmpty, coordinator);

    const request = { ...makeRequest([agentId]), planCheckbackRequested: true };
    const { terminal } = await orch.dispatch(request);

    const eventTypes = ledger.events.map(e => e.eventType);
    expect(eventTypes).toContain('user_cancelled_run');
    expect(eventTypes).not.toContain('run_cancelled');
    // HOLE-LIFECYCLE-001: orch may not write `run_closed`. The user-
    // cancelled-plan terminal kind tells the workspace to do so.
    expect(eventTypes, 'orch must not write run_closed').not.toContain('run_closed');
    expect(terminal).not.toBeNull();
    expect(terminal!.kind).toBe('user_cancelled_plan');
  });
});

// ─── The orchestrator plans inside the user's ceiling ───
// Outline §6.1 step 6 line 915 ("Orch reads claims"), §B line 277 (the
// ceiling caps what the orch can plan into this run), line 137 (fail-closed).

describe('the orchestrator plans inside the user ceiling carried by the request', () => {
  it('hands the planner the user ceiling from the request claims, not a fixed list', async () => {
    const agentId = uuid();
    const seen: PlannerContext[] = [];
    const inner = new StubPlanner(computeDigest, orchestratorActorId);
    const spy: Planner = {
      plannerType: inner.plannerType,
      plannerVersion: inner.plannerVersion,
      plan: async (req, ctx) => {
        seen.push(ctx);
        return inner.plan(req, ctx);
      },
    };
    const deps = buildCoordinatorDeps({ planner: spy }, [makeAgent(agentId)]);
    const coordinator = new RefRunCoordinator(makeManifest(), deps, orchestratorActorId);
    const orch = new RefOrchestrator('ref-orch-v1' as NonEmpty, '1.0.0' as NonEmpty, coordinator);

    await orch.dispatch(makeRequest([agentId], makeClaims(['default', 'search:data'], ['stub'])));

    expect(seen).toHaveLength(1);
    expect(seen[0]!.capabilityCeiling).toEqual(['default', 'search:data']);
    expect(seen[0]!.allowedSystems).toEqual(['stub']);
  });

  it('refuses before anything runs when the plan puts an agent outside the user ceiling', async () => {
    const agentId = uuid();
    const ledger = makeLedgerWriter();
    const dispatch = vi.fn(
      async (): Promise<NodeDispatchResult> => ({
        success: true,
        completionMetadata: { result: 'ok' },
        failureReason: null,
        governanceDenied: false,
      })
    );
    // The planner places the agent without looking at the ceiling, as a
    // caller-sent plan would. The orchestrator's own check must stop it.
    const blind: Planner = {
      plannerType: 'blind' as NonEmpty,
      plannerVersion: '0.0.0' as NonEmpty,
      plan: (req, ctx) =>
        new StubPlanner(computeDigest, orchestratorActorId).plan(req, {
          ...ctx,
          capabilityCeiling: ['default' as NonEmpty],
        }),
    };
    const deps = buildCoordinatorDeps(
      { planner: blind, runLedgerWriter: ledger, dispatchToGovernance: dispatch },
      [makeAgent(agentId)]
    );
    const coordinator = new RefRunCoordinator(makeManifest(), deps, orchestratorActorId);
    const orch = new RefOrchestrator('ref-orch-v1' as NonEmpty, '1.0.0' as NonEmpty, coordinator);

    // The user may plan only 'search:data'; the agent holds only 'default'.
    const { terminal } = await orch.dispatch(makeRequest([agentId], makeClaims(['search:data'])));

    expect(dispatch).not.toHaveBeenCalled();
    expect(deps.triggerCompile).not.toHaveBeenCalled();
    const eventTypes = ledger.events.map(e => e.eventType);
    expect(eventTypes).toContain('planner_infeasible');
    // HL#4: the run stays open and the user gets a callback.
    expect(eventTypes).toContain('plan_checkback_required');
    expect(eventTypes).not.toContain('plan_created');
    const infeasible = ledger.events.find(e => e.eventType === 'planner_infeasible');
    expect(infeasible?.detail).toMatchObject({ reason: 'capability_outside_ceiling' });
    expect(terminal?.kind).toBe('planner_infeasible');
  });

  it('a user whose claims carry no ceiling gets no plan at all', async () => {
    const agentId = uuid();
    const ledger = makeLedgerWriter();
    const deps = buildCoordinatorDeps({ runLedgerWriter: ledger }, [makeAgent(agentId)]);
    const coordinator = new RefRunCoordinator(makeManifest(), deps, orchestratorActorId);
    const orch = new RefOrchestrator('ref-orch-v1' as NonEmpty, '1.0.0' as NonEmpty, coordinator);

    const noCeiling = { ...makeClaims(), capabilityCeilings: [] };
    const { terminal } = await orch.dispatch(makeRequest([agentId], noCeiling));

    expect(deps.dispatchToGovernance).not.toHaveBeenCalled();
    expect(terminal?.kind).toBe('planner_infeasible');
    expect(ledger.events.map(e => e.eventType)).not.toContain('plan_created');
  });
});
