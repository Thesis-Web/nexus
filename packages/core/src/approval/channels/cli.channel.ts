/**
 * CLI Approval Channel (Channel v1) — spec §20.6
 * Dispatches to pending_approvals store. Polls for decision. channelId = 'cli'.
 */
import type {
  ApprovalChannel,
  ApprovalRequest,
  ApprovalResponse,
  NonEmpty,
  Uuid,
} from '../../types/index.js';
import type { PendingApprovalStore } from '../pending-approval-store.js';
import { sleep } from '../../utils/time.js';

function printApprovalPrompt(req: ApprovalRequest): void {
  const expiresIn = Math.floor((new Date(req.expiresAt).getTime() - Date.now()) / 1000);
  const m = Math.floor(expiresIn / 60);
  const s = expiresIn % 60;
  // eslint-disable-next-line no-console
  console.log(`
⚡ Approval required: ${req.actorDisplayName} → ${req.actionSummary}

  Impact:    ${req.estimatedImpact}
  Intent:    "${req.actionSummary}"
  Diff:      ${req.diff ?? '[preview not available]'}
  Principal: ${req.principalDisplayName}
  Risk:      ${req.riskTier.toUpperCase()}
  Expires:   in ${m}m ${s}s
  ID:        ${req.approvalId}

  Run: pnpm nexus approve ${req.approvalId} --approver-id <id>
       pnpm nexus deny   ${req.approvalId} --approver-id <id>
`);
}

/**
 * An approval channel decided through the pending-approvals store (§20.5):
 * dispatch stores the signed request under this channel; a decision written
 * by decideApproval (§20.6, from the CLI or the management API) is read back
 * by polling. It names the principals who may decide its requests
 * (AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §2.1); Gate 05 enforces
 * that list.
 */
export class StoreApprovalChannel implements ApprovalChannel {
  readonly channelVersion = 'v0.1.0' as NonEmpty;

  constructor(
    protected readonly store: PendingApprovalStore,
    readonly channelId: NonEmpty,
    readonly approverIds: readonly NonEmpty[],
    private readonly pollMs: number = 2000,
    private readonly announce: (req: ApprovalRequest) => void = () => {}
  ) {}

  async dispatch(request: ApprovalRequest): Promise<void> {
    await this.store.create({
      approvalId: request.approvalId,
      actionId: request.actionId,
      templateId: request.templateId,
      requestJson: JSON.stringify(request),
      channelId: this.channelId,
      dispatchedAt: new Date().toISOString(),
      expiresAt: request.expiresAt,
    });
    this.announce(request);
  }

  async awaitDecision(approvalId: Uuid, timeoutMs: number): Promise<ApprovalResponse | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const row = await this.store.getStatus(approvalId);
      if (row && row.status !== 'pending') {
        if (!row.responseJson) return null;
        return JSON.parse(row.responseJson) as ApprovalResponse;
      }
      await sleep(this.pollMs);
    }
    await this.store.markTimedOut(approvalId);
    return null;
  }
}

/** Channel v1 (§22.2): the store-backed channel that prints the CLI prompt. */
export class CliApprovalChannel extends StoreApprovalChannel {
  constructor(
    store: PendingApprovalStore,
    approverIds: readonly NonEmpty[],
    pollMs: number = 2000,
    channelId: NonEmpty = 'cli' as NonEmpty
  ) {
    super(store, channelId, approverIds, pollMs, printApprovalPrompt);
  }
}
