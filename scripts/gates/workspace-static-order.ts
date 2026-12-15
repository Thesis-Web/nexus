/**
 * WS-03 workspace-static-order gate (blueprint §2.2; ci-gate §10 gate 3).
 *
 * Order on the API server: the page's own exact addresses (SCOPE-A01,
 * /admin, before the guard on the legacy /admin/* API), then every API
 * route, then the page's static assets, then the page fallback, last. A
 * static handler or a catch-all registered before an API route would
 * answer in its place.
 *
 * server.ts calls registerPageRoutes → registerAllRoutes →
 * registerSpaFallback; page-routes.ts holds the static handler and the
 * fallback. Returns the violations; empty means the order holds.
 */

/** The text of one exported function, from its signature to its closing brace. */
function functionBody(src: string, name: string): string | null {
  const start = src.indexOf(`export function ${name}(`);
  if (start < 0) return null;
  const open = src.indexOf('{', src.indexOf(')', start));
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) return src.slice(open, i + 1);
    }
  }
  return null;
}

const STATIC = 'express.static(';
const CATCH_ALL = /app\.(get|use|all)\(\s*['"`](\*|\/\*)['"`]/;

export function checkWorkspaceStaticOrder(serverSrc: string, pageRoutesSrc: string): string[] {
  const out: string[] = [];

  // server.ts: call sites, in order. Imports do not count.
  const pageIdx = serverSrc.indexOf('registerPageRoutes(app');
  const apiIdx = serverSrc.indexOf('registerAllRoutes(app');
  const spaIdx = serverSrc.indexOf('registerSpaFallback(app');
  if (apiIdx < 0) out.push('server.ts: registerAllRoutes(app, …) is not called');
  if (spaIdx < 0) out.push('server.ts: registerSpaFallback(app, …) is not called');
  if (pageIdx < 0) out.push('server.ts: registerPageRoutes(app, …) is not called');
  if (apiIdx >= 0 && spaIdx >= 0 && spaIdx < apiIdx) {
    out.push(
      'server.ts: registerSpaFallback (static assets + fallback) is called before the API routes'
    );
  }
  if (apiIdx >= 0 && pageIdx >= 0 && pageIdx > apiIdx) {
    out.push(
      'server.ts: registerPageRoutes is called after the API routes; their guard would answer /admin'
    );
  }
  if (serverSrc.includes(STATIC) || CATCH_ALL.test(serverSrc)) {
    out.push(
      'server.ts: static serving or a catch-all route is registered here; it belongs in registerSpaFallback (page-routes.ts)'
    );
  }

  // page-routes.ts: the static handler, then the fallback, both in registerSpaFallback.
  const spa = functionBody(pageRoutesSrc, 'registerSpaFallback');
  if (spa === null) {
    out.push('page-routes.ts: registerSpaFallback not found');
  } else {
    const s = spa.indexOf(STATIC);
    const m = CATCH_ALL.exec(spa);
    if (s < 0) out.push('page-routes.ts: registerSpaFallback serves no static assets');
    if (m === null) out.push('page-routes.ts: registerSpaFallback has no fallback route');
    if (s >= 0 && m !== null && m.index < s) {
      out.push(
        'page-routes.ts: the fallback before the static assets would answer every asset with the page'
      );
    }
  }

  // The addresses registered before the API: exact page addresses only.
  const early = functionBody(pageRoutesSrc, 'registerPageRoutes');
  if (early === null) {
    out.push('page-routes.ts: registerPageRoutes not found');
  } else if (early.includes(STATIC) || CATCH_ALL.test(early) || early.includes('app.use(')) {
    out.push(
      'page-routes.ts: registerPageRoutes runs before the API and may register exact GET addresses only'
    );
  }
  const list = /const PAGE_ADDRESSES[^=]*=\s*\[([^\]]*)\]/.exec(pageRoutesSrc);
  if (list === null) {
    out.push('page-routes.ts: PAGE_ADDRESSES not found');
  } else {
    const addresses = [...list[1]!.matchAll(/['"`]([^'"`]*)['"`]/g)].map(a => a[1]!);
    for (const a of addresses) {
      if (!/^\/[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(a)) {
        out.push(`page-routes.ts: page address '${a}' is not an exact path`);
      }
    }
  }
  return out;
}
