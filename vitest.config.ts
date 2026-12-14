import { defineConfig } from 'vitest/config';

import { NEXUS_ALIASES } from './vitest.aliases.js';

export default defineConfig({
  resolve: { alias: NEXUS_ALIASES },
  test: {
    include: [
      'packages/contracts/src/**/*.test.ts',
      'packages/core/src/**/*.test.ts',
      'packages/vanguard/src/**/*.test.ts',
      'packages/identity-ref/src/**/*.test.ts',
      'packages/orch-ref/src/**/*.test.ts',
      'packages/planners/*/src/**/*.test.ts',
      'packages/adapters/*/src/**/*.test.ts',
      // F4.20 — LlmAdapterDeclaration validator lives under runtime-utils
      // (the targeted-system-tool rejection helper that adapter manifests
      // call at registration time + that GOV-02 verifies via CI gate).
      'packages/runtime-utils/src/**/*.test.ts',
      // CLAUDE-CODE-AUDIT-TIGHTEN-PHASE-AB §3 — workspace-ref client
      // tests. Pure reducer/hook tests stay on node env; React
      // component tests opt into jsdom via per-file
      // `// @vitest-environment jsdom` directive.
      'packages/workspace-ref/src/**/*.test.{ts,tsx}',
      // CLAUDE-CODE-ACTION-NORMALIZER-PHASE-C §6 — composition-boundary
      // helpers (e.g. extract-tool-calls) live under scripts/ and need
      // their own tests. Picked up here, not in the package globs.
      'scripts/**/*.test.ts',
      'tests/**/*.test.ts',
      // F4.13 — SignedAdminMutation port impls (server signer + verifier)
      // live in packages/interfaces/api/src/middleware/ and ship with
      // co-located unit tests covering the sign→verify roundtrip plus
      // every distinct verifier failure mode (kind_mismatch,
      // expired_envelope, opener_unknown, invalid_signature,
      // malformed_envelope).
      'packages/interfaces/api/src/**/*.test.ts',
      // Connector packages are laid out flat (packages/connectors/<name>/
      // <name>.connector.ts), not under src/, so the standard src/**/
      // globs above don't catch them. Pick them up explicitly so unit
      // tests for connectors run with the rest of the suite.
      'packages/connectors/*/*.test.ts',
    ],
    exclude: ['**/*.integration.test.ts', '**/*.threat.test.ts'],
    globals: false,
    testTimeout: 30000,
  },
});
