/**
 * Admin writer — People & Access: roles, sign-in keys, last-admin guard.
 * AMEND-nexus-admin-people-access-v0-1-0 §2 Laws D, E, F.
 *
 * Fixture: tests/api/support/admin-writer-fixture.ts. The credential
 * issuer is the production ReferenceCredentialIssuer over an in-memory
 * store, in front of the production ApiKeyAuthProvider, so "the key signs
 * in" is proved against the code that checks it at the login route.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Server } from 'node:http';
import type { Actor, NonEmpty, SigningCouncilPort, SigningRequest, Uuid } from '@nexus/contracts';
import { ApiKeyAuthProvider } from '../../packages/identity-ref/src/auth/api-key.js';
import {
  ISSUED_KEY_PREFIX,
  ReferenceCredentialIssuer,
} from '../../packages/identity-ref/src/auth/credential-issuer.js';
import {
  ADMIN_AID,
  ADMIN_PID,
  adminHeaders,
  buildApp,
  createInMemoryCredentialStore,
  plainHeaders,
} from './support/admin-writer-fixture.js';

const USER_AID = 'aaaaaaaa-0000-4000-8000-000000000010';
const USER_PID = 'aaaaaaaa-0000-4000-8000-000000000011';
const AGENT_AID = 'aaaaaaaa-0000-4000-8000-000000000020';
const SECOND_ADMIN_AID = 'aaaaaaaa-0000-4000-8000-000000000030';
const SECOND_ADMIN_PID = 'aaaaaaaa-0000-4000-8000-000000000031';

function actor(over: Partial<Actor> & { actorId: string; principalId: string }): Actor {
  return {
    actorClass: 'HUMAN',
    displayName: 'Person' as NonEmpty,
    environment: 'reference' as NonEmpty,
    riskCeiling: 'high',
    octLevel: 'OCT-OPEN',
    allowedSystems: ['sales-finance'],
    allowedCapabilities: ['search:data'],
    roles: [],
    enabled: true,
    registeredAt: '2026-12-14T21:00:00.000Z',
    ...over,
    actorId: over.actorId as Uuid,
    principalId: over.principalId as Uuid,
  };
}

interface Harness {
  readonly base: string;
  readonly server: Server;
  readonly app: ReturnType<typeof buildApp>;
  readonly authProvider: ApiKeyAuthProvider;
  readonly credentialStore: ReturnType<typeof createInMemoryCredentialStore>;
  readonly keypairsEnsuredFor: string[];
  /** Principals whose unregistered private half the routes discarded. */
  readonly keypairsDiscardedFor: string[];
  /** Requests the routes opened with the signing council, in order. */
  readonly councilOpened: Array<{ operation: string; openedBy: string; payload: unknown }>;
}

async function startHarness(
  options: {
    withIssuer?: boolean;
    withKeypairPort?: boolean;
    withCouncil?: boolean;
    /** Principals whose admin signing key is already registered. */
    registeredKeys?: readonly string[];
  } = {}
): Promise<Harness> {
  const registered = new Set(options.registeredKeys ?? []);
  const councilOpened: Harness['councilOpened'] = [];
  const councilRequests: SigningRequest[] = [];
  const council: Pick<SigningCouncilPort, 'open' | 'list'> = {
    open: async input => {
      councilOpened.push({
        operation: input.operation,
        openedBy: input.openedBy,
        payload: input.payload,
      });
      const request = {
        requestId: `council-request-${councilRequests.length + 1}`,
        operation: input.operation,
        payload: input.payload,
        openedBy: input.openedBy,
        signatures: [],
        status: 'pending',
      } as unknown as SigningRequest;
      councilRequests.push(request);
      return request;
    },
    list: async filter =>
      councilRequests.filter(
        r =>
          (filter?.status === undefined || r.status === filter.status) &&
          (filter?.operation === undefined || r.operation === filter.operation)
      ),
  };
  const credentialStore = createInMemoryCredentialStore();
  const authProvider = new ApiKeyAuthProvider(credentialStore);
  const keypairsEnsuredFor: string[] = [];
  const keypairsDiscardedFor: string[] = [];
  const app = buildApp({
    extraDeps: {
      ...(options.withIssuer !== false
        ? { actorCredentialIssuer: new ReferenceCredentialIssuer(credentialStore, authProvider) }
        : {}),
      ...(options.withKeypairPort !== false
        ? {
            ensureAdminSigningKeypair: async (principalId: string) => {
              const created = !keypairsEnsuredFor.includes(principalId);
              keypairsEnsuredFor.push(principalId);
              return {
                created,
                publicKey: 'fixture-public-key',
                registered: registered.has(principalId),
              };
            },
            isAdminSigningKeyRegistered: async (principalId: string) => registered.has(principalId),
            discardUnregisteredAdminKeypair: async (principalId: string) => {
              keypairsDiscardedFor.push(principalId);
              return true;
            },
          }
        : {}),
      ...(options.withCouncil !== false
        ? { signingCouncil: council as unknown as SigningCouncilPort }
        : {}),
    },
  });
  await app.actorRegistry.register(
    actor({
      actorId: ADMIN_AID,
      principalId: ADMIN_PID,
      roles: ['nexus-admin' as NonEmpty],
    })
  );
  await app.actorRegistry.register(
    actor({ actorId: USER_AID, principalId: USER_PID, roles: ['workspace-user' as NonEmpty] })
  );
  await app.actorRegistry.register(
    actor({
      actorId: AGENT_AID,
      principalId: ADMIN_PID,
      actorClass: 'SUPERVISED_AGENT',
      owner: 'ops' as NonEmpty,
      purpose: 'fixture agent' as NonEmpty,
      reviewCadence: 'quarterly' as NonEmpty,
    })
  );
  const { port, server } = await app.start();
  return {
    base: `http://127.0.0.1:${port}`,
    server,
    app,
    authProvider,
    credentialStore,
    keypairsEnsuredFor,
    keypairsDiscardedFor,
    councilOpened,
  };
}

interface WireResponse {
  readonly status: number;
  readonly body: {
    ok: boolean;
    error?: string;
    details?: Array<{ path: string; message: string }>;
    data?: Record<string, unknown>;
  };
}

async function call(
  h: Harness,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  headers: Record<string, string> = adminHeaders()
): Promise<WireResponse> {
  const res = await fetch(h.base + path, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json()) as WireResponse['body'] };
}

const rolesPath = (actorId: string): string => `/workspace/admin/setup/actors/${actorId}/roles`;
const credentialsPath = (actorId: string): string =>
  `/workspace/admin/setup/actors/${actorId}/credentials`;

async function rolesOf(h: Harness, actorId: string): Promise<readonly string[] | undefined> {
  return (await h.app.actorRegistry.get(actorId as Uuid))?.roles;
}

describe('People & Access — roles (Law D)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness();
  });
  afterEach(() => {
    h.server.close();
  });

  it('replaces the roles of a person and ledgers it as its own mutation kind', async () => {
    const res = await call(h, 'PUT', rolesPath(USER_AID), { roles: [] });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ actorId: USER_AID, roles: [] });
    expect(await rolesOf(h, USER_AID)).toEqual([]);

    const kinds = h.app.runLedgerWriter._entries.map(
      e => `${e.eventType}:${String((e.detail as Record<string, unknown>)['mutationKind'])}`
    );
    expect(kinds).toEqual([
      'admin_mutation_intent:actor_roles_update',
      'admin_mutation_committed:actor_roles_update',
    ]);
  });

  it('stores each role once', async () => {
    const res = await call(h, 'PUT', rolesPath(USER_AID), {
      roles: ['workspace-user', 'workspace-user'],
    });
    expect(res.status).toBe(200);
    expect(await rolesOf(h, USER_AID)).toEqual(['workspace-user']);
  });

  it('refuses a role that is not in the catalog and changes nothing', async () => {
    const res = await call(h, 'PUT', rolesPath(USER_AID), {
      roles: ['workspace-user', 'superuser'],
    });
    expect(res.status).toBe(400);
    expect(res.body.details).toEqual([
      { path: 'roles', message: "'superuser' is not a role (roles: nexus-admin, workspace-user)" },
    ]);
    expect(await rolesOf(h, USER_AID)).toEqual(['workspace-user']);
  });

  it('refuses the legacy alias: it is read, never granted', async () => {
    const res = await call(h, 'PUT', rolesPath(USER_AID), { roles: ['admin'] });
    expect(res.status).toBe(400);
  });

  it('refuses an actor that is not a person', async () => {
    const res = await call(h, 'PUT', rolesPath(AGENT_AID), { roles: ['workspace-user'] });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('only a person can hold a role');
  });

  it('answers 404 for an actor that does not exist', async () => {
    const res = await call(h, 'PUT', rolesPath('aaaaaaaa-0000-4000-8000-00000000dead'), {
      roles: [],
    });
    expect(res.status).toBe(404);
  });

  it('refuses a caller who is not an admin', async () => {
    const res = await call(h, 'PUT', rolesPath(USER_AID), { roles: [] }, plainHeaders());
    expect(res.status).toBe(403);
    expect(await rolesOf(h, USER_AID)).toEqual(['workspace-user']);
  });

  it('refuses a body with anything but roles', async () => {
    const res = await call(h, 'PUT', rolesPath(USER_AID), { roles: [], enabled: false });
    expect(res.status).toBe(400);
  });
});

describe('People & Access — an admin key is registered only by the council (Law E)', () => {
  let h: Harness;
  afterEach(() => {
    h.server.close();
  });

  it('granting the admin role makes the private half and asks the council to register the key', async () => {
    h = await startHarness();
    const res = await call(h, 'PUT', rolesPath(USER_AID), {
      roles: ['workspace-user', 'nexus-admin'],
    });
    expect(res.status).toBe(200);
    expect(h.keypairsEnsuredFor).toEqual([USER_PID]);
    expect(h.councilOpened).toEqual([
      {
        operation: 'signing_council_change',
        openedBy: ADMIN_PID,
        payload: {
          action: 'add_admin_key',
          principalId: USER_PID,
          publicKey: 'fixture-public-key',
        },
      },
    ]);
    expect(res.body.data).toMatchObject({
      adminSigningKey: { created: true, registered: false, councilRequestId: 'council-request-1' },
    });
    expect(JSON.stringify(res.body)).not.toContain('fixture-public-key');
    expect(await rolesOf(h, USER_AID)).toEqual(['workspace-user', 'nexus-admin']);
  });

  it('does not open a second request while one for the same key is pending', async () => {
    h = await startHarness();
    await call(h, 'PUT', rolesPath(USER_AID), { roles: ['nexus-admin'] });
    const again = await call(h, 'PUT', rolesPath(USER_AID), {
      roles: ['workspace-user', 'nexus-admin'],
    });
    expect(again.status).toBe(200);
    expect(h.councilOpened).toHaveLength(1);
    expect(again.body.data).toMatchObject({
      adminSigningKey: { registered: false, councilRequestId: 'council-request-1' },
    });
  });

  it('asks the council for nothing when the key is already registered', async () => {
    h = await startHarness({ registeredKeys: [USER_PID] });
    const res = await call(h, 'PUT', rolesPath(USER_AID), { roles: ['nexus-admin'] });
    expect(res.status).toBe(200);
    expect(h.councilOpened).toEqual([]);
    expect(res.body.data).toMatchObject({ adminSigningKey: { registered: true } });
    expect(
      (res.body.data?.['adminSigningKey'] as Record<string, unknown>)['councilRequestId']
    ).toBe(undefined);
  });

  it('does not touch keys or the council when the admin role is not involved', async () => {
    h = await startHarness();
    await call(h, 'PUT', rolesPath(USER_AID), { roles: [] });
    expect(h.keypairsEnsuredFor).toEqual([]);
    expect(h.councilOpened).toEqual([]);
  });

  it('refuses to make half an admin when signing keys are not configured', async () => {
    h = await startHarness({ withKeypairPort: false });
    const res = await call(h, 'PUT', rolesPath(USER_AID), { roles: ['nexus-admin'] });
    expect(res.status).toBe(501);
    expect(await rolesOf(h, USER_AID)).toEqual(['workspace-user']);
  });

  it('refuses to grant the admin role when there is no council to register the key', async () => {
    h = await startHarness({ withCouncil: false });
    const res = await call(h, 'PUT', rolesPath(USER_AID), { roles: ['nexus-admin'] });
    expect(res.status).toBe(501);
    expect(res.body.error).toContain('signing council');
    expect(await rolesOf(h, USER_AID)).toEqual(['workspace-user']);
    expect(h.keypairsEnsuredFor).toEqual([]);
  });

  it('taking the admin role away asks the council to remove a registered key', async () => {
    h = await startHarness({ registeredKeys: [SECOND_ADMIN_PID] });
    await h.app.actorRegistry.register(
      actor({
        actorId: SECOND_ADMIN_AID,
        principalId: SECOND_ADMIN_PID,
        roles: ['nexus-admin' as NonEmpty],
      })
    );
    const res = await call(h, 'PUT', rolesPath(SECOND_ADMIN_AID), { roles: ['workspace-user'] });
    expect(res.status).toBe(200);
    expect(h.councilOpened).toEqual([
      {
        operation: 'signing_council_change',
        openedBy: ADMIN_PID,
        payload: { action: 'remove_admin_key', principalId: SECOND_ADMIN_PID },
      },
    ]);
    expect(res.body.data).toMatchObject({
      adminSigningKey: { registered: true, removalRequestId: 'council-request-1' },
    });
  });

  it('taking the admin role away from someone with no registered key asks for nothing', async () => {
    h = await startHarness();
    await h.app.actorRegistry.register(
      actor({
        actorId: SECOND_ADMIN_AID,
        principalId: SECOND_ADMIN_PID,
        roles: ['nexus-admin' as NonEmpty],
      })
    );
    const res = await call(h, 'PUT', rolesPath(SECOND_ADMIN_AID), { roles: [] });
    expect(res.status).toBe(200);
    expect(h.councilOpened).toEqual([]);
    // The private half that was never registered does not stay on disk.
    expect(h.keypairsDiscardedFor).toEqual([SECOND_ADMIN_PID]);
  });

  it("removing an admin's access asks the council to remove their registered key", async () => {
    h = await startHarness({ registeredKeys: [SECOND_ADMIN_PID] });
    await h.app.actorRegistry.register(
      actor({
        actorId: SECOND_ADMIN_AID,
        principalId: SECOND_ADMIN_PID,
        roles: ['nexus-admin' as NonEmpty],
      })
    );
    const res = await call(h, 'DELETE', `/workspace/admin/setup/actors/${SECOND_ADMIN_AID}`);
    expect(res.status).toBe(200);
    expect(h.councilOpened).toEqual([
      {
        operation: 'signing_council_change',
        openedBy: ADMIN_PID,
        payload: { action: 'remove_admin_key', principalId: SECOND_ADMIN_PID },
      },
    ]);
  });
});

describe('People & Access — last-admin guard (Law D)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness();
  });
  afterEach(() => {
    h.server.close();
  });

  const addSecondAdmin = async (): Promise<void> => {
    await h.app.actorRegistry.register(
      actor({
        actorId: SECOND_ADMIN_AID,
        principalId: SECOND_ADMIN_PID,
        roles: ['nexus-admin' as NonEmpty],
      })
    );
  };

  it('refuses to take the admin role from the only admin', async () => {
    const res = await call(h, 'PUT', rolesPath(ADMIN_AID), { roles: ['workspace-user'] });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('last_admin');
    expect(await rolesOf(h, ADMIN_AID)).toEqual(['nexus-admin']);
  });

  it('refuses to disable the only admin', async () => {
    const res = await call(h, 'PUT', `/workspace/admin/setup/actors/${ADMIN_AID}`, {
      enabled: false,
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('last_admin');
    expect((await h.app.actorRegistry.get(ADMIN_AID as Uuid))?.enabled).toBe(true);
  });

  it('refuses to delete the only admin', async () => {
    const res = await call(h, 'DELETE', `/workspace/admin/setup/actors/${ADMIN_AID}`);
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('last_admin');
    expect(await h.app.actorRegistry.get(ADMIN_AID as Uuid)).not.toBeNull();
  });

  it('allows all three once a second admin exists', async () => {
    await addSecondAdmin();
    expect((await call(h, 'PUT', rolesPath(ADMIN_AID), { roles: [] })).status).toBe(200);
    await call(h, 'PUT', rolesPath(ADMIN_AID), { roles: ['nexus-admin'] });
    expect(
      (await call(h, 'PUT', `/workspace/admin/setup/actors/${ADMIN_AID}`, { enabled: false }))
        .status
    ).toBe(200);
    expect(
      (await call(h, 'DELETE', `/workspace/admin/setup/actors/${SECOND_ADMIN_AID}`)).status
    ).toBe(409);
  });

  it('still lets an ordinary person be disabled or deleted', async () => {
    expect(
      (await call(h, 'PUT', `/workspace/admin/setup/actors/${USER_AID}`, { enabled: false })).status
    ).toBe(200);
    expect((await call(h, 'DELETE', `/workspace/admin/setup/actors/${USER_AID}`)).status).toBe(200);
  });
});

describe('People & Access — sign-in keys (Law F)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness();
  });
  afterEach(() => {
    h.server.close();
  });

  const issue = async (actorId: string): Promise<WireResponse> =>
    call(h, 'POST', credentialsPath(actorId), {});
  const signIn = (key: string): Promise<string> =>
    h.authProvider.validate({ type: 'api_key', value: key as NonEmpty });

  it('issues a key that signs in as that person', async () => {
    const res = await issue(USER_AID);
    expect(res.status).toBe(200);
    const key = String(res.body.data?.['apiKey']);
    expect(key.startsWith(ISSUED_KEY_PREFIX)).toBe(true);
    expect(res.body.data).toMatchObject({ actorId: USER_AID, issuedBy: ADMIN_PID });
    expect(await signIn(key)).toBe(USER_AID);
  });

  it('keeps the key nowhere: not in the store, not in the ledger, not in any list', async () => {
    const res = await issue(USER_AID);
    const key = String(res.body.data?.['apiKey']);
    expect(JSON.stringify(h.credentialStore._rows)).not.toContain(key);
    expect(JSON.stringify(h.app.runLedgerWriter._entries)).not.toContain(key);
    const catalog = await call(h, 'GET', '/workspace/admin/setup/catalog');
    expect(JSON.stringify(catalog.body)).not.toContain(key);
    expect(JSON.stringify(catalog.body)).not.toContain(h.credentialStore._rows[0]!.keyDigest);
  });

  it('ledgers issue and revoke under their own mutation kinds', async () => {
    const res = await issue(USER_AID);
    await call(
      h,
      'DELETE',
      `${credentialsPath(USER_AID)}/${String(res.body.data?.['credentialId'])}`
    );
    const committed = h.app.runLedgerWriter._entries
      .filter(e => e.eventType === 'admin_mutation_committed')
      .map(e => (e.detail as Record<string, unknown>)['mutationKind']);
    expect(committed).toEqual(['credential_issue', 'credential_revoke']);
  });

  it('revokes a key at once', async () => {
    const res = await issue(USER_AID);
    const key = String(res.body.data?.['apiKey']);
    const revoked = await call(
      h,
      'DELETE',
      `${credentialsPath(USER_AID)}/${String(res.body.data?.['credentialId'])}`
    );
    expect(revoked.status).toBe(200);
    await expect(signIn(key)).rejects.toThrow('INVALID_API_KEY');
  });

  it("answers 404 for a key id the person does not hold, and leaves the other person's key", async () => {
    const res = await issue(USER_AID);
    const credentialId = String(res.body.data?.['credentialId']);
    const wrongOwner = await call(h, 'DELETE', `${credentialsPath(ADMIN_AID)}/${credentialId}`);
    expect(wrongOwner.status).toBe(404);
    expect(await signIn(String(res.body.data?.['apiKey']))).toBe(USER_AID);
  });

  it('refuses an agent, a disabled person and an unknown actor', async () => {
    expect((await issue(AGENT_AID)).status).toBe(400);
    await call(h, 'PUT', `/workspace/admin/setup/actors/${USER_AID}`, { enabled: false });
    const disabled = await issue(USER_AID);
    expect(disabled.status).toBe(409);
    expect(disabled.body.error).toContain('disabled');
    expect((await issue('aaaaaaaa-0000-4000-8000-00000000dead')).status).toBe(404);
    expect(h.credentialStore._rows).toHaveLength(0);
  });

  it("revokes a person's keys when the person is deleted", async () => {
    const res = await issue(USER_AID);
    const key = String(res.body.data?.['apiKey']);
    await call(h, 'DELETE', `/workspace/admin/setup/actors/${USER_AID}`);
    await expect(signIn(key)).rejects.toThrow('INVALID_API_KEY');
  });

  it('refuses a caller who is not an admin', async () => {
    const res = await call(h, 'POST', credentialsPath(USER_AID), {}, plainHeaders());
    expect(res.status).toBe(403);
    expect(h.credentialStore._rows).toHaveLength(0);
  });
});

describe('People & Access — where the identity provider issues credentials', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness({ withIssuer: false });
  });
  afterEach(() => {
    h.server.close();
  });

  it('answers 501 to issue and revoke', async () => {
    expect((await call(h, 'POST', credentialsPath(USER_AID), {})).status).toBe(501);
    expect((await call(h, 'DELETE', `${credentialsPath(USER_AID)}/some-id`)).status).toBe(501);
  });

  it('tells the page so in the catalog', async () => {
    const catalog = await call(h, 'GET', '/workspace/admin/setup/catalog');
    expect(catalog.body.data).toMatchObject({ credentialIssuing: false, credentials: [] });
  });
});

describe('People & Access — catalog', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness();
  });
  afterEach(() => {
    h.server.close();
  });

  it('carries the role catalog and who can sign in', async () => {
    h.authProvider.registerKey('file-key-of-the-default-admin', ADMIN_AID);
    const issued = await call(h, 'POST', credentialsPath(USER_AID), {});
    const catalog = await call(h, 'GET', '/workspace/admin/setup/catalog');
    const data = catalog.body.data as {
      roleCatalog: Array<{ role: string; label: string; grants: string }>;
      credentialIssuing: boolean;
      credentials: Array<Record<string, unknown>>;
    };
    expect(data.roleCatalog.map(r => r.role)).toEqual(['nexus-admin', 'workspace-user']);
    expect((catalog.body.data as Record<string, unknown>)['runTypes']).toEqual([
      'chat',
      'sectioned',
      'secure_rails',
      'autonomous',
    ]);
    expect((catalog.body.data as Record<string, unknown>)['transitClasses']).toEqual([
      'public',
      'internal',
      'confidential',
      'secret',
    ]);
    expect(data.credentialIssuing).toBe(true);
    expect(data.credentials).toEqual([
      {
        actorId: USER_AID,
        source: 'issued',
        credentialId: issued.body.data?.['credentialId'],
        issuedAt: issued.body.data?.['issuedAt'],
        issuedBy: ADMIN_PID,
      },
      { actorId: ADMIN_AID, source: 'file', credentialId: null, issuedAt: null, issuedBy: null },
    ]);
  });
});

describe('People & Access — one envelope for principal and actor (Law C)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness();
  });
  afterEach(() => {
    h.server.close();
  });

  const newActor = (actorClass: string, allowedSystems: string[]): Record<string, unknown> => ({
    actorId: 'aaaaaaaa-0000-4000-8000-000000000040',
    actorClass,
    displayName: 'New',
    principalId: USER_PID,
    environment: 'reference',
    riskCeiling: 'low',
    octLevel: 'OCT-OPEN',
    allowedSystems,
    ...(actorClass === 'HUMAN'
      ? {}
      : { owner: 'ops', purpose: 'fixture', reviewCadence: 'quarterly' }),
  });

  it('registers a person with no systems: default deny, as the principal allows', async () => {
    const res = await call(h, 'POST', '/workspace/admin/setup/actors', newActor('HUMAN', []));
    expect(res.status).toBe(200);
  });

  it('still requires an agent to have at least one system', async () => {
    const res = await call(
      h,
      'POST',
      '/workspace/admin/setup/actors',
      newActor('SUPERVISED_AGENT', [])
    );
    expect(res.status).toBe(400);
    expect(res.body.details).toEqual([
      { path: 'allowedSystems', message: 'an agent needs at least one system' },
    ]);
  });

  it('lets a person be narrowed to no systems, and refuses that for an agent', async () => {
    const person = await call(h, 'PUT', `/workspace/admin/setup/actors/${USER_AID}`, {
      allowedSystems: [],
    });
    expect(person.status).toBe(200);
    const agent = await call(h, 'PUT', `/workspace/admin/setup/actors/${AGENT_AID}`, {
      allowedSystems: [],
    });
    expect(agent.status).toBe(400);
  });
});

describe('People & Access — records with history are kept (Law J)', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await startHarness();
  });
  afterEach(() => {
    h.server.close();
  });

  const hasHistory = (): Error =>
    Object.assign(new Error('has_history: runs or delegations refer to this record'), {
      statusCode: 409,
    });

  it("does not revoke a person's keys when the person cannot be removed", async () => {
    const issued = await call(h, 'POST', credentialsPath(USER_AID), {});
    h.app.actorRegistry.delete = async () => {
      throw hasHistory();
    };
    const res = await call(h, 'DELETE', `/workspace/admin/setup/actors/${USER_AID}`);
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('has_history');
    expect(
      await h.authProvider.validate({
        type: 'api_key',
        value: String(issued.body.data?.['apiKey']) as NonEmpty,
      })
    ).toBe(USER_AID);
  });

  it('removes the record of a person nobody acts as', async () => {
    await h.app.principalRegistry.register({
      principalId: 'aaaaaaaa-0000-4000-8000-000000000050' as Uuid,
      displayName: 'Left Before Starting' as NonEmpty,
      email: 'left@example.test' as NonEmpty,
      registeredAt: '2026-12-14T21:00:00.000Z',
      maxDelegableRiskTier: 'low',
      allowedSystems: [],
    });
    const res = await call(
      h,
      'DELETE',
      '/workspace/admin/principals/aaaaaaaa-0000-4000-8000-000000000050'
    );
    expect(res.status).toBe(200);
    expect(
      await h.app.principalRegistry.get('aaaaaaaa-0000-4000-8000-000000000050' as Uuid)
    ).toBeNull();
    const committed = h.app.runLedgerWriter._entries
      .filter(e => e.eventType === 'admin_mutation_committed')
      .map(e => (e.detail as Record<string, unknown>)['mutationKind']);
    expect(committed).toEqual(['principal_deregister']);
  });

  it('refuses while an actor is still bound to the principal', async () => {
    await h.app.principalRegistry.register({
      principalId: USER_PID as Uuid,
      displayName: 'Person' as NonEmpty,
      email: 'person@example.test' as NonEmpty,
      registeredAt: '2026-12-14T21:00:00.000Z',
      maxDelegableRiskTier: 'low',
      allowedSystems: [],
    });
    const res = await call(h, 'DELETE', `/workspace/admin/principals/${USER_PID}`);
    expect(res.status).toBe(409);
    expect(res.body.error).toContain('still has access');
    expect(await h.app.principalRegistry.get(USER_PID as Uuid)).not.toBeNull();
  });

  it('answers 404 for a principal that does not exist', async () => {
    const res = await call(
      h,
      'DELETE',
      '/workspace/admin/principals/aaaaaaaa-0000-4000-8000-00000000dead'
    );
    expect(res.status).toBe(404);
  });
});
