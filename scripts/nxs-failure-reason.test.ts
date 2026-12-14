// scripts/nxs-failure-reason.test.ts
//
// The reason a governed action failed, as written on the run ledger's
// node_failed event. The final outcome names a class (the canonical enum);
// the reason must also say which gate refused and why, or what the
// connector answered, so nobody has to read the evidence file to find out.

import { describe, it, expect } from 'vitest';
import type { EvidenceRecord, GateDecision, ExecutionResult } from '@nexus/contracts';
import { nxsFailureReason } from './nxs-failure-reason.js';

type Subject = Pick<EvidenceRecord, 'finalOutcome' | 'gateDecisions' | 'executionResult'>;

const gate = (over: Partial<GateDecision>): GateDecision =>
  ({
    gateId: 'gate_01_identity',
    outcome: 'pass',
    reason: 'ok',
    denialCode: null,
    ...over,
  }) as GateDecision;

const execution = (over: Partial<ExecutionResult>): ExecutionResult =>
  ({
    grantId: '99c51fa9-b1a4-462d-9679-aeddf231460e',
    executedAt: '2026-12-14T22:42:54.942Z',
    status: 'failure',
    responseCode: null,
    durationMs: 1,
    redactedSummary: null,
    errorType: null,
    errorMessage: null,
    ...over,
  }) as ExecutionResult;

describe('nxsFailureReason', () => {
  it('names the gate that refused and its denial code', () => {
    const record: Subject = {
      finalOutcome: 'denied_oct',
      gateDecisions: [
        gate({}),
        gate({
          gateId: 'gate_02_classification',
          outcome: 'deny',
          denialCode: 'unresolvable_capability',
          reason: 'unresolvable capability',
        } as Partial<GateDecision>),
      ],
      executionResult: null,
    } as Subject;
    expect(nxsFailureReason(record)).toBe(
      'nxs_dispatch_failed: denied_oct (gate_02_classification refused: unresolvable_capability: unresolvable capability)'
    );
  });

  it("gives the connector's error type and redacted summary, never its raw message", () => {
    const record: Subject = {
      finalOutcome: 'error_dispatch',
      gateDecisions: [
        gate({}),
        gate({ gateId: 'gate_06_execution', outcome: 'error' } as Partial<GateDecision>),
      ],
      executionResult: execution({
        errorType: 'INVALID_PAYLOAD',
        redactedSummary: '[postgres:sales-finance] denied: invalid payload shape',
        errorMessage: 'rawPayload.sql must be a non-empty string',
      }),
    } as Subject;
    const reason = nxsFailureReason(record);
    expect(reason).toBe(
      'nxs_dispatch_failed: error_dispatch (gate_06_execution: INVALID_PAYLOAD: [postgres:sales-finance] denied: invalid payload shape)'
    );
    expect(reason).not.toContain('rawPayload.sql');
  });

  it('falls back to the bare outcome when the record explains nothing', () => {
    const record: Subject = {
      finalOutcome: 'error_dispatch',
      gateDecisions: [gate({})],
      executionResult: null,
    } as Subject;
    expect(nxsFailureReason(record)).toBe('nxs_dispatch_failed: error_dispatch');
  });

  it('does not repeat a denial code that is also the reason', () => {
    const record: Subject = {
      finalOutcome: 'denied_policy',
      gateDecisions: [
        gate({
          gateId: 'gate_04_policy',
          outcome: 'deny',
          denialCode: 'policy_denied',
          reason: 'policy_denied',
        } as Partial<GateDecision>),
      ],
      executionResult: null,
    } as Subject;
    expect(nxsFailureReason(record)).toBe(
      'nxs_dispatch_failed: denied_policy (gate_04_policy refused: policy_denied)'
    );
  });
});
