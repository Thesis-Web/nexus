/**
 * Gate 05 — Approval — unit tests
 * Spec: nexus-engineering-spec-v1-8-26.md §13.6
 * SOLVE-016: channelId is a string on ApprovalConfig — used directly.
 *
 * Key strategy:
 *   - loadControlPlaneKey() for the gate constructor (reads existing keys/dev.keypair.json)
 *   - @noble/ed25519 in-memory key for the approver response signature
 *     (avoids filesystem/CWD issues with generateApproverKeypair)
 */

import { describe, it, expect, vi } from 'vitest';
import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha512';
import { ApprovalGate } from '../gates/05-approval.gate.js';
import { loadControlPlaneKey } from '../crypto/key-manager.js';
import {
  DENIAL_CODE,
  OUTCOME_LABEL,
  APPROVAL_DECISION_LABEL,
  ACTION_VERB,
  type AgentAction,
  type PipelineContext,
  type ExecutionGrantTemplate,
  type ApprovalChannel,
  type ApprovalResponse,
  type RunLedgerEntry,
  type RunLedgerWriter,
} from '../types/index.js';

// @noble/ed25519 v2 requires sha512 setup for sync ops (we use async, but set it anyway)
ed.etc.sha512Sync = (...m: Parameters<typeof sha512>) => sha512(...m);

const NOW = new Date().toISOString();
const FUTURE = new Date(Date.now() + 300_000).toISOString();

function baseAction(): AgentAction {
  return {
    actionId: 'a-005',
    receivedAt: NOW,
    protocol: 'mcp/1.0',
    adapterVersion: 'v0.1.0',
    actorId: 'actor-001',
    principalId: 'p-001',
    sessionId: 's-001',
    delegationId: 'd-001',
    delegationSequence: 1,
    tool: 'send_message',
    rawVerb: 'send',
    rawTarget: '{}',
    rawPayload: {},
    intent: {
      objectiveSummary: 'send',
      triggeringSource: 'unknown',
      toolchainContext: 'test',
      modelId: null,
      modelConfidence: null,
      riskNote: null,
      extractedAt: NOW,
    },
    resolvedVerb: ACTION_VERB.SEND,
    resolvedCapability: 'send:message:internal',
    resolvedTarget: {
      system: 'stub',
      resourceType: 'message',
      resourceScope: 'single',
      environment: 'dev',
      externalFacing: false,
    } as never,
    resolvedDataClasses: [],
    resolvedRiskTier: 'high',
  };
}

function makeTemplate(channelId: string | null = 'cli'): ExecutionGrantTemplate {
  return {
    templateId: 'tpl-001',
    actionId: 'a-005',
    computedAt: NOW,
    capabilityId: 'send:message:internal',
    system: 'stub',
    environment: 'dev',
    expiryClass: 'action_scoped',
    expiresAt: FUTURE,
    maxUsageCount: 1,
    allowedPayloadFields: [],
    redactedPayloadFields: [],
    resourceBounds: {
      allowedResourceTypes: ['message'],
      maxRecords: 1,
      allowBulk: false,
      allowExternalFacing: false,
    },
    scopeDescriptor: 'test scope',
    credentialSubjectType: 'service',
    approvalConfig: channelId ? { channelId, timeoutSeconds: 60 } : null,
    approvalRequired: true,
    approvalLinkage: null,
    templateHash: 'testhash',
    templateFingerprint: 'testfingerprint',
    grantTemplateOutcome: OUTCOME_LABEL.REQUIRE_APPROVAL,
  } as unknown as ExecutionGrantTemplate;
}

function makeCtx(
  channel: ApprovalChannel | null,
  template: ExecutionGrantTemplate
): PipelineContext {
  const channelRegistry = {
    get: vi.fn().mockReturnValue(channel),
    register: vi.fn(),
    list: vi.fn(),
  };
  return {
    sessionId: 's-001',
    actor: {
      actorId: 'actor-001',
      actorClass: 'HUMAN',
      principalId: 'p-001',
      displayName: 'T',
      environment: 'dev',
      riskCeiling: 'high',
      octLevel: 'OCT-CONFIDENTIAL' as any,
      allowedSystems: ['stub'],
      registeredAt: NOW,
      owner: null,
      purpose: null,
      reviewCadence: null,
    },
    principal: {
      principalId: 'p-001',
      displayName: 'P',
      email: 'p@test.com',
      registeredAt: NOW,
      maxDelegableRiskTier: 'high',
      allowedSystems: ['stub'],
    },
    delegationContext: {
      delegationId: 'd-001',
      principalId: 'p-001',
      actorId: 'actor-001',
      parentDelegationId: null,
      chainDepth: 0,
      maxChainDepth: 3,
      allowedSystems: ['stub'],
      allowedCapabilities: ['send:message:internal'],
      forbiddenCapabilities: [],
      maxRiskTier: 'high',
      allowDownstreamPropagation: false,
      environment: 'dev',
      mintedAt: NOW,
      expiresAt: FUTURE,
      mintedBy: 'nexus-delegation-engine/v0.1.0',
      signature: 'sig',
    },
    delegationStore: { getById: vi.fn(), save: vi.fn(), listForActor: vi.fn() },
    grantTemplate: template,
    policyFile: null,
    approverRegistry: { getPublicKey: vi.fn().mockResolvedValue(null), register: vi.fn() },
    connectorRegistry: { get: vi.fn(), register: vi.fn(), list: vi.fn() },
    channelRegistry,
    threatLog: [],
    startedAt: NOW,
  } as unknown as PipelineContext;
}

describe('Gate 05 — Approval', () => {
  it('has gateId gate_05_approval and gateOrder 5', async () => {
    const kp = await loadControlPlaneKey();
    const gate = new ApprovalGate(kp);
    expect(gate.gateId).toBe('gate_05_approval');
    expect(gate.gateOrder).toBe(5);
    expect(gate.plane).toBe('control');
  });

  it('denies APPROVAL_CONFIG_MISSING when template has no approvalConfig', async () => {
    const kp = await loadControlPlaneKey();
    const gate = new ApprovalGate(kp);
    const template = makeTemplate(null);
    const result = await gate.evaluate(baseAction(), makeCtx(null, template), []);
    expect(result.decision.outcome).toBe('deny');
    expect(result.decision.denialCode).toBe(DENIAL_CODE.APPROVAL_CONFIG_MISSING);
  });

  it('denies APPROVAL_CHANNEL_NOT_FOUND when channel not registered', async () => {
    const kp = await loadControlPlaneKey();
    const gate = new ApprovalGate(kp);
    const template = makeTemplate('cli');
    const result = await gate.evaluate(baseAction(), makeCtx(null, template), []);
    expect(result.decision.outcome).toBe('deny');
    expect(result.decision.denialCode).toBe(DENIAL_CODE.APPROVAL_CHANNEL_NOT_FOUND);
  });

  it('denies APPROVAL_TIMEOUT when channel.awaitDecision returns null', async () => {
    const kp = await loadControlPlaneKey();
    const gate = new ApprovalGate(kp);
    const template = makeTemplate('cli');
    const channel: ApprovalChannel = {
      channelId: 'cli',
      channelVersion: 'v0.1.0',
      approverIds: ['p-approver-001'],
      dispatch: vi.fn().mockResolvedValue(undefined),
      awaitDecision: vi.fn().mockResolvedValue(null),
    };
    const result = await gate.evaluate(baseAction(), makeCtx(channel, template), []);
    expect(result.decision.outcome).toBe('deny');
    expect(result.decision.denialCode).toBe(DENIAL_CODE.APPROVAL_TIMEOUT);
  });

  it('passes when channel returns approved response with valid approver signature', async () => {
    const kp = await loadControlPlaneKey();
    const gate = new ApprovalGate(kp);
    const template = makeTemplate('cli');

    // Generate an in-memory Ed25519 key pair for the approver — avoids filesystem CWD issues
    const approverPrivBytes = ed.utils.randomPrivateKey();
    const approverPubBytes = await ed.getPublicKey(approverPrivBytes);
    const approverPubKey = Buffer.from(approverPubBytes).toString('base64url');

    // Build unsigned response body
    const approverId = 'approver-001';
    const respBodyForSigning: Omit<ApprovalResponse, 'signature'> = {
      approvalId: 'apr-001',
      decidedBy: approverId,
      decision: APPROVAL_DECISION_LABEL.APPROVED,
      decidedAt: NOW,
      channel: 'cli',
      note: null,
    };

    // Gate 05 canonicalizes body as: JSON.stringify(Object.fromEntries(Object.entries(body).sort()))
    const bodyStr = JSON.stringify(Object.fromEntries(Object.entries(respBodyForSigning).sort()));
    const sigBytes = await ed.sign(new TextEncoder().encode(bodyStr), approverPrivBytes);
    const signature = Buffer.from(sigBytes).toString('base64url');

    const response: ApprovalResponse = { ...respBodyForSigning, signature };

    const channel: ApprovalChannel = {
      channelId: 'cli',
      channelVersion: 'v0.1.0',
      approverIds: ['p-approver-001'],
      dispatch: vi.fn().mockResolvedValue(undefined),
      awaitDecision: vi.fn().mockResolvedValue(response),
    };

    const ctx = makeCtx(channel, template);
    // Mock approverRegistry to return our test approver's public key
    (ctx as Record<string, unknown>).approverRegistry = {
      getPublicKey: vi.fn().mockResolvedValue(approverPubKey),
      register: vi.fn(),
      principalOf: vi.fn(async (id: string) => `p-${id}`),
    };

    const result = await gate.evaluate(baseAction(), ctx, []);
    expect(result.decision.outcome).toBe('pass');
    expect(result.approvalResponse?.decision).toBe(APPROVAL_DECISION_LABEL.APPROVED);
  });

  it('denies APPROVAL_SIG_INVALID when approver is not registered (GATE05-001 P0 fix)', async () => {
    const kp = await loadControlPlaneKey();
    const gate = new ApprovalGate(kp);
    const template = makeTemplate('cli');

    // Unknown approver submits an APPROVED response — this MUST be denied
    const response: ApprovalResponse = {
      approvalId: 'apr-unknown',
      decision: APPROVAL_DECISION_LABEL.APPROVED,
      decidedBy: 'unknown-approver-evil',
      decidedAt: NOW,
      channel: 'cli',
      note: null,
      signature: 'forged-sig-does-not-matter',
    };

    const channel: ApprovalChannel = {
      channelId: 'cli',
      channelVersion: 'v0.1.0',
      approverIds: ['p-approver-001'],
      dispatch: vi.fn().mockResolvedValue(undefined),
      awaitDecision: vi.fn().mockResolvedValue(response),
    };

    const ctx = makeCtx(channel, template);
    // approverRegistry.getPublicKey returns null — approver not registered
    (ctx as Record<string, unknown>).approverRegistry = {
      getPublicKey: vi.fn().mockResolvedValue(null),
      register: vi.fn(),
    };

    const result = await gate.evaluate(baseAction(), ctx, []);
    expect(result.decision.outcome).toBe('deny');
    expect(result.decision.denialCode).toBe(DENIAL_CODE.APPROVAL_SIG_INVALID);
    expect(result.decision.reason).toContain('not registered');
    expect(result.approvalResponse?.decidedBy).toBe('unknown-approver-evil');
  });

  // ── Phase 5 canonical surface — gate_05_require_approval ──────────────
  it('emits gate_05_require_approval ledger event when about to await human decision (Phase 5)', async () => {
    const kp = await loadControlPlaneKey();

    const writes: RunLedgerEntry[] = [];
    const runLedger: RunLedgerWriter = {
      writeEvent: vi.fn(async (entry: RunLedgerEntry) => {
        writes.push(entry);
      }),
    };

    const gate = new ApprovalGate(kp, runLedger);
    const template = makeTemplate('cli');

    // Channel returns timeout so the gate path completes deterministically.
    // The Phase 5 emission must land BEFORE the eventual pass/deny.
    const channel: ApprovalChannel = {
      channelId: 'cli',
      channelVersion: 'v0.1.0',
      approverIds: ['p-approver-001'],
      dispatch: vi.fn().mockResolvedValue(undefined),
      awaitDecision: vi.fn().mockResolvedValue(null),
    };

    const action: AgentAction = { ...baseAction(), runId: 'run-phase5-001' as never };
    const result = await gate.evaluate(action, makeCtx(channel, template), []);

    // Decision-side: timeout deny is the gate's terminal result.
    expect(result.decision.outcome).toBe('deny');
    expect(result.decision.denialCode).toBe(DENIAL_CODE.APPROVAL_TIMEOUT);

    // Phase 5 surface: gate_05_require_approval fires AFTER dispatch and
    // BEFORE awaitDecision returns — regardless of the eventual outcome.
    const reqEvents = writes.filter(e => e.eventType === 'gate_05_require_approval');
    expect(reqEvents.length, 'exactly one gate_05_require_approval per gate evaluation').toBe(1);
    const ev = reqEvents[0]!;
    expect(ev.runId).toBe('run-phase5-001');
    expect(ev.actorId).toBe('actor-001');
    expect(ev.detail['approvalId']).toBeTruthy();
    expect(ev.detail['channelId']).toBe('cli');
    expect(ev.detail['timeoutMs']).toBe(60_000);
  });

  it('does NOT emit gate_05_require_approval when no runLedger is wired (backward-compat)', async () => {
    const kp = await loadControlPlaneKey();
    // Existing single-arg constructor must keep working — every threat test
    // and integration test constructs ApprovalGate this way.
    const gate = new ApprovalGate(kp);

    const channel: ApprovalChannel = {
      channelId: 'cli',
      channelVersion: 'v0.1.0',
      approverIds: ['p-approver-001'],
      dispatch: vi.fn().mockResolvedValue(undefined),
      awaitDecision: vi.fn().mockResolvedValue(null),
    };
    const template = makeTemplate('cli');
    const result = await gate.evaluate(baseAction(), makeCtx(channel, template), []);

    // Gate still produces the same pass/deny without a ledger wired.
    expect(result.decision.outcome).toBe('deny');
    expect(result.decision.denialCode).toBe(DENIAL_CODE.APPROVAL_TIMEOUT);
  });
});

// ── AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 (RATIFIED) — Q5 ────────
// A channel names its approvers (§2.1, approverIds MANDATORY). An empty list
// is a disabled channel: NXS fails closed before any request is opened
// (§3.1 "Critical"; APP-02). A grant counts only from an approver the channel
// names, after the signature verifies (§3.1 step 4; APP-03, APP-04).
describe('Gate 05 — approver scope (approval-ux AMEND Q5)', () => {
  async function signedResponse(approverId: string, decision = APPROVAL_DECISION_LABEL.APPROVED) {
    const priv = ed.utils.randomPrivateKey();
    const publicKey = Buffer.from(await ed.getPublicKey(priv)).toString('base64url');
    const body: Omit<ApprovalResponse, 'signature'> = {
      approvalId: 'apr-scope',
      decidedBy: approverId,
      decision,
      decidedAt: NOW,
      channel: 'cli',
      note: null,
    };
    const bodyStr = JSON.stringify(Object.fromEntries(Object.entries(body).sort()));
    const sig = await ed.sign(new TextEncoder().encode(bodyStr), priv);
    return {
      response: { ...body, signature: Buffer.from(sig).toString('base64url') } as ApprovalResponse,
      publicKey,
    };
  }

  function scopedChannel(
    approverIds: string[],
    response: ApprovalResponse | null
  ): ApprovalChannel {
    return {
      channelId: 'cli',
      channelVersion: 'v0.1.0',
      approverIds,
      dispatch: vi.fn().mockResolvedValue(undefined),
      awaitDecision: vi.fn().mockResolvedValue(response),
    } as ApprovalChannel;
  }

  it('APP-02: a channel with no approvers is disabled; nothing is dispatched', async () => {
    const gate = new ApprovalGate(await loadControlPlaneKey());
    const channel = scopedChannel([], null);
    const result = await gate.evaluate(baseAction(), makeCtx(channel, makeTemplate('cli')), []);
    expect(result.decision.outcome).toBe('deny');
    expect(result.decision.denialCode).toBe(DENIAL_CODE.APPROVAL_CHANNEL_DISABLED);
    expect(channel.dispatch).not.toHaveBeenCalled();
    expect(channel.awaitDecision).not.toHaveBeenCalled();
  });

  it('APP-03: a validly signed grant from a registered approver the channel does not name is rejected', async () => {
    const gate = new ApprovalGate(await loadControlPlaneKey());
    const { response, publicKey } = await signedResponse('approver-outsider');
    const ctx = makeCtx(scopedChannel(['p-approver-001'], response), makeTemplate('cli'));
    (ctx as Record<string, unknown>).approverRegistry = {
      getPublicKey: vi.fn().mockResolvedValue(publicKey),
      register: vi.fn(),
      principalOf: vi.fn(async (id: string) => `p-${id}`),
    };
    const result = await gate.evaluate(baseAction(), ctx, []);
    expect(result.decision.outcome).toBe('deny');
    expect(result.decision.denialCode).toBe(DENIAL_CODE.APPROVAL_RESPONSE_REJECTED);
    expect(result.approvalResponse?.decidedBy).toBe('approver-outsider');
  });

  it('APP-03: a deny from an approver the channel does not name is rejected too (not counted)', async () => {
    const gate = new ApprovalGate(await loadControlPlaneKey());
    const { response, publicKey } = await signedResponse(
      'approver-outsider',
      APPROVAL_DECISION_LABEL.DENIED
    );
    const ctx = makeCtx(scopedChannel(['p-approver-001'], response), makeTemplate('cli'));
    (ctx as Record<string, unknown>).approverRegistry = {
      getPublicKey: vi.fn().mockResolvedValue(publicKey),
      register: vi.fn(),
      principalOf: vi.fn(async (id: string) => `p-${id}`),
    };
    const result = await gate.evaluate(baseAction(), ctx, []);
    expect(result.decision.denialCode).toBe(DENIAL_CODE.APPROVAL_RESPONSE_REJECTED);
  });

  it('a timed-out answer from the channel is a timeout deny, never a pass', async () => {
    const gate = new ApprovalGate(await loadControlPlaneKey());
    const timedOut: ApprovalResponse = {
      approvalId: 'apr-scope',
      decision: APPROVAL_DECISION_LABEL.TIMED_OUT,
      decidedBy: 'system:timeout',
      decidedAt: NOW,
      channel: 'cli',
      note: null,
      signature: '<none>',
    };
    const result = await gate.evaluate(
      baseAction(),
      makeCtx(scopedChannel(['p-approver-001'], timedOut), makeTemplate('cli')),
      []
    );
    expect(result.decision.outcome).toBe('deny');
    expect(result.decision.denialCode).toBe(DENIAL_CODE.APPROVAL_TIMEOUT);
  });

  it('a named, validly signed answer that is neither approved nor denied does not pass', async () => {
    const gate = new ApprovalGate(await loadControlPlaneKey());
    const { response, publicKey } = await signedResponse(
      'approver-001',
      APPROVAL_DECISION_LABEL.TIMED_OUT
    );
    const ctx = makeCtx(scopedChannel(['p-approver-001'], response), makeTemplate('cli'));
    (ctx as Record<string, unknown>).approverRegistry = {
      getPublicKey: vi.fn().mockResolvedValue(publicKey),
      register: vi.fn(),
      principalOf: vi.fn(async (id: string) => `p-${id}`),
    };
    const result = await gate.evaluate(baseAction(), ctx, []);
    expect(result.decision.outcome).toBe('deny');
  });

  it('a channel built without an approver list is disabled, never an error', async () => {
    const gate = new ApprovalGate(await loadControlPlaneKey());
    const channel = scopedChannel([], null);
    delete (channel as { approverIds?: unknown }).approverIds;
    const result = await gate.evaluate(baseAction(), makeCtx(channel, makeTemplate('cli')), []);
    expect(result.decision.denialCode).toBe(DENIAL_CODE.APPROVAL_CHANNEL_DISABLED);
    expect(channel.dispatch).not.toHaveBeenCalled();
  });

  it('a validly signed answer from an approver with no known principal is rejected', async () => {
    const gate = new ApprovalGate(await loadControlPlaneKey());
    const { response, publicKey } = await signedResponse('approver-001');
    const ctx = makeCtx(scopedChannel(['p-approver-001'], response), makeTemplate('cli'));
    (ctx as Record<string, unknown>).approverRegistry = {
      getPublicKey: vi.fn().mockResolvedValue(publicKey),
      register: vi.fn(),
      principalOf: vi.fn().mockResolvedValue(null),
    };
    const result = await gate.evaluate(baseAction(), ctx, []);
    expect(result.decision.denialCode).toBe(DENIAL_CODE.APPROVAL_RESPONSE_REJECTED);
  });

  it('APP-04: a valid grant from a named approver passes', async () => {
    const gate = new ApprovalGate(await loadControlPlaneKey());
    const { response, publicKey } = await signedResponse('approver-002');
    const ctx = makeCtx(
      scopedChannel(['p-approver-001', 'p-approver-002'], response),
      makeTemplate('cli')
    );
    (ctx as Record<string, unknown>).approverRegistry = {
      getPublicKey: vi.fn().mockResolvedValue(publicKey),
      register: vi.fn(),
      principalOf: vi.fn(async (id: string) => `p-${id}`),
    };
    const result = await gate.evaluate(baseAction(), ctx, []);
    expect(result.decision.outcome).toBe('pass');
    expect(result.approvalResponse?.decidedBy).toBe('approver-002');
  });
});
