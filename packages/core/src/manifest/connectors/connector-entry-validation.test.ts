/**
 * validateConnectorManifestEntry — unit tests
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §2 Law 2: the admin writer
 * never signs a connector entry the loader, or the entry's own factory,
 * would refuse.
 */
import { describe, it, expect } from 'vitest';
import type { ConnectorFactory, NonEmpty } from '@nexus/contracts';
import { parseConnectorConfiguration } from '@nexus/contracts';
import { ConnectorFactoryRegistry } from './connector-factory-registry.js';
import { validateConnectorManifestEntry } from './connector-entry-validation.js';

const FIELDS = [
  { key: 'systemType' as NonEmpty, label: 'System' as NonEmpty, kind: 'string', required: true },
  {
    key: 'port' as NonEmpty,
    label: 'Port' as NonEmpty,
    kind: 'integer',
    required: true,
    min: 1,
    max: 65535,
  },
] as const;

const typedFactory: ConnectorFactory = {
  connectorType: 'typed' as NonEmpty,
  create: () => ({}),
  configuration: { fields: FIELDS, parse: c => parseConnectorConfiguration(FIELDS, c) },
};

const plainFactory: ConnectorFactory = { connectorType: 'plain' as NonEmpty, create: () => ({}) };

function registry(): ConnectorFactoryRegistry {
  const r = new ConnectorFactoryRegistry();
  r.register(plainFactory);
  r.register(typedFactory);
  return r;
}

const GOOD = {
  connectorId: 'typed-one',
  connectorType: 'typed',
  allowedSystems: ['sales'],
  dataClass: 'internal',
  configuration: { systemType: 'sales', port: 5433 },
  enabled: true,
};

function issuesOf(entry: unknown): string[] {
  const result = validateConnectorManifestEntry(entry, registry());
  return result.ok ? [] : result.issues.map(i => `${i.path}: ${i.message}`);
}

describe('validateConnectorManifestEntry', () => {
  it('accepts an entry the loader schema and the factory contract both accept', () => {
    const result = validateConnectorManifestEntry(GOOD, registry());
    expect(result).toEqual({ ok: true, entry: GOOD });
  });

  it('accepts any configuration for a connector type that publishes no contract', () => {
    expect(issuesOf({ ...GOOD, connectorType: 'plain', configuration: {} })).toEqual([]);
  });

  it('refuses an entry without dataClass — the loader would refuse the whole manifest', () => {
    const { dataClass: _omit, ...withoutDataClass } = GOOD;
    expect(issuesOf(withoutDataClass)).toEqual(['dataClass: Required']);
  });

  it('refuses a dataClass outside the data-class order', () => {
    expect(issuesOf({ ...GOOD, dataClass: 'secret-ish' })[0]).toMatch(
      /^dataClass: dataClass must be one of: /
    );
  });

  it('refuses a key the loader schema does not know', () => {
    expect(issuesOf({ ...GOOD, notes: 'x' })).toEqual([
      "(entry): Unrecognized key(s) in object: 'notes'",
    ]);
  });

  it('refuses a connector type no factory is registered for, naming the registered ones', () => {
    expect(issuesOf({ ...GOOD, connectorType: 'oracle' })).toEqual([
      'connectorType: not a registered connector type (registered: plain, typed)',
    ]);
  });

  it('reports every issue of the factory contract under configuration.', () => {
    expect(issuesOf({ ...GOOD, configuration: { port: 0, extra: 1 } })).toEqual([
      'configuration.systemType: required',
      'configuration.port: must be >= 1',
      'configuration.extra: unknown field',
    ]);
  });

  it('refuses a systemType that is not listed in allowedSystems', () => {
    expect(issuesOf({ ...GOOD, allowedSystems: ['warehouse'] })).toEqual([
      'configuration.systemType: must be listed in allowedSystems',
    ]);
  });
});
