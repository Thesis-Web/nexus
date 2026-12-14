// scripts/nxs-failure-reason.ts
//
// The reason a governed action failed, as written on the run ledger's
// `node_failed` event and shown to the person who sent the request.
//
// `finalOutcome` is the canonical outcome class
// (AMEND-nexus-final-outcome-canonicalization-v0-1-0). A class does not say
// which gate refused or what the connector answered: every Gate 02 refusal
// is `denied_oct`, every connector failure is `error_dispatch`. The gate
// decisions and the execution result on the same evidence record do say,
// so the reason carries them.
//
// Only fields that are safe to show are used: the gate's own denial code
// and reason, and the connector's error type and redacted summary. The
// connector's raw error message stays in the evidence record.

import type { EvidenceRecord, NonEmpty } from '@nexus/contracts';

type FailedAction = Pick<EvidenceRecord, 'finalOutcome' | 'gateDecisions' | 'executionResult'>;

const isText = (value: string | null | undefined): value is string =>
  typeof value === 'string' && value.length > 0;

function explain(record: FailedAction): string | null {
  const refusal = record.gateDecisions.find(decision => decision.outcome === 'deny');
  if (refusal) {
    const why = [refusal.denialCode, refusal.reason].filter(isText);
    const distinct = why.filter((part, index) => why.indexOf(part) === index);
    return `${refusal.gateId} refused${distinct.length > 0 ? ': ' + distinct.join(': ') : ''}`;
  }
  const execution = record.executionResult;
  if (execution && execution.status !== 'success') {
    const what = [execution.errorType, execution.redactedSummary].filter(isText);
    if (what.length === 0) return null;
    const errored = record.gateDecisions.find(decision => decision.outcome === 'error');
    return `${errored?.gateId ?? 'execution'}: ${what.join(': ')}`;
  }
  return null;
}

export function nxsFailureReason(record: FailedAction): NonEmpty {
  const detail = explain(record);
  return `nxs_dispatch_failed: ${record.finalOutcome}${detail ? ` (${detail})` : ''}` as NonEmpty;
}
