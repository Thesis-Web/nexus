/**
 * PostgresConnector — Nexus default-shipped target-system connector.
 *
 * Layer 4 — imports from @nexus/contracts only (+ pg driver, node:fs/path).
 * Implements the §12.3.25 Connector interface; constructed by the factory
 * registered at bootstrap step 1c. Gate 06 looks up an instance by
 * `action.resolvedTarget.system` (which matches `systemType` here) and
 * calls execute().
 *
 * The connector is reused across many runs — one process-wide instance per
 * configured target (e.g. one for the sales-finance DB, one for the
 * warehouse DB). Each holds its own pg.Pool and resolves its own credential
 * exactly once at startup via the SecretSource (vault).
 *
 * What this connector does:
 *  - Validates the inbound action shape ({ sql, params? }).
 *  - Enforces capability semantics (`read:*`/`query:*`/`search:*` cannot
 *    issue writes; `create/update/delete/write:*` cannot issue plain SELECT).
 *  - Enforces an allow-list of table names (manifest-supplied).
 *  - Executes the parameterised query against pg.Pool.
 *  - Writes the result rows to runs/payloads/<runId>/<actionId>.json so the
 *    orchestrator's tool-use round-trip can hand them back to the LLM.
 *  - Returns ExecutionResult with a redacted, audit-safe summary that
 *    includes the payload path. Never returns or logs the rows themselves.
 *  - Redacts credential fragments out of any pg error message before
 *    surfacing it as ExecutionResult.errorMessage.
 *
 * What this connector does NOT do:
 *  - Open the pool itself when a credential is missing — the factory is
 *    responsible for fail-closed credential resolution.
 *  - Touch the mailbox directly (Gate 06 owns the connector surface; the
 *    mailbox-handoff lives in the orchestrator dispatch loop).
 *  - Allow arbitrary SQL outside the allow-list table set or the
 *    capability-bound query class.
 *  - Persist data anywhere except the action-scoped payload file.
 */
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import pg from 'pg';
import {
  type Connector,
  type ConnectorFactory,
  type AgentAction,
  type DataClass,
  type ExecutionGrant,
  type ExecutionResult,
  type ExecutionGrantTemplate,
  type GrantVault,
  type NonEmpty,
  type ToolSchemaDescriptor,
  type ToolInputSchema,
} from '@nexus/contracts';
import { postgresConfigurationContract } from './postgres.configuration.js';

export {
  POSTGRES_CONFIGURATION_FIELDS,
  PostgresConfigurationError,
  postgresConfigFromManifestRecord,
  postgresConfigurationContract,
  type PostgresManifestConfiguration,
} from './postgres.configuration.js';

const { Pool } = pg;

// ── Types ────────────────────────────────────────────────────────────────────

/**
 * Minimal pg.Pool surface this connector uses. The factory wraps a real
 * pg.Pool; tests inject a fake. Keeping this narrow means tests don't have
 * to mock the entire pg API.
 */
export interface PgQueryExecutor {
  /**
   * Diagnostics only (`probe`, `testConnection`): fixed, connector-written,
   * read-only SQL. A governed action never comes this way.
   */
  query(text: string, params: readonly unknown[]): Promise<PgQueryResult>;
  /**
   * A governed action's one statement. It runs alone (one statement, no
   * batch), in its own transaction (READ ONLY and rolled back for a read),
   * on a connection that no later action reuses (outline §M: "FORBIDDEN:
   * Acting outside registered scope … Holding state across runs"). Before
   * it runs, the target plans it and resolves the allow-list, and `admit`
   * decides; a refused statement is never sent.
   */
  runGoverned(
    statement: PgGovernedStatement,
    admit: (plan: PgStatementPlan, allowed: readonly PgRelation[]) => PgAdmission
  ): Promise<PgGovernedOutcome>;
  end(): Promise<void>;
}

export interface PgQueryResult {
  readonly rows: readonly Record<string, unknown>[];
  readonly rowCount: number | null;
  readonly fields?: readonly { name: string }[];
}

/**
 * What a governed statement may do to the target. The capability's verb
 * decides it (engineering spec §12.4): read, query and search read; create,
 * update, delete and write change records.
 */
export type PgStatementAccess = 'read' | 'write';

/** A table as the target resolves it: its schema and its name. */
export interface PgRelation {
  readonly schema: string;
  readonly name: string;
}

/** What the target's own planner says a statement will touch and change. */
export interface PgStatementPlan {
  /** Every relation the plan reads or changes, once each. */
  readonly relations: readonly PgRelation[];
  /** The operation of every change in the plan ('Insert', 'Update', 'Delete', 'Merge'). */
  readonly modifications: readonly string[];
}

export type PgRefusalType = 'TABLE_ACCESS_DENIED' | 'CAPABILITY_VIOLATION';

export type PgAdmission =
  | { readonly ok: true }
  | { readonly ok: false; readonly errorType: PgRefusalType; readonly detail: string };

export interface PgGovernedStatement {
  readonly access: PgStatementAccess;
  readonly text: string;
  readonly params: readonly unknown[];
  /** The connector's allow-list as the operator wrote it; the target resolves it. */
  readonly allowedTables: readonly string[];
}

export type PgGovernedOutcome =
  | { readonly kind: 'executed'; readonly result: PgQueryResult }
  | { readonly kind: 'refused'; readonly errorType: PgRefusalType; readonly detail: string };

/** Configuration built by the factory and passed into the connector. */
export interface PostgresConnectorOptions {
  /**
   * The system identifier this connector serves. Gate 06 uses it as the
   * lookup key in the per-call connector registry. Must match
   * `action.resolvedTarget.system` for reachable actions and must match
   * one entry in the manifest's `allowedSystems`.
   */
  readonly systemType: NonEmpty;
  /** Already-constructed pg pool (or fake during tests). */
  readonly executor: PgQueryExecutor;
  /** Allow-list of table names addressable by inbound queries. */
  readonly allowedTables: readonly string[];
  /** Absolute path to the per-action payload directory root. */
  readonly payloadsRoot: string;
  /**
   * Authoritative data class served by this connector instance. Per-instance:
   * a postgres connector pointed at the warehouse declares `internal`, one
   * pointed at financial data declares `financial`.
   */
  readonly dataClass: DataClass;
  /**
   * Redacted display label for evidence summaries (e.g. "sales-finance"
   * instead of the full pg URI). Defaults to systemType.
   */
  readonly displayLabel?: string;
  /** Hard cap on rows persisted per execution. Defaults to 1000. */
  readonly maxRows?: number;
}

/** Factory-time configuration parsed from the connector manifest entry. */
export interface PostgresConnectorFactoryConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly maxConnections?: number;
  readonly connectionTimeoutMs?: number;
  readonly queryTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
  readonly allowedTables: readonly string[];
  readonly systemType: NonEmpty;
  readonly dataClass: DataClass;
  readonly displayLabel?: string;
  readonly maxRows?: number;
  readonly payloadsRoot: string;
  readonly ssl?: boolean;
}

/** Result of PostgresConnector.probe() — reachability only. */
export interface PostgresProbeResult {
  readonly healthy: boolean;
  readonly latencyMs: number;
  /** Redacted, at most 500 characters. Present only when unhealthy. */
  readonly error?: string;
}

/** Result of PostgresConnector.testConnection() — reachability + allow-listed tables. */
export interface PostgresTestConnectionResult {
  readonly ok: boolean;
  readonly durationMs: number;
  /** One row per allow-listed table, in allow-list order. Empty when unreachable. */
  readonly tables: readonly { readonly table: string; readonly present: boolean }[];
  readonly missingTables: readonly string[];
  /** Redacted, at most 500 characters. Present only when the target could not be queried. */
  readonly error?: string;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

// Statements that read records. SHOW and EXPLAIN read settings and plans,
// not records (engineering spec §12.4: read:record targets "any record").
const READ_PREFIXES = ['SELECT', 'WITH'];
const WRITE_PREFIXES = ['INSERT', 'UPDATE', 'DELETE'];
const FORBIDDEN_PREFIXES = ['CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'GRANT', 'REVOKE', 'COPY'];

function firstSqlVerb(sql: string): string {
  const trimmed = sql.replace(/^\s+/, '').replace(/^--[^\n]*\n/g, '');
  const m = /^[A-Za-z]+/.exec(trimmed);
  return m ? m[0].toUpperCase() : '';
}

function isReadOnly(sql: string): boolean {
  return READ_PREFIXES.includes(firstSqlVerb(sql));
}

function isWrite(sql: string): boolean {
  return WRITE_PREFIXES.includes(firstSqlVerb(sql));
}

function isForbidden(sql: string): boolean {
  return FORBIDDEN_PREFIXES.includes(firstSqlVerb(sql));
}

/**
 * Resolves each allow-list entry, as written, to the table the target
 * means by it (Postgres's own name resolution), in allow-list order. An
 * entry that names no table comes back with null schema and name. The
 * governed path and testConnection read the allow-list through this one
 * query, so the dashboard's "present" and the gate's "admitted" agree.
 */
const RESOLVE_ALLOWED_TABLES_SQL =
  'SELECT t.entry, n.nspname, c.relname ' +
  'FROM unnest($1::text[]) WITH ORDINALITY AS t(entry, ord) ' +
  'LEFT JOIN pg_class c ON c.oid = to_regclass(t.entry) ' +
  'LEFT JOIN pg_namespace n ON n.oid = c.relnamespace ' +
  'ORDER BY t.ord';

function resolvedRelations(rows: readonly Record<string, unknown>[]): PgRelation[] {
  const out: PgRelation[] = [];
  for (const row of rows) {
    const schema = row['nspname'];
    const name = row['relname'];
    if (typeof schema === 'string' && typeof name === 'string') out.push({ schema, name });
  }
  return out;
}

const sameRelation = (a: PgRelation, b: PgRelation): boolean =>
  a.schema === b.schema && a.name === b.name;

/**
 * Reads the target's EXPLAIN (FORMAT JSON, VERBOSE) output: every relation
 * the plan scans or changes, and the operation of every change, wherever
 * it sits (sub-plans, CTEs, init-plans). Fails closed: output it cannot
 * read throws, and the action fails.
 */
export function planFromExplain(explainJson: unknown): PgStatementPlan {
  if (!Array.isArray(explainJson) || explainJson.length === 0) {
    throw new Error('EXPLAIN output is not a plan list');
  }
  const relations: PgRelation[] = [];
  const modifications: string[] = [];
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== 'object' || Array.isArray(node)) {
      throw new Error('EXPLAIN plan node is not an object');
    }
    const n = node as Record<string, unknown>;
    const relationName = n['Relation Name'];
    if (relationName !== undefined) {
      const schema = n['Schema'];
      if (typeof relationName !== 'string' || typeof schema !== 'string') {
        throw new Error('EXPLAIN plan names a relation without its schema (VERBOSE required)');
      }
      const rel = { schema, name: relationName };
      if (!relations.some(r => sameRelation(r, rel))) relations.push(rel);
    }
    if (n['Node Type'] === 'ModifyTable') {
      const op = n['Operation'];
      if (typeof op !== 'string') throw new Error('EXPLAIN ModifyTable node has no operation');
      modifications.push(op);
    }
    const children = n['Plans'];
    if (children !== undefined) {
      if (!Array.isArray(children)) throw new Error('EXPLAIN "Plans" is not a list');
      children.forEach(visit);
    }
  };
  for (const entry of explainJson) {
    if (entry === null || typeof entry !== 'object' || !('Plan' in entry)) {
      throw new Error('EXPLAIN output entry has no Plan');
    }
    visit((entry as { Plan: unknown }).Plan);
  }
  return { relations, modifications };
}

/**
 * The connector's decision on a planned statement. A read changes nothing;
 * a write changes something (engineering spec §12.4 verbs). Every relation
 * the plan touches must be one the allow-list resolved to on the target
 * (outline §M: no acting outside registered scope; blueprint line 214:
 * default-deny, so an allow-list that resolves to nothing admits nothing).
 */
export function admitPlan(
  access: PgStatementAccess,
  plan: PgStatementPlan,
  allowed: readonly PgRelation[]
): PgAdmission {
  if (access === 'read' && plan.modifications.length > 0) {
    return {
      ok: false,
      errorType: 'CAPABILITY_VIOLATION',
      detail: `a read capability cannot change records; the plan would ${plan.modifications.join(', ')}`,
    };
  }
  if (access === 'write' && plan.modifications.length === 0) {
    return {
      ok: false,
      errorType: 'CAPABILITY_VIOLATION',
      detail: 'a write capability must change a record; the plan changes none',
    };
  }
  const outside = plan.relations.filter(r => !allowed.some(a => sameRelation(a, r)));
  if (allowed.length === 0 || outside.length > 0) {
    const named = outside.map(r => `${r.schema}.${r.name}`).join(', ');
    return {
      ok: false,
      errorType: 'TABLE_ACCESS_DENIED',
      detail:
        allowed.length === 0
          ? 'no allow-listed table resolves on the target'
          : `the plan touches tables outside the allow-list: ${named}`,
    };
  }
  return { ok: true };
}

function redactCredentialFragments(s: string): string {
  return s
    .replace(
      /(password|passwd|secret|token|key|credential|authorization|bearer)[=:\s][^\s,;'"]*/gi,
      '[REDACTED]'
    )
    .replace(/postgres(?:ql)?:\/\/[^@\s]+@/gi, 'postgres://[REDACTED]@');
}

/** Operator-facing text for a diagnostic failure: redacted and bounded. */
function diagnosticErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : 'target raised a non-Error rejection';
  return redactCredentialFragments(raw).slice(0, 500);
}

interface ExtractedQuery {
  readonly sql: string;
  readonly params: readonly unknown[];
}

function extractQuery(action: AgentAction): ExtractedQuery {
  const payload = action.rawPayload;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('rawPayload must be an object of shape { sql: string, params?: unknown[] }');
  }
  const obj = payload as Record<string, unknown>;
  const sqlValue = obj['sql'];
  if (typeof sqlValue !== 'string' || sqlValue.trim().length === 0) {
    throw new Error('rawPayload.sql must be a non-empty string');
  }
  const sql = sqlValue.trim();
  const rawParams = obj['params'];
  if (rawParams !== undefined && !Array.isArray(rawParams)) {
    throw new Error('rawPayload.params, if present, must be an array');
  }
  const params: readonly unknown[] = Array.isArray(rawParams) ? rawParams : [];
  return { sql, params };
}

function failure(
  grant: ExecutionGrant,
  startMs: number,
  errorType: string,
  errorMessage: string,
  redactedSummary: string
): ExecutionResult {
  return {
    grantId: grant.grantId,
    executedAt: new Date().toISOString(),
    status: 'failure',
    responseCode: null,
    durationMs: Date.now() - startMs,
    redactedSummary: redactedSummary.slice(0, 500),
    errorType,
    errorMessage: errorMessage.slice(0, 500),
  };
}

// ── Connector ────────────────────────────────────────────────────────────────

export class PostgresConnector implements Connector {
  readonly systemType: NonEmpty;
  readonly connectorVersion = 'v0.1.0' as NonEmpty;
  readonly dataClass: DataClass;

  private readonly executor: PgQueryExecutor;
  private readonly allowedTables: readonly string[];
  private readonly payloadsRoot: string;
  private readonly displayLabel: string;
  private readonly maxRows: number;

  constructor(opts: PostgresConnectorOptions) {
    this.systemType = opts.systemType;
    this.dataClass = opts.dataClass;
    this.executor = opts.executor;
    this.allowedTables = opts.allowedTables;
    this.payloadsRoot = opts.payloadsRoot;
    this.displayLabel = opts.displayLabel ?? (opts.systemType as string);
    this.maxRows = opts.maxRows ?? 1000;
  }

  supportedCapabilities(): string[] {
    return [
      'read:record:single',
      'read:record:bulk',
      'query:data',
      'search:data',
      'execute:query',
      'create:record:internal',
      'update:record:internal',
      'delete:record',
      'write:record:internal',
    ];
  }

  describeToolSchemas(): readonly ToolSchemaDescriptor[] {
    // Two-tool surface: one for read paths, one for governed writes.
    // The connector enforces verb/SQL consistency at execute time and
    // checks the allow-list of tables — the gates enforce capability.
    // We surface the table allow-list in the description so the model
    // doesn't waste turns referencing tables it can't reach.
    const allowedTablesText =
      this.allowedTables.length > 0 ? ` Allowed tables: ${this.allowedTables.join(', ')}.` : '';
    const sqlInputSchema: ToolInputSchema = {
      type: 'object',
      properties: {
        sql: {
          type: 'string',
          description:
            'SQL statement to execute. Use $1, $2, ... placeholders for parameters; do not interpolate values into the SQL string.',
        },
        params: {
          type: 'array',
          description:
            'Parameter values for the SQL placeholders, in $1, $2, ... order. Strings, numbers, and booleans are accepted.',
        },
      },
      required: ['sql'],
    };
    return [
      {
        name: `read_${this.systemType}` as NonEmpty,
        description: (`Run a SELECT query against the ${this.displayLabel} postgres database and ` +
          `return the matching rows as JSON. Use this to look up records, search, or ` +
          `compute aggregates over existing data.${allowedTablesText}`) as NonEmpty,
        capability: 'read:record:bulk' as NonEmpty,
        target: {
          system: this.systemType,
          resourceType: 'record' as NonEmpty,
          resourceScope: 'bulk' as NonEmpty,
        },
        inputSchema: sqlInputSchema,
      },
      {
        name: `update_${this.systemType}` as NonEmpty,
        description:
          (`Run an INSERT, UPDATE, or DELETE statement against the ${this.displayLabel} ` +
            `postgres database. Always use parameterised queries; never interpolate user ` +
            `data into the SQL string. Returns a write receipt; row data is not echoed ` +
            `back.${allowedTablesText}`) as NonEmpty,
        capability: 'update:record:internal' as NonEmpty,
        target: {
          system: this.systemType,
          resourceType: 'record' as NonEmpty,
          resourceScope: 'single' as NonEmpty,
        },
        inputSchema: sqlInputSchema,
      },
    ];
  }

  canProduceDiff(): boolean {
    return true;
  }

  async produceDiff(action: AgentAction, _template: ExecutionGrantTemplate): Promise<string> {
    let sql: string;
    let params: readonly unknown[];
    try {
      ({ sql, params } = extractQuery(action));
    } catch (err) {
      return `[postgres:${this.displayLabel}] preview unavailable: ${(err as Error).message}`;
    }
    const paramSummary = params.length > 0 ? ` (params: ${params.length})` : '';
    return `[postgres:${this.displayLabel}] would execute: ${sql.slice(0, 200)}${paramSummary}`;
  }

  async redeemGrant(grant: ExecutionGrant, vault: GrantVault): Promise<void> {
    // The pg.Pool already holds the configured credential. We deposit a
    // non-sensitive marker so Gate 06's vault.assertPresent() invariant
    // passes. In a Vault-issued-short-lived-role deployment, this would
    // fetch a per-grant DB role and store it; for the file-vault
    // composition we have today the pool credential is pre-resolved.
    vault.setSecret(grant, `pg-pool:${this.displayLabel}:${grant.grantId}`);
  }

  async execute(
    action: AgentAction,
    grant: ExecutionGrant,
    vault: GrantVault
  ): Promise<ExecutionResult> {
    vault.assertPresent(grant);
    vault.assertNotExpired(grant);
    const startMs = Date.now();

    // 1. Shape check
    let sql: string;
    let params: readonly unknown[];
    try {
      ({ sql, params } = extractQuery(action));
    } catch (err) {
      return failure(
        grant,
        startMs,
        'INVALID_PAYLOAD',
        (err as Error).message,
        `[postgres:${this.displayLabel}] denied: invalid payload shape`
      );
    }

    // 2. Forbidden DDL and admin verbs are never allowed regardless of capability
    if (isForbidden(sql)) {
      return failure(
        grant,
        startMs,
        'FORBIDDEN_QUERY',
        `verb '${firstSqlVerb(sql)}' is not permitted by the connector`,
        `[postgres:${this.displayLabel}] denied: forbidden verb`
      );
    }

    // 3. Capability ↔ verb consistency
    const capability = action.resolvedCapability ?? '';
    const isReadCap =
      capability.startsWith('read:') ||
      capability === 'execute:query' ||
      capability === 'query:data' ||
      capability === 'search:data';
    const isWriteCap =
      capability.startsWith('create:') ||
      capability.startsWith('update:') ||
      capability.startsWith('delete:') ||
      capability.startsWith('write:');

    if (isReadCap && !isReadOnly(sql)) {
      return failure(
        grant,
        startMs,
        'CAPABILITY_VIOLATION',
        `capability '${capability}' permits read-only queries; received '${firstSqlVerb(sql)}'`,
        `[postgres:${this.displayLabel}] denied: read capability cannot issue ${firstSqlVerb(sql)}`
      );
    }
    if (isWriteCap && !isWrite(sql)) {
      return failure(
        grant,
        startMs,
        'CAPABILITY_VIOLATION',
        `capability '${capability}' permits write queries; received '${firstSqlVerb(sql)}'`,
        `[postgres:${this.displayLabel}] denied: write capability cannot issue ${firstSqlVerb(sql)}`
      );
    }
    if (!isReadCap && !isWriteCap) {
      return failure(
        grant,
        startMs,
        'CAPABILITY_UNRECOGNIZED',
        `capability '${capability}' is not recognized by the postgres connector`,
        `[postgres:${this.displayLabel}] denied: unrecognized capability '${capability}'`
      );
    }

    // 4. No table registered, no table reachable (blueprint line 214,
    //    default-deny). Refused before anything reaches the target.
    if (this.allowedTables.length === 0) {
      return failure(
        grant,
        startMs,
        'TABLE_ACCESS_DENIED',
        'the connector has no allow-listed table',
        `[postgres:${this.displayLabel}] denied: no allow-listed table`
      );
    }

    // 5. Plan, admit, execute: one statement, its own transaction, the
    //    target's own plan checked against the grant and the allow-list.
    const access: PgStatementAccess = isReadCap ? 'read' : 'write';
    let result: PgQueryResult;
    try {
      const outcome = await this.executor.runGoverned(
        { access, text: sql, params, allowedTables: this.allowedTables },
        (plan, allowed) => admitPlan(access, plan, allowed)
      );
      if (outcome.kind === 'refused') {
        return failure(
          grant,
          startMs,
          outcome.errorType,
          outcome.detail,
          `[postgres:${this.displayLabel}] denied: ${outcome.detail}`
        );
      }
      result = outcome.result;
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'unknown postgres error';
      const safe = redactCredentialFragments(raw);
      return failure(
        grant,
        startMs,
        'POSTGRES_QUERY_ERROR',
        safe,
        `[postgres:${this.displayLabel}] query failed: ${safe.slice(0, 200)}`
      );
    }

    // 6. Persist results to the action-scoped payload file. Capped at maxRows
    //    to bound disk pressure; over-cap reads still record the truncated
    //    set + a flag in the metadata so the orchestrator/LLM round-trip
    //    knows the result was clipped.
    const truncated = result.rows.length > this.maxRows;
    const persistedRows = truncated ? result.rows.slice(0, this.maxRows) : result.rows;
    const columns = result.fields?.map(f => f.name) ?? [];
    const payloadDir = path.join(this.payloadsRoot, action.runId);
    const payloadPath = path.join(payloadDir, `${action.actionId}.json`);
    let payloadRelative = path.relative(this.payloadsRoot, payloadPath);
    try {
      await fs.mkdir(payloadDir, { recursive: true });
      const payload = {
        connector: 'postgres',
        systemType: this.systemType,
        actionId: action.actionId,
        runId: action.runId,
        executedAt: new Date().toISOString(),
        sqlVerb: firstSqlVerb(sql),
        rowCount: result.rowCount ?? persistedRows.length,
        columns,
        truncated,
        rows: persistedRows,
      };
      await fs.writeFile(payloadPath, JSON.stringify(payload, null, 2), {
        encoding: 'utf-8',
        mode: 0o600,
      });
    } catch (err) {
      // Persistence failure is itself a connector failure — better to surface
      // it than to claim success against a missing payload file.
      const msg = err instanceof Error ? err.message : 'payload write failed';
      return failure(
        grant,
        startMs,
        'PAYLOAD_WRITE_ERROR',
        msg,
        `[postgres:${this.displayLabel}] result persistence failed`
      );
    }

    const verb = firstSqlVerb(sql);
    const rowCount = result.rowCount ?? persistedRows.length;
    const colSummary = columns.length > 0 ? `, columns: ${columns.join(', ')}` : '';
    const truncMarker = truncated ? ` (truncated to ${this.maxRows})` : '';
    const summary = `[postgres:${this.displayLabel}] ${verb} → ${rowCount} row(s)${colSummary}${truncMarker}; payload=${payloadRelative}`;

    return {
      grantId: grant.grantId,
      executedAt: new Date().toISOString(),
      status: 'success',
      responseCode: '200',
      durationMs: Date.now() - startMs,
      redactedSummary: summary.slice(0, 500),
      errorType: null,
      errorMessage: null,
    };
  }

  /** Drain the pool. Bootstrap shutdown should call this. */
  // ── Admin diagnostics (AMEND-nexus-admin-connector-wiring §4.4) ────────────
  //
  // Called only by the admin probe / test-connection routes, through the
  // ConnectorProbeHandler the composition root registers. Never on the NXS
  // dispatch path: no grant, no payload file, no evidence record. Both
  // methods are read-only on the target and never throw.

  /** Reachability only: one `SELECT 1`. */
  async probe(): Promise<PostgresProbeResult> {
    const startMs = Date.now();
    try {
      await this.executor.query('SELECT 1 AS ok', []);
      return { healthy: true, latencyMs: Date.now() - startMs };
    } catch (err: unknown) {
      return {
        healthy: false,
        latencyMs: Date.now() - startMs,
        error: diagnosticErrorMessage(err),
      };
    }
  }

  /**
   * Reachability, then presence of every allow-listed table in the
   * catalog. A table that is allow-listed and absent would turn every
   * governed query against it into a runtime failure, so it fails the test.
   */
  async testConnection(): Promise<PostgresTestConnectionResult> {
    const startMs = Date.now();
    const reach = await this.probe();
    if (!reach.healthy) {
      return {
        ok: false,
        durationMs: Date.now() - startMs,
        tables: [],
        missingTables: [],
        error: reach.error ?? 'target unreachable',
      };
    }
    if (this.allowedTables.length === 0) {
      return { ok: true, durationMs: Date.now() - startMs, tables: [], missingTables: [] };
    }
    try {
      const result = await this.executor.query(RESOLVE_ALLOWED_TABLES_SQL, [this.allowedTables]);
      const present = new Set(
        result.rows
          .filter(row => typeof row['relname'] === 'string')
          .map(row => row['entry'])
          .filter((entry): entry is string => typeof entry === 'string')
      );
      const tables = this.allowedTables.map(table => ({ table, present: present.has(table) }));
      const missingTables = tables.filter(t => !t.present).map(t => t.table);
      return {
        ok: missingTables.length === 0,
        durationMs: Date.now() - startMs,
        tables,
        missingTables,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        durationMs: Date.now() - startMs,
        tables: [],
        missingTables: [],
        error: diagnosticErrorMessage(err),
      };
    }
  }

  async close(): Promise<void> {
    await this.executor.end();
  }
}

// ── Factory ──────────────────────────────────────────────────────────────────

/** SQLSTATE read_only_sql_transaction: the target refused a change in a read. */
const PG_READ_ONLY_SQL_TRANSACTION = '25006';

/**
 * The pg wire protocol's extended mode prepares the text, and a prepared
 * statement holds exactly one command: a batch ("…; DROP …") is refused by
 * the target itself (SQLSTATE 42601). pg's typings omit `queryMode`, which
 * pg 8.x reads at runtime (lib/query.js, requiresPreparation).
 */
interface ExtendedQueryConfig extends pg.QueryConfig {
  readonly queryMode: 'extended';
}

const oneStatement = (text: string, values: readonly unknown[]): ExtendedQueryConfig => ({
  text,
  values: values as unknown[],
  queryMode: 'extended',
});

const sqlStateOf = (err: unknown): string | undefined =>
  err !== null && typeof err === 'object' && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : undefined;

/**
 * Wraps a real pg.Pool in the PgQueryExecutor surface. The factory builds
 * one of these per configured target. The host process owns the lifetime;
 * shutdown should call `.end()` to drain the pool.
 */
export class PgPoolExecutor implements PgQueryExecutor {
  constructor(private readonly pool: pg.Pool) {}

  async query(text: string, params: readonly unknown[]): Promise<PgQueryResult> {
    const r = await this.pool.query(text, params as unknown[]);
    return {
      rows: r.rows as readonly Record<string, unknown>[],
      rowCount: r.rowCount,
      fields: r.fields,
    };
  }

  async runGoverned(
    statement: PgGovernedStatement,
    admit: (plan: PgStatementPlan, allowed: readonly PgRelation[]) => PgAdmission
  ): Promise<PgGovernedOutcome> {
    const client = await this.pool.connect();
    try {
      await client.query(statement.access === 'read' ? 'BEGIN READ ONLY' : 'BEGIN');
      const resolved = await client.query(
        oneStatement(RESOLVE_ALLOWED_TABLES_SQL, [statement.allowedTables])
      );
      const explained = await client.query(
        oneStatement(`EXPLAIN (FORMAT JSON, VERBOSE) ${statement.text}`, statement.params)
      );
      const plan = planFromExplain(
        (explained.rows[0] as Record<string, unknown> | undefined)?.['QUERY PLAN']
      );
      const admission = admit(plan, resolvedRelations(resolved.rows));
      if (!admission.ok) {
        await client.query('ROLLBACK');
        return { kind: 'refused', errorType: admission.errorType, detail: admission.detail };
      }
      const r = await client.query(oneStatement(statement.text, statement.params));
      // A read is rolled back: whatever it touched in the session goes with it.
      await client.query(statement.access === 'read' ? 'ROLLBACK' : 'COMMIT');
      return {
        kind: 'executed',
        result: {
          rows: r.rows as readonly Record<string, unknown>[],
          rowCount: r.rowCount,
          fields: r.fields,
        },
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (sqlStateOf(err) === PG_READ_ONLY_SQL_TRANSACTION) {
        return {
          kind: 'refused',
          errorType: 'CAPABILITY_VIOLATION',
          detail: 'the target refused a change under a read capability',
        };
      }
      throw err;
    } finally {
      // No state across runs (outline §M): this connection is closed, never
      // returned to the pool for another action.
      client.release(true);
    }
  }

  async end(): Promise<void> {
    await this.pool.end();
  }
}

/**
 * Build a PostgresConnector from factory config. Fails closed if `password`
 * is empty — no fallback default ever, in any environment.
 */
export function buildPostgresConnector(cfg: PostgresConnectorFactoryConfig): PostgresConnector {
  if (!cfg.password || cfg.password.length === 0) {
    throw new Error(
      `PostgresConnector('${cfg.systemType}'): password is required and must be non-empty. ` +
        'Configure via the vault (file:KEY) or env var; no hardcoded fallback exists.'
    );
  }
  const pool = new Pool({
    host: cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
    max: cfg.maxConnections ?? 5,
    connectionTimeoutMillis: cfg.connectionTimeoutMs ?? 5000,
    query_timeout: cfg.queryTimeoutMs ?? 10_000,
    statement_timeout: cfg.statementTimeoutMs ?? 10_000,
    ssl: cfg.ssl ?? false,
  });
  return new PostgresConnector({
    systemType: cfg.systemType,
    dataClass: cfg.dataClass,
    executor: new PgPoolExecutor(pool),
    allowedTables: cfg.allowedTables,
    payloadsRoot: cfg.payloadsRoot,
    ...(cfg.displayLabel !== undefined ? { displayLabel: cfg.displayLabel } : {}),
    ...(cfg.maxRows !== undefined ? { maxRows: cfg.maxRows } : {}),
  });
}

/**
 * ConnectorFactory registered at bootstrap step 1c so the connector
 * manifest loader's type-presence check passes. Actual instances are
 * constructed in the composition root (scripts/nexus-main.ts) where the
 * SecretSource is in scope and the per-instance password can be resolved
 * fail-closed. Calling .create() through the manifest loader is therefore
 * an architectural error; we throw to surface it loudly. This matches the
 * pattern used by StubConnectorFactory and the workspace/orchestrator/
 * mailbox/compiler factories registered alongside.
 */
export class PostgresConnectorFactory implements ConnectorFactory {
  readonly connectorType = 'postgres' as NonEmpty;

  /** Law 1 — the one statement of what a postgres manifest entry may configure. */
  readonly configuration = postgresConfigurationContract;

  async create(_configuration: Record<string, unknown>): Promise<Connector> {
    throw new Error(
      'PostgresConnectorFactory.create() is not invoked directly. The composition ' +
        'root constructs PostgresConnector instances with vault-resolved credentials ' +
        'and registers them in the SimpleConnectorRegistry. Use buildPostgresConnector() ' +
        'with a fully-resolved factory config.'
    );
  }
}
