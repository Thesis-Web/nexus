// packages/workspace-ref/src/client/components/admin/panels/connector-form-model.ts
//
// AMEND-nexus-admin-connector-wiring-v0-1-0 §6 — the logic behind the
// connector panel, kept free of React so it can be tested without a DOM.
//
// Two jobs:
//
//  1. Rows. The panel lists the SAVED connector manifest (admin catalog
//     `allConnectors`: every entry, disabled ones and ones added since boot
//     included) joined by connectorId to what the running platform LOADED
//     (the connectors surface). A manifest write needs a restart, so the two
//     can differ; each row says which state it is in.
//
//  2. Forms. A connector type's configuration form is generated from the
//     field list its factory publishes (Law 1). These helpers move values
//     between a saved configuration and the form's text / checkbox inputs.
//     They do NOT validate: the server's contract is the one statement of
//     what is valid, and its issues are printed next to the form.

import type {
  ConnectorConfigurationField,
  ConnectorConfigurationIssue,
  ConnectorSetupReasonCode,
} from '@nexus/contracts';

// ── Rows ────────────────────────────────────────────────────────────────────

/** A connector entry as the connectors surface reports it (loaded at boot). */
export interface LoadedConnectorEntry {
  readonly connectorId: string;
  readonly connectorType: string;
  readonly allowedSystems: readonly string[];
  readonly dataClass: string;
  readonly configuration: Readonly<Record<string, unknown>>;
  readonly capabilities: readonly string[];
  readonly setup:
    | { readonly state: 'ready'; readonly reasonCode: null; readonly reason: null }
    | {
        readonly state: 'needs_setup';
        readonly reasonCode: ConnectorSetupReasonCode;
        readonly reason: string;
        readonly issues?: readonly ConnectorConfigurationIssue[];
      };
}

export type ConnectorRuntimeState =
  | { readonly kind: 'ready' }
  | {
      readonly kind: 'needs_setup';
      readonly reasonCode: ConnectorSetupReasonCode;
      readonly reason: string;
      readonly issues?: readonly ConnectorConfigurationIssue[];
    }
  | { readonly kind: 'disabled' }
  /** The saved manifest and the running platform differ until a restart. */
  | { readonly kind: 'restart_required'; readonly note: string };

export interface ConnectorRow {
  readonly connectorId: string;
  readonly connectorType: string;
  readonly allowedSystems: readonly string[];
  readonly dataClass: string;
  readonly configuration: Readonly<Record<string, unknown>>;
  /** Enabled in the saved manifest. */
  readonly enabled: boolean;
  /** False once the entry is deleted from the saved manifest. */
  readonly saved: boolean;
  readonly runtime: ConnectorRuntimeState;
  readonly capabilities: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/** Structural equality over JSON values; object key order does not matter. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => sameJson(item, b[i]));
  }
  if (isRecord(a) && isRecord(b)) {
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && sameJson(a[key], b[key]))
    );
  }
  return false;
}

function loadedRuntime(loaded: LoadedConnectorEntry): ConnectorRuntimeState {
  if (loaded.setup.state === 'ready') return { kind: 'ready' };
  return {
    kind: 'needs_setup',
    reasonCode: loaded.setup.reasonCode,
    reason: loaded.setup.reason,
    ...(loaded.setup.issues !== undefined ? { issues: loaded.setup.issues } : {}),
  };
}

function rowFromLoaded(loaded: LoadedConnectorEntry, runtime: ConnectorRuntimeState): ConnectorRow {
  return {
    connectorId: loaded.connectorId,
    connectorType: loaded.connectorType,
    allowedSystems: loaded.allowedSystems,
    dataClass: loaded.dataClass,
    configuration: loaded.configuration,
    enabled: true,
    saved: runtime.kind !== 'restart_required',
    runtime,
    capabilities: loaded.capabilities,
  };
}

/**
 * @param saved  Raw entries of the saved connector manifest, or null when
 *               the admin catalog has not loaded (then only what is running
 *               can be shown).
 * @param loaded Entries of the connectors surface.
 */
export function joinConnectorRows(
  saved: ReadonlyArray<Readonly<Record<string, unknown>>> | null,
  loaded: readonly LoadedConnectorEntry[]
): ConnectorRow[] {
  if (saved === null) return loaded.map(entry => rowFromLoaded(entry, loadedRuntime(entry)));

  const loadedById = new Map(loaded.map(entry => [entry.connectorId, entry]));
  const rows: ConnectorRow[] = [];
  const savedIds = new Set<string>();

  for (const entry of saved) {
    const connectorId = entry['connectorId'];
    if (typeof connectorId !== 'string') continue;
    savedIds.add(connectorId);
    const row = {
      connectorId,
      connectorType: typeof entry['connectorType'] === 'string' ? entry['connectorType'] : '',
      allowedSystems: stringList(entry['allowedSystems']),
      dataClass: typeof entry['dataClass'] === 'string' ? entry['dataClass'] : '',
      configuration: isRecord(entry['configuration']) ? entry['configuration'] : {},
      enabled: entry['enabled'] === true,
      saved: true,
    };
    const running = loadedById.get(connectorId);
    let runtime: ConnectorRuntimeState;
    if (!row.enabled) {
      runtime =
        running === undefined
          ? { kind: 'disabled' }
          : { kind: 'restart_required', note: 'Disabled. Still running until the restart.' };
    } else if (running === undefined) {
      runtime = { kind: 'restart_required', note: 'Saved. Restart to load it.' };
    } else if (
      running.connectorType !== row.connectorType ||
      running.dataClass !== row.dataClass ||
      !sameJson(running.allowedSystems, row.allowedSystems) ||
      !sameJson(running.configuration, row.configuration)
    ) {
      runtime = { kind: 'restart_required', note: 'Edited. Restart to apply the change.' };
    } else {
      runtime = loadedRuntime(running);
    }
    rows.push({ ...row, runtime, capabilities: running?.capabilities ?? [] });
  }

  for (const entry of loaded) {
    if (savedIds.has(entry.connectorId)) continue;
    rows.push(
      rowFromLoaded(entry, {
        kind: 'restart_required',
        note: 'Deleted. Still running until the restart.',
      })
    );
  }
  return rows;
}

// ── Forms ───────────────────────────────────────────────────────────────────

/** One form input per configuration field: text for most kinds, a checkbox for boolean. */
export type ConnectorFormValues = Readonly<Record<string, string | boolean>>;

/** Split a comma- or line-separated list; trim; drop empties. */
export function parseList(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map(item => item.trim())
    .filter(item => item.length > 0);
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return stringList(value).join(', ');
  return '';
}

/** The form's starting values: the saved value, else the field's default, else empty. */
export function formValuesFromConfiguration(
  fields: readonly ConnectorConfigurationField[],
  configuration: Readonly<Record<string, unknown>>
): ConnectorFormValues {
  const values: Record<string, string | boolean> = {};
  for (const field of fields) {
    const current = configuration[field.key] ?? field.defaultValue;
    values[field.key] = field.kind === 'boolean' ? current === true : textOf(current);
  }
  return values;
}

/**
 * The configuration to send. Values are typed by field kind; an optional
 * field left empty is left out so the server applies its default. Nothing is
 * rejected here: text that is not a whole number is sent as typed, and an
 * empty required list is sent empty, so the server's contract reports the
 * problem in its own words.
 */
export function configurationFromFormValues(
  fields: readonly ConnectorConfigurationField[],
  values: ConnectorFormValues
): Record<string, unknown> {
  const configuration: Record<string, unknown> = {};
  for (const field of fields) {
    const value = values[field.key];
    if (field.kind === 'boolean') {
      configuration[field.key] = value === true;
      continue;
    }
    const text = typeof value === 'string' ? value.trim() : '';
    if (field.kind === 'string_list') {
      const list = parseList(text);
      if (list.length > 0 || field.required) configuration[field.key] = list;
      continue;
    }
    if (text.length === 0) continue;
    configuration[field.key] =
      field.kind === 'integer' && /^-?\d+$/.test(text) ? Number(text) : text;
  }
  return configuration;
}
