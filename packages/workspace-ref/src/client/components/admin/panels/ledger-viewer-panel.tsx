// packages/workspace-ref/src/client/components/admin/panels/ledger-viewer-panel.tsx
//
// CLAUDE-CODE-LEDGER-VIEWER-SPEC §3 — read-only viewer over the three
// governance ledgers (Run Ledger, Evidence Ledger, NVG Routing Trail).
//
// All data comes from /workspace/admin/ledger/* routes (admin-ledger.ts),
// which use the same auth chain as admin-writer (workspace JWT + nexus-admin
// role + X-Elevated-Session). No mock data; no redacted-but-loaded secrets;
// no admin-bearer fallback. Empty state when nothing has been written.
//
// Detail rendering:
//   - Long IDs and digests truncate to 8 chars + "…" with full value via
//     title attribute (hover) and click-to-copy.
//   - Any detail field whose key matches /secret|password|token|credential/
//     (excluding well-known harmless aliases like "keyName", "principalId")
//     is redacted unless the value clearly looks like a non-secret label.
//   - Empty content stays visible as "(empty)" so missing data is obvious.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { OBSERVABILITY_PLACEHOLDER } from '../placeholder/placeholder-data.js';
import type { DashboardSurfaceStatus } from '@nexus/contracts';
import { PanelChrome } from './_panel-chrome.js';
import {
  getRecentRuns,
  getRunEvents,
  getEvidence,
  verifyEvidenceChain,
  getRoutingTrail,
  type AdminLedgerEntry,
  type AdminLedgerRunSummary,
  type AdminEvidenceRecord,
  type AdminEvidenceVerifyResult,
  type AdminTrailEntry,
} from '../../../admin-ledger-api.js';
import { computeRunTimeline } from '../../run-stage-reducer.js';
import { isOpaqueId, shortId } from '../../../short-id.js';
import type { RunEvent } from '../../../hooks/use-run-events.js';
import { RunDagSection } from '../../run-dag-section.js';

type Tab = 'run_events' | 'evidence' | 'routing_trail' | 'dag';

interface Props {
  data?: DashboardSurfaceStatus;
  elevatedSessionId: string;
}

// ── Small renderers ────────────────────────────────────────────────────────

/** Truncate long IDs / digests to 8 chars + ellipsis. Click to copy full. */
function ShortId({ value, label }: { value: string | null; label?: string }) {
  if (value === null || value === undefined || value === '') {
    return <span className="nx-ledger-empty">(empty)</span>;
  }
  const short = shortId(value);
  const onCopy = () => {
    void navigator.clipboard?.writeText(value).catch(() => {});
  };
  return (
    <code
      className="nx-ledger-id"
      title={`${label ? label + ': ' : ''}${value} (click to copy)`}
      onClick={onCopy}
    >
      {short}
    </code>
  );
}

function Timestamp({ value }: { value: string }) {
  if (!value) return <span className="nx-ledger-empty">(no timestamp)</span>;
  // Format as HH:MM:SS.mmm — full date in title for context.
  const d = new Date(value);
  const hh = pad(d.getHours());
  const mm = pad(d.getMinutes());
  const ss = pad(d.getSeconds());
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return (
    <code className="nx-ledger-ts" title={value}>
      {hh}:{mm}:{ss}.{ms}
    </code>
  );
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function relativeTime(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const delta = Math.floor((Date.now() - t) / 1000);
  if (delta < 5) return 'just now';
  if (delta < 60) return `${delta}s ago`;
  if (delta < 3600) return `${Math.floor(delta / 60)}m ago`;
  if (delta < 86400) return `${Math.floor(delta / 3600)}h ago`;
  return `${Math.floor(delta / 86400)}d ago`;
}

// ── Secret redaction ────────────────────────────────────────────────────────

const SECRET_KEY_RE = /(secret|password|token|credential|api[_-]?key)/i;
/**
 * Allow-list of fields that LOOK secret-y but are intentionally label-only.
 * `keyName` is the public identifier of a stored secret (e.g.
 * "OPENAI_API_KEY"); `tokenId` and `apiKeyId` are short IDs not values.
 * `signature`/`recordHash`/`previousHash` carry public hashes (the
 * Evidence Ledger is signed-and-public by design); these stay visible.
 */
const SECRET_KEY_ALLOWLIST = new Set([
  'keyname',
  'principalid',
  'storagelabel',
  'sessionid',
  'workspacesessionid',
  'tokenid',
  'apikeyid',
  'signature',
  'recordhash',
  'previoushash',
  'recordid',
  'sigversion',
  'signedby',
]);

function shouldRedact(key: string, value: unknown): boolean {
  const k = key.toLowerCase();
  if (SECRET_KEY_ALLOWLIST.has(k)) return false;
  if (!SECRET_KEY_RE.test(k)) return false;
  // Primitive values that look like a label (short, no separators) are
  // probably names rather than raw secrets — surface them.
  if (typeof value === 'string' && value.length < 32 && !/[=:/]/.test(value)) {
    return false;
  }
  return true;
}

/** Format a single detail value for display. */
function formatValue(key: string, value: unknown): string {
  if (shouldRedact(key, value)) return '«redacted»';
  if (value === null) return 'null';
  if (value === undefined) return '(undefined)';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function DetailRow({ k, v }: { k: string; v: unknown }) {
  const formatted = formatValue(k, v);
  const isRedacted = formatted === '«redacted»';
  const long = !isRedacted && isOpaqueId(formatted);
  return (
    <div className="nx-ledger-detail-row">
      <span className="nx-ledger-detail-key">{k}:</span>{' '}
      {long ? (
        <ShortId value={formatted} label={k} />
      ) : (
        <span
          className={isRedacted ? 'nx-ledger-redacted' : 'nx-ledger-detail-value'}
          title={formatted.length > 80 ? formatted : undefined}
        >
          {formatted.length > 200 ? `${formatted.slice(0, 200)}…` : formatted}
        </span>
      )}
    </div>
  );
}

// ── Status pill ────────────────────────────────────────────────────────────

export function StatusPill({ status }: { status: AdminLedgerRunSummary['status'] }) {
  return (
    <span className={`nx-ledger-status nx-ledger-status--${status}`}>
      {status.replace(/_/g, ' ')}
    </span>
  );
}

function eventClass(eventType: string): string {
  // HL#4 canonical event names; legacy aliases (plan_rejected, dag_failed,
  // run_cancelled) were removed from RunEventType 2026-05-23. Historical
  // ledger files with the old strings flow through the default class below.
  if (
    eventType === 'planner_infeasible' ||
    eventType === 'node_failed' ||
    eventType === 'dag_step_error' ||
    eventType === 'user_cancelled_run'
  ) {
    return 'nx-ledger-event--error';
  }
  if (
    eventType === 'plan_checkback_required' ||
    eventType === 'plan_checkback_sent' ||
    eventType === 'plan_checkback_resolved'
  ) {
    return 'nx-ledger-event--pending';
  }
  if (
    eventType === 'run_closed' ||
    eventType === 'final_response' ||
    eventType === 'dag_completed' ||
    eventType === 'compile_triggered'
  ) {
    return 'nx-ledger-event--success';
  }
  return 'nx-ledger-event--info';
}

/**
 * Friendly one-line summaries for important event shapes so operators
 * don't have to parse JSON to understand what happened. Returns null
 * when the event has no special summary; the generic detail rows render
 * underneath in either case.
 *
 * Covers (so far):
 *  - node_completed with tool-turn metadata (round-trip work)
 *  - node_failed with governance-denied or known multi-node planner
 *    failure reasons (secure_handoff_oct_mismatch, slot_read_*, etc.)
 *  - partial_result with sourceType so receipt vs nvg/nxs is
 *    immediately legible
 */
function buildEventSummary(eventType: string, detail: Record<string, unknown>): string | null {
  if (eventType === 'node_completed') {
    const cm = detail['completionMetadata'];
    if (cm !== null && cm !== undefined && typeof cm === 'object') {
      const meta = cm as Record<string, unknown>;
      const turns = meta['toolTurnCount'];
      const perTurn = meta['toolCallsPerTurn'];
      const capReached = meta['capReached'];
      const tier = meta['modelTierInvoked'];
      const unsolicited = meta['unsolicitedToolCallNames'];
      const parts: string[] = [];
      if (typeof turns === 'number') {
        parts.push(`${turns} tool turn${turns === 1 ? '' : 's'}`);
      }
      if (Array.isArray(perTurn) && perTurn.length > 0) {
        parts.push(`calls/turn: [${perTurn.join(', ')}]`);
      }
      if (capReached === true) {
        parts.push('⚠ cap reached');
      }
      if (Array.isArray(unsolicited) && unsolicited.length > 0) {
        parts.push(
          `⚠ unsolicited tool_calls (treated as text): ${unsolicited
            .filter((v): v is string => typeof v === 'string')
            .join(', ')}`
        );
      }
      if (typeof tier === 'string' && tier.length > 0) {
        parts.push(`tier: ${tier}`);
      }
      if (parts.length > 0) return parts.join(' · ');
    }
    return null;
  }
  if (eventType === 'unsolicited_model_tool_call') {
    // F4.20 — NVG return-precheck detected `tool_calls` in a model
    // response. Payload was treated as text per Spec F4.20 §4.1; the
    // tool_calls field was dropped before the orch mailbox drop.
    const tools = detail['toolNames'];
    if (Array.isArray(tools) && tools.length > 0) {
      return `⚠ model returned tool_calls (treated as text): ${tools
        .filter((v): v is string => typeof v === 'string')
        .join(', ')}`;
    }
    return '⚠ model returned tool_calls (treated as text per Nexus governance)';
  }
  if (eventType === 'data_label_floored_internal') {
    // F4.11 §3.3 — NVG saw empty labels + trusted provenance and
    // floored the classification at 'internal' instead of quarantining.
    // Surface the provenance so operators understand which writer-side
    // trust source justified the floor.
    const provenance = detail['provenance'];
    if (typeof provenance === 'string' && provenance.length > 0) {
      return `📥 dataLabels floored to internal (provenance: ${provenance})`;
    }
    return '📥 dataLabels floored to internal';
  }
  if (eventType === 'would_deny_data_labels') {
    // F4.11 §3.3 — observe/advisory mode: enforce would have denied
    // the request because labels were empty with untrusted provenance.
    // Surface the same line operators will see when they flip the
    // mode to enforce so the policy preview is honest.
    const provenance = detail['provenance'];
    const code = detail['wouldDenyCode'];
    if (typeof provenance === 'string' && provenance.length > 0) {
      return `⚠ would-deny (mode advisory): empty labels + provenance=${provenance} → ${
        typeof code === 'string' ? code : 'nvg_unknown_provenance_payload'
      }`;
    }
    return '⚠ would-deny: empty dataLabels + untrusted provenance (mode non-enforcing)';
  }
  if (eventType === 'admin_mutation_intent') {
    // F4.13 §3.1 — pre-mutation infra audit event. Detail carries the
    // mutationKind + opener + payload digest (never the payload values).
    // The summary surfaces who's about to mutate what so operators can pair
    // intent with the committed/failed event that follows.
    const kind = detail['mutationKind'];
    const opener = detail['opener'];
    const wouldCommit = detail['wouldCommit'];
    const observeNote = wouldCommit === true ? ' (observe mode — not applied)' : '';
    const kindLabel = typeof kind === 'string' && kind.length > 0 ? kind : 'unknown_mutation';
    const openerLabel = typeof opener === 'string' && opener.length > 0 ? opener : 'unknown';
    return `🔐 admin mutation intent · ${kindLabel} · opener: ${openerLabel}${observeNote}`;
  }
  if (eventType === 'admin_mutation_committed') {
    // F4.13 §3.2 — post-mutation success audit event. Pairs with the
    // intent line above via mutationId; the summary just confirms which
    // mutation kind landed.
    const kind = detail['mutationKind'];
    const kindLabel = typeof kind === 'string' && kind.length > 0 ? kind : 'unknown_mutation';
    return `✅ admin mutation committed · ${kindLabel}`;
  }
  if (eventType === 'admin_mutation_failed') {
    // F4.13 §3.2 — handler failure OR post-write rollback. Detail.reason
    // explains why; operators see the failed path inline.
    const reason = detail['reason'];
    const reasonLabel = typeof reason === 'string' && reason.length > 0 ? reason : 'unknown';
    return `⛔ admin mutation failed · ${reasonLabel}`;
  }
  if (eventType === 'federated_operation_opened') {
    // F4.1 §3.1 — admin opened a SigningCouncil request. Detail carries
    // the operation type, opener, threshold, payload digest.
    const op = detail['operation'];
    const opener = detail['openedBy'];
    const threshold = detail['threshold'];
    const opLabel = typeof op === 'string' && op.length > 0 ? op : 'unknown_operation';
    const openerLabel = typeof opener === 'string' && opener.length > 0 ? opener : 'unknown';
    const tNum = typeof threshold === 'number' ? threshold : 2;
    return `🔓 federation request opened · ${opLabel} · opener: ${openerLabel} · needs ${tNum} sigs`;
  }
  if (eventType === 'federated_operation_signature_added') {
    // F4.1 §3.2 — another admin signed a pending request. Detail
    // includes which admin signed and progress toward threshold.
    const op = detail['operation'];
    const principal = detail['principalId'];
    const signatures = detail['signaturesNow'];
    const threshold = detail['threshold'];
    const opLabel = typeof op === 'string' && op.length > 0 ? op : 'unknown_operation';
    const principalLabel =
      typeof principal === 'string' && principal.length > 0 ? principal : 'unknown';
    const sigCount = typeof signatures === 'number' ? signatures : 0;
    const threshNum = typeof threshold === 'number' ? threshold : 2;
    return `✍ federation signature added · ${opLabel} · ${principalLabel} (${sigCount}/${threshNum})`;
  }
  if (eventType === 'federated_operation_executed') {
    // F4.1 §3.3 — threshold met, dispatcher succeeded. Detail carries
    // the full signer chain and payload digest.
    const op = detail['operation'];
    const signers = detail['signers'];
    const opLabel = typeof op === 'string' && op.length > 0 ? op : 'unknown_operation';
    const signerCount = Array.isArray(signers) ? signers.length : 0;
    return `✅ federation executed · ${opLabel} · signers: ${signerCount}`;
  }
  if (eventType === 'federated_operation_dispatch_failed') {
    // F4.1 §3.3 — threshold met but dispatcher threw. Detail carries
    // the reason; the target was NOT mutated.
    const op = detail['operation'];
    const reason = detail['reason'];
    const opLabel = typeof op === 'string' && op.length > 0 ? op : 'unknown_operation';
    const reasonLabel = typeof reason === 'string' && reason.length > 0 ? reason : 'unknown';
    return `⛔ federation dispatch failed · ${opLabel} · ${reasonLabel}`;
  }
  if (eventType === 'federated_operation_expired') {
    // F4.1 §3.4 — request aged past expiresAt without threshold being
    // met. No dispatch occurred.
    const op = detail['operation'];
    const opLabel = typeof op === 'string' && op.length > 0 ? op : 'unknown_operation';
    return `⌛ federation expired · ${opLabel}`;
  }
  if (eventType === 'lexicon_mutation_applied') {
    // F4.8 §3.3 — executor applied the mutation after 2-of-2 signatures.
    // Detail carries the mutation kind + the signer chain + JSONL file/seq.
    const kind = detail['mutationKind'];
    const signers = detail['signers'];
    const kindLabel = typeof kind === 'string' && kind.length > 0 ? kind : 'unknown_mutation';
    const signerCount = Array.isArray(signers) ? signers.length : 0;
    return `📖 lexicon mutation applied · ${kindLabel} · signers: ${signerCount}`;
  }
  if (eventType === 'unmapped_prompt') {
    // F4.8 §2.3 — planner could not match the prompt against any candidate
    // above confidence threshold. Drives the admin review queue per
    // outline §3 E "admins review periodically." Detail carries the prompt
    // digest + arena + top candidates that were under threshold.
    const arena = detail['arena'];
    const principalId = detail['principalId'];
    const arenaLabel = typeof arena === 'string' && arena.length > 0 ? arena : 'default';
    const principalLabel =
      typeof principalId === 'string' && principalId.length > 0 ? principalId : 'unknown';
    return `❓ unmapped prompt · arena: ${arenaLabel} · principal: ${principalLabel}`;
  }
  if (eventType === 'lexicon_signal') {
    // F4.8 §2.3 — user picked a candidate from a top-N callback. Admin
    // queue input ("users keep picking X — propose a lexicon entity for X").
    const arena = detail['arena'];
    const principalId = detail['principalId'];
    const arenaLabel = typeof arena === 'string' && arena.length > 0 ? arena : 'default';
    const principalLabel =
      typeof principalId === 'string' && principalId.length > 0 ? principalId : 'unknown';
    return `💡 lexicon signal · arena: ${arenaLabel} · principal: ${principalLabel}`;
  }
  if (eventType === 'policy_bundle_replaced') {
    // F4.2 §3.2 — SigningCouncil 2-of-2 successfully applied a new
    // policy bundle. Detail carries bundleId / version / ruleCount and
    // the signer chain.
    const bundleId = detail['bundleId'];
    const bundleVersion = detail['bundleVersion'];
    const ruleCount = detail['ruleCount'];
    const signers = detail['signers'];
    const idLabel =
      typeof bundleId === 'string' && bundleId.length > 0 ? shortId(bundleId) : 'unknown';
    const versionLabel =
      typeof bundleVersion === 'string' && bundleVersion.length > 0 ? bundleVersion : '?';
    const rules = typeof ruleCount === 'number' ? ruleCount : 0;
    const signerCount = Array.isArray(signers) ? signers.length : 0;
    return `📜 policy bundle replaced · ${idLabel} (${versionLabel}) · ${rules} rules · signers: ${signerCount}`;
  }
  if (eventType === 'claim_drift_detected') {
    // F4.9 / Hard Law #14 — NXS/NVG gate runner detected that the
    // carried claims envelope no longer matches RBAC's current snapshot.
    // Detail carries the diff (fields list + hashes) — never the claim
    // values themselves (spec §3.3). The summary surfaces gate +
    // disposition + changed field list so operators can see exactly
    // where drift was caught and whether the run was killed.
    const gate = detail['gateName'];
    const fields = detail['fieldsChanged'];
    const disposition = detail['disposition'];
    const dispLabel =
      disposition === 'enforce'
        ? '⛔ DENIED (enforce)'
        : disposition === 'advisory'
          ? '⚠ logged (advisory)'
          : '⚠ logged (observe)';
    const fieldList =
      Array.isArray(fields) && fields.length > 0
        ? fields.filter((v): v is string => typeof v === 'string').join(', ')
        : '<unspecified>';
    const gateLabel = typeof gate === 'string' && gate.length > 0 ? gate : 'gate_unknown';
    return `${dispLabel} · claim drift at ${gateLabel} · fields: ${fieldList}`;
  }
  if (eventType === 'node_failed') {
    const reason = detail['failureReason'];
    if (typeof reason === 'string' && reason.length > 0) {
      // Multi-node planner failure modes — label them so they don't
      // disappear into a generic detail row.
      if (reason.startsWith('secure_handoff_oct_mismatch')) {
        return '⛔ OCT clearance mismatch on secure_agent_handoff slot read';
      }
      if (reason.startsWith('slot_read_missing')) {
        return '⛔ Missing upstream mailbox item for inputSlotReads';
      }
      if (reason.startsWith('tool_turn_cap_exceeded')) {
        return '⛔ Round-trip cap reached — model still requested tools';
      }
      if (reason.startsWith('nxs_dispatch_failed')) {
        return `⛔ NXS gate denial · ${reason.slice('nxs_dispatch_failed: '.length)}`;
      }
      if (reason.startsWith('malformed_provider_response')) {
        return '⛔ Provider returned a follow-up shape the round-trip cannot continue';
      }
      // Generic governance denial — flag the reason inline.
      return `⛔ ${reason}`;
    }
    return null;
  }
  if (eventType === 'partial_result') {
    const sourceType = detail['sourceType'];
    const slotId = detail['slotId'];
    if (typeof sourceType === 'string' && typeof slotId === 'string') {
      // Receipt vs data discrimination: partial_result.detail.resultRef
      // (added in 02df348) carries the file:// URL of the mailbox
      // payload. NXS receipts use the convention <actionId>.receipt.json;
      // connector data payloads land at <actionId>.json. Path-based
      // detection is reliable for the current file-resolver convention;
      // Phase 2 may add a structured `kind` field if non-file://
      // resolvers ever land.
      const resultRef = detail['resultRef'];
      let kindLabel = '';
      if (typeof resultRef === 'string') {
        if (resultRef.endsWith('.receipt.json')) {
          kindLabel = ' · RECEIPT';
        } else if (sourceType === 'nxs_execution_result') {
          // Successful NXS connector data payloads — distinguish from
          // receipt-only writes so operators can read mailbox shape
          // at a glance.
          kindLabel = ' · DATA';
        }
      }
      return `mailbox write · ${sourceType}${kindLabel} → slot '${slotId}'`;
    }
    return null;
  }
  return null;
}

// ── Tab content panes ──────────────────────────────────────────────────────

function RunEventsPane({ events }: { events: readonly AdminLedgerEntry[] }) {
  if (events.length === 0) {
    return <div className="nx-ledger-empty-pane">No run-ledger entries for this run.</div>;
  }
  return (
    <ol className="nx-ledger-events">
      {events.map(e => {
        const summary = buildEventSummary(e.eventType, e.detail ?? {});
        return (
          <li key={e.entryId} className={`nx-ledger-event ${eventClass(e.eventType)}`}>
            <header className="nx-ledger-event-head">
              <Timestamp value={e.timestamp} />{' '}
              <span className="nx-ledger-event-type">{e.eventType}</span>
              {e.actorId !== null ? (
                <>
                  {' '}
                  · <span className="nx-ledger-event-actor">actor</span>{' '}
                  <ShortId value={e.actorId} label="actorId" />
                </>
              ) : null}
            </header>
            {summary !== null ? (
              <div className="nx-ledger-event-summary" role="note">
                {summary}
              </div>
            ) : null}
            {Object.keys(e.detail ?? {}).length > 0 ? (
              <div className="nx-ledger-event-detail">
                {Object.entries(e.detail).map(([k, v]) => (
                  <DetailRow key={k} k={k} v={v} />
                ))}
              </div>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

// ── Why an action was allowed, refused or failed ────────────────────
// The record holds every gate's decision and what the connector answered.
// The viewer showed only the outcome and the hashes, so "why was this
// refused" could not be answered on the screen (friction log F-19).

interface EvidenceGateView {
  gateId: string;
  outcome: string;
  denialCode: string | null;
  reason: string | null;
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

function gateViews(record: AdminEvidenceRecord): EvidenceGateView[] {
  const decisions = record['gateDecisions'];
  if (!Array.isArray(decisions)) return [];
  return decisions.flatMap(decision => {
    if (decision === null || typeof decision !== 'object') return [];
    const d = decision as Record<string, unknown>;
    const gateId = text(d['gateId']);
    const outcome = text(d['outcome']);
    if (gateId === null || outcome === null) return [];
    return [{ gateId, outcome, denialCode: text(d['denialCode']), reason: text(d['reason']) }];
  });
}

function EvidenceDecisions({ record }: { record: AdminEvidenceRecord }) {
  const gates = gateViews(record);
  const execution =
    record['executionResult'] !== null && typeof record['executionResult'] === 'object'
      ? (record['executionResult'] as Record<string, unknown>)
      : null;
  // The connector's raw error message stays in the record; the redacted
  // summary is the field written for display.
  const answered = execution
    ? [text(execution['status']), text(execution['errorType']), text(execution['redactedSummary'])]
        .filter((part): part is string => part !== null)
        .join(' · ')
    : '';
  if (gates.length === 0 && answered === '') return null;
  return (
    <div className="nx-ledger-gates">
      {gates.map(g => (
        <div
          key={g.gateId}
          className={`nx-ledger-gate nx-ledger-gate--${g.outcome}`}
          data-testid="evidence-gate"
        >
          <code>{g.gateId}</code> <strong>{g.outcome}</strong>
          {g.denialCode !== null ? <span> · {g.denialCode}</span> : null}
          {g.reason !== null && g.reason !== g.denialCode ? <span> · {g.reason}</span> : null}
        </div>
      ))}
      {answered !== '' ? (
        <div className="nx-ledger-gate" data-testid="evidence-execution">
          <code>connector</code> {answered}
        </div>
      ) : null}
    </div>
  );
}

export function EvidencePane({
  records,
  truncated,
}: {
  records: readonly AdminEvidenceRecord[];
  truncated: boolean;
}) {
  if (records.length === 0) {
    // Say why evidence is empty, and nothing about how this install is set
    // up: the text here used to state a mode and a wiring that were no
    // longer true of the install it was shown on.
    return (
      <div className="nx-ledger-empty-state" data-testid="evidence-empty">
        <h4>No evidence records for this run.</h4>
        <p>
          An evidence record is written by the <strong>NXS pipeline</strong> (the 7-gate authority
          chain) each time an agent performs a governed action on a target system. A run that only
          called a model performs none, so it has no evidence records; its trail is on the{' '}
          <em>Routing Trail</em> tab.
        </p>
      </div>
    );
  }
  return (
    <>
      {truncated ? (
        <div className="nx-ledger-warning">
          Evidence scan was truncated to the most recent records — older entries may exist but were
          not loaded.
        </div>
      ) : null}
      <ol className="nx-ledger-events">
        {records.map(r => (
          <li key={r.recordId} className="nx-ledger-event nx-ledger-event--info">
            <header className="nx-ledger-event-head">
              <code className="nx-ledger-seq">#{r.ledgerSequence}</code>{' '}
              <span className="nx-ledger-event-type">evidence</span> · outcome{' '}
              <span className="nx-ledger-event-actor">{String(r.finalOutcome)}</span>
            </header>
            <div className="nx-ledger-event-detail">
              <DetailRow k="recordId" v={r.recordId} />
              <DetailRow k="actionId" v={r.actionId} />
              <DetailRow k="policyOutcome" v={r.policyOutcome} />
              <EvidenceDecisions record={r} />
              <DetailRow k="recordHash" v={r.recordHash} />
              <DetailRow k="previousHash" v={r.previousHash} />
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}

function TrailPane({
  entries,
  runStatus,
  runEvents,
}: {
  entries: readonly AdminTrailEntry[];
  runStatus: AdminLedgerRunSummary['status'] | null;
  runEvents: readonly AdminLedgerEntry[];
}) {
  if (entries.length === 0) {
    // The trail is empty for one of three reasons. Differentiate them so the
    // operator understands whether something went wrong or whether the
    // emptiness is expected.
    //
    //  1. The run was rejected before NVG dispatch (planner refused, no
    //     agent selected, etc.) — emptiness is by design.
    //  2. The run was cancelled before reaching dispatch (e.g., a checkback
    //     was denied by the user) — also by design.
    //  3. The run dispatched normally but trail entries are missing —
    //     genuine gap (data loss, e.g. trail file truncated externally).
    //     Surface this honestly; don't pretend everything is fine.
    const rejected = runEvents.some(e => e.eventType === 'planner_infeasible');
    const cancelled = runEvents.some(
      e => e.eventType === 'user_cancelled_run' || e.eventType === 'plan_checkback_resolved'
    );
    const dispatched = runEvents.some(e => e.eventType === 'node_dispatched');

    if (rejected) {
      return (
        <div className="nx-ledger-empty-state">
          <h4>No NVG routing trail entries for this run.</h4>
          <p>
            The planner rejected this run before it reached NVG, so no routing decisions were made.
            Check the <em>Run Events</em> tab for the <code>planner_infeasible</code> event detail.
          </p>
        </div>
      );
    }
    if (runStatus === 'cancelled' || (cancelled && !dispatched)) {
      return (
        <div className="nx-ledger-empty-state">
          <h4>No NVG routing trail entries for this run.</h4>
          <p>
            This run was cancelled before any NVG dispatch happened (typically a denied pre-flight
            checkback). Routing decisions are only recorded for runs that actually invoke a model.
          </p>
        </div>
      );
    }
    if (dispatched) {
      return (
        <div className="nx-ledger-empty-state">
          <h4>No NVG routing trail entries for this run.</h4>
          <p>
            Run Ledger shows this run dispatched a node, but no routing trail entries are on disk.
            Trail data may have been truncated externally — newer runs should populate normally.
          </p>
        </div>
      );
    }
    return (
      <div className="nx-ledger-empty-state">
        <h4>No NVG routing trail entries for this run.</h4>
        <p>
          NVG records routing decisions when an agent dispatches a model invocation. This run did
          not reach that stage.
        </p>
      </div>
    );
  }
  return (
    <ol className="nx-ledger-events">
      {entries.map(t => (
        <li
          key={t.entryId}
          className={`nx-ledger-event ${
            t.denialCode ? 'nx-ledger-event--error' : 'nx-ledger-event--info'
          }`}
        >
          <header className="nx-ledger-event-head">
            <Timestamp value={t.timestamp} />{' '}
            <span className="nx-ledger-event-type">{t.direction}</span> · class{' '}
            <span className="nx-ledger-event-actor">{t.dataClassification}</span>{' '}
            {t.denialCode ? (
              <>
                · <span className="nx-ledger-redacted">{t.denialCode}</span>
              </>
            ) : null}
          </header>
          <div className="nx-ledger-event-detail">
            <DetailRow k="modelTierSelected" v={t.modelTierSelected} />
            <DetailRow k="modelTierInvoked" v={t.modelTierInvoked} />
            <DetailRow k="endpointId" v={t.endpointId} />
            <DetailRow k="modelName" v={t.modelName} />
            <DetailRow k="latencyMs" v={t.latencyMs} />
            <DetailRow k="fallbackApplied" v={t.fallbackApplied} />
            {t.denialReason ? <DetailRow k="denialReason" v={t.denialReason} /> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

// ── Main panel ─────────────────────────────────────────────────────────────

export function LedgerViewerPanel({ data, elevatedSessionId }: Props) {
  const surface = data ?? OBSERVABILITY_PLACEHOLDER;

  const [runs, setRuns] = useState<readonly AdminLedgerRunSummary[]>([]);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsError, setRunsError] = useState<string | null>(null);

  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('run_events');

  const [events, setEvents] = useState<readonly AdminLedgerEntry[]>([]);
  const [eventsLoading, setEventsLoading] = useState(false);
  const [eventsError, setEventsError] = useState<string | null>(null);

  const [evidence, setEvidence] = useState<readonly AdminEvidenceRecord[]>([]);
  const [evidenceTruncated, setEvidenceTruncated] = useState(false);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);

  const [trail, setTrail] = useState<readonly AdminTrailEntry[]>([]);
  const [trailLoading, setTrailLoading] = useState(false);
  const [trailError, setTrailError] = useState<string | null>(null);

  const [verifyResult, setVerifyResult] = useState<AdminEvidenceVerifyResult | null>(null);
  const [verifyLoading, setVerifyLoading] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);

  // ── Load recent runs ────────────────────────────────────────────────────
  const loadRuns = useCallback(async () => {
    setRunsLoading(true);
    setRunsError(null);
    try {
      const res = await getRecentRuns(elevatedSessionId, 20);
      if (res.ok && res.data) {
        setRuns(res.data.runs);
        // Auto-select the most recent run when none is selected, or when
        // the previously selected run has fallen out of the tail window.
        if (res.data.runs.length > 0) {
          const stillThere = selectedRunId && res.data.runs.some(r => r.runId === selectedRunId);
          if (!stillThere) {
            setSelectedRunId(res.data.runs[0]!.runId);
          }
        } else {
          setSelectedRunId(null);
        }
      } else {
        setRunsError(res.error ?? 'Failed to load runs');
      }
    } catch (err) {
      setRunsError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunsLoading(false);
    }
    // selectedRunId intentionally excluded — we don't want re-runs to thrash
    // when the user clicks a different run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elevatedSessionId]);

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  // ── Load per-run details when selection changes ─────────────────────────
  useEffect(() => {
    if (!selectedRunId) {
      setEvents([]);
      setEvidence([]);
      setTrail([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      setEventsLoading(true);
      setEventsError(null);
      try {
        const res = await getRunEvents(elevatedSessionId, selectedRunId);
        if (cancelled) return;
        if (res.ok && res.data) {
          setEvents(res.data.events);
        } else {
          setEventsError(res.error ?? 'Failed to load events');
          setEvents([]);
        }
      } catch (err) {
        if (!cancelled) {
          setEventsError(err instanceof Error ? err.message : String(err));
          setEvents([]);
        }
      } finally {
        if (!cancelled) setEventsLoading(false);
      }
    })();
    void (async () => {
      setEvidenceLoading(true);
      setEvidenceError(null);
      try {
        const res = await getEvidence(elevatedSessionId, { runId: selectedRunId });
        if (cancelled) return;
        if (res.ok && res.data) {
          setEvidence(res.data.records);
          setEvidenceTruncated(Boolean(res.data.truncated));
        } else {
          setEvidenceError(res.error ?? 'Failed to load evidence');
          setEvidence([]);
        }
      } catch (err) {
        if (!cancelled) {
          setEvidenceError(err instanceof Error ? err.message : String(err));
          setEvidence([]);
        }
      } finally {
        if (!cancelled) setEvidenceLoading(false);
      }
    })();
    void (async () => {
      setTrailLoading(true);
      setTrailError(null);
      try {
        const res = await getRoutingTrail(elevatedSessionId, selectedRunId);
        if (cancelled) return;
        if (res.ok && res.data) {
          setTrail(res.data.entries);
        } else {
          setTrailError(res.error ?? 'Failed to load routing trail');
          setTrail([]);
        }
      } catch (err) {
        if (!cancelled) {
          setTrailError(err instanceof Error ? err.message : String(err));
          setTrail([]);
        }
      } finally {
        if (!cancelled) setTrailLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedRunId, elevatedSessionId]);

  // ── Chain verify ────────────────────────────────────────────────────────
  const handleVerify = useCallback(async () => {
    setVerifyLoading(true);
    setVerifyError(null);
    setVerifyResult(null);
    try {
      const res = await verifyEvidenceChain(elevatedSessionId);
      if (res.ok && res.data) {
        setVerifyResult(res.data);
      } else {
        setVerifyError(res.error ?? 'Chain verification failed');
      }
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : String(err));
    } finally {
      setVerifyLoading(false);
    }
  }, [elevatedSessionId]);

  const selectedSummary = useMemo(
    () => runs.find(r => r.runId === selectedRunId) ?? null,
    [runs, selectedRunId]
  );

  // ── Derive RunDagState from the selected run's events ──
  // Reuses the same reducer the workspace's run-display uses so the
  // workspace user view and the admin observability view stay in sync.
  // The AdminLedgerEntry shape differs from RunEvent only in field
  // name (eventType vs type) — small adapter, no fetches.
  const timeline = useMemo(() => {
    const runEvents: RunEvent[] = events.map(e => ({
      type: e.eventType,
      runId: e.runId,
      detail: e.detail,
      timestamp: e.timestamp,
    }));
    return computeRunTimeline(runEvents);
  }, [events]);
  const dagAvailable = timeline.dag !== null && timeline.dag.isMultiNode;

  return (
    <PanelChrome surface={surface}>
      <div className="nx-ledger-toolbar">
        <button
          type="button"
          className="nx-btn"
          onClick={() => void loadRuns()}
          disabled={runsLoading}
        >
          {runsLoading ? 'Refreshing…' : 'Refresh'}
        </button>
        <button
          type="button"
          className="nx-btn"
          onClick={() => void handleVerify()}
          disabled={verifyLoading}
        >
          {verifyLoading ? 'Verifying chain…' : 'Verify evidence chain'}
        </button>
      </div>

      {runsError ? <div className="nx-ledger-error">{runsError}</div> : null}

      <section className="nx-ledger-section">
        <h3>Recent runs</h3>
        {runs.length === 0 && !runsLoading ? (
          <div className="nx-ledger-empty-pane">
            No runs in the ledger window. Send a prompt from the workspace to populate.
          </div>
        ) : (
          <table className="nx-ledger-runs">
            <thead>
              <tr>
                <th>Run</th>
                <th>Events</th>
                <th>Status</th>
                <th>Last activity</th>
                <th>Last event</th>
              </tr>
            </thead>
            <tbody>
              {runs.map(r => (
                <tr
                  key={r.runId}
                  className={`nx-ledger-run-row ${
                    r.runId === selectedRunId ? 'nx-ledger-run-row--selected' : ''
                  }`}
                  onClick={() => setSelectedRunId(r.runId)}
                >
                  <td>
                    <ShortId value={r.runId} label="runId" />
                  </td>
                  <td>{r.eventCount}</td>
                  <td>
                    <StatusPill status={r.status} />
                  </td>
                  <td title={r.lastTimestamp}>{relativeTime(r.lastTimestamp)}</td>
                  <td>
                    <code>{r.lastEventType}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {selectedRunId && selectedSummary ? (
        <section className="nx-ledger-section">
          <h3>
            Run <ShortId value={selectedRunId} label="runId" />{' '}
            <span className="nx-ledger-section-meta">
              · {selectedSummary.eventCount} events · {selectedSummary.status}
            </span>
          </h3>
          <div className="nx-ledger-tabs">
            <button
              type="button"
              className={`nx-ledger-tab ${tab === 'run_events' ? 'nx-ledger-tab--active' : ''}`}
              onClick={() => setTab('run_events')}
            >
              Run Events ({events.length})
            </button>
            <button
              type="button"
              className={`nx-ledger-tab ${tab === 'evidence' ? 'nx-ledger-tab--active' : ''}`}
              onClick={() => setTab('evidence')}
            >
              Evidence ({evidence.length})
            </button>
            <button
              type="button"
              className={`nx-ledger-tab ${tab === 'routing_trail' ? 'nx-ledger-tab--active' : ''}`}
              onClick={() => setTab('routing_trail')}
            >
              Routing Trail ({trail.length})
            </button>
            {/* DAG tab — only visible for multi-node runs. Phase 1 of
                the multi-node planner adds per-node breakdowns + slot
                flow; this tab lets operators inspect the structure of
                any run, not just their own from the workspace view. */}
            {dagAvailable && (
              <button
                type="button"
                className={`nx-ledger-tab ${tab === 'dag' ? 'nx-ledger-tab--active' : ''}`}
                onClick={() => setTab('dag')}
                title="Multi-node planner DAG breakdown"
              >
                DAG ({timeline.dag!.nodes.length})
              </button>
            )}
          </div>

          {tab === 'run_events' ? (
            eventsLoading ? (
              <div className="nx-ledger-empty-pane">Loading…</div>
            ) : eventsError ? (
              <div className="nx-ledger-error">{eventsError}</div>
            ) : (
              <RunEventsPane events={events} />
            )
          ) : null}

          {tab === 'evidence' ? (
            evidenceLoading ? (
              <div className="nx-ledger-empty-pane">Loading…</div>
            ) : evidenceError ? (
              <div className="nx-ledger-error">{evidenceError}</div>
            ) : (
              <EvidencePane records={evidence} truncated={evidenceTruncated} />
            )
          ) : null}

          {tab === 'routing_trail' ? (
            trailLoading ? (
              <div className="nx-ledger-empty-pane">Loading…</div>
            ) : trailError ? (
              <div className="nx-ledger-error">{trailError}</div>
            ) : (
              <TrailPane
                entries={trail}
                runStatus={selectedSummary?.status ?? null}
                runEvents={events}
              />
            )
          ) : null}

          {tab === 'dag' && dagAvailable ? (
            <RunDagSection dag={timeline.dag!} runStartedAt={timeline.runStartedAt} />
          ) : null}
        </section>
      ) : null}

      <section className="nx-ledger-section">
        <h3>Chain verification</h3>
        {verifyError ? <div className="nx-ledger-error">{verifyError}</div> : null}
        {verifyResult ? (
          <div className={`nx-ledger-verify nx-ledger-verify--${verifyResult.ok ? 'ok' : 'fail'}`}>
            <div>
              <strong>{verifyResult.ok ? 'Chain valid' : 'Chain INVALID'}</strong> ·{' '}
              {verifyResult.recordCount} records · seq {verifyResult.checkedFrom}–
              {verifyResult.checkedTo}
            </div>
            {verifyResult.errors.length > 0 ? (
              <ul className="nx-ledger-verify-errors">
                {verifyResult.errors.map((e, i) => (
                  <li key={i}>
                    <code>seq {e.seq}</code> · {e.type} · {e.denialCode} — {e.detail}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : (
          <div className="nx-ledger-hint">
            Click <em>Verify evidence chain</em> to re-derive hashes and re-validate signatures
            across the full ledger.
          </div>
        )}
      </section>
    </PanelChrome>
  );
}
