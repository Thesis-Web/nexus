// packages/interfaces/api/src/page-routes.ts
//
// Serving the workspace page (the built single-page app in
// packages/workspace-ref/dist) from the API server. Blueprint §2.2 order:
// API routes, then static assets, then the page fallback, last.
//
// One address is the exception to "last". Owner ruling SCOPE-A01
// (2026-05-06) gives the admin dashboard a real address, /admin. The
// legacy bearer-token API lives under the same prefix (/admin/templates,
// /admin/prompt-templates, /admin/secure-rails) and its guard is mounted
// on the whole prefix, so a browser that loaded or reloaded /admin got the
// guard's `{"ok":false,"error":"Unauthorized"}` and no page. The page
// address is therefore registered before the guard. It serves only the
// public shell, the same file `/` serves. It grants nothing: every admin
// call the page makes is authorised on its own.

import type { Express, Request, Response } from 'express';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';

/** Addresses the page owns that share a prefix with a guarded API. */
const PAGE_ADDRESSES: readonly string[] = ['/admin'];

const shellOf = (distPath: string): string => path.join(distPath, 'index.html');

/**
 * Register the page's own addresses. Call BEFORE the API routes and their
 * guards. GET only, exact address only: every other method and every
 * sub-path falls through to the guarded API. Does nothing when the page has
 * not been built.
 */
export function registerPageRoutes(app: Express, distPath: string): void {
  if (!fs.existsSync(distPath)) return;
  const shell = shellOf(distPath);
  for (const address of PAGE_ADDRESSES) {
    app.get(address, (_req: Request, res: Response) => {
      res.sendFile(shell);
    });
  }
}

/**
 * Register static assets and the page fallback. Call AFTER every API
 * route. Does nothing when the page has not been built.
 */
export function registerSpaFallback(app: Express, distPath: string): void {
  if (!fs.existsSync(distPath)) return;
  const shell = shellOf(distPath);
  app.use(express.static(distPath));
  // Catches unmatched GET requests for client-side routing.
  app.get('*', (_req: Request, res: Response) => {
    res.sendFile(shell);
  });
}
