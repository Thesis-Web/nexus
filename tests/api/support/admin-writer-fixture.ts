/**
 * Admin writer routes — shared test fixture.
 *
 * The app, the in-memory registries and the F4.13 signed-mutation ports
 * every tests/api/admin-writer*.test.ts file builds on. Same seam as
 * admin-setup.test.ts: a fake JWT middleware sets the claims, a mock
 * ElevatedAuthProvider accepts one session id.
 *
 * No supertest dependency. We use app.listen(0) + fetch().
 */
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { registerAdminWriterRoutes } from '../../../packages/interfaces/api/src/routes/admin-writer.js';
import type {
  AdminWriterRouteDeps,
  ManifestWriter,
  SecretWriter,
} from '../../../packages/interfaces/api/src/routes/admin-writer.js';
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
  AdminMutationKind,
  SignedAdminMutation,
  ActorCredentialRecord,
  ActorCredentialStore,
} from '@nexus/contracts';
import { PostgresConnectorFactory } from '@nexus/connector-postgres';
import { MailpitConnectorFactory } from '@nexus/connector-mailpit';
import { ConnectorFactoryRegistry } from '../../../packages/core/src/manifest/connectors/connector-factory-registry.js';
import { validateConnectorManifestEntry } from '../../../packages/core/src/manifest/connectors/connector-entry-validation.js';
import { ConnectorManifestEntrySchema } from '../../../packages/core/src/manifest/connectors/connector-manifest-schema.js';
import {
  InMemoryAdminMutationNonceStore,
  type AdminMutationVerifierPort,
  type AdminMutationServerSignerPort,
} from '../../../packages/interfaces/api/src/middleware/signed-admin-mutation.js';
import { InMemoryInfraRunIdNamespace } from '../../../packages/core/src/infra/infra-run-id-namespace.js';

/**
 * The same three connector types scripts/nexus-bootstrap.ts registers
 * (stub publishes no configuration contract), behind the production
 * entry validator — AMEND-nexus-admin-connector-wiring Law 2.
 */
export function productionConnectorEntryValidator(): (
  candidate: unknown
) => ReturnType<typeof validateConnectorManifestEntry> {
  const registry = new ConnectorFactoryRegistry();
  registry.register({ connectorType: 'stub' as NonEmpty, create: () => ({}) });
  registry.register(new PostgresConnectorFactory());
  registry.register(new MailpitConnectorFactory());
  return candidate => validateConnectorManifestEntry(candidate, registry);
}

// ─── Fake JWT middleware (same seam as admin-setup.test.ts) ─────────────────

export type Identity =
  | { kind: 'admin'; principalId: string; actorId: string }
  | { kind: 'plain'; principalId: string; actorId: string }
  | { kind: 'none' };

export function fakeJwtMiddleware(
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

export const VALID_ELEV = '11111111-1111-1111-1111-111111111111';
export const ADMIN_PID = '22222222-2222-2222-2222-222222222222';
export const ADMIN_AID = '33333333-3333-3333-3333-333333333333';

// ─── Mock ElevatedAuthProvider ──────────────────────────────────────────────

export const mockElevatedAuth: ElevatedAuthProvider = {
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

export function createMockManifestWriter(): ManifestWriter & {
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

export function createMockActorRegistry(): ActorRegistry & { _actors: Map<string, Actor> } {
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

export function createMockPrincipalRegistry(): PrincipalRegistry & {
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
    async update(principalId: Uuid, principal: Principal): Promise<void> {
      principals.set(principalId, principal);
    },
    async delete(principalId: Uuid): Promise<void> {
      if (!principals.delete(principalId)) {
        throw new Error(`Principal ${principalId} not found`);
      }
    },
    async list(): Promise<Principal[]> {
      return [...principals.values()];
    },
  };
}

// ─── Mock SecretWriter (in-memory) ──────────────────────────────────────────
// CLAUDE-CODE-SECRET-MANAGEMENT-SPEC test seam — mirrors FileSecretSource's
// admin write surface without touching disk.

export function createMockSecretWriter(): SecretWriter & { _values: Map<string, string> } {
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

export function createMockRunLedgerWriter(): RunLedgerWriter & {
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

export const passThroughVerifier: AdminMutationVerifierPort = {
  async verify(envelope: SignedAdminMutation<unknown>) {
    return {
      ok: true,
      opener: envelope.opener,
      payloadDigest: 'fixture-digest',
      signatureRef: 'fixture-sigref',
    };
  },
};

export function makeFixtureSigner(adminPrincipalId: string): AdminMutationServerSignerPort {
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

export function buildApp(opts: {
  includeElevatedAuth?: boolean;
  includeManifestWriter?: boolean;
  includeActorRegistry?: boolean;
  includePrincipalRegistry?: boolean;
  includeSecretWriter?: boolean;
  includeRunLedgerWriter?: boolean;
  includeConnectorEntryValidator?: boolean;
  keyDirectory?: string;
  /** Further ports for one test file's surface (e.g. People & Access). */
  extraDeps?: Partial<AdminWriterRouteDeps>;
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
    ...(opts.extraDeps ?? {}),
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

export function adminHeaders(): Record<string, string> {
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

export function plainHeaders(): Record<string, string> {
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

// ─── In-memory ActorCredentialStore ──────────────────────────────────────────
// Exposes its rows so a test can prove what is kept (a digest, never a key).

export function createInMemoryCredentialStore(): ActorCredentialStore & {
  _rows: Array<{ record: ActorCredentialRecord; keyDigest: string }>;
} {
  const rows: Array<{ record: ActorCredentialRecord; keyDigest: string }> = [];
  return {
    _rows: rows,
    async add(record: ActorCredentialRecord, keyDigest: string): Promise<void> {
      rows.push({ record, keyDigest });
    },
    async list(): Promise<ActorCredentialRecord[]> {
      return rows.map(r => r.record);
    },
    async listByActor(actorId: Uuid): Promise<ActorCredentialRecord[]> {
      return rows.filter(r => r.record.actorId === actorId).map(r => r.record);
    },
    async findActorByDigest(keyDigest: string): Promise<Uuid | null> {
      return rows.find(r => r.keyDigest === keyDigest)?.record.actorId ?? null;
    },
    async remove(credentialId: Uuid): Promise<boolean> {
      const index = rows.findIndex(r => r.record.credentialId === credentialId);
      if (index === -1) return false;
      rows.splice(index, 1);
      return true;
    },
    async removeByActor(actorId: Uuid): Promise<number> {
      const kept = rows.filter(r => r.record.actorId !== actorId);
      const removed = rows.length - kept.length;
      rows.splice(0, rows.length, ...kept);
      return removed;
    },
  };
}
