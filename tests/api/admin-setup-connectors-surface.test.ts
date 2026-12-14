/**
 * Connectors surface of GET /workspace/admin/setup/status — unit tests
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §5, Laws 5 and 6.
 *
 * The admin dashboard renders this projection and nothing else, so what an
 * admin can see about a connector is exactly what is asserted here.
 */
import { describe, it, expect } from 'vitest';
import type {
  ConnectorConfigurationField,
  ConnectorSetupStatus,
  DataClass,
  NonEmpty,
} from '@nexus/contracts';
import { __test } from '../../packages/interfaces/api/src/routes/admin-setup.js';
import type { AdminSetupRouteDeps } from '../../packages/interfaces/api/src/routes/admin-setup.js';

const { composeConnectorsSurface } = __test;

type ConnectorRecords = NonNullable<AdminSetupRouteDeps['connectorRecords']>;

const RECORDS: ConnectorRecords = [
  {
    connectorId: 'stub' as NonEmpty,
    connectorType: 'stub' as NonEmpty,
    allowedSystems: ['stub'],
    dataClass: 'public' as DataClass,
    configuration: {},
  },
  {
    connectorId: 'postgres-sales-finance' as NonEmpty,
    connectorType: 'postgres' as NonEmpty,
    allowedSystems: ['sales-finance'],
    dataClass: 'internal' as DataClass,
    configuration: {
      systemType: 'sales-finance',
      host: '127.0.0.1',
      port: 5433,
      passwordSecretRef: 'file:POSTGRES_SALES_FINANCE_PASSWORD',
      allowedTables: ['orders'],
    },
  },
  {
    connectorId: 'postgres-warehouse' as NonEmpty,
    connectorType: 'postgres' as NonEmpty,
    allowedSystems: ['warehouse'],
    dataClass: 'internal' as DataClass,
    configuration: {
      systemType: 'warehouse',
      host: '127.0.0.1',
      port: 5434,
      passwordSecretRef: 'file:POSTGRES_WAREHOUSE_PASSWORD',
      allowedTables: ['inventory'],
    },
  },
];

const READY: ConnectorSetupStatus = {
  connectorId: 'postgres-sales-finance' as NonEmpty,
  connectorType: 'postgres' as NonEmpty,
  state: 'ready',
  reasonCode: null,
  reason: null,
};

const NEEDS_SETUP: ConnectorSetupStatus = {
  connectorId: 'postgres-warehouse' as NonEmpty,
  connectorType: 'postgres' as NonEmpty,
  state: 'needs_setup',
  reasonCode: 'secret_unresolved',
  reason: "secret 'file:POSTGRES_WAREHOUSE_PASSWORD' is not set.",
};

const POSTGRES_FIELDS: readonly ConnectorConfigurationField[] = [
  { key: 'host' as NonEmpty, label: 'Host' as NonEmpty, kind: 'string', required: true },
  {
    key: 'passwordSecretRef' as NonEmpty,
    label: 'Password' as NonEmpty,
    kind: 'secret_ref',
    required: true,
  },
];

function deps(overrides: Partial<AdminSetupRouteDeps> = {}): AdminSetupRouteDeps {
  return {
    connectorRecords: RECORDS,
    connectorSetupStatuses: [READY, NEEDS_SETUP],
    connectorCapabilities: new Map<string, readonly string[]>([
      ['stub', ['read:record:single']],
      ['postgres-sales-finance', ['read:record:single', 'search:data']],
    ]),
    connectorTypes: [
      { connectorType: 'stub', fields: [] },
      { connectorType: 'postgres', fields: POSTGRES_FIELDS },
    ],
    ...overrides,
  };
}

interface SurfaceEntry {
  readonly connectorId: string;
  readonly connectorType: string;
  readonly dataClass: string;
  readonly configuration: Record<string, unknown>;
  readonly capabilities: readonly string[];
  readonly setup: {
    readonly state: string;
    readonly reasonCode: string | null;
    readonly reason: string | null;
  };
}

function entriesOf(d: AdminSetupRouteDeps): SurfaceEntry[] {
  return composeConnectorsSurface(d).currentConfiguredValue['entries'] as SurfaceEntry[];
}

describe('connectors surface — what an admin can see about a connector', () => {
  it('shows each entry’s data class and configuration', () => {
    const [, sales] = entriesOf(deps());
    expect(sales!.dataClass).toBe('internal');
    expect(sales!.configuration).toEqual(RECORDS[1]!.configuration);
  });

  it('looks capabilities up by connectorId, not by connector type (Law 5)', () => {
    const [stub, sales, warehouse] = entriesOf(deps());
    expect(stub!.capabilities).toEqual(['read:record:single']);
    expect(sales!.capabilities).toEqual(['read:record:single', 'search:data']);
    // Not built (needs setup), so it reports nothing — and must not
    // inherit the capabilities of the other postgres connector.
    expect(warehouse!.capabilities).toEqual([]);
  });

  it('carries the setup status per connector, defaulting to ready when none is supplied', () => {
    const [stub, sales, warehouse] = entriesOf(deps());
    expect(stub!.setup).toEqual({ state: 'ready', reasonCode: null, reason: null });
    expect(sales!.setup).toEqual({ state: 'ready', reasonCode: null, reason: null });
    expect(warehouse!.setup).toEqual({
      state: 'needs_setup',
      reasonCode: 'secret_unresolved',
      reason: "secret 'file:POSTGRES_WAREHOUSE_PASSWORD' is not set.",
    });
  });

  it('is partial, with one blocker per connector that needs setup', () => {
    const surface = composeConnectorsSurface(deps());
    expect(surface.state).toBe('partial');
    expect(surface.blockers).toEqual([
      "Connector 'postgres-warehouse' needs setup: secret 'file:POSTGRES_WAREHOUSE_PASSWORD' is not set.",
    ]);
  });

  it('is configured, with no blockers, when every connector is ready', () => {
    const surface = composeConnectorsSurface(deps({ connectorSetupStatuses: [READY] }));
    expect(surface.state).toBe('configured');
    expect(surface.blockers).toEqual([]);
  });

  it('publishes the configuration fields of every registered connector type', () => {
    const surface = composeConnectorsSurface(deps());
    expect(surface.currentConfiguredValue['connectorTypes']).toEqual([
      { connectorType: 'stub', fields: [] },
      { connectorType: 'postgres', fields: POSTGRES_FIELDS },
    ]);
  });

  it('lists every secret_ref field with its presence, derived from the setup status (Law 6)', () => {
    const surface = composeConnectorsSurface(deps());
    expect(surface.secretFields).toEqual([
      { fieldPath: 'postgres-sales-finance.configuration.passwordSecretRef', status: 'present' },
      { fieldPath: 'postgres-warehouse.configuration.passwordSecretRef', status: 'missing' },
    ]);
  });

  it('reports unknown presence when a connector failed for a reason other than its secret', () => {
    const invalid: ConnectorSetupStatus = {
      connectorId: 'postgres-warehouse' as NonEmpty,
      connectorType: 'postgres' as NonEmpty,
      state: 'needs_setup',
      reasonCode: 'configuration_invalid',
      reason: 'configuration is invalid: port: must be >= 1',
      issues: [{ path: 'port', message: 'must be >= 1' }],
    };
    const surface = composeConnectorsSurface(deps({ connectorSetupStatuses: [READY, invalid] }));
    expect(surface.secretFields[1]).toEqual({
      fieldPath: 'postgres-warehouse.configuration.passwordSecretRef',
      status: 'unknown',
    });
  });

  it('allows mutation and test, not only view', () => {
    expect(composeConnectorsSurface(deps()).allowedActions).toEqual([
      'view',
      'test',
      'mutate_available',
    ]);
  });

  it('stays truthful with no bootstrap data: missing, with the existing blocker', () => {
    const surface = composeConnectorsSurface({});
    expect(surface.state).toBe('missing');
    expect(surface.blockers).toEqual(['Bootstrap not loaded or zero enabled connectors']);
    expect(surface.currentConfiguredValue['connectorTypes']).toEqual([]);
  });
});
