/**
 * admin-connector-postgres-install.integration.test.ts
 *
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §7 — a Postgres connector is
 * installed, diagnosed and removed THROUGH THE ADMIN DASHBOARD HTTP API,
 * against a real Postgres, with the production probe handlers and entry
 * validator (see support/admin-connector-app.ts).
 *
 * Requires the lab warehouse database (nexus-lab-test-bed, `pnpm lab:up`):
 * 127.0.0.1:5434, database nexus_warehouse, user nexus_dev. Gated the same
 * way as packages/connectors/postgres/postgres.connector.integration.test.ts:
 * runs only when NEXUS_INTEGRATION_PG=1, and uses the same overrides.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { SecretSource } from '../../packages/contracts/src/index.js';
import {
  adminHeaders,
  startAdminConnectorApp,
  type AdminConnectorApp,
} from './support/admin-connector-app.js';

const enabled = process.env['NEXUS_INTEGRATION_PG'] === '1';

const WH = {
  host: process.env['NEXUS_INTEGRATION_PG_WH_HOST'] ?? '127.0.0.1',
  port: Number(process.env['NEXUS_INTEGRATION_PG_WH_PORT'] ?? '5434'),
  user: process.env['NEXUS_INTEGRATION_PG_WH_USER'] ?? 'nexus_dev',
  password: process.env['NEXUS_INTEGRATION_PG_WH_PASSWORD'] ?? 'nexus_dev_local_only',
  database: process.env['NEXUS_INTEGRATION_PG_WH_DB'] ?? 'nexus_warehouse',
};

const SECRET_REF = 'file:POSTGRES_WAREHOUSE_PASSWORD';
const WRONG_SECRET_REF = 'file:POSTGRES_WAREHOUSE_WRONG_PASSWORD';

/** A secret store holding the lab password, and a wrong one. */
const labSecrets: SecretSource = {
  canResolve: async ref => ref === SECRET_REF || ref === WRONG_SECRET_REF,
  resolve: async ref =>
    ref === SECRET_REF ? WH.password : ref === WRONG_SECRET_REF ? 'not-the-password' : null,
};

interface ProbeBody {
  ok: boolean;
  data: { healthy: boolean; detail: Record<string, unknown> };
}
interface TestBody {
  ok: boolean;
  data: { ok: boolean; runId: string; detail: Record<string, unknown>; error?: string };
}

describe.skipIf(!enabled)('admin Postgres install — through the admin dashboard HTTP API', () => {
  let app: AdminConnectorApp;

  beforeAll(async () => {
    app = await startAdminConnectorApp({ secretSource: labSecrets });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    app.reset();
  });

  const url = (p: string): string => `${app.baseUrl}${p}`;

  const installPayload = (configuration: Record<string, unknown> = {}) => ({
    connectorId: 'postgres-warehouse',
    connectorType: 'postgres',
    allowedSystems: ['warehouse'],
    dataClass: 'internal',
    configuration: {
      systemType: 'warehouse',
      host: WH.host,
      port: WH.port,
      database: WH.database,
      user: WH.user,
      passwordSecretRef: SECRET_REF,
      allowedTables: ['inventory'],
      ...configuration,
    },
  });

  async function install(configuration: Record<string, unknown> = {}): Promise<Response> {
    return fetch(url('/workspace/admin/setup/connectors'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(installPayload(configuration)),
    });
  }

  async function probe(): Promise<ProbeBody> {
    const res = await fetch(url('/workspace/admin/setup/connectors/postgres-warehouse/probe'), {
      method: 'POST',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as ProbeBody;
  }

  /** The route answers 200 for a passing test and 502 for a failing one. */
  async function testConnection(): Promise<{ status: number; body: TestBody }> {
    const res = await fetch(
      url('/workspace/admin/setup/connectors/postgres-warehouse/test-connection'),
      { method: 'POST', headers: adminHeaders() }
    );
    return { status: res.status, body: (await res.json()) as TestBody };
  }

  it('install → probe → test-connection → delete', async () => {
    expect((await install()).status).toBe(200);

    const probed = await probe();
    expect(probed.data.healthy).toBe(true);
    expect(typeof probed.data.detail['latencyMs']).toBe('number');

    const tested = await testConnection();
    expect(tested.status).toBe(200);
    expect(tested.body.data.ok).toBe(true);
    expect(tested.body.data.detail['tables']).toEqual([{ table: 'inventory', present: true }]);
    expect(tested.body.data.detail['missingTables']).toEqual([]);

    const del = await fetch(url('/workspace/admin/setup/connectors/postgres-warehouse'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(del.status).toBe(200);
    expect(app.connectorEntries()).toEqual([]);
  });

  it('test-connection names an allow-listed table the database does not have', async () => {
    expect((await install({ allowedTables: ['inventory', 'no_such_table'] })).status).toBe(200);
    const tested = await testConnection();
    expect(tested.status).toBe(502);
    expect(tested.body.data.ok).toBe(false);
    expect(tested.body.data.detail['missingTables']).toEqual(['no_such_table']);
  });

  it('probe says the secret is not set when the referenced secret does not exist', async () => {
    expect((await install({ passwordSecretRef: 'file:NOT_SET_ANYWHERE' })).status).toBe(200);
    const probed = await probe();
    expect(probed.data.healthy).toBe(false);
    expect(probed.data.detail['reasonCode']).toBe('secret_unresolved');
  });

  it('probe reports a wrong password as unhealthy without echoing it', async () => {
    expect((await install({ passwordSecretRef: WRONG_SECRET_REF })).status).toBe(200);
    const probed = await probe();
    expect(probed.data.healthy).toBe(false);
    expect(JSON.stringify(probed)).not.toContain('not-the-password');
  });

  it('install refuses a configuration the Postgres factory would refuse', async () => {
    const res = await install({ allowedTables: [] });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      details: ReadonlyArray<{ path: string; message: string }>;
    };
    expect(body.details).toEqual([
      { path: 'configuration.allowedTables', message: 'must list at least one value' },
    ]);
    expect(app.connectorEntries()).toEqual([]);
  });
});
