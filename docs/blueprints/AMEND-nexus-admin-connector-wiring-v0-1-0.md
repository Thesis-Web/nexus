# AMEND-nexus-admin-connector-wiring — v0.1.0

**Status:** DRAFT (pending owner ratification). Owner direction 2026-12-14: "check for a module that is built and not wired ... fine by me if you adjust the spec stack correctly as an amendment."
**Authored:** 2026-12-14.
**Authors:** James Huson (owner) + Claude (drafter).
**Amends:**
- `AMEND-nexus-admin-dashboard-full-buildout-v0-1-0.md` §2.1 — the row that lists Connectors as "writer-enabled today (no work)". That row was wrong; this amendment replaces it.
- `nexus-engineering-spec-v1-8-26.md` §12.3.50 `ConnectorFactory` — adds the configuration contract the section already assigns to the factory in prose ("The factory is responsible for validating its own configuration shape").
- `nexus-component-outline-v0-1-0.md` §M Connectors — adds the setup-state line (§8.1 below).
- The bootstrap rule "fail-closed: if the manifest declares the connector enabled but the password secret is missing, bootstrap throws" (`scripts/nexus-main.ts`, commit 71940b9) — replaced by Law 3.

**Preserves verbatim:** OR-DASH-009 (secret presence only, never values); Hard Law 5 (every CRUD on a target system passes through NXS); "no hardcoded fallback credential, in any environment"; the restart law for manifest writes (dashboard blueprint §7, `requiresRestart: true`).

---

## §1. What the walk found, traced

Found 2026-12-14 by setting Nexus up through the browser only (`SETUP-AS-ADMIN-FRICTION-LOG-2026-12-14.md`, F-13). Each row was traced in the code at `feat/beta1-admin-dashboard` 37cc724 before this was written.

| # | Built | Where | Not joined to |
|---|---|---|---|
| J1 | The connector writer accepts `configuration` | `admin-writer.ts` `ConnectorCreateSchema` / `ConnectorUpdateSchema` | The panel always sends `configuration: {}` and has no edit form (`connector-setup-panel.tsx:103`) |
| J2 | The secret store routes (`/workspace/admin/setup/secrets`) | `admin-writer.ts` §secrets | Only the model-endpoint panel calls them. The connector panel has no secret field, yet the boot error tells the admin to "seed it via the admin dashboard secret form" |
| J3 | Probe and test-connection routes, with audit events | `admin-writer.ts` `/connectors/:id/probe`, `/connectors/:id/test-connection`; `ConnectorProbeHandler`; the composition root registers a handler for `mailpit` (`nexus-main.ts:452-510`) | There is no handler for `postgres`, so both routes answer 501 for the two database connectors. No page calls either route for any connector |
| J4 | Postgres capabilities are collected at boot | `nexus-main.ts` `connectorCapabilities.set(pg.systemType, ...)` | The surface composer reads `connectorCapabilities.get(r.connectorType)` (`admin-setup.ts:340`). `systemType` is `sales-finance`; `connectorType` is `postgres`. The panel therefore reports "No capabilities reported" for a connector that is running |
| J5 | `ConnectorFactory` per type, registered at bootstrap | `nexus-bootstrap.ts` step 1c; spec §12.3.50 | The Postgres and Mailpit factories are empty shells whose `create()` throws. Configuration is parsed by hand in the composition root (`ensurePostgresConnectors`), a second, untyped copy of the shape |
| J6 | The loader schema requires `dataClass` on every entry | `connector-manifest-schema.ts` (`.strict()`) | The writer's create schema has no `dataClass` and the manifest writer does not validate what it signs. **A connector added from the dashboard produces a manifest the loader refuses, and the server does not start again** |
| J7 | The surface type carries `secretFields` and the read form honours it | `DashboardSurfaceStatus.secretFields`, `AdminManifestReadForm` | The connector surface returns `secretFields: []` and omits `configuration` and `dataClass` altogether, so an admin cannot see what a connector points at |

Not built at all (so genuinely new in this amendment): a typed configuration contract on the factory; a Postgres probe; a setup state for a connector whose secret is missing.

## §2. Laws

**Law 1 — The factory owns the configuration shape.** A connector type that takes configuration publishes one `ConnectorConfigurationContract` on its `ConnectorFactory`: the field list and the parser. The composition root, the admin writer and the dashboard all use that one contract. No second parser, no second field list.

**Law 2 — The writer never signs a manifest the loader will refuse.** Before a connector entry is written, the full entry is validated against the loader's `ConnectorManifestEntrySchema` and, when the type publishes a contract, the configuration is validated by it. A failure is a 400 with the issue list; nothing is written.

**Law 3 — A missing or unresolvable operational secret is a setup state, not a boot failure.** At bootstrap, an enabled connector whose configuration does not parse or whose secret does not resolve is **not constructed and not registered**. Its setup state is `needs_setup` with the reason. The server starts, so the dashboard is reachable to finish the setup. Governance is unchanged and still fails closed: an action aimed at that system is denied at Gate 06 with `connector_not_registered`. There is still no fallback credential anywhere.

**Law 4 — Every shipped connector type that can be reached registers a probe handler.** The composition root registers one in `connectorProbeHandlers` per such type (`mailpit` exists; `postgres` is added). A type with nothing to probe (stub) registers none and the routes answer 501 for it, as designed.

**Law 5 — What the dashboard shows about a connector is per connector, not per type.** Capabilities, setup state and secret presence are keyed by `connectorId`.

**Law 6 — Secrets stay presence-only (OR-DASH-009).** The dashboard writes a secret value to the secret store and thereafter shows only "set / not set" and the reference name. A configuration field of kind `secret_ref` holds the reference (`file:KEY`), never the value.

## §3. Contract types

`packages/contracts/src/interfaces/connector-factory.ts`:

```ts
export type ConnectorConfigurationFieldKind =
  | 'string' | 'integer' | 'boolean' | 'string_list' | 'enum' | 'secret_ref';

export interface ConnectorConfigurationField {
  readonly key: NonEmpty;
  readonly label: NonEmpty;
  readonly kind: ConnectorConfigurationFieldKind;
  readonly required: boolean;
  readonly help?: string;
  readonly defaultValue?: string | number | boolean | readonly string[];
  readonly options?: readonly string[];   // kind 'enum'
  readonly min?: number;                  // kind 'integer'
  readonly max?: number;                  // kind 'integer'
}

export interface ConnectorConfigurationIssue {
  readonly path: string;
  readonly message: string;
}

export type ConnectorConfigurationParseResult<TConfiguration> =
  | { readonly ok: true; readonly value: TConfiguration }
  | { readonly ok: false; readonly issues: readonly ConnectorConfigurationIssue[] };

export interface ConnectorConfigurationContract<TConfiguration> {
  readonly fields: readonly ConnectorConfigurationField[];
  parse(configuration: Readonly<Record<string, unknown>>): ConnectorConfigurationParseResult<TConfiguration>;
}

export interface ConnectorFactory {
  readonly connectorType: NonEmpty;
  /** Absent: the type takes no configuration the platform validates (stub, vault). */
  readonly configuration?: ConnectorConfigurationContract<unknown>;
  create(configuration: Record<string, unknown>): Promise<Connector>;
}
```

`packages/contracts/src/utils/connector-configuration.ts` — `parseConnectorConfiguration(fields, configuration)`: the one field-list-driven parser. Rules: unknown keys are issues (the repo's `.strict()` convention); a required field that is absent is an issue; `integer` must be a safe integer within `min`/`max`; `string_list` must be an array of non-empty strings without `*`; `enum` must be one of `options`; `secret_ref` must match `^(file:)?[A-Z][A-Z0-9_]{0,127}$`, the two forms the shipped `ChainedSecretSource` resolves (`file:KEY` from the secret store, bare `KEY` from the environment). `env:KEY` is written in several comments and in dashboard blueprint §3.1, but no `SecretSource` implements the prefix, so it is refused rather than accepted and never resolved; defaults are applied to absent optional fields.

Setup state, `packages/contracts/src/interfaces/index.ts`:

```ts
export type ConnectorSetupState = 'ready' | 'needs_setup';
export interface ConnectorSetupStatus {
  readonly connectorId: NonEmpty;
  readonly state: ConnectorSetupState;
  /** Machine code: 'configuration_invalid' | 'secret_unresolved' | null when ready. */
  readonly reasonCode: 'configuration_invalid' | 'secret_unresolved' | null;
  /** Operator sentence. Never contains a secret value. */
  readonly reason: string | null;
}
```

## §4. Runtime behaviour

1. **Postgres.** `@nexus/connector-postgres` exports `POSTGRES_CONFIGURATION_FIELDS`, the typed `PostgresManifestConfiguration`, `PostgresConnectorFactory.configuration`, and `postgresConfigFromManifestRecord(record, { password, payloadsRoot })` (the Mailpit package already has the equivalent). `ensurePostgresConnectors` uses them; its hand parser is deleted.
2. **Mailpit.** `MailpitConnectorFactory.configuration` is published over the shape `mailpitConfigFromManifestRecord` already parses.
3. **Bootstrap.** `ensurePostgresConnectors` / `ensureMailpitConnectors` return a `ConnectorSetupStatus` per entry instead of throwing (Law 3). A `[bootstrap] connector '<id>' needs setup: <reason>` line is logged at warn level for each.
4. **Probes.** `PostgresConnector` gains `probe()` (`SELECT 1`, bounded by `connectionTimeoutMs`) and `testConnection()` (`SELECT 1` plus existence of every `allowedTables` entry via `information_schema.tables`; read-only, no target side effect). The composition root registers a `ConnectorProbeHandler` for `postgres` and `mailpit`. Each handler builds a short-lived connector from the **saved manifest entry** and the resolved secret, so a connector can be tested before the restart that makes it live.
5. **Gate 06** is not changed.

## §5. Routes

| Route | Change |
|---|---|
| `POST /workspace/admin/setup/connectors` | `dataClass` required (one of `DATA_CLASS_ORDER`). Entry validated per Law 2. 400 `{ error: 'Validation failed', details }` on failure |
| `PUT /workspace/admin/setup/connectors/:id` | `dataClass` optional. The **merged** entry is validated per Law 2 |
| `POST .../connectors/:id/probe`, `.../test-connection` | Routes unchanged. A `postgres` handler is registered beside the `mailpit` one (Law 4), and the panel calls both routes (§6) |
| `GET /workspace/admin/setup/status` (connectors surface) | Each entry gains `dataClass`, `configuration`, `setup` (`ConnectorSetupStatus`), `secrets` (`[{ field, ref, present }]`); capabilities keyed by `connectorId`. The surface gains `connectorTypes: [{ connectorType, fields }]`. `secretFields` lists the `secret_ref` keys. Entries that need setup are listed (today only constructed ones are) |

No new route. The secret value is written with the existing `POST /workspace/admin/setup/secrets`.

## §6. Panel — `connector-setup-panel.tsx`

- Table gains a **setup** column (`ready` / `needs setup`).
- Add form: connector type is a select fed by `connectorTypes`; data class is a select; the configuration section is generated from the type's field list (one input per field, by kind). A `secret_ref` field renders the reference name plus a password box and a presence pill; saving stores the value through the secrets route, then writes the entry.
- Selected connector: **Edit** (same generated form, prefilled), **Probe**, **Test connection**, with the result shown in place. The needs-setup reason is shown in the detail.
- Validation `details` from the server are printed next to the Save button, not only the headline.

## §7. Tests (written before the code they cover)

| File | Proves |
|---|---|
| `packages/contracts/src/utils/connector-configuration.test.ts` | The field-list parser: every kind, required, defaults, unknown keys, wildcard reject, secret-ref grammar |
| `packages/connectors/postgres/postgres.configuration.test.ts` | Contract parses the shipped manifest entries; rejects each malformed field; `postgresConfigFromManifestRecord` output |
| `packages/connectors/postgres/postgres.connector.test.ts` (added cases) | `probe()` and `testConnection()` against the fake executor: healthy, unreachable, missing table |
| `packages/connectors/mailpit/mailpit.configuration.test.ts` | Contract agrees with `mailpitConfigFromManifestRecord` on the shipped entry and on each malformed field |
| `tests/api/admin-writer-connectors.test.ts` | Law 2: create without `dataClass` → 400; create/update with bad configuration → 400 with details and manifest untouched; a created entry passes `ConnectorManifestBodySchema` (J6 regression) |
| `tests/api/admin-setup-connectors-surface.test.ts` | Surface shape of §5; capabilities by `connectorId` (J4 regression); `needs_setup` entries listed; no secret value anywhere in the response |
| `tests/unit/connector-bootstrap-setup-state.test.ts` | Law 3: missing secret → no throw, no instance, `needs_setup` / `secret_unresolved`; bad configuration → `configuration_invalid`; good entry → `ready` |
| `tests/integration/admin-connector-postgres-install.integration.test.ts` | Dashboard path end to end against the dev Postgres (skips when it is not reachable): store secret → add connector → probe → test-connection → delete. The Postgres twin of `admin-mailpit-install.integration.test.ts` |
| `packages/workspace-ref/src/client/components/admin/panels/connector-setup-panel.test.tsx` | Generated form per type; secret field never renders a value; Probe / Test buttons call their routes |

## §8. Spec-stack deltas made with this amendment

**§8.1 Outline** `nexus-component-outline-v0-1-0.md` §M Connectors, appended:

> - **SETUP STATE**: each connector is `ready` or `needs_setup`. A connector whose configuration is invalid or whose secret does not resolve is not constructed; the platform still starts and NXS denies actions to that system at Gate 06. The connector type's factory owns the configuration shape; the admin dashboard, the writer and the composition root read it from there.

**§8.2 Engineering spec** §12.3.50: the `ConnectorFactory` interface text is replaced by §3 above.

**§8.3 Dashboard blueprint** §2.1: the Connectors row moves to §2.2 ("addressed by this amendment").

**§8.4 d2** (`nexus-pinned-unified`): nodes `ext_connector_cfg` (contracts: `connector-factory.ts` — `ConnectorConfigurationContract`), `pg_cfg` (`postgres.configuration.ts`), `main_probe_registry` (`nexus-main.ts` — `connectorProbeHandlers`); wires `p_connector -> c_admin_writer_api: "PUT configuration"`, `p_connector -> c_admin_writer_api: "POST secret"`, `p_connector -> route_admin_writer: "probe / test-connection"`, `nexus_main -> main_probe_registry -> route_admin_writer`, `pg_factory -> ext_connector_cfg`, `route_admin_setup -> ext_connector_cfg: "connectorTypes"`.

## §9. Out of scope

- Hot reload of the connector manifest. The restart law stays; the dashboard's missing restart control is a separate friction entry (F-06).
- The vault connector (deferred per OR-DASH).
- The same Law 3 treatment for model endpoints whose `secretRef` does not resolve (`endpoint-manifest-loader.ts` step 7). It is the other half of the first-install wall and needs its own amendment against the NVG endpoint spec; it is not smuggled in here.
