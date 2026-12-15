// CLAUDE-CODE-AUDIT-TIGHTEN-PHASE-AB §3 — pure-function tests for the run
// timeline reducer. No React, no jsdom — `computeRunTimeline` takes an
// array of RunEvent and returns RunTimelineState. We assert real behavior:
// stage statuses, failure surfacing, plan_review hide-on-auto-approve,
// graceful handling of unknown event types.

import { describe, it, expect } from 'vitest';
import { computeRunTimeline } from './run-stage-reducer.js';
import type { RunEvent } from '../hooks/use-run-events.js';

function ev(
  type: string,
  detail: Record<string, unknown> = {},
  timestamp = `2026-05-09T00:00:${String(Math.floor(Math.random() * 60)).padStart(2, '0')}.000Z`
): RunEvent {
  return { type, runId: 'run-test', detail, timestamp };
}

const SUCCESS_EVENTS: RunEvent[] = [
  ev('run_opened', { promptDigest: 'abc' }, '2026-05-09T00:00:00.000Z'),
  ev('plan_created', { planId: 'p1', nodeCount: 1 }, '2026-05-09T00:00:01.000Z'),
  ev('plan_checkback_sent', { planId: 'p1' }, '2026-05-09T00:00:02.000Z'),
  ev('plan_confirmed', { planId: 'p1' }, '2026-05-09T00:00:03.000Z'),
  ev('orchestrator_dispatched', { selectedAgentCount: 1 }, '2026-05-09T00:00:04.000Z'),
  ev('delegation_issued', { delegationId: 'd1' }, '2026-05-09T00:00:05.000Z'),
  ev('node_dispatched', { nodeId: 'n1' }, '2026-05-09T00:00:06.000Z'),
  ev('partial_result', { mailboxItemId: 'm1', responseSize: 42 }, '2026-05-09T00:00:07.000Z'),
  ev('node_completed', {}, '2026-05-09T00:00:08.000Z'),
  ev('dag_completed', {}, '2026-05-09T00:00:09.000Z'),
  ev('compile_triggered', {}, '2026-05-09T00:00:10.000Z'),
  ev('compile_started', {}, '2026-05-09T00:00:11.000Z'),
  ev('compile_assembly_complete', {}, '2026-05-09T00:00:12.000Z'),
  ev('final_response', { artifactId: 'art1', body: 'final answer' }, '2026-05-09T00:00:13.000Z'),
  ev('run_closed', { closeReason: 'completed' }, '2026-05-09T00:00:14.000Z'),
];

describe('computeRunTimeline', () => {
  it('produces a closed, non-failing timeline for a successful auto-approved run', () => {
    const timeline = computeRunTimeline(SUCCESS_EVENTS);

    expect(timeline.closed).toBe(true);
    expect(timeline.failure).toBeNull();
    expect(timeline.runStartedAt).toBe('2026-05-09T00:00:00.000Z');
    expect(timeline.runEndedAt).toBe('2026-05-09T00:00:14.000Z');
    expect(timeline.finalResponseBody).toBe('final answer');
    expect(timeline.finalArtifactId).toBe('art1');

    const stageById = Object.fromEntries(timeline.stages.map(s => [s.id, s]));
    // The stages we care about all completed.
    expect(stageById['prompt_received']!.status).toBe('complete');
    expect(stageById['planning']!.status).toBe('complete');
    expect(stageById['delegation']!.status).toBe('complete');
    expect(stageById['nvg_wall']!.status).toBe('complete');
    expect(stageById['agent_response']!.status).toBe('complete');
    expect(stageById['compile']!.status).toBe('complete');
    expect(stageById['final_response']!.status).toBe('complete');
    expect(stageById['run_closed']!.status).toBe('complete');
  });

  it('marks plan_review as skipped (and event-empty) when checkback never fired', () => {
    // Auto-approved run: no plan_checkback_required / _resolved events.
    const timeline = computeRunTimeline(SUCCESS_EVENTS);

    const planReview = timeline.stages.find(s => s.id === 'plan_review');
    expect(planReview).toBeDefined();
    // The stage has zero events — the timeline component (run-timeline.tsx)
    // filters it from the rendered list when this is true.
    expect(planReview!.events.length).toBe(0);
    // The reducer status is whatever its skipped-with-later-events branch
    // produces. The contract for the renderer is `events.length === 0`,
    // not the literal status string — that's what we assert.
  });

  it('shows plan_review with content when a checkback actually fires', () => {
    const eventsWithCheckback: RunEvent[] = [
      ev('run_opened', {}, '2026-05-09T00:01:00.000Z'),
      ev('plan_created', { planId: 'p1' }, '2026-05-09T00:01:01.000Z'),
      ev('plan_checkback_sent', { planId: 'p1' }, '2026-05-09T00:01:02.000Z'),
      ev(
        'plan_checkback_required',
        {
          planDigest: 'pd1',
          primaryTier: 'frontier_general',
          primaryHealthy: false,
          fallbackTier: null,
          fallbackHealthy: false,
          alternativeTier: 'on_prem_general',
          alternativeEndpoint: {
            endpointId: 'ollama-jameshp',
            modelName: 'qwen2.5:1.5b',
            tier: 'on_prem_general',
          },
          message: 'Selected tier has no healthy endpoints',
          denialReason: null,
        },
        '2026-05-09T00:01:03.000Z'
      ),
      ev('plan_checkback_resolved', { decision: 'allow' }, '2026-05-09T00:01:04.000Z'),
      ev('plan_confirmed', { planId: 'p1' }, '2026-05-09T00:01:05.000Z'),
    ];

    const timeline = computeRunTimeline(eventsWithCheckback);
    const planReview = timeline.stages.find(s => s.id === 'plan_review')!;

    // Checkback events landed → stage is no longer empty and renders.
    expect(planReview.events.length).toBeGreaterThanOrEqual(2);
    // The 'allow' decision resolves the checkback successfully.
    expect(planReview.status).toBe('complete');
    // Pending-checkback state cleared once a resolution event arrives.
    expect(timeline.pendingCheckback).toBeNull();
  });

  it('surfaces a denied checkback as a denial on the plan_review stage', () => {
    const denyCheckbackEvents: RunEvent[] = [
      ev('run_opened', {}, '2026-05-09T00:02:00.000Z'),
      ev('plan_created', { planId: 'p2' }, '2026-05-09T00:02:01.000Z'),
      ev('plan_checkback_required', { message: 'Tier unhealthy' }, '2026-05-09T00:02:02.000Z'),
      ev(
        'plan_checkback_resolved',
        { decision: 'deny', reason: 'user_denied' },
        '2026-05-09T00:02:03.000Z'
      ),
      ev('planner_infeasible', { reason: 'user_rejected_plan' }, '2026-05-09T00:02:04.000Z'),
      ev('run_closed', { closeReason: 'user_cancelled' }, '2026-05-09T00:02:05.000Z'),
    ];

    const timeline = computeRunTimeline(denyCheckbackEvents);
    const planReview = timeline.stages.find(s => s.id === 'plan_review')!;

    expect(planReview.events.length).toBeGreaterThanOrEqual(2);
    expect(planReview.status).toBe('denied');
    expect(timeline.closed).toBe(true);
  });

  // AMEND approval-ux §3.4 / blueprint §3.5.1: while Gate 05 waits on a
  // person, the run says so instead of a generic "passing the gates".
  it('says a governed action is waiting for approval while Gate 05 waits', () => {
    const waiting: RunEvent[] = [
      ev('run_opened', {}, '2026-12-15T07:00:00.000Z'),
      ev('plan_created', { planId: 'p9' }, '2026-12-15T07:00:01.000Z'),
      ev('plan_confirmed', { planId: 'p9' }, '2026-12-15T07:00:02.000Z'),
      ev('delegation_issued', {}, '2026-12-15T07:00:03.000Z'),
      ev('node_dispatched', {}, '2026-12-15T07:00:04.000Z'),
      ev(
        'gate_05_require_approval',
        { approvalId: 'appr-9', channelId: 'cli', timeoutMs: 300000 },
        '2026-12-15T07:00:05.000Z'
      ),
    ];
    const stage = computeRunTimeline(waiting).stages.find(s => s.id === 'nvg_wall')!;
    expect(stage.status).toBe('active');
    expect(stage.label).toBe('NXS gates — Governed action');
    expect(stage.detailLines.join(' | ')).toMatch(/Waiting for approval on channel cli/);
    expect(stage.detailLines.join(' | ')).not.toMatch(/Invoking model/);
  });

  it('once the action is decided, the wait is no longer shown', () => {
    const decided: RunEvent[] = [
      ev('run_opened', {}, '2026-12-15T07:00:00.000Z'),
      ev('plan_confirmed', { planId: 'p9' }, '2026-12-15T07:00:02.000Z'),
      ev('delegation_issued', {}, '2026-12-15T07:00:03.000Z'),
      ev('node_dispatched', {}, '2026-12-15T07:00:04.000Z'),
      ev(
        'gate_05_require_approval',
        { approvalId: 'a', channelId: 'cli' },
        '2026-12-15T07:00:05.000Z'
      ),
      ev('nxs_action', { finalOutcome: 'executed_successfully' }, '2026-12-15T07:01:05.000Z'),
    ];
    const stage = computeRunTimeline(decided).stages.find(s => s.id === 'nvg_wall')!;
    expect(stage.detailLines.join(' | ')).not.toMatch(/Waiting for approval/);
  });

  it('surfaces an NVG denial as a failure on the nvg_wall stage', () => {
    const deniedEvents: RunEvent[] = [
      ev('run_opened', {}, '2026-05-09T00:03:00.000Z'),
      ev('plan_created', { planId: 'p3' }, '2026-05-09T00:03:01.000Z'),
      ev('plan_confirmed', { planId: 'p3' }, '2026-05-09T00:03:02.000Z'),
      ev('delegation_issued', {}, '2026-05-09T00:03:03.000Z'),
      ev('node_dispatched', {}, '2026-05-09T00:03:04.000Z'),
      ev(
        'node_failed',
        {
          governanceDenied: true,
          failureReason: 'nvg_oct_ceiling_denied: tier exceeds ceiling',
        },
        '2026-05-09T00:03:05.000Z'
      ),
      ev('run_closed', { closeReason: 'compile_skipped' }, '2026-05-09T00:03:06.000Z'),
    ];

    const timeline = computeRunTimeline(deniedEvents);

    expect(timeline.failure).not.toBeNull();
    expect(timeline.failure!.governanceDenied).toBe(true);
    expect(timeline.failure!.stageId).toBe('nvg_wall');
    const nvg = timeline.stages.find(s => s.id === 'nvg_wall')!;
    expect(nvg.status).toBe('denied');
  });

  it('returns an empty-but-valid timeline when no events have landed yet', () => {
    const timeline = computeRunTimeline([]);

    expect(timeline.closed).toBe(false);
    expect(timeline.failure).toBeNull();
    expect(timeline.runStartedAt).toBeNull();
    expect(timeline.finalResponseBody).toBeNull();
    // Every stage is present and pending so the renderer can show the
    // timeline shell while waiting for the first event.
    expect(timeline.stages.length).toBeGreaterThan(0);
    expect(timeline.stages.every(s => s.status === 'pending')).toBe(true);
  });

  // CLAUDE-CODE-MODEL-PREFERENCE-TRANSPARENCY §4 — surface preference
  // substitution in the timeline. When the user's chosen endpoint is
  // unhealthy and NVG silently runs a same-tier sibling, the run still
  // succeeds — but the operator must see what was actually used.
  it('surfaces preference substitution in nvg_wall and agent_response stages', () => {
    const substitutedEvents: RunEvent[] = [
      ev('run_opened', {}, '2026-05-09T00:05:00.000Z'),
      ev('plan_created', { planId: 'p5' }, '2026-05-09T00:05:01.000Z'),
      ev('plan_confirmed', { planId: 'p5' }, '2026-05-09T00:05:02.000Z'),
      ev('orchestrator_dispatched', {}, '2026-05-09T00:05:03.000Z'),
      ev('delegation_issued', {}, '2026-05-09T00:05:04.000Z'),
      ev('node_dispatched', { agentId: 'agent-1' }, '2026-05-09T00:05:05.000Z'),
      ev('partial_result', { mailboxItemId: 'mb1', responseSize: 500 }, '2026-05-09T00:05:06.000Z'),
      ev(
        'node_completed',
        {
          completionMetadata: {
            mailboxItemId: 'mb1',
            modelTierInvoked: 'on_prem_general',
            responseSize: 500,
            preferredEndpointId: 'ollama-jameshp',
            actualEndpointId: 'ollama-jamesImac',
            preferenceHonored: false,
            switchReason: 'preferred_unhealthy_same_tier_sibling',
          },
        },
        '2026-05-09T00:05:07.000Z'
      ),
      ev('dag_completed', { completedCount: 1 }, '2026-05-09T00:05:08.000Z'),
      ev('compile_assembly_complete', {}, '2026-05-09T00:05:09.000Z'),
      ev('final_response', { artifactId: 'art2' }, '2026-05-09T00:05:10.000Z'),
      ev('run_closed', { closeReason: 'completed' }, '2026-05-09T00:05:11.000Z'),
    ];

    const timeline = computeRunTimeline(substitutedEvents);

    // Run still succeeds — the substitution is informational, not failure.
    expect(timeline.closed).toBe(true);
    expect(timeline.failure).toBeNull();

    const nvg = timeline.stages.find(s => s.id === 'nvg_wall')!;
    expect(nvg.status).toBe('complete');
    // NVG wall surfaces the full preferred / actual / reason triple.
    expect(nvg.detailLines).toEqual(
      expect.arrayContaining([
        'Preferred: ollama-jameshp',
        'Actual: ollama-jamesImac',
        'Reason: preferred unhealthy same tier sibling',
      ])
    );

    const agentResponse = timeline.stages.find(s => s.id === 'agent_response')!;
    expect(agentResponse.status).toBe('complete');
    // Agent_response gets the shorter warning line — operators scanning the
    // timeline at a glance see the substitution without scrolling up.
    expect(agentResponse.detailLines).toEqual(
      expect.arrayContaining(['⚠ Model substituted: ollama-jamesImac'])
    );
  });

  it('omits substitution detail lines on the happy path (preference honored)', () => {
    const honoredEvents: RunEvent[] = [
      ...SUCCESS_EVENTS.slice(0, 8), // through node_completed
    ];
    // Replace node_completed with one carrying preferenceHonored=true.
    honoredEvents[8] = ev(
      'node_completed',
      {
        completionMetadata: {
          mailboxItemId: 'm1',
          modelTierInvoked: 'on_prem_general',
          responseSize: 200,
          preferredEndpointId: 'ollama-jameshp',
          actualEndpointId: 'ollama-jameshp',
          preferenceHonored: true,
          switchReason: null,
        },
      },
      '2026-05-09T00:00:08.000Z'
    );
    const fullEvents = [...honoredEvents, ...SUCCESS_EVENTS.slice(9)];

    const timeline = computeRunTimeline(fullEvents);
    const nvg = timeline.stages.find(s => s.id === 'nvg_wall')!;
    const agentResponse = timeline.stages.find(s => s.id === 'agent_response')!;

    // No substitution lines when preference honored — keeps the green path quiet.
    expect(nvg.detailLines.some(l => l.startsWith('Preferred:'))).toBe(false);
    expect(nvg.detailLines.some(l => l.startsWith('Actual:'))).toBe(false);
    expect(agentResponse.detailLines.some(l => l.includes('Model substituted'))).toBe(false);
  });

  it('omits substitution detail lines when no preference was supplied (Auto policy)', () => {
    const autoEvents: RunEvent[] = [...SUCCESS_EVENTS];
    autoEvents[8] = ev(
      'node_completed',
      {
        completionMetadata: {
          mailboxItemId: 'm1',
          modelTierInvoked: 'frontier_general',
          responseSize: 800,
          preferredEndpointId: null,
          actualEndpointId: 'openai-gpt',
          preferenceHonored: null, // null = "no preference asked", distinct from false
          switchReason: null,
        },
      },
      '2026-05-09T00:00:08.000Z'
    );

    const timeline = computeRunTimeline(autoEvents);
    const nvg = timeline.stages.find(s => s.id === 'nvg_wall')!;

    expect(nvg.detailLines.some(l => l.startsWith('Preferred:'))).toBe(false);
    expect(nvg.detailLines.some(l => l.startsWith('Actual:'))).toBe(false);
  });

  it('handles unknown event types without crashing', () => {
    const eventsWithUnknown: RunEvent[] = [
      ev('run_opened', {}, '2026-05-09T00:04:00.000Z'),
      ev('plan_created', { planId: 'p4' }, '2026-05-09T00:04:01.000Z'),
      ev('future_event_type_we_dont_know_about', { foo: 'bar' }, '2026-05-09T00:04:02.000Z'),
      ev('run_closed', { closeReason: 'completed' }, '2026-05-09T00:04:03.000Z'),
    ];

    expect(() => computeRunTimeline(eventsWithUnknown)).not.toThrow();
    const timeline = computeRunTimeline(eventsWithUnknown);
    expect(timeline.closed).toBe(true);
  });

  // ── Multi-node planner DAG state extraction ────────────────────────────

  describe('multi-node DAG extraction', () => {
    it('returns null dag before orchestrator_dispatched lands', () => {
      const timeline = computeRunTimeline([ev('run_opened', {})]);
      expect(timeline.dag).toBeNull();
    });

    it('returns null dag when orchestrator_dispatched lacks selectedAgents (older shape)', () => {
      // SUCCESS_EVENTS at the top of this file uses the pre-extension
      // shape — selectedAgentCount only, no selectedAgents[]. The
      // extractor returns null rather than fabricating a phantom DAG.
      const timeline = computeRunTimeline(SUCCESS_EVENTS);
      expect(timeline.dag).toBeNull();
    });

    // AMEND approval-ux §3.4: while Gate 05 waits on a person, the step
    // that asked says so; the wait ends with the step.
    describe('a governed-action step waiting at Gate 05', () => {
      const planned = (): RunEvent[] => [
        ev('run_opened', {}, '2026-12-15T08:00:00.000Z'),
        ev(
          'plan_created',
          { planId: 'p-mail', nodeCount: 2, edgeCount: 1 },
          '2026-12-15T08:00:01.000Z'
        ),
        ev(
          'orchestrator_dispatched',
          {
            selectedAgentCount: 2,
            selectedAgents: [
              {
                taskId: 'compose',
                agentId: 'writer',
                expectedOutputSlots: ['draft_body'],
                nodeType: 'nvg_dispatch',
                taskSummary: 'nvg synthesize:content',
                planOrderIndex: 0,
                subTaskKey: 'compose_message_body',
                inputSlotReads: [],
              },
              {
                taskId: 'send',
                agentId: 'mailer',
                expectedOutputSlots: ['send_receipt'],
                nodeType: 'nxs_dispatch',
                taskSummary: 'send:message:external on mailpit-local/message',
                planOrderIndex: 1,
                subTaskKey: 'send_composed_message',
                inputSlotReads: [{ fromSubTaskKey: 'compose_message_body', slotId: 'draft_body' }],
              },
            ],
            edges: [
              {
                edgeId: 'e1',
                sourceNodeId: 'compose',
                targetNodeId: 'send',
                edgeType: 'data_dependency',
                outputSlotRef: 'draft_body',
              },
            ],
          },
          '2026-12-15T08:00:02.000Z'
        ),
        ev('node_dispatched', { nodeId: 'compose' }, '2026-12-15T08:00:03.000Z'),
        ev('node_completed', { nodeId: 'compose' }, '2026-12-15T08:02:40.000Z'),
        ev('node_dispatched', { nodeId: 'send' }, '2026-12-15T08:02:41.000Z'),
        ev(
          'gate_05_require_approval',
          { approvalId: 'appr-1', channelId: 'cli', timeoutMs: 300000 },
          '2026-12-15T08:02:42.000Z'
        ),
      ];

      it('marks the dispatched governed-action step as waiting, with its channel', () => {
        const dag = computeRunTimeline(planned()).dag!;
        expect(dag.nodes.find(n => n.nodeId === 'send')!.awaitingApprovalOn).toBe('cli');
        expect(dag.nodes.find(n => n.nodeId === 'compose')!.awaitingApprovalOn).toBeNull();
      });

      it('clears the wait when the step finishes', () => {
        const events = [
          ...planned(),
          ev('nxs_action', { finalOutcome: 'executed_successfully' }, '2026-12-15T08:03:13.000Z'),
          ev('node_completed', { nodeId: 'send' }, '2026-12-15T08:03:13.100Z'),
        ];
        expect(
          computeRunTimeline(events).dag!.nodes.find(n => n.nodeId === 'send')!.awaitingApprovalOn
        ).toBeNull();
      });
    });

    it('extracts a 2-node DAG with edges + per-node status from a multi-node run', () => {
      const events: RunEvent[] = [
        ev('run_opened', {}, '2026-05-09T01:00:00.000Z'),
        ev(
          'plan_created',
          { planId: 'p-multi', nodeCount: 2, edgeCount: 1 },
          '2026-05-09T01:00:01.000Z'
        ),
        ev(
          'orchestrator_dispatched',
          {
            selectedAgentCount: 2,
            selectedAgents: [
              {
                taskId: 'node-A',
                agentId: 'agent-X',
                expectedOutputSlots: ['low_stock'],
                nodeType: 'nvg_dispatch',
                taskSummary: 'Scan inventory',
                planOrderIndex: 0,
                subTaskKey: 'scan',
                inputSlotReads: [],
              },
              {
                taskId: 'node-B',
                agentId: 'agent-X',
                expectedOutputSlots: ['adjustments'],
                nodeType: 'nvg_dispatch',
                taskSummary: 'Plan adjustments',
                planOrderIndex: 1,
                subTaskKey: 'adjust',
                inputSlotReads: [{ fromSubTaskKey: 'scan', slotId: 'low_stock' }],
              },
            ],
            edges: [
              {
                edgeId: 'edge-1',
                sourceNodeId: 'node-A',
                targetNodeId: 'node-B',
                edgeType: 'sequential',
                outputSlotRef: 'low_stock',
              },
            ],
          },
          '2026-05-09T01:00:02.000Z'
        ),
        ev('node_dispatched', { nodeId: 'node-A' }, '2026-05-09T01:00:03.000Z'),
        ev(
          'partial_result',
          { taskId: 'node-A', slotId: 'low_stock', mailboxItemId: 'm1' },
          '2026-05-09T01:00:04.000Z'
        ),
        ev(
          'node_completed',
          {
            nodeId: 'node-A',
            completionMetadata: { toolTurnCount: 1, toolCallsPerTurn: [1, 0], capReached: false },
          },
          '2026-05-09T01:00:05.000Z'
        ),
        ev('node_dispatched', { nodeId: 'node-B' }, '2026-05-09T01:00:06.000Z'),
      ];

      const timeline = computeRunTimeline(events);
      expect(timeline.dag).not.toBeNull();
      const dag = timeline.dag!;

      expect(dag.isMultiNode).toBe(true);
      expect(dag.nodes).toHaveLength(2);
      expect(dag.edges).toHaveLength(1);

      const scan = dag.nodes.find(n => n.subTaskKey === 'scan')!;
      expect(scan.taskSummary).toBe('Scan inventory');
      expect(scan.nodeType).toBe('nvg_dispatch');
      expect(scan.status).toBe('completed');
      expect(scan.toolTurnCount).toBe(1);
      expect(scan.toolCallsPerTurn).toEqual([1, 0]);
      expect(scan.capReached).toBe(false);
      expect(scan.writtenSlots).toEqual(['low_stock']);
      expect(scan.inputSlotReads).toEqual([]);

      const adjust = dag.nodes.find(n => n.subTaskKey === 'adjust')!;
      expect(adjust.status).toBe('dispatched');
      expect(adjust.inputSlotReads).toEqual([{ fromSubTaskKey: 'scan', slotId: 'low_stock' }]);

      const edge = dag.edges[0]!;
      expect(edge.sourceNodeId).toBe('node-A');
      expect(edge.targetNodeId).toBe('node-B');
      expect(edge.outputSlotRef).toBe('low_stock');
    });

    it('marks a failed node with governanceDenied + failureReason', () => {
      const events: RunEvent[] = [
        ev(
          'orchestrator_dispatched',
          {
            selectedAgents: [
              {
                taskId: 'node-X',
                agentId: 'agent-Y',
                expectedOutputSlots: ['out'],
                nodeType: 'secure_agent_handoff',
                taskSummary: 'secure step',
                planOrderIndex: 0,
                subTaskKey: 'secure_step',
                inputSlotReads: [],
              },
            ],
            edges: [],
          },
          '2026-05-09T02:00:00.000Z'
        ),
        ev('node_dispatched', { nodeId: 'node-X' }, '2026-05-09T02:00:01.000Z'),
        ev(
          'node_failed',
          {
            nodeId: 'node-X',
            failureReason: 'secure_handoff_oct_mismatch: downstream too low',
            governanceDenied: true,
          },
          '2026-05-09T02:00:02.000Z'
        ),
      ];

      const timeline = computeRunTimeline(events);
      const node = timeline.dag!.nodes[0]!;
      expect(node.status).toBe('failed');
      expect(node.governanceDenied).toBe(true);
      expect(node.failureReason).toMatch(/secure_handoff_oct_mismatch/);
    });

    it('treats a single sub-task with subTaskKey as multi-node (so the DAG view still renders)', () => {
      const events: RunEvent[] = [
        ev(
          'orchestrator_dispatched',
          {
            selectedAgents: [
              {
                taskId: 'solo',
                agentId: 'agent-Z',
                expectedOutputSlots: ['out'],
                nodeType: 'nxs_dispatch',
                taskSummary: 'one fixed action',
                planOrderIndex: 0,
                subTaskKey: 'solo',
                inputSlotReads: [],
              },
            ],
            edges: [],
          },
          '2026-05-09T03:00:00.000Z'
        ),
      ];
      const timeline = computeRunTimeline(events);
      expect(timeline.dag!.isMultiNode).toBe(true);
      expect(timeline.dag!.nodes[0]!.nodeType).toBe('nxs_dispatch');
    });

    it('legacy single-node run with no subTaskKey stays isMultiNode=false', () => {
      const events: RunEvent[] = [
        ev(
          'orchestrator_dispatched',
          {
            selectedAgents: [
              {
                taskId: 'legacy-1',
                agentId: 'agent-Q',
                expectedOutputSlots: ['default'],
                nodeType: 'nvg_dispatch',
                taskSummary: 'Task for agent agent-Q',
                planOrderIndex: 0,
                // No subTaskKey, no inputSlotReads — legacy shape.
              },
            ],
            edges: [],
          },
          '2026-05-09T04:00:00.000Z'
        ),
      ];
      const timeline = computeRunTimeline(events);
      expect(timeline.dag!.isMultiNode).toBe(false);
      expect(timeline.dag!.nodes[0]!.subTaskKey).toBeNull();
    });
  });
});

// ─── AMEND-nexus-planner-db-lexicon-v0-2-1.md §3.7 + Commit 8 ───
// `pendingPlannerCheckback` extraction from `plan_checkback_sent`
// events that carry `checkbackPayload` (planner-rejection shape).
// Distinct from the legacy NVG-tier checkback that only carries
// `{ planId }` in detail.

// The event sequence the live ledger holds for a prompt the planner could
// not map (run e675204a, 2026-12-14). No run_closed is written: by Hard
// Law 4 the run stays open until the person decides.
const UNMAPPABLE_EVENTS: RunEvent[] = [
  ev('run_opened', {}, '2026-12-14T00:00:00.000Z'),
  ev('planner_plan_trace', { branch: 'lexical_decomposition' }, '2026-12-14T00:00:00.100Z'),
  ev(
    'planner_infeasible',
    { reason: 'unmappable_request', reasonDetail: 'no intent matched', suggestedCount: 0 },
    '2026-12-14T00:00:00.200Z'
  ),
  ev(
    'plan_checkback_required',
    { reason: 'unmappable_request', reasonDetail: 'no intent matched', suggestedCount: 0 },
    '2026-12-14T00:00:00.300Z'
  ),
  ev('unmapped_prompt', { promptDigest: 'abc' }, '2026-12-14T00:00:00.400Z'),
];

const statusOf = (timeline: ReturnType<typeof computeRunTimeline>, id: string): string =>
  timeline.stages.find(s => s.id === id)?.status ?? 'missing';

describe('computeRunTimeline — a run that waits on the person', () => {
  it('is open, and no later step is ticked, when the planner could not map the words', () => {
    const timeline = computeRunTimeline(UNMAPPABLE_EVENTS);
    expect(timeline.closed).toBe(false);
    expect(timeline.awaitingUser).toBe(true);
    expect(timeline.cancelledByUser).toBe(false);
    expect(statusOf(timeline, 'planning')).toBe('denied');
    expect(statusOf(timeline, 'plan_review')).toBe('active');
    for (const id of ['delegation', 'nvg_wall', 'agent_response', 'compile', 'final_response']) {
      expect(statusOf(timeline, id)).toBe('pending');
    }
    expect(statusOf(timeline, 'run_closed')).toBe('pending');
  });

  it("does not read the planner's request for a decision as a model-tier review", () => {
    const timeline = computeRunTimeline(UNMAPPABLE_EVENTS);
    expect(timeline.pendingCheckback).toBeNull();
    expect(timeline.failure?.stageId).toBe('planning');
    expect(timeline.failure?.code).toBe('unmappable_request');
  });

  it('still reads a model-tier review, and waits on the person for it', () => {
    const timeline = computeRunTimeline([
      ev('run_opened', {}, '2026-12-14T00:00:00.000Z'),
      ev('plan_created', { planId: 'p1' }, '2026-12-14T00:00:01.000Z'),
      ev(
        'plan_checkback_required',
        {
          planDigest: 'd1',
          primaryTier: 'frontier_general',
          primaryHealthy: false,
          alternativeTier: 'local_general',
          message: 'No healthy endpoints available within your model-tier ceiling.',
        },
        '2026-12-14T00:00:02.000Z'
      ),
    ]);
    expect(timeline.pendingCheckback?.alternativeTier).toBe('local_general');
    expect(timeline.awaitingUser).toBe(true);
    expect(timeline.closed).toBe(false);
  });

  it('an event type the page does not know never closes the run or ticks a later step', () => {
    const timeline = computeRunTimeline([
      ev('run_opened', {}, '2026-12-14T00:00:00.000Z'),
      ev('plan_created', { planId: 'p1' }, '2026-12-14T00:00:01.000Z'),
      ev('future_event_type_we_dont_know_about', {}, '2026-12-14T00:00:02.000Z'),
    ]);
    expect(timeline.closed).toBe(false);
    expect(timeline.awaitingUser).toBe(false);
    for (const id of ['delegation', 'nvg_wall', 'agent_response', 'compile', 'final_response']) {
      expect(statusOf(timeline, id)).toBe('pending');
    }
    expect(statusOf(timeline, 'run_closed')).toBe('pending');
  });

  it('reads Cancel Run as closed by the person, not as an error', () => {
    const timeline = computeRunTimeline([
      ...UNMAPPABLE_EVENTS,
      ev(
        'user_cancelled_run',
        { reason: 'user_cancelled_after_checkback', source: 'plan_checkback_modal' },
        '2026-12-14T00:00:09.000Z'
      ),
    ]);
    expect(timeline.closed).toBe(true);
    expect(timeline.awaitingUser).toBe(false);
    expect(timeline.cancelledByUser).toBe(true);
    const closed = timeline.stages.find(s => s.id === 'run_closed');
    expect(closed?.status).toBe('complete');
    expect(closed?.detailLines).toEqual(['Cancelled by you']);
    expect(statusOf(timeline, 'plan_review')).toBe('skipped');
  });

  it('a run that completed is not waiting and was not cancelled', () => {
    const timeline = computeRunTimeline(SUCCESS_EVENTS);
    expect(timeline.awaitingUser).toBe(false);
    expect(timeline.cancelledByUser).toBe(false);
  });
});

// The event sequence the live ledger holds for a governed action whose
// connector refused the payload (run 758e674a, 2026-12-14).
const NXS_FAILED_EVENTS: RunEvent[] = [
  ev('run_opened', {}, '2026-12-14T00:00:00.000Z'),
  ev('planner_plan_trace', {}, '2026-12-14T00:00:00.100Z'),
  ev('plan_created', { planId: 'p1', nodeCount: 1 }, '2026-12-14T00:00:00.200Z'),
  ev('plan_confirmed', { planId: 'p1' }, '2026-12-14T00:00:00.300Z'),
  ev('orchestrator_dispatched', { selectedAgentCount: 1 }, '2026-12-14T00:00:00.400Z'),
  ev('delegation_issued', { delegationId: 'd1' }, '2026-12-14T00:00:00.500Z'),
  ev('node_dispatched', { nodeId: 'n1' }, '2026-12-14T00:00:00.600Z'),
  ev(
    'nxs_action',
    { verb: 'search', target: 'sales-finance', finalOutcome: 'error_dispatch' },
    '2026-12-14T00:00:00.700Z'
  ),
  ev('partial_result', { sourceType: 'nxs_execution_result' }, '2026-12-14T00:00:00.800Z'),
  ev(
    'node_failed',
    {
      nodeId: 'n1',
      failureReason:
        'nxs_dispatch_failed: error_dispatch (gate_06_execution: INVALID_PAYLOAD: [postgres:sales-finance] denied: invalid payload shape)',
    },
    '2026-12-14T00:00:00.900Z'
  ),
  ev('dag_step_error', { reason: 'no_compile_eligible_nodes' }, '2026-12-14T00:00:01.000Z'),
  ev('compile_not_applicable', { reason: 'no_eligible_results' }, '2026-12-14T00:00:01.100Z'),
  ev(
    'final_response',
    { outcome: 'no_eligible_results', payload: null },
    '2026-12-14T00:00:01.200Z'
  ),
  ev(
    'run_closed',
    { closeReason: 'compile_not_applicable', finalOutcome: 'no_eligible_results' },
    '2026-12-14T00:00:01.300Z'
  ),
];

describe('computeRunTimeline — a governed action (NXS), not a model call', () => {
  it('names the step for what ran: the action gates, not the model wall', () => {
    const timeline = computeRunTimeline(NXS_FAILED_EVENTS);
    expect(timeline.stages.find(s => s.id === 'nvg_wall')?.label).toBe(
      'NXS gates — Governed action'
    );
    const model = computeRunTimeline(SUCCESS_EVENTS);
    expect(model.stages.find(s => s.id === 'nvg_wall')?.label).toBe('NVG Wall — Model invocation');
  });

  it('carries the gate or connector reason, and says the failure came through NXS', () => {
    const timeline = computeRunTimeline(NXS_FAILED_EVENTS);
    expect(timeline.failure?.stageId).toBe('nvg_wall');
    expect(timeline.failure?.code).toBe('nxs_dispatch_failed');
    expect(timeline.failure?.message).toContain('INVALID_PAYLOAD');
    expect(timeline.failure?.viaNxs).toBe(true);
  });

  it('does not tick Governed Response when the run produced none', () => {
    const timeline = computeRunTimeline(NXS_FAILED_EVENTS);
    const final = timeline.stages.find(s => s.id === 'final_response');
    expect(final?.status).toBe('skipped');
    expect(final?.detailLines).toEqual(['No governed response: no_eligible_results']);
    expect(timeline.finalResponseBody).toBeNull();
  });

  it('a model-wall refusal is not marked as coming through NXS', () => {
    const timeline = computeRunTimeline([
      ev('run_opened', {}, '2026-12-14T00:00:00.000Z'),
      ev('plan_created', { planId: 'p1' }, '2026-12-14T00:00:01.000Z'),
      ev('node_dispatched', { nodeId: 'n1' }, '2026-12-14T00:00:02.000Z'),
      ev(
        'node_failed',
        { failureReason: 'nvg_denied: ceiling exceeded', governanceDenied: true },
        '2026-12-14T00:00:03.000Z'
      ),
    ]);
    expect(timeline.failure?.viaNxs).toBe(false);
    expect(timeline.stages.find(s => s.id === 'nvg_wall')?.label).toBe(
      'NVG Wall — Model invocation'
    );
  });
});

describe('computeRunTimeline — pendingPlannerCheckback extraction', () => {
  const PLANNER_CHECKBACK_PAYLOAD = {
    reason: 'no_capable_agent',
    reasonDetail: 'preflight_preferred_agents_insufficient: update:record:internal',
    missingCapabilities: ['update:record:internal'],
    rejectedSelectedAgentIds: ['00000000-0000-4000-8000-0000000000a2'],
    recommendedSelectedAgentIds: ['00000000-0000-4000-8000-0000000000a1'],
    alternativesByCapability: {
      'update:record:internal': [
        {
          agentId: '00000000-0000-4000-8000-0000000000a1',
          capability: 'update:record:internal',
          reason: 'warehouse-agent has update:record:internal',
        },
      ],
    },
  };

  it('extracts the planner-checkback payload when present in plan_checkback_sent.detail', () => {
    const events: RunEvent[] = [
      ev('run_opened', { promptDigest: 'abc' }, '2026-05-13T00:00:00.000Z'),
      ev('planner_infeasible', { reason: 'no_capable_agent' }, '2026-05-13T00:00:01.000Z'),
      ev(
        'plan_checkback_sent',
        {
          reason: 'no_capable_agent',
          checkbackPayload: PLANNER_CHECKBACK_PAYLOAD,
        },
        '2026-05-13T00:00:02.000Z'
      ),
    ];
    const timeline = computeRunTimeline(events);
    expect(timeline.pendingPlannerCheckback).not.toBeNull();
    expect(timeline.pendingPlannerCheckback?.reason).toBe('no_capable_agent');
    expect(timeline.pendingPlannerCheckback?.missingCapabilities).toEqual([
      'update:record:internal',
    ]);
    expect(timeline.pendingPlannerCheckback?.recommendedSelectedAgentIds).toEqual([
      '00000000-0000-4000-8000-0000000000a1',
    ]);
  });

  it('returns null when plan_checkback_sent lacks checkbackPayload (legacy NVG-tier shape)', () => {
    // Legacy NVG-tier checkback events only carry `{ planId }` in
    // detail. The extractor MUST NOT mistake these for planner-level
    // checkbacks (they go through the `pendingCheckback` path instead).
    const events: RunEvent[] = [
      ev('run_opened', { promptDigest: 'abc' }, '2026-05-13T00:00:00.000Z'),
      ev('plan_created', { planId: 'p1' }, '2026-05-13T00:00:01.000Z'),
      ev('plan_checkback_sent', { planId: 'p1' }, '2026-05-13T00:00:02.000Z'),
    ];
    const timeline = computeRunTimeline(events);
    expect(timeline.pendingPlannerCheckback).toBeNull();
  });

  it('clears the pending planner checkback when plan_created arrives after', () => {
    const events: RunEvent[] = [
      ev('run_opened', { promptDigest: 'abc' }, '2026-05-13T00:00:00.000Z'),
      ev('planner_infeasible', { reason: 'no_capable_agent' }, '2026-05-13T00:00:01.000Z'),
      ev(
        'plan_checkback_sent',
        { reason: 'no_capable_agent', checkbackPayload: PLANNER_CHECKBACK_PAYLOAD },
        '2026-05-13T00:00:02.000Z'
      ),
      // Operator accepts suggestions → new run opens → plan_created
      // on the new run flows back into the SAME events array via the
      // workspace shell. The extractor clears the pending state.
      ev('plan_created', { planId: 'p2' }, '2026-05-13T00:00:03.000Z'),
    ];
    const timeline = computeRunTimeline(events);
    expect(timeline.pendingPlannerCheckback).toBeNull();
  });

  it('clears when run_closed arrives after the checkback', () => {
    const events: RunEvent[] = [
      ev('run_opened', { promptDigest: 'abc' }, '2026-05-13T00:00:00.000Z'),
      ev('planner_infeasible', { reason: 'no_capable_agent' }, '2026-05-13T00:00:01.000Z'),
      ev(
        'plan_checkback_sent',
        { reason: 'no_capable_agent', checkbackPayload: PLANNER_CHECKBACK_PAYLOAD },
        '2026-05-13T00:00:02.000Z'
      ),
      ev('run_closed', { closeReason: 'user_cancelled' }, '2026-05-13T00:00:03.000Z'),
    ];
    const timeline = computeRunTimeline(events);
    expect(timeline.pendingPlannerCheckback).toBeNull();
  });

  it('clears when user_cancelled_run arrives after the checkback (Cancel-Run path)', () => {
    const events: RunEvent[] = [
      ev('run_opened', { promptDigest: 'abc' }, '2026-05-13T00:00:00.000Z'),
      ev('planner_infeasible', { reason: 'no_capable_agent' }, '2026-05-13T00:00:01.000Z'),
      ev(
        'plan_checkback_sent',
        { reason: 'no_capable_agent', checkbackPayload: PLANNER_CHECKBACK_PAYLOAD },
        '2026-05-13T00:00:02.000Z'
      ),
      // HL#4 canonical event name; legacy `run_cancelled` alias removed
      // from RunEventType 2026-05-23 (fix-spec post-consolidation).
      ev(
        'user_cancelled_run',
        { reason: 'user_cancelled_after_checkback' },
        '2026-05-13T00:00:03.000Z'
      ),
    ];
    const timeline = computeRunTimeline(events);
    expect(timeline.pendingPlannerCheckback).toBeNull();
  });

  it('returns null when no plan_checkback_sent has ever fired', () => {
    const events: RunEvent[] = [
      ev('run_opened', { promptDigest: 'abc' }, '2026-05-13T00:00:00.000Z'),
      ev('plan_created', { planId: 'p1' }, '2026-05-13T00:00:01.000Z'),
    ];
    const timeline = computeRunTimeline(events);
    expect(timeline.pendingPlannerCheckback).toBeNull();
  });

  // AMEND-nexus-planner-chat-tier-v0-2-0.md §3.10 — chat-tier rejections
  // surface the same RejectionCheckbackPayload shape Branch 3 uses. The
  // reducer is payload-shape-agnostic; this test pins that behavior so a
  // future change can't accidentally specialize the chat path.
  it('extracts chat-tier checkback (synthesize:content missing) the same way as Branch 3', () => {
    const CHAT_CHECKBACK_PAYLOAD = {
      reason: 'no_capable_agent',
      reasonDetail:
        'chat tier requires agent with synthesize capability; agent <id> capabilities: [read:record:single]',
      missingCapabilities: ['synthesize:content'],
      rejectedSelectedAgentIds: ['00000000-0000-4000-a000-000000000031'],
      recommendedSelectedAgentIds: ['00000000-0000-4000-a000-000000000004'],
      alternativesByCapability: {
        'synthesize:content': [
          {
            agentId: '00000000-0000-4000-a000-000000000004',
            capability: 'synthesize:content',
            reason: 'agent 00000000-0000-4000-a000-000000000004 has synthesize in capabilities',
          },
        ],
      },
    };
    const events: RunEvent[] = [
      ev('run_opened', { promptDigest: 'abc' }, '2026-05-13T00:00:00.000Z'),
      ev('planner_infeasible', { reason: 'no_capable_agent' }, '2026-05-13T00:00:01.000Z'),
      ev(
        'plan_checkback_sent',
        { reason: 'no_capable_agent', checkbackPayload: CHAT_CHECKBACK_PAYLOAD },
        '2026-05-13T00:00:02.000Z'
      ),
    ];
    const timeline = computeRunTimeline(events);
    expect(timeline.pendingPlannerCheckback).not.toBeNull();
    expect(timeline.pendingPlannerCheckback?.missingCapabilities).toEqual(['synthesize:content']);
    expect(timeline.pendingPlannerCheckback?.recommendedSelectedAgentIds).toEqual([
      '00000000-0000-4000-a000-000000000004',
    ]);
  });
});
