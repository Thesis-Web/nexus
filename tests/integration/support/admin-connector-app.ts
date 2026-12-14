/**
 * Shared fixture for the admin connector install integration tests.
 *
 * Composes the real admin-writer routes with the PRODUCTION connector
 * composition — the probe handlers scripts/nexus-main.ts wires in
 * (scripts/connector-composition.ts) and the entry validator from
 * @nexus/core bound to the shipped connector factories — behind in-memory
 * fakes for identity, elevation, the manifest file and the ledger. A test
 * that uses it fails if the dashboard routes and the production wiring
 * drift apart (AMEND-nexus-admin-connector-wiring-v0-1-0 §7).
 */
import express from 'express';
import type { Express, Request, Response, NextFunction } from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { registerAdminWriterRoutes } from '../../../packages/interfaces/api/src/routes/admin-writer.js';
import type { ManifestWriter } from '../../../packages/interfaces/api/src/routes/admin-writer.js';
import type {
  IdentityClaims,
  ElevatedAuthProvider,
  ElevatedSession,
  ElevatedSessionStatus,
  ElevatedAuthChallengeRequest,
  ElevatedAuthChallenge,
  ElevatedAuthVerifyRequest,
  AdminMutationVerifierPort,
  AdminMutationServerSignerPort,
  RunLedgerWriter,
  RunLedgerEntry,
  IsoTimestamp,
  Sha256Hex,
  Uuid,
  NonEmpty,
  SecretSource,
} from '../../../packages/contracts/src/index.js';
import { InMemoryInfraRunIdNamespace } from '../../../packages/core/src/infra/infra-run-id-namespace.js';
import { InMemoryAdminMutationNonceStore } from '../../../packages/interfaces/api/src/middleware/signed-admin-mutation.js';
import { MailpitConnectorFactory } from '../../../packages/connectors/mailpit/mailpit.connector.js';
import { PostgresConnectorFactory } from '../../../packages/connectors/postgres/postgres.connector.js';
import { ConnectorFactoryRegistry } from '../../../packages/core/src/manifest/connectors/connector-factory-registry.js';
import { validateConnectorManifestEntry } from '../../../packages/core/src/manifest/connectors/connector-entry-validation.js';
import { buildConnectorProbeHandlers } from '../../../scripts/connector-composition.js';

// ── Minimal fakes (mirror tests/api/admin-writer.test.ts) ─────────────────
const ADMIN_PID = '22222222-2222-2222-2222-222222222222';
const ADMIN_AID = '33333333-3333-3333-3333-333333333333';
const VALID_ELEV = '11111111-1111-1111-1111-111111111111';

function fakeJwtMiddleware(req: Request, res: Response, next: NextFunction): void {
  const raw = req.header('X-Test-Identity');
  if (raw === undefined) {
    next();
    return;
  }
  const parsed = JSON.parse(raw) as {
    kind: 'admin' | 'plain' | 'none';
    principalId: string;
    actorId: string;
  };
  if (parsed.kind === 'none') {
    next();
    return;
  }
  const roleAssignments: NonEmpty[] =
    parsed.kind === 'admin' ? (['nexus-admin'] as NonEmpty[]) : (['user'] as NonEmpty[]);
  const claims: IdentityClaims = {
    principalIdentity: ('Test:' + parsed.principalId) as NonEmpty,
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
  res.locals['principalId'] = parsed.principalId;
  res.locals['actorId'] = parsed.actorId;
  next();
}

const mockElevatedAuth: ElevatedAuthProvider = {
  challenge: async (_req: ElevatedAuthChallengeRequest): Promise<ElevatedAuthChallenge> => {
    throw new Error('not used in this test');
  },
  verify: async (_req: ElevatedAuthVerifyRequest): Promise<ElevatedSession> => {
    throw new Error('not used in this test');
  },
  validateSession: async (sessionId: Uuid, principalId: string): Promise<ElevatedSessionStatus> => {
    if ((sessionId as string) === VALID_ELEV && principalId === ADMIN_PID) {
      return { valid: true, remainingSeconds: 600 };
    }
    return { valid: false, remainingSeconds: 0, reason: 'mock-rejected' as NonEmpty };
  },
};

function createInMemoryManifestWriter(): ManifestWriter & {
  _store: Map<string, Record<string, unknown>[]>;
} {
  const store = new Map<string, Record<string, unknown>[]>();
  const key = (path: string, arrayKey: string): string => `${path}::${arrayKey}`;
  return {
    _store: store,
    async readEntries(path, arrayKey) {
      return [...(store.get(key(path, arrayKey)) ?? [])];
    },
    async addEntry(path, arrayKey, entry, idKey) {
      const k = key(path, arrayKey);
      const list = [...(store.get(k) ?? [])];
      if (list.some(e => e[idKey] === entry[idKey])) {
        throw Object.assign(new Error(`duplicate ${idKey}=${entry[idKey]}`), {
          statusCode: 409,
        });
      }
      list.push(entry);
      store.set(k, list);
    },
    async updateEntry(path, arrayKey, id, patch, idKey) {
      const k = key(path, arrayKey);
      const list = [...(store.get(k) ?? [])];
      const idx = list.findIndex(e => e[idKey] === id);
      if (idx < 0) {
        throw Object.assign(new Error(`${idKey}=${id} not found`), { statusCode: 404 });
      }
      const before = list[idx] ?? {};
      list[idx] = { ...before, ...patch };
      store.set(k, list);
    },
    async removeEntry(path, arrayKey, id, idKey) {
      const k = key(path, arrayKey);
      const list = (store.get(k) ?? []).filter(e => e[idKey] !== id);
      store.set(k, list);
    },
  };
}

function createInMemoryRunLedgerWriter(): RunLedgerWriter & {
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

const passThroughVerifier: AdminMutationVerifierPort = {
  async verify(envelope) {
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
      mutationKind: import('@nexus/contracts').AdminMutationKind;
      payload: TPayload;
      issuedAt: string;
      nonce: NonEmpty;
    }): Promise<import('@nexus/contracts').SignedAdminMutation<TPayload>> {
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

// ── Production composition ────────────────────────────────────────────────

/** The connector types scripts/nexus-bootstrap.ts registers. */
function shippedConnectorFactories(): ConnectorFactoryRegistry {
  const registry = new ConnectorFactoryRegistry();
  registry.register({ connectorType: 'stub' as NonEmpty, create: () => ({}) });
  registry.register(new PostgresConnectorFactory());
  registry.register(new MailpitConnectorFactory());
  return registry;
}

/** A secret store with nothing in it. */
export const noSecrets: SecretSource = {
  canResolve: async () => false,
  resolve: async () => null,
};

export interface AdminConnectorApp {
  readonly baseUrl: string;
  /** The in-memory connector manifest the routes write to. */
  readonly connectorEntries: () => Record<string, unknown>[];
  readonly reset: () => void;
  readonly close: () => Promise<void>;
}

export async function startAdminConnectorApp(opts: {
  readonly secretSource: SecretSource;
}): Promise<AdminConnectorApp> {
  const app: Express = express();
  app.use(express.json());
  app.use('/workspace', fakeJwtMiddleware);
  const manifestWriter = createInMemoryManifestWriter();
  const registry = shippedConnectorFactories();
  registerAdminWriterRoutes(app, {
    elevatedAuthProvider: mockElevatedAuth,
    manifestWriter,
    runLedgerWriter: createInMemoryRunLedgerWriter(),
    infraRunIdNamespace: new InMemoryInfraRunIdNamespace(),
    adminMutationVerifier: passThroughVerifier,
    adminMutationNonceStore: new InMemoryAdminMutationNonceStore(),
    adminMutationServerSigner: makeFixtureSigner(ADMIN_PID),
    connectorProbeHandlers: buildConnectorProbeHandlers({
      secretSource: opts.secretSource,
      payloadsRoot: path.join(os.tmpdir(), 'nexus-admin-probe-payloads'),
    }),
    connectorEntryValidator: candidate => validateConnectorManifestEntry(candidate, registry),
  });
  const server = await new Promise<Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    connectorEntries: () =>
      manifestWriter._store.get('config/connectors/connectors.v1.yaml:connectors') ?? [],
    reset: () => manifestWriter._store.clear(),
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}
