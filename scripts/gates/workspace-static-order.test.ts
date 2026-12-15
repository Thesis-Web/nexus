/**
 * WS-03 (blueprint §2.2; ci-gate §10 gate 3): API routes first, then the
 * page's static assets, then the page fallback, last. A static handler or
 * the catch-all registered before an API route would answer for it.
 *
 * Since 5117449 the static handler and the fallback live in page-routes.ts,
 * called from server.ts; the page's own exact addresses (SCOPE-A01, /admin)
 * are registered before the API. The gate checks the order across both.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import { checkWorkspaceStaticOrder } from './workspace-static-order.js';

const SERVER = fs.readFileSync('packages/interfaces/api/src/server.ts', 'utf-8');
const PAGES = fs.readFileSync('packages/interfaces/api/src/page-routes.ts', 'utf-8');

describe('checkWorkspaceStaticOrder', () => {
  it('passes the code as it is', () => {
    expect(checkWorkspaceStaticOrder(SERVER, PAGES)).toEqual([]);
  });

  it('refuses the static assets registered before the API routes', () => {
    const swapped = SERVER.replace(
      'registerAllRoutes(app, deps,',
      'registerSpaFallback(app, distPath);\n  registerAllRoutes(app, deps,'
    );
    expect(checkWorkspaceStaticOrder(swapped, PAGES).join('\n')).toMatch(/before the API routes/);
  });

  it('refuses a missing fallback call', () => {
    const gone = SERVER.replace('registerSpaFallback(app, distPath);', '');
    expect(checkWorkspaceStaticOrder(gone, PAGES).join('\n')).toMatch(/registerSpaFallback/);
  });

  it('refuses the page addresses registered after the API (the guard would answer /admin)', () => {
    const late = SERVER.replace('registerPageRoutes(app, distPath);', '').replace(
      'registerSpaFallback(app, distPath);',
      'registerPageRoutes(app, distPath);\n  registerSpaFallback(app, distPath);'
    );
    expect(checkWorkspaceStaticOrder(late, PAGES).join('\n')).toMatch(/registerPageRoutes/);
  });

  it('refuses static serving or a catch-all written straight into server.ts', () => {
    const extra = SERVER.replace(
      'registerAllRoutes(app, deps,',
      "app.use(express.static('x'));\n  registerAllRoutes(app, deps,"
    );
    expect(checkWorkspaceStaticOrder(extra, PAGES).join('\n')).toMatch(/server\.ts/);
    const catchAll = SERVER.replace(
      'registerAllRoutes(app, deps,',
      "app.get('*', () => undefined);\n  registerAllRoutes(app, deps,"
    );
    expect(checkWorkspaceStaticOrder(catchAll, PAGES).join('\n')).toMatch(/server\.ts/);
  });

  it('refuses the fallback before the static assets inside page-routes.ts', () => {
    const body = PAGES.slice(PAGES.indexOf('export function registerSpaFallback'));
    const flipped = body
      .replace('  app.use(express.static(distPath));\n', '')
      .replace(/(\n\s*\}\);\n)(\}\s*)$/, '$1  app.use(express.static(distPath));\n$2');
    const pages = PAGES.replace(body, flipped);
    expect(pages).not.toBe(PAGES);
    expect(checkWorkspaceStaticOrder(SERVER, pages).join('\n')).toMatch(
      /fallback before the static/
    );
  });

  it('refuses static serving or a catch-all in the page addresses registered before the API', () => {
    const early = PAGES.replace(
      'const shell = shellOf(distPath);\n  for (const address of PAGE_ADDRESSES)',
      'const shell = shellOf(distPath);\n  app.use(express.static(distPath));\n  for (const address of PAGE_ADDRESSES)'
    );
    expect(early).not.toBe(PAGES);
    expect(checkWorkspaceStaticOrder(SERVER, early).join('\n')).toMatch(/registerPageRoutes/);
  });

  it('refuses a page address that is not exact', () => {
    const wide = PAGES.replace("['/admin']", "['/admin', '/admin/*']");
    expect(wide).not.toBe(PAGES);
    expect(checkWorkspaceStaticOrder(SERVER, wide).join('\n')).toMatch(/exact/);
  });
});
