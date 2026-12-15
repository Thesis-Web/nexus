// packages/planners/db-lexicon/src/internal/operation-form.ts
// AMEND-nexus-lexicon-operation-forms-v0-1-0 (DRAFT, pending owner
// ratification), Laws 1, 3, 4.
//
// The planner writes every NXS node (AMEND-nexus-planner-dispatch-
// correctness-v0-2-0 Hard Law #5). This module writes the node's payload
// from the node's operation form in the lexicon, field by field:
//   - literal: the value authored in the lexicon;
//   - value:   a value the user's words carry, of a closed value class,
//              right after one of the field's role words (Layer B value
//              capture, AMEND-nexus-planner-db-lexicon-v0-2-1 §3.3.4);
//   - slot:    an upstream node's output, as a slotBinding the
//              orchestrator resolves at dispatch (NxsActionTemplate).
// A required value the words do not carry, or a single value given
// twice, is not guessed: the caller turns it into a checkback (Law 3).

import type { NonEmpty, NxsSlotBinding, SlotReadRef } from '@nexus/contracts';
import type { OperationForm, OperationValueClass } from './types.js';

/** local@domain.tld — a domain with at least one dot; nothing else. */
const EMAIL_ADDRESS = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

/** A word as compared against role words: lower case, no edge punctuation. */
function bare(token: string): string {
  return token.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
}

/** True when the token closes a sentence ("rollout." / "it!" / "done?\""). */
function endsSentence(token: string): boolean {
  return /[.!?]["')\]]*$/.test(token);
}

/** The address a token holds, without wrapping or trailing punctuation. */
function addressOf(token: string): string | null {
  const candidate = token.replace(/^[<("'[]+/, '').replace(/[>)"'\].,;:!?]+$/, '');
  return EMAIL_ADDRESS.test(candidate) ? candidate : null;
}

function captureAddresses(tokens: string[], after: ReadonlySet<string>): string[] | null {
  const found: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (!after.has(bare(tokens[i]!)) || endsSentence(tokens[i]!)) continue;
    let taken = 0;
    for (let j = i + 1; j < tokens.length; j++) {
      const token = tokens[j]!;
      if (taken > 0 && bare(token) === 'and') continue;
      const address = addressOf(token);
      if (address === null) break;
      if (!found.includes(address)) found.push(address);
      taken++;
      if (endsSentence(token)) break;
    }
  }
  return found.length > 0 ? found : null;
}

function captureText(
  tokens: string[],
  after: ReadonlySet<string>,
  stopWords: ReadonlySet<string>
): string | null {
  for (let i = 0; i < tokens.length; i++) {
    if (!after.has(bare(tokens[i]!)) || endsSentence(tokens[i]!)) continue;
    const words: string[] = [];
    for (let j = i + 1; j < tokens.length; j++) {
      const token = tokens[j]!;
      if (stopWords.has(bare(token))) break;
      if (endsSentence(token)) {
        words.push(token.replace(/[.!?"')\]]+$/, ''));
        break;
      }
      words.push(token);
    }
    const text = words
      .join(' ')
      .replace(/[\s,;:]+$/, '')
      .trim();
    if (text.length > 0) return text;
  }
  return null;
}

/**
 * Law 4: the value of a class that follows one of the role words.
 * email_address → every address listed right after a role word (joined
 * by "," or "and"), in order, once each; text → the words after the first
 * role word that has any, up to a stop word or the end of the sentence.
 * Null when the words carry none.
 */
export function captureValue(
  prompt: string,
  valueClass: OperationValueClass,
  after: readonly string[],
  stopWords: readonly string[]
): string[] | string | null {
  const tokens = prompt.split(/\s+/).filter(t => t.length > 0);
  const roles = new Set(after.map(w => w.toLowerCase()));
  switch (valueClass) {
    case 'email_address':
      return captureAddresses(tokens, roles);
    case 'text':
      return captureText(tokens, roles, new Set(stopWords.map(w => w.toLowerCase())));
  }
}

/** Writes `value` at a dotted path of field names, creating objects on the way. */
function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const segments = path.split('.');
  let node = target;
  for (const segment of segments.slice(0, -1)) {
    const next = node[segment];
    if (typeof next !== 'object' || next === null) node[segment] = {};
    node = node[segment] as Record<string, unknown>;
  }
  node[segments[segments.length - 1]!] = value;
}

export type FormBuildResult =
  | { ok: true; rawPayload: Record<string, unknown>; slotBindings: NxsSlotBinding[] }
  | { ok: false; missing: NonEmpty[]; ambiguous: NonEmpty[] };

/**
 * The node's payload from its operation form (Law 1). `inputSlotReads` are
 * the slots the node reads by the template's edges; a slot field must name
 * one of them (the loader checks the edge; this is the last line).
 */
export function buildPayloadFromForm(
  form: OperationForm,
  prompt: string,
  inputSlotReads: readonly SlotReadRef[]
): FormBuildResult {
  const roleWords = new Set(
    form.fields.flatMap(f => (f.source === 'value' ? f.after.map(w => w.toLowerCase()) : []))
  );
  const rawPayload: Record<string, unknown> = {};
  const slotBindings: NxsSlotBinding[] = [];
  const missing: NonEmpty[] = [];
  const ambiguous: NonEmpty[] = [];

  for (const field of form.fields) {
    switch (field.source) {
      case 'literal':
        setPath(rawPayload, field.path, structuredClone(field.literal));
        break;
      case 'value': {
        const own = new Set(field.after.map(w => w.toLowerCase()));
        const stopWords = [...roleWords].filter(w => !own.has(w));
        const value = captureValue(prompt, field.valueClass, field.after, stopWords);
        if (value === null) {
          if (field.required) missing.push(field.path);
          else setPath(rawPayload, field.path, field.whenAbsent);
        } else if (Array.isArray(value)) {
          if (value.length > 1 && field.many !== true) ambiguous.push(field.path);
          else setPath(rawPayload, field.path, value.length === 1 ? value[0] : value);
        } else {
          setPath(rawPayload, field.path, value);
        }
        break;
      }
      case 'slot': {
        const read = inputSlotReads.some(
          r => r.fromSubTaskKey === field.fromNodeKey && r.slotId === field.slotId
        );
        if (!read) {
          throw new Error(
            `operation form field '${field.path}': the node does not read slot '${field.slotId}' of '${field.fromNodeKey}'`
          );
        }
        setPath(rawPayload, field.path, `\${slot:${field.slotId}}`);
        slotBindings.push({
          fromSubTaskKey: field.fromNodeKey,
          slotId: field.slotId,
          payloadPath: field.path,
        });
        break;
      }
    }
  }

  if (missing.length > 0 || ambiguous.length > 0) return { ok: false, missing, ambiguous };
  return { ok: true, rawPayload, slotBindings };
}
