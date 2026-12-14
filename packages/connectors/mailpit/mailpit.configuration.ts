/**
 * Mailpit connector — manifest configuration contract.
 *
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §3, §4.2 (Law 1: the factory
 * owns the configuration shape). This file is the only place the shape of
 * a mailpit manifest entry's `configuration` is written down. The
 * composition root, the admin writer and the admin dashboard all read it
 * through MailpitConnectorFactory.configuration.
 */
import {
  parseConnectorConfiguration,
  validatedNumber,
  validatedString,
  validatedStringList,
  type ConnectorConfigurationContract,
  type ConnectorConfigurationField,
  type ConnectorConfigurationIssue,
  type ConnectorConfigurationParseResult,
  type DataClass,
  type NonEmpty,
} from '@nexus/contracts';
import type { MailpitConnectorFactoryConfig } from './mailpit.connector.js';

export type MailpitTlsMode = 'none' | 'starttls' | 'tls';
export type MailpitAuthMode = 'none' | 'plain';

const TLS_MODES: readonly MailpitTlsMode[] = ['none', 'starttls', 'tls'];
const AUTH_MODES: readonly MailpitAuthMode[] = ['none', 'plain'];

/** A mailpit manifest entry's `configuration`, after validation and defaults. */
export interface MailpitManifestConfiguration {
  /** Gate-06 lookup key; must also appear in the entry's allowedSystems. */
  readonly systemType: NonEmpty;
  readonly smtpHost: string;
  readonly smtpPort: number;
  readonly apiBaseUrl: string;
  readonly tlsMode: MailpitTlsMode;
  readonly authMode: MailpitAuthMode;
  readonly allowedSenders: readonly string[];
  readonly allowedRecipients: readonly string[];
  readonly allowedDomains: readonly string[];
  readonly queryLimit: number;
  readonly displayLabel?: string;
  readonly defaultDomain?: string;
  readonly smtpTimeoutMs?: number;
  readonly httpTimeoutMs?: number;
}

const MAX_TIMEOUT_MS = 600_000;

export const MAILPIT_CONFIGURATION_FIELDS: readonly ConnectorConfigurationField[] = [
  {
    key: 'systemType',
    label: 'System identifier',
    kind: 'string',
    required: true,
    help: 'The target-system name NXS routes on. It must also be listed in Allowed systems.',
  },
  {
    key: 'displayLabel',
    label: 'Display label',
    kind: 'string',
    required: false,
    help: 'Shown in evidence summaries. Defaults to the system identifier.',
  },
  {
    key: 'smtpHost',
    label: 'SMTP host',
    kind: 'string',
    required: false,
    defaultValue: '127.0.0.1',
  },
  {
    key: 'smtpPort',
    label: 'SMTP port',
    kind: 'integer',
    required: false,
    min: 1,
    max: 65535,
    defaultValue: 1025,
  },
  {
    key: 'apiBaseUrl',
    label: 'Mailpit API base URL',
    kind: 'string',
    required: false,
    defaultValue: 'http://127.0.0.1:8025',
  },
  {
    key: 'tlsMode',
    label: 'TLS mode',
    kind: 'enum',
    required: false,
    options: TLS_MODES,
    defaultValue: 'none',
    help: "Only 'none' is implemented in connector v0.1.",
  },
  {
    key: 'authMode',
    label: 'SMTP auth mode',
    kind: 'enum',
    required: false,
    options: AUTH_MODES,
    defaultValue: 'none',
    help: "Only 'none' is implemented in connector v0.1.",
  },
  {
    key: 'allowedSenders',
    label: 'Allowed senders',
    kind: 'string_list',
    required: false,
    defaultValue: [],
    help: 'Concrete addresses a governed send may use as From. No wildcard.',
  },
  {
    key: 'allowedRecipients',
    label: 'Allowed recipients',
    kind: 'string_list',
    required: false,
    defaultValue: [],
    help: 'Concrete addresses a governed send may deliver to. No wildcard.',
  },
  {
    key: 'allowedDomains',
    label: 'Allowed domains',
    kind: 'string_list',
    required: false,
    defaultValue: [],
    help: 'Concrete domain names accepted for sender and recipient. No wildcard.',
  },
  {
    key: 'defaultDomain',
    label: 'Default domain',
    kind: 'string',
    required: false,
    help: 'Used for the admin probe message when no sender or recipient is allow-listed.',
  },
  {
    key: 'queryLimit',
    label: 'Message query limit',
    kind: 'integer',
    required: false,
    min: 1,
    max: 10_000,
    defaultValue: 200,
  },
  {
    key: 'smtpTimeoutMs',
    label: 'SMTP timeout (ms)',
    kind: 'integer',
    required: false,
    min: 1,
    max: MAX_TIMEOUT_MS,
  },
  {
    key: 'httpTimeoutMs',
    label: 'HTTP timeout (ms)',
    kind: 'integer',
    required: false,
    min: 1,
    max: MAX_TIMEOUT_MS,
  },
];

function oneOf<T extends string>(options: readonly T[], value: string, key: string): T {
  const match = options.find(option => option === value);
  if (match === undefined) {
    throw new Error(`connector configuration: validated field '${key}' is not one of its options`);
  }
  return match;
}

function toTyped(record: Readonly<Record<string, unknown>>): MailpitManifestConfiguration {
  const has = (key: string): boolean => record[key] !== undefined;
  return {
    systemType: validatedString(record, 'systemType'),
    smtpHost: validatedString(record, 'smtpHost'),
    smtpPort: validatedNumber(record, 'smtpPort'),
    apiBaseUrl: validatedString(record, 'apiBaseUrl'),
    tlsMode: oneOf(TLS_MODES, validatedString(record, 'tlsMode'), 'tlsMode'),
    authMode: oneOf(AUTH_MODES, validatedString(record, 'authMode'), 'authMode'),
    allowedSenders: validatedStringList(record, 'allowedSenders'),
    allowedRecipients: validatedStringList(record, 'allowedRecipients'),
    allowedDomains: validatedStringList(record, 'allowedDomains'),
    queryLimit: validatedNumber(record, 'queryLimit'),
    ...(has('displayLabel') ? { displayLabel: validatedString(record, 'displayLabel') } : {}),
    ...(has('defaultDomain') ? { defaultDomain: validatedString(record, 'defaultDomain') } : {}),
    ...(has('smtpTimeoutMs') ? { smtpTimeoutMs: validatedNumber(record, 'smtpTimeoutMs') } : {}),
    ...(has('httpTimeoutMs') ? { httpTimeoutMs: validatedNumber(record, 'httpTimeoutMs') } : {}),
  };
}

export const mailpitConfigurationContract: ConnectorConfigurationContract<MailpitManifestConfiguration> =
  {
    fields: MAILPIT_CONFIGURATION_FIELDS,
    parse(
      configuration: Readonly<Record<string, unknown>>
    ): ConnectorConfigurationParseResult<MailpitManifestConfiguration> {
      const result = parseConnectorConfiguration(MAILPIT_CONFIGURATION_FIELDS, configuration);
      if (!result.ok) return result;
      return { ok: true, value: toTyped(result.value) };
    },
  };

/** Thrown by mailpitConfigFromManifestRecord for an entry that does not parse. */
export class MailpitConfigurationError extends Error {
  readonly connectorId: string;
  readonly issues: readonly ConnectorConfigurationIssue[];

  constructor(connectorId: string, issues: readonly ConnectorConfigurationIssue[]) {
    super(
      `connector '${connectorId}' (mailpit) configuration is invalid: ` +
        issues.map(i => `${i.path}: ${i.message}`).join('; ')
    );
    this.name = 'MailpitConfigurationError';
    this.connectorId = connectorId;
    this.issues = issues;
  }
}

/**
 * Turn a manifest entry into the config buildMailpitConnector() takes.
 *
 * @throws MailpitConfigurationError when the entry's configuration does
 *   not satisfy the contract.
 */
export function mailpitConfigFromManifestRecord(
  record: {
    readonly connectorId: NonEmpty;
    readonly dataClass: DataClass;
    readonly configuration: Readonly<Record<string, unknown>>;
  },
  envelope: {
    readonly payloadsRoot: string;
  }
): MailpitConnectorFactoryConfig {
  const parsed = mailpitConfigurationContract.parse(record.configuration);
  if (!parsed.ok) throw new MailpitConfigurationError(record.connectorId, parsed.issues);
  const c = parsed.value;
  return {
    systemType: c.systemType,
    dataClass: record.dataClass,
    smtpHost: c.smtpHost,
    smtpPort: c.smtpPort,
    apiBaseUrl: c.apiBaseUrl,
    tlsMode: c.tlsMode,
    authMode: c.authMode,
    allowedSenders: c.allowedSenders,
    allowedRecipients: c.allowedRecipients,
    allowedDomains: c.allowedDomains,
    queryLimit: c.queryLimit,
    payloadsRoot: envelope.payloadsRoot,
    ...(c.displayLabel !== undefined ? { displayLabel: c.displayLabel } : {}),
    ...(c.defaultDomain !== undefined ? { defaultDomain: c.defaultDomain } : {}),
    ...(c.smtpTimeoutMs !== undefined ? { smtpTimeoutMs: c.smtpTimeoutMs } : {}),
    ...(c.httpTimeoutMs !== undefined ? { httpTimeoutMs: c.httpTimeoutMs } : {}),
  };
}
