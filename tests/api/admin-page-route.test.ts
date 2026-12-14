// tests/api/admin-page-route.test.ts
//
// Owner ruling SCOPE-A01 (2026-05-06): the admin dashboard has a real
// address, /admin. A browser that loads or reloads that address must get
// the page, not the bearer guard's JSON refusal. The guard on the legacy
// /admin/* API prefix stays exactly as it is.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import {
  registerPageRoutes,
  registerSpaFallback,
} from '../../packages/interfaces/api/src/page-routes.js';

let server: Server;
let baseUrl: string;
let distPath: string;

beforeAll(async () => {
  distPath = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-page-'));
  fs.writeFileSync(path.join(distPath, 'index.html'), '<!doctype html><title>Nexus</title>');

  const app = express();
  // Same order as createApiServer: page routes, then the guarded API, then
  // static files and the fallback.
  registerPageRoutes(app, distPath);
  const guard = (_req: Request, res: Response, _next: NextFunction): void => {
    res.status(401).json({ ok: false, error: 'Unauthorized' });
  };
  app.use('/admin', guard);
  app.post('/admin/templates', (_req, res) => res.json({ ok: true }));
  registerSpaFallback(app, distPath);

  await new Promise<void>(resolve => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  fs.rmSync(distPath, { recursive: true, force: true });
});

describe('the admin page address', () => {
  it('GET /admin serves the page', async () => {
    const res = await fetch(`${baseUrl}/admin`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toContain('<title>Nexus</title>');
  });

  it('GET /admin/ serves the page too', async () => {
    const res = await fetch(`${baseUrl}/admin/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
  });

  it('the legacy /admin/* API stays behind its guard, for every method', async () => {
    const post = await fetch(`${baseUrl}/admin/templates`, { method: 'POST' });
    expect(post.status).toBe(401);
    const get = await fetch(`${baseUrl}/admin/templates`);
    expect(get.status).toBe(401);
    const postRoot = await fetch(`${baseUrl}/admin`, { method: 'POST' });
    expect(postRoot.status).toBe(401);
  });

  it('the workspace page and unknown page addresses still get the page', async () => {
    expect((await fetch(`${baseUrl}/`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/some/page`)).status).toBe(200);
  });

  it('registers nothing when the page has not been built', async () => {
    const bare = express();
    registerPageRoutes(bare, path.join(distPath, 'missing'));
    registerSpaFallback(bare, path.join(distPath, 'missing'));
    const s = await new Promise<Server>(resolve => {
      const started = bare.listen(0, '127.0.0.1', () => resolve(started));
    });
    const res = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/admin`);
    expect(res.status).toBe(404);
    await new Promise<void>(resolve => s.close(() => resolve()));
  });
});
