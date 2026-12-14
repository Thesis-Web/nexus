# AMEND-nexus-admin-people-access — v0.1.0

**Status:** DRAFT, being implemented on branch `fix/setup-friction-20261214`; pending owner ratification. Owner direction 2026-12-14: "dev admin has to setup all the roles and stuff ... we had an onboarding that I had started and quit ... take the time and do it correct and you will never have to do it again."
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

**Law E — Making an admin makes the admin whole.** Granting `nexus-admin` ensures the principal's server-side signing keypair exists (outline §S), generating it if absent. Revoking the role does not delete the keypair's public half: past signatures stay verifiable.

**Law F — Credentials are issued once and stored hashed.** `POST /workspace/admin/setup/actors/:actorId/credentials` (`credential_issue`) generates an API key server-side, returns it **once**, and stores only its SHA-256 digest with `{ credentialId, actorId, issuedAt, issuedBy }`. `DELETE .../credentials/:credentialId` (`credential_revoke`) takes effect immediately. Lists show metadata only. Keys from files (dev-admin, the ladder) keep working and are listed as `source: 'file'`, not revocable from the dashboard. Only an enabled HUMAN actor may be issued a key. Where the configured identity provider is not the reference adapter, both routes answer 501: that provider issues credentials.

**Law G — The dialog offers what the provider accepts.** The session and elevation endpoints report the provider's supported methods; the elevation dialog offers those, the session's own method first.

**Law H — A session can be ended.** The workspace has a Sign out control; it revokes the elevated session, if any, and discards the token.

## §3. Contracts

`packages/contracts`:

```ts
/** Law D — the governed role set. */
export const ROLE_CATALOG: readonly { role: NonEmpty; label: string; grants: string }[];
export type AdminMutationKind = … | 'actor_roles_update' | 'credential_issue' | 'credential_revoke';

/** Law F — what is stored and listed. The key itself is never stored. */
export interface ActorCredentialRecord {
  readonly credentialId: Uuid;
  readonly actorId: Uuid;
  readonly issuedAt: IsoTimestamp;
  readonly issuedBy: Uuid;          // admin principal
  readonly source: 'issued' | 'file';
}
export interface ActorCredentialStore {
  add(record: ActorCredentialRecord, keyDigest: Sha256Hex): Promise<void>;
  listByActor(actorId: Uuid): Promise<ActorCredentialRecord[]>;
  list(): Promise<ActorCredentialRecord[]>;
  findActorByDigest(keyDigest: Sha256Hex): Promise<Uuid | null>;
  remove(credentialId: Uuid): Promise<boolean>;
}
```

## §4. Runtime

1. **Roles.** `admin-writer.ts`: the roles route (Law D). Guard helper `wouldLeaveNoAdmin(actors, change)` is pure and unit-tested; the actor `PUT` (`enabled: false`) and `DELETE` paths call it.
2. **Admin keypair.** The roles route calls the existing admin-key machinery to ensure the keypair when the admin role is granted (Law E).
3. **Credentials.** `SqliteActorCredentialStore` (table `actor_credentials` in the workspace database, beside the registries). `ApiKeyAuthProvider.validate` checks the in-memory file keys, then the store by digest. Issue and revoke routes (Law F). Key format: `nxk_` + 32 random bytes, base64url.
4. **Catalog.** `GET /workspace/admin/setup/catalog` gains `roleCatalog` and, per actor, `credentials` (metadata) so the page shows who can sign in.
5. **Auth methods.** `/workspace/me` and the elevation challenge report `supportedAuthMethods` (Law G).

## §5. Page — People & Access

A section of the Actors & Agents surface, above the agent table (`people-access-panel.tsx`; logic in `people-access-model.ts`, free of React).

- **List.** One row per person = a principal joined to its HUMAN actor: name, email, OCT, risk tier, systems, roles, "can sign in" (credential count), enabled. A principal with no actor, or a HUMAN actor sharing another person's principal (P3), is shown as such with the action that repairs it.
- **Add person.** Name, email, OCT level, risk tier, systems, capabilities, run types, roles. Saves the principal, then the actor bound to it (Law A, C). If the second write fails the row shows "no sign-in actor" with **Finish setup**.
- **Edit access.** Same fields; writes principal and actor together (Law C).
- **Roles.** Checkboxes from `roleCatalog` (Law D). The last-admin refusal is printed as sent.
- **Sign-in key.** **Issue key** shows the key once, with a copy control and the sentence that it will not be shown again. **Revoke** per issued key, with a second confirmation.
- The Actors & Agents form stops offering HUMAN; people are made here. Its refusals print `details`.

Workspace: **Sign out** in the top bar (Law H). Elevation dialog per Law G.

## §6. Tests (written before the code they cover)

| File | Proves |
|---|---|
| `packages/contracts/src/utils/role-guard.test.ts` | `wouldLeaveNoAdmin`: role removal, disable, delete; alias `admin` counts; disabled admins do not |
| `tests/api/admin-writer-roles.test.ts` | Law D: set roles; unknown role 400; non-HUMAN 400; last admin 409 on roles, disable and delete; ledger event; Law E keypair ensured |
| `packages/identity-ref/src/auth/api-key.test.ts` | file keys still validate; issued key validates by digest; revoked key does not |
| `packages/core/src/identity/sqlite-actor-credential-store.test.ts` | add, list, find by digest, remove; the key is not recoverable from the table |
| `tests/api/admin-writer-credentials.test.ts` | Law F: issue returns the key once and stores only a digest; non-HUMAN and disabled refused; revoke; 501 without a store; nothing in ledger or list contains the key |
| `packages/workspace-ref/src/client/components/admin/panels/people-access-model.test.ts` | join of principals and actors; the repair states; envelope → both payloads (Law C) |
| `packages/workspace-ref/src/client/components/admin/panels/people-access-panel.test.tsx` | add person calls principal then actor; edit writes both; roles; issue shows the key once; revoke confirms |
| `packages/workspace-ref/src/client/components/*.test.tsx` | Sign out clears the session; elevation dialog offers the provider's methods |
| `tests/integration/admin-people-access.integration.test.ts` | Through the routes with real stores: create person → issue key → sign in with it → run identity resolves to that principal → revoke → sign-in refused |

## §7. Out of scope

- Passwords. The reference adapter is API-key; a password store would be a second credential system. Under an enterprise provider the question does not arise.
- Role → capability mapping (OR-DASH-001, pending ratification): roles stay the two the code reads.
- Self-service (a person asking for their own access).
- Per-(OCT, risk) tuples for one person (owner note 2026-05-27): a different envelope shape, needing its own design.
