/**
 * Mailpit connector configuration contract — unit tests
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §3, §4.2 (Law 1).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';
import type { DataClass, NonEmpty } from '@nexus/contracts';
import {
  MAILPIT_CONFIGURATION_FIELDS,
  MailpitConfigurationError,
  MailpitConnectorFactory,
  mailpitConfigFromManifestRecord,
  mailpitConfigurationContract,
} from './mailpit.connector.js';

const MINIMAL: Readonly<Record<string, unknown>> = { systemType: 'mailpit-local' };

function issuesOf(configuration: Readonly<Record<string, unknown>>): string[] {
  const result = mailpitConfigurationContract.parse(configuration);
  return result.ok ? [] : result.issues.map(i => `${i.path}: ${i.message}`);
}

interface ShippedEntry {
  readonly connectorId: string;
  readonly connectorType: string;
  readonly dataClass: string;
  readonly configuration: Record<string, unknown>;
}

function shippedMailpitEntries(): ShippedEntry[] {
  const file = path.join(process.cwd(), 'config', 'connectors', 'connectors.v1.yaml');
  const parsed = yaml.load(readFileSync(file, 'utf-8')) as {
    body: { connectors: ShippedEntry[] };
  };
  return parsed.body.connectors.filter(c => c.connectorType === 'mailpit');
}

describe('mailpit configuration contract', () => {
  it('is the contract published on the factory', () => {
    expect(new MailpitConnectorFactory().configuration).toBe(mailpitConfigurationContract);
    expect(mailpitConfigurationContract.fields).toBe(MAILPIT_CONFIGURATION_FIELDS);
  });

  it('accepts every mailpit entry in the shipped connector manifest', () => {
    const entries = shippedMailpitEntries();
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      const result = mailpitConfigurationContract.parse(entry.configuration);
      expect(result.ok ? [] : result.issues, entry.connectorId).toEqual([]);
    }
  });

  it('declares no secret_ref field (auth mode none only in v0.1)', () => {
    expect(MAILPIT_CONFIGURATION_FIELDS.filter(f => f.kind === 'secret_ref')).toEqual([]);
  });

  it('requires systemType and nothing else', () => {
    expect(issuesOf(MINIMAL)).toEqual([]);
    expect(issuesOf({})).toEqual(['systemType: required']);
  });

  it('refuses a mode outside its options', () => {
    expect(issuesOf({ ...MINIMAL, tlsMode: 'ssl3' })).toEqual([
      'tlsMode: must be one of: none, starttls, tls',
    ]);
    expect(issuesOf({ ...MINIMAL, authMode: 'oauth' })).toEqual([
      'authMode: must be one of: none, plain',
    ]);
  });

  it('refuses a wildcard in any allow-list and any unknown key', () => {
    expect(issuesOf({ ...MINIMAL, allowedSenders: ['*'] })).toEqual([
      'allowedSenders.0: wildcard (*) not permitted',
    ]);
    expect(issuesOf({ ...MINIMAL, allowedRecipients: ['*'] })).toEqual([
      'allowedRecipients.0: wildcard (*) not permitted',
    ]);
    expect(issuesOf({ ...MINIMAL, allowedDomains: ['*'] })).toEqual([
      'allowedDomains.0: wildcard (*) not permitted',
    ]);
    expect(issuesOf({ ...MINIMAL, smtpPassword: 'x' })).toEqual(['smtpPassword: unknown field']);
  });

  it('bounds the port, the query limit and the timeouts', () => {
    expect(issuesOf({ ...MINIMAL, smtpPort: 0 })).toEqual(['smtpPort: must be >= 1']);
    expect(issuesOf({ ...MINIMAL, smtpPort: 65536 })).toEqual(['smtpPort: must be <= 65535']);
    expect(issuesOf({ ...MINIMAL, queryLimit: 0 })).toEqual(['queryLimit: must be >= 1']);
    expect(issuesOf({ ...MINIMAL, smtpTimeoutMs: 0 })).toEqual(['smtpTimeoutMs: must be >= 1']);
    expect(issuesOf({ ...MINIMAL, httpTimeoutMs: 0 })).toEqual(['httpTimeoutMs: must be >= 1']);
  });
});

describe('mailpitConfigFromManifestRecord', () => {
  const envelope = { payloadsRoot: '/var/nexus/payloads' };

  it('applies the documented defaults to a minimal entry', () => {
    const config = mailpitConfigFromManifestRecord(
      {
        connectorId: 'mailpit-local' as NonEmpty,
        dataClass: 'internal' as DataClass,
        configuration: { ...MINIMAL },
      },
      envelope
    );
    expect(config).toEqual({
      systemType: 'mailpit-local',
      dataClass: 'internal',
      smtpHost: '127.0.0.1',
      smtpPort: 1025,
      apiBaseUrl: 'http://127.0.0.1:8025',
      tlsMode: 'none',
      authMode: 'none',
      allowedSenders: [],
      allowedRecipients: [],
      allowedDomains: [],
      queryLimit: 200,
      payloadsRoot: '/var/nexus/payloads',
    });
  });

  it('carries every stated value of the shipped entry through unchanged', () => {
    const [entry] = shippedMailpitEntries();
    expect(entry).toBeDefined();
    const config = mailpitConfigFromManifestRecord(
      {
        connectorId: entry!.connectorId as NonEmpty,
        dataClass: entry!.dataClass as DataClass,
        configuration: entry!.configuration,
      },
      envelope
    );
    for (const [key, value] of Object.entries(entry!.configuration)) {
      expect((config as unknown as Record<string, unknown>)[key], key).toEqual(value);
    }
    expect(config.dataClass).toBe(entry!.dataClass);
    expect(config.payloadsRoot).toBe('/var/nexus/payloads');
  });

  it('throws MailpitConfigurationError carrying every issue when the entry is invalid', () => {
    let caught: unknown;
    try {
      mailpitConfigFromManifestRecord(
        {
          connectorId: 'mailpit-local' as NonEmpty,
          dataClass: 'internal' as DataClass,
          configuration: { smtpPort: 0, tlsMode: 'ssl3' },
        },
        envelope
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(MailpitConfigurationError);
    const error = caught as MailpitConfigurationError;
    expect(error.connectorId).toBe('mailpit-local');
    expect(error.issues.map(i => i.path)).toEqual(['systemType', 'smtpPort', 'tlsMode']);
  });
});
