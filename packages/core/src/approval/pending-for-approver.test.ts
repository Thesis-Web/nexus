/**
 * AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §3.3: the inbox shows
 * listPending(approverId = session.principalId): the pending requests on
 * channels that name that person (§2.1 approverIds), not expired.
 */
import { describe, expect, it } from 'vitest';
import { pendingApprovalsFor } from './pending-for-approver.js';

const DIRECTOR = '00000000-0000-4000-a000-00000000005c';
const MANAGER = '00000000-0000-4000-a000-000000000058';
const NOW = '2026-12-15T07:00:00.000Z';

function row(approvalId: string, channelId: string, expiresAt: string) {
  return {
    approvalId,
    channelId,
    expiresAt,
    requestJson: JSON.stringify({
      approvalId,
      runId: 'run-' + approvalId,
      actionSummary: 'send:message:external',
      contextSummary: 'status email',
      proposedTarget: { system: 'mailpit-local' },
      principalDisplayName: 'Senior Manager User',
      issuedAt: '2026-12-15T06:58:00.000Z',
      expiresAt,
    }),
  };
}

const channels: Record<string, readonly string[]> = {
  cli: [DIRECTOR],
  ops: [MANAGER],
  empty: [],
};
const deps = (rows: ReturnType<typeof row>[]) => ({
  listPending: async () => rows,
  channelApprovers: (id: string) => channels[id] ?? null,
  now: () => NOW,
});

describe('pendingApprovalsFor', () => {
  it('lists only requests on channels that name the person', async () => {
    const out = await pendingApprovalsFor(
      DIRECTOR,
      deps([
        row('a1', 'cli', '2026-12-15T07:05:00.000Z'),
        row('a2', 'ops', '2026-12-15T07:05:00.000Z'),
      ])
    );
    expect(out.map(r => r.approvalId)).toEqual(['a1']);
    expect(out[0]).toMatchObject({
      runId: 'run-a1',
      actionSummary: 'send:message:external',
      proposedTarget: { system: 'mailpit-local' },
      principalDisplayName: 'Senior Manager User',
    });
  });

  it('never lists an expired request', async () => {
    const out = await pendingApprovalsFor(
      DIRECTOR,
      deps([row('old', 'cli', '2026-12-15T06:59:59.000Z')])
    );
    expect(out).toEqual([]);
  });

  it('a channel that names no one, or is unknown, lists to no one', async () => {
    const out = await pendingApprovalsFor(
      DIRECTOR,
      deps([
        row('e', 'empty', '2026-12-15T07:05:00.000Z'),
        row('u', 'gone', '2026-12-15T07:05:00.000Z'),
      ])
    );
    expect(out).toEqual([]);
  });

  it('a request that cannot be read is not offered for a decision', async () => {
    const bad = { ...row('b', 'cli', '2026-12-15T07:05:00.000Z'), requestJson: '{not json' };
    const out = await pendingApprovalsFor(DIRECTOR, deps([bad]));
    expect(out).toEqual([]);
  });

  it('oldest first, so the request closest to timing out is on top', async () => {
    const out = await pendingApprovalsFor(
      DIRECTOR,
      deps([
        row('later', 'cli', '2026-12-15T07:09:00.000Z'),
        row('sooner', 'cli', '2026-12-15T07:02:00.000Z'),
      ])
    );
    expect(out.map(r => r.approvalId)).toEqual(['sooner', 'later']);
  });
});
