// @vitest-environment jsdom
// packages/workspace-ref/src/client/components/run-pending-notice.test.tsx
//
// Between "Send" and the server's answer the page has no run to show: the
// server answers POST /workspace/runs only when it has a result. A run on
// a local model can take minutes. The page must say it is working.

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { RunPendingNotice } from './run-pending-notice.js';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('RunPendingNotice', () => {
  it('says Nexus is working on the request, and which request', () => {
    render(<RunPendingNotice title="search sales records" startedAt="2026-12-14T12:00:00.000Z" />);
    const notice = screen.getByRole('status');
    expect(notice.textContent).toContain('Nexus is working on this request');
    expect(notice.textContent).toContain('search sales records');
    expect(screen.getByTestId('run-pending-elapsed').textContent).toBe('0s');
  });

  it('counts the seconds, so a long wait is not mistaken for a dead page', () => {
    render(<RunPendingNotice title="t" startedAt="2026-12-14T12:00:00.000Z" />);
    act(() => {
      vi.advanceTimersByTime(7000);
    });
    expect(screen.getByTestId('run-pending-elapsed').textContent).toBe('7s');
    act(() => {
      vi.advanceTimersByTime(120000);
    });
    expect(screen.getByTestId('run-pending-elapsed').textContent).toBe('2m 07s');
  });

  it('explains a long wait only once the wait is long', () => {
    render(<RunPendingNotice title="t" startedAt="2026-12-14T12:00:00.000Z" />);
    expect(screen.queryByTestId('run-pending-long')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(15000);
    });
    expect(screen.getByTestId('run-pending-long').textContent).toContain(
      'A model that runs on your own hardware can take a few minutes'
    );
  });
});
