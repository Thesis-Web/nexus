/**
 * PostgresConnector — Unit Tests
 *
 * No docker, no real Postgres. The PgQueryExecutor surface is the seam:
 * tests inject a fake. Coverage:
 *   - Round-trip success (SELECT) writes a payload file and returns a
 *     redactedSummary referencing it
 *   - Read capability denies INSERT/UPDATE/DELETE
 *   - Write capability denies SELECT
 *   - Forbidden DDL (CREATE/DROP/etc) denied regardless of capability
 *   - Allow-list rejects queries against unlisted tables
 *   - Every governed statement runs alone, in its own transaction, as a read
 *     or a write, and Postgres's own plan names what it touches (outline §M:
 *     "FORBIDDEN: Acting outside registered scope … Holding state across
 *     runs"; engineering spec §12.4 capability verbs)
 *   - pg-side errors are redacted (no credentials in errorMessage)
 *   - Empty payload shape rejected with INVALID_PAYLOAD
 *   - vault.assertPresent / assertNotExpired called before any work
 *   - Row count beyond maxRows is truncated and flagged
 *   - Factory throws fail-closed when password is empty
 *   - Plaintext value never appears in any redactedSummary or errorMessage
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  PostgresConnector,
  PgPoolExecutor,
  admitPlan,
  buildPostgresConnector,
  planFromExplain,
  type PgGovernedStatement,
  type PgQueryExecutor,
  type PgQueryResult,
  type PgRelation,
  type PgStatementPlan,
  type PostgresConnectorOptions,
} from './postgres.connector.js';
import type pg from 'pg';
import type {
  AgentAction,
  ExecutionGrant,
  GrantVault,
  Uuid,
  NonEmpty,
  IsoTimestamp,
} from '@nexus/contracts';

// ── Test doubles ─────────────────────────────────────────────────────────────

interface FakeExecutorState {
  /** Statements actually executed on the target. */
  calls: Array<{ sql: string; params: readonly unknown[] }>;
  /** Governed statements that reached the target's transaction (planned). */
  governed: PgGovernedStatement[];
  /** What Postgres's planner reports for the next governed statement. */
  plan: PgStatementPlan;
  next: PgQueryResult | (() => never);
}

/** The fake target resolves an allow-list entry as `public.<name>` unless qualified. */
function resolveOnFakeTarget(allowedTables: readonly string[]): PgRelation[] {
  return allowedTables.map(entry => {
    const parts = entry.replace(/"/g, '').toLowerCase().split('.');
    return parts.length === 2
      ? { schema: parts[0]!, name: parts[1]! }
      : { schema: 'public', name: parts[0]! };
  });
}

function fakeExecutor(initial: PgQueryResult | (() => never)): {
  exec: PgQueryExecutor;
  state: FakeExecutorState;
} {
  const state: FakeExecutorState = {
    calls: [],
    governed: [],
    plan: { relations: [{ schema: 'public', name: 'customers' }], modifications: [] },
    next: initial,
  };
  const exec: PgQueryExecutor = {
    async query() {
      throw new Error('a governed action never uses the diagnostics path');
    },
    async runGoverned(statement, admit) {
      state.governed.push(statement);
      const admission = admit(state.plan, resolveOnFakeTarget(statement.allowedTables));
      if (!admission.ok) {
        return { kind: 'refused', errorType: admission.errorType, detail: admission.detail };
      }
      state.calls.push({ sql: statement.text, params: statement.params });
      if (typeof state.next === 'function') {
        state.next();
      }
      return { kind: 'executed', result: state.next as PgQueryResult };
    },
    async end() {},
  };
  return { exec, state };
}

interface VaultEvents {
  setSecret: number;
  assertPresent: number;
  assertNotExpired: number;
}

function fakeVault(): { vault: GrantVault; events: VaultEvents } {
  const events: VaultEvents = { setSecret: 0, assertPresent: 0, assertNotExpired: 0 };
  const secrets = new Map<string, string>();
  const vault: GrantVault = {
    setSecret(grant, secret) {
      events.setSecret++;
      secrets.set(grant.grantId, secret);
    },
    getSecret(grant) {
      return secrets.get(grant.grantId);
    },
    clearSecret(grant) {
      secrets.delete(grant.grantId);
    },
    assertPresent(grant) {
      events.assertPresent++;
      if (!secrets.has(grant.grantId)) throw new Error('grant secret not present');
    },
    assertNotExpired(_grant) {
      events.assertNotExpired++;
    },
  };
  return { vault, events };
}

const TEST_RUN = '00000000-0000-4000-a000-000000000aaa' as Uuid;
const TEST_ACTOR = '00000000-0000-4000-a000-000000000bbb' as Uuid;

function makeAction(opts: {
  capability: string;
  sql: string;
  params?: readonly unknown[];
  system?: string;
  actionId?: string;
}): AgentAction {
  return {
    actionId: (opts.actionId ?? '00000000-0000-4000-a000-000000000ccc') as Uuid,
    runId: TEST_RUN,
    receivedAt: new Date().toISOString() as IsoTimestamp,
    protocol: 'nexus-test/v1.0.0' as NonEmpty,
    adapterVersion: '1.0.0' as NonEmpty,
    actorId: TEST_ACTOR,
    principalId: TEST_ACTOR,
    sessionId: TEST_ACTOR,
    delegationId: TEST_ACTOR,
    delegationSequence: 1,
    tool: 'tool.test' as NonEmpty,
    rawVerb: 'read' as NonEmpty,
    rawTarget: (opts.system ?? 'sales-finance') as NonEmpty,
    rawPayload: { sql: opts.sql, ...(opts.params !== undefined ? { params: opts.params } : {}) },
    intent: {
      objectiveSummary: 'unit-test action' as NonEmpty,
      triggeringSource: 'test' as NonEmpty,
      toolchainContext: 'vitest' as NonEmpty,
      modelId: null,
      modelConfidence: null,
      riskNote: null,
      extractedAt: new Date().toISOString() as IsoTimestamp,
    },
    resolvedVerb: null,
    resolvedCapability: opts.capability,
    resolvedTarget: {
      system: (opts.system ?? 'sales-finance') as NonEmpty,
      resourceType: 'record' as NonEmpty,
      resourceScope: 'bulk',
      environment: 'reference' as NonEmpty,
      externalFacing: false,
    },
    resolvedDataClasses: [],
    resolvedRiskTier: 'low',
  };
}

function makeGrant(): ExecutionGrant {
  return {
    grantId: '00000000-0000-4000-a000-000000000ddd' as Uuid,
    actionId: '00000000-0000-4000-a000-000000000ccc' as Uuid,
    templateId: '00000000-0000-4000-a000-000000000eee' as Uuid,
    approvalId: null,
    mintedAt: new Date().toISOString() as IsoTimestamp,
    expiresAt: new Date(Date.now() + 60_000).toISOString() as IsoTimestamp,
    capabilityId: 'read:record:bulk',
    scopeDescriptor: 'test' as NonEmpty,
    credentialSubject: {
      subjectId: 'pg-pool-test' as NonEmpty,
      subjectType: 'service_identity',
      system: 'sales-finance' as NonEmpty,
    },
    resourceBounds: {
      allowedResourceTypes: ['record'],
      maxRecords: 1000,
      allowBulk: true,
      allowExternalFacing: false,
    },
    environmentBound: 'reference' as NonEmpty,
    signature: 'c'.repeat(86),
  };
}

// ── Setup ────────────────────────────────────────────────────────────────────

let payloadsRoot: string;

beforeEach(async () => {
  payloadsRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-pg-conn-'));
});

afterEach(async () => {
  await fs.rm(payloadsRoot, { recursive: true, force: true });
});

function buildConnector(
  exec: PgQueryExecutor,
  overrides: Partial<PostgresConnectorOptions> = {}
): PostgresConnector {
  return new PostgresConnector({
    systemType: 'sales-finance' as NonEmpty,
    executor: exec,
    allowedTables: ['customers', 'sales_orders', 'invoices', 'products'],
    payloadsRoot,
    displayLabel: 'sales-finance',
    maxRows: 50,
    ...overrides,
  });
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe('PostgresConnector — happy path', () => {
  it('round-trips a SELECT and writes the payload file', async () => {
    const rows = [
      { customer_code: 'CUST-001', name: 'Acme' },
      { customer_code: 'CUST-002', name: 'Globex' },
    ];
    const { exec, state } = fakeExecutor({
      rows,
      rowCount: rows.length,
      fields: [{ name: 'customer_code' }, { name: 'name' }],
    });
    const connector = buildConnector(exec);
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const result = await connector.execute(
      makeAction({
        capability: 'read:record:bulk',
        sql: 'SELECT customer_code, name FROM customers',
      }),
      grant,
      vault
    );

    expect(result.status).toBe('success');
    expect(result.responseCode).toBe('200');
    expect(result.errorType).toBeNull();
    expect(result.redactedSummary).toContain('SELECT → 2 row(s)');
    expect(result.redactedSummary).toContain('payload=');
    expect(result.redactedSummary).toContain('00000000-0000-4000-a000-000000000ccc.json');
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]!.sql).toBe('SELECT customer_code, name FROM customers');

    // Payload on disk
    const payloadPath = path.join(
      payloadsRoot,
      TEST_RUN,
      '00000000-0000-4000-a000-000000000ccc.json'
    );
    const stat = await fs.stat(payloadPath);
    if (process.platform !== 'win32') {
      expect(stat.mode & 0o777).toBe(0o600);
    }
    const written = JSON.parse(await fs.readFile(payloadPath, 'utf-8'));
    expect(written.connector).toBe('postgres');
    expect(written.systemType).toBe('sales-finance');
    expect(written.rowCount).toBe(2);
    expect(written.columns).toEqual(['customer_code', 'name']);
    expect(written.rows).toEqual(rows);
    expect(written.truncated).toBe(false);
  });

  it('truncates row payload to maxRows and flags it', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: i }));
    const { exec } = fakeExecutor({
      rows,
      rowCount: rows.length,
      fields: [{ name: 'id' }],
    });
    const connector = buildConnector(exec, { maxRows: 50 });
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const result = await connector.execute(
      makeAction({ capability: 'query:data', sql: 'SELECT id FROM products' }),
      grant,
      vault
    );
    expect(result.status).toBe('success');
    expect(result.redactedSummary).toContain('truncated to 50');
    const payloadPath = path.join(
      payloadsRoot,
      TEST_RUN,
      '00000000-0000-4000-a000-000000000ccc.json'
    );
    const written = JSON.parse(await fs.readFile(payloadPath, 'utf-8'));
    expect(written.rows).toHaveLength(50);
    expect(written.truncated).toBe(true);
    expect(written.rowCount).toBe(200);
  });
});

describe('PostgresConnector — capability enforcement', () => {
  it('denies INSERT under a read capability', async () => {
    const { exec, state } = fakeExecutor({ rows: [], rowCount: 0 });
    const connector = buildConnector(exec);
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const result = await connector.execute(
      makeAction({
        capability: 'read:record:single',
        sql: "INSERT INTO customers (customer_code, name) VALUES ('CUST-X', 'Naughty')",
      }),
      grant,
      vault
    );
    expect(result.status).toBe('failure');
    expect(result.errorType).toBe('CAPABILITY_VIOLATION');
    expect(result.errorMessage).toContain('read');
    expect(result.errorMessage).toContain('INSERT');
    expect(state.calls).toHaveLength(0);
  });

  it('denies SELECT under a write capability', async () => {
    const { exec, state } = fakeExecutor({ rows: [], rowCount: 0 });
    const connector = buildConnector(exec);
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const result = await connector.execute(
      makeAction({
        capability: 'create:record:internal',
        sql: 'SELECT * FROM customers',
      }),
      grant,
      vault
    );
    expect(result.status).toBe('failure');
    expect(result.errorType).toBe('CAPABILITY_VIOLATION');
    expect(state.calls).toHaveLength(0);
  });

  it('denies CREATE/DROP/TRUNCATE regardless of capability', async () => {
    const { exec, state } = fakeExecutor({ rows: [], rowCount: 0 });
    const connector = buildConnector(exec);
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    for (const sql of ['DROP TABLE customers', 'TRUNCATE customers', 'CREATE TABLE evil (x INT)']) {
      const result = await connector.execute(
        makeAction({ capability: 'write:record:internal', sql }),
        grant,
        vault
      );
      expect(result.status).toBe('failure');
      expect(result.errorType).toBe('FORBIDDEN_QUERY');
    }
    expect(state.calls).toHaveLength(0);
  });

  it('denies an unrecognized capability', async () => {
    const { exec, state } = fakeExecutor({ rows: [], rowCount: 0 });
    const connector = buildConnector(exec);
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const result = await connector.execute(
      makeAction({ capability: 'send:message:external', sql: 'SELECT 1' }),
      grant,
      vault
    );
    expect(result.status).toBe('failure');
    expect(result.errorType).toBe('CAPABILITY_UNRECOGNIZED');
    expect(state.calls).toHaveLength(0);
  });
});

describe('PostgresConnector — allow-list enforcement', () => {
  it('rejects a query that touches no allow-listed table', async () => {
    const { exec, state } = fakeExecutor({ rows: [], rowCount: 0 });
    state.plan = {
      relations: [
        { schema: 'pg_catalog', name: 'pg_class' },
        { schema: 'pg_catalog', name: 'pg_namespace' },
      ],
      modifications: [],
    };
    const connector = buildConnector(exec, { allowedTables: ['products'] });
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const result = await connector.execute(
      makeAction({ capability: 'read:record:bulk', sql: 'SELECT * FROM pg_catalog.pg_tables' }),
      grant,
      vault
    );
    expect(result.status).toBe('failure');
    expect(result.errorType).toBe('TABLE_ACCESS_DENIED');
    expect(state.calls).toHaveLength(0);
  });

  it('accepts schema-qualified references to allow-listed tables', async () => {
    const { exec, state } = fakeExecutor({
      rows: [{ x: 1 }],
      rowCount: 1,
      fields: [{ name: 'x' }],
    });
    state.plan = { relations: [{ schema: 'public', name: 'products' }], modifications: [] };
    const connector = buildConnector(exec, { allowedTables: ['products'] });
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const result = await connector.execute(
      makeAction({
        capability: 'read:record:bulk',
        sql: 'SELECT 1 AS x FROM public.products LIMIT 1',
      }),
      grant,
      vault
    );
    expect(result.status).toBe('success');
    expect(state.calls).toHaveLength(1);
  });

  // Blueprint line 214 (default-deny); outline §M (no acting outside
  // registered scope): no table registered, no table reachable.
  it('an empty allow-list admits no query, and nothing reaches the target', async () => {
    const { exec, state } = fakeExecutor({ rows: [], rowCount: 0, fields: [] });
    const connector = buildConnector(exec, { allowedTables: [] });
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const result = await connector.execute(
      makeAction({ capability: 'read:record:bulk', sql: 'SELECT 1' }),
      grant,
      vault
    );
    expect(result.status).toBe('failure');
    expect(result.errorType).toBe('TABLE_ACCESS_DENIED');
    expect(state.governed).toHaveLength(0);
  });

  it('a comment naming an allowed table does not admit another table', async () => {
    const { exec, state } = fakeExecutor({ rows: [{ usename: 'x' }], rowCount: 1 });
    // What Postgres plans for this text (lab DB, 2026-12-14): pg_user is a
    // view over pg_catalog.pg_authid.
    state.plan = { relations: [{ schema: 'pg_catalog', name: 'pg_authid' }], modifications: [] };
    const connector = buildConnector(exec, { allowedTables: ['products'] });
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const result = await connector.execute(
      makeAction({
        capability: 'read:record:bulk',
        sql: 'SELECT usename FROM pg_catalog.pg_user /* products */',
      }),
      grant,
      vault
    );
    expect(result.status).toBe('failure');
    expect(result.errorType).toBe('TABLE_ACCESS_DENIED');
    expect(result.errorMessage).toContain('pg_catalog.pg_authid');
    expect(state.calls).toHaveLength(0);
  });

  it('a same-named table in another schema is not the allowed table', async () => {
    const { exec, state } = fakeExecutor({ rows: [], rowCount: 0 });
    state.plan = { relations: [{ schema: 'archive', name: 'products' }], modifications: [] };
    const connector = buildConnector(exec, { allowedTables: ['products'] });
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const result = await connector.execute(
      makeAction({ capability: 'read:record:bulk', sql: 'SELECT * FROM archive.products' }),
      grant,
      vault
    );
    expect(result.status).toBe('failure');
    expect(result.errorType).toBe('TABLE_ACCESS_DENIED');
    expect(state.calls).toHaveLength(0);
  });
});

// Engineering spec §12.4: a read capability's verb is read, query or search;
// it changes no record. Outline §M: no acting outside registered scope.
describe('PostgresConnector — a read changes nothing; a write is a write', () => {
  it('runs a read capability as a read and a write capability as a write', async () => {
    const { exec, state } = fakeExecutor({ rows: [], rowCount: 1, fields: [] });
    const connector = buildConnector(exec);
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    await connector.execute(
      makeAction({ capability: 'read:record:bulk', sql: 'SELECT name FROM customers' }),
      grant,
      vault
    );
    state.plan = {
      relations: [{ schema: 'public', name: 'customers' }],
      modifications: ['Update'],
    };
    await connector.execute(
      makeAction({
        capability: 'update:record:internal',
        sql: 'UPDATE customers SET name = $1 WHERE customer_code = $2',
        params: ['Acme', 'CUST-001'],
      }),
      grant,
      vault
    );
    expect(state.governed.map(g => g.access)).toEqual(['read', 'write']);
    expect(state.governed[1]!.params).toEqual(['Acme', 'CUST-001']);
    expect(state.governed[0]!.allowedTables).toEqual([
      'customers',
      'sales_orders',
      'invoices',
      'products',
    ]);
  });

  it('refuses a read whose plan changes a table (WITH … DELETE)', async () => {
    const { exec, state } = fakeExecutor({ rows: [{ count: 5 }], rowCount: 1 });
    state.plan = {
      relations: [{ schema: 'public', name: 'customers' }],
      modifications: ['Delete'],
    };
    const connector = buildConnector(exec);
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const result = await connector.execute(
      makeAction({
        capability: 'read:record:bulk',
        sql: 'WITH d AS (DELETE FROM customers RETURNING 1) SELECT count(*) FROM d',
      }),
      grant,
      vault
    );
    expect(result.status).toBe('failure');
    expect(result.errorType).toBe('CAPABILITY_VIOLATION');
    expect(state.calls).toHaveLength(0);
  });

  it('SHOW and EXPLAIN read no record: refused under a read capability', async () => {
    const { exec, state } = fakeExecutor({ rows: [], rowCount: 0 });
    const connector = buildConnector(exec);
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    for (const sql of ['SHOW data_directory', 'EXPLAIN SELECT * FROM customers']) {
      const result = await connector.execute(
        makeAction({ capability: 'read:record:bulk', sql }),
        grant,
        vault
      );
      expect(result.status).toBe('failure');
      expect(result.errorType).toBe('CAPABILITY_VIOLATION');
    }
    expect(state.governed).toHaveLength(0);
  });
});

describe('admitPlan — what Postgres plans, against the grant and the allow-list', () => {
  const ALLOWED: PgRelation[] = [
    { schema: 'public', name: 'customers' },
    { schema: 'public', name: 'invoices' },
  ];
  const plan = (relations: PgRelation[], modifications: string[] = []): PgStatementPlan => ({
    relations,
    modifications,
  });

  it('admits a read of allowed tables', () => {
    expect(admitPlan('read', plan([ALLOWED[0]!, ALLOWED[1]!]), ALLOWED)).toEqual({ ok: true });
  });

  it('admits a write that changes an allowed table', () => {
    expect(admitPlan('write', plan([ALLOWED[1]!], ['Update']), ALLOWED)).toEqual({ ok: true });
  });

  it('refuses a read that changes anything', () => {
    const a = admitPlan('read', plan([ALLOWED[0]!], ['Delete']), ALLOWED);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.errorType).toBe('CAPABILITY_VIOLATION');
  });

  it('refuses a write that changes nothing', () => {
    const a = admitPlan('write', plan([ALLOWED[0]!]), ALLOWED);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.errorType).toBe('CAPABILITY_VIOLATION');
  });

  it('refuses when any one relation is outside the allow-list', () => {
    const a = admitPlan(
      'read',
      plan([ALLOWED[0]!, { schema: 'pg_catalog', name: 'pg_authid' }]),
      ALLOWED
    );
    expect(a.ok).toBe(false);
    if (!a.ok) {
      expect(a.errorType).toBe('TABLE_ACCESS_DENIED');
      expect(a.detail).toContain('pg_catalog.pg_authid');
    }
  });

  it('refuses everything when the allow-list resolves to nothing on the target', () => {
    const a = admitPlan('read', plan([ALLOWED[0]!]), []);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.errorType).toBe('TABLE_ACCESS_DENIED');
  });
});

// The JSON below is what the lab Postgres returned on 2026-12-14 for
// EXPLAIN (FORMAT JSON, VERBOSE), trimmed to the keys the walk reads.
describe('planFromExplain — every relation and every change Postgres plans', () => {
  it('names the catalog table behind a view, whatever a comment says', () => {
    const json = [
      {
        Plan: {
          'Node Type': 'Seq Scan',
          'Relation Name': 'pg_authid',
          Schema: 'pg_catalog',
          Alias: 'pg_authid',
        },
      },
    ];
    expect(planFromExplain(json)).toEqual({
      relations: [{ schema: 'pg_catalog', name: 'pg_authid' }],
      modifications: [],
    });
  });

  it('finds a change nested in a CTE', () => {
    const json = [
      {
        Plan: {
          'Node Type': 'Aggregate',
          Plans: [
            {
              'Node Type': 'ModifyTable',
              Operation: 'Delete',
              'Parent Relationship': 'InitPlan',
              'Relation Name': 'customers',
              Schema: 'public',
              Plans: [{ 'Node Type': 'Result' }],
            },
            { 'Node Type': 'CTE Scan', 'CTE Name': 'd', Alias: 'd' },
          ],
        },
      },
    ];
    expect(planFromExplain(json)).toEqual({
      relations: [{ schema: 'public', name: 'customers' }],
      modifications: ['Delete'],
    });
  });

  it('lists a relation once however often the plan scans it', () => {
    const json = [
      {
        Plan: {
          'Node Type': 'Hash Join',
          Plans: [
            { 'Node Type': 'Seq Scan', 'Relation Name': 'invoices', Schema: 'public' },
            { 'Node Type': 'Index Scan', 'Relation Name': 'invoices', Schema: 'public' },
          ],
        },
      },
    ];
    expect(planFromExplain(json).relations).toEqual([{ schema: 'public', name: 'invoices' }]);
  });

  it('refuses a plan it cannot read', () => {
    expect(() => planFromExplain(null)).toThrow();
    expect(() => planFromExplain([{ NotAPlan: 1 }])).toThrow();
    expect(() =>
      planFromExplain([{ Plan: { 'Node Type': 'Seq Scan', 'Relation Name': 'x' } }])
    ).toThrow(/schema/);
  });
});

// Outline §M: "FORBIDDEN: … Holding state across runs." The governed
// statement runs alone (extended protocol: one statement), in its own
// transaction (READ ONLY for a read, rolled back), on a connection that is
// destroyed afterwards.
describe('PgPoolExecutor — one statement, its own transaction, no state kept', () => {
  type Sent = { text: string; values?: unknown; queryMode?: string };

  function fakePool(
    respond: (q: Sent) => Partial<pg.QueryResult> | Promise<Partial<pg.QueryResult>>
  ): { pool: pg.Pool; sent: Sent[]; released: unknown[] } {
    const sent: Sent[] = [];
    const released: unknown[] = [];
    const client = {
      async query(cfg: string | Sent) {
        const q: Sent = typeof cfg === 'string' ? { text: cfg } : cfg;
        sent.push(q);
        return respond(q);
      },
      release(arg?: unknown) {
        released.push(arg);
      },
    };
    const pool = {
      async connect() {
        return client;
      },
      async query() {
        throw new Error('a governed statement never uses pool.query');
      },
      async end() {},
    };
    return { pool: pool as unknown as pg.Pool, sent, released };
  }

  const EXPLAIN_CUSTOMERS = {
    rows: [
      {
        'QUERY PLAN': [
          { Plan: { 'Node Type': 'Seq Scan', 'Relation Name': 'customers', Schema: 'public' } },
        ],
      },
    ],
  };
  const RESOLVED = { rows: [{ nspname: 'public', relname: 'customers' }] };

  function answer(statementResult: () => Partial<pg.QueryResult>, explain = EXPLAIN_CUSTOMERS) {
    return (q: Sent): Partial<pg.QueryResult> => {
      if (q.text.includes('to_regclass')) return RESOLVED;
      if (q.text.startsWith('EXPLAIN')) return explain;
      if (/^(BEGIN|ROLLBACK|COMMIT)/.test(q.text)) return { rows: [] };
      return statementResult();
    };
  }

  const READ: PgGovernedStatement = {
    access: 'read',
    text: 'SELECT name FROM customers WHERE region = $1',
    params: ['west'],
    allowedTables: ['customers'],
  };

  it('a read: READ ONLY, resolved allow-list, plan, the one statement, rolled back, connection destroyed', async () => {
    const { pool, sent, released } = fakePool(
      answer(() => ({ rows: [{ name: 'Acme' }], rowCount: 1, fields: [] }))
    );
    const outcome = await new PgPoolExecutor(pool).runGoverned(READ, admitPlan.bind(null, 'read'));
    expect(outcome.kind).toBe('executed');
    expect(sent.map(q => q.text)).toEqual([
      'BEGIN READ ONLY',
      expect.stringContaining('to_regclass'),
      'EXPLAIN (FORMAT JSON, VERBOSE) SELECT name FROM customers WHERE region = $1',
      'SELECT name FROM customers WHERE region = $1',
      'ROLLBACK',
    ]);
    expect(sent[1]!.values).toEqual([['customers']]);
    for (const q of [sent[1]!, sent[2]!, sent[3]!]) expect(q.queryMode).toBe('extended');
    expect(sent[2]!.values).toEqual(['west']);
    expect(sent[3]!.values).toEqual(['west']);
    expect(released).toEqual([true]);
  });

  it('a write: its own transaction, committed, connection destroyed', async () => {
    const explainUpdate = {
      rows: [
        {
          'QUERY PLAN': [
            {
              Plan: {
                'Node Type': 'ModifyTable',
                Operation: 'Update',
                'Relation Name': 'customers',
                Schema: 'public',
              },
            },
          ],
        },
      ],
    };
    const { pool, sent, released } = fakePool(
      answer(() => ({ rows: [], rowCount: 1, fields: [] }), explainUpdate)
    );
    const write: PgGovernedStatement = {
      access: 'write',
      text: 'UPDATE customers SET name = $1 WHERE customer_code = $2',
      params: ['Acme', 'CUST-001'],
      allowedTables: ['customers'],
    };
    const outcome = await new PgPoolExecutor(pool).runGoverned(
      write,
      admitPlan.bind(null, 'write')
    );
    expect(outcome.kind).toBe('executed');
    expect(sent[0]!.text).toBe('BEGIN');
    expect(sent[sent.length - 1]!.text).toBe('COMMIT');
    expect(released).toEqual([true]);
  });

  it('refused by the plan: the statement is never sent, rolled back, connection destroyed', async () => {
    const explainCatalog = {
      rows: [
        {
          'QUERY PLAN': [
            {
              Plan: { 'Node Type': 'Seq Scan', 'Relation Name': 'pg_authid', Schema: 'pg_catalog' },
            },
          ],
        },
      ],
    };
    const { pool, sent, released } = fakePool(
      answer(() => {
        throw new Error('the statement must not be sent');
      }, explainCatalog)
    );
    const outcome = await new PgPoolExecutor(pool).runGoverned(
      { ...READ, text: 'SELECT usename FROM pg_catalog.pg_user /* customers */', params: [] },
      admitPlan.bind(null, 'read')
    );
    expect(outcome).toMatchObject({ kind: 'refused', errorType: 'TABLE_ACCESS_DENIED' });
    expect(sent.map(q => q.text).filter(t => t.startsWith('SELECT usename'))).toEqual([]);
    expect(sent[sent.length - 1]!.text).toBe('ROLLBACK');
    expect(released).toEqual([true]);
  });

  it("the target's read-only refusal (SQLSTATE 25006) is a capability violation", async () => {
    const { pool, sent, released } = fakePool(
      answer(() => {
        throw Object.assign(new Error('cannot execute DELETE in a read-only transaction'), {
          code: '25006',
        });
      })
    );
    const outcome = await new PgPoolExecutor(pool).runGoverned(READ, admitPlan.bind(null, 'read'));
    expect(outcome).toMatchObject({ kind: 'refused', errorType: 'CAPABILITY_VIOLATION' });
    expect(sent[sent.length - 1]!.text).toBe('ROLLBACK');
    expect(released).toEqual([true]);
  });

  it('any other error is rethrown, after rollback, connection destroyed', async () => {
    const { pool, sent, released } = fakePool(
      answer(() => {
        throw Object.assign(
          new Error('cannot insert multiple commands into a prepared statement'),
          {
            code: '42601',
          }
        );
      })
    );
    await expect(
      new PgPoolExecutor(pool).runGoverned(
        { ...READ, text: 'SELECT 1 FROM customers; SELECT 2' },
        admitPlan.bind(null, 'read')
      )
    ).rejects.toThrow(/multiple commands/);
    expect(sent[sent.length - 1]!.text).toBe('ROLLBACK');
    expect(released).toEqual([true]);
  });
});

describe('PostgresConnector — payload validation', () => {
  it('rejects a missing sql field', async () => {
    const { exec } = fakeExecutor({ rows: [], rowCount: 0 });
    const connector = buildConnector(exec);
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const action = makeAction({ capability: 'read:record:bulk', sql: 'SELECT 1' });
    (action as { rawPayload: unknown }).rawPayload = { params: [] };
    const result = await connector.execute(action, grant, vault);
    expect(result.status).toBe('failure');
    expect(result.errorType).toBe('INVALID_PAYLOAD');
  });

  it('rejects a non-object payload', async () => {
    const { exec } = fakeExecutor({ rows: [], rowCount: 0 });
    const connector = buildConnector(exec);
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const action = makeAction({ capability: 'read:record:bulk', sql: 'SELECT 1' });
    (action as { rawPayload: unknown }).rawPayload = 'SELECT 1';
    const result = await connector.execute(action, grant, vault);
    expect(result.status).toBe('failure');
    expect(result.errorType).toBe('INVALID_PAYLOAD');
  });

  it('rejects non-array params', async () => {
    const { exec } = fakeExecutor({ rows: [], rowCount: 0 });
    const connector = buildConnector(exec);
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const action = makeAction({ capability: 'read:record:bulk', sql: 'SELECT 1' });
    (action as { rawPayload: unknown }).rawPayload = { sql: 'SELECT 1', params: 'oops' };
    const result = await connector.execute(action, grant, vault);
    expect(result.status).toBe('failure');
    expect(result.errorType).toBe('INVALID_PAYLOAD');
  });
});

describe('PostgresConnector — error redaction', () => {
  it('strips credential fragments from postgres error messages', async () => {
    const SECRET = 'sk-do-not-leak-this-1f3e-9c';
    const { exec } = fakeExecutor(() => {
      throw new Error(
        `connection failed: password=${SECRET} could not authenticate to postgres://nexus_dev:${SECRET}@db:5432/nexus`
      );
    });
    const connector = buildConnector(exec);
    const { vault } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    const result = await connector.execute(
      makeAction({ capability: 'read:record:bulk', sql: 'SELECT 1 FROM products' }),
      grant,
      vault
    );
    expect(result.status).toBe('failure');
    expect(result.errorType).toBe('POSTGRES_QUERY_ERROR');
    expect(result.errorMessage ?? '').not.toContain(SECRET);
    expect(result.redactedSummary ?? '').not.toContain(SECRET);
    expect(result.errorMessage ?? '').toContain('[REDACTED]');
  });
});

describe('PostgresConnector — vault discipline', () => {
  it('asserts presence and expiry before any work', async () => {
    const { exec } = fakeExecutor({ rows: [], rowCount: 0, fields: [] });
    const connector = buildConnector(exec);
    const { vault, events } = fakeVault();
    const grant = makeGrant();
    await connector.redeemGrant(grant, vault);
    expect(events.setSecret).toBe(1);
    await connector.execute(
      makeAction({ capability: 'read:record:bulk', sql: 'SELECT 1 FROM products' }),
      grant,
      vault
    );
    expect(events.assertPresent).toBe(1);
    expect(events.assertNotExpired).toBe(1);
  });
});

describe('buildPostgresConnector — fail-closed credential resolution', () => {
  it('throws when password is empty', () => {
    expect(() =>
      buildPostgresConnector({
        systemType: 'sales-finance' as NonEmpty,
        host: '127.0.0.1',
        port: 5433,
        database: 'nexus_sample',
        user: 'nexus_dev',
        password: '',
        allowedTables: [],
        payloadsRoot,
      })
    ).toThrow(/password is required/i);
  });
});
