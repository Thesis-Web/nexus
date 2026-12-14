/**
 * Postgres connector configuration contract — unit tests
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §3, §4.1 (Law 1).
 *
 * The contract published on PostgresConnectorFactory is the only parser of
 * a postgres manifest entry's `configuration`. These tests pin it against
 * the manifest that ships in the repo, so a contract change that would
 * make the shipped manifest unloadable fails here.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';
import type { DataClass, NonEmpty } from '@nexus/contracts';
import {
  POSTGRES_CONFIGURATION_FIELDS,
  PostgresConfigurationError,
  PostgresConnectorFactory,
  postgresConfigFromManifestRecord,
  postgresConfigurationContract,
} from './postgres.connector.js';

const GOOD: Readonly<Record<string, unknown>> = {
  systemType: 'warehouse',
  host: '127.0.0.1',
  port: 5434,
  database: 'nexus_warehouse',
  user: 'nexus_dev',
  passwordSecretRef: 'file:POSTGRES_WAREHOUSE_PASSWORD',
  allowedTables: ['inventory', 'locations'],
};

function issuesOf(configuration: Readonly<Record<string, unknown>>): string[] {
  const result = postgresConfigurationContract.parse(configuration);
  return result.ok ? [] : result.issues.map(i => `${i.path}: ${i.message}`);
}

interface ShippedEntry {
  readonly connectorId: string;
  readonly connectorType: string;
  readonly configuration: Record<string, unknown>;
}

function shippedPostgresEntries(): ShippedEntry[] {
  const file = path.join(process.cwd(), 'config', 'connectors', 'connectors.v1.yaml');
  const parsed = yaml.load(readFileSync(file, 'utf-8')) as {
    body: { connectors: ShippedEntry[] };
  };
  return parsed.body.connectors.filter(c => c.connectorType === 'postgres');
}

describe('postgres configuration contract', () => {
  it('is the contract published on the factory', () => {
    expect(new PostgresConnectorFactory().configuration).toBe(postgresConfigurationContract);
    expect(postgresConfigurationContract.fields).toBe(POSTGRES_CONFIGURATION_FIELDS);
  });

  it('accepts every postgres entry in the shipped connector manifest', () => {
    const entries = shippedPostgresEntries();
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      const result = postgresConfigurationContract.parse(entry.configuration);
      expect(result.ok ? [] : result.issues, entry.connectorId).toEqual([]);
    }
  });

  it('declares exactly one secret_ref field, the password', () => {
    expect(
      POSTGRES_CONFIGURATION_FIELDS.filter(f => f.kind === 'secret_ref').map(f => f.key)
    ).toEqual(['passwordSecretRef']);
  });

  it('applies no default for a required field', () => {
    for (const key of ['systemType', 'host', 'port', 'database', 'user', 'passwordSecretRef']) {
      const { [key]: _omitted, ...rest } = GOOD;
      expect(issuesOf(rest), key).toEqual([`${key}: required`]);
    }
  });

  it('requires at least one allowed table and refuses a wildcard', () => {
    expect(issuesOf({ ...GOOD, allowedTables: [] })).toEqual([
      'allowedTables: must list at least one value',
    ]);
    expect(issuesOf({ ...GOOD, allowedTables: ['*'] })).toEqual([
      'allowedTables.0: wildcard (*) not permitted',
    ]);
  });

  it('bounds the port and the timeouts', () => {
    expect(issuesOf({ ...GOOD, port: 0 })).toEqual(['port: must be >= 1']);
    expect(issuesOf({ ...GOOD, port: 65536 })).toEqual(['port: must be <= 65535']);
    expect(issuesOf({ ...GOOD, connectionTimeoutMs: 0 })).toEqual([
      'connectionTimeoutMs: must be >= 1',
    ]);
    expect(issuesOf({ ...GOOD, maxRows: 0 })).toEqual(['maxRows: must be >= 1']);
    expect(issuesOf({ ...GOOD, maxConnections: 0 })).toEqual(['maxConnections: must be >= 1']);
  });

  it('refuses an inline password and any unknown key', () => {
    expect(issuesOf({ ...GOOD, password: 'hunter2' })).toEqual(['password: unknown field']);
    expect(issuesOf({ ...GOOD, passwordSecretRef: 'hunter2' })).toEqual([
      'passwordSecretRef: must be a secret reference (file:KEY or KEY, in UPPER_SNAKE_CASE)',
    ]);
  });
});

describe('postgresConfigFromManifestRecord', () => {
  const envelope = {
    password: 'resolved-at-bootstrap',
    payloadsRoot: '/var/nexus/payloads',
  };

  it('builds the factory config from a valid entry and the resolved secret', () => {
    const config = postgresConfigFromManifestRecord(
      {
        connectorId: 'postgres-warehouse' as NonEmpty,
        dataClass: 'internal' as DataClass,
        configuration: { ...GOOD, displayLabel: 'warehouse', maxRows: 500, ssl: true },
      },
      envelope
    );
    expect(config).toEqual({
      systemType: 'warehouse',
      dataClass: 'internal',
      host: '127.0.0.1',
      port: 5434,
      database: 'nexus_warehouse',
      user: 'nexus_dev',
      password: 'resolved-at-bootstrap',
      allowedTables: ['inventory', 'locations'],
      payloadsRoot: '/var/nexus/payloads',
      displayLabel: 'warehouse',
      maxRows: 500,
      ssl: true,
    });
  });

  it('leaves optional settings absent when the entry does not state them', () => {
    const config = postgresConfigFromManifestRecord(
      {
        connectorId: 'postgres-warehouse' as NonEmpty,
        dataClass: 'internal' as DataClass,
        configuration: { ...GOOD },
      },
      envelope
    );
    for (const key of [
      'displayLabel',
      'maxRows',
      'maxConnections',
      'queryTimeoutMs',
      'statementTimeoutMs',
      'connectionTimeoutMs',
    ]) {
      expect(key in config, key).toBe(false);
    }
  });

  it('throws PostgresConfigurationError carrying every issue when the entry is invalid', () => {
    let caught: unknown;
    try {
      postgresConfigFromManifestRecord(
        {
          connectorId: 'postgres-warehouse' as NonEmpty,
          dataClass: 'internal' as DataClass,
          configuration: { ...GOOD, port: 0, allowedTables: [] },
        },
        envelope
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(PostgresConfigurationError);
    const error = caught as PostgresConfigurationError;
    expect(error.connectorId).toBe('postgres-warehouse');
    expect(error.issues.map(i => i.path)).toEqual(['port', 'allowedTables']);
    expect(error.message).not.toContain('resolved-at-bootstrap');
  });
});
