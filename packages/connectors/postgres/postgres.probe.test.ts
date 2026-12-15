/**
 * PostgresConnector admin diagnostics — unit tests
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §4.4 (Law 4).
 *
 * probe()          — reachability only (`SELECT 1`).
 * testConnection() — reachability plus presence of every allow-listed
 *                    table. Read-only; no side effect on the target.
 *
 * No docker, no real Postgres: the PgQueryExecutor seam takes a fake.
 */
import { describe, it, expect } from 'vitest';
import type { DataClass, NonEmpty } from '@nexus/contracts';
import {
  PostgresConnector,
  type PgQueryExecutor,
  type PgQueryResult,
} from './postgres.connector.js';

interface Call {
  readonly sql: string;
  readonly params: readonly unknown[];
}

function connectorWith(
  respond: (call: Call) => PgQueryResult,
  allowedTables: readonly string[] = ['inventory', 'locations']
): { connector: PostgresConnector; calls: Call[] } {
  const calls: Call[] = [];
  const executor: PgQueryExecutor = {
    async query(text, params) {
      const call = { sql: text, params };
      calls.push(call);
      return respond(call);
    },
    async runGoverned() {
      throw new Error('a probe never takes the governed path');
    },
    async end() {},
  };
  const connector = new PostgresConnector({
    systemType: 'warehouse' as NonEmpty,
    dataClass: 'internal' as DataClass,
    executor,
    allowedTables,
    payloadsRoot: '/nonexistent/never-written-by-a-probe',
  });
  return { connector, calls };
}

const rows = (r: readonly Record<string, unknown>[]): PgQueryResult => ({
  rows: r,
  rowCount: r.length,
});

describe('PostgresConnector.probe', () => {
  it('reports healthy when SELECT 1 answers, and sends nothing else', async () => {
    const { connector, calls } = connectorWith(() => rows([{ ok: 1 }]));
    const result = await connector.probe();
    expect(result.healthy).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(calls).toEqual([{ sql: 'SELECT 1 AS ok', params: [] }]);
  });

  it('reports unhealthy with a redacted error when the target refuses', async () => {
    const { connector } = connectorWith(() => {
      throw new Error('password authentication failed for user "nexus_dev" password=hunter2');
    });
    const result = await connector.probe();
    expect(result.healthy).toBe(false);
    expect(result.error).toContain('failed for user');
    expect(result.error).not.toContain('hunter2');
  });

  it('never throws', async () => {
    const { connector } = connectorWith(() => {
      throw 'a non-Error rejection';
    });
    await expect(connector.probe()).resolves.toMatchObject({ healthy: false });
  });
});

describe('PostgresConnector.testConnection', () => {
  // One allow-list, one meaning: an entry is present when the target resolves
  // it to a table, by the same query the governed path uses to admit a plan.
  const resolved = (entry: string, schema: string | null, name: string | null) => ({
    entry,
    nspname: schema,
    relname: name,
  });

  it('is ok when every allow-listed table resolves on the target', async () => {
    const { connector, calls } = connectorWith(call =>
      call.sql.startsWith('SELECT 1')
        ? rows([{ ok: 1 }])
        : rows([
            resolved('inventory', 'public', 'inventory'),
            resolved('locations', 'public', 'locations'),
          ])
    );
    const result = await connector.testConnection();
    expect(result.ok).toBe(true);
    expect(result.tables).toEqual([
      { table: 'inventory', present: true },
      { table: 'locations', present: true },
    ]);
    expect(result.missingTables).toEqual([]);
    expect(result.error).toBeUndefined();
    // Second statement resolves the entries as written, parameterised.
    expect(calls).toHaveLength(2);
    expect(calls[1]!.sql).toMatch(/to_regclass/);
    expect(calls[1]!.params).toEqual([['inventory', 'locations']]);
  });

  it('is not ok and names the table when an allow-listed table does not resolve', async () => {
    const { connector } = connectorWith(call =>
      call.sql.startsWith('SELECT 1')
        ? rows([{ ok: 1 }])
        : rows([resolved('inventory', 'public', 'inventory'), resolved('locations', null, null)])
    );
    const result = await connector.testConnection();
    expect(result.ok).toBe(false);
    expect(result.missingTables).toEqual(['locations']);
    expect(result.tables).toEqual([
      { table: 'inventory', present: true },
      { table: 'locations', present: false },
    ]);
  });

  it('sends each entry as written and lets the target resolve it', async () => {
    const { connector, calls } = connectorWith(
      call =>
        call.sql.startsWith('SELECT 1')
          ? rows([{ ok: 1 }])
          : rows([resolved('public.Inventory', 'public', 'inventory')]),
      ['public.Inventory']
    );
    const result = await connector.testConnection();
    expect(result.ok).toBe(true);
    expect(result.tables).toEqual([{ table: 'public.Inventory', present: true }]);
    expect(calls[1]!.params).toEqual([['public.Inventory']]);
  });

  it('is not ok, with a redacted error and no catalog read, when the target is unreachable', async () => {
    const { connector, calls } = connectorWith(() => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:5434');
    });
    const result = await connector.testConnection();
    expect(result.ok).toBe(false);
    expect(result.error).toContain('ECONNREFUSED');
    expect(result.tables).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('sends only read statements', async () => {
    const { connector, calls } = connectorWith(call =>
      call.sql.startsWith('SELECT 1') ? rows([{ ok: 1 }]) : rows([])
    );
    await connector.testConnection();
    for (const call of calls)
      expect(call.sql.trimStart().toUpperCase().startsWith('SELECT')).toBe(true);
  });
});
