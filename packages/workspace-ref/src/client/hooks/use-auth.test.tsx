// @vitest-environment jsdom
//
// useAuth — AMEND-nexus-admin-people-access-v0-1-0 Law H: signing out ends
// the session on the server (workspace and elevated), then forgets it here.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { renderHook, act, cleanup, waitFor } from '@testing-library/react';
import { useAuth } from './use-auth.js';

const TOKEN = 'jwt-token';
const future = (): string => new Date(Date.now() + 3_600_000).toISOString();

function signedIn(): void {
  sessionStorage.setItem(
    'nexus_ws_token',
    JSON.stringify({ token: TOKEN, sessionId: 'sid-1', expiresAt: future() })
  );
  sessionStorage.setItem('nexus_ws_elev_sid', 'elev-1');
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  sessionStorage.clear();
  fetchMock = vi.fn(async () => ({ status: 200, json: async () => ({ ok: true }) }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useAuth.logout', () => {
  it('tells the server, with the token and the elevated session, then forgets both', async () => {
    signedIn();
    const { result } = renderHook(() => useAuth());
    expect(result.current.authenticated).toBe(true);

    await act(async () => {
      await result.current.logout();
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/workspace/auth/logout');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${TOKEN}`,
      'X-Elevated-Session': 'elev-1',
    });
    expect(sessionStorage.getItem('nexus_ws_token')).toBeNull();
    expect(sessionStorage.getItem('nexus_ws_elev_sid')).toBeNull();
    expect(result.current.authenticated).toBe(false);
  });

  it('still signs out here when the server cannot be reached', async () => {
    signedIn();
    fetchMock.mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() => useAuth());
    await act(async () => {
      await result.current.logout();
    });
    await waitFor(() => expect(result.current.authenticated).toBe(false));
    expect(sessionStorage.getItem('nexus_ws_token')).toBeNull();
    expect(sessionStorage.getItem('nexus_ws_elev_sid')).toBeNull();
  });
});
