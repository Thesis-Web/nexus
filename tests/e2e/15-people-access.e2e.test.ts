/**
 * E2E category 15 — People & Access.
 * AMEND-nexus-admin-people-access-v0-1-0 §2 Laws A–F, I.
 *
 * Proves, against a booted Nexus with its production composition, the
 * chain an admin walks to give a new person access: own principal → own
 * actor → role → sign-in key; and that each way of taking access away
 * (revoke the key, disable the person, remove the role) takes effect at
 * once. Every write goes through the dashboard's own routes with an
 * elevated admin session; nothing is seeded for the new person.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { bootHarness, type E2EHarness } from './harness.js';

const DEV_ADMIN_ACTOR = '00000000-0000-4000-a000-000000000002';

interface Wire {
  readonly status: number;
  readonly body: {
    ok?: boolean;
    error?: string;
    data?: Record<string, unknown>;
    token?: string;
  };
}

describe('E2E category 15 — People & Access', () => {
  let h: E2EHarness;
  let adminJwt: string;
  let adminElev: string;

  const personPrincipalId = randomUUID();
  const personActorId = randomUUID();
  let firstKey = '';
  let firstCredentialId = '';

  async function http(
    method: string,
    route: string,
    opts: { jwt?: string; elev?: string; body?: unknown } = {}
  ): Promise<Wire> {
    const res = await fetch(h.baseUrl + route, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(opts.jwt ? { Authorization: `Bearer ${opts.jwt}` } : {}),
        ...(opts.elev ? { 'X-Elevated-Session': opts.elev } : {}),
      },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as Wire['body']) : {} };
  }

  const asAdmin = (method: string, route: string, body?: unknown): Promise<Wire> =>
    http(method, route, {
      jwt: adminJwt,
      elev: adminElev,
      ...(body !== undefined ? { body } : {}),
    });

  const signIn = (key: string): Promise<Wire> =>
    http('POST', '/workspace/auth/login', { body: { type: 'api_key', value: key } });

  async function tokenFor(key: string): Promise<string> {
    const res = await signIn(key);
    expect(res.status).toBe(200);
    return String(res.body.token ?? res.body.data?.['token']);
  }

  async function elevate(jwt: string, principalId: string, key: string): Promise<Wire> {
    const challenge = await http('POST', '/workspace/vault/auth', {
      jwt,
      body: { action: 'challenge', principalId, method: 'api_key_reauth' },
    });
    const challengeId = challenge.body.data?.['challengeId'] ?? null;
    return http('POST', '/workspace/vault/auth', {
      jwt,
      body: {
        action: 'verify',
        principalId,
        method: 'api_key_reauth',
        challengeId,
        response: key,
      },
    });
  }

  const issueKey = async (): Promise<{ key: string; credentialId: string }> => {
    const res = await asAdmin(
      'POST',
      `/workspace/admin/setup/actors/${personActorId}/credentials`,
      {}
    );
    expect(res.status).toBe(200);
    return {
      key: String(res.body.data?.['apiKey']),
      credentialId: String(res.body.data?.['credentialId']),
    };
  };

  let secondAdmin: { jwt: string; elev: string };

  beforeAll(async () => {
    h = await bootHarness();
    adminJwt = await h.jwtFor('dev-admin');
    adminElev = await h.elevatedSessionFor('dev-admin', adminJwt);
  }, 180_000);

  afterAll(async () => {
    // The harness shares the repository's keys/ directory: take back the
    // signing keypair this suite caused for its throwaway person.
    if (h && personPrincipalId) {
      const admins = path.join(h.cwd, 'keys', 'admins');
      await fs.rm(path.join(admins, `${personPrincipalId}.keypair.json`), { force: true });
      await fs.rm(path.join(admins, `${personPrincipalId}.public.json`), { force: true });
    }
    await h?.shutdown();
  });

  it('E2E-150 an admin gives a new person their own principal, actor and role', async () => {
    const principal = await asAdmin('POST', '/workspace/admin/principals', {
      principalId: personPrincipalId,
      displayName: 'Dana Whitfield',
      email: 'dana.whitfield@example.test',
      maxDelegableRiskTier: 'medium',
      allowedSystems: ['sales-finance'],
      permittedCapabilities: ['search:data'],
      octLevel: 'OCT-OPEN',
    });
    expect(principal.status, principal.body.error).toBe(200);

    const actor = await asAdmin('POST', '/workspace/admin/setup/actors', {
      actorId: personActorId,
      actorClass: 'HUMAN',
      displayName: 'Dana Whitfield',
      principalId: personPrincipalId,
      environment: 'reference',
      riskCeiling: 'medium',
      octLevel: 'OCT-OPEN',
      allowedSystems: ['sales-finance'],
      allowedCapabilities: ['search:data'],
    });
    expect(actor.status, actor.body.error).toBe(200);

    const roles = await asAdmin('PUT', `/workspace/admin/setup/actors/${personActorId}/roles`, {
      roles: ['workspace-user'],
    });
    expect(roles.status, roles.body.error).toBe(200);
  });

  it('E2E-151 a key issued in the dashboard signs that person in, as themselves', async () => {
    const issued = await issueKey();
    firstKey = issued.key;
    firstCredentialId = issued.credentialId;

    const jwt = await tokenFor(firstKey);
    const me = await http('GET', '/workspace/me', { jwt });
    expect(me.status).toBe(200);
    expect(me.body.data?.['principalId']).toBe(personPrincipalId);

    const adminSurface = await http('GET', '/workspace/admin/setup/catalog', { jwt });
    expect(adminSurface.status).toBe(403);
  });

  it('E2E-152 the catalog shows who can sign in and never shows a key', async () => {
    const catalog = await asAdmin('GET', '/workspace/admin/setup/catalog');
    expect(catalog.status).toBe(200);
    const credentials = catalog.body.data?.['credentials'] as Array<Record<string, unknown>>;
    expect(credentials).toContainEqual(
      expect.objectContaining({
        actorId: personActorId,
        source: 'issued',
        credentialId: firstCredentialId,
      })
    );
    expect(credentials).toContainEqual(
      expect.objectContaining({ actorId: DEV_ADMIN_ACTOR, source: 'file' })
    );
    expect(JSON.stringify(catalog.body)).not.toContain(firstKey);
  });

  it('E2E-153 granting the admin role registers no key: the signing council does', async () => {
    const grant = await asAdmin('PUT', `/workspace/admin/setup/actors/${personActorId}/roles`, {
      roles: ['workspace-user', 'nexus-admin'],
    });
    expect(grant.status, grant.body.error).toBe(200);
    const key = grant.body.data?.['adminSigningKey'] as Record<string, unknown>;
    expect(key).toMatchObject({ created: true, registered: false });
    const requestId = String(key['councilRequestId']);

    // The private half exists; the registration does not.
    const admins = path.join(h.cwd, 'keys', 'admins');
    const keypair = path.join(admins, `${personPrincipalId}.keypair.json`);
    const registration = path.join(admins, `${personPrincipalId}.public.json`);
    expect((await fs.stat(keypair)).mode & 0o777).toBe(0o600);
    await expect(fs.stat(registration)).rejects.toThrow();

    const jwt = await tokenFor(firstKey);
    const elevated = await elevate(jwt, personPrincipalId, firstKey);
    expect(elevated.status, elevated.body.error).toBe(200);
    const elev = String(elevated.body.data?.['elevatedSessionId']);
    secondAdmin = { jwt, elev };

    // The new admin holds the role and an elevated session, and can sign
    // nothing: no write, and not the request for their own key.
    const write = await http('PUT', `/workspace/admin/setup/actors/${personActorId}`, {
      jwt,
      elev,
      body: { displayName: 'Dana Whitfield (admin)' },
    });
    expect(write.status).not.toBe(200);
    const selfSign = await http(
      'POST',
      `/workspace/admin/signing/requests/${requestId}/signatures`,
      { jwt, elev, body: {} }
    );
    expect(selfSign.status).toBe(403);
    expect(selfSign.body.error).toContain('UNKNOWN_ADMIN');

    // The council holds the request. One registered admin signing it is
    // not enough: threshold 2.
    const signed = await asAdmin(
      'POST',
      `/workspace/admin/signing/requests/${requestId}/signatures`,
      {}
    );
    expect(signed.status, signed.body.error).toBe(200);
    expect(signed.body.data).toMatchObject({
      operation: 'signing_council_change',
      status: 'pending',
      payload: { action: 'add_admin_key', principalId: personPrincipalId },
    });
    expect((signed.body.data?.['signatures'] as unknown[]).length).toBe(1);
    await expect(fs.stat(registration)).rejects.toThrow();
  });

  it('E2E-154 the last admin cannot be removed, the second-to-last can', async () => {
    const demote = await asAdmin('PUT', `/workspace/admin/setup/actors/${personActorId}/roles`, {
      roles: ['workspace-user'],
    });
    expect(demote.status, demote.body.error).toBe(200);

    // The role is read on every request: the session and elevated session
    // the former admin still holds sign nothing from this moment.
    const afterDemotion = await http('PUT', `/workspace/admin/setup/actors/${personActorId}`, {
      jwt: secondAdmin.jwt,
      elev: secondAdmin.elev,
      body: { displayName: 'Dana Whitfield (still admin?)' },
    });
    expect(afterDemotion.status).toBe(403);
    expect(afterDemotion.body.error).toContain('Admin role required');

    const lockOut = await asAdmin('PUT', `/workspace/admin/setup/actors/${DEV_ADMIN_ACTOR}/roles`, {
      roles: [],
    });
    expect(lockOut.status).toBe(409);
    expect(lockOut.body.error).toContain('last_admin');

    const stillAdmin = await asAdmin('GET', '/workspace/admin/setup/catalog');
    expect(stillAdmin.status).toBe(200);
  });

  it('E2E-155 a revoked key stops signing in', async () => {
    const revoke = await asAdmin(
      'DELETE',
      `/workspace/admin/setup/actors/${personActorId}/credentials/${firstCredentialId}`
    );
    expect(revoke.status, revoke.body.error).toBe(200);
    expect((await signIn(firstKey)).status).toBe(401);
  });

  it('E2E-156 disabling a person ends their session and their sign-in at once', async () => {
    const { key } = await issueKey();
    const jwt = await tokenFor(key);
    expect((await http('GET', '/workspace/me', { jwt })).status).toBe(200);

    const disable = await asAdmin('PUT', `/workspace/admin/setup/actors/${personActorId}`, {
      enabled: false,
    });
    expect(disable.status, disable.body.error).toBe(200);

    expect((await http('GET', '/workspace/me', { jwt })).status).toBe(403);
    expect((await signIn(key)).status).toBe(403);
    const reissue = await asAdmin(
      'POST',
      `/workspace/admin/setup/actors/${personActorId}/credentials`,
      {}
    );
    expect(reissue.status).toBe(409);
  });

  it('E2E-157 deleting a person removes their keys with them', async () => {
    const enable = await asAdmin('PUT', `/workspace/admin/setup/actors/${personActorId}`, {
      enabled: true,
    });
    expect(enable.status, enable.body.error).toBe(200);
    const { key } = await issueKey();
    expect((await signIn(key)).status).toBe(200);

    const remove = await asAdmin('DELETE', `/workspace/admin/setup/actors/${personActorId}`);
    expect(remove.status, remove.body.error).toBe(200);
    expect((await signIn(key)).status).toBe(401);

    const catalog = await asAdmin('GET', '/workspace/admin/setup/catalog');
    const credentials = catalog.body.data?.['credentials'] as Array<Record<string, unknown>>;
    expect(credentials.some(c => c['actorId'] === personActorId)).toBe(false);
  });

  it('E2E-158 re-authentication offers only what the identity provider can check', async () => {
    const me = await http('GET', '/workspace/me', { jwt: adminJwt });
    expect(me.body.data?.['elevatedAuthMethods']).toEqual(['api_key_reauth']);

    const adminPrincipal = String(me.body.data?.['principalId']);
    const password = await http('POST', '/workspace/vault/auth', {
      jwt: adminJwt,
      body: { action: 'challenge', principalId: adminPrincipal, method: 'password_reauth' },
    });
    expect(password.status).toBe(400);
    expect(password.body.error).toContain("Unsupported method 'password_reauth'");
  });

  it('E2E-159 signing out ends the session and the elevated session on the server', async () => {
    const jwt = await h.jwtFor('dev-admin');
    const elev = await h.elevatedSessionFor('dev-admin', jwt);
    expect((await http('GET', '/workspace/admin/setup/catalog', { jwt, elev })).status).toBe(200);

    const out = await http('POST', '/workspace/auth/logout', { jwt, elev, body: {} });
    expect(out.status).toBe(200);

    // The token is still well-formed and unexpired; the server no longer honours it.
    expect((await http('GET', '/workspace/me', { jwt })).status).toBe(401);

    // The elevated session is dead too: a fresh sign-in cannot reuse it.
    const again = await h.jwtFor('dev-admin');
    expect((await http('GET', '/workspace/admin/setup/catalog', { jwt: again, elev })).status).toBe(
      403
    );
  });
});
