# AMEND-nexus-workspace-run-truth — v0.1.0

**Status:** IMPLEMENTED on branch `fix/setup-friction-20261214` (commits `cd6adca`, `5d369f1`, `5117449`, `9285d42`, `dacef9a`), walked live 2026-12-14; pending owner ratification. Owner direction 2026-12-14: "fix it CORRECT AND COMPLETE", tests first.

**Amends:** the workspace run page (`packages/workspace-ref/src/client/components/run-stage-reducer.ts` and its cards), the admin ledger viewer (`routes/admin-ledger.ts`, `ledger-viewer-panel.tsx`), the observability surface (`routes/admin-setup.ts`), the page routes of the API server, and the `failureReason` written for a governed action.

**Pins:**
- Outline Hard Law 4 (lines 87-100): "Orch may not deny, reject, terminate, or fail a run"; "Orch itself does not emit a terminal run-closed event"; the person gets "rephrase / provide data / pick alternative / cancel".
- `packages/orch-ref/src/run-coordinator.ts:250-265`: `plan_checkback_required` is "the unconditional 'needs user input' audit signal"; the run "stays OPEN until the user decides".
- `packages/interfaces/api/src/routes/workspace.ts:1050-1066` (HOLE-LIFECYCLE-001): `planner_infeasible` → "run STAYS OPEN until user cancels".
- Owner ruling 2026-05-23 (fix-spec §4, DRIFT-LOG D-02/D-03): the planner suggestion card has one control, Cancel Run; "Run it anyway" is open.
- `AMEND-nexus-planner-chat-tier-v0-2-0.md` §8.A 8.7 (permanently rejected): "workspace.entryMode is the signed source of truth. No prompt-content sniffing."
- `AMEND-nexus-final-outcome-canonicalization-v0-1-0.md`: `FINAL_OUTCOME` is a closed enum; this amendment does not touch it.
- Owner ruling SCOPE-A01 (2026-05-06): the admin dashboard has a real `/admin` address.
- Blueprint §2.2: API routes, then static assets, then the page fallback.

## §1. Trace — what was wrong and why

Nothing here was a missing module. Each fault was a screen saying something the ledger did not say.

1. **A run that waits on the person was drawn as closed in error.** The ledger for a prompt the planner cannot map is `run_opened, planner_plan_trace, planner_infeasible, plan_checkback_required, unmapped_prompt` and no `run_closed` (Hard Law 4 obeyed by the server). The page did not know `planner_plan_trace` and `unmapped_prompt`; its fallback put unknown events in the "Run closed" bucket. That closed the run on the page, and "any later stage has events" then ticked five steps that never ran.
2. **The planner's request for a decision was read as a model-tier review.** One event type, `plan_checkback_required`, carries both. The tier card printed the fixed words "no healthy endpoints" on every card and a dead "Allow".
3. **The same words got two different refusals** depending on whether an agent was picked (`unmappable_request` vs `malformed_request: cannot infer required capabilities`).
4. **A governed action was described as a model call.** "Request Denied at NVG Wall … No data was sent to or received from any model" for an NXS action the connector failed; the reason on the ledger was only `nxs_dispatch_failed: error_dispatch`.
5. **The ledger viewer** listed an open, waiting run as DENIED and a connector failure as DENIED; showed no gate decisions; cut every id to `00000000…`; cut words as if they were ids; and its surface reported "no browser-callable route" for routes that had been built.
6. **`GET /admin`** was answered by the bearer guard of the legacy `/admin/*` API.
7. **Nothing said a request was being worked on** between Send and the server's answer.

## §2. Laws

- **Law 1 — a screen says only what the ledger says.** No fixed verdict text ("no healthy endpoints", "NXS mode is observe"). A step with no events of its own is never ticked. An event type the page does not know rides the last stage that had a known event; it never opens or closes anything.
- **Law 2 — open and waiting is its own state (Hard Law 4).** A run with `planner_infeasible`, or with a `plan_checkback_required` not yet resolved, and no terminal event, is "Needs your decision" on the run list and "waiting on user" in the ledger viewer. It is not denied and not closed.
- **Law 3 — cancelled by the person is not an error.** `user_cancelled_run` (or `run_closed` with `closeReason: user_cancelled`) closes the run as "Cancelled by you".
- **Law 4 — a refusal and a failure are different words.** "Request Denied" / `denied` only when a gate or the wall refused (`node_failed.governanceDenied === true`). Anything else is "Run stopped" / `error`.
- **Law 5 — a stop is named for the checkpoint it happened at.** A governed action stops at the NXS gates; the card says so and says nothing of a model. The step is labelled "NXS gates — Governed action" when the node wrote `nxs_action`.
- **Law 6 — the reason travels with the failure.** `node_failed.failureReason` for a governed action is `nxs_dispatch_failed: <finalOutcome> (<gate> refused: <denialCode>: <reason>)` or `(… <gate>: <errorType>: <redactedSummary>)`. Only display-safe fields: never the connector's raw error message. The evidence viewer lists every gate decision.
- **Law 7 — the same words get the same refusal** with or without a picked agent (also Law 1 of `AMEND-nexus-planner-agent-assignment-v0-1-0`).
- **Law 8 — the refusal says what to do, and adds no control.** For `unmappable_request` the card says this workspace runs governed actions and names the chat workspace(s) to pick. Cancel Run stays the only control; nothing routes by prompt content.
- **Law 9 — an id is shown so it can be told apart.** Head and tail (`00000000…0031`); only a uuid or hex digest is shortened.
- **Law 10 — the page's own address is served as a page.** `GET /admin` exactly, before the guarded API; every other method and sub-path still meets the guard.
- **Law 11 — a sent request is visibly in progress** until the server answers.

## §3. As built

| Law | Where | Test |
|---|---|---|
| 1, 2, 3, 5 | `run-stage-reducer.ts` (`bucketEvents` last-touched fallback; `statusForStage`; `awaitingUser`, `cancelledByUser`, `failure.viaNxs`; `nodeStageLabel`; `noResponseOutcome`) | `run-stage-reducer.test.ts` (+10) |
| 1 | `run-checkback-card.tsx` | `run-checkback-card.test.tsx` (4) |
| 2, 3 | `sidebar.tsx`, `main.tsx` | `sidebar.test.tsx` (6) |
| 4, 5 | `run-denial-card.tsx` | `run-denial-card.test.tsx` (4) |
| 6 | `scripts/nxs-failure-reason.ts`, used at `scripts/nexus-main.ts` (NXS node executor) | `scripts/nxs-failure-reason.test.ts` (4) |
| 2, 4 | `routes/admin-ledger.ts` `summarizeRuns` (`waiting_on_user`; `governanceDenied`) | `tests/api/admin-ledger-status.test.ts` (8) |
| 1, 6 | `ledger-viewer-panel.tsx` (`EvidenceDecisions`, empty state, `StatusPill`); `routes/admin-setup.ts` `composeObservabilitySurface` | `ledger-viewer-panel.test.tsx` (4) |
| 7 | `packages/planners/db-lexicon/src/db-lexicon-planner.ts` `rejectUnmappable`; `internal/preflight.ts` `PreflightUnmappable` | `db-lexicon-planner.test.ts` (Law 1 test) |
| 8 | `planner-suggestion-card.tsx` (`chatWorkspaces`, `runClosed`); typed `entryMode` on `/workspace/catalogs/workspaces` | `planner-suggestion-card.test.tsx` (+4) |
| 9 | `client/short-id.ts`, used by the run page, DAG view, actor table, ledger viewer | `short-id.test.ts` (4) |
| 10 | `packages/interfaces/api/src/page-routes.ts`, wired in `server.ts` | `tests/api/admin-page-route.test.ts` (5) |
| 11 | `run-pending-notice.tsx`, `sidebar.tsx` `pendingRun` | `run-pending-notice.test.tsx` (3) |

Unit suite after the last commit: 150 files, 1853 passed. Typecheck clean. Build 15/15.

## §4. Live proof (dashboard and workspace page only, 2026-12-14)

- "Who are you?" with an agent picked: run list "Needs your decision"; Planning ✗ with the reason; Plan Review ◎ waiting; every later step ○; no tier card; the suggestion card names `nexus-chat-default`. Cancel Run → "Cancelled — just now", "Run closed ✓ Cancelled by you", no button left on the card. (`shots/item5-01`, `item6-01`, `item6-02`)
- "search sales records" as dev-admin with the sales agent: "Run Stopped at NXS gates — nxs_dispatch_failed — error_dispatch (gate_06_execution: INVALID_PAYLOAD: [postgres:sales-finance] denied: invalid payload shape)"; Governed Response not ticked. (`item6-03`)
- A local-model chat run: "Working…" in the run list and "Nexus is working on this request 4s" until the answer. (`item6-04`)
- `/admin` loaded directly: 200, the page. `POST /admin/templates` and `GET /admin/templates` without a bearer: 401.
- Ledger viewer: WAITING ON USER, ERROR, CANCELLED, COMPLETED as the ledger says; Evidence tab lists gate_01…gate_06 and "connector failure · INVALID_PAYLOAD · …"; ids `00000000…0031`; `branch: preflight_preferred_agents` whole. Surface reads "ready". (`item6-05`, `item6-06`)

## §5. Not done, and why

- **The server answers `POST /workspace/runs` only when the run is over.** Law 11 is met by a notice, not by live steps: the run id arrives with the answer, so a run cannot be watched or cancelled while it runs. Changing that changes the route's contract (the synchronous `planPreview`) and is the owner's design decision.
- **`finalOutcome` still names every Gate 02 refusal `denied_oct`.** The enum is ratified; the gate and denial code are now carried beside it (Law 6), not in place of it.
- **A failed NXS node's output slot shows "✓"** in the plan view because a failure receipt was written to it. Not changed.
- **Reloading `/admin` lands on the workspace page** when the elevated session is gone; the person presses "Nexus-Admin" again. The elevated session is deliberately not restored from the browser.
- **Plain words in the lexicon** ("show", "list", "read"; friction log F-20): lexicon data, two admin signatures. Not touched.
- **"Run as chat" / automatic chat routing / chat as the default workspace:** against the pins above. Not built.
- Observed, not looked into: Gate 04 allowed a `sales-finance` search under a rule named `allow-supervised-agent-read-warehouse`.
