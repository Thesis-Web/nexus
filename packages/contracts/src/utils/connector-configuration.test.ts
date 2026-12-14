/**
 * parseConnectorConfiguration — unit tests
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §3 (Law 1: the factory owns the
 * configuration shape; this is the one field-list-driven parser behind it).
 */

import { describe, it, expect } from 'vitest';
import {
  parseConnectorConfiguration,
  isSecretRef,
  secretStoreKeyNameOf,
  validatedBoolean,
  validatedNumber,
  validatedString,
  validatedStringList,
} from './connector-configuration.js';
import type { ConnectorConfigurationField } from '../interfaces/connector-factory.js';

const FIELDS: readonly ConnectorConfigurationField[] = [
  { key: 'host', label: 'Host', kind: 'string', required: true },
  {
    key: 'port',
    label: 'Port',
    kind: 'integer',
    required: true,
    min: 1,
    max: 65535,
    defaultValue: 5432,
  },
  { key: 'ssl', label: 'TLS', kind: 'boolean', required: false, defaultValue: false },
  { key: 'tables', label: 'Tables', kind: 'string_list', required: true },
  {
    key: 'mode',
    label: 'Mode',
    kind: 'enum',
    required: false,
    options: ['none', 'starttls'],
    defaultValue: 'none',
  },
  { key: 'passwordSecretRef', label: 'Password', kind: 'secret_ref', required: true },
  { key: 'label', label: 'Label', kind: 'string', required: false },
];

const GOOD = {
  host: 'db.internal',
  port: 5433,
  tables: ['orders', 'customers'],
  passwordSecretRef: 'file:POSTGRES_SALES_FINANCE_PASSWORD',
};

function issuesOf(configuration: Record<string, unknown>): string[] {
  const result = parseConnectorConfiguration(FIELDS, configuration);
  if (result.ok) return [];
  return result.issues.map(i => `${i.path}: ${i.message}`);
}

describe('parseConnectorConfiguration — accepted input', () => {
  it('returns the configuration with defaults applied to absent optional fields', () => {
    const result = parseConnectorConfiguration(FIELDS, GOOD);
    expect(result).toEqual({
      ok: true,
      value: { ...GOOD, ssl: false, mode: 'none' },
    });
  });

  it('does not invent a value for an absent optional field that has no default', () => {
    const result = parseConnectorConfiguration(FIELDS, GOOD);
    expect(result.ok && 'label' in result.value).toBe(false);
  });

  it('keeps an explicit value over the default', () => {
    const result = parseConnectorConfiguration(FIELDS, { ...GOOD, ssl: true, mode: 'starttls' });
    expect(result.ok && result.value['ssl']).toBe(true);
    expect(result.ok && result.value['mode']).toBe('starttls');
  });

  it('does not mutate its input', () => {
    const input = { ...GOOD };
    parseConnectorConfiguration(FIELDS, input);
    expect(input).toEqual(GOOD);
  });

  it('accepts an empty field list with an empty configuration', () => {
    expect(parseConnectorConfiguration([], {})).toEqual({ ok: true, value: {} });
  });
});

describe('parseConnectorConfiguration — rejected input', () => {
  it('reports a missing required field', () => {
    const { host: _host, ...rest } = GOOD;
    expect(issuesOf(rest)).toEqual(['host: required']);
  });

  it('does not let a default stand in for a required field that was sent as null', () => {
    expect(issuesOf({ ...GOOD, port: null })).toEqual(['port: must be an integer']);
  });

  it('reports an unknown key (strict)', () => {
    expect(issuesOf({ ...GOOD, hostname: 'x' })).toEqual(['hostname: unknown field']);
  });

  it('reports an empty string for a string field', () => {
    expect(issuesOf({ ...GOOD, host: '' })).toEqual(['host: must be a non-empty string']);
  });

  it('reports a non-integer, a fractional and an unsafe number for an integer field', () => {
    expect(issuesOf({ ...GOOD, port: '5432' })).toEqual(['port: must be an integer']);
    expect(issuesOf({ ...GOOD, port: 54.5 })).toEqual(['port: must be an integer']);
    expect(issuesOf({ ...GOOD, port: Number.MAX_SAFE_INTEGER + 2 })).toEqual([
      'port: must be an integer',
    ]);
  });

  it('enforces min and max on an integer field', () => {
    expect(issuesOf({ ...GOOD, port: 0 })).toEqual(['port: must be >= 1']);
    expect(issuesOf({ ...GOOD, port: 70000 })).toEqual(['port: must be <= 65535']);
  });

  it('reports a non-boolean for a boolean field', () => {
    expect(issuesOf({ ...GOOD, ssl: 'true' })).toEqual(['ssl: must be true or false']);
  });

  it('reports a non-array, an empty member and a wildcard for a string_list field', () => {
    expect(issuesOf({ ...GOOD, tables: 'orders' })).toEqual(['tables: must be a list of strings']);
    expect(issuesOf({ ...GOOD, tables: ['orders', ''] })).toEqual([
      'tables.1: must be a non-empty string',
    ]);
    expect(issuesOf({ ...GOOD, tables: ['*'] })).toEqual(['tables.0: wildcard (*) not permitted']);
  });

  it('reports an empty list for a required string_list field', () => {
    expect(issuesOf({ ...GOOD, tables: [] })).toEqual(['tables: must list at least one value']);
  });

  it('reports a value outside the options of an enum field', () => {
    expect(issuesOf({ ...GOOD, mode: 'tls13' })).toEqual(['mode: must be one of: none, starttls']);
  });

  it('reports a malformed secret reference and never echoes the value', () => {
    const issues = issuesOf({ ...GOOD, passwordSecretRef: 'hunter2-not-a-ref' });
    expect(issues).toEqual([
      'passwordSecretRef: must be a secret reference (file:KEY or KEY, in UPPER_SNAKE_CASE)',
    ]);
    expect(issues.join(' ')).not.toContain('hunter2');
  });

  it('reports every issue, not only the first', () => {
    expect(issuesOf({ port: 0, tables: [], passwordSecretRef: 'x' })).toEqual([
      'host: required',
      'port: must be >= 1',
      'tables: must list at least one value',
      'passwordSecretRef: must be a secret reference (file:KEY or KEY, in UPPER_SNAKE_CASE)',
    ]);
  });
});

describe('isSecretRef', () => {
  it.each(['file:POSTGRES_WAREHOUSE_PASSWORD', 'OPENAI_API_KEY', 'K'])('accepts %s', ref => {
    expect(isSecretRef(ref)).toBe(true);
  });

  // 'env:KEY' is written in several comments but no SecretSource implements
  // the prefix (EnvSecretSource reads process.env[ref] verbatim), so a
  // reference in that form can never resolve and is refused here.
  it.each([
    '',
    'file:',
    'file:lower_case',
    'env:OPENAI_API_KEY',
    'vault:KEY',
    'file:KEY/../x',
    'KEY NAME',
    '1KEY',
  ])('rejects %j', ref => {
    expect(isSecretRef(ref)).toBe(false);
  });

  it('rejects a key longer than 128 characters', () => {
    expect(isSecretRef('file:' + 'A'.repeat(129))).toBe(false);
    expect(isSecretRef('file:' + 'A'.repeat(128))).toBe(true);
  });
});

describe('secretStoreKeyNameOf', () => {
  it('returns the key name of a file: reference', () => {
    expect(secretStoreKeyNameOf('file:POSTGRES_WAREHOUSE_PASSWORD')).toBe(
      'POSTGRES_WAREHOUSE_PASSWORD'
    );
  });

  it('returns null for an environment reference and for a malformed one', () => {
    expect(secretStoreKeyNameOf('OPENAI_API_KEY')).toBeNull();
    expect(secretStoreKeyNameOf('file:not valid')).toBeNull();
  });
});

describe('validated readers — narrowing over an already-parsed record', () => {
  const record = { s: 'x', n: 3, b: false, l: ['a', 'b'] };

  it('return the value at its static type', () => {
    expect(validatedString(record, 's')).toBe('x');
    expect(validatedNumber(record, 'n')).toBe(3);
    expect(validatedBoolean(record, 'b')).toBe(false);
    expect(validatedStringList(record, 'l')).toEqual(['a', 'b']);
  });

  it('copy the list so the caller cannot mutate the parsed record', () => {
    expect(validatedStringList(record, 'l')).not.toBe(record.l);
  });

  it('throw a programming-error message naming the key when the kinds disagree', () => {
    expect(() => validatedString(record, 'n')).toThrow("validated field 'n' is not a string");
    expect(() => validatedNumber(record, 's')).toThrow("validated field 's' is not a number");
    expect(() => validatedBoolean(record, 's')).toThrow("validated field 's' is not a boolean");
    expect(() => validatedStringList(record, 's')).toThrow(
      "validated field 's' is not a list of strings"
    );
    expect(() => validatedStringList({ l: ['a', 1] }, 'l')).toThrow(
      "validated field 'l' is not a list of strings"
    );
  });
});
