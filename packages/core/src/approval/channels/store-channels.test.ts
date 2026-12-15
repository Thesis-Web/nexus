/**
 * Approval channels decided through the pending-approvals store (spec §20.5,
 * §20.6): the CLI channel (Channel v1, §22.2) and the dashboard channel
 * (AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §3.3). Both are built
 * from the signed channel manifest and carry the approvers it names (§2.1).
 * A kind with no adapter in this tree is not built, so Gate 05 refuses it
 * as not registered (fail-closed).
 */
import { describe, it, expect } from 'vitest';
import type { ApprovalRequest, NonEmpty, PendingApprovalStore, Uuid } from '../../types/index.js';
import type { ChannelManifestRecord } from '@nexus/contracts';
import { buildStoreApprovalChannels, registerStoreChannelKinds } from './store-channels.js';

function memoryStore() {
  const rows = new Map<
    string,
    { channelId: string; status: string; responseJson: string | null }
  >();
  const store: PendingApprovalStore = {
    async create(a) {
      rows.set(a.approvalId, { channelId: a.channelId, status: 'pending', responseJson: null });
    },
    async getStatus(id) {
      const r = rows.get(id);
      return r ? { status: r.status, responseJson: r.responseJson } : null;
    },
    async getRequest() {
      return null;
    },
    async resolve(id, status, responseJson) {
      const r = rows.get(id)!;
      r.status = status;
      r.responseJson = responseJson;
    },
    async markTimedOut(id) {
      rows.get(id)!.status = 'timed_out';
    },
  } as PendingApprovalStore;
  return { store, rows };
}

const record = (
  channelId: string,
  channelType: string,
  approverIds: string[]
): ChannelManifestRecord => ({
  channelId: channelId as NonEmpty,
  channelType: channelType as NonEmpty,
  configuration: {},
  approverIds: approverIds as NonEmpty[],
});

const request = (approvalId: string) =>
  ({
    approvalId,
    actionId: 'a-1',
    templateId: 't-1',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    actorDisplayName: 'agent',
    actionSummary: 'send:message:external',
    estimatedImpact: 'HIGH',
    diff: null,
    principalDisplayName: 'p',
    riskTier: 'high',
  }) as unknown as ApprovalRequest;

describe('buildStoreApprovalChannels', () => {
  it('builds the cli and dashboard channels with the approvers each names', () => {
    const { store } = memoryStore();
    const channels = buildStoreApprovalChannels(
      [
        record('cli', 'cli', ['p-1']),
        record('inbox', 'dashboard', ['p-1', 'p-2']),
        record('quiet', 'cli', []),
      ],
      store
    );
    expect(channels.map(c => [c.channelId, [...c.approverIds]])).toEqual([
      ['cli', ['p-1']],
      ['inbox', ['p-1', 'p-2']],
      ['quiet', []],
    ]);
  });

  it('does not build a kind with no adapter in this tree', () => {
    const { store } = memoryStore();
    const channels = buildStoreApprovalChannels(
      [record('hook', 'webhook', ['p-1']), record('ops', 'slack', ['p-1'])],
      store
    );
    expect(channels).toEqual([]);
  });

  it('a request is stored under its own channel and its decision is read back', async () => {
    const { store, rows } = memoryStore();
    const [inbox] = buildStoreApprovalChannels([record('inbox', 'dashboard', ['p-1'])], store, {
      pollMs: 5,
    });
    await inbox!.dispatch(request('apr-1'));
    expect(rows.get('apr-1')?.channelId).toBe('inbox');
    const decided = { approvalId: 'apr-1', decision: 'approved', decidedBy: 'p-1' };
    await store.resolve('apr-1' as Uuid, 'approved', JSON.stringify(decided));
    await expect(inbox!.awaitDecision('apr-1' as Uuid, 1_000)).resolves.toEqual(decided);
  });

  it('an undecided request times out to null and is marked timed out', async () => {
    const { store, rows } = memoryStore();
    const [cli] = buildStoreApprovalChannels([record('cli', 'cli', ['p-1'])], store, {
      pollMs: 5,
      announce: () => {},
    });
    await cli!.dispatch(request('apr-2'));
    await expect(cli!.awaitDecision('apr-2' as Uuid, 20)).resolves.toBeNull();
    expect(rows.get('apr-2')?.status).toBe('timed_out');
  });
});

describe('registerStoreChannelKinds', () => {
  it('registers cli and dashboard, so a manifest naming either loads', async () => {
    const { ApprovalChannelFactoryRegistry } =
      await import('../../manifest/channels/channel-factory-registry.js');
    const registry = new ApprovalChannelFactoryRegistry();
    registerStoreChannelKinds(registry);
    expect(
      registry
        .list()
        .map(f => f.channelType)
        .sort()
    ).toEqual(['cli', 'dashboard']);
    await expect(registry.get('dashboard')!.create({})).rejects.toThrow(
      'buildStoreApprovalChannels'
    );
  });
});
