/**
 * parseConnectorConfiguration — the one field-list-driven parser behind
 * ConnectorConfigurationContract.
 *
 * AMEND-nexus-admin-connector-wiring-v0-1-0 §3.
 * File: packages/contracts/src/utils/connector-configuration.ts
 *
 * Pure. No I/O, no logging. Issue messages never contain the offending
 * value, so a secret pasted into the wrong field cannot leak through a
 * validation response or an audit event.
 */

import type {
  ConnectorConfigurationField,
  ConnectorConfigurationIssue,
  ConnectorConfigurationParseResult,
} from '../interfaces/connector-factory.js';

const SECRET_KEY_NAME_RE = /^[A-Z][A-Z0-9_]*$/;
const SECRET_KEY_NAME_MAX_LENGTH = 128;
const FILE_SECRET_PREFIX = 'file:';

/**
 * True when `ref` is a secret reference the shipped ChainedSecretSource can
 * resolve: `file:KEY` (secret store) or bare `KEY` (environment), with KEY
 * in UPPER_SNAKE_CASE and at most 128 characters — the same grammar the
 * secret-store route enforces on key names.
 */
export function isSecretRef(ref: string): boolean {
  const keyName = ref.startsWith(FILE_SECRET_PREFIX) ? ref.slice(FILE_SECRET_PREFIX.length) : ref;
  return (
    keyName.length > 0 &&
    keyName.length <= SECRET_KEY_NAME_MAX_LENGTH &&
    SECRET_KEY_NAME_RE.test(keyName)
  );
}

/**
 * The secret-store key name a reference points at, or null when the
 * reference resolves from the environment (bare `KEY`) or is malformed.
 */
export function secretStoreKeyNameOf(ref: string): string | null {
  if (!ref.startsWith(FILE_SECRET_PREFIX) || !isSecretRef(ref)) return null;
  return ref.slice(FILE_SECRET_PREFIX.length);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function checkField(
  field: ConnectorConfigurationField,
  value: unknown,
  issues: ConnectorConfigurationIssue[]
): void {
  const add = (message: string, path: string = field.key): void => {
    issues.push({ path, message });
  };

  switch (field.kind) {
    case 'string':
      if (!isNonEmptyString(value)) add('must be a non-empty string');
      return;

    case 'integer':
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        add('must be an integer');
        return;
      }
      if (field.min !== undefined && value < field.min) add(`must be >= ${field.min}`);
      if (field.max !== undefined && value > field.max) add(`must be <= ${field.max}`);
      return;

    case 'boolean':
      if (typeof value !== 'boolean') add('must be true or false');
      return;

    case 'string_list': {
      if (!Array.isArray(value)) {
        add('must be a list of strings');
        return;
      }
      if (field.required && value.length === 0) {
        add('must list at least one value');
        return;
      }
      value.forEach((member: unknown, index: number) => {
        const path = `${field.key}.${index}`;
        if (!isNonEmptyString(member)) add('must be a non-empty string', path);
        else if (member === '*') add('wildcard (*) not permitted', path);
      });
      return;
    }

    case 'enum': {
      const options = field.options ?? [];
      if (typeof value !== 'string' || !options.includes(value)) {
        add(`must be one of: ${options.join(', ')}`);
      }
      return;
    }

    case 'secret_ref':
      if (typeof value !== 'string' || !isSecretRef(value)) {
        add('must be a secret reference (file:KEY or KEY, in UPPER_SNAKE_CASE)');
      }
      return;
  }
}

/**
 * Validate `configuration` against `fields`.
 *
 * - Fields are checked in declaration order; then unknown keys are
 *   reported in the order they appear (strict — the manifest schemas in
 *   this repo reject unknown fields, and so does this).
 * - A field is absent only when its key is not present or its value is
 *   `undefined`. `null` is a present, wrong value.
 * - A default is applied to an absent optional field. A required field
 *   never falls back to its default: the default is a form pre-fill, and
 *   a manifest entry must state every required value.
 * - Every issue is reported, not only the first.
 */
export function parseConnectorConfiguration(
  fields: readonly ConnectorConfigurationField[],
  configuration: Readonly<Record<string, unknown>>
): ConnectorConfigurationParseResult<Readonly<Record<string, unknown>>> {
  const issues: ConnectorConfigurationIssue[] = [];
  const value: Record<string, unknown> = {};
  const known = new Set<string>();

  for (const field of fields) {
    known.add(field.key);
    const raw = configuration[field.key];
    if (raw === undefined) {
      if (field.required) issues.push({ path: field.key, message: 'required' });
      else if (field.defaultValue !== undefined) {
        value[field.key] = Array.isArray(field.defaultValue)
          ? [...field.defaultValue]
          : field.defaultValue;
      }
      continue;
    }
    checkField(field, raw, issues);
    value[field.key] = Array.isArray(raw) ? [...(raw as unknown[])] : raw;
  }

  for (const key of Object.keys(configuration)) {
    if (!known.has(key) && configuration[key] !== undefined) {
      issues.push({ path: key, message: 'unknown field' });
    }
  }

  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, value };
}

// ── Narrowing over an already-validated record ──────────────────────────────
//
// A connector package turns the record parseConnectorConfiguration returned
// into its own typed configuration with these readers, without a cast.
// Reaching a throw means that package's field list and its typed reader
// disagree about a field's kind: a programming error, never operator input.

type ValidatedRecord = Readonly<Record<string, unknown>>;

function kindMismatch(key: string, expected: string): never {
  throw new Error(`connector configuration: validated field '${key}' is not ${expected}`);
}

export function validatedString(record: ValidatedRecord, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : kindMismatch(key, 'a string');
}

export function validatedNumber(record: ValidatedRecord, key: string): number {
  const value = record[key];
  return typeof value === 'number' ? value : kindMismatch(key, 'a number');
}

export function validatedBoolean(record: ValidatedRecord, key: string): boolean {
  const value = record[key];
  return typeof value === 'boolean' ? value : kindMismatch(key, 'a boolean');
}

export function validatedStringList(record: ValidatedRecord, key: string): readonly string[] {
  const value: unknown = record[key];
  if (!Array.isArray(value)) return kindMismatch(key, 'a list of strings');
  return value.map((member: unknown) =>
    typeof member === 'string' ? member : kindMismatch(key, 'a list of strings')
  );
}
