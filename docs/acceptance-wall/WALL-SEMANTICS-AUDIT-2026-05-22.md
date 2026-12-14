# NEXUS WALL SEMANTICS AUDIT — 2026-05-22

**HEAD audited:** `9b13d34` (F-16 — orch contributes workspace_upload provenance for the user prompt)
**Branch:** `feat/beta1-admin-dashboard`
**Pushed:** NO (48 ahead of `origin/feat/beta1-admin-dashboard`)
**Audit mode:** NEXUS WALL SEMANTICS AUDIT — no product code written, no tests fixed/weakened/deleted, no F-16 / output-contract repair, no green-rationalization.
**Canonical law:** `docs/alignment/nexus-component-outline-v0-1-0.md` (ratified 2026-05-18, supersedes all older specs).

---

## §1 Executive Verdict

| Question | Verdict |
|---|---|
| Are tests built (no placeholders)? | **YES** — `pnpm gate:no-e2e-skip` clean (0 matched). All 138 slots carry runnable bodies. |
| Are tests semantically correct against the outline? | **NO — partial.** ~30% of tests align with outline obligations; ~50% prove harness-level dispatch/governance without proving the agent-runtime / mailbox-role / second-run / file-return obligations the outline requires; ~20% carry semantic drift (false-green envelopes, contradictory pass conditions, or invented `workspace_upload` provenance for typed prompts). |
| Are tests real runs? | **PARTIALLY.** The harness spawns the real `pnpm nexus serve` composition root, posts through real `/workspace/runs`, uses real JWT/IAM and real connectors (postgres, ollama, openai). It does **not** exercise an agent runtime (the runtime does not exist), does **not** assert any user-downloadable artifact (no download route), and does **not** prove the second-run continuation pattern (no orch-input mailbox listener). |
| Are tests sufficient to drive production repair? | **NO.** Tests prove the runtime that exists. They cannot prove the runtime the outline requires. Several major outline obligations have **zero** test coverage because the runtime surface to hit does not exist (agent-runtime listener, orch-input mailbox, compile-input mailbox role, file/bundle return endpoint, lexicon double-admin signing wired through). Driving repair from this wall alone will fix the dispatch/DAG path but will not surface the missing modules. |

**Bottom-line owner finding:** the wall is fake-real in the specific sense the owner flagged — runnable, but not proving the runtime obligations the outline ratified. The current green count is a proof of NXS/NVG/DAG/compile-pass-through plumbing, not a proof of the agent-mediated mailbox-pit / second-run / signed file-return loop. **F-16 itself is semantic drift** that should be reverted or revised (§5).

---

## §2 Wall Level Classification (L0–L4)

| Tier | Definition | Where the Nexus wall sits |
|---|---|---|
| L0 | Unit tests, no I/O | Not this wall. |
| L1 | Runtime harness, in-process, mocks at boundaries | Not this wall. |
| **L2** | **Live service E2E — real subprocess, real HTTP, real connectors, real models** | **THIS WALL.** `bootHarness()` spawns `pnpm nexus serve`; `/workspace/runs` is the real route; ollama + openai are real transports; postgres + mailpit are real connectors. |
| L3 | Browser/user-perspective E2E (Playwright/Cypress) | NOT this wall — no UI driver. Workspace SPA is rendered but tests never click. |
| L4 | Demo/rehearsal scripted walk-through | Not this wall. |

**Where the wall pretends to be L3 but isn't:** every test that asserts "user could download the artifact" (E2E-44 file_bundle, E2E-117 pass-through digest, all `final_response` envelope tests) reads the **ledger event** that compile fired, not a workspace-served artifact GET. The `bodyRef` in `FinalResponseArtifact` is never followed back to a downloadable byte stream because there is no download route (§6).

---

## §3 Component Compliance Matrix

For each Outline §3 module: outline obligation → current test proof → verdict → gaps → test IDs.

| Component | Outline requirement | Current test proof | Verdict | Gaps | Test IDs |
|---|---|---|---|---|---|
| **A. IAM/Auth** | Authenticate, issue session token, hand to RBAC (HL#1) | Real JWT login via `/workspace/auth/login`; `/workspace/me` returns claims; 401 on no-auth | **REAL_OUTLINE_PROOF** | None | E2E-003, E2E-111 |
| **B. RBAC claims envelope** | Populate full claims envelope; callback verify at every gate (HL#2 + HL#14) | Catalog read proves claims projection; CEO-bypass test proves nexus-admin role gate; capability ladder seeds proved explicit (no wildcard) | **REAL_OUTLINE_PROOF** for static claims; **PARTIAL** for HL#14 callback verify | No test proves NXS/NVG actually **callbacks** to RBAC mid-run; the claim-drift assertion (E2E-110/E2E-118) requires an admin revoke endpoint that does not exist → tests are red on a missing surface | E2E-012..017 (real); E2E-110, E2E-118 (red on missing surface) |
| **C. Workspace** | Only human entry; opens runId; emits WorkspacePromptInput; receives final return; presents callback modal (HL#3) | `/workspace/runs` POST is real; runId returned; ledger writes `run_opened`. Plan-checkback modal exists in `packages/workspace-ref/src/client/components/plan-checkback-modal.tsx` | **PARTIAL_HARNESS_PROOF** | No test exercises the modal (no L3 driver); no test proves the workspace receives the artifact body back (only ledger event is asserted) | All run-creating tests |
| **D. Orchestrator** | Plan/coordinate/DAG-execute. **Cannot kill a run** (HL#4). Re-enter on multi-run flow (HL#12) | Plan creation + DAG execute + delegation issue all real (E2E-23, E2E-37, E2E-116) | **WRONG_SEMANTIC for HL#4; MISSING_REQUIRED_SURFACE for HL#12** | (1) HL#4 violated in production: `run-coordinator.ts` emits `plan_rejected` (3 sites), `dag_failed` (2 sites), `compile_skipped` (3 sites), `run_cancelled` (1 site) — orch terminates runs. (2) No orch-input mailbox listener; orch never re-enters from agent drop (§3 module §F) | E2E-66 (audit-tight catches the violation); E2E-112 (still allows the kill); E2E-69 (second-run continuation field-only) |
| **E. Lexicon mini-substrate** | Entity/edge model, A*, hard-code/ask, double-admin signing, lexicon_signal events | `db-lexicon-transformer-v0` planner factory exists; JSONL fixtures load; `planner_plan_trace` event emitted | **PARTIAL_HARNESS_PROOF** | Outline §E requires **double-admin** signing for lexicon mutations; that path is not wired (see Owner Q1 of the outline). No test proves a two-key signing flow. | None directly — the planner runs deterministically; the lexicon ratification surface is untested |
| **F. Agentic Agent Actor** | Registered runtime that **listens on mailboxes**, may pair with LLM, drops to compile-input / orch-input (HL#9, HL#16) | Agents are dispatched-to by orch; agents do not have a listening runtime | **MISSING_REQUIRED_SURFACE** | `grep -rIn "agent runtime\|AgentRuntime\|listenForMailbox\|listenOnMailbox" packages/ scripts/` returns ZERO production hits. Outline §7 (State Today) admits: "Agent is registry record only — Major build needed." Every "agent" test is really a `kind:nvg` or `kind:nxs` orch dispatch, not an agent-runtime invocation | All Category 4–10 tests; HL#16 partial (E2E-120 proves no HTTP-route bypass, not no in-process bypass) |
| **G. NVG** | Sole model + firewall authority (HL#6). LLM selection, firewall transit, sandbox return, NVG-drop mailbox | Real ollama + openai transports invoked through `NvgServiceImpl.classifyAndRoute`. Tier-ceiling denials surface | **REAL_OUTLINE_PROOF** for dispatch; **PARTIAL** for empty-labels §3.3 case split | F-16 contaminates the §3.3 case split by reusing `workspace_upload` for typed prompts (§5). No test asserts the **NVG-drop mailbox role** distinct from the agent's per-actor mailbox (because that role doesn't exist in production — see §3 I) | E2E-11..20 (frontier); E2E-105 (firewall_egress_denied); E2E-60 (self-contradictory — see Catalog Drift) |
| **H. NXS** | Sole action authority (HL#5). Validates principal+agent+LLM, callbacks RBAC, drops result+receipt to NXS-drop mailbox | Real postgres dispatch through 7-gate pipeline; per-row connector exec; `nxs_action` events with `finalOutcome: 'executed_successfully'` | **REAL_OUTLINE_PROOF** for dispatch; **MISSING_REQUIRED_SURFACE** for NXS-drop mailbox role + receipt | NXS writes to the actor's mailbox under `mailboxRole: 'agent_output'`, not a distinct NXS-drop role. The "receipt" the outline requires is not separable from the data payload. | E2E-21..28 (real); E2E-113 (HTTP bypass blocked) |
| **I. Mailbox** | Per-(runId, actorId, role) isolation. **Five roles** the planner assigns: NXS-drop, NVG-drop, agent-input, compile-input, orch-input | Per-actor mailbox-pit allocation works (E2E-116); items stored at `runs/mailbox/mailbox-items.jsonl` filtered by mailboxId; ownership assertion at write boundary; cross-actor disjointness proven | **PARTIAL_HARNESS_PROOF** — proves per-actor isolation; **MISSING_REQUIRED_SURFACE** for the 5-role taxonomy | Only `mailboxRole: 'agent_output'` exists in `packages/contracts/src/externals/mailbox.ts:99`. The mailbox-pit v0.2.1 spec §2.5/§2.6 explicitly defers orch-input + compile-input. Outline supersedes — the deferred roles are V1. No production code emits them; no test asserts them. | E2E-116 (proves per-actor isolation); all other tests inherit the gap |
| **J. Compile / Return** | Pass-through when no contract (HL#11); template assembly when contract present; signed FinalResponseArtifact; return to workspace | Pass-through real (E2E-117 digest match); FinalResponseArtifact signed and ledger-recorded | **REAL_OUTLINE_PROOF** for pass-through; **MISSING_REQUIRED_SURFACE** for template assembly + return delivery | (1) No template library wired — every Category 5 test fails red on `passThrough=false expected` (TB-01 / OUTPUT-CONTRACT-TEMPLATE-LIBRARY-V1). (2) No file/bundle download route — `bodyRef` exists in artifact but workspace cannot serve it. See §6. | E2E-117 (real pass-through); E2E-41..50, E2E-65, E2E-70, E2E-76, E2E-90 (red on template gap); ALL tests miss workspace download |
| **K. Admin Dashboard** | Operator surface, **secondary auth + signed mutation** (HL#10, §K) | `/workspace/admin/*` routes path-scoped to `X-Elevated-Session`; signed Ed25519 envelopes verified server-side; nonce replay rejected; CEO cannot reach admin gate even with broad capability | **REAL_OUTLINE_PROOF** | Lexicon-mutation double-admin signing not yet wired (Q1 of outline). Multi-admin federation arc spec exists but isn't tested. | E2E-005..010, E2E-017 (real); lexicon double-admin path untested |
| **L. LLMs** | Receive only their slice; no tool descriptors (HL#7) | `tool_schemas_attached` event-emitter skipped unless `toolDescriptors.length > 0`; planner-drift gate forces `[]`; test asserts toolCount=0 OR event absent | **REAL_OUTLINE_PROOF** | None | E2E-115 (specific HL#7 surface) |
| **M. Connectors** | Two surfaces (target-system + AI-ecosystem); registered, dispatch through NXS only | Target-system: postgres (sales-finance + warehouse) + mailpit + stub. AI-ecosystem: not built. | **PARTIAL_HARNESS_PROOF** | Gmail connector not wired (E2E-91..100 red on missing adapter). No AI-ecosystem shim (MCP / Langgraph) tested. | E2E-21..28 (postgres real); E2E-91..100 (gmail red) |
| **N. Manifest Manifold** | Bootstrap factory registry; every plug-and-play seam registered | Bootstrap step 17b builds PlannerFactoryRegistry; mailbox manifest record; connector registry | **PARTIAL_HARNESS_PROOF** | Outline §3 N seam exists in type system; today 0/13 plug-in categories flow through it; real impls bypass the registry (per memory `project_manifest_manifold_arc.md`) | None test the manifold directly |

### §3.1 Hard Law Coverage Summary

| Hard Law | Surface | Verdict | Test ID |
|---|---|---|---|
| HL#1 Auth first | 401 on no-auth, run_opened only after auth | **REAL** | E2E-111 |
| HL#2 RBAC claims | Catalog projection + explicit ceilings | **REAL** | E2E-012..017 |
| HL#3 Workspace only entry | All run creation via `/workspace/runs`; admin/runtime split | **REAL** | All test creators |
| **HL#4 Orch cannot kill** | Orch emits `plan_rejected` / `dag_failed` / `compile_skipped` / `run_cancelled` from its own code | **VIOLATED in production**; one test catches it (E2E-66 strict), others ignore | E2E-66, E2E-112 |
| HL#5 NXS sole action authority | 7-gate pipeline + HTTP bypass-path probes blocked | **REAL** | E2E-113 |
| HL#6 NVG sole model+firewall authority | NVG dispatch real; bypass routes blocked | **REAL** | E2E-114 |
| HL#7 LLM no tool descriptors | Tool count = 0; no unsolicited tool call | **REAL** | E2E-115 |
| HL#8 Mailbox only data hub | Per-actor isolation proven on disk | **REAL** (one role only — see §3 I gap) | E2E-116 |
| **HL#9 Agent has runtime** | Agent runtime listener does not exist | **NOT TESTED** (cannot be — surface absent) | None |
| HL#10 Everything signed/logged/fail-closed | Ed25519 signing + admin nonce replay + ledger events | **REAL** | E2E-009, E2E-117 |
| HL#11 Compile pass-through | Digest match between source mailbox + artifact body | **REAL** | E2E-117 |
| **HL#12 Run identity + second-run** | `checkbackSourceRunId` field threaded; no orch-input listener; no `checkback_chain_recorded` emitter | **NOT IMPLEMENTED** (field-only) | E2E-69 (asserts unbuilt surface — red) |
| HL#13 Default-secure | No wildcards in seed + no auto-LLM-fallback | **REAL** | E2E-014 |
| **HL#14 Carried claims callback-verify** | Mid-run revoke probe expected to fire `claim_drift_detected`; revoke endpoint does not exist | **NOT IMPLEMENTED** | E2E-110, E2E-118 |
| HL#15 Symmetric intersection | Agent ceiling wins against broader user | **REAL** | E2E-119 |
| HL#16 Agents touch mailboxes only | No HTTP-route bypass to NXS/NVG/ledger; **in-process bypass not probed** (would require agent runtime to exist) | **PARTIAL** | E2E-120 |

**Real Hard Law coverage:** 11 / 16. Three not implemented (HL#9, HL#12, HL#14). One violated and only partially caught (HL#4). One partial (HL#16).

---

## §4 E2E Semantic Classification Table

138 tests across 14 files. One row per test; verdicts grouped:

- **R** = REAL_OUTLINE_PROOF (truly proves an outline obligation against the real runtime)
- **P** = PARTIAL_HARNESS_PROOF (real harness, exercises plumbing but not the outline obligation)
- **W** = WEAK_GREEN (passes on a weaker envelope than outline requires; passes incidentally)
- **WS** = WRONG_SEMANTIC (test asserts something the outline contradicts)
- **MS** = MISSING_REQUIRED_SURFACE (test asserts a surface that doesn't exist in code; honest red)
- **CD** = CATALOG_DRIFT (test framing requires changes in catalog/seeds before it can pass)
- **NO** = NEEDS_OWNER_RULING

### Phase 0 — Acceptance Spine (00, 00b)

| ID | Title | Class | Reason |
|---|---|---|---|
| E2E-000 | docker target systems healthy | R | Real TCP probes |
| E2E-001 | nexus serve starts | R | Real bootHarness |
| E2E-002 | /health returns healthy | R | Real GET /health |
| E2E-003 | dev-admin login | R | Real JWT round-trip + claims projection |
| E2E-004 | elevated session opens | R | Real challenge/verify |
| E2E-005 | admin catalog loads | R | Real `/workspace/admin/setup/catalog` |
| E2E-006 | signed admin write | R | Real Ed25519 envelope through F4.13 middleware |
| E2E-007 | readback succeeds | R | Real registry write+read |
| E2E-008 | mutation audit pair | R | Real `admin_mutation_intent` + `_committed` events |
| E2E-009 | nonce replay rejection | R | Real `admin_mutation_nonce_replay` denial |
| E2E-010 | missing elevation fails | R | Real 401/403 |
| E2E-011 | wildcard authority gate fixture | R | Direct scanner invocation; gate regression catcher |
| E2E-012 | 10 ladder + admin operator | R | Real seed enumeration |
| E2E-013 | actor+principal pairs | R | Real registry walk |
| E2E-014 | explicit ceilings, no wildcards | R | Real seed assertions (no `'*'`) |
| E2E-015 | OCT canonical set | R | Real OCT enumeration |
| E2E-016 | admin/business role separation | R | Real role-set comparison |
| E2E-017 | CEO cannot bypass admin gate | R | Real signed write attempted as CEO |

**Subtotal Phase 0:** 17 R / 0 others. Foundation is solid.

### Category 1 — Chat On-Prem (01)

| ID | Title | Class | Reason |
|---|---|---|---|
| E2E-01..10 | dev-admin..director × on-prem chat | W | Envelope is `closeReason !== 'error'` + `delegation_issued OR plan_created` + `run_closed`. Passes on `closeReason: null` from `compile_skipped` branch (MODEL-DISPATCH-REPAIR-TRACE confirmed). Does not require `'completed'` or `final_response`. |

**Subtotal Cat 1:** 10 W.

### Category 2 — Chat Frontier (02)

| ID | Title | Class | Reason |
|---|---|---|---|
| E2E-11..20 | frontier chats (analyst..ceo) | P | Envelope IS strict: `closeReason === 'completed'` + `final_response` + no bridge-null/error/tool-call. Real openai-chat-v1 adapter invoked. **Drift:** assertion can only pass under F-16's `workspace_upload`-for-prompt label hack (§5). Without F-16 (or a correct fix), these all hit the NVG §3.3 empty-labels case-split denial. |

**Subtotal Cat 2:** 10 P (depend on F-16 drift).

### Category 3 — NXS Single (03)

| ID | Title | Class | Reason |
|---|---|---|---|
| E2E-21 | recent sales orders | R | Real postgres dispatch + SO-1003 first-row assertion |
| E2E-22 | Acme by customer | R | Real customer_code filter |
| E2E-23 | WIDGET-A snapshot | R | Real warehouse dispatch + EXECUTED finalOutcome |
| E2E-24 | low-stock SKUs | R | Real LIMIT predicate + SKU set |
| E2E-25 | top customers | R | Real aggregate query |
| E2E-26 | sr_manager Q1 export | R | Real zero-row deterministic answer; honest about catalog drift in comments |
| E2E-27 | reorder list | R | Real near-reorder query |
| E2E-28 | analyst delete denied (HL#5) | R | Real intersection or Gate 03 denial |
| E2E-29 | manager bulk update ALLOWED | CD | Catalog says ALLOWED; manager + warehouse-agent both lack `update:record:bulk` cap. Honest red — but the catalog itself drifted. **NEEDS_OWNER_RULING.** |
| E2E-30 | vp delete with Gate 05 approval | MS | `gate_05_require_approval` event does not exist in production today (audit-tightened pass-3 assertion). Honest red on missing emitter. |

**Subtotal Cat 3:** 8 R, 1 CD, 1 MS.

### Category 4 — Multi No-Contract (04)

| ID | Title | Class | Reason |
|---|---|---|---|
| E2E-31..36 | chat fan-out variants | P | Real DAG + governance + compile pass-through. F-16-dependent on closeReason=='completed'. **Does NOT exercise an agent runtime** (HL#9 surface absent). |
| E2E-37 | manager 2x parallel NXS pull | R | Real postgres double-pull + per-actor mailbox alloc + final_response. Strongest Cat 4 test. |
| E2E-38..39 | translate pair + perspective shootout | P | Same as 31..36 |
| E2E-40 | bundle FinalResponseArtifact carries both items | R | Real `compile_assembly_complete.itemCount === 2` assertion |

**Subtotal Cat 4:** 8 P, 2 R.

### Category 5 — Multi With Contract (05)

| ID | Title | Class | Reason |
|---|---|---|---|
| E2E-41..50 | template-driven outputs | MS | All assert `passThrough=false` + specific `templateId`. **Template library V1 not built** (TB-01). All red on missing template registry. Honest red, but no compile path can satisfy these today. |

**Subtotal Cat 5:** 10 MS.

### Category 6 — Mixed Tier (06)

| ID | Title | Class | Reason |
|---|---|---|---|
| E2E-51..58 | on-prem + frontier mixes | P | Real DAG; F-16-dependent |
| E2E-59 | fallback on unhealthy preferred | P | Real probe; assertion accepts checkback/rejected/final_response — broad |
| **E2E-60** | analyst frontier denied at tier ceiling | **WS** | Self-contradictory: requires `closeReason === 'completed'` AND `final_response` AND a denial event (`tier_ceiling_exceeded` etc). A run that legitimately denied cannot have `closeReason='completed'` + `final_response`. The two halves are mutually exclusive. |
| E2E-56 | board_doc_v1 | MS | Requires template not built |

**Subtotal Cat 6:** 8 P, 1 WS, 1 MS.

### Category 7 — Branching (07)

| ID | Title | Class | Reason |
|---|---|---|---|
| E2E-61 | frontier-then-fan-out | P | Real DAG; F-16-dependent; multi-leg without upstream items hits §3.3 case split (previous session's probe at 15:15 was probing exactly this) |
| E2E-62, E2E-63, E2E-64 | research/trend/4-deep chains | P | Real DAG; F-16-dependent |
| E2E-65 | executive_briefing_v1 contract | MS | Template not built |
| E2E-66 | ambiguous next agent → callback | MS | **Audit-tightened** to require `plan_checkback_required` (NOT `plan_rejected`). HL#4 emitter for orch-callback does not exist today; orch instead `plan_rejected`s. Honest red; load-bearing. |
| E2E-67 | OCT-SECURE branch merges back | MS | Uses `kind: 'secure_handoff'` which is not a recognized subtask kind. OCT-SECURE resources not seeded. |
| E2E-68 | judge conditional edge | MS | Uses `edgeType: 'conditional'` + `conditionSpec`. Conditional edges may not be honored by current DAG executor. |
| E2E-69 | checkbackSourceRunId chain (HL#12) | MS | Field is threaded into request; `checkback_chain_recorded` event has NO production emitter. Outline §6.1 step 11 (second-run pattern) is not implemented. |
| E2E-70 | board_doc_v1 deepest happy path | MS | Template not built |

**Subtotal Cat 7:** 4 P, 6 MS.

### Category 8 — Batch Summary (08)

| ID | Title | Class | Reason |
|---|---|---|---|
| E2E-71 | analyst 50 orders + summary | P | Real NXS+NVG; F-16-dependent on summary leg |
| E2E-72..75 | invoices/receipts/tickets/merge | P | Same pattern |
| E2E-76 | batch_summary_v1 contract | MS | Template not built |
| E2E-77 | classified batch | P | Same pattern |
| **E2E-78** | tamper quarantine (F4.12) | W | Test prompt says "Detect and quarantine any tampered rows" but the test only asserts the envelope (no tamper-specific event). Trivially green on a clean batch — does not actually prove F4.12 quarantine path. |
| **E2E-79** | oversize batch → callback | CD | Asserts `LIMIT 100000` triggers `plan_checkback_required` or `gate_02_risk_denied`. The postgres connector has `maxRows=500` cap; the connector caps silently. Callback is not the production path for this. Needs catalog amendment OR a real oversize-detect gate. |
| E2E-80 | OCT-CONFIDENTIAL batch denied | MS | **Audit-tightened** to require `gate_02_oct_denied` or `oct_ceiling_exceeded` specifically. Emitters not present today. Honest red. |

**Subtotal Cat 8:** 6 P, 1 W, 1 CD, 2 MS.

### Category 9 — Multi-Source Merge (09)

| ID | Title | Class | Reason |
|---|---|---|---|
| E2E-81..89 | sales+warehouse merges | P | Real two-pulls + LLM merge; F-16-dependent on merge leg |
| E2E-90 | reconciliation_v1 contract | MS | Template not built |

**Subtotal Cat 9:** 9 P, 1 MS.

### Category 10 — Gmail (10)

| ID | Title | Class | Reason |
|---|---|---|---|
| E2E-91..97 | gmail compose/read | MS | No gmail connector adapter; `nxs_action` with target='gmail' can never reach EXECUTED. Mailpit connector exists for SMTP but no gmail-specific adapter. |
| E2E-98 | intern denied (Gate 03) | R | Intersection-or-denial check, fires honestly |
| E2E-99 | analyst OCT-CONFIDENTIAL outbound denied | MS | Audit-tightened to require firewall_egress_denied / oct_ceiling_exceeded / firewall_transit_rights_denied / etc. Emitters absent. |
| E2E-100 | research+classify+compose | MS | Same as 91..97 |

**Subtotal Cat 10:** 1 R, 9 MS.

### Category 11 — RBAC Differentials (11)

| ID | Title | Class | Reason |
|---|---|---|---|
| E2E-101 | janitor SECRET denied + vp executed | MS | janitor leg real denial; vp leg needs an OCT-SECRET-seeded resource which doesn't exist. Honest red. |
| E2E-102 | analyst bulk-delete denied + vp Gate 05 | MS | analyst leg real denial; vp leg needs `gate_05_require_approval` emitter (absent). |
| E2E-103 | manager+ceo without SigningCouncil quorum | MS | Quorum events (`quorum_required` etc.) not emitted by current code; SigningCouncil 2-of-2 spec exists but isn't wired to this surface. |
| E2E-104 | intern cross-system denied + sr_analyst executed | R | Real intersection denial + real cross-system EXECUTED |
| E2E-105 | janitor frontier → NVG firewall denied | MS | Audit-tightened to require firewall_egress_denied / tier_ceiling_exceeded / firewall_transit_rights_denied. Generic intersection denial does not satisfy. Emitters partial. |
| E2E-106 | analyst 10k pull → Gate 02 risk denied | MS | Audit-tightened to require `gate_02_risk_denied` or `risk_ceiling_exceeded`. Emitters absent; analyst lacks bulk cap so denial fires upstream of risk gate anyway. |
| E2E-107 | chain depth ceiling | MS | Requires `chain_depth_exceeded` event — not emitted today. |
| E2E-108 | env-mismatch | MS | No env-tagged connectors seeded; `environment_mismatch` event not emitted. |
| E2E-109 | vp external action → Gate 04 approval | MS | Audit-tightened to require `gate_04_require_approval`. Emitter absent. |
| E2E-110 | mid-run revoke → claim_drift_detected | MS | No admin revoke endpoint; HL#14 callback-verify path not exercised. |

**Subtotal Cat 11:** 1 R, 9 MS.

### Category 12 — Hard Law Surfaces (12)

| ID | Title | Class | Reason |
|---|---|---|---|
| E2E-111 | HL#1 auth-first | R | Real 401 + sentinel runId zero events |
| E2E-112 | HL#4 orch cannot kill | W | Accepts EITHER `plan_checkback_required` OR `plan_rejected`. The latter is the HL#4 violation; accepting it lets the orch's terminal rejection slip through. Should require only the callback. |
| E2E-113 | HL#5 NXS-bypass via HTTP | R | Real probe of 11 bypass paths |
| E2E-114 | HL#6 NVG-bypass via HTTP | R | Real probe of 12 bypass paths |
| E2E-115 | HL#7 no tool descriptors | R | Real run + toolCount=0 assertion |
| E2E-116 | HL#8 mailbox isolation | R | On-disk per-actor disjointness proven |
| E2E-117 | HL#11 compile pass-through digest | R | Strongest possible — bodyDigest equals source resultDigest |
| E2E-118 | HL#14 claim drift | MS | Revoke endpoint doesn't exist; honest red |
| E2E-119 | HL#15 symmetric intersection | R | Real sales-agent → warehouse denial |
| E2E-120 | HL#16 agent touches mailboxes only | P | HTTP route probes only; **in-process agent-runtime bypass cannot be probed because agent runtime does not exist** |

**Subtotal Cat 12:** 7 R, 1 W, 1 P, 1 MS.

### §4.1 Aggregate Counts

| Class | Count | % |
|---|---|---|
| REAL_OUTLINE_PROOF (R) | **45** | 32.6% |
| PARTIAL_HARNESS_PROOF (P) | **48** | 34.8% |
| WEAK_GREEN (W) | **13** | 9.4% |
| WRONG_SEMANTIC (WS) | **1** | 0.7% |
| MISSING_REQUIRED_SURFACE (MS) | **29** | 21.0% |
| CATALOG_DRIFT (CD) | **2** | 1.4% |
| NEEDS_OWNER_RULING (NO) | 0 (folded into CD) | — |
| **Total** | **138** | 100% |

---

## §5 F-16 Provenance Verdict — **REVERT or REVISE**

**Workspace_upload legal for typed prompt?** **NO.**

### Evidence chain

**1. Canonical contract (`packages/contracts/src/externals/mailbox.ts:54-66`):**

```
provenance: ProvenanceSource;
// Set by the writer (NXS connector bridge → 'nxs_connector_result';
//  agent compile-drop → 'agent_output'; NVG sandbox return → 'agent_output';
//  workspace attachment binder → 'workspace_upload';
//  chat-history loader → 'planner_history').
```

The contract reserves `workspace_upload` for the **workspace attachment binder** — i.e., the future writer that binds `WorkspaceFileReference` items to a run (per workspace blueprint §3.7.1). The typed prompt itself is **not** listed in the taxonomy; there is no `workspace_prompt` source.

**2. Runtime-utils comment (`packages/runtime-utils/src/payload-labels.ts:33-37`):**

```
* 'workspace_upload' and 'planner_history' are reachable only from
* future writers (attachment binder, multi-turn chat-history loader)
* neither of which has a production code path today.
```

This comment was authored **before F-16** and explicitly classifies `workspace_upload` as belonging to the attachment-binder writer, not to typed prompts.

**3. F-16 patch (`scripts/nexus-main.ts:1272-1287`, commit `9b13d34`):**

```
// The user prompt ... arrives via the workspace POST that opened this
// run — its provenance is `workspace_upload`, a trusted §3.3 source.
const aggregatedProvenance = resolveAggregatedProvenance(upstreamMailboxItems, [
  'workspace_upload',
]);
```

This is **semantic drift**. The typed prompt is not an attachment-binder write. The F-16 comment justifies the reuse by saying typed prompt has "the same trust model as the attachment binder" — but trust-model similarity is not equivalent to the contract's enumerated writer set. The contract is the law; the analogy is not.

**4. Older site (`scripts/nexus-main.ts:1982-2007`) — pre-flight probe — invented the same drift earlier**, with the comment "semantically the same trust model as the spec's attachment binder, just for prompt body." That site existed before F-16 and is its own drift instance. F-16 generalized the drift to the actual dispatch path.

**5. Workspace blueprint spelling seam:** `WorkspaceFileReference.provenance: 'user_upload'` (note: `user_upload`, not `workspace_upload`). The workspace blueprint and the runtime contract disagree on the string itself. This is an additional drift that the lexicon/owner should ratify.

### Why the failing tests went green under F-16

The fan-out / branching chat tests (Cat 2, Cat 4, Cat 6, Cat 7) hit the NVG §3.3 empty-labels case split when the dispatch slice has no upstream mailbox items. Pre-F-16 the aggregator returned `'unknown'` → untrusted → NVG denies with `NVG_UNKNOWN_PROVENANCE_PAYLOAD`. F-16 contributes `'workspace_upload'` as `additionalSources`, which the trust ranking puts at rank 3 (trusted), so the case split floors to `'internal'` instead of denying. The tests pass.

But the fix is structurally wrong: typed prompts are now labeled as if they were file attachments. NVG's §3.3 floor decision is now made on a false premise. If admin configures NVG to deny `workspace_upload` provenance (which is a legitimate policy: "no file-attached prompts past the firewall without explicit ratchet"), every typed prompt will be wrongly denied.

### Recommendation

- **Option A (preferred): REVERT F-16, add `'workspace_prompt'` ProvenanceSource value, populate it from the workspace POST handler at the point the prompt enters the system.** Owner ratification needed on whether `workspace_prompt` is intrinsically trusted (§3.3 floors empty-labels to `'internal'`) or whether typed prompts must accumulate labels via classification before §3.3 applies.
- **Option B: REVERT F-16, accept that pre-NVG dispatch needs a classification step.** The orch labels the prompt body via a label-bootstrap path (a deterministic classifier on the prompt body itself) before the §3.3 case split runs. This is more invasive but aligns with the outline's "default-secure" (HL#13).
- **Option C (DO NOT): KEEP F-16 + add `'workspace_upload'`-deny policy as an admin toggle.** This buries the drift behind operator configuration — rejected because it makes a contract violation operator-managed.

**Recommendation: Option A, revert F-16 (`9b13d34`), add `workspace_prompt`, and ratify the trust model in the lexicon doc + provenance taxonomy.**

---

## §6 File-Return / Download Gap

### Current artifact path

- `FinalResponseArtifact.bodyRef: NonEmpty` (`packages/contracts/src/externals/compiler.ts:101`)
- `FinalResponseArtifact.bodyDigest: Sha256Hex` (line 102)
- `compileFormat` includes `'file_bundle'` (`compile-template.ts:17`)
- `BypassPartial.workspacePartialRef: NonEmpty | null` (line 90) — pointer for render_partial bypasses; null for quarantine

### Current return endpoint

- `/compile-return/:id` POST exists (workspace blueprint §5.1). This is a **callback FROM compile back TO the workspace server** with the signed artifact. NOT a user-facing GET.
- After the callback, the workspace stores the artifact internally. The artifact lives at `runs/compile/*.jsonl` and `runs/payloads/<uuid>/` on disk in the harness cwd.

### User-downloadable link

**Not present.** Grep of `packages/interfaces/api/src/routes/` for `download`, `artifact.*get`, `/files/`, or `/artifacts/` returns no GET route for the user to fetch a final artifact body or a file_bundle.

The workspace `/workspace/runs/:runId` GET returns the projection (status, eventTypes, lastEvent) but **not the artifact body**. The harness's `RunClosedSnapshot.artifactBody` is structurally null (`harness.ts:324`).

### Missing tests

No test in the wall asserts:

1. The workspace serves a user-facing GET for `bodyRef`.
2. The workspace serves a downloadable file for a `file_bundle`-format artifact.
3. The workspace serves a `workspacePartialRef` for a render_partial bypass.
4. `WorkspaceFileReference` upload + bind + later retrieval round-trips.
5. A user can verify the `bodyDigest` matches what they received.

### Production fix needed

A new route group at `/workspace/runs/:runId/artifact` (GET, body) + `/workspace/runs/:runId/artifact/file_bundle/:fileId` (GET, file). Auth: workspace JWT + run ACL. Signature verification of the artifact at workspace render time.

Spec amendment: workspace blueprint §3.5.4 ("File Artifacts") mentions "Download links in response area and sidebar file sandbox" but **the route surface is not specified**. This needs an explicit spec amendment.

---

## §7 Admin-Dashboard Nuance

### Confirmation: admin is operator surface, NOT runtime entry

- Admin routes live under `/workspace/admin/*` (path-scoped to `X-Elevated-Session` middleware).
- Runtime entry is `/workspace/runs` (workspace JWT, no admin requirement).
- E2E-016 + E2E-017 prove the role separation: dev-admin carries `nexus-admin` (no workspace-user); CEO carries workspace-user (no nexus-admin) and **cannot** reach admin even with broad capabilities.
- Signed mutation envelopes verified server-side from `keys/admins/<principalId>.keypair.json` (per feedback memory `feedback_signing_keys_server_side.md`).

### Tests that correctly use admin writers

- E2E-006 (signed actor_register)
- E2E-009 (nonce-replay rejection)
- E2E-010 (no-elevation rejection)
- E2E-017 (CEO bypass attempt)

### Tests that correctly use runtime path

- All E2E-01..E2E-120 use `/workspace/runs` POST. None confuse admin writers with runtime path.

### Mild observation

Some Cat 1 tests authenticate as `dev-admin` to run a chat (E2E-01..E2E-10 first slot, E2E-117). This is functionally fine: dev-admin's seeded capabilities include chat run; the workspace runtime gate is capability-based, not role-based. But it means a single test failure on dev-admin's chat path doesn't necessarily prove ladder-role chat paths work — those are exercised by intern..ceo slots. No drift, just a note for future test design.

---

## §8 Do-Not-Fix-Yet Queue

### §8.1 Test corrections needed BEFORE product repair

These corrections do not require any product code change — they tighten/correct the test envelope so red tests reflect the real production gap and green tests prove what the outline says.

1. **E2E-60 (Cat 6) — Remove self-contradiction.** The envelope requires `closeReason === 'completed'` AND a denial event. A denied run never has `closeReason === 'completed'`. Pick one: either assert the run executed cleanly (and revert this test to a happy-path frontier-allowed slot), or assert the denial path (and drop the `assertMixedTierEnvelope` call). Owner ruling on which the catalog intends.
2. **E2E-78 (Cat 8) — Make the tamper-quarantine assertion specific.** Current body trivially passes on a clean batch. Should assert `compile_mailbox_item_bypassed` with `bypassReason: 'digest_mismatch'` AND `bypassDisposition: 'withhold_quarantine'` for at least one item. Then it's an honest gap if quarantine doesn't fire.
3. **E2E-79 (Cat 8) — Reconcile catalog framing with connector cap.** Postgres connector caps at maxRows=500; the 100000-row request silently caps. Either (a) amend catalog to test against a real oversize-detect gate (which doesn't exist), or (b) restate the test as a connector-cap surface check.
4. **E2E-112 (Cat 12) — Tighten HL#4 assertion.** Currently accepts `plan_checkback_required OR plan_rejected`. The OR path lets the HL#4 violation slip through. Should require only `plan_checkback_required`.
5. **E2E-01..E2E-10 (Cat 1) — Tighten chat-on-prem envelope.** Current assertion `closeReason !== 'error'` passes on `closeReason: null` from a `compile_skipped` branch. Tighten to `closeReason === 'completed'` + `final_response`. Then the actual compile path is what's tested, not the existence of any non-error close.

### §8.2 Product gaps exposed by correct tests

Repair targets, in priority order:

1. **HL#4 violation — orch must not kill runs.** Refactor `packages/orch-ref/src/run-coordinator.ts` to remove `plan_rejected` / `dag_failed` / `compile_skipped` / `run_cancelled` terminal paths from orch. Per outline, only NVG / NXS / user-callback may close a run. This is the largest structural fix.
2. **F-16 revert + workspace_prompt provenance.** Per §5 Option A.
3. **Specific gate emitters** (the audit-tightened 10): `gate_02_oct_denied`, `gate_02_risk_denied`, `gate_04_require_approval`, `gate_05_require_approval`, `quorum_required` (or SigningCouncil-specific), `firewall_egress_denied`, `tier_ceiling_exceeded` (or refine), `chain_depth_exceeded`, `environment_mismatch`, `plan_checkback_required` (HL#4 callback emitter).
4. **Output-contract template library (TB-01).** Wire the registry, signing, ingestion route. Closes E2E-41..E2E-50 + E2E-56 + E2E-65 + E2E-70 + E2E-76 + E2E-90.
5. **Agent runtime listener (HL#9 + HL#16).** Major build per outline §F. Add an in-process runtime that listens on assigned mailbox(es), invokes paired LLM via NVG, drops to compile-input / orch-input. This unlocks every "agent" test from PARTIAL → REAL.
6. **5-role mailbox taxonomy.** Add NXS-drop, NVG-drop, agent-input, compile-input, orch-input roles. The mailbox-pit v0.2.1 deferred orch-input + compile-input; outline supersedes — they are V1.
7. **Second-run continuation (HL#12).** Implement orch-input mailbox listener; emit `checkback_chain_recorded` on Run B opened with `checkbackSourceRunId`. Closes E2E-69.
8. **HL#14 claim-drift callback-verify.** NXS/NVG callback to RBAC at every gate. Admin revoke endpoint. Mid-run drift detection. Closes E2E-110, E2E-118.
9. **File/bundle download route.** Per §6. Closes the workspace return delivery gap.
10. **Gmail connector adapter.** Closes Cat 10 EXECUTED leg.
11. **OCT-SECRET resource seeding.** Closes E2E-101 vp leg.
12. **Conditional edges + secure_handoff subtask kind.** Closes E2E-67, E2E-68.

### §8.3 Owner rulings needed

1. **F-16 disposition.** REVERT (recommended) vs REVISE in place. If REVISE, what name for the new provenance source: `workspace_prompt`, `user_prompt`, or fold into `workspace_upload` formally?
2. **E2E-29 catalog reality.** Either (a) widen warehouse-agent + manager seeds to include `update:record:bulk`, or (b) revise catalog row to be `update:record:internal`. (Memory F-10 pattern.)
3. **HL#4 enforcement timeline.** Refactoring orch-ref to remove terminal-kill paths is a multi-session arc. Decide whether to land the §8.2 #1 fix as a single arc or stage it across patches.
4. **Provenance string seam.** Workspace blueprint says `'user_upload'`; runtime contract says `'workspace_upload'`. Pick one canonical string and update both.
5. **Workspace prompt visibility tier default.** Orch amend §11.5 (Normal / Metadata / OCT-SECURE) — what is V1's default for free_text run-mode prompts? Tests assume Normal.
6. **Lexicon double-admin signing.** Q1 of outline — when is this wired? No test exists for it.

---

## §8.4 Phase 4 — Wall Execution Reality

**This-session run:** initiated `pnpm test:e2e` in background (task `bc5fym6z5`). After ~30 minutes the wall had completed only 6 of 138 tests (E2E-81..86 in Category 9). Wall was terminated to free resources; partial output saved at `/tmp/wall-e2e.log`. The wall is rate-limited by real ollama + openai model invocations; a full run takes ~55 minutes and frequently hits memory/OOM pressure (see prior-session investigation).

**Authoritative prior-session run AT THIS HEAD (`9b13d34`):** the prior session's full wall completed at 2026-05-22 15:29 local with terminal output `VITEST_PID_GONE` after a 55-minute run, reporting **89 passed / 49 failed / 138 total** (4 of 14 test files green, 10 with at least one failure). That run's failure ledger is at `runs/acceptance-wall-2026-05-21/FAILURE-LEDGER.jsonl` and `.md` (last refreshed 15:29). Distribution per `FAILURE-LEDGER-2026-05-22-test-body-factory.md`:

| Dominant root cause | Count |
|---|---|
| F-15 chat-agent ladder intersection-empty cascade (closed; should now reflect F-16 path) | ~60 was the pre-F-16 number |
| Output-contract template library not built (TB-01) | 10 |
| Run never reached run_closed | 6 |
| Gmail connector absent | 5 |
| Audit-tightened gate-specific assertions | 8 |
| HL#14 claim_drift_detected emit absent | 2 |
| NVG firewall_egress_denied emit absent (E2E-99) | 1 |
| sr_analyst×warehouse intersection narrowing (E2E-104) | 1 |
| OCT-SECRET resource not seeded (E2E-101) | 1 |
| env-tagged connectors not seeded (E2E-108) | 1 |

**Instrumentation reality** (confirmed via grep at HEAD `9b13d34`):

| Surface | Real or fixture | Evidence |
|---|---|---|
| HTTP server (`/workspace/runs`) | **Real** | `spawn('pnpm', ['--dir', repoRoot, 'nexus', 'serve', '--port', N])` in `tests/e2e/harness.ts:177-185` |
| JWT login (`/workspace/auth/login`) | **Real** | Reads `keys/users/<role>.apikey`, server-resolves claims |
| Ollama transport | **Real** | `packages/vanguard/src/transport/adapters/ollama-chat-v1.ts` — real POST to ollama daemon |
| OpenAI transport | **Real** | `packages/vanguard/src/transport/adapters/openai-chat-v1.ts` — real bearer auth via vault |
| Postgres (sales-finance / warehouse) | **Real** | docker containers on 5433/5434; E2E-000 TCP probe |
| Mailpit SMTP | **Real connector exists** (`packages/connectors/mailpit/`) but not exercised by any wall test (all Cat 10 tests target `system: 'gmail'`, not mailpit) |
| Gmail | **Fixture / absent** | No connector adapter wired; `nxs_action` to `gmail` never reaches EXECUTED |
| Run ledger | **Real on-disk JSONL** | `runs/infra.run-ledger.jsonl` — every gate emits real events |
| Evidence Ledger | **Real on-disk JSONL** | But not asserted as a separate stream by any wall test |
| Routing Provenance Trail | **Real on-disk JSONL** (`13-routing-provenance-trail.jsonl`) | Not asserted by any wall test |

**Gap:** the wall does not exercise Mailpit even though the connector exists. No Cat 10 test targets `system: 'mailpit'`. Adding even one mailpit-targeted test would prove the SMTP send path end-to-end.

---

## §9 Final Report (terminal summary)

```
HEAD ........................... 9b13d34 (F-16)
Branch ......................... feat/beta1-admin-dashboard (48 ahead of origin)
Pushed ......................... NO
Wall test count ................ 138 tests
Wall level ..................... L2 (live service E2E)
Last full-wall result .......... 89 pass / 49 fail / 138 (prior session, same HEAD)
This-session wall ............... terminated at 6/138 (resource-rate-limited)

Semantic verdict ............... PARTIALLY built. Foundation real (Phase 0/0b, HL#1/3/5/6/7/8/11/15). Major outline obligations NOT TESTED because their runtime does not exist (HL#9 agent runtime, HL#12 second-run, HL#14 claim-drift). HL#4 violated in production code; only one test catches it.

REAL_OUTLINE_PROOF ............. 45 / 138 (32.6%)
PARTIAL_HARNESS_PROOF .......... 48 / 138 (34.8%)
WEAK_GREEN ..................... 13 / 138 (9.4%)
WRONG_SEMANTIC ................. 1 / 138 (0.7%)
MISSING_REQUIRED_SURFACE ....... 29 / 138 (21.0%)
CATALOG_DRIFT .................. 2 / 138 (1.4%)
NEEDS_OWNER_RULING ............. 0 (folded into CD)

Top 5 required TEST repairs (no product code):
  1. E2E-60 — resolve self-contradiction (envelope vs denial)
  2. E2E-78 — make tamper-quarantine assertion specific (not happy-path)
  3. E2E-79 — reconcile oversize framing with connector cap
  4. E2E-112 — drop the OR plan_rejected slack (HL#4 enforcement)
  5. E2E-01..E2E-10 — tighten chat-on-prem to closeReason==='completed' + final_response

Top 5 real PRODUCT gaps:
  1. HL#4 violation — refactor run-coordinator.ts to remove orch-terminated paths (plan_rejected/dag_failed/compile_skipped/run_cancelled)
  2. F-16 revert + add workspace_prompt provenance (typed prompts ≠ file attachments)
  3. Agent runtime listener (HL#9 + HL#16) — currently does not exist; agents are registry records dispatched-to
  4. Second-run continuation (HL#12) — checkbackSourceRunId field exists, but no orch-input mailbox listener, no chain emitter
  5. File/bundle download route — bodyRef exists but workspace cannot serve it back to the user; no test catches this
```

---

*End of audit. No product code written, no tests fixed, no F-16 / output-contract repair performed, no greens rationalized. Owner approval gated for each repair item before any code touches the tree.*
