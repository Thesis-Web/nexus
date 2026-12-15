# AMEND-nexus-planner-agent-assignment — v0.1.0

**Status:** IMPLEMENTED on branch `fix/setup-friction-20261214` (commit `a8d3d90`), walked live 2026-12-14; pending owner ratification. Owner direction 2026-12-14, on picking an agent in the workspace: "from the user panel you fucked that all up, I had it working, then you screwed it ... build it CORRECT AND COMPLETE and then you only have to do it once." **The planner defects are fixed; rows still do not come back, for a reason outside this amendment (§7).**

**Amends:** `AMEND-nexus-planner-db-lexicon-v0-2-1.md` §3.3.3 (Branch 3) and §3.3.4 Layer D (agent assignment); contract `AgentCapabilityEntry`.

**Pins:**
- Outline Hard Law 5: every CRUD on a target system passes through NXS.
- `AMEND-nexus-planner-db-lexicon-v0-2-1.md` §3.3.3 step 4: "Build SubTaskDecl[] via the agent-to-capability mapping. Reuses extracted `plan-assembly.buildPlanFromPreferredAgents(...)` helper." That helper was never written.
- Same blueprint §1.3: "Operator picks preference agent → orch preflight validates feasibility".
- Commit `18f09f9` (05-11): the model is given no tools; "Orch is the deterministic authority that decides what NXS work fires".
- `packages/core/src/identity/delegation-mint.ts:84`: target systems are intersected by string equality, user ∩ agent ∩ explicit; empty is a hard stop.

## §1. Trace — what happened to "I had it working"

| When | What |
|---|---|
| before 05-11 | An agent is picked; `planStandard` makes one model node; the model calls tools; the round-trip loop sends each tool call through NXS to the connector. The database is reached. |
| 05-11 `18f09f9` | The model is given no tools (a governance decision that stands). The commit says so itself: "Does not give the agent real data ... the NXS data-fetch step is the next architectural work." From here, picking an agent gives a model-only answer. |
| 05-12 `c5b0ea9` | The lexicon planner is built. With **no** agent picked (Branch 4) the words are decomposed into a workflow template with real NXS nodes. With an agent picked (Branch 3) the code runs the same decomposition (`preflight.ts:101`), keeps only the capability list, throws the sub-tasks away and calls the old `planStandard`: one model node, no tools. |

So the module that reaches the database was built and is called on both paths; on the agent-picked path its result is discarded. Two defects:

- **D1 (Branch 3).** A picked agent turns a data request into a model-only answer that closes "completed" (friction log F-16; run `d772dc3b`, 12-14).
- **D2 (Layer D, both branches).** An agent is assigned to a system node by capability alone. The planner's view of an agent (`AgentCapabilityEntry`) does not carry the systems the agent may touch, so the first agent with the capability gets the node. Live, 12-14 20:37 UTC: manager, no agent picked, "Search sales records": the node went to `nexus-default-agent` (systems: `stub`) and the delegation mint refused, `empty intersection on dimension target_systems`. The sales agent, which holds both the capability and the system, was never tried. F-21 (mail read handed to the sales agent) is the same defect.

## §2. Laws

**Law 1 — A picked agent decides who, never what.** With a prompt and picked agents, the plan is the lexical decomposition of the prompt, the same sub-task DAG as with no agent picked, with every node assigned to a picked agent. A system node stays a system node (`nxs_dispatch`).

**Law 2 — An agent is a candidate for a system node only if it may touch that node's system.** `AgentCapabilityEntry` carries `allowedSystems`. For a node of kind `nxs` whose target system is resolved, candidates are the visible, enabled agents that hold the capability **and** list that system. Equality only, no wildcard, as at the mint.

**Law 3 — Stay with the system's agent.** Among the candidates for any node of a plan whose target system is resolved, agents that list that system come first; registry order breaks ties. A compute step over a system's data goes to an agent of that system when one can do it.

**Law 4 — If the picked agents cannot do it, say so and offer who can.** When some node has no candidate among the picked agents, the plan is rejected `no_capable_agent` with the existing checkback: what is missing (capability, and system when that is the reason), and the agents that could take it. Nothing runs.

**Law 5 — The trace says what was matched.** A Branch 3 trace carries the lexical matches, the intent and the template, as a Branch 4 trace does.

Unchanged: explicit `requiredCapabilities` with picked agents and no sub-tasks (API and metadata tier) still takes `planStandard`; a prompt that matches no intent is refused, and by Law 1 it is now the same refusal with or without a picked agent (`unmappable_request` with the resolved tokens; before, a pick turned it into `malformed_request: cannot infer required capabilities`); the user's own systems are still enforced at the mint and at the gates, not by the planner.

## §3. Contract

```ts
export interface AgentCapabilityEntry {
  …
  /** Target systems this agent may touch (Actor.allowedSystems). Law 2. */
  allowedSystems: NonEmpty[];
}
```

Required, not optional: an entry that does not say which systems an agent may touch is not a complete entry.

## §4. Runtime (as built)

1. `scripts/ref-agent-registry-reader.ts` projects `Actor.allowedSystems`.
2. `lexical-decomposition.ts`: `decomposeLexically(…, { preferredAgentIds })`. `expandTemplate` applies Laws 2 and 3 and keeps two lists per node: `eligibleByNodeKey` (everyone who could take it) and `agentsByNodeKey` (those among the picks, or all when there are no picks). The `no_agent` result carries `unassignedNodes`: per node the capability, the system and the eligible agents.
3. `preflight.ts` (Branch 3): picked agents are looked up first. With a prompt and no explicit capabilities, the decomposition runs for the picks and its sub-tasks go to `planFromSubTasks`, the assembly Branch 4 uses. `inferRequiredCapabilities` is removed. Explicit capabilities keep `planStandard`.
4. `db-lexicon-planner.ts`: the Branch 3 trace takes the decomposition's fields (Law 5).

## §5. Tests (written before the code they cover)

| File | Proves |
|---|---|
| `packages/planners/db-lexicon/src/db-lexicon-planner.test.ts` (33, 8 new; 7 seen red) | Laws 1 to 5 as listed in the draft; an unregistered pick is still refused |
| `scripts/ref-agent-registry-reader.test.ts` (2) | `allowedSystems` projected; a person is never offered as an agent. Written after the two-line projection, not before. |
| `tests/e2e/16-agent-assignment.e2e.test.ts` (3) | Booted Nexus, senior analyst: sales agent picked → trace names the template, NXS action `search` on `sales-finance`, policy `allow`, no model result; no pick → the sales agent, no `delegation_empty_intersection`; warehouse agent picked → `planner_infeasible`, "search:data on sales-finance", the sales agent offered, nothing dispatched |

Unit suite 141 files / 1796 tests; typecheck clean; planner integration 6 of 6. End-to-end files 01, 11, 12, 13 rerun: no failure that the 05-22 baseline or the known mail and slow-model cases do not already have.

## §6. Out of scope

- Routing words that match no intent to chat. `AMEND-nexus-planner-chat-tier-v0-2-0.md` §8.A 8.7 forbids it permanently: "workspace.entryMode is the signed source of truth. No prompt-content sniffing." The refusal card now says, in plain words, that this workspace runs actions and names the chat workspace to pick; it adds no control (owner ruling 2026-05-23: Cancel Run is the card's only affordance).
- An unresolved target (`system: 'unknown'` fallback in `synthesizeNxsActionTemplate`): unchanged; it is refused downstream.
- Agents for the mail system: none is seeded; with Law 2 the planner now refuses at plan time and says no agent may touch `mailpit-local`, instead of handing the mail to the sales agent.

## §7. Live proof and what is still open (2026-12-14)

In the browser, workspace page:

- dev-admin, sales agent picked, "Search sales records for customer orders": plan = one NXS node, "search:data on sales-finance/sales_record", by the sales agent; delegation issued; the node fails at the connector; run closed `no_eligible_results`.
- Same words, warehouse agent picked: refused before anything ran; the card offers the sales agent ("Agent has capability 'search:data' on system 'sales-finance'") with Accept Suggestions and Cancel Run.

Open, each outside this amendment:

- **The query in the NXS node (friction log F-28). Corrected 2026-12-14: the first wording of this point quoted a code comment as evidence of intent; comments are not canon and it is removed.** What the stack says, by precedence: outline §6.2 (the canonical worked example): the planner's PLAN holds `Node 1: nxs_dispatch` with `query: SELECT * FROM sales_records WHERE month=last`; outline §6.1 step 7d: the planner "picks workflow template (or single-node) per matched intent"; AMEND-nexus-planner-dispatch-correctness-v0-2-0 (ratified): Hard Law #5 "`nxs_dispatch` nodes are planner-authored only", Hard Law #7 "no LLM-initiated tool dispatch into NXS", Q6 "planner-authored `nxs_dispatch` is the only path"; engineering spec v1.8.26 line 1532: `AgentAction.rawPayload: unknown` (in memory only) is what reaches the connector. So the planner authors the query; no LLM, agent or connector does. Where the stack is silent: AMEND-nexus-planner-db-lexicon-v0-2-1 §2.1 gives `planner_workflow_node` as `{ templateId, nodeKey, capability, kind, expectedOutputSlots }` and `planner_target_catalog` as `{ businessTerm, system, resourceType, resourceScope }`; no table of the lexicon holds a query or any system-specific call, and no text says how the planner fills `rawPayload`. As built: `synthesizeNxsActionTemplate` (`lexical-decomposition.ts:366`) fills it with operation, system, resource type and operands; `packages/connectors/postgres/postgres.connector.ts:225` accepts `{ sql, params }` only. A typed data request has therefore never returned rows from Postgres. Needs the owner's ruling and an amendment to the lexicon tables: where the query text the planner puts in the node is stored.
- **Stale ladder records on an existing install (F-29).** Principals registered before the access envelope existed hold no capabilities, data classes or run types, and the seed never updates an existing record. Their runs stop at the delegation mint (`firewall_rights`).
- **The refusal screen** shows `no_eligible_results` without the connector's reason (item 6).
