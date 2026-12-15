/**
 * Role catalog and last-admin guard.
 *
 * AMEND-nexus-admin-people-access-v0-1-0 §2 Law D. Roles are a governed
 * set: an actor may hold only a role listed here. The set is exactly the
 * roles the code reads — the admin gate (`hasAdminRole`) and the workspace
 * user marker the seeded user ladder carries. Mapping roles to dashboard
 * capabilities is OR-DASH-001, pending ratification, and is not done here.
 */
import { ADMIN_ROLE, hasAdminRole } from '../externals/dashboard-setup.js';

export interface RoleCatalogEntry {
  readonly role: string;
  readonly label: string;
  /** One sentence an admin reads before ticking the box. */
  readonly grants: string;
}

export const WORKSPACE_USER_ROLE = 'workspace-user';

export const ROLE_CATALOG: readonly RoleCatalogEntry[] = [
  {
    role: ADMIN_ROLE,
    label: 'Nexus admin',
    grants:
      'May open the admin dashboard and, after re-authentication, change the configuration of this deployment.',
  },
  {
    role: WORKSPACE_USER_ROLE,
    label: 'Workspace user',
    grants: 'May sign in to the workspace and start governed runs within their own access.',
  },
];

/**
 * The run types a person may be permitted (outline §B: "permitted run
 * types (chat / sectioned / secure-rails / autonomous)"), in the order
 * the user ladder widens them. Mirrors the `RunTypeKind` union.
 */
export const RUN_TYPE_KINDS: readonly string[] = [
  'chat',
  'sectioned',
  'secure_rails',
  'autonomous',
];

/**
 * The data classes a person's firewall transit rights are expressed in,
 * per direction (outline §B; the ladder in
 * AMEND-nexus-workspace-e2e-smoke-tests-v0-4-0 §seeds), narrowest first.
 */
export const FIREWALL_TRANSIT_CLASSES: readonly string[] = [
  'public',
  'internal',
  'confidential',
  'secret',
];

export function isCatalogRole(role: string): boolean {
  return ROLE_CATALOG.some(entry => entry.role === role);
}

/** The fields of an actor the guard reads. */
export interface AdminHolder {
  readonly actorId: string;
  /** Absent means enabled, as in the actor registry. */
  readonly enabled?: boolean;
  readonly roles?: readonly string[];
}

export type AdminAffectingChange =
  | { readonly kind: 'set_roles'; readonly actorId: string; readonly roles: readonly string[] }
  | { readonly kind: 'disable'; readonly actorId: string }
  | { readonly kind: 'delete'; readonly actorId: string };

function isEnabledAdmin(actor: AdminHolder): boolean {
  return actor.enabled !== false && hasAdminRole(actor.roles);
}

/**
 * True when an enabled actor of `principalId` holds the admin role. Read
 * by the signing council when it applies a key registration: a key is
 * registered only for someone who is an admin at that moment.
 */
export function principalHoldsAdminRole(
  actors: readonly (AdminHolder & { readonly principalId: string })[],
  principalId: string
): boolean {
  return actors.some(actor => actor.principalId === principalId && isEnabledAdmin(actor));
}

/**
 * Last-admin guard: true when applying `change` would leave no enabled
 * actor holding the admin role, i.e. nobody able to open the dashboard.
 * The legacy alias `admin` counts as holding it, as the admin gate does.
 */
export function wouldLeaveNoAdmin(
  actors: readonly AdminHolder[],
  change: AdminAffectingChange
): boolean {
  const after = actors.flatMap((actor): AdminHolder[] => {
    if (actor.actorId !== change.actorId) return [actor];
    if (change.kind === 'delete') return [];
    if (change.kind === 'disable') return [{ ...actor, enabled: false }];
    return [{ ...actor, roles: change.roles }];
  });
  return actors.some(isEnabledAdmin) && !after.some(isEnabledAdmin);
}
