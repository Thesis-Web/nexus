// packages/orch-ref/src/plan-ceiling-check.test.ts
//
// Every plan, whatever produced it (prompt, preferred agents, or a plan the
// caller sent), is checked by the orchestrator before anything runs: each
// node must sit inside the user's ceiling for this run AND inside the spec of
// the agent it is assigned to. NXS runs only nodes the orchestrator built
// (Hard Law #5); a caller's node passes through only if it meets the
// permissions of that user and that agent (owner ruling 2026-12-14).

import { describe, it, expect } from 'vitest';
import type {
  AgentCapabilityEntry,
  AgentRegistryReader,
  ExecutionPlan,
  NonEmpty,
  PlanNode,
  Uuid,
} from '@nexus/contracts';
import { checkPlanWithinCeiling } from './plan-ceiling-check.js';
import type { RunCeiling } from './run-ceiling.js';

const SALES_AGENT = '00000000-0000-4000-a000-0000000000a1' as Uuid;
const WAREHOUSE_AGENT = '00000000-0000-4000-a000-0000000000a2' as Uuid;
const OFF_AGENT = '00000000-0000-4000-a000-0000000000a3' as Uuid;

function agent(
  agentId: Uuid,
  capabilities: string[],
  allowedSystems: string[],
  enabled = true
): AgentCapabilityEntry {
  return {
    agentId,
    actorClass: 'SUPERVISED_AGENT' as NonEmpty,
    capabilities: capabilities as NonEmpty[],
    allowedSystems: allowedSystems as NonEmpty[],
    octTier: 'internal' as NonEmpty,
    environment: 'reference' as NonEmpty,
    enabled,
  };
}

const AGENTS = [
  agent(SALES_AGENT, ['search:data', 'read:record:bulk', 'synthesize'], ['sales-finance']),
  agent(WAREHOUSE_AGENT, ['search:data', 'update:record:internal'], ['warehouse']),
  agent(OFF_AGENT, ['search:data'], ['sales-finance'], false),
];

function registry(agents: AgentCapabilityEntry[] = AGENTS): AgentRegistryReader {
  return {
    async findByCapability(cap) {
      return agents.filter(a => a.capabilities.includes(cap));
    },
    async getById(id) {
      return agents.find(a => a.agentId === id) ?? null;
    },
    async listVisible() {
      return [];
    },
  };
}

function nxsNode(agentId: Uuid, capability: string, system: string, key = 'n1'): PlanNode {
  return {
    nodeId: '00000000-0000-4000-a000-00000000ff01' as Uuid,
    planOrderIndex: 0,
    agentId,
    taskSummary: 'step' as NonEmpty,
    requiresNvg: false,
    requiresNxs: true,
    nodeType: 'nxs_dispatch',
    declaredRiskHint: null as never,
    expectedOutputSlots: ['rows' as NonEmpty],
    timeoutMs: 1000,
    subTaskKey: key as NonEmpty,
    actionTemplate: {
      capability: capability as NonEmpty,
      target: {
        system: system as NonEmpty,
        resourceType: 'record' as NonEmpty,
        resourceScope: 'bulk' as NonEmpty,
      },
      rawPayload: { sql: 'SELECT 1 FROM sales_orders' },
    },
  };
}

function nvgNode(agentId: Uuid, key = 'n2'): PlanNode {
  return {
    ...nxsNode(agentId, 'synthesize', 'none', key),
    requiresNvg: true,
    requiresNxs: false,
    nodeType: 'nvg_dispatch',
    actionTemplate: null,
  };
}

function plan(nodes: PlanNode[]): ExecutionPlan {
  return { nodes } as unknown as ExecutionPlan;
}

const MANAGER: RunCeiling = {
  capabilities: ['search:data', 'read:record:bulk', 'synthesize'] as NonEmpty[],
  systems: ['sales-finance', 'warehouse'] as NonEmpty[],
};

describe('checkPlanWithinCeiling — the orchestrator checks every node before anything runs', () => {
  it('passes a node inside the user ceiling and inside its agent', async () => {
    const r = await checkPlanWithinCeiling(
      plan([nxsNode(SALES_AGENT, 'search:data', 'sales-finance')]),
      MANAGER,
      registry()
    );
    expect(r.ok).toBe(true);
  });

  it('refuses an NXS node whose capability is outside the user ceiling', async () => {
    const r = await checkPlanWithinCeiling(
      plan([nxsNode(WAREHOUSE_AGENT, 'update:record:internal', 'warehouse')]),
      MANAGER,
      registry()
    );
    expect(r).toMatchObject({ ok: false, reason: 'capability_outside_ceiling', nodeKey: 'n1' });
  });

  it('refuses an NXS node whose system is outside the user ceiling', async () => {
    const analyst: RunCeiling = { ...MANAGER, systems: ['sales-finance'] as NonEmpty[] };
    const r = await checkPlanWithinCeiling(
      plan([nxsNode(WAREHOUSE_AGENT, 'search:data', 'warehouse')]),
      analyst,
      registry()
    );
    expect(r).toMatchObject({ ok: false, reason: 'capability_outside_ceiling', nodeKey: 'n1' });
  });

  it('refuses an NXS node whose capability its agent does not hold', async () => {
    const r = await checkPlanWithinCeiling(
      plan([nxsNode(WAREHOUSE_AGENT, 'read:record:bulk', 'warehouse')]),
      MANAGER,
      registry()
    );
    expect(r).toMatchObject({ ok: false, reason: 'no_capable_agent', nodeKey: 'n1' });
  });

  it('refuses an NXS node on a system its agent does not list', async () => {
    const r = await checkPlanWithinCeiling(
      plan([nxsNode(SALES_AGENT, 'search:data', 'warehouse')]),
      MANAGER,
      registry()
    );
    expect(r).toMatchObject({ ok: false, reason: 'no_capable_agent', nodeKey: 'n1' });
  });

  it('refuses an NXS node without an action template', async () => {
    const node = { ...nxsNode(SALES_AGENT, 'search:data', 'sales-finance'), actionTemplate: null };
    const r = await checkPlanWithinCeiling(plan([node]), MANAGER, registry());
    expect(r).toMatchObject({ ok: false, reason: 'malformed_request', nodeKey: 'n1' });
  });

  it('refuses a node whose agent is not registered', async () => {
    const ghost = '00000000-0000-4000-a000-0000000000ff' as Uuid;
    const r = await checkPlanWithinCeiling(plan([nvgNode(ghost)]), MANAGER, registry());
    expect(r).toMatchObject({ ok: false, reason: 'no_capable_agent', nodeKey: 'n2' });
  });

  it('refuses a node whose agent is disabled', async () => {
    const r = await checkPlanWithinCeiling(plan([nvgNode(OFF_AGENT)]), MANAGER, registry());
    expect(r).toMatchObject({ ok: false, reason: 'no_capable_agent', nodeKey: 'n2' });
  });

  it('refuses a node whose agent holds nothing inside the user ceiling', async () => {
    const janitor: RunCeiling = {
      capabilities: ['read:record:single'] as NonEmpty[],
      systems: [] as NonEmpty[],
    };
    const r = await checkPlanWithinCeiling(plan([nvgNode(SALES_AGENT)]), janitor, registry());
    expect(r).toMatchObject({ ok: false, reason: 'capability_outside_ceiling', nodeKey: 'n2' });
  });

  it('an empty ceiling admits no node at all', async () => {
    const none: RunCeiling = { capabilities: [], systems: [] };
    const r = await checkPlanWithinCeiling(
      plan([nxsNode(SALES_AGENT, 'search:data', 'sales-finance')]),
      none,
      registry()
    );
    expect(r.ok).toBe(false);
  });

  it('checks every node: one bad node refuses the whole plan', async () => {
    const r = await checkPlanWithinCeiling(
      plan([
        nxsNode(SALES_AGENT, 'search:data', 'sales-finance', 'good'),
        nxsNode(SALES_AGENT, 'search:data', 'warehouse', 'bad'),
      ]),
      MANAGER,
      registry()
    );
    expect(r).toMatchObject({ ok: false, nodeKey: 'bad' });
  });
});
