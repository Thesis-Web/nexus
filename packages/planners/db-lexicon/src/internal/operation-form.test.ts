// packages/planners/db-lexicon/src/internal/operation-form.test.ts
// AMEND-nexus-lexicon-operation-forms-v0-1-0 (DRAFT, pending owner
// ratification) Laws 1, 3, 4: the payload an NXS node carries is built
// from the node's operation form, field by field, from a lexicon literal,
// a value the user's words carry, or an upstream node's output slot.

import { describe, expect, it } from 'vitest';
import type { NonEmpty } from '@nexus/contracts';
import { buildPayloadFromForm, captureValue } from './operation-form.js';
import type { OperationForm } from './types.js';

const n = (s: string): NonEmpty => s as NonEmpty;

const MAIL_FORM: OperationForm = {
  fields: [
    {
      path: n('from'),
      source: 'value',
      valueClass: 'email_address',
      after: [n('from')],
      required: true,
      many: false,
    },
    {
      path: n('to'),
      source: 'value',
      valueClass: 'email_address',
      after: [n('to')],
      required: true,
      many: true,
    },
    {
      path: n('subject'),
      source: 'value',
      valueClass: 'text',
      after: [n('about'), n('subject'), n('regarding')],
      required: false,
      whenAbsent: '',
    },
    {
      path: n('body'),
      source: 'slot',
      fromNodeKey: n('compose_message_body'),
      slotId: n('draft_body'),
    },
  ],
};

const BODY_READ = [{ fromSubTaskKey: n('compose_message_body'), slotId: n('draft_body') }];

describe('captureValue — email_address (Law 4)', () => {
  it('takes the address right after the role word, without trailing punctuation', () => {
    expect(captureValue('Send it to owner@nexlabco.test.', 'email_address', ['to'], [])).toEqual([
      'owner@nexlabco.test',
    ]);
  });

  it('takes a list of addresses joined by commas or "and"', () => {
    expect(
      captureValue('email to a@x.test, b@x.test and c@x.test about it', 'email_address', ['to'], [])
    ).toEqual(['a@x.test', 'b@x.test', 'c@x.test']);
  });

  it('skips a role word not followed by an address ("going to send … to x")', () => {
    expect(
      captureValue('I am going to send a note to ops@x.test', 'email_address', ['to'], [])
    ).toEqual(['ops@x.test']);
  });

  it('is case-blind on the role word and keeps the address as written', () => {
    expect(captureValue('FROM Admin@Nexlabco.test', 'email_address', ['from'], [])).toEqual([
      'Admin@Nexlabco.test',
    ]);
  });

  it('does not take something that is not an address', () => {
    expect(captureValue('send to owner and the team', 'email_address', ['to'], [])).toBeNull();
    expect(captureValue('send to owner@localhost', 'email_address', ['to'], [])).toBeNull();
    expect(captureValue('send to @x.test', 'email_address', ['to'], [])).toBeNull();
  });

  it('answers null when the role word is absent', () => {
    expect(captureValue('send a note to ops@x.test', 'email_address', ['from'], [])).toBeNull();
  });
});

describe('captureValue — text (Law 4)', () => {
  it('takes the words after the role word up to the end of the sentence', () => {
    expect(
      captureValue('Send a note to a@x.test about the rollout. Thanks', 'text', ['about'], [])
    ).toBe('the rollout');
  });

  it('stops at another role word of the same form', () => {
    expect(
      captureValue(
        'Send a note about the rollout to a@x.test from b@x.test',
        'text',
        ['about'],
        ['to', 'from']
      )
    ).toBe('the rollout');
  });

  it('answers null when the role word is absent or nothing follows it', () => {
    expect(captureValue('Send a note to a@x.test', 'text', ['about'], [])).toBeNull();
    expect(captureValue('Send a note about.', 'text', ['about'], [])).toBeNull();
  });
});

describe('buildPayloadFromForm (Laws 1, 3)', () => {
  it('builds the Mailpit send payload: values from the words, the body from the upstream slot', () => {
    const out = buildPayloadFromForm(
      MAIL_FORM,
      'Send a confirmation email to owner@nexlabco.test from notifications@nexlabco.test about the rollout.',
      BODY_READ
    );
    expect(out).toEqual({
      ok: true,
      rawPayload: {
        from: 'notifications@nexlabco.test',
        to: 'owner@nexlabco.test',
        subject: 'the rollout',
        body: '${slot:draft_body}',
      },
      slotBindings: [
        { fromSubTaskKey: 'compose_message_body', slotId: 'draft_body', payloadPath: 'body' },
      ],
    });
  });

  it('gives several recipients as a list when the field takes many', () => {
    const out = buildPayloadFromForm(
      MAIL_FORM,
      'Send an email to a@x.test and b@x.test from c@x.test',
      BODY_READ
    );
    expect(out.ok && out.rawPayload['to']).toEqual(['a@x.test', 'b@x.test']);
  });

  it('uses the lexicon literal for an optional value the words do not carry', () => {
    const out = buildPayloadFromForm(
      MAIL_FORM,
      'Send a status note to support@nexlabco.test from admin@nexlabco.test summarising today.',
      BODY_READ
    );
    expect(out.ok && out.rawPayload['subject']).toBe('');
  });

  it('stops on a required value the words do not carry: never guessed, never defaulted', () => {
    const out = buildPayloadFromForm(
      MAIL_FORM,
      'Send a test email to ops@nexlabco.test',
      BODY_READ
    );
    expect(out).toEqual({ ok: false, missing: ['from'], ambiguous: [] });
  });

  it('names every missing value at once', () => {
    const out = buildPayloadFromForm(MAIL_FORM, 'Send an email about the rollout', BODY_READ);
    expect(out).toEqual({ ok: false, missing: ['from', 'to'], ambiguous: [] });
  });

  it('stops when a single-value field gets two different values', () => {
    const out = buildPayloadFromForm(
      MAIL_FORM,
      'Send an email to a@x.test from b@x.test and c@x.test',
      BODY_READ
    );
    expect(out).toEqual({ ok: false, missing: [], ambiguous: ['from'] });
  });

  it('writes a literal field as authored', () => {
    const form: OperationForm = {
      fields: [{ path: n('limit'), source: 'literal', literal: 25 }],
    };
    expect(buildPayloadFromForm(form, 'anything', [])).toEqual({
      ok: true,
      rawPayload: { limit: 25 },
      slotBindings: [],
    });
  });

  it('refuses a slot field whose slot the node does not read (plan check 15 would reject it)', () => {
    expect(() => buildPayloadFromForm(MAIL_FORM, 'Send to a@x.test from b@x.test', [])).toThrow(
      /does not read slot/
    );
  });
});
