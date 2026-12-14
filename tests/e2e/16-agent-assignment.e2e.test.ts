/**
 * tests/e2e/16-agent-assignment.e2e.test.ts
 * AMEND-nexus-planner-agent-assignment-v0-1-0 Laws 1, 2, 4.
 *
 * What a person does in the workspace: types a data request and, or not,
 * picks an agent. The pick decides who does the work. It never turns a
 * data request into a model-only answer, and the work never goes to an
 * agent that may not touch the system.
 *
 * No sub-tasks are sent: the planner derives them from the words, as it
 * does for the workspace page.
 *
 * Scope: these tests prove the request reaches NXS, is allowed, and is
 * handed to the right system's connector as the right agent. They do not
 * assert rows come back: the Postgres connector accepts SQL only and
 * nothing yet turns a template action into SQL (friction log F-28, open).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { bootHarness, type E2EHarness } from './harness.js';

const SALES_AGENT = '00000000-0000-4000-a000-000000000031';
const WAREHOUSE_AGENT = '00000000-0000-4000-a000-000000000041';
const DEFAULT_AGENT = '00000000-0000-4000-a000-000000000004';
const PROMPT = 'Search sales records for customer orders';

type LedgerEvent = { eventType: string; actorId?: string; detail: Record<string, unknown> };

const ofType = (events: ReadonlyArray<LedgerEvent>, type: string): LedgerEvent[] =>
  events.filter(e => e.eventType === type);

/** The plan's nodes as the ledger recorded them at dispatch. */
function dispatchedNodes(events: ReadonlyArray<LedgerEvent>): Record<string, unknown>[] {
  return ofType(events, 'node_dispatched').map(e => e.detail);
}

describe('E2E Category 16 — picking an agent keeps the data path', () => {
  let h: E2EHarness;
  let jwt: string;

  beforeAll(async () => {
    h = await bootHarness();
    jwt = await h.jwtFor('sr_analyst');
  }, 180_000);

  afterAll(async () => {
    await h?.shutdown();
  });

  const run = async (
    agents: string[]
  ): Promise<Awaited<ReturnType<E2EHarness['waitForRunClosed']>>> => {
    const { runId } = await h.createRun(jwt, {
      workspaceSocketId: 'reference-workspace',
      promptMode: 'free_text',
      prompt: PROMPT,
      agents,
    });
    return h.waitForRunClosed(jwt, runId, { timeoutMs: 120_000 });
  };

  it('E2E-160 sales agent picked: the request reaches NXS on sales-finance, as that agent', async () => {
    const snap = await run([SALES_AGENT]);
    const events = snap.ledgerEvents as ReadonlyArray<LedgerEvent>;
    const types = events.map(e => e.eventType);
    expect(types, 'planner accepted the pick').toContain('plan_created');

    const trace = ofType(events, 'planner_plan_trace')[0]?.detail;
    expect(trace?.['branch']).toBe('preflight_preferred_agents');
    expect(trace?.['selectedTemplate']).toBe('workflow_sales_search_records_v1');

    const nodes = dispatchedNodes(events);
    expect(nodes, 'one node dispatched').toHaveLength(1);
    expect(nodes[0]?.['agentId']).toBe(SALES_AGENT);
    // Whatever comes back is the connector's, never a model's.
    const sources = ofType(events, 'partial_result').map(e => e.detail['sourceType']);
    expect(sources, 'no model-only answer').not.toContain('nvg_result');

    const actions = ofType(events, 'nxs_action');
    expect(actions.length, 'the action went through NXS').toBeGreaterThan(0);
    expect(actions[0]?.detail).toMatchObject({
      verb: 'search',
      target: 'sales-finance',
      policyOutcome: 'allow',
    });
  });

  it('E2E-161 no agent picked: the work goes to the agent of that system, not the first capable one', async () => {
    const snap = await run([]);
    const events = snap.ledgerEvents as ReadonlyArray<LedgerEvent>;
    expect(events.map(e => e.eventType)).not.toContain('delegation_empty_intersection');

    const nodes = dispatchedNodes(events);
    expect(nodes).toHaveLength(1);
    expect(nodes[0]?.['agentId'], 'not the default agent (stub only)').not.toBe(DEFAULT_AGENT);
    expect(nodes[0]?.['agentId']).toBe(SALES_AGENT);
    expect(ofType(events, 'nxs_action').length).toBeGreaterThan(0);
  });

  it('E2E-162 the wrong agent picked: refused before anything runs, with the agent that can', async () => {
    const snap = await run([WAREHOUSE_AGENT]);
    const events = snap.ledgerEvents as ReadonlyArray<LedgerEvent>;
    const types = events.map(e => e.eventType);
    expect(types).toContain('planner_infeasible');
    expect(types, 'nothing was dispatched').not.toContain('node_dispatched');
    expect(types, 'nothing reached NXS').not.toContain('nxs_action');

    const refusal = JSON.stringify(ofType(events, 'planner_infeasible')[0]?.detail);
    expect(refusal).toContain('search:data on sales-finance');

    const checkback = ofType(events, 'plan_checkback_sent')[0]?.detail;
    expect(JSON.stringify(checkback), 'the sales agent is offered').toContain(SALES_AGENT);
  });
});
