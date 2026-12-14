// packages/workspace-ref/src/client/components/run-pending-notice.tsx
//
// Shown from "Send" until the server answers POST /workspace/runs. The
// server answers only when it has a result, and the run's id (which the
// step-by-step timeline needs) comes with that answer. Until then this
// notice is the only thing that can say the request is being worked on.
// A run on a local model can take minutes; without it the page showed
// "No runs yet" and a greyed-out box (friction log F-26).

import { useEffect, useState } from 'react';

interface RunPendingNoticeProps {
  /** The request, as the run list will title it. */
  title: string;
  /** ISO time at which the request was sent. */
  startedAt: string;
}

/** After this many seconds the notice explains why a wait can be long. */
const LONG_WAIT_SECONDS = 15;

export function formatWait(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

export function RunPendingNotice({ title, startedAt }: RunPendingNoticeProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const elapsed = (now - new Date(startedAt).getTime()) / 1000;

  return (
    <div className="nx-run-pending" role="status" aria-live="polite">
      <div className="nx-run-pending-title">
        <span className="nx-run-pending-spinner" aria-hidden="true" />
        Nexus is working on this request
        <span className="nx-run-pending-elapsed" data-testid="run-pending-elapsed">
          {formatWait(elapsed)}
        </span>
      </div>
      <div className="nx-run-pending-prompt">{title}</div>
      <div className="nx-run-pending-note">
        The steps appear here when Nexus answers. Keep this page open.
      </div>
      {elapsed >= LONG_WAIT_SECONDS && (
        <div className="nx-run-pending-note" data-testid="run-pending-long">
          A model that runs on your own hardware can take a few minutes to answer.
        </div>
      )}
    </div>
  );
}
