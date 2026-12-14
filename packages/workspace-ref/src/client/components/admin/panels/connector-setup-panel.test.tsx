// @vitest-environment jsdom
//
// AMEND-nexus-admin-connector-wiring-v0-1-0 §6 — ConnectorSetupPanel.
// An admin must be able to add, configure, credential, diagnose, disable,
// re-enable and remove a connector from this panel alone.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { ConnectorSetupPanel } from './connector-setup-panel.js';
import type { ConnectorConfigurationField, DashboardSurfaceStatus } from '@nexus/contracts';
import type { AdminCatalog } from '../../../admin-catalog-api.js';

const api = vi.hoisted(() => ({
  addConnector: vi.fn(),
  removeConnector: vi.fn(),
  updateConnector: vi.fn(),
  probeConnector: vi.fn(),
  testConnector: vi.fn(),
  getSecretStatus: vi.fn(),
  storeSecret: vi.fn(),
  deleteSecret: vi.fn(),
}));
vi.mock('../../../admin-writer-api.js', () => api);

const SECRET_VALUE = 'the-password-value-that-must-never-be-shown';

const POSTGRES_FIELDS: readonly ConnectorConfigurationField[] = [
  { key: 'systemType', label: 'System identifier', kind: 'string', required: true },
  { key: 'host', label: 'Host', kind: 'string', required: true },
  { key: 'port', label: 'Port', kind: 'integer', required: false, defaultValue: 5432 },
  { key: 'passwordSecretRef', label: 'Password', kind: 'secret_ref', required: true },
  { key: 'allowedTables', label: 'Allowed tables', kind: 'string_list', required: true },
];

const SALES = {
  connectorId: 'postgres-sales-finance',
  connectorType: 'postgres',
  allowedSystems: ['sales-finance'],
  dataClass: 'internal',
  configuration: {
    systemType: 'sales-finance',
    host: '127.0.0.1',
    port: 5433,
    passwordSecretRef: 'file:POSTGRES_SALES_FINANCE_PASSWORD',
    allowedTables: ['orders'],
  },
};
const WAREHOUSE = {
  connectorId: 'postgres-warehouse',
  connectorType: 'postgres',
  allowedSystems: ['warehouse'],
  dataClass: 'internal',
  configuration: {
    systemType: 'warehouse',
    host: '127.0.0.1',
    port: 5434,
    passwordSecretRef: 'file:POSTGRES_WAREHOUSE_PASSWORD',
    allowedTables: ['inventory'],
  },
};
const STUB = {
  connectorId: 'stub',
  connectorType: 'stub',
  allowedSystems: ['stub'],
  dataClass: 'public',
  configuration: {},
};
const VAULT_DISABLED = {
  connectorId: 'vault',
  connectorType: 'vault',
  allowedSystems: ['vault'],
  dataClass: 'confidential',
  configuration: {},
  enabled: false,
};

const READY = { state: 'ready', reasonCode: null, reason: null };

const SURFACE: DashboardSurfaceStatus = {
  surfaceId: 'connectors_targets',
  title: 'Connectors & Target Systems',
  category: 'connectors_targets',
  state: 'partial',
  sourcePaths: ['config/connectors/connectors.v1.yaml'],
  currentConfiguredValue: {
    entries: [
      { ...STUB, enabled: true, capabilities: ['read:record:single'], setup: READY },
      { ...SALES, enabled: true, capabilities: ['search:data', 'query:data'], setup: READY },
      {
        ...WAREHOUSE,
        enabled: true,
        capabilities: [],
        setup: {
          state: 'needs_setup',
          reasonCode: 'secret_unresolved',
          reason: "secret 'file:POSTGRES_WAREHOUSE_PASSWORD' is not set.",
        },
      },
    ],
    connectorTypes: [
      { connectorType: 'stub', fields: [] },
      { connectorType: 'postgres', fields: POSTGRES_FIELDS },
    ],
  },
  secretFields: [],
  blockers: [],
  evidence: [],
  allowedActions: ['view', 'test', 'mutate_available'],
};

const CATALOG = {
  allConnectors: [
    { ...STUB, enabled: true },
    { ...SALES, enabled: true },
    { ...WAREHOUSE, enabled: true },
    VAULT_DISABLED,
  ],
} as unknown as AdminCatalog;

function renderPanel(elevated = true): { reload: ReturnType<typeof vi.fn> } {
  const reload = vi.fn();
  render(
    <ConnectorSetupPanel
      data={SURFACE}
      catalog={CATALOG}
      onCatalogReload={reload}
      {...(elevated ? { elevatedSessionId: 'elev-1' } : {})}
    />
  );
  return { reload };
}

function selectRow(connectorId: string): void {
  fireEvent.click(screen.getAllByText(connectorId)[0]!);
}

beforeEach(() => {
  api.addConnector.mockResolvedValue({ ok: true, data: {} });
  api.updateConnector.mockResolvedValue({ ok: true, data: {} });
  api.removeConnector.mockResolvedValue({ ok: true, data: {} });
  api.storeSecret.mockResolvedValue({ ok: true, data: {} });
  api.deleteSecret.mockResolvedValue({ ok: true, data: {} });
  api.getSecretStatus.mockResolvedValue({
    ok: true,
    data: {
      keys: [{ keyName: 'POSTGRES_SALES_FINANCE_PASSWORD', present: true, source: 'file' }],
      storageLabel: 'keys/secrets.json',
    },
  });
});

afterEach(() => {
  cleanup();
  for (const mock of Object.values(api)) mock.mockReset();
});

describe('ConnectorSetupPanel — what is listed', () => {
  it('lists the saved manifest, including a disabled connector, with each one’s state', () => {
    renderPanel();
    const table = screen.getByRole('table');
    expect(within(table).getByText('postgres-sales-finance')).toBeTruthy();
    // 'vault' is the row's id, its kind and its system.
    expect(table.querySelector('[data-row-id="vault"]')).toBeTruthy();
    expect(within(table).getAllByText('ready').length).toBe(2);
    expect(within(table).getByText('needs setup')).toBeTruthy();
    expect(within(table).getByText('disabled')).toBeTruthy();
  });

  it('says why a connector needs setup', () => {
    renderPanel();
    selectRow('postgres-warehouse');
    expect(screen.getByText(/secret 'file:POSTGRES_WAREHOUSE_PASSWORD' is not set\./)).toBeTruthy();
  });

  it('shows the capabilities the selected connector reports', () => {
    renderPanel();
    selectRow('postgres-sales-finance');
    expect(screen.getByText('search:data')).toBeTruthy();
    expect(screen.getByText('query:data')).toBeTruthy();
  });

  it('offers no write or diagnostic action without an elevated session', () => {
    renderPanel(false);
    const add = screen.getByRole('button', { name: /add connector/i }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /^probe$/i })).toBeNull();
  });
});

describe('ConnectorSetupPanel — add', () => {
  function openAddPostgres(): void {
    fireEvent.click(screen.getByRole('button', { name: /add connector/i }));
    fireEvent.change(screen.getByLabelText(/connector type/i), { target: { value: 'postgres' } });
  }

  function fillPostgres(): void {
    fireEvent.change(screen.getByLabelText(/connector id/i), { target: { value: 'postgres-hr' } });
    fireEvent.change(screen.getByLabelText(/allowed systems/i), { target: { value: 'hr' } });
    fireEvent.change(screen.getByLabelText(/data class/i), { target: { value: 'confidential' } });
    fireEvent.change(screen.getByLabelText(/system identifier/i), { target: { value: 'hr' } });
    fireEvent.change(screen.getByLabelText(/^host/i), { target: { value: 'db.internal' } });
    fireEvent.change(screen.getByLabelText(/^port/i), { target: { value: '5435' } });
    fireEvent.change(screen.getByLabelText(/password — secret reference/i), {
      target: { value: 'file:POSTGRES_HR_PASSWORD' },
    });
    fireEvent.change(screen.getByLabelText(/allowed tables/i), {
      target: { value: 'employees, departments' },
    });
  }

  it('offers the registered connector types and builds the form from the chosen type’s fields', () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: /add connector/i }));
    const type = screen.getByLabelText(/connector type/i) as HTMLSelectElement;
    expect([...type.options].map(o => o.value)).toEqual(['stub', 'postgres']);
    expect(screen.queryByLabelText(/^host/i)).toBeNull();
    fireEvent.change(type, { target: { value: 'postgres' } });
    expect(screen.getByLabelText(/^host/i)).toBeTruthy();
    expect((screen.getByLabelText(/^port/i) as HTMLInputElement).value).toBe('5432');
  });

  it('sends the whole entry: data class and a typed configuration', async () => {
    const { reload } = renderPanel();
    openAddPostgres();
    fillPostgres();
    fireEvent.click(screen.getByRole('button', { name: /save connector/i }));
    await waitFor(() => expect(api.addConnector).toHaveBeenCalledTimes(1));
    expect(api.addConnector).toHaveBeenCalledWith('elev-1', {
      connectorId: 'postgres-hr',
      connectorType: 'postgres',
      allowedSystems: ['hr'],
      dataClass: 'confidential',
      enabled: true,
      configuration: {
        systemType: 'hr',
        host: 'db.internal',
        port: 5435,
        passwordSecretRef: 'file:POSTGRES_HR_PASSWORD',
        allowedTables: ['employees', 'departments'],
      },
    });
    expect(api.storeSecret).not.toHaveBeenCalled();
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(screen.getByText(/postgres-hr saved\. Restart Nexus to load it\./i)).toBeTruthy();
  });

  it('stores a typed secret value under the referenced name before saving, and never shows it', async () => {
    renderPanel();
    openAddPostgres();
    fillPostgres();
    const value = screen.getByLabelText(/password — new value/i) as HTMLInputElement;
    expect(value.type).toBe('password');
    fireEvent.change(value, { target: { value: SECRET_VALUE } });
    fireEvent.click(screen.getByRole('button', { name: /save connector/i }));
    await waitFor(() => expect(api.addConnector).toHaveBeenCalledTimes(1));
    expect(api.storeSecret).toHaveBeenCalledWith('elev-1', 'POSTGRES_HR_PASSWORD', SECRET_VALUE);
    expect(api.storeSecret.mock.invocationCallOrder[0]!).toBeLessThan(
      api.addConnector.mock.invocationCallOrder[0]!
    );
    expect(JSON.stringify(api.addConnector.mock.calls)).not.toContain(SECRET_VALUE);
    expect(document.body.textContent).not.toContain(SECRET_VALUE);
  });

  it('does not save the connector when the secret could not be stored', async () => {
    api.storeSecret.mockResolvedValue({ ok: false, error: 'vault key unreadable' });
    renderPanel();
    openAddPostgres();
    fillPostgres();
    fireEvent.change(screen.getByLabelText(/password — new value/i), {
      target: { value: SECRET_VALUE },
    });
    fireEvent.click(screen.getByRole('button', { name: /save connector/i }));
    await waitFor(() => expect(screen.getByText(/vault key unreadable/)).toBeTruthy());
    expect(api.addConnector).not.toHaveBeenCalled();
  });

  it('prints every reason the server refused the entry, and keeps the form open', async () => {
    api.addConnector.mockResolvedValue({
      ok: false,
      error: 'Validation failed',
      details: [
        { path: 'configuration.port', message: 'must be <= 65535' },
        { path: 'configuration.allowedTables.0', message: 'wildcard (*) not permitted' },
      ],
    });
    renderPanel();
    openAddPostgres();
    fillPostgres();
    fireEvent.click(screen.getByRole('button', { name: /save connector/i }));
    await waitFor(() => expect(screen.getByText(/Validation failed/)).toBeTruthy());
    expect(screen.getByText('configuration.port: must be <= 65535')).toBeTruthy();
    expect(
      screen.getByText('configuration.allowedTables.0: wildcard (*) not permitted')
    ).toBeTruthy();
    expect((screen.getByLabelText(/connector id/i) as HTMLInputElement).value).toBe('postgres-hr');
  });

  it('shows whether the referenced secret is set', async () => {
    renderPanel();
    openAddPostgres();
    fireEvent.change(screen.getByLabelText(/password — secret reference/i), {
      target: { value: 'file:POSTGRES_SALES_FINANCE_PASSWORD' },
    });
    await waitFor(() => expect(screen.getByLabelText('Secret status: present')).toBeTruthy());
    fireEvent.change(screen.getByLabelText(/password — secret reference/i), {
      target: { value: 'file:POSTGRES_HR_PASSWORD' },
    });
    expect(screen.getByLabelText('Secret status: missing')).toBeTruthy();
  });
});

describe('ConnectorSetupPanel — removing a stored secret value', () => {
  function openWithRef(ref: string): void {
    fireEvent.click(screen.getByRole('button', { name: /add connector/i }));
    fireEvent.change(screen.getByLabelText(/connector type/i), { target: { value: 'postgres' } });
    fireEvent.change(screen.getByLabelText(/password — secret reference/i), {
      target: { value: ref },
    });
  }

  it('removes the stored value only after a second, explicit confirmation', async () => {
    renderPanel();
    openWithRef('file:POSTGRES_SALES_FINANCE_PASSWORD');
    const remove = await screen.findByRole('button', { name: /^remove stored value$/i });
    fireEvent.click(remove);
    expect(api.deleteSecret).not.toHaveBeenCalled();
    const statusCalls = api.getSecretStatus.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: /^confirm remove$/i }));
    await waitFor(() =>
      expect(api.deleteSecret).toHaveBeenCalledWith('elev-1', 'POSTGRES_SALES_FINANCE_PASSWORD')
    );
    await waitFor(() => expect(api.getSecretStatus.mock.calls.length).toBeGreaterThan(statusCalls));
  });

  it('is not offered when no value is stored under the reference', async () => {
    renderPanel();
    openWithRef('file:POSTGRES_HR_PASSWORD');
    await waitFor(() => expect(screen.getByLabelText('Secret status: missing')).toBeTruthy());
    expect(screen.queryByRole('button', { name: /^remove stored value$/i })).toBeNull();
  });

  it('shows the reason when the value could not be removed', async () => {
    api.deleteSecret.mockResolvedValue({ ok: false, error: 'secret store is read-only' });
    renderPanel();
    openWithRef('file:POSTGRES_SALES_FINANCE_PASSWORD');
    fireEvent.click(await screen.findByRole('button', { name: /^remove stored value$/i }));
    fireEvent.click(screen.getByRole('button', { name: /^confirm remove$/i }));
    await waitFor(() => expect(screen.getByText(/secret store is read-only/)).toBeTruthy());
  });
});

describe('ConnectorSetupPanel — edit, enable, delete', () => {
  it('edits a saved connector: the form starts from its saved values', async () => {
    renderPanel();
    selectRow('postgres-warehouse');
    fireEvent.click(screen.getByRole('button', { name: /^edit$/i }));
    expect((screen.getByLabelText(/^port/i) as HTMLInputElement).value).toBe('5434');
    expect((screen.getByLabelText(/connector id/i) as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/^port/i), { target: { value: '5440' } });
    fireEvent.click(screen.getByRole('button', { name: /save connector/i }));
    await waitFor(() => expect(api.updateConnector).toHaveBeenCalledTimes(1));
    expect(api.updateConnector).toHaveBeenCalledWith('elev-1', 'postgres-warehouse', {
      allowedSystems: ['warehouse'],
      dataClass: 'internal',
      configuration: { ...WAREHOUSE.configuration, port: 5440 },
    });
  });

  it('can set a missing secret from the edit form without changing the entry', async () => {
    renderPanel();
    selectRow('postgres-warehouse');
    fireEvent.click(screen.getByRole('button', { name: /^edit$/i }));
    fireEvent.change(screen.getByLabelText(/password — new value/i), {
      target: { value: SECRET_VALUE },
    });
    fireEvent.click(screen.getByRole('button', { name: /save connector/i }));
    await waitFor(() => expect(api.updateConnector).toHaveBeenCalledTimes(1));
    expect(api.storeSecret).toHaveBeenCalledWith(
      'elev-1',
      'POSTGRES_WAREHOUSE_PASSWORD',
      SECRET_VALUE
    );
  });

  it('re-enables a disabled connector', async () => {
    renderPanel();
    selectRow('vault');
    fireEvent.click(screen.getByRole('button', { name: /^enable$/i }));
    await waitFor(() =>
      expect(api.updateConnector).toHaveBeenCalledWith('elev-1', 'vault', { enabled: true })
    );
  });

  it('disables an enabled connector', async () => {
    renderPanel();
    selectRow('postgres-sales-finance');
    fireEvent.click(screen.getByRole('button', { name: /^disable$/i }));
    await waitFor(() =>
      expect(api.updateConnector).toHaveBeenCalledWith('elev-1', 'postgres-sales-finance', {
        enabled: false,
      })
    );
  });

  it('deletes the selected connector only after a second, explicit confirmation', async () => {
    renderPanel();
    selectRow('postgres-sales-finance');
    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }));
    expect(api.removeConnector).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /^confirm delete$/i }));
    await waitFor(() =>
      expect(api.removeConnector).toHaveBeenCalledWith('elev-1', 'postgres-sales-finance')
    );
  });
});

describe('ConnectorSetupPanel — diagnostics', () => {
  it('probes the selected connector and shows the result', async () => {
    api.probeConnector.mockResolvedValue({
      ok: true,
      data: {
        probedAt: '2026-12-14T20:00:00.000Z',
        connectorId: 'postgres-sales-finance',
        connectorType: 'postgres',
        healthy: true,
        detail: { latencyMs: 4 },
      },
    });
    renderPanel();
    selectRow('postgres-sales-finance');
    fireEvent.click(screen.getByRole('button', { name: /^probe$/i }));
    await waitFor(() => expect(screen.getByText(/Probe: healthy/)).toBeTruthy());
    expect(api.probeConnector).toHaveBeenCalledWith('elev-1', 'postgres-sales-finance');
    expect(screen.getByText(/latencyMs/)).toBeTruthy();
  });

  it('shows why a probe is unhealthy', async () => {
    api.probeConnector.mockResolvedValue({
      ok: true,
      data: {
        probedAt: '2026-12-14T20:00:00.000Z',
        connectorId: 'postgres-warehouse',
        connectorType: 'postgres',
        healthy: false,
        detail: { reasonCode: 'secret_unresolved', reason: 'secret is not set' },
      },
    });
    renderPanel();
    selectRow('postgres-warehouse');
    fireEvent.click(screen.getByRole('button', { name: /^probe$/i }));
    await waitFor(() => expect(screen.getByText(/Probe: unhealthy/)).toBeTruthy());
    expect(screen.getByText(/secret_unresolved/)).toBeTruthy();
  });

  it('runs a connection test and shows a failing result with its detail', async () => {
    api.testConnector.mockResolvedValue({
      ok: false,
      data: {
        probedAt: '2026-12-14T20:00:00.000Z',
        connectorId: 'postgres-sales-finance',
        connectorType: 'postgres',
        ok: false,
        runId: 'r1',
        detail: { missingTables: ['no_such_table'] },
        error: 'allow-listed tables not found: no_such_table',
      },
    });
    renderPanel();
    selectRow('postgres-sales-finance');
    fireEvent.click(screen.getByRole('button', { name: /test connection/i }));
    await waitFor(() => expect(screen.getByText(/Connection test: failed/)).toBeTruthy());
    expect(screen.getByText(/allow-listed tables not found: no_such_table/)).toBeTruthy();
  });

  it('shows the error when a diagnostic cannot run at all', async () => {
    api.probeConnector.mockResolvedValue({ ok: false, error: 'No probe handler for type stub' });
    renderPanel();
    selectRow('stub');
    fireEvent.click(screen.getByRole('button', { name: /^probe$/i }));
    await waitFor(() => expect(screen.getByText(/No probe handler for type stub/)).toBeTruthy());
  });
});
