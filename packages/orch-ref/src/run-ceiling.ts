// packages/orch-ref/src/run-ceiling.ts
//
// The cap on what the orchestrator may plan into one run, read from the
// user's claims envelope (outline §B line 277 "capability ceiling (cap on
// what orch can plan into this run)", §6.1 step 6 line 915 "Orch reads
// claims"; engineering spec §10.2 `CapabilityCeiling`).
//
// Fail-closed (outline line 137): missing claims, no ceiling, or an empty
// list admits nothing. A wildcard has no meaning: "*" is compared as a name.
// With several ceilings the most restrictive governs: an entry is admitted
// only if every ceiling admits it. (The identity providers as built return
// exactly one ceiling; the stack does not say how several combine.)

import type { IdentityClaims, NonEmpty } from '@nexus/contracts';

export interface RunCeiling {
  readonly capabilities: NonEmpty[];
  readonly systems: NonEmpty[];
}

function clean(values: readonly string[]): NonEmpty[] {
  const out: NonEmpty[] = [];
  for (const v of values) {
    const t = v.trim();
    if (t.length > 0 && !out.includes(t as NonEmpty)) out.push(t as NonEmpty);
  }
  return out;
}

function admittedByEvery(lists: ReadonlyArray<readonly string[]>): NonEmpty[] {
  if (lists.length === 0) return [];
  const [first, ...rest] = lists.map(clean);
  return first!.filter(v => rest.every(list => list.includes(v)));
}

export function runCeilingFromClaims(claims: IdentityClaims | null | undefined): RunCeiling {
  const ceilings = claims?.capabilityCeilings ?? [];
  return {
    capabilities: admittedByEvery(ceilings.map(c => c.allowedCapabilities ?? [])),
    systems: admittedByEvery(ceilings.map(c => c.allowedSystems ?? [])),
  };
}
