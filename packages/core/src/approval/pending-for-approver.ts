/**
 * The approval inbox list (AMEND-nexus-admin-in-browser-approval-ux-v0-1-0
 * §3.3, §2.4 `listPending(approverId)`): the pending requests on channels
 * that name the person (§2.1 approverIds, principals), not yet expired,
 * as the spec's own ApprovalRequest (§12.3.11). The decision itself goes
 * through the existing signing path (workspace spec §7.8 → decideApproval),
 * and Gate 05 checks the approver against the channel again.
 */
import type { ApprovalRequest } from '../types/index.js';

export interface PendingForApproverDeps {
  /** PendingApprovalStore.listPending (§20.5). */
  readonly listPending: () => Promise<
    ReadonlyArray<{ approvalId: string; channelId: string; expiresAt: string; requestJson: string }>
  >;
  /** The channel's approverIds; null for an unknown channel. */
  readonly channelApprovers: (channelId: string) => readonly string[] | null;
  readonly now?: () => string;
}

export async function pendingApprovalsFor(
  principalId: string,
  deps: PendingForApproverDeps
): Promise<ApprovalRequest[]> {
  const now = Date.parse(deps.now ? deps.now() : new Date().toISOString());
  const out: ApprovalRequest[] = [];
  for (const row of await deps.listPending()) {
    if (!(deps.channelApprovers(row.channelId) ?? []).includes(principalId)) continue;
    if (!(Date.parse(row.expiresAt) > now)) continue;
    let request: ApprovalRequest;
    try {
      request = JSON.parse(row.requestJson) as ApprovalRequest;
    } catch {
      // Unreadable: it cannot be shown truthfully, so it is not offered for a
      // decision. Gate 05 times it out and denies (never auto-approves).
      continue;
    }
    out.push(request);
  }
  return out.sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
}
