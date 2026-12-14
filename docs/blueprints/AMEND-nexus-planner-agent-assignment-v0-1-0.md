# AMEND-nexus-planner-agent-assignment — v0.1.0

**Status:** DRAFT, being implemented on branch `fix/setup-friction-20261214`; pending owner ratification. Owner direction 2026-12-14, on picking an agent in the workspace: "from the user panel you fucked that all up, I had it working, then you screwed it ... build it CORRECT AND COMPLETE and then you only have to do it once."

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

Unchanged: explicit `requiredCapabilities` with picked agents and no sub-tasks (API and metadata tier) still takes `planStandard`; a prompt that matches no intent with an agent picked is still refused here (item 5 of the friction log covers plain words); the user's own systems are still enforced at the mint and at the gates, not by the planner.

## §3. Contract

```ts
export interface AgentCapabilityEntry {
  …
  /** Target systems this agent may touch (Actor.allowedSystems). Law 2. */
  allowedSystems: NonEmpty[];
}
```

Required, not optional: an entry that does not say which systems an agent may touch is not a complete entry.

## §4. Runtime

1. `scripts/ref-agent-registry-reader.ts` projects `Actor.allowedSystems`.
2. `lexical-decomposition.ts`: `decomposeLexically(…, { preferredAgentIds })`; `expandTemplate` applies Laws 2 and 3, and with preferred agents keeps both lists per node: picked candidates (used) and all eligible (offered on refusal). The `no_agent` result names, per missing node, capability, system and eligible agents.
3. `preflight.ts` (Branch 3, prompt given, no explicit capabilities): picked agents are looked up, the decomposition is run for them, and its sub-tasks go to `planFromSubTasks`, the same assembly Branch 4 uses. `inferRequiredCapabilities` is removed.
4. `db-lexicon-planner.ts`: the Branch 3 trace takes the decomposition's fields (Law 5).

## §5. Tests (written before the code they cover)

| File | Proves |
|---|---|
| `packages/planners/db-lexicon/src/db-lexicon-planner.test.ts` | Law 1: sales agent picked + sales search → one `nxs_dispatch` node on `sales-finance` by that agent; warehouse agent picked + adjust prompt → the 3-node DAG. Law 2: no agent picked, a capable agent of another system listed first → the system's agent is chosen. Law 3: the compute node stays with the warehouse agent. Law 4: warehouse agent picked for a sales search → rejected, sales agent recommended, system named. Law 5: trace fields. |
| `scripts/ref-agent-registry-reader.test.ts` | `allowedSystems` projected |
| `tests/e2e/16-agent-assignment.e2e.test.ts` | Against a booted Nexus: a ladder user picks the sales agent and the run reaches the connector (an NXS decision is on record for the run); with no agent picked the same; with the wrong agent picked the run is refused with a recommendation |

## §6. Out of scope

- Words that match no intent (item 5).
- An unresolved target (`system: 'unknown'` fallback in `synthesizeNxsActionTemplate`): unchanged; it is refused downstream.
- Agents for the mail system: none is seeded; with Law 2 the planner now refuses at plan time and says no agent may touch `mailpit-local`, instead of handing the mail to the sales agent.
