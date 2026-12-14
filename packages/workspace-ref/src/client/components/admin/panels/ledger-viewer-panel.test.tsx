// @vitest-environment jsdom
// packages/workspace-ref/src/client/components/admin/panels/ledger-viewer-panel.test.tsx
//
// The ledger viewer must answer "why was this refused" on the screen
// (friction log F-19): the gate that refused, its denial code and reason,
// and what the connector answered.

import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { EvidencePane, StatusPill } from './ledger-viewer-panel.js';
import type { AdminEvidenceRecord } from '../../../admin-ledger-api.js';

afterEach(cleanup);

const record = (over: Record<string, unknown>): AdminEvidenceRecord =>
  ({
    recordId: '13745683-86a3-43d4-aff8-38b05352a9b1',
    actionId: 'e5f5bd0d-13c7-4c48-beb5-d17267f398b1',
    runId: '758e674a-3eef-41a4-9296-c0c2ba8a2526',
    ledgerSequence: 31,
    policyOutcome: 'allow',
    finalOutcome: 'error_dispatch',
    recordHash: 'a'.repeat(64),
    previousHash: 'b'.repeat(64),
    gateDecisions: [],
    executionResult: null,
    ...over,
  }) as AdminEvidenceRecord;

describe('EvidencePane', () => {
  it('lists every gate decision with its outcome', () => {
    render(
      <EvidencePane
        truncated={false}
        records={[
          record({
            finalOutcome: 'denied_oct',
            gateDecisions: [
              { gateId: 'gate_01_identity', outcome: 'pass', reason: 'ok', denialCode: null },
              {
                gateId: 'gate_02_classification',
                outcome: 'deny',
                reason: 'unresolvable capability',
                denialCode: 'unresolvable_capability',
              },
            ],
          }),
        ]}
      />
    );
    const gates = screen.getAllByTestId('evidence-gate');
    expect(gates).toHaveLength(2);
    expect(gates[0]!.textContent).toContain('gate_01_identity');
    expect(gates[0]!.textContent).toContain('pass');
    const refused = within(gates[1]!);
    expect(refused.getByText('gate_02_classification')).toBeTruthy();
    expect(refused.getByText('deny')).toBeTruthy();
    expect(gates[1]!.textContent).toContain('unresolvable_capability');
    expect(gates[1]!.textContent).toContain('unresolvable capability');
  });

  it('shows what the connector answered: status, error type and redacted summary', () => {
    render(
      <EvidencePane
        truncated={false}
        records={[
          record({
            gateDecisions: [
              { gateId: 'gate_06_execution', outcome: 'error', reason: 'failed', denialCode: null },
            ],
            executionResult: {
              status: 'failure',
              errorType: 'INVALID_PAYLOAD',
              redactedSummary: '[postgres:sales-finance] denied: invalid payload shape',
              errorMessage: 'rawPayload.sql must be a non-empty string',
            },
          }),
        ]}
      />
    );
    const execution = screen.getByTestId('evidence-execution').textContent ?? '';
    expect(execution).toContain('failure');
    expect(execution).toContain('INVALID_PAYLOAD');
    expect(execution).toContain('[postgres:sales-finance] denied: invalid payload shape');
  });

  it('says why a run has no evidence without asserting how the install is set up', () => {
    render(<EvidencePane truncated={false} records={[]} />);
    const text = screen.getByTestId('evidence-empty').textContent ?? '';
    expect(text).toContain('No evidence records for this run');
    expect(text).toContain('governed action');
    expect(text).not.toContain('observe');
    expect(text).not.toContain('No targeted systems');
  });
});

describe('StatusPill', () => {
  it('reads a run that waits on the person in plain words', () => {
    render(<StatusPill status="waiting_on_user" />);
    expect(screen.getByText('waiting on user')).toBeTruthy();
  });
});
