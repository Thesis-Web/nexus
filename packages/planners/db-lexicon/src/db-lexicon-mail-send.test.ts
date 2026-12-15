// packages/planners/db-lexicon/src/db-lexicon-mail-send.test.ts
// AMEND-nexus-lexicon-operation-forms-v0-1-0 (DRAFT, pending owner
// ratification) §3 — the Mailpit instance, through the real signed lexicon
// fixtures: "send … email" plans the compose-and-send template, and the NXS
// node carries the payload the Mailpit connector takes ({ from, to,
// subject, body }), written by the planner from the lexicon's operation
// form; the body comes from the NVG node by the declared slot.
//
// Fix spec NEXUS-FIX-SPEC-POST-CONSOLIDATION-2026-05-23 §5.6 Tests 2–3 at
// the planner: the user with mail rights gets the send; the user without
// them gets no plan.

import { beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { canonicalize } from '@nexus/runtime-utils';
import type {
  AgentCapabilityEntry,
  ExecutionPlan,
  IsoTimestamp,
  NonEmpty,
  NormalPlannerRequest,
  PlanRejection,
  PlannerContext,
  Sha256Hex,
  Uuid,
} from '@nexus/contracts';
import { DbLexiconTransformerPlanner } from './db-lexicon-planner.js';
import { loadLexiconFixtures } from './internal/fixture-loader.js';

const FIXTURE_ROOT = 'fixtures/planner/db-lexicon';
const DEV_PUBLIC_KEY = 'zlwFwfovYQTY85H2DIy1jbFgBpNP868RH0As5bbLb4A';
const ORCHESTRATOR_ACTOR_ID = '00000000-0000-4000-a000-000000000001' as Uuid;
const CHAT_AGENT_ID = '00000000-0000-4000-8000-0000000000e1' as Uuid;
const MAIL_AGENT_ID = '00000000-0000-4000-8000-0000000000e2' as Uuid;

/** Writes text; touches no system. */
const CHAT_AGENT: AgentCapabilityEntry = {
  agentId: CHAT_AGENT_ID,
  actorClass: 'SUPERVISED_AGENT' as NonEmpty,
  capabilities: ['synthesize:content' as NonEmpty],
  allowedSystems: ['stub' as NonEmpty],
  octTier: 'OCT-OPEN' as NonEmpty,
  environment: 'reference' as NonEmpty,
  enabled: true,
};

/** Fix spec §5.4 step 4: the mail agent, compose/read email on mailpit-local. */
const MAIL_AGENT: AgentCapabilityEntry = {
  agentId: MAIL_AGENT_ID,
  actorClass: 'SUPERVISED_AGENT' as NonEmpty,
  capabilities: ['send:message:external' as NonEmpty, 'read:record:bulk' as NonEmpty],
  allowedSystems: ['mailpit-local' as NonEmpty],
  octTier: 'OCT-OPEN' as NonEmpty,
  environment: 'reference' as NonEmpty,
  enabled: true,
};

const AGENTS = [CHAT_AGENT, MAIL_AGENT];

/** The run ceiling of a user who holds what is listed, nothing more. */
function contextFor(capabilities: string[], systems: string[]): PlannerContext {
  return {
    registry: {
      async findByCapability(capability: NonEmpty): Promise<AgentCapabilityEntry[]> {
        return AGENTS.filter(a => a.capabilities.includes(capability));
      },
      async getById(agentId: Uuid): Promise<AgentCapabilityEntry | null> {
        return AGENTS.find(a => a.agentId === agentId) ?? null;
      },
      async listVisible(): Promise<AgentCapabilityEntry[]> {
        return AGENTS;
      },
    },
    capabilityCeiling: capabilities as NonEmpty[],
    allowedSystems: systems as NonEmpty[],
    maxSplitDepth: 3,
  };
}

/** sr_manager: email on mailpit-local, and writing text. */
const MAIL_USER = contextFor(
  ['synthesize:content', 'send:message:external', 'read:record:bulk'],
  ['mailpit-local', 'stub']
);
/** intern: writing text, no mail system. */
const INTERN = contextFor(['synthesize:content'], ['stub']);

function request(prompt: string, picks: Uuid[] = []): NormalPlannerRequest {
  return {
    tier: 'normal',
    runId: '00000000-0000-4000-8000-0000000000c9' as Uuid,
    userId: 'test-user' as NonEmpty,
    principalId: '00000000-0000-4000-8000-0000000000b9' as Uuid,
    prompt: prompt as NonEmpty,
    selectedAgentIds: picks,
    requiredCapabilities: [],
    edgeHints: [],
    workspaceSocketId: 'workspace-ref' as NonEmpty,
    planCheckbackRequested: false,
    enteredAt: '2026-12-14T00:00:00.000Z' as IsoTimestamp,
    preferredEndpointId: null,
    subTasks: null,
    subTaskEdges: null,
    checkbackSourceRunId: null,
  };
}

const computeDigest = (obj: unknown): Sha256Hex =>
  createHash('sha256').update(canonicalize(obj), 'utf-8').digest('hex') as Sha256Hex;

let planner: DbLexiconTransformerPlanner;

beforeAll(async () => {
  const tables = await loadLexiconFixtures({
    fixtureRoot: FIXTURE_ROOT,
    controlPlanePublicKey: DEV_PUBLIC_KEY,
  });
  planner = new DbLexiconTransformerPlanner(tables, computeDigest, ORCHESTRATOR_ACTOR_ID);
});

const SEND =
  'Send a confirmation email to owner@nexlabco.test from notifications@nexlabco.test about the rollout.';

describe('Mailpit send — the planner writes the node from the lexicon', () => {
  it('plans compose (NVG) then send (NXS on mailpit-local), each by an agent that may do it', async () => {
    const result = await planner.plan(request(SEND), MAIL_USER);
    expect('rejected' in result, JSON.stringify(result)).toBe(false);
    const plan = result as ExecutionPlan;
    expect(plan.nodes.map(n => [n.subTaskKey, n.nodeType, n.agentId])).toEqual([
      ['compose_message_body', 'nvg_dispatch', CHAT_AGENT_ID],
      ['send_composed_message', 'nxs_dispatch', MAIL_AGENT_ID],
    ]);
    expect(planner.getLastTrace()?.selectedIntent).toBe('mail.compose_send');
  });

  it('the NXS node carries the Mailpit payload; the body is bound to the NVG draft', async () => {
    const plan = (await planner.plan(request(SEND), MAIL_USER)) as ExecutionPlan;
    const send = plan.nodes.find(n => n.subTaskKey === 'send_composed_message');
    expect(send?.actionTemplate).toEqual({
      capability: 'send:message:external',
      target: { system: 'mailpit-local', resourceType: 'message', resourceScope: 'single' },
      rawPayload: {
        from: 'notifications@nexlabco.test',
        to: 'owner@nexlabco.test',
        subject: 'the rollout',
        body: '${slot:draft_body}',
      },
      slotBindings: [
        { fromSubTaskKey: 'compose_message_body', slotId: 'draft_body', payloadPath: 'body' },
      ],
    });
  });

  it('a prompt with no subject words sends with the lexicon literal subject', async () => {
    const plan = (await planner.plan(
      request(
        'Send a one-paragraph status email to support@nexlabco.test from admin@nexlabco.test summarising today.'
      ),
      MAIL_USER
    )) as ExecutionPlan;
    expect('rejected' in plan, JSON.stringify(plan)).toBe(false);
    const send = plan.nodes.find(n => n.subTaskKey === 'send_composed_message');
    expect(send?.actionTemplate?.rawPayload).toMatchObject({
      from: 'admin@nexlabco.test',
      to: 'support@nexlabco.test',
      subject: '',
    });
  });

  it('no sender in the words: no plan; the user is asked (Law 3), the field is named', async () => {
    const result = await planner.plan(request('Send a test email to ops@nexlabco.test'), MAIL_USER);
    expect('rejected' in result).toBe(true);
    const rejection = result as PlanRejection;
    expect(rejection.reason).toBe('unmappable_request');
    expect(rejection.reasonDetail).toContain('operation_form_missing_value: from');
    expect(planner.getLastTrace()?.selectedIntent).toBe('mail.compose_send');
  });

  it('drafting without the word send sends nothing (amendment §3 item 3)', async () => {
    const result = await planner.plan(
      request('Draft an email to owner@nexlabco.test from notifications@nexlabco.test'),
      MAIL_USER
    );
    expect('rejected' in result).toBe(true);
    expect((result as PlanRejection).reason).toBe('unmappable_request');
  });

  it('fix spec §5.6 Test 3: a user without the mail system gets no plan', async () => {
    const result = await planner.plan(request(SEND), INTERN);
    expect('rejected' in result).toBe(true);
    expect((result as PlanRejection).reason).toBe('no_capable_agent');
  });

  it('picking only the mail agent leaves the compose step without an agent', async () => {
    const result = await planner.plan(request(SEND, [MAIL_AGENT_ID]), MAIL_USER);
    expect('rejected' in result).toBe(true);
    expect((result as PlanRejection).reason).toBe('no_capable_agent');
  });

  it('picking both agents plans the same two nodes', async () => {
    const result = await planner.plan(request(SEND, [CHAT_AGENT_ID, MAIL_AGENT_ID]), MAIL_USER);
    expect('rejected' in result, JSON.stringify(result)).toBe(false);
    expect((result as ExecutionPlan).nodes.map(n => n.agentId)).toEqual([
      CHAT_AGENT_ID,
      MAIL_AGENT_ID,
    ]);
  });
});
