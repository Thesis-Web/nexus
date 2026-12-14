/**
 * Connector manifest entry validation — the write-side twin of the loader.
 *
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §2 Law 2: the admin writer
 * never signs a connector entry that the loader
 * (connector-manifest-loader.ts) or the entry's own factory would refuse.
 * The loader validates the whole signed manifest and fails closed at
 * bootstrap; one bad entry written from the dashboard would therefore stop
 * the platform from starting. This function applies the same checks to a
 * single entry before it is written:
 *
 *   1. ConnectorManifestEntrySchema (the loader's strict Zod schema)
 *   2. connectorType is registered in the ConnectorFactoryRegistry (§12.3.48)
 *   3. the factory's configuration contract accepts `configuration` (Law 1)
 *   4. a contract that declares `systemType` — the name the connector
 *      registers under for Gate 06 — has it listed in `allowedSystems`,
 *      the set the planner treats as this connector's systems
 *
 * Issue messages never echo a configuration value.
 */
import type { ConnectorConfigurationIssue, ConnectorFactoryRegistry } from '@nexus/contracts';
import {
  ConnectorManifestEntrySchema,
  type ConnectorManifestEntry,
} from './connector-manifest-schema.js';

export type ConnectorEntryValidationResult =
  | { readonly ok: true; readonly entry: ConnectorManifestEntry }
  | { readonly ok: false; readonly issues: readonly ConnectorConfigurationIssue[] };

const SYSTEM_TYPE_KEY = 'systemType';

export function validateConnectorManifestEntry(
  candidate: unknown,
  factoryRegistry: Pick<ConnectorFactoryRegistry, 'get' | 'list'>
): ConnectorEntryValidationResult {
  const shaped = ConnectorManifestEntrySchema.safeParse(candidate);
  if (!shaped.success) {
    return {
      ok: false,
      issues: shaped.error.issues.map(issue => ({
        path: issue.path.length > 0 ? issue.path.join('.') : '(entry)',
        message: issue.message,
      })),
    };
  }
  const entry = shaped.data;

  const factory = factoryRegistry.get(entry.connectorType);
  if (factory === null) {
    const registered = factoryRegistry
      .list()
      .map(f => f.connectorType)
      .join(', ');
    return {
      ok: false,
      issues: [
        {
          path: 'connectorType',
          message: `not a registered connector type (registered: ${registered})`,
        },
      ],
    };
  }

  const contract = factory.configuration;
  if (contract === undefined) return { ok: true, entry };

  const parsed = contract.parse(entry.configuration);
  if (!parsed.ok) {
    return {
      ok: false,
      issues: parsed.issues.map(issue => ({
        path: `configuration.${issue.path}`,
        message: issue.message,
      })),
    };
  }

  const declaresSystemType = contract.fields.some(field => field.key === SYSTEM_TYPE_KEY);
  const systemType = entry.configuration[SYSTEM_TYPE_KEY];
  if (
    declaresSystemType &&
    typeof systemType === 'string' &&
    !entry.allowedSystems.includes(systemType)
  ) {
    return {
      ok: false,
      issues: [
        {
          path: `configuration.${SYSTEM_TYPE_KEY}`,
          message: 'must be listed in allowedSystems',
        },
      ],
    };
  }

  return { ok: true, entry };
}
