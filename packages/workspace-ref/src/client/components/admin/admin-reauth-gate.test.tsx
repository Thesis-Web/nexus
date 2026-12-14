// @vitest-environment jsdom
//
// AdminReauthGate — AMEND-nexus-admin-people-access-v0-1-0 Law G: the
// dialog offers the re-authentication methods the identity provider can
// check, not a fixed list that starts with one it cannot.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { AdminReauthGate } from './admin-reauth-gate.js';

const api = vi.hoisted(() => ({ vaultChallenge: vi.fn(), vaultVerify: vi.fn() }));
vi.mock('../../api.js', () => api);

function renderGate(methods?: readonly string[]): void {
  render(
    <AdminReauthGate
      principalId="p-admin"
      onSuccess={vi.fn()}
      onCancel={vi.fn()}
      {...(methods !== undefined ? { methods } : {})}
    />
  );
}

const offered = (): string[] =>
  screen.getAllByRole('option').map(option => (option as HTMLOptionElement).value);

beforeEach(() => {
  api.vaultChallenge.mockResolvedValue({
    ok: true,
    data: { challengeId: 'c1', prompt: 'Provide your API key to continue', expiresAt: '' },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AdminReauthGate', () => {
  it('offers only the methods the provider supports', () => {
    renderGate(['api_key_reauth']);
    expect(offered()).toEqual(['api_key_reauth']);
    expect(screen.queryByText('Password')).toBeNull();
  });

  it('starts on the first supported method and challenges with it', async () => {
    renderGate(['api_key_reauth']);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() =>
      expect(api.vaultChallenge).toHaveBeenCalledWith('p-admin', 'api_key_reauth')
    );
  });

  it('names a method it has no label for by its id', () => {
    renderGate(['webauthn_reauth', 'api_key_reauth']);
    expect(offered()).toEqual(['webauthn_reauth', 'api_key_reauth']);
    expect(screen.getByText('webauthn_reauth')).toBeTruthy();
  });

  it('offers both built-in methods when the provider does not say', () => {
    renderGate();
    expect(offered()).toEqual(['password_reauth', 'api_key_reauth']);
  });

  it('says so, and offers nothing, when the provider supports no method', () => {
    renderGate([]);
    expect(screen.getByText(/offers no way to re-authenticate/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });
});
