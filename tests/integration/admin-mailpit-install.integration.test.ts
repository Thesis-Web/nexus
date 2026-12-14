/**
 * admin-mailpit-install.integration.test.ts
 *
 * End-to-end proof that the Mailpit connector can be installed, probed,
 * exercised, and deleted THROUGH THE ADMIN DASHBOARD HTTP API — exactly
 * the path an admin operator would walk. No direct source editing of
 * connectors.v1.yaml; every state transition goes through the real
 * admin-writer routes.
 *
 * Requires the local Mailpit substrate to be reachable at the
 * configured ports:
 *   - SMTP : 127.0.0.1:${MAILPIT_SMTP_PORT  || 1025}
 *   - API  : http://127.0.0.1:${MAILPIT_HTTP_PORT || 8025}
 *
 * That substrate is provided by the `nexus-lab-test-bed` repo at
 * https://github.com/Thesis-Web/nexus-lab-test-bed (run `pnpm lab:up`
 * there to start it). The test SKIPS if Mailpit is not reachable —
 * it never invents fake state.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import * as net from 'node:net';
import {
  adminHeaders,
  noSecrets,
  startAdminConnectorApp,
  type AdminConnectorApp,
} from './support/admin-connector-app.js';

// ── Mailpit reachability gate (skip test if substrate down) ───────────────
const SMTP_PORT = Number(process.env['MAILPIT_SMTP_PORT'] ?? 1025);
const HTTP_PORT = Number(process.env['MAILPIT_HTTP_PORT'] ?? 8025);

async function probeMailpit(): Promise<boolean> {
  const tcpOk = await new Promise<boolean>(resolve => {
    const sock = net.createConnection({ host: '127.0.0.1', port: SMTP_PORT });
    sock.setTimeout(1500);
    sock.once('connect', () => {
      sock.end();
      resolve(true);
    });
    sock.once('timeout', () => {
      sock.destroy();
      resolve(false);
    });
    sock.once('error', () => resolve(false));
  });
  if (!tcpOk) return false;
  try {
    const resp = await fetch(`http://127.0.0.1:${HTTP_PORT}/api/v1/info`, {
      signal: AbortSignal.timeout(1500),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

describe('admin Mailpit install — end-to-end through admin dashboard HTTP API', () => {
  let app: AdminConnectorApp;
  let mailpitUp = false;

  beforeAll(async () => {
    mailpitUp = await probeMailpit();
    app = await startAdminConnectorApp({ secretSource: noSecrets });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    app.reset();
  });

  const url = (p: string): string => `${app.baseUrl}${p}`;

  const mailpitInstallPayload = (overrides: Record<string, unknown> = {}) => ({
    connectorId: 'mailpit-local',
    connectorType: 'mailpit',
    allowedSystems: ['mailpit-local'],
    dataClass: 'internal',
    enabled: true,
    configuration: {
      systemType: 'mailpit-local',
      displayLabel: 'Mailpit (local lab)',
      smtpHost: '127.0.0.1',
      smtpPort: SMTP_PORT,
      apiBaseUrl: `http://127.0.0.1:${HTTP_PORT}`,
      tlsMode: 'none',
      authMode: 'none',
      allowedSenders: ['admin@nexlabco.test', 'notifications@nexlabco.test'],
      allowedRecipients: ['support@nexlabco.test', 'owner@nexlabco.test'],
      allowedDomains: ['nexlabco.test'],
      queryLimit: 50,
      ...overrides,
    },
  });

  it('install → probe → test-connection → disable → delete (full lifecycle)', async () => {
    if (!mailpitUp) {
      console.log(
        `[skip] Mailpit not reachable at 127.0.0.1:${SMTP_PORT}/127.0.0.1:${HTTP_PORT}. ` +
          'Run pnpm lab:up in the nexus-lab-test-bed repo.'
      );
      return;
    }

    // 1. INSTALL — POST creates a Mailpit connector through the dashboard route.
    const create = await fetch(url('/workspace/admin/setup/connectors'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(mailpitInstallPayload()),
    });
    expect(create.status).toBe(200);
    const createBody = (await create.json()) as { ok: boolean; data?: Record<string, unknown> };
    expect(createBody.ok).toBe(true);
    expect(createBody.data?.['connectorId']).toBe('mailpit-local');
    expect(createBody.data?.['requiresRestart']).toBe(true);

    // 2. PROBE — TCP SMTP + HTTP API /info against real Mailpit.
    const probe = await fetch(url('/workspace/admin/setup/connectors/mailpit-local/probe'), {
      method: 'POST',
      headers: adminHeaders(),
    });
    expect(probe.status).toBe(200);
    const probeBody = (await probe.json()) as {
      ok: boolean;
      data: {
        healthy: boolean;
        detail: { smtp: { reachable: boolean }; api: { reachable: boolean; version?: string } };
      };
    };
    expect(probeBody.ok).toBe(true);
    expect(probeBody.data.healthy).toBe(true);
    expect(probeBody.data.detail.smtp.reachable).toBe(true);
    expect(probeBody.data.detail.api.reachable).toBe(true);
    expect(typeof probeBody.data.detail.api.version).toBe('string');

    // 3. TEST CONNECTION — real SMTP send + Mailpit API roundtrip.
    const test = await fetch(
      url('/workspace/admin/setup/connectors/mailpit-local/test-connection'),
      {
        method: 'POST',
        headers: adminHeaders(),
      }
    );
    expect(test.status).toBe(200);
    const testBody = (await test.json()) as {
      ok: boolean;
      data: {
        ok: boolean;
        runId: string;
        detail: {
          sent: { from: string; to: string; subject: string };
          retrieved: { id: string; from: string; to: string[]; subject: string } | null;
        };
        error?: string;
      };
    };
    expect(testBody.ok).toBe(true);
    expect(testBody.data.ok).toBe(true);
    expect(testBody.data.runId.length).toBeGreaterThan(8);
    expect(testBody.data.detail.retrieved).not.toBeNull();
    expect(testBody.data.detail.retrieved?.from).toBe('admin@nexlabco.test');
    expect(testBody.data.detail.retrieved?.to).toContain('support@nexlabco.test');
    expect(testBody.data.detail.retrieved?.subject).toBe(`ADMIN-PROBE-${testBody.data.runId}`);

    // Verify the probe message is in Mailpit AND carries the explicit admin
    // probe header — so it can never be confused with NXS-dispatched traffic.
    const verifyByHeader = await fetch(
      `http://127.0.0.1:${HTTP_PORT}/api/v1/search?query=${encodeURIComponent(testBody.data.detail.sent.subject)}&limit=1`
    );
    const verifyBody = (await verifyByHeader.json()) as { messages: Array<{ ID: string }> };
    expect(verifyBody.messages.length).toBe(1);
    const headerResp = await fetch(
      `http://127.0.0.1:${HTTP_PORT}/api/v1/message/${verifyBody.messages[0]?.ID}/headers`
    );
    const headers = (await headerResp.json()) as Record<string, string[]>;
    expect(headers['X-Nexus-Admin-Probe']).toEqual(['true']);
    expect(headers['X-Nexus-Probe-Kind']).toEqual(['admin_probe_message']);

    // 4. DISABLE — PUT enabled=false through the dashboard route.
    const disable = await fetch(url('/workspace/admin/setup/connectors/mailpit-local'), {
      method: 'PUT',
      headers: adminHeaders(),
      body: JSON.stringify({ enabled: false }),
    });
    expect(disable.status).toBe(200);
    const disableBody = (await disable.json()) as { ok: boolean };
    expect(disableBody.ok).toBe(true);

    // 5. DELETE — DELETE through the dashboard route.
    const del = await fetch(url('/workspace/admin/setup/connectors/mailpit-local'), {
      method: 'DELETE',
      headers: adminHeaders(),
    });
    expect(del.status).toBe(200);
    const delBody = (await del.json()) as { ok: boolean; data: { removed: boolean } };
    expect(delBody.ok).toBe(true);
    expect(delBody.data.removed).toBe(true);

    // 6. CONFIRM — manifest no longer holds the entry.
    expect(app.connectorEntries().find(e => e['connectorId'] === 'mailpit-local')).toBeUndefined();
  });

  it('probe returns 404 for an unknown connector', async () => {
    const res = await fetch(url('/workspace/admin/setup/connectors/does-not-exist/probe'), {
      method: 'POST',
      headers: adminHeaders(),
    });
    expect(res.status).toBe(404);
  });

  it('test-connection returns 404 for an unknown connector', async () => {
    const res = await fetch(
      url('/workspace/admin/setup/connectors/does-not-exist/test-connection'),
      {
        method: 'POST',
        headers: adminHeaders(),
      }
    );
    expect(res.status).toBe(404);
  });

  it('install refuses a wildcard in an allow-list, with the reason, and writes nothing', async () => {
    if (!mailpitUp) {
      console.log('[skip] Mailpit not reachable');
      return;
    }
    // AMEND-nexus-admin-connector-wiring Law 2: the Mailpit factory's
    // configuration contract refuses a wildcard, so the writer refuses the
    // install — it is never signed into the manifest. (Before the
    // amendment the entry was written and only failed at probe time, with
    // a bare 500.)
    const create = await fetch(url('/workspace/admin/setup/connectors'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(
        mailpitInstallPayload({
          allowedSenders: ['*'],
        })
      ),
    });
    expect(create.status).toBe(400);
    const body = (await create.json()) as {
      error: string;
      details: ReadonlyArray<{ path: string; message: string }>;
    };
    expect(body.error).toBe('Validation failed');
    expect(body.details).toEqual([
      { path: 'configuration.allowedSenders.0', message: 'wildcard (*) not permitted' },
    ]);
    expect(app.connectorEntries()).toEqual([]);
  });

  it('probe and test-connection both require elevated session', async () => {
    if (!mailpitUp) {
      console.log('[skip] Mailpit not reachable');
      return;
    }
    await fetch(url('/workspace/admin/setup/connectors'), {
      method: 'POST',
      headers: adminHeaders(),
      body: JSON.stringify(mailpitInstallPayload()),
    });
    const headersNoElev = { ...adminHeaders() };
    delete headersNoElev['X-Elevated-Session'];
    const probe = await fetch(url('/workspace/admin/setup/connectors/mailpit-local/probe'), {
      method: 'POST',
      headers: headersNoElev,
    });
    expect(probe.status).toBe(403);
    const test = await fetch(
      url('/workspace/admin/setup/connectors/mailpit-local/test-connection'),
      {
        method: 'POST',
        headers: headersNoElev,
      }
    );
    expect(test.status).toBe(403);
  });
});
