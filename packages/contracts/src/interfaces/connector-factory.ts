/**
 * ConnectorFactory — spec §12.3.50 (audit B2), as amended by
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §3.
 *
 * File: packages/contracts/src/interfaces/connector-factory.ts
 */

import type { NonEmpty } from '../types/index.js';
import type { Connector } from './index.js';

/**
 * The kinds of value a connector configuration field can hold. The admin
 * dashboard renders one input per kind; `parseConnectorConfiguration`
 * (utils/connector-configuration.ts) validates one rule set per kind.
 *
 * `secret_ref` holds a reference into the secret store (`file:KEY`) or the
 * environment (`KEY`) — never a secret value (OR-DASH-009).
 */
export type ConnectorConfigurationFieldKind =
  | 'string'
  | 'integer'
  | 'boolean'
  | 'string_list'
  | 'enum'
  | 'secret_ref';

export type ConnectorConfigurationDefault = string | number | boolean | readonly string[];

export interface ConnectorConfigurationField {
  /** Key inside the manifest entry's `configuration` object. */
  readonly key: NonEmpty;
  /** Operator-facing label. */
  readonly label: NonEmpty;
  readonly kind: ConnectorConfigurationFieldKind;
  readonly required: boolean;
  /** One operator-facing sentence. */
  readonly help?: string;
  /** Applied when an optional field is absent; also pre-fills the form. */
  readonly defaultValue?: ConnectorConfigurationDefault;
  /** Allowed values — kind 'enum' only. */
  readonly options?: readonly string[];
  /** Inclusive lower bound — kind 'integer' only. */
  readonly min?: number;
  /** Inclusive upper bound — kind 'integer' only. */
  readonly max?: number;
}

export interface ConnectorConfigurationIssue {
  /** Field key, or `key.index` for a member of a string_list. */
  readonly path: string;
  /** Operator-facing sentence. Never contains the offending value. */
  readonly message: string;
}

export type ConnectorConfigurationParseResult<TConfiguration> =
  | { readonly ok: true; readonly value: TConfiguration }
  | { readonly ok: false; readonly issues: readonly ConnectorConfigurationIssue[] };

/**
 * Law 1 (AMEND-nexus-admin-connector-wiring §2): the factory owns the
 * configuration shape. The composition root, the admin writer and the
 * admin dashboard all read the field list and call the parser from here;
 * there is no second parser and no second field list.
 */
export interface ConnectorConfigurationContract<TConfiguration> {
  readonly fields: readonly ConnectorConfigurationField[];
  parse(
    configuration: Readonly<Record<string, unknown>>
  ): ConnectorConfigurationParseResult<TConfiguration>;
}

export interface ConnectorFactory {
  /**
   * Discriminator string registered with ConnectorFactoryRegistry.
   * Manifest entries reference this string in `connectorType`.
   */
  readonly connectorType: NonEmpty;

  /**
   * The configuration this connector type accepts. Absent when the type
   * takes no configuration the platform validates (stub, vault).
   */
  readonly configuration?: ConnectorConfigurationContract<unknown>;

  /**
   * Construct a Connector from a manifest entry's `configuration` object.
   * The factory is responsible for validating its own configuration shape
   * and throwing a fail-closed startup error if invalid.
   */
  create(configuration: Record<string, unknown>): Promise<Connector>;
}

// ── Setup state (AMEND-nexus-admin-connector-wiring §2 Law 3, §3) ───────────

export type ConnectorSetupState = 'ready' | 'needs_setup';

/**
 * Why a connector is not constructed:
 * - configuration_invalid — the entry does not satisfy its factory's contract
 * - secret_unresolved     — a secret reference names a secret that is not set
 * - secret_source_error   — the secret backend raised while resolving it
 */
export type ConnectorSetupReasonCode =
  | 'configuration_invalid'
  | 'secret_unresolved'
  | 'secret_source_error';

/**
 * Law 3: a connector whose configuration is invalid or whose secret does
 * not resolve is not constructed and not registered. The platform starts;
 * Gate 06 denies actions aimed at its system (`connector_not_registered`).
 */
export type ConnectorSetupStatus =
  | {
      readonly connectorId: NonEmpty;
      readonly connectorType: NonEmpty;
      readonly state: 'ready';
      readonly reasonCode: null;
      readonly reason: null;
    }
  | {
      readonly connectorId: NonEmpty;
      readonly connectorType: NonEmpty;
      readonly state: 'needs_setup';
      readonly reasonCode: ConnectorSetupReasonCode;
      /** Operator sentence. Never contains a secret value. */
      readonly reason: string;
      /** Present for configuration_invalid. */
      readonly issues?: readonly ConnectorConfigurationIssue[];
    };

// ── Entry validation port (AMEND-nexus-admin-connector-wiring §2 Law 2) ─────

export type ConnectorEntryValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly issues: readonly ConnectorConfigurationIssue[] };

/**
 * Law 2: the admin writer never signs a connector manifest entry that the
 * loader or the entry's own factory would refuse. The writer (Layer 7)
 * may not import core, so the composition root injects this port, bound to
 * core's validateConnectorManifestEntry and the live factory registry.
 */
export type ConnectorEntryValidator = (candidate: unknown) => ConnectorEntryValidation;
