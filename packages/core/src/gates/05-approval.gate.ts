/**
 * Gate 05 — Approval — spec §13.6
 * SOLVE-016: channelId is a string, not an array. Uses channelId directly.
 * Invoked at most once per action. Never invoked on ALLOW paths (orchestrator invariant).
 * Template consumed from context.grantTemplate! — CONTRA-001 closed.
 */
import {
  GATE_ID,
  DENIAL_CODE,
  APPROVAL_DECISION_LABEL,
  type Gate,
  type GateResult,
  type AgentAction,
  type PipelineContext,
  type GateDecision,
  type ApprovalResponse,
  type ApprovalRequest,
  type IsoTimestamp,
  type RunLedgerWriter,
  type NonEmpty,
} from '../types/index.js';
import { buildSignedApprovalRequest } from '../approval/packager.js';
import { verify } from '../crypto/verifier.js';
import { canonicalize } from '../crypto/canonicalize.js';
import type { KeyPair } from '../crypto/key-manager.js';

function deny(
  code: string,
  reason: string,
  startMs: number,
  req?: ApprovalRequest,
  resp?: ApprovalResponse
): GateResult {
  return {
    decision: {
      gateId: GATE_ID.G05,
      gateOrder: 5,
      plane: 'control',
      outcome: 'deny',
      reason,
      denialCode: code,
      policyRuleId: null,
      evaluatedAt: new Date().toISOString(),
      durationMs: Date.now() - startMs,
      metadata: {},
    },
    ...(req ? { approvalRequest: req } : {}),
    ...(resp ? { approvalResponse: resp } : {}),
  };
}

export class ApprovalGate implements Gate {
  readonly gateId = GATE_ID.G05;
  readonly gateOrder = 5;
  readonly plane = 'control' as const;

  constructor(
    private readonly controlPlaneKey: KeyPair,
    // Optional ledger writer for the Phase 5 canonical surface emission.
    // Production composition root passes coreDeps.runLedgerWriter; unit
    // and threat tests construct without it and the gate stays silent.
    private readonly runLedger?: RunLedgerWriter
  ) {}

  async evaluate(
    action: AgentAction,
    context: PipelineContext,
    _prior: GateDecision[]
  ): Promise<GateResult> {
    const startMs = Date.now();
    const template = context.grantTemplate!; // orchestrator invariant
    const approvalConfig = template.approvalConfig;

    if (!approvalConfig) {
      return deny(
        DENIAL_CODE.APPROVAL_CONFIG_MISSING,
        'approval required but template carries no config',
        startMs
      );
    }

    // Attempt diff from connector — non-fatal
    let diff: string | null = null;
    const connector = context.connectorRegistry.get(action.resolvedTarget!.system);
    if (connector?.canProduceDiff?.()) {
      try {
        const raw = await connector.produceDiff!(action, template);
        diff = raw && raw.length > 2000 ? raw.slice(0, 2000) + '...[TRUNCATED]' : (raw ?? null);
      } catch {
        diff = null;
      }
    }

    const signedRequest = await buildSignedApprovalRequest(
      action,
      template,
      context,
      diff,
      this.controlPlaneKey
    );

    // SOLVE-016: channelId is a string — used directly, NOT as channels[0]
    const channelId = approvalConfig.channelId;
    const channel = context.channelRegistry.get(channelId);
    if (!channel) {
      return deny(
        DENIAL_CODE.APPROVAL_CHANNEL_NOT_FOUND,
        `channel ${channelId} not registered`,
        startMs
      );
    }

    // AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §3.1 (Q5): a channel
    // that names no approvers is disabled. Fail closed before any request is
    // opened; there is no open channel by omission.
    // A channel built without the list (a plug-in that predates it) is
    // disabled too, never an error.
    const approverIds: readonly NonEmpty[] = Array.isArray(channel.approverIds)
      ? channel.approverIds
      : [];
    if (approverIds.length === 0) {
      return deny(
        DENIAL_CODE.APPROVAL_CHANNEL_DISABLED,
        `channel ${channelId} names no approvers — disabled`,
        startMs
      );
    }

    await channel.dispatch(signedRequest);

    const timeoutMs = approvalConfig.timeoutSeconds * 1000;

    // Phase 5 canonical surface — at this point the gate has CONCLUDED
    // that approval is required and dispatched a signed request to the
    // human-approval channel. Emit `gate_05_require_approval` so the
    // run ledger / wall tests can prove the approval surface fired
    // (distinct from a generic capability denial). The GateDecision
    // outcome still carries the final pass/deny once awaitDecision
    // returns; this event is an audit-trail signal of the in-flight
    // approval, not a terminal status.
    if (this.runLedger) {
      await this.runLedger.writeEvent({
        runId: action.runId,
        eventType: 'gate_05_require_approval',
        timestamp: new Date().toISOString() as IsoTimestamp,
        actorId: action.actorId,
        detail: {
          approvalId: signedRequest.approvalId,
          channelId,
          timeoutMs,
        },
      });
    }

    const response = await channel.awaitDecision(signedRequest.approvalId, timeoutMs);

    if (!response) {
      const timeoutResp: ApprovalResponse = {
        approvalId: signedRequest.approvalId,
        decision: APPROVAL_DECISION_LABEL.TIMED_OUT,
        decidedBy: 'system:timeout',
        decidedAt: new Date().toISOString(),
        channel: channelId,
        note: null,
        signature: '<none>',
      };
      return deny(
        DENIAL_CODE.APPROVAL_TIMEOUT,
        'approval timed out',
        startMs,
        signedRequest,
        timeoutResp
      );
    }

    // A timed-out answer from the channel is a timeout, never a grant
    // (§19.7). Before this, an unsigned 'system:timeout' answer skipped
    // verification and fell through to pass.
    if (
      response.decidedBy === 'system:timeout' ||
      response.decision === APPROVAL_DECISION_LABEL.TIMED_OUT
    ) {
      return deny(
        DENIAL_CODE.APPROVAL_TIMEOUT,
        'approval timed out',
        startMs,
        signedRequest,
        response
      );
    }

    // DEF-S29-002 fix: single verify using canonicalize() — mirrors signing path
    // decision-service.ts signs: sign(canonicalize(responseBody), approverKey)
    // Gate 05 verifies: verify(canonicalize(responseBody), signature, approverPubKey)
    // Every answer that reaches here is verified; timeouts were refused above.
    const approverPubKey = await context.approverRegistry.getPublicKey(response.decidedBy);
    if (approverPubKey) {
      const { signature, ...responseBody } = response;
      const valid = await verify(canonicalize(responseBody), signature, approverPubKey);
      if (!valid) {
        return deny(
          DENIAL_CODE.APPROVAL_SIG_INVALID,
          'approval response signature invalid',
          startMs,
          signedRequest,
          response
        );
      }
    } else {
      // GATE05-001 FIX: fail-closed — unknown/unregistered approver always produces DENY.
      // Blueprint §19.7: "An unsigned response, a response signed by an unregistered
      // approver, or a response with an invalid signature always produces DENY
      // with APPROVAL_SIG_INVALID."
      return deny(
        DENIAL_CODE.APPROVAL_SIG_INVALID,
        `approver '${response.decidedBy}' not registered — signature unverifiable`,
        startMs,
        signedRequest,
        response
      );
    }

    // AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §3.1 step 4: after the signature verifies, the approver must be one
    // the channel names. A decision from anyone else is not counted, grant
    // or deny.
    // The channel names principals (§2.1); the approver id is the key-
    // holding actor (§20.3), so its principal is what must be named.
    const approverPrincipal = await context.approverRegistry.principalOf(
      response.decidedBy as NonEmpty
    );
    if (approverPrincipal === null || !approverIds.includes(approverPrincipal)) {
      return deny(
        DENIAL_CODE.APPROVAL_RESPONSE_REJECTED,
        `approver '${response.decidedBy}' is not named by channel ${channelId}`,
        startMs,
        signedRequest,
        response
      );
    }

    if (response.decision === APPROVAL_DECISION_LABEL.DENIED) {
      return deny(
        DENIAL_CODE.APPROVAL_DENIED_BY_HUMAN,
        'approval denied by human',
        startMs,
        signedRequest,
        response
      );
    }

    // Only a verified, in-scope APPROVED answer is a grant.
    if (response.decision !== APPROVAL_DECISION_LABEL.APPROVED) {
      return deny(
        DENIAL_CODE.APPROVAL_RESPONSE_REJECTED,
        `decision '${response.decision}' is not a grant`,
        startMs,
        signedRequest,
        response
      );
    }

    template.approvalLinkage = signedRequest.approvalId;

    return {
      decision: {
        gateId: GATE_ID.G05,
        gateOrder: 5,
        plane: 'control',
        outcome: 'pass',
        reason: `approval granted by ${response.decidedBy}`,
        denialCode: null,
        policyRuleId: null,
        evaluatedAt: new Date().toISOString(),
        durationMs: Date.now() - startMs,
        metadata: {},
      },
      approvalRequest: signedRequest,
      approvalResponse: response,
    };
  }
}
