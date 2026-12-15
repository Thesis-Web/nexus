/**
 * Connector composition — unit tests
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §2 Law 3 + Law 4, §4.3, §4.4.
 *
 * Law 3: a missing or unresolvable operational secret, or a configuration
 * that does not parse, is a setup state. Construction never throws for it;
 * the connector is simply not built, and so is never registered.
 */
import { describe, it, expect } from 'vitest';
import type { DataClass, NonEmpty, SecretSource } from '@nexus/contracts';
import type {
  PostgresConnectorFactoryConfig,
  PostgresProbeResult,
  PostgresTestConnectionResult,
} from '@nexus/connector-postgres';
import type { MailpitConnectorFactoryConfig } from '@nexus/connector-mailpit';
import {
  buildConnectorProbeHandlers,
  buildMailpitConnectors,
  buildPostgresConnectors,
  connectorCapabilitiesById,
  describeConnectorTypes,
  type ConnectorRecord,
  type MailpitDiagnosticTarget,
  type PostgresDiagnosticTarget,
  registerTargetConnectors,
} from './connector-composition.js';

const PASSWORD = 'pg-password-value-that-must-never-appear';

function secretSourceWith(secrets: Readonly<Record<string, string>>): SecretSource {
  return {
    canResolve: async ref => ref in secrets,
    resolve: async ref => secrets[ref] ?? null,
  };
}

const throwingSecretSource: SecretSource = {
  canResolve: async () => {
    throw new Error('vault key unreadable');
  },
  resolve: async () => {
    throw new Error('vault key unreadable');
  },
};

function postgresRecord(
  overrides: Record<string, unknown> = {},
  id = 'postgres-warehouse'
): ConnectorRecord {
  return {
    connectorId: id as NonEmpty,
    connectorType: 'postgres' as NonEmpty,
    allowedSystems: ['warehouse'],
    dataClass: 'internal' as DataClass,
    configuration: {
      systemType: 'warehouse',
      host: '127.0.0.1',
      port: 5434,
      database: 'nexus_warehouse',
      user: 'nexus_dev',
      passwordSecretRef: 'file:POSTGRES_WAREHOUSE_PASSWORD',
      allowedTables: ['inventory'],
      ...overrides,
    },
  };
}

function mailpitRecord(configuration: Record<string, unknown>): ConnectorRecord {
  return {
    connectorId: 'mailpit-local' as NonEmpty,
    connectorType: 'mailpit' as NonEmpty,
    allowedSystems: ['mailpit-local'],
    dataClass: 'internal' as DataClass,
    configuration,
  };
}

const stubRecord: ConnectorRecord = {
  connectorId: 'stub' as NonEmpty,
  connectorType: 'stub' as NonEmpty,
  allowedSystems: ['stub'],
  dataClass: 'public' as DataClass,
  configuration: {},
};

interface FakeConnector {
  readonly builtFrom: PostgresConnectorFactoryConfig;
}

describe('buildPostgresConnectors — Law 3', () => {
  const baseDeps = {
    payloadsRoot: '/var/nexus/payloads',
    build: (config: PostgresConnectorFactoryConfig): FakeConnector => ({ builtFrom: config }),
    log: (): void => {},
  };

  it('builds a ready connector when the configuration parses and the secret resolves', async () => {
    const result = await buildPostgresConnectors([stubRecord, postgresRecord()], {
      ...baseDeps,
      secretSource: secretSourceWith({ 'file:POSTGRES_WAREHOUSE_PASSWORD': PASSWORD }),
    });
    expect(result.statuses).toEqual([
      {
        connectorId: 'postgres-warehouse',
        connectorType: 'postgres',
        state: 'ready',
        reasonCode: null,
        reason: null,
      },
    ]);
    expect(result.connectors).toHaveLength(1);
    expect(result.connectors[0]!.builtFrom).toMatchObject({
      systemType: 'warehouse',
      password: PASSWORD,
      payloadsRoot: '/var/nexus/payloads',
      dataClass: 'internal',
    });
    expect(result.byConnectorId.get('postgres-warehouse')).toBe(result.connectors[0]);
  });

  it('does not throw and builds nothing when the secret is not set', async () => {
    const result = await buildPostgresConnectors([postgresRecord()], {
      ...baseDeps,
      secretSource: secretSourceWith({}),
    });
    expect(result.connectors).toEqual([]);
    expect(result.byConnectorId.size).toBe(0);
    expect(result.statuses).toHaveLength(1);
    expect(result.statuses[0]).toMatchObject({
      connectorId: 'postgres-warehouse',
      state: 'needs_setup',
      reasonCode: 'secret_unresolved',
    });
    expect(result.statuses[0]!.reason).toContain('file:POSTGRES_WAREHOUSE_PASSWORD');
  });

  it('treats an empty secret as not set — there is no fallback credential', async () => {
    const result = await buildPostgresConnectors([postgresRecord()], {
      ...baseDeps,
      secretSource: secretSourceWith({ 'file:POSTGRES_WAREHOUSE_PASSWORD': '' }),
    });
    expect(result.connectors).toEqual([]);
    expect(result.statuses[0]).toMatchObject({ reasonCode: 'secret_unresolved' });
  });

  it('reports secret_source_error when the secret backend raises', async () => {
    const result = await buildPostgresConnectors([postgresRecord()], {
      ...baseDeps,
      secretSource: throwingSecretSource,
    });
    expect(result.connectors).toEqual([]);
    expect(result.statuses[0]).toMatchObject({
      state: 'needs_setup',
      reasonCode: 'secret_source_error',
    });
    expect(result.statuses[0]!.reason).toContain('vault key unreadable');
  });

  it('reports configuration_invalid with the issues and never asks for the secret', async () => {
    let asked = 0;
    const counting: SecretSource = {
      canResolve: async () => true,
      resolve: async () => {
        asked++;
        return PASSWORD;
      },
    };
    const result = await buildPostgresConnectors([postgresRecord({ port: 0, allowedTables: [] })], {
      ...baseDeps,
      secretSource: counting,
    });
    expect(result.connectors).toEqual([]);
    expect(result.statuses[0]).toMatchObject({
      state: 'needs_setup',
      reasonCode: 'configuration_invalid',
      issues: [
        { path: 'port', message: 'must be >= 1' },
        { path: 'allowedTables', message: 'must list at least one value' },
      ],
    });
    expect(asked).toBe(0);
  });

  it('one connector needing setup does not stop another from being built', async () => {
    const result = await buildPostgresConnectors(
      [
        postgresRecord({ passwordSecretRef: 'file:NOT_SET' }, 'postgres-a'),
        postgresRecord({ systemType: 'b' }, 'postgres-b'),
      ],
      {
        ...baseDeps,
        secretSource: secretSourceWith({ 'file:POSTGRES_WAREHOUSE_PASSWORD': PASSWORD }),
      }
    );
    expect(result.statuses.map(s => [s.connectorId, s.state])).toEqual([
      ['postgres-a', 'needs_setup'],
      ['postgres-b', 'ready'],
    ]);
    expect(result.connectors).toHaveLength(1);
  });

  it('logs one line per connector, and never the secret value', async () => {
    const lines: string[] = [];
    await buildPostgresConnectors(
      [postgresRecord(), postgresRecord({ passwordSecretRef: 'file:NOT_SET' }, 'postgres-b')],
      {
        ...baseDeps,
        log: line => lines.push(line),
        secretSource: secretSourceWith({ 'file:POSTGRES_WAREHOUSE_PASSWORD': PASSWORD }),
      }
    );
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("postgres connector 'postgres-warehouse' constructed");
    expect(lines[1]).toContain("connector 'postgres-b' needs setup");
    expect(lines.join('\n')).not.toContain(PASSWORD);
  });
});

describe('buildMailpitConnectors — Law 3', () => {
  const deps = {
    payloadsRoot: '/var/nexus/payloads',
    build: (
      config: MailpitConnectorFactoryConfig
    ): { builtFrom: MailpitConnectorFactoryConfig } => ({
      builtFrom: config,
    }),
    log: (): void => {},
  };

  it('builds a ready connector from a valid entry', () => {
    const result = buildMailpitConnectors(
      [stubRecord, mailpitRecord({ systemType: 'mailpit-local' })],
      deps
    );
    expect(result.statuses).toEqual([
      {
        connectorId: 'mailpit-local',
        connectorType: 'mailpit',
        state: 'ready',
        reasonCode: null,
        reason: null,
      },
    ]);
    expect(result.connectors[0]!.builtFrom.smtpPort).toBe(1025);
  });

  it('does not throw for an invalid entry; reports configuration_invalid', () => {
    const result = buildMailpitConnectors([mailpitRecord({ tlsMode: 'ssl3' })], deps);
    expect(result.connectors).toEqual([]);
    expect(result.statuses[0]).toMatchObject({
      state: 'needs_setup',
      reasonCode: 'configuration_invalid',
      issues: [
        { path: 'systemType', message: 'required' },
        { path: 'tlsMode', message: 'must be one of: none, starttls, tls' },
      ],
    });
  });
});

describe('buildConnectorProbeHandlers — Law 4', () => {
  interface Built {
    closed: number;
    config: PostgresConnectorFactoryConfig | null;
  }

  function handlersWith(opts: {
    secrets?: Readonly<Record<string, string>>;
    probe?: PostgresProbeResult;
    test?: PostgresTestConnectionResult;
  }): { handlers: ReturnType<typeof buildConnectorProbeHandlers>; built: Built } {
    const built: Built = { closed: 0, config: null };
    const handlers = buildConnectorProbeHandlers({
      secretSource: secretSourceWith(
        opts.secrets ?? { 'file:POSTGRES_WAREHOUSE_PASSWORD': PASSWORD }
      ),
      payloadsRoot: '/var/nexus/admin-probes',
      buildPostgres: (config): PostgresDiagnosticTarget => {
        built.config = config;
        return {
          probe: async () => opts.probe ?? { healthy: true, latencyMs: 3 },
          testConnection: async () =>
            opts.test ?? {
              ok: true,
              durationMs: 7,
              tables: [{ table: 'inventory', present: true }],
              missingTables: [],
            },
          close: async () => {
            built.closed++;
          },
        };
      },
      buildMailpit: (): MailpitDiagnosticTarget => ({
        probe: async () => ({
          smtp: { reachable: true, latencyMs: 1 },
          api: { reachable: true, latencyMs: 2 },
          healthy: true,
        }),
        testConnection: async ({ runId }) => ({
          ok: true,
          runId,
          sent: { from: 'a@x.test', to: 'b@x.test', subject: 's', messageId: 'm', smtpCode: '250' },
          retrieved: null,
          durationMs: 5,
        }),
      }),
    });
    return { handlers, built };
  }

  const pgProbeRecord = (overrides: Record<string, unknown> = {}) => {
    const r = postgresRecord(overrides);
    return {
      connectorId: r.connectorId as string,
      connectorType: r.connectorType as string,
      allowedSystems: r.allowedSystems,
      dataClass: r.dataClass as string,
      configuration: r.configuration,
    };
  };

  it('registers a handler for postgres and for mailpit, and none for stub', () => {
    const { handlers } = handlersWith({});
    expect([...handlers.keys()].sort()).toEqual(['mailpit', 'postgres']);
  });

  it('postgres probe: builds from the saved entry and the resolved secret, then closes the pool', async () => {
    const { handlers, built } = handlersWith({});
    const result = await handlers.get('postgres')!.probe(pgProbeRecord());
    expect(result).toMatchObject({
      connectorId: 'postgres-warehouse',
      connectorType: 'postgres',
      healthy: true,
      detail: { latencyMs: 3 },
    });
    expect(built.config?.password).toBe(PASSWORD);
    expect(built.closed).toBe(1);
    expect(JSON.stringify(result)).not.toContain(PASSWORD);
  });

  it('postgres probe: reports unhealthy, without building, when the secret is not set', async () => {
    const { handlers, built } = handlersWith({ secrets: {} });
    const result = await handlers.get('postgres')!.probe(pgProbeRecord());
    expect(result.healthy).toBe(false);
    expect(result.detail).toMatchObject({ reasonCode: 'secret_unresolved' });
    expect(built.config).toBeNull();
  });

  it('postgres probe: reports unhealthy with the issues when the entry does not parse', async () => {
    const { handlers, built } = handlersWith({});
    const result = await handlers.get('postgres')!.probe(pgProbeRecord({ port: 0 }));
    expect(result.healthy).toBe(false);
    expect(result.detail).toMatchObject({
      reasonCode: 'configuration_invalid',
      issues: [{ path: 'port', message: 'must be >= 1' }],
    });
    expect(built.config).toBeNull();
  });

  it('postgres test-connection: carries the table report and the run id, and closes the pool', async () => {
    const { handlers, built } = handlersWith({
      test: {
        ok: false,
        durationMs: 9,
        tables: [{ table: 'inventory', present: false }],
        missingTables: ['inventory'],
      },
    });
    const result = await handlers
      .get('postgres')!
      .testConnection({ ...pgProbeRecord(), runId: 'probe-run-1' });
    expect(result).toMatchObject({
      connectorId: 'postgres-warehouse',
      ok: false,
      runId: 'probe-run-1',
      detail: { durationMs: 9, missingTables: ['inventory'] },
    });
    expect(built.closed).toBe(1);
  });

  it('postgres test-connection: closes the pool even when the diagnostic rejects', async () => {
    const built = { closed: 0 };
    const handlers = buildConnectorProbeHandlers({
      secretSource: secretSourceWith({ 'file:POSTGRES_WAREHOUSE_PASSWORD': PASSWORD }),
      payloadsRoot: '/var/nexus/admin-probes',
      buildPostgres: (): PostgresDiagnosticTarget => ({
        probe: async () => ({ healthy: true, latencyMs: 1 }),
        testConnection: async () => {
          throw new Error('unexpected');
        },
        close: async () => {
          built.closed++;
        },
      }),
    });
    await expect(
      handlers.get('postgres')!.testConnection({ ...pgProbeRecord(), runId: 'r' })
    ).rejects.toThrow('unexpected');
    expect(built.closed).toBe(1);
  });

  it('mailpit probe: reports unhealthy with the issues when the entry does not parse', async () => {
    const { handlers } = handlersWith({});
    const result = await handlers.get('mailpit')!.probe({
      connectorId: 'mailpit-local',
      connectorType: 'mailpit',
      allowedSystems: ['mailpit-local'],
      dataClass: 'internal',
      configuration: { tlsMode: 'ssl3' },
    });
    expect(result.healthy).toBe(false);
    expect(result.detail).toMatchObject({ reasonCode: 'configuration_invalid' });
  });

  it('mailpit probe and test-connection: pass the connector result through', async () => {
    const { handlers } = handlersWith({});
    const record = {
      connectorId: 'mailpit-local',
      connectorType: 'mailpit',
      allowedSystems: ['mailpit-local'],
      dataClass: 'internal',
      configuration: { systemType: 'mailpit-local' },
    };
    const probe = await handlers.get('mailpit')!.probe(record);
    expect(probe).toMatchObject({ healthy: true, detail: { smtp: { reachable: true } } });
    const test = await handlers.get('mailpit')!.testConnection({ ...record, runId: 'r-9' });
    expect(test).toMatchObject({ ok: true, runId: 'r-9', detail: { durationMs: 5 } });
  });
});

describe('describeConnectorTypes — Law 1', () => {
  it('lists every registered factory with the fields its contract publishes', () => {
    const fields = [
      {
        key: 'host' as NonEmpty,
        label: 'Host' as NonEmpty,
        kind: 'string' as const,
        required: true,
      },
    ];
    const described = describeConnectorTypes([
      { connectorType: 'stub' as NonEmpty, create: () => ({}) },
      {
        connectorType: 'postgres' as NonEmpty,
        create: () => ({}),
        configuration: { fields, parse: () => ({ ok: true as const, value: {} }) },
      },
    ]);
    expect(described).toEqual([
      { connectorType: 'stub', fields: [] },
      { connectorType: 'postgres', fields },
    ]);
  });
});

describe('connectorCapabilitiesById — Law 5', () => {
  it('keys built instances by connectorId and leaves unbuilt connectors out', () => {
    const map = connectorCapabilitiesById({
      records: [stubRecord, postgresRecord({}, 'postgres-a'), postgresRecord({}, 'postgres-b')],
      stubCapabilities: ['read:record:single'],
      built: [
        new Map([['postgres-a', { supportedCapabilities: () => ['search:data'] }]]),
        new Map<string, { supportedCapabilities(): string[] }>(),
      ],
    });
    expect([...map.entries()]).toEqual([
      ['stub', ['read:record:single']],
      ['postgres-a', ['search:data']],
    ]);
  });
});

describe('registerTargetConnectors — every built connector reaches the NXS registry', () => {
  // The serve path's per-action NXS context registered the stub and the
  // Postgres connectors but not the Mailpit ones, so a governed mail send
  // could never find its connector at Gate 06, while the CLI path had them
  // all. Both paths now register through this one function.
  it('registers the stub and every connector of every group, once each, in order', () => {
    const registered: string[] = [];
    const registry = { register: (c: { id: string }) => void registered.push(c.id) };
    const out = registerTargetConnectors(
      registry,
      { id: 'stub' },
      [{ id: 'pg-sales' }, { id: 'pg-warehouse' }],
      [{ id: 'mailpit-local' }]
    );
    expect(out).toBe(registry);
    expect(registered).toEqual(['stub', 'pg-sales', 'pg-warehouse', 'mailpit-local']);
  });

  it('an empty group registers nothing for it', () => {
    const registered: string[] = [];
    registerTargetConnectors(
      { register: (c: { id: string }) => void registered.push(c.id) },
      { id: 'stub' },
      []
    );
    expect(registered).toEqual(['stub']);
  });
});
