/**
 * The capability ids are the engineering spec's taxonomy and nothing else.
 *
 * Pin: nexus-engineering-spec-v1-8-26.md §12.4 "Capability Taxonomy v1.0.0"
 * (the table at lines 2158–2183 at base 37cc724). An amendment ranks below
 * the engineering spec (outline line 21) and may not widen it; a name that
 * is not in this table is not a capability.
 */
import { describe, it, expect } from 'vitest';
import { CAPABILITY_IDS } from './index.js';

const TAXONOMY_V1_0_0 = [
  'read:record:single',
  'read:record:bulk',
  'read:record:pii',
  'read:record:bulk:pii',
  'create:record:internal',
  'create:record:external',
  'update:record:internal',
  'update:record:external',
  'delete:record',
  'delete:record:bulk',
  'send:message:internal',
  'send:message:external',
  'publish:content:internal',
  'publish:content:external',
  'export:data:single',
  'export:data:bulk',
  'export:data:bulk:pii',
  'execute:query',
  'execute:automation',
  'write:record:internal',
  'write:record:external',
  'query:data',
  'search:data',
  'synthesize:content',
  'transmit:data',
] as const;

describe('CAPABILITY_IDS — engineering spec §12.4 taxonomy v1.0.0', () => {
  it('holds exactly the taxonomy: nothing added, nothing missing', () => {
    expect([...Object.values(CAPABILITY_IDS)].sort()).toEqual([...TAXONOMY_V1_0_0].sort());
  });
});
