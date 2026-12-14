# Mailpit corridor audit — 2026-05-23

Owner-directed audit of the Mailpit demo-rehearsal corridor (admin → connect
→ send → governed receipt). Performed during the canonical-law consolidation
session at HEAD `a59b978` on branch `feat/beta1-admin-dashboard`. No push.

## Corridor target — 9 steps

The full corridor the owner asked for:

1. Admin signs into dashboard
2. Admin connects Mailpit through dashboard writer (connector create)
3. Admin probe / test-connection against live Mailpit
4. Workspace user signs in
5. User sends prompt asking to send email
6. Orch plans → NXS dispatch → Mailpit connector sends SMTP
7. NXS drops receipt to NXS-drop mailbox
8. Compile / return shows receipt in workspace
9. Verify email exists in Mailpit inbox

## Inventory snapshot (HEAD `a59b978`)

| # | Component                                                | State    | Anchor                                                       |
|---|----------------------------------------------------------|----------|--------------------------------------------------------------|
| 1 | Admin sign-in (elevated JWT + secondary auth)            | EXISTS   | `packages/interfaces/api/src/routes/admin-auth.ts`           |
| 2 | Connector create writer (POST /workspace/admin/setup/connectors) | EXISTS | `admin-writer.ts:1661` route + `MANIFEST_CONNECTORS` (`config/connectors/connectors.v1.yaml`) |
| 3 | Probe + test-connection routes                            | EXISTS   | `admin-writer.ts:1861` probe; `:test-connection` route follows |
| 3a| ConnectorProbeHandler wiring for `mailpit`                | EXISTS   | `admin-writer.ts:1067` (handler map); `scripts/nexus-main.ts ensureMailpitConnectors` registers an instance |
| 4 | Workspace user sign-in                                    | EXISTS   | dev-admin / persona JWT flow (see `tests/e2e/harness.ts`)    |
| 5 | Workspace POST /workspace/runs (typed prompt)             | EXISTS   | `packages/interfaces/api/src/routes/workspace.ts`            |
| 6 | Planner db-lexicon coverage for "send an email"           | EXISTS   | All 8 `fixtures/planner/db-lexicon/*.jsonl` files contain mail/mailpit entries (intent, capability, target, alias, lexical-term, workflow nodes/edges/template) |
| 6a| MailpitConnector send/read + allow-list enforcement       | EXISTS   | `packages/connectors/mailpit/mailpit.connector.ts` (1264 lines, production-grade) |
| 6b| Manifest entry `mailpit-local` (`enabled: true`, `dataClass: internal`) | EXISTS | `config/connectors/connectors.v1.yaml:73-79` |
| 7 | NXS dispatch → mailbox receipt (executed payload)         | PARTIAL  | NXS bridge logic exists; pre-existing `NXS-DISPATCH-BRIDGE-RETURNS-NULL` blocker surfaces on NXS-dependent paths (see DRIFT-LOG DL-001) — applies broadly, not Mailpit-specific |
| 8 | Compile / return shows receipt in workspace               | PARTIAL  | compile-return path returns `final_response` with payload, but the file/bundle-return law (PATCH-H §J.1) is doc-only — no production `FinalResponseArtifact.files[]` surface yet |
| 9 | Mailpit inbox visibility through API                      | EXISTS in connector | `MailpitConnector.testConnection()` does send+API-search roundtrip; `MailpitConnector.execute()` for read capability hits `/api/v1/messages` |
|10 | admin-mailpit-install integration test                    | EXISTS but SKIP-IF-NOT-RUNNING | `tests/integration/admin-mailpit-install.integration.test.ts` (559 lines) — exercises steps 1-3 + a real send. Skips when Mailpit substrate (`nexus-lab-test-bed`) is not reachable on 127.0.0.1:1025 / :8025 |
|11 | Workspace user → "send email" E2E                         | MISSING  | No dedicated e2e test that drives a real workspace POST → orch → NXS → mailpit-local → compile-return → workspace receipt round-trip. The closest analogue is `tests/e2e/10-gmail.e2e.test.ts`, which models *denial* paths for Gmail, not a successful Mailpit send |

## Mailpit substrate at HEAD `a59b978`

- `nc -z 127.0.0.1 1025` → SMTP NOT reachable.
- `nc -z 127.0.0.1 8025` → API NOT reachable.

The lab test-bed (`nexus-lab-test-bed` repo, `pnpm lab:up`) is not currently
running. All Mailpit integration / E2E tests will SKIP. The connector code
itself is unaffected; it only needs the substrate at run time.

## What blocks each remaining corridor step

| Step | What blocks it now                                                                                                | Resolution                                                                       |
|------|-------------------------------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------|
| 7    | `NXS-DISPATCH-BRIDGE-RETURNS-NULL` (pre-existing; E2E-23 surfaces it). Mailpit-specific NXS dispatch likely fails for the same reason. | Out of scope this session. Fix the bridge in a dedicated session. |
| 8    | `FinalResponseArtifact.files[]` surface not yet implemented (PATCH-H §J.1 doc-only).                              | Phase B follow-on (workspace download routes + signed file metadata).            |
| 11   | No E2E test drives the corridor end-to-end.                                                                       | Add a Mailpit-specific E2E that SKIPS when substrate not reachable.              |
| —    | Mailpit substrate down on this host.                                                                              | Owner must start `pnpm lab:up` in `nexus-lab-test-bed` before E2E can fire.      |

## What can be built now without an upstream fix

1. **Mailpit-specific workspace E2E (skip-when-substrate-down)**. Modeled
   on `admin-mailpit-install.integration.test.ts` skip logic. Drives:
   a real admin install → workspace user run with "send a test email to
   probe@mailpit.local" → assert run_closed + nxs_action with
   `finalOutcome=executed_successfully` + Mailpit API confirms the
   message landed.

   Production-quality constraint: the test must SKIP, not faux-pass, when
   either the substrate is not reachable OR the pre-existing bridge bug
   produces null. Faux-passing would violate the prompt's "do not fake
   anything to make it look like you finished."

2. **Documentation of corridor blockers**: this file.

## What CANNOT be built this session and why

| Item                                                          | Why                                                                                                                                                  |
|---------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------|
| Fix `NXS-DISPATCH-BRIDGE-RETURNS-NULL`                        | Pre-existing blocker; not in any Phase 7/8 scope per PROMPT; requires dedicated session.                                                              |
| Build `FinalResponseArtifact.files[]` workspace download routes | Phase B follow-on (multi-session); explicitly out of scope per PROMPT §8.1 "out of scope for: …workspace return path is not changed in this session." |
| Spin up Mailpit substrate                                     | Owner-managed; the test-bed lives in a sibling repo and is the owner's call to start.                                                                |
| Real send end-to-end on this host                              | Requires both substrate + bridge fix.                                                                                                                |

## Verdict

The corridor's structural pieces (admin auth, connector create, probe,
test-connection, connector implementation, lexicon coverage, planner
match) are all built and production-grade. Two production-side blockers
(bridge null + file-return surface) and one operational gap (no
substrate up on this host + no Mailpit-specific user-run E2E) prevent
running the full corridor today.

Recommended Phase 8 build:
1. Add `tests/e2e/13-mailpit-corridor.e2e.test.ts` (Mailpit-specific user-run E2E,
   skip-when-substrate-down).
2. Verify it skips cleanly on this host (substrate down).
3. Document the bridge-fix + file-return-surface follow-ons in the handoff.

No production code changes are recommended in Phase 8 beyond the new E2E.
Building the bridge fix or the file-return surface in this session would
violate the prompt's "do not invent a full callback system" production
discipline and would not fit the remaining token budget.
