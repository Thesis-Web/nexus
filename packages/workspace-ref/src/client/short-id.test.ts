// packages/workspace-ref/src/client/short-id.test.ts
//
// Every seeded id on an install begins 00000000. Cut to its first eight
// characters, every actor, agent and principal read "00000000…" on every
// screen (friction log F-19). A short id keeps both ends.

import { describe, it, expect } from 'vitest';
import { isOpaqueId, shortId } from './short-id.js';

describe('shortId', () => {
  it('keeps the head and the tail, so seeded ids can be told apart', () => {
    expect(shortId('00000000-0000-4000-a000-000000000031')).toBe('00000000…0031');
    expect(shortId('00000000-0000-4000-a000-000000000004')).toBe('00000000…0004');
  });

  it('leaves a short value whole', () => {
    expect(shortId('p1')).toBe('p1');
    expect(shortId('0123456789abc')).toBe('0123456789abc');
  });
});

describe('isOpaqueId', () => {
  it('is true for a uuid and for a hex digest', () => {
    expect(isOpaqueId('00000000-0000-4000-a000-000000000031')).toBe(true);
    expect(isOpaqueId('4b14adf4689f1b76dada13e5f53aced5a176edd8')).toBe(true);
  });

  it('is false for words, however long: they are shown whole', () => {
    expect(isOpaqueId('preflight_preferred_agents')).toBe(false);
    expect(isOpaqueId('reference-workspace')).toBe(false);
    expect(isOpaqueId('reference-deterministic-compiler')).toBe(false);
  });
});
