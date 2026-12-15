// packages/orch-ref/src/plan-ceiling-check.ts
//
// The orchestrator's check on every plan before anything runs, whatever
// produced the plan: the lexicon from a prompt, a preferred-agent preflight,
// or a plan the caller sent. NXS runs only nodes the orchestrator built
// (Hard Law #5, AMEND-nexus-planner-dispatch-correctness-v0-2-0 Q6); a
// caller's node passes through only if it meets the permissions of that
// user and that agent (owner ruling 2026-12-14).
//
// Pins: outline §B line 277 (the user's ceiling caps what the orch plans
// into this run), §6.1 step 6 line 915 (orch reads claims), §B the agent's
// runtime capabilities and visible target systems, line 137 (fail-closed).
//
// For every node:
//   - its agent is registered and enabled;
//   - its agent holds at least one capability inside the user's ceiling;
//   - an NXS node carries an action template whose capability is inside
//     the user's ceiling AND held by the agent, and whose system is inside
//     the user's ceiling AND listed by the agent. Equality only; no wildcard.

import type {
  AgentRegistryReader,
  ExecutionPlan,
  NonEmpty,
  PlanRejectionReason,
} from '@nexus/contracts';
import type { RunCeiling } from './run-ceiling.js';
import { isVisible } from './plan-assembly.js';

export type PlanCeilingCheck =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: Extract<
        PlanRejectionReason,
        'capability_outside_ceiling' | 'no_capable_agent' | 'malformed_request'
      >;
      readonly nodeKey: string;
      readonly detail: NonEmpty;
    };

function refuse(
  reason: Extract<
    PlanRejectionReason,
    'capability_outside_ceiling' | 'no_capable_agent' | 'malformed_request'
  >,
  nodeKey: string,
  detail: string
): PlanCeilingCheck {
  return { ok: false, reason, nodeKey, detail: detail as NonEmpty };
}

export async function checkPlanWithinCeiling(
  plan: ExecutionPlan,
  ceiling: RunCeiling,
  registry: AgentRegistryReader
): Promise<PlanCeilingCheck> {
  for (const node of plan.nodes) {
    const key = node.subTaskKey ?? node.nodeId;
    const agent = await registry.getById(node.agentId);
    if (!agent) {
      return refuse(
        'no_capable_agent',
        key,
        `step '${key}': agent ${node.agentId} is not registered`
      );
    }
    if (!agent.enabled) {
      return refuse('no_capable_agent', key, `step '${key}': agent ${node.agentId} is disabled`);
    }
    if (!isVisible(agent, ceiling.capabilities)) {
      return refuse(
        'capability_outside_ceiling',
        key,
        `step '${key}': agent ${node.agentId} holds no capability inside your ceiling`
      );
    }
    if (node.nodeType !== 'nxs_dispatch') continue;

    const template = node.actionTemplate;
    if (!template) {
      return refuse('malformed_request', key, `step '${key}': an NXS step has no action template`);
    }
    const { capability } = template;
    const { system } = template.target;
    if (!ceiling.capabilities.includes(capability)) {
      return refuse(
        'capability_outside_ceiling',
        key,
        `step '${key}': '${capability}' is outside your ceiling`
      );
    }
    if (!ceiling.systems.includes(system)) {
      return refuse(
        'capability_outside_ceiling',
        key,
        `step '${key}': system '${system}' is outside your ceiling`
      );
    }
    if (!agent.capabilities.includes(capability)) {
      return refuse(
        'no_capable_agent',
        key,
        `step '${key}': agent ${node.agentId} does not hold '${capability}'`
      );
    }
    if (!agent.allowedSystems.includes(system)) {
      return refuse(
        'no_capable_agent',
        key,
        `step '${key}': agent ${node.agentId} does not list system '${system}'`
      );
    }
  }
  return { ok: true };
}
