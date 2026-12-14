// @vitest-environment jsdom
// packages/workspace-ref/src/client/components/run-checkback-card.test.tsx
//
// The model-tier review card says what the event says. It prints no fixed
// health verdict, and it offers "Allow" only when there is something to allow.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { RunCheckbackCard } from './run-checkback-card.js';
import type { PendingCheckback } from './run-stage-reducer.js';

vi.mock('../api.js', () => ({ submitCheckback: vi.fn() }));

afterEach(cleanup);

const checkback = (over: Partial<PendingCheckback>): PendingCheckback => ({
  primaryTier: 'frontier_general',
  primaryHealthy: false,
  fallbackTier: null,
  fallbackHealthy: false,
  alternativeTier: 'local_general',
  alternativeEndpoint: null,
  message: 'No healthy endpoints available within your model-tier ceiling.',
  denialReason: null,
  ...over,
});

describe('RunCheckbackCard', () => {
  it('offers the alternative and the refusal when there is an alternative', () => {
    render(<RunCheckbackCard runId="r1" checkback={checkback({})} />);
    expect(screen.getByRole('button', { name: 'Allow Alternative' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Deny & New Prompt' })).toBeTruthy();
    expect(screen.getByText('no healthy endpoints')).toBeTruthy();
  });

  it('shows no Allow button when there is nothing to allow', () => {
    render(<RunCheckbackCard runId="r1" checkback={checkback({ alternativeTier: null })} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Deny & New Prompt' })).toBeTruthy();
  });

  it('does not call a healthy tier unhealthy', () => {
    render(<RunCheckbackCard runId="r1" checkback={checkback({ primaryHealthy: true })} />);
    expect(screen.queryByText('no healthy endpoints')).toBeNull();
    expect(screen.getByText('healthy')).toBeTruthy();
  });

  it('prints no tier line when the event names no tier', () => {
    render(<RunCheckbackCard runId="r1" checkback={checkback({ primaryTier: null })} />);
    expect(screen.queryByText('Selected tier')).toBeNull();
    expect(screen.queryByText('unknown')).toBeNull();
  });
});
