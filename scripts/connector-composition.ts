/**
 * Connector composition — builds the target-system connector instances and
 * the admin diagnostic handlers from connector manifest records.
 *
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §2 (Laws 1, 3, 4), §4.3, §4.4.
 *
 * Composition-boundary code: it is the one place where the connector
 * packages, the SecretSource and the admin route ports are all in scope.
 * It lives beside scripts/nexus-main.ts (which calls it) rather than
 * inside it so that the setup-state rules can be unit-tested.
 *
 * Law 3 — nothing here throws for operator-fixable input. A record whose
 * configuration does not parse, or whose secret does not resolve, yields a
 * `needs_setup` status and no instance. An unbuilt connector is never
 * registered, so Gate 06 denies actions aimed at its system
 * (`connector_not_registered`). There is no fallback credential.
 */
import type {
  ConnectorConfigurationIssue,
  ConnectorFactory,
  ConnectorSetupReasonCode,
  ConnectorSetupStatus,
  DataClass,
  NonEmpty,
  SecretSource,
} from '@nexus/contracts';
import type {
  ConnectorProbeHandler,
  ConnectorProbeResult,
  ConnectorTestResult,
  ConnectorTypeDescriptor,
} from '@nexus/api';
import {
  buildPostgresConnector,
  postgresConfigFromManifestRecord,
  postgresConfigurationContract,
  type PostgresConnector,
  type PostgresConnectorFactoryConfig,
} from '@nexus/connector-postgres';
import {
  buildMailpitConnector,
  mailpitConfigFromManifestRecord,
  mailpitConfigurationContract,
  type MailpitConnector,
  type MailpitConnectorFactoryConfig,
} from '@nexus/connector-mailpit';

// ── Shapes ──────────────────────────────────────────────────────────────────

/** The fields of a connector manifest record this module reads. */
export interface ConnectorRecord {
  readonly connectorId: NonEmpty;
  readonly connectorType: NonEmpty;
  readonly allowedSystems: readonly string[];
  readonly dataClass: DataClass;
  readonly configuration: Readonly<Record<string, unknown>>;
}

export interface ConnectorInstances<TConnector> {
  /** Built connectors, in manifest order. */
  readonly connectors: readonly TConnector[];
  /** The same instances keyed by connectorId (Law 5). */
  readonly byConnectorId: ReadonlyMap<string, TConnector>;
  /** One status per record of this connector type, in manifest order. */
  readonly statuses: readonly ConnectorSetupStatus[];
}

export type CompositionLogLevel = 'info' | 'warn';
export type CompositionLog = (line: string, level: CompositionLogLevel) => void;

/** What the admin diagnostics need from a postgres connector instance. */
export type PostgresDiagnosticTarget = Pick<
  PostgresConnector,
  'probe' | 'testConnection' | 'close'
>;

/** What the admin diagnostics need from a mailpit connector instance. */
export type MailpitDiagnosticTarget = Pick<MailpitConnector, 'probe' | 'testConnection'>;

const STUB = 'stub';
const POSTGRES = 'postgres';
const MAILPIT = 'mailpit';

// ── Setup-state helpers ─────────────────────────────────────────────────────

interface NotBuildable {
  readonly reasonCode: ConnectorSetupReasonCode;
  readonly reason: string;
  readonly issues?: readonly ConnectorConfigurationIssue[];
}

type Buildable<TConfig> =
  | { readonly ok: true; readonly config: TConfig }
  | ({ readonly ok: false } & NotBuildable);

function ready(record: ConnectorRecord): ConnectorSetupStatus {
  return {
    connectorId: record.connectorId,
    connectorType: record.connectorType,
    state: 'ready',
    reasonCode: null,
    reason: null,
  };
}

function needsSetup(record: ConnectorRecord, why: NotBuildable): ConnectorSetupStatus {
  return {
    connectorId: record.connectorId,
    connectorType: record.connectorType,
    state: 'needs_setup',
    reasonCode: why.reasonCode,
    reason: why.reason,
    ...(why.issues !== undefined ? { issues: why.issues } : {}),
  };
}

function invalidConfiguration(issues: readonly ConnectorConfigurationIssue[]): NotBuildable {
  return {
    reasonCode: 'configuration_invalid',
    reason: 'configuration is invalid: ' + issues.map(i => `${i.path}: ${i.message}`).join('; '),
    issues,
  };
}

function logNeedsSetup(log: CompositionLog, record: ConnectorRecord, why: NotBuildable): void {
  log(
    `[bootstrap] connector '${record.connectorId}' needs setup (${why.reasonCode}): ${why.reason}`,
    'warn'
  );
}

// ── Postgres ────────────────────────────────────────────────────────────────

/**
 * Parse the record through the factory contract, then resolve its password
 * reference. The secret is asked for only when the configuration is valid.
 */
async function resolvePostgresConfig(
  record: ConnectorRecord,
  deps: { readonly secretSource: SecretSource; readonly payloadsRoot: string }
): Promise<Buildable<PostgresConnectorFactoryConfig>> {
  const parsed = postgresConfigurationContract.parse(record.configuration);
  if (!parsed.ok) return { ok: false, ...invalidConfiguration(parsed.issues) };

  const ref = parsed.value.passwordSecretRef;
  let password: string | null;
  try {
    password = await deps.secretSource.resolve(ref);
  } catch (err: unknown) {
    return {
      ok: false,
      reasonCode: 'secret_source_error',
      reason:
        `the secret backend raised while resolving '${ref}': ` +
        (err instanceof Error ? err.message : 'unknown error'),
    };
  }
  if (password === null || password.length === 0) {
    return {
      ok: false,
      reasonCode: 'secret_unresolved',
      reason:
        `secret '${ref}' is not set. Set the password for this connector in the ` +
        'admin dashboard (Connectors & Target Systems), then restart.',
    };
  }
  return {
    ok: true,
    config: postgresConfigFromManifestRecord(record, {
      password,
      payloadsRoot: deps.payloadsRoot,
    }),
  };
}

export async function buildPostgresConnectors<TConnector>(
  records: readonly ConnectorRecord[],
  deps: {
    readonly secretSource: SecretSource;
    readonly payloadsRoot: string;
    readonly build: (config: PostgresConnectorFactoryConfig) => TConnector;
    readonly log: CompositionLog;
  }
): Promise<ConnectorInstances<TConnector>> {
  const connectors: TConnector[] = [];
  const byConnectorId = new Map<string, TConnector>();
  const statuses: ConnectorSetupStatus[] = [];
  for (const record of records) {
    if (record.connectorType !== POSTGRES) continue;
    const resolved = await resolvePostgresConfig(record, deps);
    if (!resolved.ok) {
      statuses.push(needsSetup(record, resolved));
      logNeedsSetup(deps.log, record, resolved);
      continue;
    }
    const connector = deps.build(resolved.config);
    connectors.push(connector);
    byConnectorId.set(record.connectorId, connector);
    statuses.push(ready(record));
    deps.log(
      `[bootstrap] postgres connector '${record.connectorId}' constructed for system '${resolved.config.systemType}'`,
      'info'
    );
  }
  return { connectors, byConnectorId, statuses };
}

// ── Mailpit ─────────────────────────────────────────────────────────────────

function resolveMailpitConfig(
  record: ConnectorRecord,
  deps: { readonly payloadsRoot: string }
): Buildable<MailpitConnectorFactoryConfig> {
  const parsed = mailpitConfigurationContract.parse(record.configuration);
  if (!parsed.ok) return { ok: false, ...invalidConfiguration(parsed.issues) };
  return {
    ok: true,
    config: mailpitConfigFromManifestRecord(record, { payloadsRoot: deps.payloadsRoot }),
  };
}

export function buildMailpitConnectors<TConnector>(
  records: readonly ConnectorRecord[],
  deps: {
    readonly payloadsRoot: string;
    readonly build: (config: MailpitConnectorFactoryConfig) => TConnector;
    readonly log: CompositionLog;
  }
): ConnectorInstances<TConnector> {
  const connectors: TConnector[] = [];
  const byConnectorId = new Map<string, TConnector>();
  const statuses: ConnectorSetupStatus[] = [];
  for (const record of records) {
    if (record.connectorType !== MAILPIT) continue;
    const resolved = resolveMailpitConfig(record, deps);
    if (!resolved.ok) {
      statuses.push(needsSetup(record, resolved));
      logNeedsSetup(deps.log, record, resolved);
      continue;
    }
    const connector = deps.build(resolved.config);
    connectors.push(connector);
    byConnectorId.set(record.connectorId, connector);
    statuses.push(ready(record));
    deps.log(
      `[bootstrap] mailpit connector '${record.connectorId}' constructed for system '${resolved.config.systemType}'`,
      'info'
    );
  }
  return { connectors, byConnectorId, statuses };
}

// ── Admin dashboard projections (Laws 1 and 5) ──────────────────────────────

/**
 * Every registered connector type with the configuration fields its factory
 * publishes. The dashboard generates its add / edit form from this list, so
 * a field added to a factory's contract appears in the form with no
 * dashboard change. A type with no contract takes no configuration.
 */
export function describeConnectorTypes(
  factories: readonly ConnectorFactory[]
): ConnectorTypeDescriptor[] {
  return factories.map(factory => ({
    connectorType: factory.connectorType,
    fields: factory.configuration?.fields ?? [],
  }));
}

/**
 * Capabilities each built connector instance reports, keyed by connectorId.
 * A connector that needs setup has no instance and so no entry. The stub
 * takes no configuration, so every stub record shares the one stub
 * implementation's capabilities.
 */
export function connectorCapabilitiesById(input: {
  readonly records: readonly ConnectorRecord[];
  readonly stubCapabilities: readonly string[];
  readonly built: ReadonlyArray<ReadonlyMap<string, { supportedCapabilities(): string[] }>>;
}): Map<string, readonly string[]> {
  const capabilities = new Map<string, readonly string[]>();
  for (const record of input.records) {
    if (record.connectorType === STUB) {
      capabilities.set(record.connectorId, input.stubCapabilities);
      continue;
    }
    for (const instances of input.built) {
      const instance = instances.get(record.connectorId);
      if (instance !== undefined) {
        capabilities.set(record.connectorId, instance.supportedCapabilities());
      }
    }
  }
  return capabilities;
}

// ── Admin diagnostics (Law 4) ───────────────────────────────────────────────

type ProbeRecord = Parameters<ConnectorProbeHandler['probe']>[0];
type TestRecord = Parameters<ConnectorProbeHandler['testConnection']>[0];

function asConnectorRecord(record: ProbeRecord): ConnectorRecord {
  return {
    connectorId: record.connectorId,
    connectorType: record.connectorType,
    allowedSystems: record.allowedSystems,
    dataClass: record.dataClass,
    configuration: record.configuration,
  };
}

function notBuildableDetail(why: NotBuildable): Readonly<Record<string, unknown>> {
  return {
    reasonCode: why.reasonCode,
    reason: why.reason,
    ...(why.issues !== undefined ? { issues: why.issues } : {}),
  };
}

function unhealthyProbe(record: ProbeRecord, why: NotBuildable): ConnectorProbeResult {
  return {
    probedAt: new Date().toISOString(),
    connectorId: record.connectorId,
    connectorType: record.connectorType,
    healthy: false,
    detail: notBuildableDetail(why),
  };
}

function failedTest(record: TestRecord, why: NotBuildable): ConnectorTestResult {
  return {
    probedAt: new Date().toISOString(),
    connectorId: record.connectorId,
    connectorType: record.connectorType,
    ok: false,
    runId: record.runId,
    detail: notBuildableDetail(why),
    error: why.reason,
  };
}

/**
 * One handler per connector type that can be reached. Each call builds a
 * short-lived connector from the **saved manifest entry** (the route reads
 * it from disk) and the currently resolvable secret, so a connector can be
 * diagnosed before the restart that makes it live. Diagnostics never enter
 * the Gate 01–07 chain; the routes that call these emit `admin_probe` /
 * `admin_test_connection` audit events.
 */
export function buildConnectorProbeHandlers(deps: {
  readonly secretSource: SecretSource;
  /** Payload root handed to the short-lived connectors; diagnostics write nothing there. */
  readonly payloadsRoot: string;
  readonly buildPostgres?: (config: PostgresConnectorFactoryConfig) => PostgresDiagnosticTarget;
  readonly buildMailpit?: (config: MailpitConnectorFactoryConfig) => MailpitDiagnosticTarget;
}): Map<string, ConnectorProbeHandler> {
  const buildPostgres = deps.buildPostgres ?? buildPostgresConnector;
  const buildMailpit = deps.buildMailpit ?? buildMailpitConnector;
  const handlers = new Map<string, ConnectorProbeHandler>();

  handlers.set(POSTGRES, {
    probe: async record => {
      const resolved = await resolvePostgresConfig(asConnectorRecord(record), deps);
      if (!resolved.ok) return unhealthyProbe(record, resolved);
      const target = buildPostgres(resolved.config);
      try {
        const result = await target.probe();
        return {
          probedAt: new Date().toISOString(),
          connectorId: record.connectorId,
          connectorType: record.connectorType,
          healthy: result.healthy,
          detail: {
            latencyMs: result.latencyMs,
            ...(result.error !== undefined ? { error: result.error } : {}),
          },
        };
      } finally {
        await target.close();
      }
    },
    testConnection: async record => {
      const resolved = await resolvePostgresConfig(asConnectorRecord(record), deps);
      if (!resolved.ok) return failedTest(record, resolved);
      const target = buildPostgres(resolved.config);
      try {
        const result = await target.testConnection();
        return {
          probedAt: new Date().toISOString(),
          connectorId: record.connectorId,
          connectorType: record.connectorType,
          ok: result.ok,
          runId: record.runId,
          detail: {
            durationMs: result.durationMs,
            tables: result.tables,
            missingTables: result.missingTables,
          },
          ...(result.error !== undefined ? { error: result.error } : {}),
        };
      } finally {
        await target.close();
      }
    },
  });

  handlers.set(MAILPIT, {
    probe: async record => {
      const resolved = resolveMailpitConfig(asConnectorRecord(record), deps);
      if (!resolved.ok) return unhealthyProbe(record, resolved);
      const result = await buildMailpit(resolved.config).probe();
      return {
        probedAt: new Date().toISOString(),
        connectorId: record.connectorId,
        connectorType: record.connectorType,
        healthy: result.healthy,
        detail: { smtp: result.smtp, api: result.api },
      };
    },
    testConnection: async record => {
      const resolved = resolveMailpitConfig(asConnectorRecord(record), deps);
      if (!resolved.ok) return failedTest(record, resolved);
      const result = await buildMailpit(resolved.config).testConnection({ runId: record.runId });
      return {
        probedAt: new Date().toISOString(),
        connectorId: record.connectorId,
        connectorType: record.connectorType,
        ok: result.ok,
        runId: result.runId,
        detail: {
          sent: result.sent,
          retrieved: result.retrieved,
          durationMs: result.durationMs,
        },
        ...(result.error !== undefined ? { error: result.error } : {}),
      };
    },
  });

  return handlers;
}

/**
 * Registers the stub and every built target connector, group by group, in
 * one registry. The CLI path and the serve path's per-action NXS context
 * both build their registry here, so a connector type wired into one is
 * wired into the other (the serve path had left Mailpit out).
 */
export function registerTargetConnectors<
  TConnector,
  TRegistry extends { register(c: TConnector): void },
>(
  registry: TRegistry,
  stub: TConnector,
  ...groups: ReadonlyArray<readonly TConnector[]>
): TRegistry {
  registry.register(stub);
  for (const group of groups) for (const connector of group) registry.register(connector);
  return registry;
}
