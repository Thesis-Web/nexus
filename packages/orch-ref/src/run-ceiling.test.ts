// packages/orch-ref/src/run-ceiling.test.ts
//
// The cap on what the orchestrator may plan into one run comes from the
// user's claims (outline §B line 277, §6.1 step 6 line 915; engineering
// spec §10.2). Fail-closed (outline line 137): no claims, no ceiling, or an
// empty ceiling admits nothing.

import { describe, it, expect } from 'vitest';
import type { IdentityClaims, NonEmpty, EnvironmentId } from '@nexus/contracts';
import { runCeilingFromClaims } from './run-ceiling.js';

function claims(ceilings: Array<{ systems: string[]; capabilities: string[] }>): IdentityClaims {
  return {
    principalIdentity: 'p-1' as NonEmpty,
    roleAssignments: [],
    capabilityCeilings: ceilings.map(c => ({
      allowedSystems: c.systems,
      allowedCapabilities: c.capabilities,
      maxRiskTier: 'medium',
    })),
    environmentContext: 'reference' as EnvironmentId,
    actorClass: 'HUMAN',
  };
}

describe('runCeilingFromClaims', () => {
  it('takes the user ceiling: its capabilities and its systems', () => {
    const c = runCeilingFromClaims(
      claims([{ systems: ['sales-finance'], capabilities: ['search:data', 'read:record:bulk'] }])
    );
    expect(c.capabilities).toEqual(['search:data', 'read:record:bulk']);
    expect(c.systems).toEqual(['sales-finance']);
  });

  it('admits nothing when the claims carry no ceiling', () => {
    const c = runCeilingFromClaims(claims([]));
    expect(c.capabilities).toEqual([]);
    expect(c.systems).toEqual([]);
  });

  it('admits nothing when the claims are missing', () => {
    const c = runCeilingFromClaims(undefined);
    expect(c.capabilities).toEqual([]);
    expect(c.systems).toEqual([]);
  });

  it('with several ceilings, the most restrictive governs (what every one admits)', () => {
    const c = runCeilingFromClaims(
      claims([
        { systems: ['sales-finance', 'warehouse'], capabilities: ['search:data', 'write:data'] },
        { systems: ['warehouse'], capabilities: ['search:data'] },
      ])
    );
    expect(c.capabilities).toEqual(['search:data']);
    expect(c.systems).toEqual(['warehouse']);
  });

  it('gives a wildcard no meaning: "*" is a name, not "everything"', () => {
    const c = runCeilingFromClaims(claims([{ systems: ['*'], capabilities: ['*'] }]));
    expect(c.capabilities).toEqual(['*']);
    expect(c.systems).toEqual(['*']);
  });

  it('drops blank entries and duplicates', () => {
    const c = runCeilingFromClaims(
      claims([{ systems: ['warehouse', '', 'warehouse'], capabilities: ['search:data', ' '] }])
    );
    expect(c.capabilities).toEqual(['search:data']);
    expect(c.systems).toEqual(['warehouse']);
  });
});
