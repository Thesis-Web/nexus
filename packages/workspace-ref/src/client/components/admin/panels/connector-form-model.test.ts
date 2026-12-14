// AMEND-nexus-admin-connector-wiring-v0-1-0 §6 — the logic behind the
// connector panel, tested without a DOM.

import { describe, it, expect } from 'vitest';
import type { ConnectorConfigurationField } from '@nexus/contracts';
import {
  configurationFromFormValues,
  formValuesFromConfiguration,
  joinConnectorRows,
  parseList,
  type LoadedConnectorEntry,
} from './connector-form-model.js';

const FIELDS: readonly ConnectorConfigurationField[] = [
  { key: 'systemType', label: 'System identifier', kind: 'string', required: true },
  { key: 'host', label: 'Host', kind: 'string', required: true },
  { key: 'port', label: 'Port', kind: 'integer', required: false, defaultValue: 5432 },
  { key: 'ssl', label: 'TLS', kind: 'boolean', required: false, defaultValue: false },
  { key: 'allowedTables', label: 'Allowed tables', kind: 'string_list', required: true },
  { key: 'notes', label: 'Notes', kind: 'string_list', required: false },
  {
    key: 'tlsMode',
    label: 'TLS mode',
    kind: 'enum',
    required: false,
    options: ['none', 'tls'],
    defaultValue: 'none',
  },
  { key: 'passwordSecretRef', label: 'Password', kind: 'secret_ref', required: true },
  { key: 'maxRows', label: 'Max rows', kind: 'integer', required: false },
];

describe('parseList', () => {
  it('splits on commas and new lines, trims, and drops empties', () => {
    expect(parseList(' a, b\n c ,,\n')).toEqual(['a', 'b', 'c']);
    expect(parseList('')).toEqual([]);
  });
});

describe('formValuesFromConfiguration', () => {
  it('starts a new connector from the field defaults', () => {
    expect(formValuesFromConfiguration(FIELDS, {})).toEqual({
      systemType: '',
      host: '',
      port: '5432',
      ssl: false,
      allowedTables: '',
      notes: '',
      tlsMode: 'none',
      passwordSecretRef: '',
      maxRows: '',
    });
  });

  it('shows the saved values of an existing connector', () => {
    const values = formValuesFromConfiguration(FIELDS, {
      systemType: 'warehouse',
      host: 'db.internal',
      port: 5434,
      ssl: true,
      allowedTables: ['inventory', 'shipments'],
      tlsMode: 'tls',
      passwordSecretRef: 'file:POSTGRES_WAREHOUSE_PASSWORD',
    });
    expect(values).toMatchObject({
      systemType: 'warehouse',
      port: '5434',
      ssl: true,
      allowedTables: 'inventory, shipments',
      tlsMode: 'tls',
      passwordSecretRef: 'file:POSTGRES_WAREHOUSE_PASSWORD',
    });
  });
});

describe('configurationFromFormValues', () => {
  const filled = {
    systemType: ' warehouse ',
    host: 'db.internal',
    port: '5434',
    ssl: true,
    allowedTables: 'inventory, shipments',
    notes: '',
    tlsMode: 'none',
    passwordSecretRef: 'file:POSTGRES_WAREHOUSE_PASSWORD',
    maxRows: '',
  };

  it('types each value by its field kind and leaves empty optional fields out', () => {
    expect(configurationFromFormValues(FIELDS, filled)).toEqual({
      systemType: 'warehouse',
      host: 'db.internal',
      port: 5434,
      ssl: true,
      allowedTables: ['inventory', 'shipments'],
      tlsMode: 'none',
      passwordSecretRef: 'file:POSTGRES_WAREHOUSE_PASSWORD',
    });
  });

  it('round-trips a saved configuration unchanged', () => {
    const saved = {
      systemType: 'warehouse',
      host: 'db.internal',
      port: 5434,
      ssl: false,
      allowedTables: ['inventory'],
      tlsMode: 'tls',
      passwordSecretRef: 'file:POSTGRES_WAREHOUSE_PASSWORD',
      maxRows: 100,
    };
    expect(configurationFromFormValues(FIELDS, formValuesFromConfiguration(FIELDS, saved))).toEqual(
      saved
    );
  });

  it('passes a non-numeric integer through as typed, so the server names the problem', () => {
    const configuration = configurationFromFormValues(FIELDS, { ...filled, port: '54x4' });
    expect(configuration['port']).toBe('54x4');
  });

  it('sends an empty required list as an empty list, not as a missing field', () => {
    const configuration = configurationFromFormValues(FIELDS, { ...filled, allowedTables: ' ' });
    expect(configuration['allowedTables']).toEqual([]);
  });
});

describe('joinConnectorRows — the saved manifest joined to what is running', () => {
  const loadedReady: LoadedConnectorEntry = {
    connectorId: 'postgres-warehouse',
    connectorType: 'postgres',
    allowedSystems: ['warehouse'],
    dataClass: 'internal',
    configuration: { systemType: 'warehouse', port: 5434 },
    capabilities: ['search:data'],
    setup: { state: 'ready', reasonCode: null, reason: null },
  };
  const savedSame = {
    connectorId: 'postgres-warehouse',
    connectorType: 'postgres',
    allowedSystems: ['warehouse'],
    dataClass: 'internal',
    configuration: { port: 5434, systemType: 'warehouse' },
    enabled: true,
  };

  it('is ready when the saved entry is the loaded one and it was built', () => {
    const [row] = joinConnectorRows([savedSame], [loadedReady]);
    expect(row!.runtime).toEqual({ kind: 'ready' });
    expect(row!.capabilities).toEqual(['search:data']);
    expect(row!.enabled).toBe(true);
  });

  it('carries the needs-setup reason of a loaded connector that was not built', () => {
    const [row] = joinConnectorRows(
      [savedSame],
      [
        {
          ...loadedReady,
          capabilities: [],
          setup: {
            state: 'needs_setup',
            reasonCode: 'secret_unresolved',
            reason: "secret 'file:X' is not set.",
          },
        },
      ]
    );
    expect(row!.runtime).toEqual({
      kind: 'needs_setup',
      reasonCode: 'secret_unresolved',
      reason: "secret 'file:X' is not set.",
    });
  });

  it('asks for a restart when a saved entry is not loaded yet', () => {
    const [row] = joinConnectorRows([savedSame], []);
    expect(row!.runtime).toEqual({ kind: 'restart_required', note: 'Saved. Restart to load it.' });
  });

  it('asks for a restart when the saved entry differs from the loaded one', () => {
    const [row] = joinConnectorRows(
      [{ ...savedSame, configuration: { systemType: 'warehouse', port: 5440 } }],
      [loadedReady]
    );
    expect(row!.runtime).toEqual({
      kind: 'restart_required',
      note: 'Edited. Restart to apply the change.',
    });
    // The row shows what is saved, which is what the admin is editing.
    expect(row!.configuration).toEqual({ systemType: 'warehouse', port: 5440 });
  });

  it('shows a disabled entry, so it can be enabled again', () => {
    const [row] = joinConnectorRows([{ ...savedSame, enabled: false }], []);
    expect(row!.enabled).toBe(false);
    expect(row!.runtime).toEqual({ kind: 'disabled' });
  });

  it('says a disabled entry is still running until the restart', () => {
    const [row] = joinConnectorRows([{ ...savedSame, enabled: false }], [loadedReady]);
    expect(row!.runtime).toEqual({
      kind: 'restart_required',
      note: 'Disabled. Still running until the restart.',
    });
  });

  it('keeps a loaded connector that was deleted from the saved manifest, until the restart', () => {
    const [row] = joinConnectorRows([], [loadedReady]);
    expect(row!.runtime).toEqual({
      kind: 'restart_required',
      note: 'Deleted. Still running until the restart.',
    });
  });

  it('falls back to the loaded entries when the saved manifest is not available', () => {
    const rows = joinConnectorRows(null, [loadedReady]);
    expect(rows.map(r => [r.connectorId, r.runtime.kind])).toEqual([
      ['postgres-warehouse', 'ready'],
    ]);
  });
});
