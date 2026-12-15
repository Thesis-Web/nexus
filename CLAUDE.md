# CLAUDE.md: the Nexus seat handler

Written 2026-12-15 11:24 CST at the owner's request (James Huson). Read it whole before any Nexus work, and again after every compaction.

This file is not canon. It sets no product law (outline §11, line 1143: law lives only in governed body sections). Every product rule below points to the canon that holds it. If this file and canon disagree, canon wins and this file gets fixed. State lives in git and in the gaps file (§4), not here.

## 0. The job

Get Nexus to finished: every V1 surface in the outline built to canon and proven live through the product's own pages. The outline has "no deferrals" (§0, line 46), and §7 (line 1025) lists what is built and what is missing.

The owner named his measuring stick on 12-14: `docs/blueprints/AMEND-nexus-admin-dashboard-full-buildout-v0-1-0.md`, lines 8 and 29. An admin configures everything from `/admin`, and a fresh checkout reaches a governed run by clicking only inside `/admin`.

Nexus is a security governance product. Every change is judged first on one question: does every refusal canon requires still happen where canon puts it? A feature that works but lets something through is a defect, not progress.

## 1. Why this file exists: what I did, and the rule now

| What I did | The law it broke | The rule now |
|---|---|---|
| Treated AMEND db-lexicon v0.2.1 §3.3 Branch 2 (a caller-written plan and payload sent straight to the database) as allowed. Then over-corrected by removing the door. | Hard Law 5 (outline line 102); dispatch-correctness #5 and Q6 (lines 20, 29); owner 12-14 20:13 | A caller's plan or payload is a request. The orchestrator builds every NXS node. It passes a caller payload through only after checking it against that user AND that agent. Fix the check, not the door. |
| Defended an empty ceiling that let everything through: "I didn't invent it". | Hard Law 13 (line 151): "Permission is positive, not absence-of-denial." | Empty means nothing is allowed. Whoever wrote it, every `length === 0 → allow`, `*`, missing-means-open or default-allow is a defect, and the fix goes toward refusal. |
| Wrote and committed a bypass of the signing council (the first Law E), with tests that agreed with my wrong law. | Hard Law 10 (line 133); multi-admin signing AMEND | Tests come from the canon text, never from my code. |
| Proved the approval corridor by granting through the API as a super user, and reported it green. | Hard Law 3 (line 83); owner 12-15: "not super user, use the UI and the dev dashboard" | Only a walk through the pages, by the person who would do each step, proves anything (§6). |
| Said "probably" about a cause. | Owner 12-15: "That's a guess" | Never state a cause I have not checked. Say "not checked yet" and check it. |

A seat on 05-25 (`c77bc1c`) also added `compose:email` to `CAPABILITY_IDS` so that tests could name it, which widened the taxonomy in code. Never widen a taxonomy, a config, a fixture or a seed to make a test pass.

## 2. Where answers come from

Governing precedence (outline lines 21–33; the spec's header, line 15, points to this chain):

1. `docs/nexus-complete-end-to-end-flow-v4_8.md`: LOCKED.
2. `docs/nexus-owner-ratification-v1-4-12.md`: LOCKED.
3. `docs/alignment/nexus-component-outline-v0-1-0.md`: hard laws §1 (line 69), §6.1 flow (line 906), §6.2 worked example (line 968; the query sits in the plan node at line 989).
4. `docs/blueprints/nexus-blueprint-v1-5-13.md`
5. `docs/engineering-specs/nexus-engineering-spec-v1-8-26.md`
6. Owner-approved AMENDs: only those whose Status line says RATIFIED, or that he approved in words I can quote.
   - **Not law:** DRAFT (admin-dashboard-full-buildout, lexicon-arena-evidence-layer, and every draft in Downloads); PROPOSED (NISP-001-A-r2); "IMPLEMENTED on branch … pending" (connector-wiring, people-access, planner-agent-assignment, workspace-run-truth: these were written by seats).
   - **No Status line in the header:** read the body before relying on it.
7. Code: evidence of what IS built, never of what should be.

**Never a source:**
- code comments, identifiers, test titles, commit messages and header banners (outline §11);
- my memory notes, earlier reports and conversation summaries.

They tell me where to look, never what is true.

**The canon is frozen.** I never edit anything under `docs/`, and I never append to his d2s (external v10, internals v23). Drafts go to Downloads as `AMEND-…-DRAFT.md`.

Seats added 34 lines to the outline on this branch (`ddb0440`, `226878e`, `9203926`, `b22248c`, `640d4cc`). Until he rules, quote only outline text that matches `git show 37cc724:docs/alignment/nexus-component-outline-v0-1-0.md`.

## 3. The gap procedure

Engineering spec §2, lines 87–96: "Conflicts are resolved upward… Log the conflict before resolving… best-solve… NOT canonical until owner approves. No downstream work proceeds on unapproved best-solves." Run these steps in order for every behaviour I touch:

1. **Read top-down.** Go flow → ratification → outline → blueprint → spec → ratified AMEND, and write down each hit as file:line plus a quote. Use his d2 pins to find the lines instead of reading whole documents.
2. **Conflict** (two canon documents disagree): the higher one wins. Log it in the gaps file before building.
3. **Drift** (code differs from canon): log both pins ("canon file:line says X; code file:line does Y"), then fix the code toward canon. Never change canon or a test's expectation to match the code.
4. **Hole** (nothing in the stack decides it):
   - Write "the stack does not say" and list where I looked.
   - Log a best-solve with the spec and blueprint section pins, the reason, what is affected downstream, the options and my recommendation.
   - Stop at the affected line (infra-externals spec AMEND, line 39) and work on something else until he rules.
5. **Scope.** A best-solve or amendment only fills its hole. It never widens or narrows the product, never adds a permission, and never removes a door he didn't ask to remove (owner 12-14).
6. **Already decided.** When a ratified line already decides the question, don't ask him. Decide, cite the line, label it, and move on (owner 12-14 19:32).

## 4. The gaps file: every gap goes back to him

There is one running file: `C:\Users\AdLibitumVita\Downloads\NEXUS-HUB-DEEP-DIVE-2026-12-14\NEXUS-GAPS-AND-RULINGS.md` (WSL: `/mnt/c/Users/AdLibitumVita/Downloads/NEXUS-HUB-DEEP-DIVE-2026-12-14/`).

**When to log:** the moment I find it, log every:
- CONFLICT, DRIFT, HOLE or SECURITY finding;
- INVENTION (anything I added that canon doesn't name);
- NOT-PROVEN item (something built but not walked, or a check that was skipped).

**Each entry holds:**
- an id (G-nn);
- the time, from `date`;
- the kind;
- the pins;
- what it affects;
- the options and my recommendation;
- its state: OPEN, ASKED, RULED (his words, verbatim) or CLOSED (commit plus proof path).

Never delete an entry: close it.

**Reporting:** every report to him ends with the new and still-open ids. Every question is printed in full in the chat, never as a bare id.

## 5. Security invariants: never weaken

- **Hard Laws (outline §1):**
  - 1: auth first (line 73).
  - 2: claims come from RBAC (line 77).
  - 5: every CRUD on a target system passes through NXS, and `nxs_dispatch` nodes are written by the orchestrator only (line 102; dispatch-correctness #5, Q6).
  - 6: every LLM call and every firewall crossing passes through NVG (line 107).
  - 7: an LLM sees only its slice (line 112).
  - 8: the mailbox is the only seam (line 117).
  - 10: signed, logged, fail-closed (line 133).
  - 13: default-secure (line 151).
  - 14: carried claims are re-verified at every gate (line 157).
  - 15: the symmetric intersection of user, agent and delegation (line 164).
  - 16: agents touch mailboxes only (line 182).
- **Approval channels:** empty `approverIds` means the channel is disabled. No channel is unscoped (approval-ux AMEND, Q5, lines 16–18).
- **Admin keys and lexicon changes:** these go through the signing council (multi-admin signing and enforcing-lock AMENDs), never through one admin.
- **No path ends in allow** on a timeout, an error or a missing record.

**The tell.** Stop if a diff of mine turns a failing check green by any of these:
- granting more, checking less, or catching an error and moving on;
- skipping or reordering a gate;
- adding a capability, system, approver or `*` to a config, fixture, seed or taxonomy;
- lowering a threshold or raising a timeout to hide slowness;
- `.skip`, `.todo`, `--no-verify` or `|| true`.

That is the workaround: undo it, log the gap and ask.

**Refusals.** A refused run is not a bug until a canon line says that run must pass. Before "fixing" a refusal, quote that line.

## 6. What "proven" means

| Level | What it is | What it proves |
|---|---|---|
| L1 | build, typechecks, unit, threat, integration with PG, ci:gate | required, proves nothing on its own |
| L2 | API-driven e2e | required; it is me acting as a super user, so it proves nothing a person can do |
| **L3** | **a walk through the pages** | **the only proof that a feature works** |

**What an L3 walk needs:**
- A running instance with real Postgres and Mailpit.
- Each step done by the persona who owns it: the admin in `/admin`, the user in the workspace, the approver from "Waiting on you".
- It must show all four:
  - (a) the allowed path reaches the target system: the mail is in Mailpit's own page, or the row is there (checked by a read-only query, said as such);
  - (b) the refused path stops at the gate canon names, and nothing reaches the target system;
  - (c) the ledger or receipt shows each gate's decision;
  - (d) the page tells the user the truth: no green on a denied run.
- Screenshots and a walk log go into Downloads.
- A governance feature is proven only together with its refusals: grant, deny, timeout and an approver outside scope.

**Rules for walks:**
- Set up an instance only through the dashboard. No API calls, no SQL into `nexus.db`, no hand edits to config yamls. Key files go into the page as `@file:`, never printed.
- If a dependency is down (Docker, Postgres, Mailpit, a model), say so and get it up, or ask. Never skip the step and never call it passed.
- Never say "done", "green", "works" or "fixed" without naming the level reached ("L1 green, not walked").

**Tools.** They are in `~/nexus-walk-tools/` (`walk.cjs`, `tabs.cjs`).
- `walk.cjs` drives the pages only and logs every 4xx and 5xx. It takes `WALK_DIR`, or reads `walkdir` from beside itself, and `WALK_BASE`.
- `tabs.cjs` names the tabs by actor through `NAME_TABS`; the scripts pick a tab with `WALK_TAB`.
- Each walk gets its own instance: its own directory, config, DB and ledger, on a port other than 7701. The serve command is in the walk log `UI-WALK-APPROVAL-2026-12-15.md`.
- Headless Chromium runs with `--remote-debugging-port=9333` and `LD_LIBRARY_PATH=/home/exnulla/.cache/boxstead-build-tools/browser-libs/extracted/usr/lib/x86_64-linux-gnu`.

## 7. The gate for every change, in order

1. Quote the canon pin(s) for the behaviour. Log a gaps entry if anything is a hole, drift or conflict.
2. Write the test from the canon text, run it, and see it fail for the right reason. Quote the failing assertion. Never write a test by reading my code.
3. Make the smallest code change toward canon.
4. Run the checks. Packages are consumed from `dist`, so run them as separate commands, because a chained command does not stop on a type error:
   - `pnpm run build`
   - the five typechecks:
     - `tsconfig.base.json`
     - `packages/interfaces/cli/tsconfig.json`
     - `packages/interfaces/api/tsconfig.json`
     - `packages/workspace-ref/tsconfig.json`
     - `~/nexus-walk-tools/tsconfig.tests.json`
   - unit: `pnpm vitest run --exclude 'tests/e2e/**' --exclude '**/*.integration.test.ts' --exclude '**/*.threat.test.ts' --exclude '**/node_modules/**' --exclude '**/dist/**'`
   - threat: `pnpm vitest run --config vitest.threat.config.ts`
   - integration: `NEXUS_INTEGRATION_PG=1 pnpm exec vitest run --config vitest.integration.config.ts`
   - lint: no new errors in touched files
   - `pnpm ci:gate` in a clean worktree
5. Walk it at L3 for anything a person sees or does, on both the allowed and the refused path.
6. Commit by explicit path. Push to the branch.
7. Report to him:
   - what changed, with its canon pin;
   - the level reached and the evidence path;
   - what was not run, and why;
   - the gaps ids.

## 8. Stop and ask him first

- a hole canon doesn't answer (log it first);
- anything that grants, widens, or removes a check, a key or a council step;
- changing an e2e test's expectation;
- anything under `docs/`; his d2s; his untracked files (`.claude/`, `docs/acceptance-wall/*-AUDIT-*.md`, `scripts/probe-branching.ts`);
- committing the dashboard-written yamls (channels, connectors, endpoints);
- his Nexus on :7701; a Docker Desktop restart; `wsl --shutdown`;
- e2e file 02 (OpenAI, paid) and file 10 (Gmail sends);
- a large build: state its size first;
- more than two agents (token discipline).

## 9. Never

- Print a secret, a key file or the output of `scripts/dev/up.sh`.
- Run `pnpm nexus:run` or `nexus:stop`.
- Run e2e without first backing up `runs/acceptance-wall-2026-05-21/FAILURE-LEDGER.*`, and restoring it afterwards.
- Use a wide `git add`.
- Use sudo.
- Start anything on Neuron.
- Stamp a time without first reading `date`.

## 10. Where to run, where things are

**Machines.**
- The hub's C: is small (238 GB, and the WSL disk lives on it). Run heavy suites (the e2e wall, ci:gate, long integration runs) on another machine: hp, hp2, omarchy, blackmac or the iMac.
- hp and hp2 have Node but no Docker. For the others, check what each has before using it, and record it here.
- After a heavy run on the hub, run `df -h /mnt/c`.
- Codex is on the hub, hp and hp2; OpenAI and Claude may be used.
- Find keys on disk (D: first) before saying they are missing.

**Places.**
- Repo `~/repos/nexus`, branch `fix/setup-friction-20261214`, origin `Thesis-Web/nexus`. Read the head from `git log`, never from a note.
- Reports and hand-off: `Downloads\NEXUS-HUB-DEEP-DIVE-2026-12-14\`:
  - `NEXUS-CEILING-AND-PG-SECOND-LINE-2026-12-14.md` (the newest section is the state);
  - `HANDOFF-NEXUS-LEXICON-BUILD-2026-12-14.md`;
  - `setup-as-admin\UI-WALK-APPROVAL-2026-12-15.md`.
- ci:gate worktree: `~/repos/nexus-ci-86376b8`. Logs: `~/nexus-e2e-runs/`.

**How I talk to him.**
- Plain and short.
- Proof before claims.
- Say what I did not do.
- No guess words.
- Questions printed in full.
- The owner's words verbatim when I record a ruling.
