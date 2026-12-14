// tests/api/admin-ledger-status.test.ts
//
// The status the admin ledger viewer gives a run. A run the planner could
// not plan is open and waiting on the person (Hard Law 4: Orch may not
// deny a run). It was listed as DENIED (friction log F-19).

import { describe, it, expect } from 'vitest';
import type { RunLedgerEntry } from '@nexus/contracts';
import { summarizeRuns } from '../../packages/interfaces/api/src/routes/admin-ledger.js';
import { composeObservabilitySurface } from '../../packages/interfaces/api/src/routes/admin-setup.js';

let tick = 0;
const entry = (runId: string, eventType: string, detail: Record<string, unknown> = {}) =>
  ({
    entryId: `e-${++tick}`,
    runId,
    eventType,
    timestamp: new Date(Date.UTC(2026, 11, 14, 0, 0, tick)).toISOString(),
    actorId: null,
    detail,
  }) as unknown as RunLedgerEntry;

const statusOf = (events: RunLedgerEntry[]): string => summarizeRuns(events)[0]!.status;

describe('summarizeRuns — status', () => {
  it('a run the planner could not plan is waiting on the user, not denied', () => {
    expect(
      statusOf([
        entry('r1', 'run_opened'),
        entry('r1', 'planner_infeasible', { reason: 'unmappable_request' }),
        entry('r1', 'plan_checkback_required', { reason: 'unmappable_request' }),
        entry('r1', 'unmapped_prompt'),
      ])
    ).toBe('waiting_on_user');
  });

  it('a pending model-tier review is waiting on the user; once answered it is open', () => {
    const pending = [
      entry('r2', 'run_opened'),
      entry('r2', 'plan_created'),
      entry('r2', 'plan_checkback_required', { primaryTier: 'frontier_general' }),
    ];
    expect(statusOf(pending)).toBe('waiting_on_user');
    expect(
      statusOf([...pending, entry('r2', 'plan_checkback_resolved', { decision: 'allow' })])
    ).toBe('open');
  });

  it('becomes cancelled when the person cancels', () => {
    expect(
      statusOf([
        entry('r3', 'run_opened'),
        entry('r3', 'planner_infeasible'),
        entry('r3', 'plan_checkback_required'),
        entry('r3', 'user_cancelled_run'),
      ])
    ).toBe('cancelled');
  });

  it('keeps the closed-run statuses as they were', () => {
    expect(
      statusOf([entry('r4', 'run_opened'), entry('r4', 'run_closed', { closeReason: 'completed' })])
    ).toBe('completed');
    expect(
      statusOf([
        entry('r5', 'run_opened'),
        entry('r5', 'node_failed', { governanceDenied: true }),
        entry('r5', 'dag_step_error'),
        entry('r5', 'run_closed', { closeReason: 'compile_not_applicable' }),
      ])
    ).toBe('denied');
    expect(
      statusOf([entry('r6', 'run_opened'), entry('r6', 'run_closed', { closeReason: 'error' })])
    ).toBe('error');
    expect(statusOf([entry('r7', 'run_opened'), entry('r7', 'plan_created')])).toBe('open');
  });
});

describe('summarizeRuns — a failure is not a denial', () => {
  it('a node the gates allowed and the connector failed is an error, not denied', () => {
    expect(
      statusOf([
        entry('r8', 'run_opened'),
        entry('r8', 'node_failed', {
          failureReason: 'nxs_dispatch_failed: error_dispatch (gate_06_execution: INVALID_PAYLOAD)',
        }),
        entry('r8', 'dag_step_error', { reason: 'no_compile_eligible_nodes' }),
        entry('r8', 'run_closed', { closeReason: 'compile_not_applicable' }),
      ])
    ).toBe('error');
  });

  it('a node that timed out or failed while the run is still open is an error', () => {
    expect(statusOf([entry('r9', 'run_opened'), entry('r9', 'node_failed')])).toBe('error');
  });
});

describe('composeObservabilitySurface', () => {
  type Deps = Parameters<typeof composeObservabilitySurface>[0];

  it('is ready when the run ledger is wired: the browser routes exist', () => {
    const surface = composeObservabilitySurface({ runLedgerWriter: {} } as unknown as Deps);
    expect(surface.state).toBe('ready');
    expect(surface.blockers).toEqual([]);
    expect(surface.sourcePaths).toContain('packages/interfaces/api/src/routes/admin-ledger.ts');
  });

  it('is partial, and says why, when the run ledger is not wired', () => {
    const surface = composeObservabilitySurface({} as unknown as Deps);
    expect(surface.state).toBe('partial');
    expect(surface.blockers).toEqual(['Run ledger writer not wired into admin-setup deps']);
  });
});
