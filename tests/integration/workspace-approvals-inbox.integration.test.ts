/**
 * GET /workspace/approvals/pending — the signed-in person's approval inbox
 * (AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §3.3 listPending(
 * approverId = session.principalId); §3.4 "things waiting on you"). The
 * route asks only for the signed-in principal, never for one the caller
 * names, and is behind the workspace JWT like every workspace route.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { createHash } from 'node:crypto';
import { registerWorkspaceRoutes } from '../../packages/interfaces/api/src/routes/workspace.js';
import type {
  ApprovalRequest,
  IdentityClaims,
  IdentityProviderInterface,
  NonEmpty,
  RunLedgerWriter,
  Sha256Hex,
  Uuid,
  WorkspaceManifestRecord,
  WorkspaceSession,
  WorkspaceSessionStorePort,
} from '@nexus/contracts';

const SECRET = 'approvals-inbox-integration-test-secret';
const DIRECTOR = '00000000-0000-4000-a000-00000000005c';

const WORKSPACE: WorkspaceManifestRecord = {
  workspaceSocketId: 'reference-workspace' as NonEmpty,
  workspaceType: 'reference_http' as NonEmpty,
  enabled: true,
  entryMode: 'governed_only',
  baseUrl: 'http://localhost:4100' as NonEmpty,
  returnEndpointId: 'reference-workspace-return' as NonEmpty,
  capabilities: { promptEntry: true, planReview: true, finalDisplay: true, fileSpace: false },
  configuration: {},
};

function sessions(): WorkspaceSessionStorePort {
  const m = new Map<string, WorkspaceSession>();
  return {
    create: s => {
      m.set(s.workspaceAuthSessionId, s);
    },
    get: id => m.get(id) ?? null,
    revoke: id => {
      m.delete(id);
    },
  };
}

const ledger: RunLedgerWriter = {
  writeEvent: async () => undefined,
  getByRunId: async () => [],
  tail: async () => [],
  getLatestRunId: async () => null,
};

function identity(): IdentityProviderInterface {
  return {
    providerType: 'reference_adapter',
    providerVersion: '1.0.0' as NonEmpty,
    authenticate: async () => 'actor-director' as NonEmpty,
    resolveIdentity: async (): Promise<IdentityClaims> => ({
      principalIdentity: DIRECTOR as NonEmpty,
      roleAssignments: ['user'] as NonEmpty[],
      capabilityCeilings: [],
      environmentContext: 'reference' as NonEmpty,
      actorClass: 'HUMAN',
    }),
  };
}

const REQUEST = {
  approvalId: 'a-1',
  runId: 'run-1',
  actionSummary: 'send:message:external',
  proposedTarget: { system: 'mailpit-local' },
  principalDisplayName: 'Senior Manager User',
} as unknown as ApprovalRequest;

let server: Server;
let base = '';
let token = '';
const askedFor: string[] = [];

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  registerWorkspaceRoutes(app, {
    runLedgerWriter: ledger,
    identityProvider: identity(),
    workspaceSockets: [WORKSPACE],
    computeDigest: o =>
      createHash('sha256').update(JSON.stringify(o), 'utf-8').digest('hex') as Sha256Hex,
    workspaceJwtSecret: SECRET,
    workspaceSessionStore: sessions(),
    pendingApprovalsFor: async (principalId: string) => {
      askedFor.push(principalId);
      return [REQUEST];
    },
  });
  server = await new Promise(r => {
    const s = app.listen(0, () => r(s));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const login = await fetch(`${base}/workspace/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'api_key', value: 'inbox-test-key' }),
  });
  token = ((await login.json()) as { data: { token: string } }).data.token;
});

afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()));
});

describe('GET /workspace/approvals/pending', () => {
  it('lists the requests waiting on the signed-in person', async () => {
    const res = await fetch(`${base}/workspace/approvals/pending`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; data: ApprovalRequest[] };
    expect(body.data).toEqual([REQUEST]);
    expect(askedFor.at(-1)).toBe(DIRECTOR);
  });

  it('asks only for the signed-in principal, never one named by the caller', async () => {
    await fetch(`${base}/workspace/approvals/pending?principalId=someone-else`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(askedFor.at(-1)).toBe(DIRECTOR);
  });

  it('refuses without a workspace sign-in', async () => {
    const res = await fetch(`${base}/workspace/approvals/pending`);
    expect(res.status).toBe(401);
  });
});
