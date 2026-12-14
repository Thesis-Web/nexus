/**
 * Admin Writer Routes — tests
 * SPEC-ADMIN-WRITER §4–§6 (Claude D)
 *
 * Covers:
 *   1. Auth chain — 401/403 for missing claims, non-admin role, missing elevated session
 *   2. Endpoint CRUD — POST add, PUT update (not tested — needs real manifest), DELETE remove
 *   3. Actor CRUD — POST register, PUT update, DELETE hard-delete
 *   4. Connector CRUD — POST add, DELETE remove
 *   5. 501 when manifestWriter not configured
 *   6. 501 when actorRegistry not configured
 *   7. 400 for missing required fields
 *   8. Lock status endpoint
 *
 * Test seam: same fake JWT middleware + mock ElevatedAuthProvider as
 * admin-setup.test.ts. ManifestWriter and ActorRegistry are in-memory mocks.
 *
 * No supertest dependency. We use app.listen(0) + fetch().
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { registerAdminWriterRoutes } from '../../packages/interfaces/api/src/routes/admin-writer.js';
import type {
  ManifestWriter,
  ModeSigner,
  ModeSignerState,
  SecretWriter,
} from '../../packages/interfaces/api/src/routes/admin-writer.js';
import type {
  IdentityClaims,
  ElevatedAuthProvider,
  ElevatedSessionStatus,
  ElevatedAuthChallengeRequest,
  ElevatedAuthChallenge,
  ElevatedAuthVerifyRequest,
  ElevatedSession,
  Actor,
  ActorRegistry,
  ActorClass,
  OctLevel,
  Principal,
  PrincipalRegistry,
  RunLedgerEntry,
  RunLedgerWriter,
  Uuid,
  NonEmpty,
} from '@nexus/contracts';
import { PostgresConnectorFactory } from '@nexus/connector-postgres';
import { MailpitConnectorFactory } from '@nexus/connector-mailpit';
import { ConnectorFactoryRegistry } from '../../packages/core/src/manifest/connectors/connector-factory-registry.js';
import { validateConnectorManifestEntry } from '../../packages/core/src/manifest/connectors/connector-entry-validation.js';
import { ConnectorManifestEntrySchema } from '../../packages/core/src/manifest/connectors/connector-manifest-schema.js';

/**
 * The same three connector types scripts/nexus-bootstrap.ts registers
 * (stub publishes no configuration contract), behind the production
 * entry validator — AMEND-nexus-admin-connector-wiring Law 2.
 */
function productionConnectorEntryValidator(): (
  candidate: unknown
) => ReturnType<typeof validateConnectorManifestEntry> {
  const registry = new ConnectorFactoryRegistry();
  registry.register({ connectorType: 'stub' as NonEmpty, create: () => ({}) });
  registry.register(new PostgresConnectorFactory());
  registry.register(new MailpitConnectorFactory());
  return candidate => validateConnectorManifestEntry(candidate, registry);
}

// ─── Fake JWT middleware (same seam as admin-setup.test.ts) ─────────────────

type Identity =
  | { kind: 'admin'; principalId: string; actorId: string }
  | { kind: 'plain'; principalId: string; actorId: string }
  | { kind: 'none' };

function fakeJwtMiddleware(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const headerVal = req.headers['x-test-identity'];
  const ident: Identity = headerVal
    ? (JSON.parse(String(headerVal)) as Identity)
    : { kind: 'none' };

  if (ident.kind === 'none') {
    next();
    return;
  }
  const roleAssignments: NonEmpty[] =
    ident.kind === 'admin' ? (['nexus-admin'] as NonEmpty[]) : (['user'] as NonEmpty[]);
  const claims: IdentityClaims = {
    principalIdentity: ('Test:' + ident.principalId) as NonEmpty,
    roleAssignments,
    capabilityCeilings: [
      {
        allowedSystems: ['*'],
        allowedCapabilities: ['*'],
        maxRiskTier: 'critical',
      },
    ],
    environmentContext: 'reference' as NonEmpty,
    actorClass: 'HUMAN',
  };

  res.locals['claims'] = claims;
  res.locals['principalId'] = ident.principalId;
  res.locals['actorId'] = ident.actorId;
  next();
}

// ─── Constants ──────────────────────────────────────────────────────────────

const VALID_ELEV = '11111111-1111-1111-1111-111111111111';
const ADMIN_PID = '22222222-2222-2222-2222-222222222222';
const ADMIN_AID = '33333333-3333-3333-3333-333333333333';

// ─── Mock ElevatedAuthProvider ──────────────────────────────────────────────

const mockElevatedAuth: ElevatedAuthProvider = {
  challenge: async (_input: ElevatedAuthChallengeRequest): Promise<ElevatedAuthChallenge> => {
    throw new Error('not used in test');
  },
  verify: async (_input: ElevatedAuthVerifyRequest): Promise<ElevatedSession> => {
    throw new Error('not used in test');
  },
  validateSession: async (
    elevatedSessionId: Uuid,
    principalId: string
  ): Promise<ElevatedSessionStatus> => {
    if ((elevatedSessionId as string) === VALID_ELEV && principalId === ADMIN_PID) {
      return { valid: true, remainingSeconds: 600 };
    }
    return { valid: false, remainingSeconds: 0, reason: 'mock-rejected' as NonEmpty };
  },
};

// ─── Mock ManifestWriter (in-memory) ────────────────────────────────────────

function createMockManifestWriter(): ManifestWriter & {
  _store: Map<string, Record<string, unknown>[]>;
} {
  const store = new Map<string, Record<string, unknown>[]>();

  return {
    _store: store,

    async readEntries(manifestPath: string, arrayKey: string): Promise<Record<string, unknown>[]> {
      const key = `${manifestPath}:${arrayKey}`;
      return store.get(key) ?? [];
    },

    async addEntry(
      manifestPath: string,
      arrayKey: string,
      entry: Record<string, unknown>,
      idKey: string
    ): Promise<Record<string, unknown>[]> {
      const key = `${manifestPath}:${arrayKey}`;
      const arr = store.get(key) ?? [];
      const entryId = entry[idKey];
      if (arr.some(e => e[idKey] === entryId)) {
        throw Object.assign(new Error(`Entry ${String(entryId)} already exists`), {
          statusCode: 409,
        });
      }
      arr.push(entry);
      store.set(key, arr);
      return arr;
    },

    async updateEntry(
      manifestPath: string,
      arrayKey: string,
      entryId: string,
      updates: Record<string, unknown>,
      idKey: string
    ): Promise<Record<string, unknown>[]> {
      const key = `${manifestPath}:${arrayKey}`;
      const arr = store.get(key) ?? [];
      const idx = arr.findIndex(e => e[idKey] === entryId);
      if (idx === -1) {
        throw Object.assign(new Error(`Entry ${entryId} not found`), { statusCode: 404 });
      }
      arr[idx] = { ...arr[idx], ...updates };
      store.set(key, arr);
      return arr;
    },

    async removeEntry(
      manifestPath: string,
      arrayKey: string,
      entryId: string,
      idKey: string
    ): Promise<Record<string, unknown>[]> {
      const key = `${manifestPath}:${arrayKey}`;
      const arr = store.get(key) ?? [];
      const idx = arr.findIndex(e => e[idKey] === entryId);
      if (idx === -1) {
        throw Object.assign(new Error(`Entry ${entryId} not found`), { statusCode: 404 });
      }
      arr.splice(idx, 1);
      store.set(key, arr);
      return arr;
    },
  };
}

// ─── Mock ActorRegistry (in-memory) ─────────────────────────────────────────

function createMockActorRegistry(): ActorRegistry & { _actors: Map<string, Actor> } {
  const actors = new Map<string, Actor>();

  return {
    _actors: actors,
    async get(actorId: Uuid): Promise<Actor | null> {
      return actors.get(actorId) ?? null;
    },
    async getByClass(actorClass: ActorClass): Promise<Actor[]> {
      return [...actors.values()].filter(a => a.actorClass === actorClass);
    },
    async register(actor: Actor): Promise<void> {
      if (actors.has(actor.actorId)) {
        throw new Error(`UNIQUE constraint: actor ${actor.actorId} already exists`);
      }
      actors.set(actor.actorId, actor);
    },
    async update(actorId: Uuid, actor: Actor): Promise<void> {
      if (!actors.has(actorId)) {
        throw new Error(`Actor ${actorId} not found`);
      }
      actors.set(actorId, actor);
    },
    async updateOct(actorId: Uuid, octLevel: OctLevel): Promise<void> {
      const a = actors.get(actorId);
      if (a) actors.set(actorId, { ...a, octLevel });
    },
    async list(): Promise<Actor[]> {
      return [...actors.values()];
    },
    async delete(actorId: Uuid): Promise<void> {
      if (!actors.has(actorId)) {
        throw new Error(`Actor ${actorId} not found`);
      }
      actors.delete(actorId);
    },
  };
}

// ─── Mock PrincipalRegistry (in-memory) ─────────────────────────────────────

function createMockPrincipalRegistry(): PrincipalRegistry & {
  _principals: Map<string, Principal>;
} {
  const principals = new Map<string, Principal>();

  return {
    _principals: principals,
    async get(principalId: Uuid): Promise<Principal | null> {
      return principals.get(principalId) ?? null;
    },
    async register(principal: Principal): Promise<void> {
      principals.set(principal.principalId, principal);
    },
    async list(): Promise<Principal[]> {
      return [...principals.values()];
    },
  };
}

// ─── Mock SecretWriter (in-memory) ──────────────────────────────────────────
// CLAUDE-CODE-SECRET-MANAGEMENT-SPEC test seam — mirrors FileSecretSource's
// admin write surface without touching disk.

function createMockSecretWriter(): SecretWriter & { _values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    _values: values,
    storageLabel: 'mock://secrets',
    async writeSecret(keyName: string, keyValue: string): Promise<void> {
      values.set(keyName, keyValue);
    },
    async deleteSecret(keyName: string): Promise<boolean> {
      return values.delete(keyName);
    },
    async listKeyNames(): Promise<readonly string[]> {
      return [...values.keys()];
    },
  };
}

// ─── Mock RunLedgerWriter (in-memory) ───────────────────────────────────────
// Captures audit events so secret_stored / secret_removed assertions can
// verify both presence and detail shape (no value leakage).

function createMockRunLedgerWriter(): RunLedgerWriter & {
  _entries: Array<Omit<RunLedgerEntry, 'entryId'>>;
} {
  const entries: Array<Omit<RunLedgerEntry, 'entryId'>> = [];
  return {
    _entries: entries,
    async writeEvent(entry: Omit<RunLedgerEntry, 'entryId'>): Promise<void> {
      entries.push(entry);
    },
    async getByRunId(): Promise<RunLedgerEntry[]> {
      return [];
    },
    async tail(): Promise<RunLedgerEntry[]> {
      return [];
    },
    async getLatestRunId(): Promise<Uuid | null> {
      return null;
    },
  };
}

// ─── F4.13 SignedAdminMutation mocks ────────────────────────────────────────
//
// The admin-writer wrapper requires four ports: an Ed25519 verifier, a
// nonce replay store, a server-side signer (for plain-payload UI clients),
// and a daily-bucket infra run id namespace. The tests below post plain
// payloads (the wrapper's UI-session path), so the server signer is the
// active port; the verifier just trusts whatever the signer produced.

import {
  InMemoryAdminMutationNonceStore,
  type AdminMutationVerifierPort,
  type AdminMutationServerSignerPort,
} from '../../packages/interfaces/api/src/middleware/signed-admin-mutation.js';
import { InMemoryInfraRunIdNamespace } from '../../packages/core/src/infra/infra-run-id-namespace.js';
import type { AdminMutationKind, SignedAdminMutation } from '@nexus/contracts';

const passThroughVerifier: AdminMutationVerifierPort = {
  async verify(envelope: SignedAdminMutation<unknown>) {
    return {
      ok: true,
      opener: envelope.opener,
      payloadDigest: 'fixture-digest',
      signatureRef: 'fixture-sigref',
    };
  },
};

function makeFixtureSigner(adminPrincipalId: string): AdminMutationServerSignerPort {
  return {
    async sign<TPayload>(args: {
      opener: NonEmpty;
      mutationKind: AdminMutationKind;
      payload: TPayload;
      issuedAt: string;
      nonce: NonEmpty;
    }): Promise<SignedAdminMutation<TPayload>> {
      // The fixture signer always claims the admin principal so the wrapper's
      // opener-match check passes. Real production wires this to a closure
      // that loads keys/admins/<opener>.keypair.json.
      return {
        mutationKind: args.mutationKind,
        payload: args.payload,
        opener: adminPrincipalId as NonEmpty,
        issuedAt: args.issuedAt as never,
        nonce: args.nonce,
        signature: 'fixture-sig' as never,
      };
    },
  };
}

// ─── App fixture ────────────────────────────────────────────────────────────

function buildApp(opts: {
  includeElevatedAuth?: boolean;
  includeManifestWriter?: boolean;
  includeActorRegistry?: boolean;
  includePrincipalRegistry?: boolean;
  includeSecretWriter?: boolean;
  includeRunLedgerWriter?: boolean;
  includeConnectorEntryValidator?: boolean;
  keyDirectory?: string;
}): {
  app: express.Express;
  start: () => Promise<{ port: number; server: Server }>;
  manifestWriter: ReturnType<typeof createMockManifestWriter>;
  actorRegistry: ReturnType<typeof createMockActorRegistry>;
  principalRegistry: ReturnType<typeof createMockPrincipalRegistry>;
  secretWriter: ReturnType<typeof createMockSecretWriter>;
  runLedgerWriter: ReturnType<typeof createMockRunLedgerWriter>;
} {
  const app = express();
  app.use(express.json());
  app.use('/workspace', fakeJwtMiddleware);

  const manifestWriter = createMockManifestWriter();
  const actorRegistry = createMockActorRegistry();
  const principalRegistry = createMockPrincipalRegistry();
  const secretWriter = createMockSecretWriter();
  const runLedgerWriter = createMockRunLedgerWriter();

  registerAdminWriterRoutes(app, {
    ...(opts.includeElevatedAuth !== false ? { elevatedAuthProvider: mockElevatedAuth } : {}),
    ...(opts.includeManifestWriter !== false ? { manifestWriter } : {}),
    ...(opts.includeActorRegistry !== false ? { actorRegistry } : {}),
    ...(opts.includePrincipalRegistry !== false ? { principalRegistry } : {}),
    ...(opts.includeSecretWriter !== false ? { secretWriter } : {}),
    ...(opts.includeRunLedgerWriter !== false ? { runLedgerWriter } : {}),
    ...(opts.keyDirectory !== undefined ? { keyDirectory: opts.keyDirectory } : {}),
    ...(opts.includeConnectorEntryValidator !== false
      ? { connectorEntryValidator: productionConnectorEntryValidator() }
      : {}),
    // F4.13 wrapper deps — always wired in for these tests so the existing
    // plain-payload route assertions continue to hit the production code
    // path (the wrapper forges an envelope server-side via the signer).
    infraRunIdNamespace: new InMemoryInfraRunIdNamespace(),
    adminMutationVerifier: passThroughVerifier,
    adminMutationNonceStore: new InMemoryAdminMutationNonceStore(),
    adminMutationServerSigner: makeFixtureSigner(ADMIN_PID),
  });

  const start = async (): Promise<{ port: number; server: Server }> =>
    new Promise(resolve => {
      const server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        resolve({ port: addr.port, server });
      });
    });

  return {
    app,
    start,
    manifestWriter,
    actorRegistry,
    principalRegistry,
    secretWriter,
    runLedgerWriter,
  };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function adminHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'X-Test-Identity': JSON.stringify({
      kind: 'admin',
      principalId: ADMIN_PID,
      actorId: ADMIN_AID,
    }),
    'X-Elevated-Session': VALID_ELEV,
  };
}

function plainHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'X-Test-Identity': JSON.stringify({
      kind: 'plain',
      principalId: ADMIN_PID,
      actorId: ADMIN_AID,
    }),
    'X-Elevated-Session': VALID_ELEV,
  };
}

// ─── Test suite ─────────────────────────────────────────────────────────────

describe('admin-writer routes', () => {
  let server: Server;
  let port: number;
  let manifestWriter: ReturnType<typeof createMockManifestWriter>;
  let actorRegistry: ReturnType<typeof createMockActorRegistry>;
  let principalRegistry: ReturnType<typeof createMockPrincipalRegistry>;

  beforeAll(async () => {
    const fixture = buildApp({});
    const r = await fixture.start();
    port = r.port;
    server = r.server;
    manifestWriter = fixture.manifestWriter;
    actorRegistry = fixture.actorRegistry;
    principalRegistry = fixture.principalRegistry;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  beforeEach(() => {
    manifestWriter._store.clear();
    actorRegistry._actors.clear();
    principalRegistry._principals.clear();
  });

  const url = (p: string): string => `http://127.0.0.1:${port}${p}`;

  // ── Auth chain ──────────────────────────────────────────────────────────

  it('returns 401 when JWT did not populate claims', async () => {
    const res = await fetch(url('/workspace/admin/setup/endpoints'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpointId: 'test' }),
    });
    expect(res.status).toBe(401);
  });

  it('returns 403 when caller has no admin role', async () => {
    const res = await fetch(url('/workspace/admin/setup/endpoints'), {
      method: 'POST',
      headers: plainHeaders(),
      body: JSON.stringify({ endpointId: 'test' }),
    });
    expect(res.status).toBe(403);
  });

  it('returns 403 when X-Elevated-Session header is missing', async () => {
    const h = adminHeaders();
    delete h['X-Elevated-Session'];
    const res = await fetch(url('/workspace/admin/setup/endpoints'), {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ endpointId: 'test' }),
    });
    expect(res.status).toBe(403);
  });

  // ── Surface 1: Model Endpoints ──────────────────────────────────────────

  it('POST /endpoints — adds endpoint and returns requiresRestart: true', async () => {
    const res = await fetch(url('/workspace/admin/setup/endpoints'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        endpointId: 'test-ollama',
        url: 'http://localhost:11434/api/chat',
        adapterId: 'ollama-chat-v1',
        modelName: 'llama3.2',
        tier: 'on_prem_general',
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: { endpointId: string; requiresRestart: boolean };
    };
    expect(body.ok).toBe(true);
    expect(body.data.endpointId).toBe('test-ollama');
    expect(body.data.requiresRestart).toBe(true);
  });

  it('POST /endpoints — 409 on duplicate endpointId', async () => {
    const payload = JSON.stringify({
      endpointId: 'dup-ep',
      url: 'http://localhost:11434/api/chat',
      adapterId: 'ollama-chat-v1',
      modelName: 'llama3.2',
    });
    await fetch(url('/workspace/admin/setup/endpoints'), {
      method: 'POST',
      headers: adminHeaders(),
      body: payload,
    });
    const res = await fetch(url('/workspace/admin/setup/endpoints'), {
      method: 'POST',
      headers: adminHeaders(),
      body: payload,
    });
    expect(res.status).toBe(409);
  });

  it('POST /endpoints — 400 when required fields missing', async () => {
    const res = await fetch(url('/workspace/admin/setup/endpoints'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({ endpointId: 'no-url' }),
    });
    expect(res.status).toBe(400);
  });

  it('DELETE /endpoints/:id — removes endpoint', async () => {
    await fetch(url('/workspace/admin/setup/endpoints'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        endpointId: 'to-delete',
        url: 'http://localhost:11434',
        adapterId: 'ollama-chat-v1',
        modelName: 'llama3.2',
      }),
    });
    const res = await fetch(url('/workspace/admin/setup/endpoints/to-delete'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; data: { removed: boolean } };
    expect(body.data.removed).toBe(true);
  });

  it('DELETE /endpoints/:id — 404 for nonexistent', async () => {
    const res = await fetch(url('/workspace/admin/setup/endpoints/ghost'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(404);
  });

  // ── Surface 2: Actors & Agents ──────────────────────────────────────────

  it('POST /actors — registers actor, requiresRestart: false', async () => {
    const res = await fetch(url('/workspace/admin/setup/actors'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        actorId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        actorClass: 'SUPERVISED_AGENT',
        principalId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        displayName: 'test-agent',
        environment: 'reference',
        octLevel: 'OCT-OPEN',
        riskCeiling: 'medium',
        allowedSystems: ['stub'],
        allowedCapabilities: ['read:record:single'],
        owner: 'test-owner',
        purpose: 'test-purpose',
        reviewCadence: 'quarterly',
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: { actorId: string; requiresRestart: boolean };
    };
    expect(body.ok).toBe(true);
    expect(body.data.requiresRestart).toBe(false);
  });

  it('POST /actors — 400 when required fields missing', async () => {
    const res = await fetch(url('/workspace/admin/setup/actors'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({ actorId: 'no-class' }),
    });
    expect(res.status).toBe(400);
  });

  it('PUT /actors/:id — updates existing actor', async () => {
    const aid = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
    // Seed actor directly in mock
    actorRegistry._actors.set(aid, {
      actorId: aid,
      actorClass: 'SUPERVISED_AGENT',
      principalId: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
      displayName: 'old-name' as NonEmpty,
      environment: 'reference',
      octLevel: 'OCT-OPEN',
      riskCeiling: 'medium',
      allowedSystems: ['stub'],
      allowedCapabilities: [],
      enabled: true,
      registeredAt: new Date().toISOString(),
      owner: 'test' as NonEmpty,
      purpose: 'test' as NonEmpty,
      reviewCadence: 'quarterly' as NonEmpty,
    } as Actor);

    const res = await fetch(url(`/workspace/admin/setup/actors/${aid}`), {
      method: 'PUT',
      headers: adminHeaders(),
      body: JSON.stringify({ displayName: 'new-name' }),
    });
    expect(res.status).toBe(200);
    const updated = actorRegistry._actors.get(aid);
    expect(updated?.displayName).toBe('new-name');
  });

  // F4.16 / Q2 / HL #10 — OCT-BP-01: generic actor update rejects any
  // octLevel field in body. The lawful OCT mutation surface is the
  // signed assignOct flow (Spec F4.5); generic updates cannot launder
  // an OCT change.
  it('PUT /actors/:id — rejects octLevel in body (F4.16 OCT-BP-01)', async () => {
    const aid = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
    actorRegistry._actors.set(aid, {
      actorId: aid,
      actorClass: 'SUPERVISED_AGENT',
      principalId: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
      displayName: 'oct-test' as NonEmpty,
      environment: 'reference',
      octLevel: 'OCT-OPEN',
      riskCeiling: 'medium',
      allowedSystems: ['stub'],
      allowedCapabilities: [],
      enabled: true,
      registeredAt: new Date().toISOString(),
      owner: 'test' as NonEmpty,
      purpose: 'test' as NonEmpty,
      reviewCadence: 'quarterly' as NonEmpty,
    } as Actor);

    const res = await fetch(url(`/workspace/admin/setup/actors/${aid}`), {
      method: 'PUT',
      headers: adminHeaders(),
      body: JSON.stringify({ displayName: 'still-open', octLevel: 'OCT-SECURE' }),
    });
    expect(res.status).toBe(400);
    // Mutation must NOT have taken effect — neither the OCT field nor the
    // displayName from the rejected body.
    expect(actorRegistry._actors.get(aid)?.octLevel).toBe('OCT-OPEN');
    expect(actorRegistry._actors.get(aid)?.displayName).toBe('oct-test');
  });

  it('PUT /actors/:id — 404 for nonexistent', async () => {
    const res = await fetch(
      url('/workspace/admin/setup/actors/00000000-0000-0000-0000-000000000000'),
      {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ displayName: 'nope' }),
      }
    );
    expect(res.status).toBe(404);
  });

  it('DELETE /actors/:id — hard-deletes actor', async () => {
    const aid = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
    actorRegistry._actors.set(aid, {
      actorId: aid,
      actorClass: 'SUPERVISED_AGENT',
      principalId: 'ffffffff-ffff-ffff-ffff-ffffffffffff',
      displayName: 'doomed' as NonEmpty,
      environment: 'reference',
      octLevel: 'OCT-OPEN',
      riskCeiling: 'low',
      allowedSystems: ['stub'],
      allowedCapabilities: [],
      enabled: true,
      registeredAt: new Date().toISOString(),
      owner: 'test' as NonEmpty,
      purpose: 'test' as NonEmpty,
      reviewCadence: 'quarterly' as NonEmpty,
    } as Actor);

    const res = await fetch(url(`/workspace/admin/setup/actors/${aid}`), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; data: { deleted: boolean } };
    expect(body.data.deleted).toBe(true);
    expect(actorRegistry._actors.has(aid)).toBe(false);
  });

  // ── Surface 3: Connectors ──────────────────────────────────────────────

  it('POST /connectors — adds connector, requiresRestart: true', async () => {
    // CLAUDE-CODE-AUDIT-TIGHTEN-PHASE-AB §2 — allowedSystems is now
    // required (Zod) with concrete-identifier validation. The previous
    // route default of `['*']` was a wildcard violation removed in
    // Phase B; tests have to send explicit systems to match the boundary.
    const res = await fetch(url('/workspace/admin/setup/connectors'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        connectorId: 'test-pg',
        connectorType: 'stub',
        allowedSystems: ['stub'],
        dataClass: 'public',
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: { connectorId: string; requiresRestart: boolean };
    };
    expect(body.ok).toBe(true);
    expect(body.data.connectorId).toBe('test-pg');
    expect(body.data.requiresRestart).toBe(true);
  });

  it('DELETE /connectors/:id — removes connector', async () => {
    await fetch(url('/workspace/admin/setup/connectors'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        connectorId: 'to-rm',
        connectorType: 'stub',
        allowedSystems: ['stub'],
        dataClass: 'public',
      }),
    });
    const res = await fetch(url('/workspace/admin/setup/connectors/to-rm'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; data: { removed: boolean } };
    expect(body.data.removed).toBe(true);
  });

  it('POST /connectors — rejects wildcard (*) in allowedSystems with 400 + details', async () => {
    // CLAUDE-CODE-AUDIT-TIGHTEN-PHASE-AB §2c — wildcard rejection at
    // schema level. The route MUST never write `*` into the manifest;
    // the old server-side `if (!entry.allowedSystems) entry.allowedSystems = ['*']`
    // default has been replaced by an explicit Zod refinement.
    const res = await fetch(url('/workspace/admin/setup/connectors'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        connectorId: 'wildcard-rejected',
        connectorType: 'stub',
        allowedSystems: ['*'],
        dataClass: 'public',
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      ok: boolean;
      error: string;
      details: ReadonlyArray<{ path: string; message: string }>;
    };
    expect(body.ok).toBe(false);
    expect(body.error).toBe('Validation failed');
    expect(body.details.some(d => /wildcard/i.test(d.message))).toBe(true);
  });

  // ── Catalog ─────────────────────────────────────────────────────────────

  it('GET /catalog — returns governed constants and raw manifest entries', async () => {
    // Seed disabled + enabled entries to prove catalog includes both.
    manifestWriter._store.set('config/nvg/endpoints.v1.yaml:endpoints', [
      {
        endpointId: 'enabled-ep',
        url: 'http://x',
        adapterId: 'ollama-chat-v1',
        modelName: 'llama3.2',
        tier: 'on_prem_general',
        enabled: true,
        auth: { kind: 'none' },
      },
      {
        endpointId: 'disabled-ep',
        url: 'http://y',
        adapterId: 'openai-chat-v1',
        modelName: 'gpt-4o',
        tier: 'frontier_general',
        enabled: false,
        auth: { kind: 'bearer' },
      },
    ]);
    manifestWriter._store.set('config/connectors/connectors.v1.yaml:connectors', [
      { connectorId: 'stub-conn', connectorType: 'stub', enabled: true },
    ]);
    // AMEND-nexus-admin-dashboard-full-buildout §4.2 — seed all seven new
    // manifest surfaces so the catalog response exposes them for panel
    // dropdowns + cross-surface FK validation.
    manifestWriter._store.set('config/identity/providers.v1.yaml:providers', [
      { providerId: 'local-default', providerType: 'local', enabled: true, configuration: {} },
    ]);
    manifestWriter._store.set('config/channels/channels.v1.yaml:channels', [
      { channelId: 'cli-approval', channelType: 'cli', enabled: true, configuration: {} },
    ]);
    manifestWriter._store.set('config/orchestrators/orchestrators.v1.yaml:orchestrators', [
      { orchestratorSocketId: 'ref-orch', orchestratorType: 'ref-deterministic', enabled: true },
    ]);
    manifestWriter._store.set('config/workspace/workspaces.v1.yaml:workspaces', [
      { workspaceSocketId: 'http-ws', workspaceType: 'http', enabled: true },
    ]);
    manifestWriter._store.set('config/mailbox/mailboxes.v1.yaml:mailboxes', [
      { mailboxId: 'primary', mailboxType: 'jsonl-file', enabled: true, required: true },
    ]);
    manifestWriter._store.set('config/compile/compilers.v1.yaml:compilers', [
      { compilerSocketId: 'ref-compile', compilerType: 'deterministic', enabled: true },
    ]);
    manifestWriter._store.set('config/output/compile-return.v1.yaml:returnEndpoints', [
      { returnEndpointId: 'http-return', endpointType: 'http_callback', enabled: true },
    ]);
    // Seed an actor + a principal so allActors and principals come back populated.
    const seedActorId = '99999999-9999-4999-a999-999999999999' as Uuid;
    const seedPrincipalId = '00000000-0000-4000-a000-000000000001' as Uuid;
    actorRegistry._actors.set(seedActorId, {
      actorId: seedActorId,
      actorClass: 'SUPERVISED_AGENT',
      principalId: seedPrincipalId,
      displayName: 'seed-agent' as NonEmpty,
      environment: 'reference',
      octLevel: 'OCT-OPEN',
      riskCeiling: 'medium',
      allowedSystems: ['stub'],
      allowedCapabilities: ['read:record:single'],
      enabled: true,
      registeredAt: new Date().toISOString(),
      owner: 'tester' as NonEmpty,
      purpose: 'seed' as NonEmpty,
      reviewCadence: 'quarterly' as NonEmpty,
    } as Actor);
    principalRegistry._principals.set(seedPrincipalId, {
      principalId: seedPrincipalId,
      displayName: 'dev-admin' as NonEmpty,
      email: 'admin@example.com' as NonEmpty,
      registeredAt: new Date().toISOString(),
      maxDelegableRiskTier: 'critical',
      allowedSystems: ['*'],
    });

    const res = await fetch(url('/workspace/admin/setup/catalog'), { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: {
        actorClasses: { id: string }[];
        octLevels: { id: string }[];
        riskTiers: { id: string; order: number }[];
        modelTiers: { id: string }[];
        capabilityIds: string[];
        authKinds: { id: string; requiresSecret: boolean }[];
        allEndpoints: Record<string, unknown>[];
        allConnectors: Record<string, unknown>[];
        allActors: Record<string, unknown>[];
        principals: Record<string, unknown>[];
        allIdentityProviders: Record<string, unknown>[];
        allChannels: Record<string, unknown>[];
        allOrchestrators: Record<string, unknown>[];
        allWorkspaces: Record<string, unknown>[];
        allMailboxes: Record<string, unknown>[];
        allCompilers: Record<string, unknown>[];
        allReturnEndpoints: Record<string, unknown>[];
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data.actorClasses.map(a => a.id)).toContain('HUMAN');
    expect(body.data.actorClasses.map(a => a.id)).toContain('AUTONOMOUS_AGENT');
    expect(body.data.octLevels.map(o => o.id)).toContain('OCT-SECURE');
    expect(body.data.riskTiers.find(r => r.id === 'critical')?.order).toBe(3);
    expect(body.data.modelTiers.map(m => m.id)).toContain('on_prem_general');
    expect(body.data.modelTiers.map(m => m.id)).toContain('frontier_general');
    expect(body.data.capabilityIds).toContain('read:record:single');
    expect(body.data.capabilityIds).toContain('execute:automation');
    expect(body.data.authKinds.find(a => a.id === 'api_key')?.requiresSecret).toBe(true);
    expect(body.data.authKinds.find(a => a.id === 'none')?.requiresSecret).toBe(false);
    // Both enabled and disabled entries returned.
    expect(body.data.allEndpoints).toHaveLength(2);
    expect(body.data.allEndpoints.map(e => e['endpointId'])).toEqual(['enabled-ep', 'disabled-ep']);
    expect(body.data.allConnectors).toHaveLength(1);
    // Actors + principals come back populated.
    expect(body.data.allActors).toHaveLength(1);
    expect(body.data.allActors[0]?.['displayName']).toBe('seed-agent');
    expect(body.data.principals).toHaveLength(1);
    expect(body.data.principals[0]?.['principalId']).toBe(seedPrincipalId);
    // AMEND-nexus-admin-dashboard-full-buildout §4.2 — seven new arrays
    // exposed for panel dropdowns and cross-surface FK validation.
    expect(body.data.allIdentityProviders).toHaveLength(1);
    expect(body.data.allIdentityProviders[0]?.['providerId']).toBe('local-default');
    expect(body.data.allChannels).toHaveLength(1);
    expect(body.data.allChannels[0]?.['channelId']).toBe('cli-approval');
    expect(body.data.allOrchestrators).toHaveLength(1);
    expect(body.data.allOrchestrators[0]?.['orchestratorSocketId']).toBe('ref-orch');
    expect(body.data.allWorkspaces).toHaveLength(1);
    expect(body.data.allWorkspaces[0]?.['workspaceSocketId']).toBe('http-ws');
    expect(body.data.allMailboxes).toHaveLength(1);
    expect(body.data.allMailboxes[0]?.['mailboxId']).toBe('primary');
    expect(body.data.allCompilers).toHaveLength(1);
    expect(body.data.allCompilers[0]?.['compilerSocketId']).toBe('ref-compile');
    expect(body.data.allReturnEndpoints).toHaveLength(1);
    expect(body.data.allReturnEndpoints[0]?.['returnEndpointId']).toBe('http-return');
  });

  it('GET /catalog — missing manifests degrade to empty arrays for all seven new surfaces', async () => {
    // No manifests seeded — every all* array should come back as []
    // (readEntries is wrapped in .catch(() => []) per spec §4.2).
    const res = await fetch(url('/workspace/admin/setup/catalog'), { headers: adminHeaders() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: {
        allIdentityProviders: unknown[];
        allChannels: unknown[];
        allOrchestrators: unknown[];
        allWorkspaces: unknown[];
        allMailboxes: unknown[];
        allCompilers: unknown[];
        allReturnEndpoints: unknown[];
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data.allIdentityProviders).toEqual([]);
    expect(body.data.allChannels).toEqual([]);
    expect(body.data.allOrchestrators).toEqual([]);
    expect(body.data.allWorkspaces).toEqual([]);
    expect(body.data.allMailboxes).toEqual([]);
    expect(body.data.allCompilers).toEqual([]);
    expect(body.data.allReturnEndpoints).toEqual([]);
  });

  it('GET /catalog — 401 without claims', async () => {
    const res = await fetch(url('/workspace/admin/setup/catalog'));
    expect(res.status).toBe(401);
  });

  it('GET /catalog — 403 without admin role', async () => {
    const res = await fetch(url('/workspace/admin/setup/catalog'), {
      headers: plainHeaders(),
    });
    expect(res.status).toBe(403);
  });

  // ── Discover ────────────────────────────────────────────────────────────

  it('POST /discover — 400 on missing baseUrl', async () => {
    const res = await fetch(url('/workspace/admin/setup/discover'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
  });

  it('POST /discover — 400 on invalid URL', async () => {
    const res = await fetch(url('/workspace/admin/setup/discover'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({ baseUrl: 'not a url' }),
    });
    expect(res.status).toBe(400);
  });

  it('POST /discover — 400 on non-http protocol', async () => {
    const res = await fetch(url('/workspace/admin/setup/discover'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({ baseUrl: 'file:///etc/passwd' }),
    });
    expect(res.status).toBe(400);
  });

  it('POST /discover — probes /api/tags and returns models on success', async () => {
    // Stand up a tiny ollama-shaped server for the probe to hit.
    const fakeOllama = express();
    fakeOllama.get('/api/tags', (_req, res) =>
      res.json({
        models: [
          {
            name: 'llama3.2:latest',
            model: 'llama3.2:latest',
            size: 1234567,
            modified_at: '2026-01-02T03:04:05Z',
          },
          { name: 'qwen3:8b' },
        ],
      })
    );
    const ollamaServer = await new Promise<Server>(resolve => {
      const s = fakeOllama.listen(0, '127.0.0.1', () => resolve(s));
    });
    const ollamaPort = (ollamaServer.address() as AddressInfo).port;

    try {
      const res = await fetch(url('/workspace/admin/setup/discover'), {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({
          baseUrl: `http://127.0.0.1:${ollamaPort}/api/chat`,
          adapterId: 'ollama-chat-v1',
        }),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        data: { probedUrl: string; models: { name: string; size?: number }[] };
      };
      expect(body.ok).toBe(true);
      expect(body.data.probedUrl).toBe(`http://127.0.0.1:${ollamaPort}/api/tags`);
      expect(body.data.models).toHaveLength(2);
      expect(body.data.models[0]?.name).toBe('llama3.2:latest');
      expect(body.data.models[0]?.size).toBe(1234567);
      expect(body.data.models[1]?.name).toBe('qwen3:8b');
    } finally {
      await new Promise<void>(resolve => ollamaServer.close(() => resolve()));
    }
  });

  it('POST /discover — 502 on probe target HTTP error', async () => {
    const fakeOllama = express();
    fakeOllama.get('/api/tags', (_req, res) => res.status(500).json({ error: 'down' }));
    const errServer = await new Promise<Server>(resolve => {
      const s = fakeOllama.listen(0, '127.0.0.1', () => resolve(s));
    });
    const errPort = (errServer.address() as AddressInfo).port;
    try {
      const res = await fetch(url('/workspace/admin/setup/discover'), {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ baseUrl: `http://127.0.0.1:${errPort}` }),
      });
      expect(res.status).toBe(502);
    } finally {
      await new Promise<void>(resolve => errServer.close(() => resolve()));
    }
  });

  // ── Identity providers (AMEND-admin-dashboard §3.1) ─────────────────────

  it('POST /identity-providers — adds a provider and reports restart required', async () => {
    const res = await fetch(url('/workspace/admin/setup/identity-providers'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        providerId: 'corp-oidc',
        providerType: 'oidc',
        configuration: {
          issuerUrl: 'https://idp.example.com',
          clientId: 'nexus',
          clientSecretRef: 'file:OIDC_CLIENT_SECRET',
          redirectUri: 'https://nexus.local/cb',
          scopes: ['openid'],
        },
        enabled: true,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: { providerId: string; requiresRestart: boolean };
    };
    expect(body.ok).toBe(true);
    expect(body.data.providerId).toBe('corp-oidc');
    expect(body.data.requiresRestart).toBe(true);
    expect(manifestWriter._store.get('config/identity/providers.v1.yaml:providers')).toHaveLength(
      1
    );
  });

  it('PUT /identity-providers/:id — updates configuration', async () => {
    manifestWriter._store.set('config/identity/providers.v1.yaml:providers', [
      { providerId: 'local-1', providerType: 'local', configuration: {}, enabled: true },
    ]);
    const res = await fetch(url('/workspace/admin/setup/identity-providers/local-1'), {
      method: 'PUT',
      headers: adminHeaders(),
      body: JSON.stringify({ configuration: { sessionTtlMinutes: 120 } }),
    });
    expect(res.status).toBe(200);
    const updated = manifestWriter._store.get('config/identity/providers.v1.yaml:providers')?.[0];
    expect(updated?.['configuration']).toEqual({ sessionTtlMinutes: 120 });
  });

  it('DELETE /identity-providers/:id — refuses to remove the last enabled provider', async () => {
    manifestWriter._store.set('config/identity/providers.v1.yaml:providers', [
      { providerId: 'only-1', providerType: 'local', configuration: {}, enabled: true },
    ]);
    const res = await fetch(url('/workspace/admin/setup/identity-providers/only-1'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.error).toMatch(/last enabled identity provider/i);
  });

  it('DELETE /identity-providers/:id — succeeds when other enabled providers exist', async () => {
    manifestWriter._store.set('config/identity/providers.v1.yaml:providers', [
      { providerId: 'p1', providerType: 'local', configuration: {}, enabled: true },
      { providerId: 'p2', providerType: 'oidc', configuration: {}, enabled: true },
    ]);
    const res = await fetch(url('/workspace/admin/setup/identity-providers/p1'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    expect(manifestWriter._store.get('config/identity/providers.v1.yaml:providers')).toHaveLength(
      1
    );
  });

  it('DELETE /identity-providers/:id — allows removing a disabled provider even if it is last', async () => {
    manifestWriter._store.set('config/identity/providers.v1.yaml:providers', [
      { providerId: 'disabled-only', providerType: 'local', configuration: {}, enabled: false },
    ]);
    const res = await fetch(url('/workspace/admin/setup/identity-providers/disabled-only'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
  });

  it('POST /identity-providers — rejects unknown extra fields (.strict)', async () => {
    const res = await fetch(url('/workspace/admin/setup/identity-providers'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        providerId: 'x',
        providerType: 'local',
        configuration: {},
        enabled: true,
        someUnknownField: 'reject me',
      }),
    });
    expect(res.status).toBe(400);
  });

  // ── Approval channels (AMEND-admin-dashboard §3.2) ──────────────────────

  it('POST /approval-channels — adds a slack channel', async () => {
    const res = await fetch(url('/workspace/admin/setup/approval-channels'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({
        channelId: 'ops-slack',
        channelType: 'slack',
        configuration: {
          workspaceUrl: 'https://example.slack.com',
          channel: '#approvals',
          botTokenRef: 'file:SLACK_BOT_TOKEN',
        },
        enabled: true,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: { channelId: string; requiresRestart: boolean };
    };
    expect(body.data.channelId).toBe('ops-slack');
    expect(body.data.requiresRestart).toBe(true);
  });

  it('PUT /approval-channels/:id — updates configuration', async () => {
    manifestWriter._store.set('config/channels/channels.v1.yaml:channels', [
      { channelId: 'webhook-1', channelType: 'webhook', configuration: {}, enabled: true },
    ]);
    const res = await fetch(url('/workspace/admin/setup/approval-channels/webhook-1'), {
      method: 'PUT',
      headers: adminHeaders(),
      body: JSON.stringify({ configuration: { url: 'https://hook.example/cb', timeoutMs: 8000 } }),
    });
    expect(res.status).toBe(200);
    const updated = manifestWriter._store.get('config/channels/channels.v1.yaml:channels')?.[0];
    expect((updated?.['configuration'] as Record<string, unknown>)?.['timeoutMs']).toBe(8000);
  });

  it('DELETE /approval-channels/:id — refuses last enabled channel', async () => {
    manifestWriter._store.set('config/channels/channels.v1.yaml:channels', [
      { channelId: 'cli', channelType: 'cli', configuration: {}, enabled: true },
    ]);
    const res = await fetch(url('/workspace/admin/setup/approval-channels/cli'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/last enabled approval channel/i);
  });

  it('DELETE /approval-channels/:id — succeeds with multiple enabled channels', async () => {
    manifestWriter._store.set('config/channels/channels.v1.yaml:channels', [
      { channelId: 'cli', channelType: 'cli', configuration: {}, enabled: true },
      { channelId: 'webhook-1', channelType: 'webhook', configuration: {}, enabled: true },
    ]);
    const res = await fetch(url('/workspace/admin/setup/approval-channels/webhook-1'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
  });

  // ── Orchestrators (AMEND-admin-dashboard §3.3) ──────────────────────────

  const fullOrchestratorBody = (overrides: Record<string, unknown> = {}) => ({
    orchestratorSocketId: 'ref-2',
    orchestratorType: 'reference_deterministic',
    enabled: true,
    orchestratorActorId: '00000000-0000-4000-a000-000000000002',
    plannerMode: 'deterministic_first',
    maxSplitDepth: 3,
    planCheckbackDefault: true,
    secureMode: {
      octSecureDefault: 'single_agent_no_helper',
      allowSecureMultiAgentOnlyBySignedPolicy: true,
    },
    retryPolicy: { transientAutoRetryCount: 1 },
    timeouts: { systemActionMs: 30000, modelCallMs: 60000 },
    outputSlotPolicy: 'strict_declared_slots',
    configuration: {},
    plannerType: 'db-lexicon-transformer-v0',
    plannerVersion: '0.1.0',
    plannerConfiguration: {},
    planAmendment: { enabled: true, maxAmendments: 3, requiresCheckback: false },
    partialCompletion: {
      enabled: true,
      minRequiredCompletedNodes: 1,
      compileOnPartial: true,
    },
    maxToolTurnsPerNode: 6,
    ...overrides,
  });

  it('POST /orchestrators — adds an orchestrator with full nested config', async () => {
    const res = await fetch(url('/workspace/admin/setup/orchestrators'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(fullOrchestratorBody()),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: { orchestratorSocketId: string; requiresRestart: boolean };
    };
    expect(body.data.orchestratorSocketId).toBe('ref-2');
    expect(body.data.requiresRestart).toBe(true);
  });

  it('POST /orchestrators — rejects maxToolTurnsPerNode < 1', async () => {
    const res = await fetch(url('/workspace/admin/setup/orchestrators'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(fullOrchestratorBody({ maxToolTurnsPerNode: 0 })),
    });
    expect(res.status).toBe(400);
  });

  it('POST /orchestrators — rejects bogus plannerMode', async () => {
    const res = await fetch(url('/workspace/admin/setup/orchestrators'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(fullOrchestratorBody({ plannerMode: 'bogus' })),
    });
    expect(res.status).toBe(400);
  });

  it('PUT /orchestrators/:socketId — updates maxToolTurnsPerNode', async () => {
    manifestWriter._store.set('config/orchestrators/orchestrators.v1.yaml:orchestrators', [
      fullOrchestratorBody({ orchestratorSocketId: 'ref-1' }),
    ]);
    const res = await fetch(url('/workspace/admin/setup/orchestrators/ref-1'), {
      method: 'PUT',
      headers: adminHeaders(),
      body: JSON.stringify({ maxToolTurnsPerNode: 3 }),
    });
    expect(res.status).toBe(200);
    const updated = manifestWriter._store.get(
      'config/orchestrators/orchestrators.v1.yaml:orchestrators'
    )?.[0];
    expect(updated?.['maxToolTurnsPerNode']).toBe(3);
  });

  it('DELETE /orchestrators/:socketId — refuses last enabled orchestrator', async () => {
    manifestWriter._store.set('config/orchestrators/orchestrators.v1.yaml:orchestrators', [
      fullOrchestratorBody({ orchestratorSocketId: 'only-orch' }),
    ]);
    const res = await fetch(url('/workspace/admin/setup/orchestrators/only-orch'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/last enabled orchestrator/i);
  });

  // ── Workspaces (AMEND-admin-dashboard §3.4) ─────────────────────────────

  const fullWorkspaceBody = (overrides: Record<string, unknown> = {}) => ({
    workspaceSocketId: 'http-2',
    workspaceType: 'reference_http',
    enabled: true,
    entryMode: 'governed_only',
    baseUrl: 'http://localhost:4200',
    returnEndpointId: 'http-return',
    capabilities: {
      promptEntry: true,
      planReview: true,
      finalDisplay: true,
      fileSpace: false,
    },
    configuration: {},
    ...overrides,
  });

  it('POST /workspaces — adds a workspace', async () => {
    const res = await fetch(url('/workspace/admin/setup/workspaces'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(fullWorkspaceBody()),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: { workspaceSocketId: string; requiresRestart: boolean };
    };
    expect(body.data.workspaceSocketId).toBe('http-2');
  });

  it('POST /workspaces — rejects entryMode outside governed_only/free_chat enum', async () => {
    const res = await fetch(url('/workspace/admin/setup/workspaces'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(fullWorkspaceBody({ entryMode: 'direct' })),
    });
    expect(res.status).toBe(400);
  });

  it('PUT /workspaces/:id — refuses to set entryMode outside enum', async () => {
    manifestWriter._store.set('config/workspace/workspaces.v1.yaml:workspaces', [
      fullWorkspaceBody({ workspaceSocketId: 'wsx' }),
    ]);
    const res = await fetch(url('/workspace/admin/setup/workspaces/wsx'), {
      method: 'PUT',
      headers: adminHeaders(),
      body: JSON.stringify({ entryMode: 'direct' }),
    });
    expect(res.status).toBe(400);
  });

  // AMEND-nexus-planner-chat-tier-v0-2-0.md §3.7 — entryMode unlock tests.

  const fullChatWorkspaceBody = (overrides: Record<string, unknown> = {}) => ({
    workspaceSocketId: 'chat-ws',
    workspaceType: 'chat_workspace',
    enabled: true,
    entryMode: 'free_chat',
    baseUrl: 'http://localhost:4200/chat',
    returnEndpointId: 'http-return',
    capabilities: {
      promptEntry: true,
      planReview: false,
      finalDisplay: true,
      fileSpace: false,
    },
    configuration: { defaultChatAgentId: '00000000-0000-4000-a000-000000000004' },
    ...overrides,
  });

  it('POST /workspaces — accepts entryMode: free_chat with valid cross-field shape', async () => {
    const res = await fetch(url('/workspace/admin/setup/workspaces'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(fullChatWorkspaceBody()),
    });
    expect(res.status).toBe(200);
  });

  it('POST /workspaces — rejects free_chat with planReview: true', async () => {
    const res = await fetch(url('/workspace/admin/setup/workspaces'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(
        fullChatWorkspaceBody({
          capabilities: {
            promptEntry: true,
            planReview: true,
            finalDisplay: true,
            fileSpace: false,
          },
        })
      ),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/planReview === false/);
  });

  it('POST /workspaces — rejects free_chat with fileSpace: true', async () => {
    const res = await fetch(url('/workspace/admin/setup/workspaces'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(
        fullChatWorkspaceBody({
          capabilities: {
            promptEntry: true,
            planReview: false,
            finalDisplay: true,
            fileSpace: true,
          },
        })
      ),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/fileSpace === false/);
  });

  it('POST /workspaces — rejects free_chat without defaultChatAgentId', async () => {
    const res = await fetch(url('/workspace/admin/setup/workspaces'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(fullChatWorkspaceBody({ configuration: {} })),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/defaultChatAgentId/);
  });

  it('PUT /workspaces/:id — updates baseUrl + capabilities', async () => {
    manifestWriter._store.set('config/workspace/workspaces.v1.yaml:workspaces', [
      fullWorkspaceBody({ workspaceSocketId: 'wsy' }),
    ]);
    const res = await fetch(url('/workspace/admin/setup/workspaces/wsy'), {
      method: 'PUT',
      headers: adminHeaders(),
      body: JSON.stringify({
        baseUrl: 'http://localhost:5000',
        capabilities: {
          promptEntry: true,
          planReview: false,
          finalDisplay: true,
          fileSpace: true,
        },
      }),
    });
    expect(res.status).toBe(200);
    const stored = manifestWriter._store.get('config/workspace/workspaces.v1.yaml:workspaces')?.[0];
    expect(stored?.['baseUrl']).toBe('http://localhost:5000');
    expect((stored?.['capabilities'] as Record<string, boolean>)?.['fileSpace']).toBe(true);
  });

  it('DELETE /workspaces/:id — refuses last enabled workspace', async () => {
    manifestWriter._store.set('config/workspace/workspaces.v1.yaml:workspaces', [
      fullWorkspaceBody({ workspaceSocketId: 'only-ws' }),
    ]);
    const res = await fetch(url('/workspace/admin/setup/workspaces/only-ws'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(409);
  });

  // AMEND-nexus-admin-dashboard §7 R2 mitigation completion (Arc 2 fixup) —
  // workspace deletion must reverse-FK-check return endpoints. §3.5.c only
  // prevents new orphan endpoints (forward direction); without this guard the
  // operator can delete the workspace, leaving previously-created return
  // endpoints with dangling targetWorkspaceSocketId.
  it('DELETE /workspaces/:id — refuses when a return endpoint targets it', async () => {
    manifestWriter._store.set('config/workspace/workspaces.v1.yaml:workspaces', [
      fullWorkspaceBody({ workspaceSocketId: 'ws-with-return' }),
      fullWorkspaceBody({ workspaceSocketId: 'spare-ws' }), // satisfies last-enabled guard
    ]);
    manifestWriter._store.set('config/output/compile-return.v1.yaml:returnEndpoints', [
      {
        returnEndpointId: 're-pointing-at-ws',
        endpointType: 'http_callback',
        enabled: true,
        targetWorkspaceSocketId: 'ws-with-return',
        url: 'http://x/y',
        auth: { kind: 'signed_callback', keyId: 'k' },
        acceptedArtifactTypes: ['final_response.v1'],
        configuration: {},
      },
    ]);
    const res = await fetch(url('/workspace/admin/setup/workspaces/ws-with-return'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/in use by return endpoint/i);
    expect(body.error).toMatch(/re-pointing-at-ws/);
  });

  it('DELETE /workspaces/:id — succeeds once dependent return endpoints are removed', async () => {
    manifestWriter._store.set('config/workspace/workspaces.v1.yaml:workspaces', [
      fullWorkspaceBody({ workspaceSocketId: 'now-orphanable' }),
      fullWorkspaceBody({ workspaceSocketId: 'spare-ws' }),
    ]);
    // No return endpoints reference 'now-orphanable' — empty array.
    manifestWriter._store.set('config/output/compile-return.v1.yaml:returnEndpoints', []);
    const res = await fetch(url('/workspace/admin/setup/workspaces/now-orphanable'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
  });

  // ── Mailboxes (AMEND-admin-dashboard §3.5.a) ────────────────────────────

  const fullMailboxBody = (overrides: Record<string, unknown> = {}) => ({
    mailboxId: 'mb-2',
    mailboxType: 'jsonl-file',
    enabled: true,
    required: false,
    storageRoot: 'runs/mailbox',
    retentionPolicy: { payloadTtlSeconds: 3600, metadataRetention: 'run_ledger' },
    classificationRequired: true,
    digestRequired: true,
    configuration: {},
    ...overrides,
  });

  it('POST /mailboxes — adds a file-backed mailbox', async () => {
    const res = await fetch(url('/workspace/admin/setup/mailboxes'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(fullMailboxBody()),
    });
    expect(res.status).toBe(200);
  });

  it('DELETE /mailboxes/:id — refuses to leave zero enabled file-backed mailboxes', async () => {
    manifestWriter._store.set('config/mailbox/mailboxes.v1.yaml:mailboxes', [
      fullMailboxBody({ mailboxId: 'only-fb' }),
    ]);
    const res = await fetch(url('/workspace/admin/setup/mailboxes/only-fb'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/file-backed mailboxes/i);
  });

  it('PUT /mailboxes/:id — refuses to disable when only enabled file-backed mailbox', async () => {
    manifestWriter._store.set('config/mailbox/mailboxes.v1.yaml:mailboxes', [
      fullMailboxBody({ mailboxId: 'only-fb' }),
      fullMailboxBody({ mailboxId: 'mem-1', mailboxType: 'memory' }),
    ]);
    const res = await fetch(url('/workspace/admin/setup/mailboxes/only-fb'), {
      method: 'PUT',
      headers: adminHeaders(),
      body: JSON.stringify({ enabled: false }),
    });
    expect(res.status).toBe(409);
  });

  it('PUT /mailboxes/:id — allows disable when another file-backed mailbox remains enabled', async () => {
    manifestWriter._store.set('config/mailbox/mailboxes.v1.yaml:mailboxes', [
      fullMailboxBody({ mailboxId: 'mb-a' }),
      fullMailboxBody({ mailboxId: 'mb-b' }),
    ]);
    const res = await fetch(url('/workspace/admin/setup/mailboxes/mb-a'), {
      method: 'PUT',
      headers: adminHeaders(),
      body: JSON.stringify({ enabled: false }),
    });
    expect(res.status).toBe(200);
  });

  // ── Compilers (AMEND-admin-dashboard §3.5.b) ────────────────────────────

  const fullCompilerBody = (overrides: Record<string, unknown> = {}) => ({
    compilerSocketId: 'comp-2',
    compilerType: 'reference_deterministic_renderer',
    enabled: true,
    actorRegistration: 'exempt_reference_deterministic_renderer',
    compilerActorId: null,
    octMode: 'OCT-COMPILE',
    allowedModes: ['deterministic_render'],
    readsFromMailboxId: 'core-return-mailbox',
    outputContractVersion: 'v1',
    artifactSigning: { kind: 'control_plane' },
    configuration: {},
    ...overrides,
  });

  it('POST /compilers — adds a deterministic compiler', async () => {
    const res = await fetch(url('/workspace/admin/setup/compilers'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(fullCompilerBody()),
    });
    expect(res.status).toBe(200);
  });

  it('POST /compilers — rejects octMode != OCT-COMPILE', async () => {
    const res = await fetch(url('/workspace/admin/setup/compilers'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(fullCompilerBody({ octMode: 'OCT-OPEN' })),
    });
    expect(res.status).toBe(400);
  });

  it('DELETE /compilers/:id — refuses last enabled compiler', async () => {
    manifestWriter._store.set('config/compile/compilers.v1.yaml:compilers', [
      fullCompilerBody({ compilerSocketId: 'only-c' }),
    ]);
    const res = await fetch(url('/workspace/admin/setup/compilers/only-c'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(409);
  });

  // ── Return endpoints (AMEND-admin-dashboard §3.5.c) ─────────────────────

  const fullReturnEndpointBody = (overrides: Record<string, unknown> = {}) => ({
    returnEndpointId: 'ret-2',
    endpointType: 'http_callback',
    enabled: true,
    targetWorkspaceSocketId: 'reference-workspace',
    url: 'http://127.0.0.1:7701/compile-return/ret-2',
    auth: { kind: 'signed_callback', keyId: 'dev-compile-return-key' },
    acceptedArtifactTypes: ['final_response.v1'],
    configuration: {},
    ...overrides,
  });

  it('POST /return-endpoints — refuses when target workspace not present', async () => {
    const res = await fetch(url('/workspace/admin/setup/return-endpoints'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(fullReturnEndpointBody()),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/workspace .* not found/i);
  });

  it('POST /return-endpoints — refuses when target workspace exists but disabled', async () => {
    manifestWriter._store.set('config/workspace/workspaces.v1.yaml:workspaces', [
      { workspaceSocketId: 'reference-workspace', enabled: false },
    ]);
    const res = await fetch(url('/workspace/admin/setup/return-endpoints'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(fullReturnEndpointBody()),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/not enabled/i);
  });

  it('POST /return-endpoints — adds when target workspace exists and enabled', async () => {
    manifestWriter._store.set('config/workspace/workspaces.v1.yaml:workspaces', [
      { workspaceSocketId: 'reference-workspace', enabled: true },
    ]);
    const res = await fetch(url('/workspace/admin/setup/return-endpoints'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(fullReturnEndpointBody()),
    });
    expect(res.status).toBe(200);
  });

  it('DELETE /return-endpoints/:id — refuses last enabled return endpoint', async () => {
    manifestWriter._store.set('config/output/compile-return.v1.yaml:returnEndpoints', [
      fullReturnEndpointBody({ returnEndpointId: 'only-ret' }),
    ]);
    const res = await fetch(url('/workspace/admin/setup/return-endpoints/only-ret'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(409);
  });

  // ── Lock status ─────────────────────────────────────────────────────────

  it('GET /lock/endpoints — reports unlocked when no writes pending', async () => {
    const res = await fetch(url('/workspace/admin/setup/lock/endpoints'), {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; data: { locked: boolean } };
    expect(body.data.locked).toBe(false);
  });

  it('GET /lock/actors — always unlocked (SQLite, no file lock)', async () => {
    const res = await fetch(url('/workspace/admin/setup/lock/actors'), {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; data: { locked: boolean } };
    expect(body.data.locked).toBe(false);
  });
});

// ─── Missing deps — 501 ────────────────────────────────────────────────────

// ─── Connectors — AMEND-nexus-admin-connector-wiring Law 2 ──────────────────
//
// The loader validates the whole signed connector manifest and fails closed
// at bootstrap, so one entry written here that the loader (or the entry's
// own factory) refuses stops the platform from starting. The writer must
// therefore refuse it first, and say exactly why.

describe('admin-writer connectors — the writer never signs what the loader refuses', () => {
  let server: Server;
  let port: number;
  let manifestWriter: ReturnType<typeof createMockManifestWriter>;
  const STORE_KEY = 'config/connectors/connectors.v1.yaml:connectors';
  const u = (p: string): string => `http://127.0.0.1:${port}${p}`;

  const POSTGRES = {
    connectorId: 'postgres-hr',
    connectorType: 'postgres',
    allowedSystems: ['hr'],
    dataClass: 'confidential',
    configuration: {
      systemType: 'hr',
      host: '127.0.0.1',
      port: 5435,
      database: 'hr',
      user: 'nexus_dev',
      passwordSecretRef: 'file:POSTGRES_HR_PASSWORD',
      allowedTables: ['employees'],
    },
  };

  interface Refusal {
    ok: boolean;
    error: string;
    details: ReadonlyArray<{ path: string; message: string }>;
  }

  async function post(body: unknown): Promise<Response> {
    return fetch(u('/workspace/admin/setup/connectors'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(body),
    });
  }

  async function put(id: string, body: unknown): Promise<Response> {
    return fetch(u(`/workspace/admin/setup/connectors/${id}`), {
      method: 'PUT',
      headers: adminHeaders(),
      body: JSON.stringify(body),
    });
  }

  const stored = (): Record<string, unknown>[] => manifestWriter._store.get(STORE_KEY) ?? [];

  beforeAll(async () => {
    const fixture = buildApp({});
    const r = await fixture.start();
    port = r.port;
    server = r.server;
    manifestWriter = fixture.manifestWriter;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  beforeEach(() => {
    manifestWriter._store.clear();
  });

  it('POST — the entry it writes is one the loader schema accepts', async () => {
    const res = await post(POSTGRES);
    expect(res.status).toBe(200);
    expect(stored()).toHaveLength(1);
    expect(ConnectorManifestEntrySchema.safeParse(stored()[0]).success).toBe(true);
    expect(stored()[0]).toEqual({ ...POSTGRES, enabled: true });
  });

  it('POST — refuses an entry without dataClass and writes nothing', async () => {
    const { dataClass: _omit, ...withoutDataClass } = POSTGRES;
    const res = await post(withoutDataClass);
    expect(res.status).toBe(400);
    const body = (await res.json()) as Refusal;
    expect(body.error).toBe('Validation failed');
    expect(body.details).toEqual([{ path: 'dataClass', message: 'Required' }]);
    expect(stored()).toEqual([]);
  });

  it('POST — refuses an unregistered connector type, naming the registered ones', async () => {
    const res = await post({ ...POSTGRES, connectorType: 'oracle' });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Refusal;
    expect(body.details).toEqual([
      {
        path: 'connectorType',
        message: 'not a registered connector type (registered: stub, postgres, mailpit)',
      },
    ]);
    expect(stored()).toEqual([]);
  });

  it('POST — refuses a configuration its factory would refuse, listing every issue', async () => {
    const res = await post({
      ...POSTGRES,
      configuration: { ...POSTGRES.configuration, port: 0, allowedTables: ['*'], password: 'x' },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Refusal;
    expect(body.error).toBe('Validation failed');
    expect(body.details).toEqual([
      { path: 'configuration.port', message: 'must be >= 1' },
      { path: 'configuration.allowedTables.0', message: 'wildcard (*) not permitted' },
      { path: 'configuration.password', message: 'unknown field' },
    ]);
    expect(stored()).toEqual([]);
  });

  it('POST — refuses a systemType that is not listed in allowedSystems', async () => {
    const res = await post({ ...POSTGRES, allowedSystems: ['payroll'] });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Refusal;
    expect(body.details).toEqual([
      { path: 'configuration.systemType', message: 'must be listed in allowedSystems' },
    ]);
  });

  it('POST — a later request can take the manifest lock after a refusal', async () => {
    expect((await post({ ...POSTGRES, connectorType: 'oracle' })).status).toBe(400);
    expect((await post(POSTGRES)).status).toBe(200);
  });

  it('PUT — validates the merged entry, not the patch alone', async () => {
    expect((await post(POSTGRES)).status).toBe(200);
    // On its own this patch is well-formed; merged, the connector would
    // register under a system its allowedSystems no longer lists.
    const res = await put('postgres-hr', { allowedSystems: ['payroll'] });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Refusal;
    expect(body.details).toEqual([
      { path: 'configuration.systemType', message: 'must be listed in allowedSystems' },
    ]);
    expect(stored()[0]).toEqual({ ...POSTGRES, enabled: true });
  });

  it('PUT — refuses a configuration its factory would refuse', async () => {
    expect((await post(POSTGRES)).status).toBe(200);
    const res = await put('postgres-hr', {
      configuration: { ...POSTGRES.configuration, port: 70000 },
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as Refusal;
    expect(body.details).toEqual([{ path: 'configuration.port', message: 'must be <= 65535' }]);
  });

  it('PUT — applies a valid change and the stored entry still satisfies the loader schema', async () => {
    expect((await post(POSTGRES)).status).toBe(200);
    const res = await put('postgres-hr', {
      dataClass: 'financial',
      configuration: { ...POSTGRES.configuration, port: 5440 },
    });
    expect(res.status).toBe(200);
    expect(ConnectorManifestEntrySchema.safeParse(stored()[0]).success).toBe(true);
    expect(stored()[0]).toMatchObject({ dataClass: 'financial', configuration: { port: 5440 } });
  });

  it('PUT — can disable a connector without resending its configuration', async () => {
    expect((await post(POSTGRES)).status).toBe(200);
    const res = await put('postgres-hr', { enabled: false });
    expect(res.status).toBe(200);
    expect(stored()[0]).toEqual({ ...POSTGRES, enabled: false });
  });

  it('PUT — 404 for a connector that is not in the manifest', async () => {
    const res = await put('nope', { enabled: false });
    expect(res.status).toBe(404);
  });
});

describe('admin-writer connectors without an entry validator', () => {
  it('POST and PUT answer 501 and write nothing — an unvalidated entry is never signed', async () => {
    const fixture = buildApp({ includeConnectorEntryValidator: false });
    const { port, server } = await fixture.start();
    try {
      const body = JSON.stringify({
        connectorId: 'c1',
        connectorType: 'stub',
        allowedSystems: ['stub'],
        dataClass: 'public',
      });
      const post = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/connectors`, {
        method: 'POST',
        headers: adminHeaders(),
        body,
      });
      expect(post.status).toBe(501);
      const put = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/connectors/c1`, {
        method: 'PUT',
        headers: adminHeaders(),
        body: JSON.stringify({ enabled: false }),
      });
      expect(put.status).toBe(501);
      expect(fixture.manifestWriter._store.size).toBe(0);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

describe('admin-writer without manifestWriter', () => {
  let server: Server;
  let port: number;

  beforeAll(async () => {
    const fixture = buildApp({ includeManifestWriter: false });
    const r = await fixture.start();
    port = r.port;
    server = r.server;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('POST /endpoints returns 501 when manifestWriter missing', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/endpoints`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Test-Identity': JSON.stringify({
          kind: 'admin',
          principalId: ADMIN_PID,
          actorId: ADMIN_AID,
        }),
        'X-Elevated-Session': VALID_ELEV,
      },
      body: JSON.stringify({
        endpointId: 'x',
        url: 'http://x',
        adapterId: 'ollama-chat-v1',
        modelName: 'x',
      }),
    });
    expect(res.status).toBe(501);
  });
});

describe('admin-writer without actorRegistry', () => {
  let server: Server;
  let port: number;

  beforeAll(async () => {
    const fixture = buildApp({ includeActorRegistry: false });
    const r = await fixture.start();
    port = r.port;
    server = r.server;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('POST /actors returns 501 when actorRegistry missing', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/actors`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Test-Identity': JSON.stringify({
          kind: 'admin',
          principalId: ADMIN_PID,
          actorId: ADMIN_AID,
        }),
        'X-Elevated-Session': VALID_ELEV,
      },
      // Body must satisfy ActorCreateSchema so the F4.13 wrapper's parsePayload
      // step passes and the route handler's 501 short-circuit fires. The 501
      // signal is "actorRegistry not configured"; an invalid-shape body would
      // 400 at the schema boundary first.
      body: JSON.stringify({
        actorId: '44444444-4444-4444-4444-444444444444',
        actorClass: 'SUPERVISED_AGENT',
        displayName: 'Test Agent',
        principalId: '55555555-5555-5555-5555-555555555555',
        environment: 'reference',
        riskCeiling: 'low',
        allowedSystems: ['reference-tools'],
      }),
    });
    expect(res.status).toBe(501);
  });
});

// ─── Secret routes (CLAUDE-CODE-SECRET-MANAGEMENT-SPEC) ────────────────────

describe('admin-writer secret routes', () => {
  let server: Server;
  let port: number;
  let secretWriter: ReturnType<typeof createMockSecretWriter>;
  let runLedgerWriter: ReturnType<typeof createMockRunLedgerWriter>;

  beforeAll(async () => {
    const fixture = buildApp({});
    const r = await fixture.start();
    port = r.port;
    server = r.server;
    secretWriter = fixture.secretWriter;
    runLedgerWriter = fixture.runLedgerWriter;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  beforeEach(() => {
    secretWriter._values.clear();
    runLedgerWriter._entries.length = 0;
    delete process.env['ADMIN_WRITER_TEST_ENV_KEY'];
  });

  it('POST /secrets stores a key and never echoes the value', async () => {
    const TEST_VAL = 'sk-do-not-echo-me-7f3c-9a';
    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets`, {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({ keyName: 'OPENAI_API_KEY', keyValue: TEST_VAL }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.keyName).toBe('OPENAI_API_KEY');
    expect(body.data.stored).toBe(true);
    expect(body.data.source).toBe('file');
    // Crucially — value is NOT echoed back anywhere.
    expect(JSON.stringify(body)).not.toContain(TEST_VAL);
    // Underlying writer received the value.
    expect(secretWriter._values.get('OPENAI_API_KEY')).toBe(TEST_VAL);
  });

  it('POST /secrets rejects keyName with disallowed characters (400)', async () => {
    for (const bad of ['lowercase', 'has space', 'with-dash', '../escape', 'colon:nope']) {
      const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets`, {
        method: 'POST',
        headers: adminHeaders(),
        body: JSON.stringify({ keyName: bad, keyValue: 'v' }),
      });
      expect(res.status).toBe(400);
    }
  });

  it('POST /secrets rejects empty keyValue (400)', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets`, {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({ keyName: 'OPENAI_API_KEY', keyValue: '' }),
    });
    expect(res.status).toBe(400);
  });

  it('POST /secrets requires admin role (403 for plain user)', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets`, {
      method: 'POST',
      headers: plainHeaders(),
      body: JSON.stringify({ keyName: 'OPENAI_API_KEY', keyValue: 'v' }),
    });
    expect(res.status).toBe(403);
  });

  it('POST /secrets requires elevated session header (403 when missing)', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Test-Identity': JSON.stringify({
          kind: 'admin',
          principalId: ADMIN_PID,
          actorId: ADMIN_AID,
        }),
      },
      body: JSON.stringify({ keyName: 'OPENAI_API_KEY', keyValue: 'v' }),
    });
    expect(res.status).toBe(403);
  });

  it('GET /secrets/status reports presence + source, never values', async () => {
    const TEST_VAL = 'sk-secret-7f3c-9a';
    secretWriter._values.set('OPENAI_API_KEY', TEST_VAL);
    process.env['ADMIN_WRITER_TEST_ENV_KEY'] = 'env-leaks-here';

    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets/status`, {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(JSON.stringify(body)).not.toContain(TEST_VAL);
    expect(JSON.stringify(body)).not.toContain('env-leaks-here');
    const openai = body.data.keys.find((k: { keyName: string }) => k.keyName === 'OPENAI_API_KEY');
    expect(openai).toBeDefined();
    expect(openai.present).toBe(true);
    expect(openai.source).toBe('file');
    const anthropic = body.data.keys.find(
      (k: { keyName: string }) => k.keyName === 'ANTHROPIC_API_KEY'
    );
    expect(anthropic).toBeDefined();
    expect(anthropic.present).toBe(false);
    expect(anthropic.source).toBeNull();
  });

  it('GET /secrets/status reports env-side keys when file-side is missing', async () => {
    process.env['OPENAI_API_KEY'] = 'env-managed-value';
    try {
      const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets/status`, {
        headers: adminHeaders(),
      });
      const body = await res.json();
      const openai = body.data.keys.find(
        (k: { keyName: string }) => k.keyName === 'OPENAI_API_KEY'
      );
      expect(openai.present).toBe(true);
      expect(openai.source).toBe('env');
    } finally {
      delete process.env['OPENAI_API_KEY'];
    }
  });

  it('DELETE /secrets/:keyName removes the key', async () => {
    secretWriter._values.set('OPENAI_API_KEY', 'sk-x');
    const res = await fetch(
      `http://127.0.0.1:${port}/workspace/admin/setup/secrets/OPENAI_API_KEY`,
      { method: 'DELETE', headers: adminHeaders() }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.removed).toBe(true);
    expect(secretWriter._values.has('OPENAI_API_KEY')).toBe(false);
  });

  it('DELETE /secrets/:keyName returns removed=false for unknown key', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets/MISSING_KEY`, {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.removed).toBe(false);
  });

  it('DELETE /secrets/:keyName rejects bad key names (400)', async () => {
    const res = await fetch(
      `http://127.0.0.1:${port}/workspace/admin/setup/secrets/lowercase-bad`,
      { method: 'DELETE', headers: adminHeaders() }
    );
    expect(res.status).toBe(400);
  });

  // ── F4.13 SignedAdminMutation audit pair ─────────────────────────────────
  //
  // The legacy `secret_stored` / `secret_removed` events were retired
  // (P0-024 / spec §3.4); the wrapper writes `admin_mutation_intent` BEFORE
  // the mutation and `admin_mutation_committed` AFTER on every secret
  // store/remove. Detail still carries keyName + principal + storage
  // label — never the value.

  it('POST /secrets emits admin_mutation_intent + admin_mutation_committed with no value leakage', async () => {
    const TEST_VAL = 'sk-audit-do-not-leak-9k4e';
    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets`, {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({ keyName: 'OPENAI_API_KEY', keyValue: TEST_VAL }),
    });
    expect(res.status).toBe(200);
    expect(runLedgerWriter._entries).toHaveLength(2);
    const intent = runLedgerWriter._entries[0]!;
    const committed = runLedgerWriter._entries[1]!;
    expect(intent.eventType).toBe('admin_mutation_intent');
    expect(intent.detail['mutationKind']).toBe('secret_store');
    expect(intent.detail['principalId']).toBe(ADMIN_PID);
    expect(intent.detail['opener']).toBe(ADMIN_PID);
    expect(committed.eventType).toBe('admin_mutation_committed');
    expect(committed.detail['mutationKind']).toBe('secret_store');
    // The value MUST NOT appear anywhere in either audit entry.
    expect(JSON.stringify(intent)).not.toContain(TEST_VAL);
    expect(JSON.stringify(committed)).not.toContain(TEST_VAL);
  });

  it('POST /secrets does NOT emit any audit on validation failure', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets`, {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({ keyName: 'lowercase-bad', keyValue: 'v' }),
    });
    expect(res.status).toBe(400);
    expect(runLedgerWriter._entries).toHaveLength(0);
  });

  it('POST /secrets does NOT emit any audit on auth failure', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets`, {
      method: 'POST',
      headers: plainHeaders(),
      body: JSON.stringify({ keyName: 'OPENAI_API_KEY', keyValue: 'v' }),
    });
    expect(res.status).toBe(403);
    expect(runLedgerWriter._entries).toHaveLength(0);
  });

  it('DELETE /secrets/:keyName emits admin_mutation_intent + admin_mutation_committed', async () => {
    secretWriter._values.set('OPENAI_API_KEY', 'sk-x');
    const res = await fetch(
      `http://127.0.0.1:${port}/workspace/admin/setup/secrets/OPENAI_API_KEY`,
      { method: 'DELETE', headers: adminHeaders() }
    );
    expect(res.status).toBe(200);
    expect(runLedgerWriter._entries).toHaveLength(2);
    const intent = runLedgerWriter._entries[0]!;
    const committed = runLedgerWriter._entries[1]!;
    expect(intent.eventType).toBe('admin_mutation_intent');
    expect(intent.detail['mutationKind']).toBe('secret_remove');
    expect(committed.eventType).toBe('admin_mutation_committed');
    expect(committed.detail['mutationKind']).toBe('secret_remove');
  });

  it('DELETE /secrets/:keyName still emits the audit pair when no key was removed', async () => {
    // Under F4.13 the wrapper writes intent+committed regardless of the
    // handler's removed flag; audit can distinguish no-ops by inspecting the
    // committed event's `removed` field on the response. The ledger gets the
    // attempt either way so the operator sees the action surface.
    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets/MISSING_KEY`, {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.removed).toBe(false);
    expect(runLedgerWriter._entries).toHaveLength(2);
    expect(runLedgerWriter._entries[0]!.eventType).toBe('admin_mutation_intent');
    expect(runLedgerWriter._entries[1]!.eventType).toBe('admin_mutation_committed');
  });

  it('SAM-08: POST /secrets without runLedgerWriter → 503; secret not stored (inverts P0-033)', async () => {
    // F4.13 §3.3 / spec §6 SAM-08 — the legacy P0-033 assertion ("audit
    // ledger failure does NOT roll back a successful key write") is retired.
    // Under the wrapper, an unavailable run ledger writer means the mutation
    // refuses at the intent step (503) and the secret store is NEVER called.
    // The wire-shape diff: the fixture builds without any runLedgerWriter, and
    // the wrapper returns DENIAL_CODE.AUDIT_UNAVAILABLE rather than proceeding.
    const localSecret = createMockSecretWriter();
    const localApp = express();
    localApp.use(express.json());
    localApp.use('/workspace', fakeJwtMiddleware);
    registerAdminWriterRoutes(localApp, {
      elevatedAuthProvider: mockElevatedAuth,
      secretWriter: localSecret,
      // runLedgerWriter intentionally omitted — exercises the SAM-08 branch.
      infraRunIdNamespace: new InMemoryInfraRunIdNamespace(),
      adminMutationVerifier: passThroughVerifier,
      adminMutationNonceStore: new InMemoryAdminMutationNonceStore(),
      adminMutationServerSigner: makeFixtureSigner(ADMIN_PID),
    });
    const localServer = await new Promise<{ port: number; server: Server }>(resolve => {
      const s = localApp.listen(0, '127.0.0.1', () => {
        const a = s.address() as AddressInfo;
        resolve({ port: a.port, server: s });
      });
    });
    try {
      const res = await fetch(
        `http://127.0.0.1:${localServer.port}/workspace/admin/setup/secrets`,
        {
          method: 'POST',
          headers: adminHeaders(),
          body: JSON.stringify({
            keyName: 'OPENAI_API_KEY',
            keyValue: 'sk-must-not-be-stored',
          }),
        }
      );
      expect(res.status).toBe(503);
      const body = (await res.json()) as { denialCode: string };
      expect(body.denialCode).toBe('audit_unavailable');
      // The secret must NOT be stored — F4.13 §3.4 fail-closed.
      expect(localSecret._values.get('OPENAI_API_KEY')).toBeUndefined();
    } finally {
      await new Promise<void>(resolve => localServer.server.close(() => resolve()));
    }
  });

  it('SAM-09: POST /secrets with throwing ledger → 503; secret not stored', async () => {
    // Spec §6 SAM-09 — ledger writer present but throwing must also
    // fail-closed. The intent write is the gate; if it throws, the mutation
    // never runs.
    const localSecret = createMockSecretWriter();
    const throwingLedger: RunLedgerWriter = {
      async writeEvent(): Promise<void> {
        throw new Error('ledger backend down');
      },
      async getByRunId(): Promise<RunLedgerEntry[]> {
        return [];
      },
      async tail(): Promise<RunLedgerEntry[]> {
        return [];
      },
      async getLatestRunId(): Promise<Uuid | null> {
        return null;
      },
    };
    const localApp = express();
    localApp.use(express.json());
    localApp.use('/workspace', fakeJwtMiddleware);
    registerAdminWriterRoutes(localApp, {
      elevatedAuthProvider: mockElevatedAuth,
      secretWriter: localSecret,
      runLedgerWriter: throwingLedger,
      infraRunIdNamespace: new InMemoryInfraRunIdNamespace(),
      adminMutationVerifier: passThroughVerifier,
      adminMutationNonceStore: new InMemoryAdminMutationNonceStore(),
      adminMutationServerSigner: makeFixtureSigner(ADMIN_PID),
    });
    const localServer = await new Promise<{ port: number; server: Server }>(resolve => {
      const s = localApp.listen(0, '127.0.0.1', () => {
        const a = s.address() as AddressInfo;
        resolve({ port: a.port, server: s });
      });
    });
    try {
      const res = await fetch(
        `http://127.0.0.1:${localServer.port}/workspace/admin/setup/secrets`,
        {
          method: 'POST',
          headers: adminHeaders(),
          body: JSON.stringify({ keyName: 'OPENAI_API_KEY', keyValue: 'sk-fail-closed' }),
        }
      );
      expect(res.status).toBe(503);
      const body = (await res.json()) as { denialCode: string };
      expect(body.denialCode).toBe('audit_unavailable');
      expect(localSecret._values.get('OPENAI_API_KEY')).toBeUndefined();
    } finally {
      await new Promise<void>(resolve => localServer.server.close(() => resolve()));
    }
  });
});

describe('admin-writer without secretWriter', () => {
  let server: Server;
  let port: number;

  beforeAll(async () => {
    const fixture = buildApp({ includeSecretWriter: false });
    const r = await fixture.start();
    port = r.port;
    server = r.server;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  it('POST /secrets returns 501 when secretWriter not configured', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets`, {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify({ keyName: 'OPENAI_API_KEY', keyValue: 'v' }),
    });
    expect(res.status).toBe(501);
  });

  it('GET /secrets/status still works (env-only) without a secretWriter', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/workspace/admin/setup/secrets/status`, {
      headers: adminHeaders(),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.storageLabel).toBeNull();
  });
});

// ─── Admin signing key routes (AMEND-admin-dashboard §3.7) ─────────────────

describe('admin-writer admin-keys routes', () => {
  let server: Server;
  let port: number;
  let tmpKeyDir: string;

  beforeAll(async () => {
    const { mkdtemp } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    tmpKeyDir = await mkdtemp(join(tmpdir(), 'nexus-admin-keys-'));
    const fixture = buildApp({ keyDirectory: tmpKeyDir });
    const r = await fixture.start();
    port = r.port;
    server = r.server;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    const { rm } = await import('node:fs/promises');
    await rm(tmpKeyDir, { recursive: true, force: true });
  });

  const url = (p: string): string => `http://127.0.0.1:${port}${p}`;
  const ADMIN_PID_LOCAL = '22222222-2222-2222-2222-222222222222';
  const headers = (): Record<string, string> => ({
    'Content-Type': 'application/json',
    'X-Test-Identity': JSON.stringify({
      kind: 'admin',
      principalId: ADMIN_PID_LOCAL,
      actorId: '33333333-3333-3333-3333-333333333333',
    }),
    'X-Elevated-Session': '11111111-1111-1111-1111-111111111111',
  });

  const SAMPLE_KEYPAIR = {
    publicKey: 'zlwFwfovYQTY85H2DIy1jbFgBpNP868RH0As5bbLb4A',
    privateKey: 'I_ZlwoYFo-tN3HdOdc-6JHzzWrZL4YtK69cbsE7H0UE',
    generatedAt: '2026-05-15T00:00:00.000Z',
    purpose: 'test',
  };

  it('GET /admin-keys — empty admin-signing list with control-plane/vault as missing', async () => {
    const res = await fetch(url('/workspace/admin/setup/admin-keys'), { headers: headers() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: { keys: { keyKind: string; present: boolean }[] };
    };
    expect(body.ok).toBe(true);
    const kinds = body.data.keys.map(k => `${k.keyKind}:${k.present}`).sort();
    expect(kinds).toContain('control-plane:false');
    expect(kinds).toContain('vault:false');
  });

  it('POST /admin-keys admin-signing — uploads keypair and returns fingerprint', async () => {
    const otherPrincipal = '44444444-4444-4444-4444-444444444444';
    const res = await fetch(url('/workspace/admin/setup/admin-keys'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        keyKind: 'admin-signing',
        keyId: otherPrincipal,
        content: SAMPLE_KEYPAIR,
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: { keyId: string; fingerprint: string; present: boolean };
    };
    expect(body.data.keyId).toBe(otherPrincipal);
    expect(body.data.fingerprint).toMatch(/^sha256:/);
    expect(body.data.present).toBe(true);
  });

  // AMEND-nexus-admin-arc4-fixups §1.1 + §2 — admin-signing upload MUST also
  // write a `<keyId>.public.json` companion so `loadAdminPublicKey` (used by
  // the multi-party unlock route) can resolve the signer without loading
  // private material. Live audit caught the missing companion as the cause
  // of UNKNOWN_ADMIN on unlock attempts.
  it('POST /admin-keys admin-signing — writes <keyId>.public.json companion with same publicKey', async () => {
    const otherPrincipal = '66666666-6666-6666-6666-666666666666';
    const res = await fetch(url('/workspace/admin/setup/admin-keys'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        keyKind: 'admin-signing',
        keyId: otherPrincipal,
        content: SAMPLE_KEYPAIR,
      }),
    });
    expect(res.status).toBe(200);

    const { join } = await import('node:path');
    const { existsSync, readFileSync } = await import('node:fs');
    const keypairPath = join(tmpKeyDir, 'admins', `${otherPrincipal}.keypair.json`);
    const publicPath = join(tmpKeyDir, 'admins', `${otherPrincipal}.public.json`);
    expect(existsSync(keypairPath)).toBe(true);
    expect(existsSync(publicPath)).toBe(true);

    const publicBody = JSON.parse(readFileSync(publicPath, 'utf-8')) as { publicKey: string };
    expect(publicBody.publicKey).toBe(SAMPLE_KEYPAIR.publicKey);

    // Defensive: companion file must NOT carry the private key.
    expect(JSON.stringify(publicBody)).not.toContain('privateKey');
  });

  it('POST /admin-keys — rejects malformed base64url in publicKey', async () => {
    const res = await fetch(url('/workspace/admin/setup/admin-keys'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        keyKind: 'admin-signing',
        keyId: '55555555-5555-5555-5555-555555555555',
        content: { publicKey: 'has spaces!', privateKey: SAMPLE_KEYPAIR.privateKey },
      }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/base64url/i);
  });

  it('POST /admin-keys control-plane — rotates singleton and creates backup file', async () => {
    // First write
    const r1 = await fetch(url('/workspace/admin/setup/admin-keys'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ keyKind: 'control-plane', content: SAMPLE_KEYPAIR }),
    });
    expect(r1.status).toBe(200);
    // Second write (rotation)
    const r2 = await fetch(url('/workspace/admin/setup/admin-keys'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        keyKind: 'control-plane',
        content: { ...SAMPLE_KEYPAIR, generatedAt: '2026-05-15T01:00:00.000Z' },
      }),
    });
    expect(r2.status).toBe(200);
    const { readdir } = await import('node:fs/promises');
    const files = await readdir(tmpKeyDir);
    const backups = files.filter(f => f.startsWith('dev.keypair.json.replaced-'));
    expect(backups.length).toBeGreaterThanOrEqual(1);
  });

  it('DELETE /admin-keys/:keyId — refuses self-delete', async () => {
    // Seed the elevated admin's own keypair
    await fetch(url('/workspace/admin/setup/admin-keys'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        keyKind: 'admin-signing',
        keyId: ADMIN_PID_LOCAL,
        content: SAMPLE_KEYPAIR,
      }),
    });
    const res = await fetch(
      url(`/workspace/admin/setup/admin-keys/${encodeURIComponent(ADMIN_PID_LOCAL)}`),
      { method: 'DELETE', headers: headers() }
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/own signing keypair/i);
  });

  it('DELETE /admin-keys/:keyId — succeeds for other admin keys', async () => {
    const otherPrincipal = '66666666-6666-6666-6666-666666666666';
    await fetch(url('/workspace/admin/setup/admin-keys'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({
        keyKind: 'admin-signing',
        keyId: otherPrincipal,
        content: SAMPLE_KEYPAIR,
      }),
    });
    const res = await fetch(
      url(`/workspace/admin/setup/admin-keys/${encodeURIComponent(otherPrincipal)}`),
      { method: 'DELETE', headers: headers() }
    );
    expect(res.status).toBe(200);
  });

  it('DELETE /admin-keys/:keyId — 404 for unknown key', async () => {
    const res = await fetch(
      url('/workspace/admin/setup/admin-keys/77777777-7777-7777-7777-777777777777'),
      { method: 'DELETE', headers: headers() }
    );
    expect(res.status).toBe(404);
  });
});

// ─── Mode signing routes (AMEND-admin-dashboard §3.6) ──────────────────────

interface MockModeSigner extends ModeSigner {
  _state: ModeSignerState;
  _hasKey: Set<string>;
}

function createMockModeSigner(): MockModeSigner {
  const state: ModeSignerState = {
    nxsMode: 'observe',
    nvgMode: 'observe',
    enforcingLocked: false,
    updatedAt: '2026-05-15T00:00:00.000Z',
    updatedBy: { adminId: 'seed', publicKey: 'seed-pk' },
    signatureFingerprint: 'fp-initial',
  };
  const keys = new Set<string>();
  const obj: MockModeSigner = {
    _state: state,
    _hasKey: keys,
    async hasSigningKeypair(adminPrincipalId: string) {
      return keys.has(adminPrincipalId);
    },
    async loadCurrentState() {
      return obj._state;
    },
    async changeMode(input) {
      if (
        obj._state.enforcingLocked &&
        input.mode !== 'enforcing' &&
        obj._state[input.engine === 'nxs' ? 'nxsMode' : 'nvgMode'] === 'enforcing'
      ) {
        throw Object.assign(new Error('MODE_DOWNGRADE_BLOCKED: enforcing-lock is active'), {
          statusCode: 409,
        });
      }
      obj._state = {
        ...obj._state,
        [input.engine === 'nxs' ? 'nxsMode' : 'nvgMode']: input.mode,
        updatedAt: new Date().toISOString(),
        updatedBy: {
          adminId: input.adminPrincipalId,
          publicKey: 'pk-' + input.adminPrincipalId,
        },
        signatureFingerprint: 'fp-after-' + input.engine + '-' + input.mode,
      };
      return obj._state;
    },
    async unlockEnforcing(adminPrincipalId) {
      obj._state = {
        ...obj._state,
        enforcingLocked: false,
        updatedAt: new Date().toISOString(),
        updatedBy: { adminId: adminPrincipalId, publicKey: 'pk-' + adminPrincipalId },
        signatureFingerprint: 'fp-after-unlock',
      };
      return obj._state;
    },
  };
  return obj;
}

describe('admin-writer mode signing routes', () => {
  let server: Server;
  let port: number;
  let modeSigner: MockModeSigner;
  const ADMIN_PID_LOCAL = '22222222-2222-2222-2222-222222222222';
  const headers = (): Record<string, string> => ({
    'Content-Type': 'application/json',
    'X-Test-Identity': JSON.stringify({
      kind: 'admin',
      principalId: ADMIN_PID_LOCAL,
      actorId: '33333333-3333-3333-3333-333333333333',
    }),
    'X-Elevated-Session': '11111111-1111-1111-1111-111111111111',
  });

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/workspace', fakeJwtMiddleware);
    modeSigner = createMockModeSigner();
    registerAdminWriterRoutes(app, {
      elevatedAuthProvider: mockElevatedAuth,
      modeSigner,
      runLedgerWriter: createMockRunLedgerWriter(),
      infraRunIdNamespace: new InMemoryInfraRunIdNamespace(),
      adminMutationVerifier: passThroughVerifier,
      adminMutationNonceStore: new InMemoryAdminMutationNonceStore(),
      adminMutationServerSigner: makeFixtureSigner(ADMIN_PID_LOCAL),
    });
    server = await new Promise<Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const url = (p: string): string => `http://127.0.0.1:${port}${p}`;

  it('POST /mode — 412 when admin signing keypair is missing', async () => {
    modeSigner._hasKey.clear();
    const res = await fetch(url('/workspace/admin/setup/mode'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ engine: 'nxs', mode: 'advisory' }),
    });
    expect(res.status).toBe(412);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/missing admin signing keypair/i);
  });

  it('POST /mode — 200 with keypair present; updates current state', async () => {
    modeSigner._hasKey.add(ADMIN_PID_LOCAL);
    const res = await fetch(url('/workspace/admin/setup/mode'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ engine: 'nxs', mode: 'advisory' }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: { currentConfig: ModeSignerState };
    };
    expect(body.data.currentConfig.nxsMode).toBe('advisory');
  });

  it('POST /mode — 409 when enforcing-lock blocks downgrade', async () => {
    modeSigner._hasKey.add(ADMIN_PID_LOCAL);
    modeSigner._state = {
      ...modeSigner._state,
      nxsMode: 'enforcing',
      enforcingLocked: true,
    };
    const res = await fetch(url('/workspace/admin/setup/mode'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ engine: 'nxs', mode: 'observe' }),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/enforcing-lock active/i);
    expect(body.error).toMatch(/unlock/i);
  });

  // F4.17 / Q4 / HL #10 — single-admin dashboard unlock is retired.
  // The lawful unlock path is SigningCouncil 2-of-2; until Patch 6 lands
  // the SigningCouncil flow, this route returns 409 on every attempt
  // (ELM-02 + P0-034 inversion).
  it('POST /mode/unlock — rejects single-admin attempt (F4.17 ELM-02)', async () => {
    modeSigner._hasKey.add(ADMIN_PID_LOCAL);
    modeSigner._state = {
      ...modeSigner._state,
      nxsMode: 'enforcing',
      enforcingLocked: true,
    };
    const unlockRes = await fetch(url('/workspace/admin/setup/mode/unlock'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ confirm: true }),
    });
    expect(unlockRes.status).toBe(409);
    const body = (await unlockRes.json()) as { error: string };
    expect(body.error).toMatch(/unlock_requires_two_distinct_admins/);
    // Mode signer state must remain locked — no mutation took effect.
    expect(modeSigner._state.enforcingLocked).toBe(true);
  });

  it('POST /mode — 400 on invalid mode value', async () => {
    modeSigner._hasKey.add(ADMIN_PID_LOCAL);
    const res = await fetch(url('/workspace/admin/setup/mode'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ engine: 'nxs', mode: 'bogus' }),
    });
    expect(res.status).toBe(400);
  });

  it('POST /mode/unlock — 400 on confirm:false', async () => {
    const res = await fetch(url('/workspace/admin/setup/mode/unlock'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ confirm: false }),
    });
    expect(res.status).toBe(400);
  });

  it('GET /mode — returns state + signingKeypairPresent', async () => {
    modeSigner._hasKey.add(ADMIN_PID_LOCAL);
    const res = await fetch(url('/workspace/admin/setup/mode'), { headers: headers() });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: { currentConfig: ModeSignerState; signingKeypairPresent: boolean };
    };
    expect(body.data.signingKeypairPresent).toBe(true);
  });
});

describe('admin-writer without modeSigner', () => {
  let server: Server;
  let port: number;
  const headers = (): Record<string, string> => ({
    'Content-Type': 'application/json',
    'X-Test-Identity': JSON.stringify({
      kind: 'admin',
      principalId: '22222222-2222-2222-2222-222222222222',
      actorId: '33333333-3333-3333-3333-333333333333',
    }),
    'X-Elevated-Session': '11111111-1111-1111-1111-111111111111',
  });

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/workspace', fakeJwtMiddleware);
    registerAdminWriterRoutes(app, {
      elevatedAuthProvider: mockElevatedAuth,
      runLedgerWriter: createMockRunLedgerWriter(),
      infraRunIdNamespace: new InMemoryInfraRunIdNamespace(),
      adminMutationVerifier: passThroughVerifier,
      adminMutationNonceStore: new InMemoryAdminMutationNonceStore(),
      adminMutationServerSigner: makeFixtureSigner('22222222-2222-2222-2222-222222222222'),
    });
    server = await new Promise<Server>(resolve => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const url = (p: string): string => `http://127.0.0.1:${port}${p}`;

  it('POST /mode — 501 when modeSigner is not configured', async () => {
    const res = await fetch(url('/workspace/admin/setup/mode'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ engine: 'nxs', mode: 'observe' }),
    });
    expect(res.status).toBe(501);
  });

  it('POST /mode/unlock — 501 when modeSigner is not configured', async () => {
    const res = await fetch(url('/workspace/admin/setup/mode/unlock'), {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ confirm: true }),
    });
    expect(res.status).toBe(501);
  });
});
