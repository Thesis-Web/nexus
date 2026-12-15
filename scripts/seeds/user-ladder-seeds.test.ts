/**
 * The ten-person ladder speaks the capability taxonomy.
 *
 * Pins:
 * - nexus-engineering-spec-v1-8-26.md §12.4: the only capability ids
 *   (CAPABILITY_IDS is held to that table by
 *   packages/contracts/src/constants/capability-taxonomy.test.ts).
 * - Outline line 21 (precedence): the engineering spec (rank 5) outranks
 *   AMEND-nexus-workspace-e2e-smoke-tests-v0-4-0 §2 (rank 6). Where §2 names
 *   a capability the taxonomy does not have, the person holds the taxonomy
 *   capability with the same verb and target, or nothing:
 *     search:public        → search:data
 *     update:record:single → update:record:internal
 *     delete:record:single → delete:record
 *     compose:email        → send:message:external (the §2 email row is Gmail)
 *     read:email           → read:record:bulk
 *     update:record:bulk, read:secret, query:secret_data, admin:* → none
 *       (no taxonomy capability; secret data is the OCT-SECURE clearance,
 *       admin is the nexus-admin role)
 * - §2: up the ladder no one holds less than the rank below.
 */
import { describe, it, expect } from 'vitest';
import { CAPABILITY_IDS } from '@nexus/contracts';
import { USER_LADDER, getUserLadderSpec } from './user-ladder-seeds.js';

const TAXONOMY: ReadonlySet<string> = new Set(Object.values(CAPABILITY_IDS));
const caps = (role: Parameters<typeof getUserLadderSpec>[0]): string[] => [
  ...getUserLadderSpec(role).allowedCapabilities,
];

describe('user ladder — capabilities are taxonomy capabilities', () => {
  it('every person holds only §12.4 capabilities, each once', () => {
    for (const spec of USER_LADDER) {
      const held = [...spec.allowedCapabilities];
      expect(
        held.filter(c => !TAXONOMY.has(c)),
        `${spec.role} holds names outside the taxonomy`
      ).toEqual([]);
      expect(new Set(held).size, `${spec.role} holds a capability twice`).toBe(held.length);
    }
  });

  it('no one holds less than the rank below', () => {
    for (let i = 1; i < USER_LADDER.length; i++) {
      const below = USER_LADDER[i - 1]!;
      const here = USER_LADDER[i]!;
      const missing = below.allowedCapabilities.filter(c => !here.allowedCapabilities.includes(c));
      expect(missing, `${here.role} lacks what ${below.role} holds`).toEqual([]);
    }
  });

  it('keeps what §2 gives each rank, in taxonomy names', () => {
    expect(caps('janitor')).toEqual(['search:data']);
    expect(caps('intern').sort()).toEqual(['search:data', 'synthesize:content']);
    expect(caps('manager')).toEqual(
      expect.arrayContaining(['create:record:internal', 'update:record:internal'])
    );
    expect(caps('manager')).not.toContain('send:message:external');
    expect(caps('sr_manager')).toEqual(
      expect.arrayContaining(['send:message:external', 'read:record:bulk'])
    );
    expect(caps('director')).toContain('delete:record');
    expect(caps('director')).not.toContain('delete:record:bulk');
    expect(caps('executive')).toContain('delete:record:bulk');
  });
});
