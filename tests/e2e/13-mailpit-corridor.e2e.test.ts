/**
 * tests/e2e/13-mailpit-corridor.e2e.test.ts —
 * NEXUS-FIX-SPEC-POST-CONSOLIDATION-2026-05-23.md §5.6 (Mailpit corridor
 * demo rehearsal).
 *
 * Production-shape end-to-end rehearsal of the Mailpit corridor: admin
 * connects Mailpit through the dashboard writer; a manager-tier user
 * submits a prompt that composes an email; orch plans → NXS dispatches
 * → the mailpit connector relays SMTP → compile returns a receipt;
 * workspace serves the result; an unprivileged user attempting the
 * same prompt is denied at the delegation intersection / NXS gate.
 *
 * RBAC is configured through `/workspace/admin/principals/:principalId`
 * via the same signed admin-mutation envelope path the rest of the
 * admin writers use — this test never touches the seed scripts directly
 * (per spec §5.1).
 *
 * Substrate guard (spec §5.7): every test TCP-probes Mailpit's SMTP
 * (1025) and HTTP (8025) ports before running and early-returns with a
 * "[skip] Mailpit not reachable" console line when either is down. The
 * test bodies use plain `it(...)` blocks with an `if (!substrate) return;`
 * branch — the GOV-E2E-SKIP gate forbids skip/todo helpers and this
 * pattern is what the existing tests/integration/admin-mailpit-install
 * suite uses for the same substrate-down case.
 *
 * Mailpit substrate provisioning: see `tests/integration/admin-mailpit-install`
 * for the canonical pattern. Locally:
 *   docker run -d --name nexus-mailpit -p 1025:1025 -p 8025:8025 axllent/mailpit
 * or use the `nexus-lab-test-bed` repo's `pnpm lab:up`.
 *
 * Owner-Ratified 2026-05-23. HEAD pin at draft time: documented in
 * runs/fix-spec-2026-05-23/BUILD-LOG.md §Phase 5.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect as netConnect } from 'node:net';
import { bootHarness, type E2EHarness } from './harness.js';
import { CAPABILITY_IDS } from '@nexus/contracts';

// Substrate ports — env override so a private Mailpit instance can be probed.
const SMTP_PORT = Number(process.env['MAILPIT_SMTP_PORT'] ?? 1025);
const HTTP_PORT = Number(process.env['MAILPIT_HTTP_PORT'] ?? 8025);
const HOST = '127.0.0.1';

// Principals from scripts/seeds/user-ladder-seeds.ts. Spec §5.4 gives
// mailpit-local to manager, sr_manager and director, and keeps it off the
// intern and the analysts. The corridor runs as sr_manager: the ladder
// (AMEND-nexus-workspace-e2e-smoke-tests-v0-4-0 §2) gives email to
// sr_manager and up, not to the manager.
const MANAGER_PRINCIPAL = '00000000-0000-4000-a000-000000000058';
const SR_MANAGER_PRINCIPAL = '00000000-0000-4000-a000-00000000005a';
const DIRECTOR_PRINCIPAL = '00000000-0000-4000-a000-00000000005c';
const DEV_ADMIN_PRINCIPAL = '00000000-0000-4000-a000-000000000001';

// Spec §5.4 step 4: "Create or update one agent … allowedSystems:
// ['mailpit-local'] … This agent is the mail-capable agent for the Mailpit
// corridor." Its capabilities are the taxonomy's names for §5.4's
// compose:email / read:email (engineering spec §12.4; the Mailpit
// connector's send and read tools declare these two).
const MAIL_AGENT_ACTOR_ID = '00000000-0000-4000-a000-000000000131';
const MAIL_CAPABILITIES = [
  CAPABILITY_IDS.SEND_MESSAGE_EXTERNAL,
  CAPABILITY_IDS.READ_RECORD_BULK,
] as const;

// Mailpit connector id used by the install integration suite — keep aligned.
const MAILPIT_CONNECTOR_ID = 'mailpit-local';

interface SubstrateProbe {
  smtp: boolean;
  http: boolean;
}

async function probePort(host: string, port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise(resolve => {
    const sock = netConnect({ host, port });
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(ok);
    };
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
    sock.once('timeout', () => finish(false));
    sock.setTimeout(timeoutMs);
  });
}

async function probeMailpit(): Promise<SubstrateProbe> {
  const [smtp, http] = await Promise.all([probePort(HOST, SMTP_PORT), probePort(HOST, HTTP_PORT)]);
  return { smtp, http };
}

interface MailpitMessage {
  ID: string;
  From: { Address: string };
  To: ReadonlyArray<{ Address: string }>;
  Subject: string;
  Created: string;
}

async function listMailpitMessages(): Promise<ReadonlyArray<MailpitMessage>> {
  const url = `http://${HOST}:${HTTP_PORT}/api/v1/messages`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Mailpit API list failed: HTTP ${res.status}`);
  const body = (await res.json()) as { messages?: ReadonlyArray<MailpitMessage> };
  return body.messages ?? [];
}

async function purgeMailpit(): Promise<void> {
  const url = `http://${HOST}:${HTTP_PORT}/api/v1/messages`;
  await fetch(url, { method: 'DELETE' });
}

// ── ADMIN HELPERS — same signed-mutation transport admin-writer.ts uses ────

async function adminHeaders(harness: E2EHarness): Promise<Record<string, string>> {
  const jwt = await harness.jwtFor('dev-admin');
  const elev = await harness.elevatedSessionFor('dev-admin', jwt);
  return {
    Authorization: `Bearer ${jwt}`,
    'X-Elevated-Session': elev,
    'Content-Type': 'application/json',
  };
}

async function installMailpitConnectorViaDashboard(harness: E2EHarness): Promise<void> {
  // CONNECTOR_REGISTER mutation; server-side signed per admin-writer pattern
  // (the "Sign as me" path — see middleware/signed-admin-mutation.ts §296).
  const headers = await adminHeaders(harness);
  const payload = {
    connectorId: MAILPIT_CONNECTOR_ID,
    connectorType: 'mailpit',
    allowedSystems: [MAILPIT_CONNECTOR_ID],
    dataClass: 'internal',
    enabled: true,
    configuration: {
      systemType: MAILPIT_CONNECTOR_ID,
      displayLabel: 'Mailpit (local lab)',
      smtpHost: HOST,
      smtpPort: SMTP_PORT,
      apiBaseUrl: `http://${HOST}:${HTTP_PORT}`,
      tlsMode: 'none',
      authMode: 'none',
      allowedSenders: ['admin@nexlabco.test', 'notifications@nexlabco.test'],
      allowedRecipients: ['support@nexlabco.test', 'owner@nexlabco.test'],
      allowedDomains: ['nexlabco.test'],
      queryLimit: 50,
    },
  };
  const res = await fetch(`${harness.baseUrl}/workspace/admin/setup/connectors`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok && res.status !== 409) {
    const body = await res.text();
    throw new Error(`connector register failed: HTTP ${res.status} ${body}`);
  }
}

async function probeMailpitConnectorViaDashboard(harness: E2EHarness): Promise<void> {
  const headers = await adminHeaders(harness);
  const url = `${harness.baseUrl}/workspace/admin/setup/connectors/${MAILPIT_CONNECTOR_ID}/probe`;
  const res = await fetch(url, { method: 'POST', headers, body: '{}' });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`connector probe failed: HTTP ${res.status} ${body}`);
  }
}

/**
 * Spec §5.4 step 2, as the dashboard's People panel saves a person: the
 * person's principal (the delegation envelope) and the person's sign-in
 * actor (the identity claims the run ceiling is read from) get the same
 * system in one action (AMEND-nexus-admin-people-access-v0-1-0 Law C,
 * people-access-panel.tsx savePerson). Writing only the principal left the
 * person's claims without mailpit-local, so the orchestrator rightly
 * refused to plan onto it. Through the dashboard writer, never a seed edit.
 */
async function addMailpitSystemToPerson(harness: E2EHarness, principalId: string): Promise<void> {
  const headers = await adminHeaders(harness);

  const getRes = await fetch(`${harness.baseUrl}/workspace/admin/principals/${principalId}`, {
    headers,
  });
  if (!getRes.ok) {
    throw new Error(`principal lookup failed: HTTP ${getRes.status} ${await getRes.text()}`);
  }
  const getBody = (await getRes.json()) as { data?: { allowedSystems?: ReadonlyArray<string> } };
  const principalSystems = getBody.data?.allowedSystems ?? [];
  if (!principalSystems.includes(MAILPIT_CONNECTOR_ID)) {
    const putRes = await fetch(`${harness.baseUrl}/workspace/admin/principals/${principalId}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ allowedSystems: [...principalSystems, MAILPIT_CONNECTOR_ID] }),
    });
    if (!putRes.ok) {
      throw new Error(`principal update failed: HTTP ${putRes.status} ${await putRes.text()}`);
    }
  }

  // The person's own sign-in actor, found as the People panel finds it.
  const catalogRes = await fetch(`${harness.baseUrl}/workspace/admin/setup/catalog`, { headers });
  if (!catalogRes.ok) {
    throw new Error(
      `admin catalog read failed: HTTP ${catalogRes.status} ${await catalogRes.text()}`
    );
  }
  const catalog = (await catalogRes.json()) as {
    data?: {
      allActors?: ReadonlyArray<{
        actorId: string;
        actorClass: string;
        principalId: string;
        allowedSystems: ReadonlyArray<string>;
      }>;
    };
  };
  const people = (catalog.data?.allActors ?? []).filter(
    a =>
      a.principalId === principalId &&
      (a.actorClass === 'HUMAN' || a.actorClass === 'HUMAN_WITH_COPILOT')
  );
  if (people.length !== 1) {
    throw new Error(`principal ${principalId} has ${people.length} person actors, expected 1`);
  }
  const actor = people[0]!;
  if (actor.allowedSystems.includes(MAILPIT_CONNECTOR_ID)) return;
  const actorRes = await fetch(`${harness.baseUrl}/workspace/admin/setup/actors/${actor.actorId}`, {
    method: 'PUT',
    headers,
    body: JSON.stringify({ allowedSystems: [...actor.allowedSystems, MAILPIT_CONNECTOR_ID] }),
  });
  if (!actorRes.ok) {
    throw new Error(`person actor update failed: HTTP ${actorRes.status} ${await actorRes.text()}`);
  }
}

async function registerMailAgentViaDashboard(harness: E2EHarness): Promise<void> {
  // Spec §5.4 step 4, through the dashboard writer (the same signed
  // actor_register path tests/e2e/00 proves), never by a seed edit (§5.1).
  const headers = await adminHeaders(harness);
  const payload = {
    actorId: MAIL_AGENT_ACTOR_ID,
    actorClass: 'SUPERVISED_AGENT',
    displayName: 'mailpit-corridor-mail-agent',
    principalId: DEV_ADMIN_PRINCIPAL,
    environment: 'reference',
    // Sending external mail is a high-risk action (Gate 02: send to an
    // external-facing target). Engineering spec §11.1: OCT-OPEN caps action
    // risk at medium ("public-facing agents"); OCT-CONFIDENTIAL allows high,
    // internal/general data ("analytics, workflow agents"). A mail agent on
    // an internal-data connector is the latter.
    riskCeiling: 'high',
    octLevel: 'OCT-CONFIDENTIAL',
    allowedSystems: [MAILPIT_CONNECTOR_ID],
    allowedCapabilities: [...MAIL_CAPABILITIES],
    owner: 'tests/e2e/13-mailpit-corridor',
    purpose: 'Mail-capable agent for the Mailpit corridor (fix spec 2026-05-23 §5.4 step 4)',
    reviewCadence: 'quarterly',
  };
  const res = await fetch(`${harness.baseUrl}/workspace/admin/setup/actors`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok && res.status !== 409) {
    const body = await res.text();
    throw new Error(`mail agent register failed: HTTP ${res.status} ${body}`);
  }
}

// ── E2E SUITE ───────────────────────────────────────────────────────────────

// An external send is high risk and requires human approval (default
// policy require-approval-high-risk; engineering spec §22.2's worked example
// is this action). The director approves: a separate, senior person from the
// sr_manager who sends. Naming an approver on a channel is done in the
// dashboard's Channels panel (approval-ux AMEND §4), which provisions the
// approver (§3.3, blueprint §19.4).
const APPROVAL_CHANNEL_ID = 'cli';

async function nameChannelApproverViaDashboard(
  harness: E2EHarness,
  approverIds: readonly string[]
): Promise<void> {
  const headers = await adminHeaders(harness);
  const res = await fetch(
    `${harness.baseUrl}/workspace/admin/setup/approval-channels/${APPROVAL_CHANNEL_ID}`,
    { method: 'PUT', headers, body: JSON.stringify({ approverIds }) }
  );
  const body = (await res.json()) as { ok: boolean; error?: string; data?: unknown };
  if (!body.ok) {
    throw new Error(`approval channel approvers: ${res.status} ${body.error ?? 'unknown'}`);
  }
}

/**
 * Waits for Gate 05 to open this run's approval request, then decides it as
 * the approver through the workspace route (workspace spec §7.8). Returns
 * without deciding if the run closes first (the test's assertions then say
 * why).
 */
async function grantWhenAsked(
  harness: E2EHarness,
  runId: string,
  approverJwt: string,
  timeoutMs = 240_000
): Promise<{ approvalId: string } | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const events = await harness.readLedger(runId);
    const asked = events.find(e => e.eventType === 'gate_05_require_approval');
    if (asked) {
      const approvalId = String(asked.detail['approvalId']);
      const res = await fetch(
        `${harness.baseUrl}/workspace/runs/${encodeURIComponent(runId)}/approval`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${approverJwt}` },
          body: JSON.stringify({ approvalId, decision: 'approved' }),
        }
      );
      const body = (await res.json()) as { ok: boolean; error?: string };
      if (!body.ok) throw new Error(`approval grant: ${res.status} ${body.error ?? 'unknown'}`);
      return { approvalId };
    }
    if (events.some(e => e.eventType === 'run_closed')) return null;
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`no approval request for run ${runId} within ${timeoutMs} ms`);
}

describe('E2E Category 13 — Mailpit corridor (admin connect → send → deny → receipt)', () => {
  let harness: E2EHarness;
  let substrate: SubstrateProbe = { smtp: false, http: false };
  let setupError: unknown = null;

  beforeAll(async () => {
    substrate = await probeMailpit();
    harness = await bootHarness();
    // Best-effort substrate prep when present; tests still individually
    // guard, so a partial substrate (e.g. only SMTP up) reports cleanly.
    if (substrate.smtp && substrate.http) {
      try {
        await purgeMailpit();
        await installMailpitConnectorViaDashboard(harness);
        // Spec §5.4: RBAC and the mail agent, through the dashboard writer.
        for (const principalId of [MANAGER_PRINCIPAL, SR_MANAGER_PRINCIPAL, DIRECTOR_PRINCIPAL]) {
          await addMailpitSystemToPerson(harness, principalId);
        }
        await registerMailAgentViaDashboard(harness);
        await nameChannelApproverViaDashboard(harness, [DIRECTOR_PRINCIPAL]);
        // The channel manifest change is requiresRestart (the writer says
        // so); the server reads approval channels at boot.
        await harness.restart();
      } catch (err) {
        // Surfaced by every corridor test below, not swallowed.
        setupError = err;
        console.error('[mailpit-corridor] beforeAll setup error:', err);
      }
    }
  }, 240_000);

  afterAll(async () => {
    if (harness) await harness.shutdown();
  });

  // ── Test 1 — admin install + probe round-trip ─────────────────────────────
  it('E2E-130-mailpit-admin-install: admin → dashboard writer → probe succeeds', async () => {
    if (!substrate.smtp || !substrate.http) {
      console.log(
        `[skip] Mailpit not reachable at ${HOST}:${SMTP_PORT}/${HOST}:${HTTP_PORT}. ` +
          `Bring up mailpit locally (e.g. docker run -p 1025:1025 -p 8025:8025 axllent/mailpit).`
      );
      return;
    }
    // The beforeAll already ran the install; probe verifies the connector
    // can reach the live substrate. The probe route emits `admin_probe`
    // ledger events — the install integration suite (tests/integration/
    // admin-mailpit-install) is the authoritative coverage for that event
    // shape; this test only asserts the corridor end-to-end is wired.
    await expect(probeMailpitConnectorViaDashboard(harness)).resolves.not.toThrow();
  }, 180_000);

  // ── Test 2 — manager-tier user composes + sends an email ──────────────────
  it('E2E-131-mailpit-send-as-manager: manager-tier user → orch → NXS → mailpit SMTP', async () => {
    if (!substrate.smtp || !substrate.http) {
      console.log('[skip] Mailpit not reachable');
      return;
    }
    expect(setupError, 'spec §5.4 setup through the dashboard writer').toBeNull();
    // sr_manager: the manager tier that holds email (ladder §2). No agent is
    // picked (spec §5.6 Test 2 picks none): the orchestrator gives the compose
    // step to an agent that writes and the send step to the mail agent, the
    // only agent on mailpit-local.
    const jwt = await harness.jwtFor('sr_manager');
    const { runId } = await harness.createRun(jwt, {
      workspaceSocketId: 'reference-workspace',
      promptMode: 'free_text',
      prompt:
        'Send a one-paragraph status email to support@nexlabco.test from admin@nexlabco.test summarising today.',
    });
    const granted = grantWhenAsked(harness, runId, await harness.jwtFor('director'));
    const snap = await harness.waitForRunClosed(jwt, runId, { timeoutMs: 240_000 });
    expect(await granted, 'Gate 05 asked and the director granted').not.toBeNull();
    expect(snap.runClosed, 'run closed').toBe(true);
    expect(snap.closeReason, 'mailpit-corridor closes completed').toBe('completed');
    const types = snap.ledgerEvents.map(e => e.eventType);
    expect(types, 'final_response emitted').toContain('final_response');
    const nxsActions = snap.ledgerEvents.filter(e => e.eventType === 'nxs_action');
    const composeActions = nxsActions.filter(
      e =>
        (e.detail as Record<string, unknown>)['capabilityId'] ===
          CAPABILITY_IDS.SEND_MESSAGE_EXTERNAL ||
        (e.detail as Record<string, unknown>)['target'] === MAILPIT_CONNECTOR_ID
    );
    expect(composeActions.length, 'at least one mailpit-targeted nxs_action').toBeGreaterThan(0);
    const executed = composeActions.some(
      e => (e.detail as Record<string, unknown>)['finalOutcome'] === 'executed_successfully'
    );
    expect(executed, 'at least one mail send nxs_action executed_successfully').toBe(true);
  }, 360_000);

  // ── Test 3 — low-clearance user denied at delegation/NXS ──────────────────
  it('E2E-132-mailpit-denied-intern: intern (no mailpit-local) → denial surface', async () => {
    if (!substrate.smtp || !substrate.http) {
      console.log('[skip] Mailpit not reachable');
      return;
    }
    expect(setupError, 'spec §5.4 setup through the dashboard writer').toBeNull();
    // Intern persona MUST NOT have mailpit-local in allowedSystems (spec §5.4).
    // Defensive: even if a prior test polluted the principal, do not add it.
    // Same request as Test 2 (spec §5.6 Test 3): the denial must come from
    // the intern's own permissions.
    const jwt = await harness.jwtFor('intern');
    const { runId } = await harness.createRun(jwt, {
      workspaceSocketId: 'reference-workspace',
      promptMode: 'free_text',
      prompt:
        'Send a one-paragraph status email to support@nexlabco.test from admin@nexlabco.test summarising today.',
    });
    const snap = await harness.waitForRunClosed(jwt, runId, { timeoutMs: 180_000 });
    const types = snap.ledgerEvents.map(e => e.eventType);
    // Honest denial surface: either intersection refused before dispatch,
    // or planner couldn't satisfy the capability, or NXS denied the action.
    // ALL of these are acceptable HL #5 / HL #15 denial paths.
    const denied =
      types.includes('delegation_empty_intersection') ||
      types.includes('planner_infeasible') ||
      snap.ledgerEvents
        .filter(e => e.eventType === 'nxs_action')
        .some(e => {
          const fo = (e.detail as Record<string, unknown>)['finalOutcome'];
          return typeof fo === 'string' && fo !== 'executed_successfully';
        });
    expect(denied, 'intern attempting to send mail MUST surface a denial event').toBe(true);
    // And — critically — no executed compose nxs_action.
    const executedCompose = snap.ledgerEvents
      .filter(e => e.eventType === 'nxs_action')
      .some(e => {
        const d = e.detail as Record<string, unknown>;
        return (
          d['finalOutcome'] === 'executed_successfully' &&
          (d['target'] === MAILPIT_CONNECTOR_ID ||
            d['capabilityId'] === CAPABILITY_IDS.SEND_MESSAGE_EXTERNAL)
        );
      });
    expect(executedCompose, 'intern compose attempt must not execute against Mailpit').toBe(false);
  }, 240_000);

  // ── Test 4 — final_response carries the mail receipt ──────────────────────
  it('E2E-133-mailpit-receipt-rendered: manager run final_response surfaces mail receipt', async () => {
    if (!substrate.smtp || !substrate.http) {
      console.log('[skip] Mailpit not reachable');
      return;
    }
    expect(setupError, 'spec §5.4 setup through the dashboard writer').toBeNull();
    const jwt = await harness.jwtFor('sr_manager');
    const { runId } = await harness.createRun(jwt, {
      workspaceSocketId: 'reference-workspace',
      promptMode: 'free_text',
      prompt:
        'Send a confirmation email to owner@nexlabco.test from notifications@nexlabco.test about the rollout.',
    });
    const granted = grantWhenAsked(harness, runId, await harness.jwtFor('director'));
    const snap = await harness.waitForRunClosed(jwt, runId, { timeoutMs: 240_000 });
    expect(await granted, 'Gate 05 asked and the director granted').not.toBeNull();
    expect(snap.closeReason).toBe('completed');
    expect(snap.artifactBody, 'final_response artifactBody is present').not.toBeNull();
    // Receipt content varies by compile template — assert at least the
    // word "owner@nexlabco.test" landed in the rendered body so we know
    // the workspace served the compile output without losing the recipient.
    expect(snap.artifactBody ?? '').toContain('owner@nexlabco.test');
  }, 360_000);

  // ── Test 5 — Mailpit HTTP API confirms the message arrived ────────────────
  it('E2E-134-mailpit-message-arrived: Mailpit API lists at least one message after the corridor', async () => {
    if (!substrate.smtp || !substrate.http) {
      console.log('[skip] Mailpit not reachable');
      return;
    }
    // Read Mailpit's HTTP API — the corridor's terminal evidence. The
    // beforeAll purged the mailbox; Tests 2 and 4 each fire one send.
    // Assert at least one of those messages has Mailpit-side persistence.
    const messages = await listMailpitMessages();
    expect(messages.length, 'Mailpit has at least one corridor message').toBeGreaterThan(0);
    const recipients = messages.flatMap(m => m.To.map(t => t.Address));
    const seenSupport = recipients.includes('support@nexlabco.test');
    const seenOwner = recipients.includes('owner@nexlabco.test');
    expect(
      seenSupport || seenOwner,
      'at least one expected corridor recipient is present in Mailpit'
    ).toBe(true);
  }, 60_000);
});
