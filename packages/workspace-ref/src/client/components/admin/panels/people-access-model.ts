// packages/workspace-ref/src/client/components/admin/panels/people-access-model.ts
//
// AMEND-nexus-admin-people-access-v0-1-0 §5 — the People & Access page's
// logic, free of React.
//
// A person is two records: a principal (the RBAC envelope, outline §B)
// and a HUMAN actor bound to that principal (what signs in and holds
// roles). The page lists them as one row and writes them as one form
// (Law C), so the two can never be edited apart. The principal is the
// authority on the envelope; where the actor has drifted, the row says
// which fields, and saving the form brings the actor back.

import type { AdminSigningKeyReport } from '../../../admin-writer-api.js';
import { shortId } from '../../../short-id.js';
import type {
  AdminCatalogActorEntry,
  AdminCatalogCredential,
  AdminCatalogPrincipal,
} from '../../../admin-catalog-api.js';

const PERSON_CLASSES: readonly string[] = ['HUMAN', 'HUMAN_WITH_COPILOT'];

export function isPersonActor(actor: Pick<AdminCatalogActorEntry, 'actorClass'>): boolean {
  return PERSON_CLASSES.includes(actor.actorClass);
}

/**
 * complete         — a principal with its own person actor.
 * no_actor         — a principal no actor at all is bound to: a person whose
 *                    access was removed, or whose setup was not finished.
 * shared_principal — a further person actor on a principal that already
 *                    has one (made before people had their own page).
 * no_principal     — a person actor whose principal does not exist.
 */
export type PersonState = 'complete' | 'no_actor' | 'shared_principal' | 'no_principal';

export interface PersonRow {
  /** principalId for the principal's own row, actorId for an irregular actor. */
  readonly key: string;
  readonly state: PersonState;
  readonly principal: AdminCatalogPrincipal | null;
  readonly actor: AdminCatalogActorEntry | null;
  readonly displayName: string;
  readonly email: string;
  readonly roles: readonly string[];
  readonly enabled: boolean;
  readonly credentials: readonly AdminCatalogCredential[];
  /** Envelope fields where the actor differs from the principal. */
  readonly differences: readonly string[];
}

function sameSet(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const left = [...(a ?? [])].sort();
  const right = [...(b ?? [])].sort();
  return left.length === right.length && left.every((value, i) => value === right[i]);
}

function envelopeDifferences(
  principal: AdminCatalogPrincipal,
  actor: AdminCatalogActorEntry
): string[] {
  const differences: string[] = [];
  if ((principal.octLevel ?? null) !== (actor.octLevel ?? null)) differences.push('OCT level');
  if (principal.maxDelegableRiskTier !== actor.riskCeiling) differences.push('risk tier');
  if (!sameSet(principal.allowedSystems, actor.allowedSystems)) differences.push('systems');
  if (!sameSet(principal.permittedCapabilities, actor.allowedCapabilities)) {
    differences.push('capabilities');
  }
  return differences;
}

export function joinPeople(
  principals: readonly AdminCatalogPrincipal[],
  actors: readonly AdminCatalogActorEntry[],
  credentials: readonly AdminCatalogCredential[]
): PersonRow[] {
  const people = actors
    .filter(isPersonActor)
    .slice()
    .sort((a, b) => a.registeredAt.localeCompare(b.registeredAt));
  const credentialsOf = (actorId: string): AdminCatalogCredential[] =>
    credentials.filter(credential => credential.actorId === actorId);
  const principalIds = new Set(principals.map(p => p.principalId));
  const rows: PersonRow[] = [];

  const agentPrincipalIds = new Set(actors.filter(a => !isPersonActor(a)).map(a => a.principalId));

  for (const principal of principals) {
    const [own, ...others] = people.filter(a => a.principalId === principal.principalId);
    // A principal that only agents act under is a service principal, not a
    // person: it belongs to the agents panel and is never offered access.
    if (!own && agentPrincipalIds.has(principal.principalId)) continue;
    rows.push({
      key: principal.principalId,
      state: own ? 'complete' : 'no_actor',
      principal,
      actor: own ?? null,
      displayName: principal.displayName,
      email: principal.email,
      roles: own?.roles ?? [],
      enabled: own ? own.enabled !== false : false,
      credentials: own ? credentialsOf(own.actorId) : [],
      differences: own ? envelopeDifferences(principal, own) : [],
    });
    for (const other of others) {
      rows.push(irregularRow(other, 'shared_principal', principal, credentialsOf(other.actorId)));
    }
  }
  for (const orphan of people.filter(a => !principalIds.has(a.principalId))) {
    rows.push(irregularRow(orphan, 'no_principal', null, credentialsOf(orphan.actorId)));
  }
  return rows.sort((a, b) => a.displayName.localeCompare(b.displayName));
}

function irregularRow(
  actor: AdminCatalogActorEntry,
  state: 'shared_principal' | 'no_principal',
  principal: AdminCatalogPrincipal | null,
  credentials: readonly AdminCatalogCredential[]
): PersonRow {
  return {
    key: actor.actorId,
    state,
    principal,
    actor,
    displayName: actor.displayName,
    email: '',
    roles: actor.roles ?? [],
    enabled: actor.enabled !== false,
    credentials,
    differences: [],
  };
}

// ── The form ───────────────────────────────────────────────────────────────

/** Everything an admin decides about a person, once. */
export interface PersonForm {
  displayName: string;
  email: string;
  environment: string;
  octLevel: string;
  riskTier: string;
  systems: string[];
  capabilities: string[];
  runTypes: string[];
  transitOutbound: string[];
  transitInbound: string[];
  roles: string[];
}

export interface PersonFormDefaults {
  readonly environment: string;
  /** As the catalog lists them. */
  readonly octLevels: readonly string[];
  /** Narrowest first. */
  readonly riskTiers: readonly string[];
  readonly runTypes: readonly string[];
  readonly transitClasses: readonly string[];
}

const OPEN_OCT_LEVEL = 'OCT-OPEN';
const WORKSPACE_USER_ROLE = 'workspace-user';

/** A new person starts with the narrowest envelope; the admin widens it. */
export function emptyPersonForm(defaults: PersonFormDefaults): PersonForm {
  const narrowest = (list: readonly string[]): string[] => (list[0] ? [list[0]] : []);
  return {
    displayName: '',
    email: '',
    environment: defaults.environment,
    octLevel: defaults.octLevels.includes(OPEN_OCT_LEVEL)
      ? OPEN_OCT_LEVEL
      : (defaults.octLevels[0] ?? ''),
    riskTier: defaults.riskTiers[0] ?? '',
    systems: [],
    capabilities: [],
    runTypes: narrowest(defaults.runTypes),
    transitOutbound: narrowest(defaults.transitClasses),
    transitInbound: narrowest(defaults.transitClasses),
    roles: [WORKSPACE_USER_ROLE],
  };
}

export function formFromPerson(row: PersonRow, fallbackEnvironment: string): PersonForm {
  const { principal, actor } = row;
  return {
    displayName: row.displayName,
    email: row.email,
    environment: actor?.environment ?? fallbackEnvironment,
    octLevel: principal?.octLevel ?? actor?.octLevel ?? '',
    riskTier: principal?.maxDelegableRiskTier ?? actor?.riskCeiling ?? '',
    systems: [...(principal?.allowedSystems ?? actor?.allowedSystems ?? [])],
    capabilities: [...(principal?.permittedCapabilities ?? actor?.allowedCapabilities ?? [])],
    runTypes: [...(principal?.permittedRunTypes ?? [])],
    transitOutbound: [...(principal?.firewallTransitRights?.outbound ?? [])],
    transitInbound: [...(principal?.firewallTransitRights?.inbound ?? [])],
    roles: [...row.roles],
  };
}

function principalEnvelope(form: PersonForm): Record<string, unknown> {
  return {
    displayName: form.displayName.trim(),
    email: form.email.trim(),
    maxDelegableRiskTier: form.riskTier,
    allowedSystems: form.systems,
    permittedCapabilities: form.capabilities,
    firewallTransitRights: { outbound: form.transitOutbound, inbound: form.transitInbound },
    permittedRunTypes: form.runTypes,
    octLevel: form.octLevel,
  };
}

export function principalCreatePayload(
  form: PersonForm,
  principalId: string
): Record<string, unknown> {
  return { principalId, ...principalEnvelope(form) };
}

export function principalUpdatePayload(form: PersonForm): Record<string, unknown> {
  return principalEnvelope(form);
}

export function actorCreatePayload(
  form: PersonForm,
  actorId: string,
  principalId: string
): Record<string, unknown> {
  return {
    actorId,
    actorClass: 'HUMAN',
    displayName: form.displayName.trim(),
    principalId,
    environment: form.environment,
    riskCeiling: form.riskTier,
    octLevel: form.octLevel,
    allowedSystems: form.systems,
    allowedCapabilities: form.capabilities,
  };
}

/**
 * The actor writer has no OCT field on update (OCT moves through its own
 * `oct_assign` mutation), so an edit carries the rest of the envelope.
 */
export function actorUpdatePayload(form: PersonForm): Record<string, unknown> {
  return {
    displayName: form.displayName.trim(),
    environment: form.environment,
    riskCeiling: form.riskTier,
    allowedSystems: form.systems,
    allowedCapabilities: form.capabilities,
  };
}

// ── Options ────────────────────────────────────────────────────────────────

/**
 * The systems a person or agent can be allowed: those the saved
 * connectors serve. Never the wildcard: no allow-list accepts it.
 */
export function systemOptionsFromConnectors(
  connectors: ReadonlyArray<Record<string, unknown>>
): string[] {
  const systems = connectors.flatMap(connector => {
    const allowed = connector['allowedSystems'];
    return Array.isArray(allowed) ? allowed.filter((s): s is string => typeof s === 'string') : [];
  });
  return [...new Set(systems)].filter(system => system !== '*').sort();
}

// ── Admin signing key (Law E) ───────────────────────────────────────

const COUNCIL_PAGE = 'Signing Council & Lexicon';

/**
 * What a role change did to the person's admin signing key, in words for
 * the admin who made the change; null when there is nothing to tell.
 */
export function adminKeyNote(report: AdminSigningKeyReport | undefined): string | null {
  if (!report) return null;
  if (!report.registered && report.councilRequestId !== undefined) {
    return (
      `Their admin signing key is not registered. The signing council has request ` +
      `${shortId(report.councilRequestId)} to register it: two registered admins must sign it ` +
      `on the ${COUNCIL_PAGE} page. Until then this person can sign nothing.`
    );
  }
  if (report.removalRequestId !== undefined) {
    return (
      `Their admin signing key is still registered. The signing council has request ` +
      `${shortId(report.removalRequestId)} to remove it: two registered admins must sign it ` +
      `on the ${COUNCIL_PAGE} page.`
    );
  }
  if (report.removalRequestError !== undefined) {
    return (
      `Their admin signing key is still registered and no removal request could be opened: ` +
      `${report.removalRequestError}`
    );
  }
  return null;
}
