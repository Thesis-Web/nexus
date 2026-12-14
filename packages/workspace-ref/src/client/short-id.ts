// packages/workspace-ref/src/client/short-id.ts
//
// How an opaque id is shortened for display, everywhere on the page.
//
// Every seeded id on an install begins 00000000. Cut to its first eight
// characters, every actor, agent and principal read "00000000…" on the run
// page, the actor table and the ledger viewer (friction log F-19). A short
// id keeps both ends: 00000000…0031.

const HEAD = 8;
const TAIL = 4;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_DIGEST = /^[0-9a-f]{16,}$/i;

/** Head and tail of an id; a value too short to gain from it is left whole. */
export function shortId(value: string): string {
  return value.length > HEAD + TAIL + 1 ? `${value.slice(0, HEAD)}…${value.slice(-TAIL)}` : value;
}

/**
 * True for a value that is an id and nothing a person reads: a uuid or a
 * hex digest. A word is never one, however long, and is shown whole
 * (`preflight_preferred_agents`, `reference-workspace`).
 */
export function isOpaqueId(value: string): boolean {
  return UUID.test(value) || HEX_DIGEST.test(value);
}
