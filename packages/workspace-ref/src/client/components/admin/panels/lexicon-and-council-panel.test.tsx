// @vitest-environment jsdom
//
// AMEND-nexus-admin-multi-admin-signing-federation-v0-1-0 §2 (threshold:
// two distinct admin signatures) and §4 ("Sign as me", per request).
// Opening a request is not a signature (LEX-TWA-01: a fresh request has
// none), so the admin who opened it signs it like anyone else (LEX-TWA-02)
// and a second, different admin completes it. A page that bars the opener
// needs three admins for a two-signature rule.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';

const api = vi.hoisted(() => ({
  listSigningRequests: vi.fn(),
  signSigningRequest: vi.fn(),
}));
vi.mock('../../../admin-writer-api.js', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...api,
}));

import { LexiconAndCouncilPanel } from './lexicon-and-council-panel.js';

const OPENER = '00000000-0000-4000-a000-000000000001';
const OTHER = '00000000-0000-4000-a000-000000000002';

function pendingRequest(signedBy: readonly string[]) {
  return {
    requestId: '10d97bd6-0000-4000-8000-0000000088a8',
    operation: 'signing_council_change',
    payload: { action: 'remove_admin_key', principalId: OTHER },
    openedBy: OPENER,
    openedAt: '2026-12-14T00:00:00.000Z',
    expiresAt: '2026-12-15T00:00:00.000Z',
    status: 'pending',
    signatures: signedBy.map(principalId => ({ principalId, signature: 'sig', signedAt: 'now' })),
  };
}

function showPending(signedBy: readonly string[]): void {
  api.listSigningRequests.mockImplementation(
    async (_session: string, filter: { status: string }) => ({
      ok: true,
      data: filter.status === 'pending' ? [pendingRequest(signedBy)] : [],
    })
  );
}

async function signButton(as: string): Promise<HTMLButtonElement> {
  render(<LexiconAndCouncilPanel elevatedSessionId="elev-1" adminPrincipalId={as} />);
  return (await waitFor(() =>
    screen.getByRole('button', { name: 'Sign as me' })
  )) as HTMLButtonElement;
}

describe('LexiconAndCouncilPanel — who may sign a pending request', () => {
  beforeEach(() => {
    api.signSigningRequest.mockResolvedValue({ ok: true, data: pendingRequest([OPENER]) });
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('the admin who opened a request can sign it: theirs is the first of the two', async () => {
    showPending([]);
    const button = await signButton(OPENER);
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() =>
      expect(api.signSigningRequest).toHaveBeenCalledWith(
        'elev-1',
        '10d97bd6-0000-4000-8000-0000000088a8'
      )
    );
  });

  it('an admin who has signed cannot sign again, opener or not', async () => {
    showPending([OPENER]);
    expect((await signButton(OPENER)).disabled).toBe(true);
    expect(screen.getByText(/1 \/ 2/)).toBeTruthy();
  });

  it('a different admin can add the second signature', async () => {
    showPending([OPENER]);
    expect((await signButton(OTHER)).disabled).toBe(false);
  });
});
