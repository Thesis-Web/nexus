/**
 * Capability registry + resolveCapability — unit tests
 * Spec §12.4 Capability Taxonomy v1.0.0 (table) and §13.9.1 resolveCapability.
 *
 * The table-driven cases below are a transcription of the §12.4 table and
 * the §13.9.1 reference function, including the "v1.4.12 additions"
 * (write / query / search / synthesize / transmit). Gate 02 denies with
 * `unresolvable_capability` whenever resolveCapability returns null, so a
 * verb the normalizer accepts but the resolver does not know is a hard,
 * mislabelled denial for every action carrying that verb.
 */

import { describe, it, expect } from 'vitest';
import { CapabilityRegistry, resolveCapability } from './capability-registry.js';
import {
  ACTION_VERB,
  CAPABILITY_IDS,
  DATA_CLASS,
  RISK_TIER,
  type ActionVerb,
  type DataClass,
  type ResourceTarget,
  type RiskTier,
} from '../types/index.js';

type Scope = ResourceTarget['resourceScope'];

function target(overrides: Partial<ResourceTarget> = {}): ResourceTarget {
  return {
    system: 'stub',
    resourceType: 'record',
    resourceScope: 'single',
    environment: 'reference',
    externalFacing: false,
    ...overrides,
  } as ResourceTarget;
}

const NO_CLASSES: DataClass[] = [];
const PII: DataClass[] = [DATA_CLASS.PII];

describe('resolveCapability — spec §13.9.1 v1.4.12 additions', () => {
  it('search → search:data', () => {
    expect(
      resolveCapability(ACTION_VERB.SEARCH, target({ resourceScope: 'collection' }), NO_CLASSES)
    ).toBe(CAPABILITY_IDS.SEARCH_DATA);
  });

  it('search resolves regardless of resource scope', () => {
    for (const scope of ['single', 'bulk', 'collection', 'system'] satisfies Scope[]) {
      expect(
        resolveCapability(ACTION_VERB.SEARCH, target({ resourceScope: scope }), NO_CLASSES)
      ).toBe(CAPABILITY_IDS.SEARCH_DATA);
    }
  });

  it('query → query:data', () => {
    expect(resolveCapability(ACTION_VERB.QUERY, target(), NO_CLASSES)).toBe(
      CAPABILITY_IDS.QUERY_DATA
    );
  });

  it('write → write:record:internal when the target is not external-facing', () => {
    expect(resolveCapability(ACTION_VERB.WRITE, target(), NO_CLASSES)).toBe(
      CAPABILITY_IDS.WRITE_RECORD_INTERNAL
    );
  });

  it('write → write:record:external when the target is external-facing', () => {
    expect(resolveCapability(ACTION_VERB.WRITE, target({ externalFacing: true }), NO_CLASSES)).toBe(
      CAPABILITY_IDS.WRITE_RECORD_EXTERNAL
    );
  });

  it('synthesize → synthesize:content', () => {
    expect(resolveCapability(ACTION_VERB.SYNTHESIZE, target(), NO_CLASSES)).toBe(
      CAPABILITY_IDS.SYNTHESIZE_CONTENT
    );
  });

  it('transmit → transmit:data', () => {
    expect(
      resolveCapability(ACTION_VERB.TRANSMIT, target({ externalFacing: true }), NO_CLASSES)
    ).toBe(CAPABILITY_IDS.TRANSMIT_DATA);
  });
});

describe('resolveCapability — spec §13.9.1 baseline verbs (unchanged)', () => {
  const cases: ReadonlyArray<
    readonly [string, ActionVerb, Partial<ResourceTarget>, DataClass[], string]
  > = [
    ['read single', ACTION_VERB.READ, {}, NO_CLASSES, CAPABILITY_IDS.READ_RECORD_SINGLE],
    [
      'read bulk',
      ACTION_VERB.READ,
      { resourceScope: 'bulk' },
      NO_CLASSES,
      CAPABILITY_IDS.READ_RECORD_BULK,
    ],
    [
      'read collection',
      ACTION_VERB.READ,
      { resourceScope: 'collection' },
      NO_CLASSES,
      CAPABILITY_IDS.READ_RECORD_BULK,
    ],
    ['read pii', ACTION_VERB.READ, {}, PII, CAPABILITY_IDS.READ_RECORD_PII],
    [
      'read bulk pii',
      ACTION_VERB.READ,
      { resourceScope: 'bulk' },
      PII,
      CAPABILITY_IDS.READ_RECORD_BULK_PII,
    ],
    ['create internal', ACTION_VERB.CREATE, {}, NO_CLASSES, CAPABILITY_IDS.CREATE_RECORD_INTERNAL],
    [
      'create external',
      ACTION_VERB.CREATE,
      { externalFacing: true },
      NO_CLASSES,
      CAPABILITY_IDS.CREATE_RECORD_EXTERNAL,
    ],
    ['update internal', ACTION_VERB.UPDATE, {}, NO_CLASSES, CAPABILITY_IDS.UPDATE_RECORD_INTERNAL],
    [
      'update external',
      ACTION_VERB.UPDATE,
      { externalFacing: true },
      NO_CLASSES,
      CAPABILITY_IDS.UPDATE_RECORD_EXTERNAL,
    ],
    ['delete single', ACTION_VERB.DELETE, {}, NO_CLASSES, CAPABILITY_IDS.DELETE_RECORD],
    [
      'delete bulk',
      ACTION_VERB.DELETE,
      { resourceScope: 'bulk' },
      NO_CLASSES,
      CAPABILITY_IDS.DELETE_RECORD_BULK,
    ],
    ['send internal', ACTION_VERB.SEND, {}, NO_CLASSES, CAPABILITY_IDS.SEND_MESSAGE_INTERNAL],
    [
      'send external',
      ACTION_VERB.SEND,
      { externalFacing: true },
      NO_CLASSES,
      CAPABILITY_IDS.SEND_MESSAGE_EXTERNAL,
    ],
    [
      'publish internal',
      ACTION_VERB.PUBLISH,
      {},
      NO_CLASSES,
      CAPABILITY_IDS.PUBLISH_CONTENT_INTERNAL,
    ],
    [
      'publish external',
      ACTION_VERB.PUBLISH,
      { externalFacing: true },
      NO_CLASSES,
      CAPABILITY_IDS.PUBLISH_CONTENT_EXTERNAL,
    ],
    ['export single', ACTION_VERB.EXPORT, {}, NO_CLASSES, CAPABILITY_IDS.EXPORT_DATA_SINGLE],
    [
      'export bulk',
      ACTION_VERB.EXPORT,
      { resourceScope: 'bulk' },
      NO_CLASSES,
      CAPABILITY_IDS.EXPORT_DATA_BULK,
    ],
    [
      'export bulk pii',
      ACTION_VERB.EXPORT,
      { resourceScope: 'bulk' },
      PII,
      CAPABILITY_IDS.EXPORT_DATA_BULK_PII,
    ],
    ['execute query', ACTION_VERB.EXECUTE, {}, NO_CLASSES, CAPABILITY_IDS.EXECUTE_QUERY],
    [
      'execute automation',
      ACTION_VERB.EXECUTE,
      { resourceType: 'automation' as ResourceTarget['resourceType'] },
      NO_CLASSES,
      CAPABILITY_IDS.EXECUTE_AUTOMATION,
    ],
  ];

  it.each(cases)('%s', (_name, verb, overrides, classes, expected) => {
    expect(resolveCapability(verb, target(overrides), classes)).toBe(expected);
  });
});

describe('resolveCapability — totality over the verb taxonomy', () => {
  // Any verb the taxonomy defines must either resolve or be listed here
  // with the reason it is not a system-action verb. A verb that is in
  // neither set is the defect this file exists to catch.
  const VERBS_WITHOUT_A_CAPABILITY: ReadonlySet<ActionVerb> = new Set<ActionVerb>();

  it('every ACTION_VERB resolves to a capability the registry knows', () => {
    const registry = new CapabilityRegistry();
    const unresolved: string[] = [];
    for (const verb of Object.values(ACTION_VERB)) {
      if (VERBS_WITHOUT_A_CAPABILITY.has(verb)) continue;
      const capabilityId = resolveCapability(verb, target(), NO_CLASSES);
      if (capabilityId === null) {
        unresolved.push(verb);
        continue;
      }
      expect(() => registry.get(capabilityId)).not.toThrow();
    }
    expect(unresolved).toEqual([]);
  });
});

describe('CapabilityRegistry — spec §12.4 table rows for the v1.4.12 capabilities', () => {
  const registry = new CapabilityRegistry();
  const rows: ReadonlyArray<readonly [string, ActionVerb, Scope, boolean, RiskTier]> = [
    [CAPABILITY_IDS.WRITE_RECORD_INTERNAL, ACTION_VERB.WRITE, 'single', false, RISK_TIER.MEDIUM],
    [CAPABILITY_IDS.WRITE_RECORD_EXTERNAL, ACTION_VERB.WRITE, 'single', true, RISK_TIER.HIGH],
    [CAPABILITY_IDS.QUERY_DATA, ACTION_VERB.QUERY, 'single', false, RISK_TIER.LOW],
    [CAPABILITY_IDS.SEARCH_DATA, ACTION_VERB.SEARCH, 'collection', false, RISK_TIER.LOW],
    [CAPABILITY_IDS.SYNTHESIZE_CONTENT, ACTION_VERB.SYNTHESIZE, 'single', false, RISK_TIER.MEDIUM],
    [CAPABILITY_IDS.TRANSMIT_DATA, ACTION_VERB.TRANSMIT, 'single', true, RISK_TIER.HIGH],
  ];

  it.each(rows)('%s', (capabilityId, verb, resourceScope, externalFacing, defaultRiskTier) => {
    expect(registry.get(capabilityId)).toEqual({
      capabilityId,
      verb,
      defaultRiskTier,
      externalFacing,
      resourceScope,
    });
  });

  it('every capability the resolver can return is present in the table', () => {
    const known = new Set(registry.list().map(e => e.capabilityId));
    for (const row of rows) expect(known.has(row[0])).toBe(true);
  });
});
