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
