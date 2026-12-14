/**
 * Postgres connector — manifest configuration contract.
 *
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §3, §4.1 (Law 1: the factory
 * owns the configuration shape). This file is the only place the shape of
 * a postgres manifest entry's `configuration` is written down. The
 * composition root, the admin writer and the admin dashboard all read it
 * through PostgresConnectorFactory.configuration.
 *
 * The password is never part of the configuration: the entry carries a
 * secret reference, and the composition root resolves it and hands the
 * value to postgresConfigFromManifestRecord() separately.
 */
import {
  parseConnectorConfiguration,
  validatedBoolean,
  validatedNumber,
  validatedString,
  validatedStringList,
  type ConnectorConfigurationContract,
  type ConnectorConfigurationField,
  type ConnectorConfigurationIssue,
  type ConnectorConfigurationParseResult,
  type DataClass,
  type NonEmpty,
} from '@nexus/contracts';
import type { PostgresConnectorFactoryConfig } from './postgres.connector.js';

/** A postgres manifest entry's `configuration`, after validation. */
export interface PostgresManifestConfiguration {
  /** Gate-06 lookup key; must also appear in the entry's allowedSystems. */
  readonly systemType: NonEmpty;
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  /** `file:KEY` (secret store) or `KEY` (environment). Never a value. */
  readonly passwordSecretRef: string;
  readonly allowedTables: readonly string[];
  readonly displayLabel?: string;
  readonly ssl?: boolean;
  readonly maxRows?: number;
  readonly maxConnections?: number;
  readonly connectionTimeoutMs?: number;
  readonly queryTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
}

const MAX_TIMEOUT_MS = 600_000;

export const POSTGRES_CONFIGURATION_FIELDS: readonly ConnectorConfigurationField[] = [
  {
    key: 'systemType',
    label: 'System identifier',
    kind: 'string',
    required: true,
    help: 'The target-system name NXS routes on. It must also be listed in Allowed systems.',
  },
  {
    key: 'displayLabel',
    label: 'Display label',
    kind: 'string',
    required: false,
    help: 'Shown in evidence summaries in place of the connection details. Defaults to the system identifier.',
  },
  { key: 'host', label: 'Host', kind: 'string', required: true },
  {
    key: 'port',
    label: 'Port',
    kind: 'integer',
    required: true,
    min: 1,
    max: 65535,
    defaultValue: 5432,
  },
  { key: 'database', label: 'Database', kind: 'string', required: true },
  { key: 'user', label: 'User', kind: 'string', required: true },
  {
    key: 'passwordSecretRef',
    label: 'Password',
    kind: 'secret_ref',
    required: true,
    help: 'A reference into the secret store (file:KEY). The password itself is never written to the manifest.',
  },
  {
    key: 'ssl',
    label: 'Use TLS',
    kind: 'boolean',
    required: false,
    help: 'Off when not stated.',
  },
  {
    key: 'allowedTables',
    label: 'Allowed tables',
    kind: 'string_list',
    required: true,
    help: 'The only tables a governed query may name. At least one; no wildcard.',
  },
  {
    key: 'maxRows',
    label: 'Row cap per action',
    kind: 'integer',
    required: false,
    min: 1,
    max: 1_000_000,
    help: '1000 when not stated.',
  },
  {
    key: 'maxConnections',
    label: 'Pool size',
    kind: 'integer',
    required: false,
    min: 1,
    max: 100,
    help: '5 when not stated.',
  },
  {
    key: 'connectionTimeoutMs',
    label: 'Connect timeout (ms)',
    kind: 'integer',
    required: false,
    min: 1,
    max: MAX_TIMEOUT_MS,
    help: '5000 when not stated.',
  },
  {
    key: 'queryTimeoutMs',
    label: 'Query timeout (ms)',
    kind: 'integer',
    required: false,
    min: 1,
    max: MAX_TIMEOUT_MS,
    help: '10000 when not stated.',
  },
  {
    key: 'statementTimeoutMs',
    label: 'Statement timeout (ms)',
    kind: 'integer',
    required: false,
    min: 1,
    max: MAX_TIMEOUT_MS,
    help: '10000 when not stated.',
  },
];

function toTyped(record: Readonly<Record<string, unknown>>): PostgresManifestConfiguration {
  const has = (key: string): boolean => record[key] !== undefined;
  return {
    systemType: validatedString(record, 'systemType'),
    host: validatedString(record, 'host'),
    port: validatedNumber(record, 'port'),
    database: validatedString(record, 'database'),
    user: validatedString(record, 'user'),
    passwordSecretRef: validatedString(record, 'passwordSecretRef'),
    allowedTables: validatedStringList(record, 'allowedTables'),
    ...(has('displayLabel') ? { displayLabel: validatedString(record, 'displayLabel') } : {}),
    ...(has('ssl') ? { ssl: validatedBoolean(record, 'ssl') } : {}),
    ...(has('maxRows') ? { maxRows: validatedNumber(record, 'maxRows') } : {}),
    ...(has('maxConnections') ? { maxConnections: validatedNumber(record, 'maxConnections') } : {}),
    ...(has('connectionTimeoutMs')
      ? { connectionTimeoutMs: validatedNumber(record, 'connectionTimeoutMs') }
      : {}),
    ...(has('queryTimeoutMs') ? { queryTimeoutMs: validatedNumber(record, 'queryTimeoutMs') } : {}),
    ...(has('statementTimeoutMs')
      ? { statementTimeoutMs: validatedNumber(record, 'statementTimeoutMs') }
      : {}),
  };
}

export const postgresConfigurationContract: ConnectorConfigurationContract<PostgresManifestConfiguration> =
  {
    fields: POSTGRES_CONFIGURATION_FIELDS,
    parse(
      configuration: Readonly<Record<string, unknown>>
    ): ConnectorConfigurationParseResult<PostgresManifestConfiguration> {
      const result = parseConnectorConfiguration(POSTGRES_CONFIGURATION_FIELDS, configuration);
      if (!result.ok) return result;
      return { ok: true, value: toTyped(result.value) };
    },
  };

/** Thrown by postgresConfigFromManifestRecord for an entry that does not parse. */
export class PostgresConfigurationError extends Error {
  readonly connectorId: string;
  readonly issues: readonly ConnectorConfigurationIssue[];

  constructor(connectorId: string, issues: readonly ConnectorConfigurationIssue[]) {
    super(
      `connector '${connectorId}' (postgres) configuration is invalid: ` +
        issues.map(i => `${i.path}: ${i.message}`).join('; ')
    );
    this.name = 'PostgresConfigurationError';
    this.connectorId = connectorId;
    this.issues = issues;
  }
}

/**
 * Turn a manifest entry plus the secret the composition root resolved for
 * it into the config buildPostgresConnector() takes.
 *
 * @throws PostgresConfigurationError when the entry's configuration does
 *   not satisfy the contract. The message lists the issues and never
 *   contains the password.
 */
export function postgresConfigFromManifestRecord(
  record: {
    readonly connectorId: NonEmpty;
    readonly dataClass: DataClass;
    readonly configuration: Readonly<Record<string, unknown>>;
  },
  envelope: {
    readonly password: string;
    readonly payloadsRoot: string;
  }
): PostgresConnectorFactoryConfig {
  const parsed = postgresConfigurationContract.parse(record.configuration);
  if (!parsed.ok) throw new PostgresConfigurationError(record.connectorId, parsed.issues);
  const c = parsed.value;
  return {
    systemType: c.systemType,
    dataClass: record.dataClass,
    host: c.host,
    port: c.port,
    database: c.database,
    user: c.user,
    password: envelope.password,
    allowedTables: c.allowedTables,
    payloadsRoot: envelope.payloadsRoot,
    ...(c.displayLabel !== undefined ? { displayLabel: c.displayLabel } : {}),
    ...(c.ssl !== undefined ? { ssl: c.ssl } : {}),
    ...(c.maxRows !== undefined ? { maxRows: c.maxRows } : {}),
    ...(c.maxConnections !== undefined ? { maxConnections: c.maxConnections } : {}),
    ...(c.connectionTimeoutMs !== undefined ? { connectionTimeoutMs: c.connectionTimeoutMs } : {}),
    ...(c.queryTimeoutMs !== undefined ? { queryTimeoutMs: c.queryTimeoutMs } : {}),
    ...(c.statementTimeoutMs !== undefined ? { statementTimeoutMs: c.statementTimeoutMs } : {}),
  };
}
