// @vitest-environment jsdom
// packages/workspace-ref/src/client/components/run-denial-card.test.tsx
//
// The card names the checkpoint that stopped the run and says only what is
// true of it: a refusal is called a refusal, a failure a failure, and an
// action stopped at the NXS gates is not described as a model-wall event.

import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { RunDenialCard } from './run-denial-card.js';
import type { RunTimelineState } from './run-stage-reducer.js';

afterEach(cleanup);

type Failure = NonNullable<RunTimelineState['failure']>;

const failure = (over: Partial<Failure>): Failure => ({
  stageId: 'nvg_wall',
  code: 'nvg_denied',
  message: 'ceiling exceeded',
  governanceDenied: true,
  viaNxs: false,
  ...over,
});

describe('RunDenialCard', () => {
  it('a model-wall refusal reads as before', () => {
    render(<RunDenialCard failure={failure({})} />);
    expect(screen.getByText('Request Denied')).toBeTruthy();
    expect(screen.getByText('at NVG Wall')).toBeTruthy();
    expect(screen.getByText(/No data was sent to or received from any model/)).toBeTruthy();
  });

  it('a refusal at the action gates names the gates and the target system, not a model', () => {
    render(
      <RunDenialCard
        failure={failure({
          code: 'nxs_dispatch_failed',
          message: 'denied_oct (gate_02_classification refused: unresolvable_capability)',
          viaNxs: true,
        })}
      />
    );
    expect(screen.getByText('Request Denied')).toBeTruthy();
    expect(screen.getByText('at NXS gates')).toBeTruthy();
    const note = screen.getByTestId('denial-footnote').textContent ?? '';
    expect(note).toContain('refused by the Nexus action gates');
    expect(note).toContain('Nothing was sent to the target system');
    expect(note).not.toContain('model');
  });

  it('an action the gates allowed and the connector did not carry out is a stop, not a denial', () => {
    render(
      <RunDenialCard
        failure={failure({
          code: 'nxs_dispatch_failed',
          message: 'error_dispatch (gate_06_execution: INVALID_PAYLOAD)',
          governanceDenied: false,
          viaNxs: true,
        })}
      />
    );
    expect(screen.queryByText('Request Denied')).toBeNull();
    expect(screen.getByText('Run stopped')).toBeTruthy();
    expect(screen.getByText('at NXS gates')).toBeTruthy();
    expect(screen.getByTestId('denial-footnote').textContent).toContain(
      'The Nexus gates allowed this action'
    );
  });

  it('any other failure is a stop, not a denial', () => {
    render(
      <RunDenialCard
        failure={failure({
          stageId: 'compile',
          code: 'compile_guard_halt',
          governanceDenied: false,
        })}
      />
    );
    expect(screen.queryByText('Request Denied')).toBeNull();
    expect(screen.getByText('Run stopped')).toBeTruthy();
    expect(screen.getByText('at Compile')).toBeTruthy();
  });
});
