// @vitest-environment jsdom
// packages/workspace-ref/src/client/components/sidebar.test.tsx
//
// The run list says what state a run is in: working, waiting on the person,
// cancelled by the person, refused, failed or completed.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Sidebar, type RunEntry } from './sidebar.js';

afterEach(cleanup);

const run = (over: Partial<RunEntry>): RunEntry => ({
  runId: 'r1',
  title: 'Who are you?',
  status: 'open',
  timestamp: new Date().toISOString(),
  ...over,
});

const show = (entry: RunEntry): void => {
  render(<Sidebar runs={[entry]} activeRunId="r1" files={[]} onSelectRun={vi.fn()} />);
};

describe('Sidebar run list', () => {
  it('says a run is working while it is open', () => {
    show(run({}));
    expect(screen.getByText('Running…')).toBeTruthy();
  });

  it('says a run needs a decision when it waits on the person, and not that it runs', () => {
    show(run({ awaitingUser: true }));
    expect(screen.getByText('Needs your decision')).toBeTruthy();
    expect(screen.queryByText('Running…')).toBeNull();
    expect(screen.queryByText(/Denied/)).toBeNull();
  });

  it('says cancelled for a run the person cancelled', () => {
    show(run({ status: 'closed', outcome: 'cancelled' }));
    expect(screen.getByText(/^Cancelled — /)).toBeTruthy();
    expect(screen.queryByText(/Denied/)).toBeNull();
  });

  it('lists a request that has been sent and not yet answered, above the runs', () => {
    render(
      <Sidebar
        runs={[run({ status: 'closed', outcome: 'success', title: 'earlier run' })]}
        activeRunId={null}
        files={[]}
        onSelectRun={vi.fn()}
        pendingRun={{ title: 'search sales records' }}
      />
    );
    expect(screen.queryByText('No runs yet')).toBeNull();
    const pending = screen.getByTestId('pending-run');
    expect(pending.textContent).toContain('Working…');
    expect(pending.textContent).toContain('search sales records');
  });

  it('does not say "No runs yet" while the first request is being worked on', () => {
    render(
      <Sidebar
        runs={[]}
        activeRunId={null}
        files={[]}
        onSelectRun={vi.fn()}
        pendingRun={{ title: 'first' }}
      />
    );
    expect(screen.queryByText('No runs yet')).toBeNull();
    expect(screen.getByTestId('pending-run')).toBeTruthy();
  });

  it('keeps Denied, Error and Completed for those outcomes', () => {
    show(run({ status: 'closed', outcome: 'denied' }));
    expect(screen.getByText(/^Denied — /)).toBeTruthy();
    cleanup();
    show(run({ status: 'closed', outcome: 'error' }));
    expect(screen.getByText(/^Error — /)).toBeTruthy();
    cleanup();
    show(run({ status: 'closed', outcome: 'success' }));
    expect(screen.getByText(/^Completed — /)).toBeTruthy();
  });
});
