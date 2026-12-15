# AMEND-nexus-admin-people-access — v0.1.0

**Status:** IMPLEMENTED on branch `fix/setup-friction-20261214` (commits `0b279f3`, `d51b1a4`), walked live in the dashboard 2026-12-14; pending owner ratification. Owner direction 2026-12-14: "dev admin has to setup all the roles and stuff ... we had an onboarding that I had started and quit ... take the time and do it correct and you will never have to do it again." Sections §3 to §6 are written as built; Laws I and J were added during the build, each from a hole found by a test or by the live walk.
**Authored:** 2026-12-14.
**Authors:** James Huson (owner) + Claude (drafter).
**Amends:**
- `AMEND-nexus-admin-dashboard-full-buildout-v0-1-0.md` — adds the People & Access surface. That blueprint has no user, role or credential surface, although its own measure (line 8) is that an admin configures every operational surface "from the admin dashboard ... without dropping to a terminal".
- `nexus-engineering-spec` Hard Law #10 mutation list (`AdminMutationKind`) — adds `actor_roles_update`, `credential_issue`, `credential_revoke`.
- `docs/STATUS-MULTI-NODE-PLANNER.md:165` — "Role mutation is intentionally not wired ... waits on a dedicated guarded writer endpoint". This amendment is that endpoint.

**Backed by (already in the stack, not new law):**
- Blueprint `nexus-blueprint-v1-5-13.md` §7.4 Reference Identity Adapter: "Simple actor and principal store — register actors, **assign roles**, set capability ceilings" and "**API-key** or signed JWT authentication — sufficient to bootstrap a governed deployment".
- Outline `nexus-component-outline-v0-1-0.md` §A IAM/Auth: "Username + password (or equivalent credential) → authenticated principal"; reference impl "ships with a default admin user + API key".
- Outline §S Signing Keys: "Every admin principal gets a server-side keypair ... `keys/admins/<principalId>.keypair.json`".
- Blueprint §7.2: the five claims (principal identity, role assignments, capability ceilings, environment, actor class).

**Preserves verbatim:** Hard Law #10 (every governance-relevant admin mutation is signed and ledgered; ledger unavailable fails closed); HL #15 (delegation is the intersection of principal, agent and target envelopes); OR-DASH-009 (a secret is never displayed after it is set); no wildcard in any allow-list; IAM is plug-and-play — when an enterprise identity provider is plugged in, it issues credentials and Nexus does not.

---

## §1. Trace — what exists and what is missing

Read at `fix/setup-friction-20261214` (base `37cc724`).

| # | Piece | State | Evidence |
|---|---|---|---|
| P1 | Ten RBAC users, janitor → CEO, full principal envelope, matching HUMAN actor, own API key | **Works.** Seeded at start-up | `scripts/seeds/user-ladder-seeds.ts`; `nexus-bootstrap.ts:1555`; keys `keys/users/<role>.apikey`. Signed in as `manager` in a browser 2026-12-14: clean user workspace, two business agents, no admin button |
| P2 | Principal RBAC writer: `POST /workspace/admin/principals`, `GET` (list), `GET /:id`, `PUT /:id`; signed mutations `principal_register`, `principal_update` | **Built, not wired.** No dashboard page calls it | commits `49c96c2` (05-23), `5f53736`; `admin-writer.ts:1762-1880`; `git grep admin/principals packages/workspace-ref/src/client` = nothing |
| P3 | Actor writer and the Actors & Agents panel | Works for agents. For a person it is wrong: the panel sets `principalId` to the **admin's own** principal ("Registered by"), so a HUMAN registered there shares the admin's principal instead of having one | `actor-agent-setup-panel.tsx:78,156-162,741` |
| P4 | Roles | **Storage built, read path built, no write path.** `Actor.roles` is persisted and projected onto `IdentityClaims.roleAssignments`; the admin gate reads it. Neither actor schema accepts `roles` | `registry-identity-provider.ts:56`; `admin-auth.ts:61`; `admin-writer.ts:132-170`; `STATUS-MULTI-NODE-PLANNER.md:165`. Roles in use: `nexus-admin` (alias `admin`), `workspace-user` |
| P5 | Credentials | **Auth built, issuing not built.** `ApiKeyAuthProvider` maps key → actor in memory; keys enter only from files at start-up | `identity-ref/src/auth/api-key.ts`; `nexus-bootstrap.ts:1355`; `user-ladder-seeds.ts:408` |
| P6 | Admin signing keypair | Built for upload and for dev-admin. A second admin has none until one is made, and without it every write that admin attempts fails 412 "admin signing keypair missing" | `signed-admin-mutation.ts` (signer); `keys/admins/`; Toolchain & Keys panel |
| P7 | Elevated re-authentication | The dialog offers "Password" first. The reference adapter accepts `api_key` only | `api-key.ts:26`; friction F-02 |
| P8 | Sign-out | **Missing.** The workspace has no control to end the session; switching user needs the browser's storage cleared | walked 2026-12-14 (friction F-24) |

Conclusion: a person can be given an envelope (P2) and an actor (P3), and a seeded person can sign in (P1). What cannot be done from the dashboard is the chain for a **new** person: own principal → own actor → role → credential. Each link has its storage; three have no write path or no page.

## §2. Laws

**Law A — One flow sets a person up.** In the dashboard an admin creates a person: a principal (the RBAC envelope), a HUMAN actor bound to **that** principal with the same envelope, the roles, and a credential. No step needs a terminal or a seed file.

**Law B — The principal writer is the existing one.** The People page is its first caller. No second principal write path is added.

**Law C — A person's principal and actor do not drift.** For a HUMAN actor the envelope fields (`octLevel`, risk tier, systems, capabilities) are written to both records by one action. The page never offers to edit one without the other.

**Law D — Roles are a governed set, written only through a signed mutation.** `PUT /workspace/admin/setup/actors/:actorId/roles` (`actor_roles_update`) replaces an actor's roles. A role outside the catalog (`nexus-admin`, `workspace-user`) is refused. Only a HUMAN actor may hold a role. **Last-admin guard:** a write that would leave no enabled actor holding the admin role is refused (`last_admin`); the actor delete and disable paths apply the same guard.

**Law E — An admin's signing key is registered only by the signing council (corrected 2026-12-14; owner ruling: "yes requires two admin keys").** `keys/admins/<principalId>.public.json` is the registered-admin set: it verifies every signed admin mutation (HL #10) and it is the signing council's membership. Nothing in People & Access writes or deletes a registration. (1) Granting `nexus-admin` makes the principal's private half (0600, never replaced) and opens a council request `signing_council_change` / `add_admin_key`; a second grant reuses the pending request. Until two distinct registered admins have signed it, the new admin holds the role and can sign nothing: no admin write, and not the request for their own key. With no council configured the role is refused (501). (2) When the second signature lands, the dispatcher registers the key only if the principal still holds the admin role (`holdsAdminRole`). (3) Taking the role away, or removing an admin's access, opens `remove_admin_key` for a registered key; executing it deletes the registration and destroys the private half. A key that was never registered is destroyed at once, with no request. (4) The only code that registers a key without the council is the host bootstrap (`ensureAdminSigningKeypair(..., 'host_bootstrap')`, `scripts/dev/_gen-admin-signing-keypair.ts`): federation amendment F4.1, "the FIRST admin key must already exist on disk". The first version of this law (commit 0b279f3) registered the key on one admin's grant; that was a bypass of the council and is withdrawn.

**Law F — Credentials are issued once and stored hashed.** `POST /workspace/admin/setup/actors/:actorId/credentials` (`credential_issue`) generates an API key server-side, returns it **once**, and stores only its SHA-256 digest with `{ credentialId, actorId, issuedAt, issuedBy }`. `DELETE .../credentials/:credentialId` (`credential_revoke`) takes effect immediately. Lists show metadata only. Keys from files (dev-admin, the ladder) keep working and are listed as `source: 'file'`, not revocable from the dashboard. Only an enabled HUMAN actor may be issued a key. Where the configured identity provider is not the reference adapter, both routes answer 501: that provider issues credentials.

**Law G — The dialog offers what the provider accepts.** `/workspace/me` reports `elevatedAuthMethods`, taken from the credential verifier's `supportedMethods`; the elevation dialog offers only those, and a challenge for any other method is refused (400).

**Law H — A session can be ended.** The workspace has a labelled Sign out control. `POST /workspace/auth/logout` revokes the workspace session and the caller's elevated session on the server and writes `workspace_vault_session_closed`; the client then forgets the token.

**Law I — A disabled actor has no identity.** Both identity providers (`RegistryBackedIdentityProvider`, the reference `IdentityProvider`) resolve a disabled actor to nothing. Disabling a person ends their live session at its next request and refuses their next sign-in and their next run at Gate 01. Before this, `enabled` was stored and read by no one.

**Law J — A record with history is kept.** Sessions and delegations refer to the actor and principal they were made for. Removing an actor or principal that anything refers to is refused with `409 has_history`, in words, and a refused removal changes nothing (no key is revoked). Removing a person's access deletes their HUMAN actor when it has no history and keeps their principal; `DELETE /workspace/admin/principals/:principalId` (`principal_deregister`) removes a principal that no actor is bound to and nothing refers to.

## §3. Contracts (as built)

`packages/contracts`:

- `utils/role-guard.ts`: `ROLE_CATALOG` (`nexus-admin`, `workspace-user`, each with label and grants), `isCatalogRole`, `wouldLeaveNoAdmin(actors, change)` (pure), `RUN_TYPE_KINDS`, `FIREWALL_TRANSIT_CLASSES`.
- `interfaces/actor-credentials.ts`: `ActorCredentialRecord { credentialId, actorId, issuedAt, issuedBy }`; `ActorCredentialStore { add(record, keyDigest), list, listByActor, findActorByDigest, remove, removeByActor }`; `ActorCredentialIssuer { issue(actorId, issuedBy), revoke(actorId, credentialId), revokeAllForActor, list }`. The routes depend on the issuer port, not on the store: an enterprise identity adapter supplies no issuer and the page says keys are managed by the provider.
- `AdminMutationKind` gains `actor_roles_update`, `credential_issue`, `credential_revoke`, `principal_deregister`.
- `PrincipalRegistry.delete?(principalId)` (Law J).
- `ElevatedCredentialVerifier.supportedMethods?`, `ElevatedAuthProvider.supportedMethods?()` and `revokeSession?(id, principalId)` (Laws G, H).

## §4. Runtime (as built)

1. **Roles.** `PUT /workspace/admin/setup/actors/:actorId/roles`; people only; unknown role 400; last-admin guard (409 `last_admin`) on role removal, disable and delete.
2. **Admin keypair.** `ensureAdminSigningKeypair(keyDirectory, principalId, registration)` and `discardUnregisteredAdminKeypair` in `core/crypto/key-manager.ts`; bound in `serve.ts` as `'await_council'` together with `isAdminSigningKeyRegistered` (`loadAdminPublicKey`). `routes/admin-key-council.ts` opens or reuses the council request (`requestAdminKeyRegistration`, `requestAdminKeyRemoval`, `reportAdminKeyRemoval`); the roles route and the actor delete route call it (Law E). `buildSigningCouncilChangeDispatcher` takes `holdsAdminRole` (wired in `serve.ts` to `principalHoldsAdminRole` over the actor registry) and destroys the private half on removal. The People page prints `adminKeyNote` (`people-access-model.ts`): which request, and that two registered admins must sign it.
3. **Credentials.** `SqliteActorCredentialStore`, table `actor_credentials` in `nexus.db` beside the registries, holding a SHA-256 digest only. `ApiKeyAuthProvider.validate` checks the file keys, then the store by digest. `ReferenceCredentialIssuer` mints `nxk_` + 32 random bytes, base64url. Routes `POST …/actors/:actorId/credentials` and `DELETE …/credentials/:credentialId`. Deleting an actor revokes its keys after the delete succeeds.
4. **Catalog.** `GET /workspace/admin/setup/catalog` gains `roleCatalog`, `runTypes`, `transitClasses`, `credentials` (metadata, never a key) and `credentialIssuing`.
5. **Disabled actors** resolve to no identity in both providers (Law I).
6. **History.** `core/identity/record-history.ts` turns the foreign-key refusal into `409 has_history` for actors and principals (Law J).
7. **Sessions.** `/workspace/me` adds `elevatedAuthMethods`; `POST /workspace/auth/logout` (Laws G, H).
8. A person may hold no systems (an admin who only administers); an agent must hold at least one. A person's principal must carry `firewallTransitRights`, or the delegation mint refuses their runs; the page always writes both directions.

## §5. Page — People & Access (as built)

A section of the Actors & Agents surface, above the agent table (`people-access-panel.tsx`; logic in `people-access-model.ts`, free of React).

- **List.** One row per person: name, email, roles, sign-in (key file, issued key count, none), state. States: active, disabled, no access (a principal no actor is bound to), shares a principal (a HUMAN actor on another person's principal). A principal that only agents act under is a service principal and is not listed.
- **Add person.** Name, email, OCT level, risk tier, environment, systems, capabilities, run types, data out / data back classes, roles. Writes the principal, then the actor bound to it, then the roles (Laws A, C, D). If a later write fails the row shows "no access" with **Give access**.
- **Edit access.** Same fields; writes principal and actor together; roles only when changed.
- **Sign-in key.** **Issue sign-in key** shows the key once with "I have stored it"; **Revoke** with a second confirmation.
- **Disable / Enable**, **Remove access** and, for a record with no access, **Remove record**, each destructive one with a second confirmation. Server refusals (`last_admin`, `has_history`, validation `details`) are printed as sent.
- The agents panel lists and creates agents only, and offers the target systems of the configured connectors, not connector ids.

Workspace: **Sign out** in the top bar (Law H). Elevation dialog per Law G.

## §6. Tests (written before the code they cover)

| File | Proves |
|---|---|
| `packages/contracts/src/utils/role-guard.test.ts` (10) | `wouldLeaveNoAdmin` on role removal, disable, delete; disabled admins do not count |
| `packages/core/src/identity/actor-credential-store.test.ts` (7) | add, list, find by digest, remove; the key is not recoverable from the table |
| `packages/core/src/crypto/admin-signing-keypair.test.ts` (5) | keypair made 0600, never replaced, principal id checked |
| `packages/core/src/identity/registry-identity-provider.test.ts` (2), `identity-ref` provider tests | Law I |
| `packages/core/src/identity/registry-history.test.ts` (6) | Law J in both registries |
| `packages/identity-ref/src/auth/api-key.test.ts` (10) | file keys still validate; issued key validates by digest; revoked key does not |
| `tests/api/admin-writer-people-access.test.ts` (34) | Laws C, D, E, F, J through the routes: roles, last admin, keypair, issue once, revoke, ledger events, refused removal revokes nothing, principal removal |
| `packages/workspace-ref/…/people-access-model.test.ts` (14), `people-access-panel.test.tsx` (21), `actor-agent-setup-panel.test.tsx` (5) | the page and the agents panel |
| `elevated-auth-provider.test.ts`, `admin-reauth-gate.test.tsx`, `sign-out-button.test.tsx`, `use-auth.test.tsx` | Laws G, H |
| `tests/e2e/15-people-access.e2e.test.ts` (10, E2E-150 to 159) | against a booted Nexus: new person, own key signs in as themselves, second admin signs their own write, demoted admin signs nothing, last admin kept, revoke, disable ends the session, delete takes the keys, re-auth methods, logout |

One test was not seen red first: the `ensureAdminSigningKeypair` unit test was written in the same step as the function.

## §7. Out of scope

- Passwords. The reference adapter is API-key; a password store would be a second credential system. Under an enterprise provider the question does not arise.
- Role → capability mapping (OR-DASH-001, pending ratification): roles stay the two the code reads.
- Self-service (a person asking for their own access).
- Per-(OCT, risk) tuples for one person (owner note 2026-05-27): a different envelope shape, needing its own design.


## §8. Live proof and open points (2026-12-14)

Walked in a browser through the dashboard only, as dev-admin: added a person with her own principal and actor; issued her key (shown once); signed out with the Sign out button; signed in as her; she saw only the sales agent and her governed run completed (`run_closed: completed`); granted her `nexus-admin`; she signed in, re-authenticated with her own key and made a signed admin write; role removed; key revoked; access removed; removal of her record refused with `has_history` (Law J), so the record stays with no access.

Open, for the owner:

- **Law E defect, CLOSED 2026-12-14 (commits 140872a, 65782da).** As first built, one admin's role grant wrote a key into the registered-admin set, around the council. Corrected as Law E now reads. Live proof in the dashboard, two admins: role taken away → the page names removal request `0f023863…0107`; dev-admin signs (1 / 2); the second admin signs → `executed`, both key files gone, `federated_operation_executed` in the run ledger (shots `lawE-01` … `lawE-04`). Found on that walk and fixed: the Signing Council page barred the admin who opened a request from signing it while the request stood at 0 / 2, so two admins could never finish any council request (lexicon and mode unlock included); the server already accepted the opener's signature (LEX-TWA-02).
- **OPEN, the owner's ruling, nothing changed:** (a) the Signing Keys panel (`POST` / `DELETE /workspace/admin/setup/admin-keys`, dashboard amendment §3.7 and arc4-fixups §1.1) lets ONE elevated admin upload an admin-signing keypair for any principal, which writes that principal's registration, and delete a private half while leaving the registration. Same class as the defect closed above; it is ratified text, so it stands until ruled on. (b) Bootstrap: an install starts with one registered admin and the council needs two, so the second key cannot come from the council. Today the only ways are the panel in (a) or the host step. (c) With exactly two admins, removing one needs that admin's own signature (or a third admin). Their role can still be taken away by one admin, which stops the server signing for them, but the registration stays until two sign. (d) Pending council requests live in memory (`InMemorySigningCouncilRequestStore`): a restart loses them (seen live; the role change had to be repeated to reopen the request).
- **Role → capability mapping** (OR-DASH-001) is still unratified: roles stay the two the code reads.
- The ten ladder users still sign in from key files; nothing here changes them.
