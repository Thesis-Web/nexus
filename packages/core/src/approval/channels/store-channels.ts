/**
 * Builds the approval channels whose decisions go through the pending-
 * approvals store, from the signed channel manifest's enabled records:
 * `cli` (Channel v1, spec §22.2) and `dashboard` (the in-browser inbox,
 * AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §3.3). Each carries the
 * approvers its record names (§2.1); an empty list is kept, and Gate 05
 * refuses it as disabled. A kind with no adapter in this tree (webhook,
 * slack) is not built, so Gate 05 refuses it as not registered.
 */
import type {
  ApprovalChannelFactoryRegistry,
  ChannelManifestRecord,
  NonEmpty,
} from '@nexus/contracts';
import type { ApprovalChannel, ApprovalRequest, PendingApprovalStore } from '../../types/index.js';
import { CliApprovalChannel, StoreApprovalChannel } from './cli.channel.js';

export interface StoreApprovalChannelOptions {
  /** Poll interval while awaiting a decision. Default 2000 ms. */
  readonly pollMs?: number;
  /** Override the CLI prompt (tests). Default: print to the console. */
  readonly announce?: (req: ApprovalRequest) => void;
}

export function buildStoreApprovalChannels(
  records: readonly ChannelManifestRecord[],
  store: PendingApprovalStore,
  opts: StoreApprovalChannelOptions = {}
): ApprovalChannel[] {
  const pollMs = opts.pollMs ?? 2000;
  const channels: ApprovalChannel[] = [];
  for (const r of records) {
    if (r.channelType === 'cli') {
      channels.push(
        opts.announce
          ? new StoreApprovalChannel(store, r.channelId, r.approverIds, pollMs, opts.announce)
          : new CliApprovalChannel(store, r.approverIds, pollMs, r.channelId)
      );
    } else if (r.channelType === 'dashboard') {
      channels.push(new StoreApprovalChannel(store, r.channelId, r.approverIds, pollMs));
    }
  }
  return channels;
}

/** The manifest channel kinds this module builds (store-backed). */
export const STORE_CHANNEL_KINDS = ['cli', 'dashboard'] as const;

/**
 * Registers the store-backed kinds with the channel-manifest loader's
 * factory registry (§12.3.48 invariant 2), so a signed manifest naming
 * either loads. The channels themselves need the pending-approvals store and
 * are built by buildStoreApprovalChannels, never by these factories.
 */
export function registerStoreChannelKinds(registry: ApprovalChannelFactoryRegistry): void {
  for (const kind of STORE_CHANNEL_KINDS) {
    registry.register({
      channelType: kind as NonEmpty,
      create: async () => {
        throw new Error(
          `approval channel kind '${kind}' is store-backed and built by buildStoreApprovalChannels`
        );
      },
    });
  }
}
