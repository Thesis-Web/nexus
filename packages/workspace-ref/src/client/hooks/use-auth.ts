// packages/workspace-ref/src/client/hooks/use-auth.ts
// AMEND-nexus-spec-workspace §5.2 — workspace JWT auth consumer.

import { useState, useCallback, useEffect } from 'react';
import {
  login as apiLogin,
  logout as apiLogout,
  setToken,
  getToken,
  type LoginResult,
} from '../api.js';
import { ELEVATED_SESSION_STORAGE_KEY } from './use-elevated-session.js';

export interface AuthState {
  authenticated: boolean;
  token: string | null;
  sessionId: string | null;
  expiresAt: string | null;
  loading: boolean;
  error: string | null;
}

export function useAuth() {
  const [state, setState] = useState<AuthState>(() => {
    const saved = sessionStorage.getItem('nexus_ws_token');
    if (saved) {
      try {
        const parsed = JSON.parse(saved) as { token: string; sessionId: string; expiresAt: string };
        if (new Date(parsed.expiresAt).getTime() > Date.now()) {
          setToken(parsed.token);
          return {
            authenticated: true,
            token: parsed.token,
            sessionId: parsed.sessionId,
            expiresAt: parsed.expiresAt,
            loading: false,
            error: null,
          };
        }
      } catch {
        /* expired or corrupt — fall through */
      }
      sessionStorage.removeItem('nexus_ws_token');
    }
    return {
      authenticated: false,
      token: null,
      sessionId: null,
      expiresAt: null,
      loading: false,
      error: null,
    };
  });

  const login = useCallback(async (type: string, value: string) => {
    setState(s => ({ ...s, loading: true, error: null }));
    try {
      const res = await apiLogin(type, value);
      if (!res.ok || !res.data) {
        setState(s => ({ ...s, loading: false, error: res.error ?? 'Login failed' }));
        return;
      }
      const { token, workspaceAuthSessionId, expiresAt } = res.data;
      setToken(token);
      sessionStorage.setItem(
        'nexus_ws_token',
        JSON.stringify({ token, sessionId: workspaceAuthSessionId, expiresAt })
      );
      setState({
        authenticated: true,
        token,
        sessionId: workspaceAuthSessionId,
        expiresAt,
        loading: false,
        error: null,
      });
    } catch (err) {
      setState(s => ({
        ...s,
        loading: false,
        error: err instanceof Error ? err.message : 'Login failed',
      }));
    }
  }, []);

  /** Forget the session in this browser. */
  const forget = useCallback(() => {
    setToken(null);
    sessionStorage.removeItem('nexus_ws_token');
    sessionStorage.removeItem(ELEVATED_SESSION_STORAGE_KEY);
    setState({
      authenticated: false,
      token: null,
      sessionId: null,
      expiresAt: null,
      loading: false,
      error: null,
    });
  }, []);

  /**
   * Sign out (AMEND-nexus-admin-people-access Law H): end the workspace
   * session and any elevated session on the server, then forget both here.
   * If the server cannot be reached the browser still forgets them; the
   * server-side session then ends at its own expiry.
   */
  const logout = useCallback(async () => {
    try {
      await apiLogout(sessionStorage.getItem(ELEVATED_SESSION_STORAGE_KEY));
    } catch {
      // Unreachable server: fall through and sign out locally.
    }
    forget();
  }, [forget]);

  // Auto-expire check
  useEffect(() => {
    if (!state.expiresAt) return;
    const ms = new Date(state.expiresAt).getTime() - Date.now();
    // An expired session is already dead on the server: forget it here.
    if (ms <= 0) {
      forget();
      return;
    }
    const timer = setTimeout(forget, ms);
    return () => clearTimeout(timer);
  }, [state.expiresAt, forget]);

  return { ...state, login, logout };
}
