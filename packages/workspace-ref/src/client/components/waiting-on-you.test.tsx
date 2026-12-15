/**
 * AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §3.3 / §3.4: the person
 * sees what waits on them (run, action, target, requester, reason, opened,
 * expires) with Grant and Deny. A decision goes through the existing
 * signing route (workspace spec §7.8, server-side signing).
 */
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import * as api from '../api.js';
import { WaitingOnYou } from './waiting-on-you.js';

const REQUEST = {
  approvalId: 'appr-1',
  runId: 'run-1',
  actionSummary: 'send:message:external',
  contextSummary: 'Send a status email to support@nexlabco.test',
  proposedTarget: { system: 'mailpit-local' },
  principalDisplayName: 'Senior Manager User',
  actorDisplayName: 'nexus-mail-agent',
  riskTier: 'high',
  issuedAt: new Date(Date.now() - 30_000).toISOString(),
  expiresAt: new Date(Date.now() + 240_000).toISOString(),
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('WaitingOnYou', () => {
  it('lists what waits on the person, with who asked and what for', async () => {
    vi.spyOn(api, 'listPendingApprovals').mockResolvedValue({ ok: true, data: [REQUEST] });
    render(<WaitingOnYou pollMs={60_000} />);
    const item = await screen.findByTestId('waiting-appr-1');
    expect(item.textContent).toContain('send:message:external');
    expect(item.textContent).toContain('mailpit-local');
    expect(item.textContent).toContain('Senior Manager User');
    expect(item.textContent).toContain('Send a status email to support@nexlabco.test');
    expect(item.textContent).toMatch(/expires in [34]:\d\d/);
  });

  it('Grant sends an approval for that run and request', async () => {
    vi.spyOn(api, 'listPendingApprovals').mockResolvedValue({ ok: true, data: [REQUEST] });
    const submit = vi.spyOn(api, 'submitApproval').mockResolvedValue({ ok: true, data: {} });
    render(<WaitingOnYou pollMs={60_000} />);
    fireEvent.click(await screen.findByTestId('grant-appr-1'));
    await waitFor(() => expect(submit).toHaveBeenCalledWith('run-1', 'appr-1', 'approved'));
  });

  it('Deny sends a denial', async () => {
    vi.spyOn(api, 'listPendingApprovals').mockResolvedValue({ ok: true, data: [REQUEST] });
    const submit = vi.spyOn(api, 'submitApproval').mockResolvedValue({ ok: true, data: {} });
    render(<WaitingOnYou pollMs={60_000} />);
    fireEvent.click(await screen.findByTestId('deny-appr-1'));
    await waitFor(() => expect(submit).toHaveBeenCalledWith('run-1', 'appr-1', 'denied'));
  });

  it('a refused decision is shown, never hidden', async () => {
    vi.spyOn(api, 'listPendingApprovals').mockResolvedValue({ ok: true, data: [REQUEST] });
    vi.spyOn(api, 'submitApproval').mockResolvedValue({
      ok: false,
      error: 'Principal is not a registered approver',
    });
    render(<WaitingOnYou pollMs={60_000} />);
    fireEvent.click(await screen.findByTestId('grant-appr-1'));
    expect((await screen.findByTestId('waiting-error-appr-1')).textContent).toContain(
      'not a registered approver'
    );
  });

  it('shows nothing when nothing waits on the person', async () => {
    const list = vi.spyOn(api, 'listPendingApprovals').mockResolvedValue({ ok: true, data: [] });
    const { container } = render(<WaitingOnYou pollMs={60_000} />);
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});
