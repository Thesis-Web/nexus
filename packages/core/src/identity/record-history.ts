/**
 * Records with history are kept.
 *
 * AMEND-nexus-admin-people-access-v0-1-0 §2 Law J. Sessions and
 * delegations refer to the actor and principal they were made for
 * (schema.ts foreign keys), so a record anything refers to cannot be
 * deleted. The registries turn the storage constraint into a refusal an
 * admin can read, with the HTTP status the admin routes pass through.
 */
const FOREIGN_KEY_CONSTRAINT = 'SQLITE_CONSTRAINT_FOREIGNKEY';

export interface RecordHasHistoryError extends Error {
  readonly statusCode: 409;
}

export function recordHasHistoryError(
  kind: 'actor' | 'principal',
  id: string
): RecordHasHistoryError {
  const advice =
    kind === 'actor'
      ? 'Disable it instead of removing it.'
      : 'It stays on record; with no actor bound to it, nobody can sign in as it.';
  return Object.assign(
    new Error(
      `has_history: ${kind} ${id} is referred to by sessions or delegations and is kept. ${advice}`
    ),
    { statusCode: 409 as const }
  );
}

/** Run a delete; a foreign-key refusal becomes a has_history refusal. */
export function deleteUnlessReferenced<T>(
  kind: 'actor' | 'principal',
  id: string,
  run: () => T
): T {
  try {
    return run();
  } catch (err) {
    if ((err as { code?: string }).code === FOREIGN_KEY_CONSTRAINT) {
      throw recordHasHistoryError(kind, id);
    }
    throw err;
  }
}
