// packages/workspace-ref/src/client/main.tsx
// AMEND-nexus-spec-workspace-v1-1-1 §1.1
// SPEC-addendum-beta1-admin-dashboard-v0-1 §2.1 — auth state machine.
// Owner ruling SCOPE-A01 (2026-05-06): real /admin URL route, no router dep.
// Owner ruling OR-001/OR-002 (2026-05-06): admin gate via 'nexus-admin' role.
//
// OD-WS-003: Minimal Vite+React consumer of routes/events.
// Must display FinalResponseArtifact as opaque governed artifact [GWS4-AUD-02].

import { StrictMode, useState, useEffect, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import './admin-styles.css';

import { useAuth } from './hooks/use-auth.js';
import { useRunEvents } from './hooks/use-run-events.js';
import { useMe } from './hooks/use-me.js';
import { useElevatedSession } from './hooks/use-elevated-session.js';
import { useRoute } from './hooks/use-route.js';
import { Login } from './components/login.js';
import { Sidebar, type RunEntry, type RunOutcome } from './components/sidebar.js';
import { WaitingOnYou } from './components/waiting-on-you.js';
import { RunPendingNotice } from './components/run-pending-notice.js';
import { PromptPanel, type PromptSubmission } from './components/prompt-panel.js';
import { RunDisplay, type SentRequest } from './components/run-display.js';
import { AdminEntryButton } from './components/admin/admin-entry-button.js';
import { AdminReauthGate } from './components/admin/admin-reauth-gate.js';
import { SignOutButton } from './components/sign-out-button.js';
import { AdminDashboardShell } from './components/admin/admin-dashboard-shell.js';
import {
  createRun,
  listAgents,
  listModels,
  listWorkspaces,
  type WorkspaceCatalogItem,
  uploadFile,
  type CatalogItem,
} from './api.js';
import { computeRunTimeline } from './components/run-stage-reducer.js';

// ── File entry for sidebar ──────────────────────────

interface FileEntry {
  fileId: string;
  filename: string;
}

// ── App ───────────────────────────────────────────────────────────────────

function App() {
  const auth = useAuth();
  const me = useMe(auth.authenticated);
  const elev = useElevatedSession();
  const { route, navigate } = useRoute();
  const runEvents = useRunEvents();

  const [runs, setRuns] = useState<RunEntry[]>([]);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [agents, setAgents] = useState<CatalogItem[]>([]);
  const [models, setModels] = useState<CatalogItem[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceCatalogItem[]>([]);
  const [submitting, setSubmitting] = useState(false);
  // The request between "Send" and the server's answer (F-26). It has no
  // run id yet; see RunPendingNotice.
  const [pendingRun, setPendingRun] = useState<{ title: string; startedAt: string } | null>(null);
  // What this page sent for each run: the ledger keeps only the prompt's
  // digest, and Accept Suggestions re-issues the same request (§3.7).
  const [sentRequests, setSentRequests] = useState<Record<string, SentRequest>>({});
  const [selectedAgent, setSelectedAgent] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [selectedWorkspace, setSelectedWorkspace] = useState('');
  const [planRejection, setPlanRejection] = useState<{
    reason: string;
    reasonDetail: string;
  } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Load catalogs on auth (workspace view).
  useEffect(() => {
    if (!auth.authenticated) return;
    void (async () => {
      const [agentRes, modelRes, workspaceRes] = await Promise.all([
        listAgents(),
        listModels(),
        listWorkspaces(),
      ]);
      if (agentRes.ok && agentRes.data) setAgents(agentRes.data);
      if (modelRes.ok && modelRes.data) setModels(modelRes.data);
      if (workspaceRes.ok && workspaceRes.data) setWorkspaces(workspaceRes.data);
    })();
  }, [auth.authenticated]);

  // Acceptance gate #1: non-admin users may not enter /admin route.
  // If a non-admin reaches /admin (deep link / refresh / popstate), bounce home.
  useEffect(() => {
    if (route === 'admin' && !me.loading && !me.isAdmin) {
      navigate('workspace');
    }
  }, [route, me.loading, me.isAdmin, navigate]);

  // Handle run selection
  const handleSelectRun = useCallback(
    (runId: string) => {
      setActiveRunId(runId);
      runEvents.subscribe(runId);
    },
    [runEvents]
  );

  // Handle prompt submission → POST /workspace/runs
  //
  // CLAUDE-CODE-FIX-SSE-AND-PLAN-REVIEW BUG-1: subscribe MUST happen for
  // every successfully-created run so the timeline can render, including
  // after a previous run was denied. The server-side fix guarantees the
  // POST returns `{ ok:true, runId }` whenever the run was created on disk;
  // here we always invoke `runEvents.subscribe(runId)` on that path. If the
  // POST itself fails (network/5xx), surface the error in the UI rather
  // than swallowing it.
  const handleSubmit = useCallback(
    async (submission: PromptSubmission) => {
      setSubmitting(true);
      setPendingRun({
        title: submission.prompt.slice(0, 60) || 'Governed run',
        startedAt: new Date().toISOString(),
      });
      setPlanRejection(null);
      setSubmitError(null);
      try {
        if (!submission.agents?.length && selectedAgent) {
          submission.agents = [selectedAgent];
        }
        // Topbar model dropdown — endpointId selected by the user. Empty string
        // means "Auto (policy)"; in that case we omit preferredEndpointId so
        // the orchestrator and NVG run their normal policy-driven routing.
        if (selectedModel && !submission.preferredEndpointId) {
          submission.preferredEndpointId = selectedModel;
        }
        // AMEND-nexus-admin-arc4-fixups §1.2 — workspace selector. Empty
        // string means "Auto (first-enabled)" so the server keeps its
        // legacy fallback behavior; set explicitly when the user picks
        // a specific workspace (e.g. nexus-chat-default for chat tier).
        if (selectedWorkspace && !submission.workspaceSocketId) {
          submission.workspaceSocketId = selectedWorkspace;
        }

        const res = await createRun(submission as unknown as Record<string, unknown>);
        if (res.ok && res.data) {
          const { runId, planPreview } = res.data;

          // HL#4 (component outline §HL #4 + fix-spec 2026-05-23 §4): the
          // synchronous OrchestratorPlanPreview signals a planner-infeasibility
          // user-decision state via `requiresUserApproval: true`. When the
          // planner attached an executable RejectionCheckbackPayload, it
          // lands on `preview.rejection` carrying reason + reasonDetail —
          // we read those for an immediate UI hint while the SSE stream
          // catches up. (When `rejection` is null — malformed plan or
          // planner-without-alternatives — the SSE-driven timeline picks
          // up the reason from the `planner_infeasible` event detail.)
          //
          // Pre-2026-05-23 this branch checked `preview['rejected'] === true`,
          // a field that does not exist on OrchestratorPlanPreview — the
          // check was dead and the synchronous hint never rendered.
          const preview = planPreview as Record<string, unknown> | null;
          if (preview && preview['requiresUserApproval'] === true) {
            const rejection = preview['rejection'] as Record<string, unknown> | null;
            if (rejection !== null && rejection !== undefined) {
              setPlanRejection({
                reason: (rejection['reason'] as string) ?? 'planner_infeasible',
                reasonDetail: (rejection['reasonDetail'] as string) ?? '',
              });
            }
          }

          const newRun: RunEntry = {
            runId,
            title: submission.prompt.slice(0, 60) || 'Governed run',
            status: 'open',
            timestamp: new Date().toISOString(),
          };
          setRuns(prev => [newRun, ...prev]);
          setSentRequests(prev => ({
            ...prev,
            [runId]: {
              prompt: submission.prompt,
              preferredEndpointId: submission.preferredEndpointId ?? null,
              workspaceSocketId: submission.workspaceSocketId ?? null,
            },
          }));
          setActiveRunId(runId);
          runEvents.subscribe(runId);
          // Planner-rejection counter-suggestion arrived in the synchronous
          // POST response (preview.rejection = RejectionCheckbackPayload).
          // The server also writes a `plan_checkback_sent` ledger event so
          // SSE replay carries the same payload — but if SSE is slow or
          // drops the modal never appears (this is what blocked the
          // operator's "I never see a callback land in workspace" path).
          // Inject the synthetic event into the local events array right
          // after subscribe() runs its synchronous setEvents([]) reset.
          // The reducer (run-stage-reducer.ts:399 extractPendingPlannerCheckback)
          // picks it up immediately; when the real SSE-delivered event
          // arrives later the reducer keeps the most-recent matching one
          // (idempotent — same payload).
          if (preview && preview['rejection'] !== null && preview['rejection'] !== undefined) {
            runEvents.injectEvent({
              type: 'plan_checkback_sent',
              runId,
              detail: { checkbackPayload: preview['rejection'] as Record<string, unknown> },
              timestamp: new Date().toISOString(),
            });
          }
          // CLAUDE-CODE-FILE-ATTACH Phase A — files were just bound to
          // this run by the server; the workspace file store rejects
          // re-binding a 'bound' file to another run. Clear locally so
          // the next prompt starts with no attachments. The blob bytes
          // remain readable from the run we just started; nothing is
          // deleted, only the staging UI list.
          setFiles([]);
        } else {
          // ok:false — POST itself failed. The runId was never returned, so
          // there's nothing to subscribe to. Show the error instead of
          // silently dropping it (operator otherwise sees a dead UI).
          setSubmitError(res.error ?? 'Run creation failed (no runId returned).');
        }
      } catch (err) {
        // Network or fetch-layer failure (e.g., server killed mid-request).
        // Same surface — the operator sees the failure and can retry.
        setSubmitError(err instanceof Error ? err.message : 'Network error while creating run.');
      } finally {
        setSubmitting(false);
        setPendingRun(null);
      }
    },
    [runEvents, selectedAgent, selectedModel, selectedWorkspace]
  );

  // Accept Suggestions opened a new run for the same request: list it,
  // keep its request, and open it.
  const handleRunReissued = useCallback(
    (newRunId: string, sourceRunId: string) => {
      setSentRequests(prev =>
        prev[sourceRunId] ? { ...prev, [newRunId]: prev[sourceRunId]! } : prev
      );
      setRuns(prev => {
        const source = prev.find(r => r.runId === sourceRunId);
        const entry: RunEntry = {
          runId: newRunId,
          title: source?.title ?? 'Governed run',
          status: 'open',
          timestamp: new Date().toISOString(),
        };
        return [entry, ...prev];
      });
      setPlanRejection(null);
      setActiveRunId(newRunId);
      runEvents.subscribe(newRunId);
    },
    [runEvents]
  );

  // Handle file upload
  const handleFileUpload = useCallback(async () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = async () => {
        const base64 = (reader.result as string).split(',')[1] ?? '';
        const res = await uploadFile(file.name, file.type || 'application/octet-stream', base64);
        if (res.ok && res.data) {
          setFiles(prev => [...prev, { fileId: res.data!.fileId, filename: file.name }]);
        }
      };
      reader.readAsDataURL(file);
    };
    input.click();
  }, []);

  // Update run status / outcome when events indicate closure. We re-run the
  // play-by-play reducer here so the sidebar reflects the same denial state
  // the timeline shows in the main pane.
  useEffect(() => {
    if (!activeRunId) return;
    const timeline = computeRunTimeline(runEvents.events);
    if (!timeline.closed) {
      // Open and waiting on the person is its own state: not running, and
      // not denied (Hard Law 4).
      setRuns(prev =>
        prev.map(r =>
          r.runId === activeRunId && r.awaitingUser !== timeline.awaitingUser
            ? { ...r, awaitingUser: timeline.awaitingUser }
            : r
        )
      );
      return;
    }
    const outcome: RunOutcome = timeline.cancelledByUser
      ? 'cancelled'
      : timeline.failure
        ? timeline.failure.governanceDenied
          ? 'denied'
          : 'error'
        : 'success';
    setRuns(prev =>
      prev.map(r =>
        r.runId === activeRunId
          ? { ...r, status: 'closed' as const, outcome, awaitingUser: false }
          : r
      )
    );
  }, [runEvents.events, runEvents.status, activeRunId]);

  // ── Render: not authenticated ──────────────────────────────────────────

  if (!auth.authenticated) {
    return <Login onLogin={auth.login} loading={auth.loading} error={auth.error} />;
  }

  // ── Render: admin route (gated) ────────────────────────────────────────
  // SPEC §2.1 state machine: workspaceAuthenticated → adminEligible → reauth → shell.

  if (route === 'admin' && me.isAdmin) {
    if (!elev.elevatedSessionId || !elev.valid) {
      return (
        <AdminReauthGate
          principalId={me.data?.principalId ?? ''}
          {...(me.data?.elevatedAuthMethods ? { methods: me.data.elevatedAuthMethods } : {})}
          onSuccess={sid => elev.set(sid)}
          onCancel={() => navigate('workspace')}
        />
      );
    }
    return (
      <AdminDashboardShell
        principalId={me.data?.principalId ?? ''}
        remainingSeconds={elev.remainingSeconds}
        elevatedSessionId={elev.elevatedSessionId ?? ''}
        onExitToWorkspace={() => navigate('workspace')}
        onLogoutElevated={() => {
          elev.clear();
          navigate('workspace');
        }}
      />
    );
  }

  // ── Render: workspace view (default) ───────────────────────────────────

  return (
    <div className="nx-app">
      {/* Top bar */}
      <header className="nx-topbar">
        <span className="nx-topbar-title">Nexus Workspace</span>
        <span className="nx-badge nx-badge--governed">Governed</span>
        <div className="nx-topbar-spacer" />
        <div className="nx-topbar-controls">
          <select
            className="nx-select"
            aria-label="Agent"
            title="Agent: who does the work"
            value={selectedAgent}
            onChange={e => setSelectedAgent(e.target.value)}
          >
            <option value="">Select an agent</option>
            {agents
              .filter(a => a.selectable)
              .map(a => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
          </select>
          <select
            className="nx-select"
            aria-label="Model"
            title="Model: which model answers, when a model is needed"
            value={selectedModel}
            onChange={e => setSelectedModel(e.target.value)}
          >
            <option value="">Auto (policy)</option>
            {/* CLAUDE-CODE-MODEL-PREFERENCE-TRANSPARENCY §5 — show every
                visible endpoint; mark unhealthy ones disabled with a
                "(unhealthy)" suffix. The HTML `disabled` attribute keeps
                the user from selecting them while still exposing that the
                endpoint exists. Filtering by `visible` is the catalog's
                blueprint §3.4.3 separation: visible = capability-ceiling,
                selectable = currently-invokable. */}
            {models
              .filter(m => m.visible)
              .map(m => (
                <option key={m.id} value={m.id} disabled={!m.selectable}>
                  {m.name}
                  {m.selectable ? '' : ' (unhealthy)'}
                </option>
              ))}
          </select>
          {/* AMEND-nexus-admin-arc4-fixups §1.2 — workspace selector. Empty
              value defaults to "Auto" so the server's existing first-enabled
              fallback runs unchanged. Pick a workspace explicitly to target
              chat tier (nexus-chat-default) or any future workspace shape. */}
          <select
            className="nx-select"
            aria-label="Workspace"
            title="Workspace: governed actions, or chat"
            value={selectedWorkspace}
            onChange={e => setSelectedWorkspace(e.target.value)}
          >
            <option value="">Default workspace</option>
            {workspaces
              .filter(w => w.selectable)
              .map(w => (
                <option key={w.id} value={w.id} title={w.description}>
                  {w.name}
                </option>
              ))}
          </select>
          <AdminEntryButton isAdmin={me.isAdmin} onClick={() => navigate('admin')} />
          <SignOutButton onSignOut={() => void auth.logout()} sessionId={auth.sessionId} />
        </div>
      </header>

      {/* Body: sidebar + main */}
      <div className="nx-body">
        <Sidebar
          runs={runs}
          activeRunId={activeRunId}
          files={files}
          onSelectRun={handleSelectRun}
          pendingRun={pendingRun}
          top={<WaitingOnYou />}
        />

        <main className="nx-main">
          {/* While a request is sent and not yet answered, the notice stands
              in for the timeline: the earlier run's steps under a "working"
              notice would read as the new request's steps. */}
          {pendingRun !== null ? (
            <RunPendingNotice title={pendingRun.title} startedAt={pendingRun.startedAt} />
          ) : (
            <RunDisplay
              runId={activeRunId}
              events={runEvents.events}
              status={runEvents.status}
              planRejection={planRejection}
              chatWorkspaces={workspaces
                .filter(w => w.selectable && w.entryMode === 'free_chat')
                .map(w => w.name)}
              sentRequest={activeRunId ? (sentRequests[activeRunId] ?? null) : null}
              onRunReissued={handleRunReissued}
            />
          )}

          {/* CLAUDE-CODE-FIX-SSE-AND-PLAN-REVIEW BUG-1: surface errors that
              previously failed silently. submitError covers POST-level
              failures (network/5xx); runEvents.error covers SSE failures
              (mint failed, stream dropped). Without these the operator
              would see a frozen UI and assume the system hung. */}
          {submitError ? (
            <div className="nx-error-banner" role="alert">
              <strong>Run not created:</strong> {submitError}
              <button
                type="button"
                className="nx-error-banner-close"
                onClick={() => setSubmitError(null)}
                aria-label="Dismiss"
              >
                ×
              </button>
            </div>
          ) : null}
          {!submitError && runEvents.error ? (
            <div className="nx-error-banner nx-error-banner--warn" role="status">
              {runEvents.error}
            </div>
          ) : null}

          <PromptPanel
            agents={agents}
            preferredEndpointId={selectedModel}
            attachedFiles={files}
            onRemoveFile={fileId => setFiles(prev => prev.filter(f => f.fileId !== fileId))}
            onSubmit={submission => void handleSubmit(submission)}
            onFileUpload={() => void handleFileUpload()}
            disabled={submitting}
          />
        </main>
      </div>
    </div>
  );
}

// ── Mount ─────────────────────────────────────────────────────────────────

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
