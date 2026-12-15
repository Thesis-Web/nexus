// People & Access model — unit tests
// AMEND-nexus-admin-people-access-v0-1-0 §5, Laws A and C.
import { describe, it, expect } from 'vitest';
import type {
  AdminCatalogActorEntry,
  AdminCatalogCredential,
  AdminCatalogPrincipal,
} from '../../../admin-catalog-api.js';
import {
  actorCreatePayload,
  actorUpdatePayload,
  emptyPersonForm,
  formFromPerson,
  joinPeople,
  principalCreatePayload,
  principalUpdatePayload,
  systemOptionsFromConnectors,
  type PersonForm,
  adminKeyNote,
} from './people-access-model.js';

const principal = (over: Partial<AdminCatalogPrincipal> & { principalId: string }) =>
  ({
    displayName: 'Dana Whitfield',
    email: 'dana@example.test',
    registeredAt: '2026-12-14T21:00:00.000Z',
    maxDelegableRiskTier: 'medium',
    allowedSystems: ['sales-finance'],
    permittedCapabilities: ['search:data'],
    permittedRunTypes: ['chat', 'sectioned'],
    firewallTransitRights: { outbound: ['public'], inbound: ['public', 'internal'] },
    octLevel: 'OCT-OPEN',
    ...over,
  }) as AdminCatalogPrincipal;

const actor = (over: Partial<AdminCatalogActorEntry> & { actorId: string; principalId: string }) =>
  ({
    actorClass: 'HUMAN',
    displayName: 'Dana Whitfield',
    environment: 'reference',
    octLevel: 'OCT-OPEN',
    riskCeiling: 'medium',
    allowedSystems: ['sales-finance'],
    allowedCapabilities: ['search:data'],
    enabled: true,
    registeredAt: '2026-12-14T21:00:00.000Z',
    roles: ['workspace-user'],
    ...over,
  }) as AdminCatalogActorEntry;

const issued = (actorId: string, credentialId: string): AdminCatalogCredential => ({
  actorId,
  source: 'issued',
  credentialId,
  issuedAt: '2026-12-14T21:05:00.000Z',
  issuedBy: 'p-admin',
});

describe('joinPeople', () => {
  it('makes one row from a principal and its own person actor', () => {
    const rows = joinPeople(
      [principal({ principalId: 'p1' })],
      [actor({ actorId: 'a1', principalId: 'p1' })],
      [issued('a1', 'c1')]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      key: 'p1',
      state: 'complete',
      displayName: 'Dana Whitfield',
      email: 'dana@example.test',
      roles: ['workspace-user'],
      enabled: true,
      differences: [],
    });
    expect(rows[0]!.credentials.map(c => c.credentialId)).toEqual(['c1']);
  });

  it('leaves agents out and does not count them as the person', () => {
    const rows = joinPeople(
      [principal({ principalId: 'p1' })],
      [
        actor({ actorId: 'a1', principalId: 'p1' }),
        actor({ actorId: 'g1', principalId: 'p1', actorClass: 'SUPERVISED_AGENT' }),
      ],
      []
    );
    expect(rows.map(r => r.actor?.actorId)).toEqual(['a1']);
  });

  it('shows a principal with no person actor as having no access', () => {
    const rows = joinPeople([principal({ principalId: 'p1' })], [], []);
    expect(rows[0]).toMatchObject({ key: 'p1', state: 'no_actor', actor: null, enabled: false });
  });

  it('does not list a service principal, one that only agents act under, as a person', () => {
    const rows = joinPeople(
      [
        principal({ principalId: 'svc', displayName: 'nexus-sales-agent-svc' }),
        principal({ principalId: 'p1' }),
      ],
      [actor({ actorId: 'g1', principalId: 'svc', actorClass: 'SUPERVISED_AGENT' })],
      []
    );
    expect(rows.map(r => r.key)).toEqual(['p1']);
  });

  it('flags a second person actor on the same principal as sharing it', () => {
    const rows = joinPeople(
      [principal({ principalId: 'p1' })],
      [
        actor({ actorId: 'a1', principalId: 'p1', registeredAt: '2026-01-01T00:00:00.000Z' }),
        actor({
          actorId: 'a2',
          principalId: 'p1',
          displayName: 'Company Admin',
          registeredAt: '2026-12-14T00:00:00.000Z',
        }),
      ],
      []
    );
    // Rows come back ordered by name; the earlier-registered actor is the principal's own.
    expect(rows.map(r => [r.displayName, r.key, r.state])).toEqual([
      ['Company Admin', 'a2', 'shared_principal'],
      ['Dana Whitfield', 'p1', 'complete'],
    ]);
  });

  it('flags a person actor whose principal does not exist', () => {
    const rows = joinPeople([], [actor({ actorId: 'a9', principalId: 'gone' })], []);
    expect(rows[0]).toMatchObject({ key: 'a9', state: 'no_principal', principal: null });
  });

  it('names every field where the actor has drifted from the principal', () => {
    const rows = joinPeople(
      [principal({ principalId: 'p1' })],
      [
        actor({
          actorId: 'a1',
          principalId: 'p1',
          octLevel: 'OCT-SECURE',
          riskCeiling: 'high',
          allowedSystems: ['sales-finance', 'warehouse'],
          allowedCapabilities: [],
        }),
      ],
      []
    );
    expect(rows[0]!.differences).toEqual(['OCT level', 'risk tier', 'systems', 'capabilities']);
  });

  it('does not call a different order a difference', () => {
    const rows = joinPeople(
      [principal({ principalId: 'p1', allowedSystems: ['warehouse', 'sales-finance'] })],
      [actor({ actorId: 'a1', principalId: 'p1', allowedSystems: ['sales-finance', 'warehouse'] })],
      []
    );
    expect(rows[0]!.differences).toEqual([]);
  });

  it('orders rows by name', () => {
    const rows = joinPeople(
      [
        principal({ principalId: 'p2', displayName: 'Zed' }),
        principal({ principalId: 'p1', displayName: 'Amy' }),
      ],
      [],
      []
    );
    expect(rows.map(r => r.displayName)).toEqual(['Amy', 'Zed']);
  });
});

describe('one form, both records (Law C)', () => {
  const form: PersonForm = {
    displayName: ' Dana Whitfield ',
    email: ' dana@example.test ',
    environment: 'reference',
    octLevel: 'OCT-CONFIDENTIAL',
    riskTier: 'high',
    systems: ['sales-finance', 'warehouse'],
    capabilities: ['search:data', 'query:data'],
    runTypes: ['chat'],
    transitOutbound: ['public', 'internal'],
    transitInbound: ['public'],
    roles: ['workspace-user'],
  };

  it('writes the same envelope to the principal and to the actor on create', () => {
    expect(principalCreatePayload(form, 'p1')).toEqual({
      principalId: 'p1',
      displayName: 'Dana Whitfield',
      email: 'dana@example.test',
      maxDelegableRiskTier: 'high',
      allowedSystems: ['sales-finance', 'warehouse'],
      permittedCapabilities: ['search:data', 'query:data'],
      firewallTransitRights: { outbound: ['public', 'internal'], inbound: ['public'] },
      permittedRunTypes: ['chat'],
      octLevel: 'OCT-CONFIDENTIAL',
    });
    expect(actorCreatePayload(form, 'a1', 'p1')).toEqual({
      actorId: 'a1',
      actorClass: 'HUMAN',
      displayName: 'Dana Whitfield',
      principalId: 'p1',
      environment: 'reference',
      riskCeiling: 'high',
      octLevel: 'OCT-CONFIDENTIAL',
      allowedSystems: ['sales-finance', 'warehouse'],
      allowedCapabilities: ['search:data', 'query:data'],
    });
  });

  it('writes the same envelope to both on update, and never the ids or the class', () => {
    expect(principalUpdatePayload(form)).toEqual({
      displayName: 'Dana Whitfield',
      email: 'dana@example.test',
      maxDelegableRiskTier: 'high',
      allowedSystems: ['sales-finance', 'warehouse'],
      permittedCapabilities: ['search:data', 'query:data'],
      firewallTransitRights: { outbound: ['public', 'internal'], inbound: ['public'] },
      permittedRunTypes: ['chat'],
      octLevel: 'OCT-CONFIDENTIAL',
    });
    expect(actorUpdatePayload(form)).toEqual({
      displayName: 'Dana Whitfield',
      environment: 'reference',
      riskCeiling: 'high',
      allowedSystems: ['sales-finance', 'warehouse'],
      allowedCapabilities: ['search:data', 'query:data'],
    });
  });

  it('fills the edit form from the principal, the authority on the envelope', () => {
    const [row] = joinPeople(
      [principal({ principalId: 'p1' })],
      [actor({ actorId: 'a1', principalId: 'p1', allowedSystems: ['drifted'] })],
      []
    );
    expect(formFromPerson(row!, 'fallback-env')).toEqual({
      displayName: 'Dana Whitfield',
      email: 'dana@example.test',
      environment: 'reference',
      octLevel: 'OCT-OPEN',
      riskTier: 'medium',
      systems: ['sales-finance'],
      capabilities: ['search:data'],
      runTypes: ['chat', 'sectioned'],
      transitOutbound: ['public'],
      transitInbound: ['public', 'internal'],
      roles: ['workspace-user'],
    });
  });

  it('starts a new person with the narrowest choices and the user role', () => {
    expect(
      emptyPersonForm({
        environment: 'reference',
        octLevels: ['OCT-SECURE', 'OCT-CONFIDENTIAL', 'OCT-OPEN'],
        riskTiers: ['low', 'medium', 'high'],
        runTypes: ['chat', 'sectioned'],
        transitClasses: ['public', 'internal'],
      })
    ).toEqual({
      displayName: '',
      email: '',
      environment: 'reference',
      octLevel: 'OCT-OPEN',
      riskTier: 'low',
      systems: [],
      capabilities: [],
      runTypes: ['chat'],
      transitOutbound: ['public'],
      transitInbound: ['public'],
      roles: ['workspace-user'],
    });
  });
});

describe('systemOptionsFromConnectors', () => {
  // The wildcard is the thing under test: a saved connector carrying it must
  // not surface it as a system. Named, not written as a literal, so the
  // authority-strictness gate (GOV-WILD-001), which reads literals, does not
  // take this negative fixture for a grant (the gate's own convention for
  // intentional fixtures, scripts/gates/no-wildcard-authority.ts header).
  const WILDCARD_SYSTEM = '*';

  it('offers the systems the saved connectors serve, once each, and no wildcard', () => {
    expect(
      systemOptionsFromConnectors([
        { connectorId: 'postgres-sales', allowedSystems: ['sales-finance'] },
        { connectorId: 'postgres-warehouse', allowedSystems: ['warehouse', 'sales-finance'] },
        { connectorId: 'stub', allowedSystems: [WILDCARD_SYSTEM] },
        { connectorId: 'odd' },
      ])
    ).toEqual(['sales-finance', 'warehouse']);
  });
});

describe('adminKeyNote — what a role change did to the admin signing key (Law E)', () => {
  it('says the key waits on the council, which request, and what that means', () => {
    const note = adminKeyNote({
      created: true,
      fingerprint: 'sha256:abc',
      registered: false,
      councilRequestId: '7d3f0a52-0000-4000-8000-00000000beef',
    });
    expect(note).toContain('is not registered');
    expect(note).toContain('signing council');
    expect(note).toContain('7d3f0a52…beef');
    expect(note).toContain('two registered admins');
    expect(note).toContain('can sign nothing');
  });

  it("says a removed admin's key is still registered until the council removes it", () => {
    const note = adminKeyNote({
      registered: true,
      removalRequestId: '11111111-0000-4000-8000-00000000cafe',
    });
    expect(note).toContain('is still registered');
    expect(note).toContain('11111111…cafe');
    expect(note).toContain('two registered admins');
  });

  it('says so when no removal request could be opened', () => {
    expect(
      adminKeyNote({
        registered: true,
        removalRequestError: 'the signing council is not configured',
      })
    ).toContain('no removal request could be opened: the signing council is not configured');
  });

  it('says nothing when the key is registered and nothing is pending, or nothing was reported', () => {
    expect(
      adminKeyNote({ created: false, fingerprint: 'sha256:abc', registered: true })
    ).toBeNull();
    expect(adminKeyNote(undefined)).toBeNull();
  });
});
