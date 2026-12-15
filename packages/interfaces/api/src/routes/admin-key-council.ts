// packages/interfaces/api/src/routes/admin-key-council.ts
//
// AMEND-nexus-admin-people-access-v0-1-0 Law E (corrected 2026-12-14).
//
// The registered-admin set is the set of `keys/admins/<id>.public.json`
// files. It verifies every signed admin mutation (HL #10) and it is the
// membership of the signing council. F4.1: additions and removals are
// 2-of-2 through the council (`signing_council_change`).
//
// The People & Access routes therefore never write or delete a
// registration. Granting the admin role asks the council to add the
// person's key; taking the role away asks the council to remove it. Until
// two registered admins have signed, nothing about the set changes.

import type { NonEmpty, SigningCouncilPort, SigningRequest } from '@nexus/contracts';

const OPERATION = 'signing_council_change';

type CouncilOpener = Pick<SigningCouncilPort, 'open' | 'list'>;

interface KeyChange {
  readonly action: 'add_admin_key' | 'remove_admin_key';
  readonly principalId: string;
  readonly publicKey?: string;
}

function sameChange(request: SigningRequest, change: KeyChange): boolean {
  const payload = request.payload as Partial<KeyChange>;
  return (
    payload.action === change.action &&
    payload.principalId === change.principalId &&
    payload.publicKey === change.publicKey
  );
}

/**
 * Open the council request for `change`, or return the pending one that
 * already asks for exactly this. Asking twice must not make two requests.
 */
async function requestKeyChange(
  council: CouncilOpener,
  openedBy: string,
  change: KeyChange
): Promise<string> {
  const pending = await council.list({ status: 'pending', operation: OPERATION });
  const already = pending.find(request => sameChange(request, change));
  if (already) return already.requestId;
  const opened = await council.open({
    operation: OPERATION,
    payload: { ...change },
    openedBy: openedBy as NonEmpty,
  });
  return opened.requestId;
}

/** Ask the council to register `publicKey` as `principalId`'s admin key. */
export function requestAdminKeyRegistration(
  council: CouncilOpener,
  openedBy: string,
  principalId: string,
  publicKey: string
): Promise<string> {
  return requestKeyChange(council, openedBy, { action: 'add_admin_key', principalId, publicKey });
}

/** Ask the council to remove `principalId`'s registered admin key. */
export function requestAdminKeyRemoval(
  council: CouncilOpener,
  openedBy: string,
  principalId: string
): Promise<string> {
  return requestKeyChange(council, openedBy, { action: 'remove_admin_key', principalId });
}

/** What a People & Access write reports about the person's admin key. */
export interface AdminSigningKeyReport {
  /** True when this call generated the private half. */
  readonly created?: boolean;
  readonly fingerprint?: string;
  /** Whether the key is in the registered-admin set right now. */
  readonly registered: boolean;
  /** The pending council request to register the key. */
  readonly councilRequestId?: string;
  /** The pending council request to remove the key. */
  readonly removalRequestId?: string;
  /** Why no removal request could be opened; the key is still registered. */
  readonly removalRequestError?: string;
}

/**
 * After a person has lost the admin role (or their access): ask the
 * council to remove their key if one is registered; if their key was
 * never registered, destroy its private half. The role is already
 * gone when this runs, so a failure here is reported, not thrown: the
 * caller's write stands and the report says the key is still registered.
 */
export async function reportAdminKeyRemoval(
  deps: {
    readonly signingCouncil?: CouncilOpener;
    readonly isAdminSigningKeyRegistered?: (principalId: string) => Promise<boolean>;
    readonly discardUnregisteredAdminKeypair?: (principalId: string) => Promise<boolean>;
  },
  openedBy: string,
  principalId: string
): Promise<AdminSigningKeyReport | undefined> {
  if (!deps.isAdminSigningKeyRegistered) return undefined;
  if (!(await deps.isAdminSigningKeyRegistered(principalId))) {
    // Never registered: there is nothing for the council to remove, and
    // the private half must not stay on disk.
    await deps.discardUnregisteredAdminKeypair?.(principalId);
    return undefined;
  }
  if (!deps.signingCouncil) {
    return {
      registered: true,
      removalRequestError: 'the signing council is not configured; the key stays registered',
    };
  }
  try {
    const removalRequestId = await requestAdminKeyRemoval(
      deps.signingCouncil,
      openedBy,
      principalId
    );
    return { registered: true, removalRequestId };
  } catch (err) {
    return {
      registered: true,
      removalRequestError: err instanceof Error ? err.message : 'council request failed',
    };
  }
}
