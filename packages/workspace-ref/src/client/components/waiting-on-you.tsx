/**
 * "Waiting on you" — the signed-in person's approval inbox
 * (AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §3.3, §3.4).
 *
 * Lists the pending requests on channels that name this person: the run,
 * the action and its target system, who asked, why, and when it expires.
 * Grant / Deny go through the existing signing route (workspace spec §7.8:
 * the server signs with the person's approver key; Gate 05 verifies it and
 * checks the person is named on the channel). A refused decision is shown.
 */
import { useCallback, useEffect, useState } from 'react';
import { listPendingApprovals, submitApproval, type PendingApprovalItem } from '../api.js';

function expiresIn(iso: string, now: number): string {
  const s = Math.max(0, Math.round((Date.parse(iso) - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function WaitingOnYou({ pollMs = 5000 }: { pollMs?: number }) {
  const [items, setItems] = useState<PendingApprovalItem[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    const res = await listPendingApprovals().catch(() => null);
    if (res && res.ok && Array.isArray(res.data)) setItems(res.data);
    setNow(Date.now());
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), pollMs);
    return () => clearInterval(t);
  }, [refresh, pollMs]);

  async function decide(item: PendingApprovalItem, decision: 'approved' | 'denied') {
    setBusy(item.approvalId);
    setErrors(e => ({ ...e, [item.approvalId]: '' }));
    const res = await submitApproval(item.runId, item.approvalId, decision).catch(
      (err: unknown) => ({ ok: false as const, error: String(err) })
    );
    setBusy(null);
    if (!res.ok) {
      setErrors(e => ({ ...e, [item.approvalId]: res.error ?? 'The decision was refused' }));
      return;
    }
    await refresh();
  }

  if (items.length === 0) return null;
  return (
    <div className="nx-sidebar-section" data-testid="waiting-on-you">
      <div className="nx-sidebar-label">Waiting on you</div>
      {items.map(item => (
        <div
          key={item.approvalId}
          className="nx-approval-card nx-approval-card--compact"
          data-testid={`waiting-${item.approvalId}`}
        >
          <div className="nx-approval-header">
            Approval needed · {item.actionSummary}
            {item.proposedTarget?.system ? ` → ${item.proposedTarget.system}` : ''}
          </div>
          <div className="nx-approval-body">
            <div>Asked by {item.principalDisplayName ?? 'unknown'}</div>
            {item.contextSummary ? <div>{item.contextSummary}</div> : null}
            <div className="nx-approval-meta">
              Run {item.runId.slice(0, 8)} · expires in {expiresIn(item.expiresAt, now)}
            </div>
          </div>
          {errors[item.approvalId] ? (
            <div className="nx-approval-error" data-testid={`waiting-error-${item.approvalId}`}>
              {errors[item.approvalId]}
            </div>
          ) : null}
          <div className="nx-approval-actions">
            <button
              type="button"
              className="nx-btn nx-btn--approve"
              data-testid={`grant-${item.approvalId}`}
              disabled={busy === item.approvalId}
              onClick={() => void decide(item, 'approved')}
            >
              Grant
            </button>
            <button
              type="button"
              className="nx-btn nx-btn--deny"
              data-testid={`deny-${item.approvalId}`}
              disabled={busy === item.approvalId}
              onClick={() => void decide(item, 'denied')}
            >
              Deny
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
