// @vitest-environment jsdom
/**
 * The Accept Suggestions path from the run view (AMEND-nexus-planner-db-
 * lexicon-v0-2-1 §3.7): the re-issued run is the request the person sent —
 * its text, model choice and workspace — with the recommended agents, and
 * the page is told the new run's id so the person sees it.
 *
 * The run ledger's `run_opened` keeps only the prompt's digest; the text
 * must come from the page that sent it.
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { RunDisplay } from './run-display.js';
import type { RunEvent } from '../hooks/use-run-events.js';
import * as api from '../api.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const SOURCE = '00000000-0000-4000-8000-0000000000c1';
const NEW_RUN = '00000000-0000-4000-8000-0000000000c2';
const MAIL = '00000000-0000-4000-8000-0000000000a7';
const WRITER = '00000000-0000-4000-8000-0000000000a9';

const events: RunEvent[] = [
  {
    type: 'run_opened',
    runId: SOURCE,
    timestamp: '2026-12-15T08:00:00.000Z',
    detail: { promptDigest: 'ab'.repeat(32), selectedAgentIds: [MAIL] },
  },
  {
    type: 'plan_checkback_sent',
    runId: SOURCE,
    timestamp: '2026-12-15T08:00:01.000Z',
    detail: {
      checkbackPayload: {
        reason: 'no_capable_agent',
        reasonDetail: 'preflight_preferred_agents_insufficient: synthesize:content',
        missingCapabilities: ['synthesize:content'],
        rejectedSelectedAgentIds: [MAIL],
        recommendedSelectedAgentIds: [MAIL, WRITER],
        alternativesByCapability: {
          'synthesize:content': [
            { agentId: WRITER, capability: 'synthesize:content', reason: 'has it' },
          ],
        },
      },
    },
  },
];

describe('RunDisplay — Accept Suggestions re-issues the request the person sent', () => {
  it('posts the sent text, model and workspace with the recommended agents, and reports the new run', async () => {
    vi.spyOn(api, 'closeRun').mockResolvedValue({ ok: true, data: { ok: true as const } });
    const createSpy = vi
      .spyOn(api, 'createRun')
      .mockResolvedValue({ ok: true, data: { runId: NEW_RUN } });
    const onRunReissued = vi.fn();

    render(
      <RunDisplay
        runId={SOURCE}
        events={events}
        status={null}
        sentRequest={{
          prompt: 'Send a one-paragraph status email to support@nexlabco.test.',
          preferredEndpointId: null,
          workspaceSocketId: 'reference-workspace',
        }}
        onRunReissued={onRunReissued}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /accept suggestions/i }));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy.mock.calls[0]![0]).toMatchObject({
      prompt: 'Send a one-paragraph status email to support@nexlabco.test.',
      agents: [MAIL, WRITER],
      workspaceSocketId: 'reference-workspace',
      checkbackSourceRunId: SOURCE,
    });
    expect(onRunReissued).toHaveBeenCalledWith(NEW_RUN, SOURCE);
  });

  // The planner's counter-suggestion is the person's decision, not a
  // governance denial: no "Request Denied … blocked by Nexus governance".
  it('while the suggestion waits on the person, no denial card is shown', () => {
    const withRefusal: RunEvent[] = [
      events[0]!,
      {
        type: 'planner_infeasible',
        runId: SOURCE,
        timestamp: '2026-12-15T08:00:01.000Z',
        detail: {
          reason: 'no_capable_agent',
          reasonDetail: 'preflight_preferred_agents_insufficient: synthesize:content',
        },
      },
      events[1]!,
    ];
    render(<RunDisplay runId={SOURCE} events={withRefusal} status={null} />);
    expect(screen.getByRole('button', { name: /accept suggestions/i })).toBeTruthy();
    expect(screen.queryByText(/Request Denied/)).toBeNull();
    expect(screen.queryByText(/blocked by Nexus governance/)).toBeNull();
  });

  it('without the sent request (e.g. after a reload), Accept is disabled', () => {
    render(<RunDisplay runId={SOURCE} events={events} status={null} />);
    const accept = screen.getByRole('button', { name: /accept suggestions/i });
    expect((accept as HTMLButtonElement).disabled).toBe(true);
  });
});
