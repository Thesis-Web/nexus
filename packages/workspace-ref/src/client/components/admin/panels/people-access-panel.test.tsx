// @vitest-environment jsdom
//
// AMEND-nexus-admin-people-access-v0-1-0 §5 — PeopleAccessPanel.
// An admin gives a new person access (own principal, own actor, role,
// sign-in key) and takes it away, from this page alone.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { PeopleAccessPanel } from './people-access-panel.js';
import type { AdminCatalog } from '../../../admin-catalog-api.js';

const api = vi.hoisted(() => ({
  addPrincipal: vi.fn(),
  updatePrincipal: vi.fn(),
  addActor: vi.fn(),
  updateActor: vi.fn(),
  deleteActor: vi.fn(),
  setActorRoles: vi.fn(),
  issueActorCredential: vi.fn(),
  revokeActorCredential: vi.fn(),
  removePrincipal: vi.fn(),
}));
vi.mock('../../../admin-writer-api.js', () => api);

const ISSUED_KEY = 'nxk_the-key-that-is-shown-exactly-once';

const ADMIN_P = {
  principalId: 'p-admin',
  displayName: 'Default Admin',
  email: 'admin@example.test',
  registeredAt: '2026-01-01T00:00:00.000Z',
  maxDelegableRiskTier: 'critical',
  allowedSystems: ['sales-finance', 'warehouse'],
  permittedCapabilities: ['search:data'],
  permittedRunTypes: ['chat', 'sectioned'],
  firewallTransitRights: { outbound: ['public'], inbound: ['public'] },
  octLevel: 'OCT-SECURE',
};
const ADMIN_A = {
  actorId: 'a-admin',
  actorClass: 'HUMAN',
  principalId: 'p-admin',
  displayName: 'Default Admin',
  environment: 'reference',
  octLevel: 'OCT-SECURE',
  riskCeiling: 'critical',
  allowedSystems: ['sales-finance', 'warehouse'],
  allowedCapabilities: ['search:data'],
  enabled: true,
  registeredAt: '2026-01-01T00:00:00.000Z',
  roles: ['nexus-admin'],
};
const MANAGER_P = {
  principalId: 'p-mgr',
  displayName: 'Manager User',
  email: 'manager@example.test',
  registeredAt: '2026-02-01T00:00:00.000Z',
  maxDelegableRiskTier: 'high',
  allowedSystems: ['sales-finance', 'gmail'],
  permittedCapabilities: ['search:data', 'query:data'],
  permittedRunTypes: ['chat'],
  firewallTransitRights: { outbound: ['public', 'internal'], inbound: ['public'] },
  octLevel: 'OCT-CONFIDENTIAL',
};
const MANAGER_A = {
  actorId: 'a-mgr',
  actorClass: 'HUMAN',
  principalId: 'p-mgr',
  displayName: 'Manager User',
  environment: 'reference',
  octLevel: 'OCT-CONFIDENTIAL',
  riskCeiling: 'high',
  allowedSystems: ['sales-finance'],
  allowedCapabilities: ['search:data', 'query:data'],
  enabled: true,
  registeredAt: '2026-02-01T00:00:00.000Z',
  roles: ['workspace-user'],
};
const FORMER_P = {
  ...MANAGER_P,
  principalId: 'p-former',
  displayName: 'Former Person',
  email: 'former@example.test',
};
const AGENT_A = {
  ...ADMIN_A,
  actorId: 'g-sales',
  actorClass: 'SUPERVISED_AGENT',
  displayName: 'nexus-sales-agent',
  roles: [],
};

function catalog(over: Partial<AdminCatalog> = {}): AdminCatalog {
  return {
    octLevels: [{ id: 'OCT-SECURE' }, { id: 'OCT-CONFIDENTIAL' }, { id: 'OCT-OPEN' }],
    riskTiers: [
      { id: 'high', label: 'high', order: 2 },
      { id: 'low', label: 'low', order: 0 },
      { id: 'medium', label: 'medium', order: 1 },
    ],
    capabilityIds: ['search:data', 'query:data', 'compose:email'],
    allConnectors: [
      { connectorId: 'postgres-sales-finance', allowedSystems: ['sales-finance'] },
      { connectorId: 'postgres-warehouse', allowedSystems: ['warehouse'] },
    ],
    allActors: [ADMIN_A, MANAGER_A, AGENT_A],
    principals: [ADMIN_P, MANAGER_P, FORMER_P],
    roleCatalog: [
      { role: 'nexus-admin', label: 'Nexus admin', grants: 'May open the admin dashboard.' },
      { role: 'workspace-user', label: 'Workspace user', grants: 'May sign in to the workspace.' },
    ],
    runTypes: ['chat', 'sectioned', 'secure_rails', 'autonomous'],
    transitClasses: ['public', 'internal', 'confidential', 'secret'],
    credentials: [
      { actorId: 'a-admin', source: 'file', credentialId: null, issuedAt: null, issuedBy: null },
      {
        actorId: 'a-mgr',
        source: 'issued',
        credentialId: 'cred-1',
        issuedAt: '2026-12-14T21:05:00.000Z',
        issuedBy: 'p-admin',
      },
    ],
    credentialIssuing: true,
    ...over,
  } as unknown as AdminCatalog;
}

function renderPanel(options: { elevated?: boolean; catalog?: AdminCatalog } = {}): {
  reload: ReturnType<typeof vi.fn>;
} {
  const reload = vi.fn();
  render(
    <PeopleAccessPanel
      catalog={options.catalog ?? catalog()}
      adminPrincipalId="p-admin"
      onCatalogReload={reload}
      {...(options.elevated !== false ? { elevatedSessionId: 'elev-1' } : {})}
    />
  );
  return { reload };
}

const row = (key: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-row-id="${key}"]`)!;
const selectPerson = (key: string): void => {
  fireEvent.click(row(key));
};
const detail = (): HTMLElement => screen.getByTestId('person-detail');
const form = (): HTMLElement => screen.getByTestId('person-form');
const type = (label: string, value: string): void => {
  fireEvent.change(within(form()).getByLabelText(label), { target: { value } });
};
const tick = (group: string, option: string): void => {
  const fieldset = within(form()).getByRole('group', { name: new RegExp(`^${group}`) });
  fireEvent.click(within(fieldset).getByLabelText(option));
};

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockResolvedValue({ ok: true, data: {} });
  api.issueActorCredential.mockResolvedValue({
    ok: true,
    data: {
      actorId: 'a-mgr',
      credentialId: 'cred-2',
      issuedAt: '2026-12-14T22:00:00.000Z',
      issuedBy: 'p-admin',
      apiKey: ISSUED_KEY,
    },
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PeopleAccessPanel — the list', () => {
  it('lists people, one row each, with roles and whether they can sign in', () => {
    renderPanel();
    expect(within(row('p-admin')).getByText('Default Admin')).toBeTruthy();
    expect(within(row('p-admin')).getByText('nexus-admin')).toBeTruthy();
    expect(within(row('p-admin')).getByText('key file')).toBeTruthy();
    expect(within(row('p-mgr')).getByText('1 key')).toBeTruthy();
    expect(within(row('p-former')).getByText('no access')).toBeTruthy();
  });

  it('does not list agents', () => {
    renderPanel();
    expect(screen.queryByText('nexus-sales-agent')).toBeNull();
  });

  it('says which fields of the actor have drifted from the principal', () => {
    renderPanel();
    selectPerson('p-mgr');
    expect(within(detail()).getByText(/differs from this person's access: systems/)).toBeTruthy();
  });

  it('offers no write control without an elevated session', () => {
    renderPanel({ elevated: false });
    selectPerson('p-mgr');
    expect(screen.queryByRole('button', { name: 'Add person' })).toBeNull();
    expect(within(detail()).queryByRole('button', { name: 'Edit access' })).toBeNull();
    expect(within(detail()).queryByRole('button', { name: 'Issue sign-in key' })).toBeNull();
  });
});

describe('PeopleAccessPanel — add a person (Law A)', () => {
  const fillNewPerson = (): void => {
    fireEvent.click(screen.getByRole('button', { name: 'Add person' }));
    type('Name', 'Dana Whitfield');
    type('Email', 'dana@example.test');
    tick('Systems', 'sales-finance');
    tick('Capabilities', 'search:data');
  };

  it('starts from the narrowest access and offers no wildcard', () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add person' }));
    expect((within(form()).getByLabelText('OCT level') as HTMLSelectElement).value).toBe(
      'OCT-OPEN'
    );
    expect((within(form()).getByLabelText('Risk tier') as HTMLSelectElement).value).toBe('low');
    const systems = within(form()).getByRole('group', { name: /^Systems/ });
    expect(within(systems).queryByLabelText('*')).toBeNull();
    expect(within(systems).getByLabelText('warehouse')).toBeTruthy();
  });

  it('writes the principal, then the actor on that principal, then the roles', async () => {
    const { reload } = renderPanel();
    fillNewPerson();
    fireEvent.click(within(form()).getByRole('button', { name: 'Save person' }));
    await waitFor(() => expect(api.setActorRoles).toHaveBeenCalledTimes(1));

    const [, principalPayload] = api.addPrincipal.mock.calls[0]!;
    const [, actorPayload] = api.addActor.mock.calls[0]!;
    expect(principalPayload).toMatchObject({
      displayName: 'Dana Whitfield',
      email: 'dana@example.test',
      maxDelegableRiskTier: 'low',
      allowedSystems: ['sales-finance'],
      permittedCapabilities: ['search:data'],
      firewallTransitRights: { outbound: ['public'], inbound: ['public'] },
      permittedRunTypes: ['chat'],
      octLevel: 'OCT-OPEN',
    });
    expect(actorPayload).toMatchObject({
      actorClass: 'HUMAN',
      principalId: principalPayload.principalId,
      riskCeiling: 'low',
      octLevel: 'OCT-OPEN',
      allowedSystems: ['sales-finance'],
      allowedCapabilities: ['search:data'],
      environment: 'reference',
    });
    expect(principalPayload.principalId).not.toBe('p-admin');
    expect(api.setActorRoles).toHaveBeenCalledWith('elev-1', actorPayload.actorId, [
      'workspace-user',
    ]);
    expect(api.addPrincipal.mock.invocationCallOrder[0]!).toBeLessThan(
      api.addActor.mock.invocationCallOrder[0]!
    );
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });

  it('prints every reason the server refuses, and stops', async () => {
    api.addPrincipal.mockResolvedValue({
      ok: false,
      error: 'Validation failed',
      details: [
        { path: 'email', message: 'String must contain at least 1 character(s)' },
        { path: 'allowedSystems.0', message: 'wildcard is not a system' },
      ],
    });
    renderPanel();
    fillNewPerson();
    fireEvent.click(within(form()).getByRole('button', { name: 'Save person' }));
    await waitFor(() => expect(screen.getByText(/Validation failed/)).toBeTruthy());
    expect(screen.getByText(/email: String must contain/)).toBeTruthy();
    expect(screen.getByText(/allowedSystems.0: wildcard is not a system/)).toBeTruthy();
    expect(api.addActor).not.toHaveBeenCalled();
  });

  it('says what was saved when the second write fails, and reloads so it can be finished', async () => {
    api.addActor.mockResolvedValue({ ok: false, error: 'registry unavailable' });
    const { reload } = renderPanel();
    fillNewPerson();
    fireEvent.click(within(form()).getByRole('button', { name: 'Save person' }));
    await waitFor(() =>
      expect(
        screen.getByText(/The person's record was saved, but their sign-in actor was not/)
      ).toBeTruthy()
    );
    expect(screen.getByText(/registry unavailable/)).toBeTruthy();
    expect(api.setActorRoles).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalled();
  });

  it('gives access to a person who has a record and no sign-in actor', async () => {
    renderPanel();
    selectPerson('p-former');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Give access' }));
    expect((within(form()).getByLabelText('Name') as HTMLInputElement).value).toBe('Former Person');
    fireEvent.click(within(form()).getByRole('button', { name: 'Save person' }));
    await waitFor(() => expect(api.addActor).toHaveBeenCalledTimes(1));
    expect(api.addPrincipal).not.toHaveBeenCalled();
    expect(api.updatePrincipal).toHaveBeenCalledWith('elev-1', 'p-former', expect.any(Object));
    expect(api.addActor.mock.calls[0]![1]).toMatchObject({ principalId: 'p-former' });
  });
});

describe('PeopleAccessPanel — edit access (Law C)', () => {
  it('writes the principal and the actor together', async () => {
    renderPanel();
    selectPerson('p-mgr');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Edit access' }));
    tick('Systems', 'warehouse');
    fireEvent.click(within(form()).getByRole('button', { name: 'Save person' }));
    await waitFor(() => expect(api.updateActor).toHaveBeenCalledTimes(1));
    expect(api.updatePrincipal).toHaveBeenCalledWith(
      'elev-1',
      'p-mgr',
      expect.objectContaining({ allowedSystems: ['sales-finance', 'gmail', 'warehouse'] })
    );
    expect(api.updateActor).toHaveBeenCalledWith(
      'elev-1',
      'a-mgr',
      expect.objectContaining({ allowedSystems: ['sales-finance', 'gmail', 'warehouse'] })
    );
    expect(api.setActorRoles).not.toHaveBeenCalled();
  });

  it('keeps a system the person already has even when no connector serves it', () => {
    renderPanel();
    selectPerson('p-mgr');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Edit access' }));
    const systems = within(form()).getByRole('group', { name: /^Systems/ });
    expect((within(systems).getByLabelText('gmail') as HTMLInputElement).checked).toBe(true);
  });

  it("tells the admin that a new admin's signing key waits on the council", async () => {
    api.setActorRoles.mockResolvedValue({
      ok: true,
      data: {
        actorId: 'a-mgr',
        roles: ['workspace-user', 'nexus-admin'],
        adminSigningKey: {
          created: true,
          fingerprint: 'sha256:abc',
          registered: false,
          councilRequestId: '7d3f0a52-0000-4000-8000-00000000beef',
        },
      },
    });
    renderPanel();
    selectPerson('p-mgr');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Edit access' }));
    tick('Roles', 'Nexus admin');
    fireEvent.click(within(form()).getByRole('button', { name: 'Save person' }));
    await waitFor(() => expect(screen.getByText(/is not registered/)).toBeTruthy());
    expect(screen.getByText(/7d3f0a52…beef/)).toBeTruthy();
  });

  it('writes roles only when they changed, and prints a refusal as sent', async () => {
    api.setActorRoles.mockResolvedValue({
      ok: false,
      error: 'last_admin: this would leave no enabled admin, and nobody could open the dashboard.',
    });
    renderPanel();
    selectPerson('p-admin');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Edit access' }));
    tick('Roles', 'Nexus admin');
    fireEvent.click(within(form()).getByRole('button', { name: 'Save person' }));
    await waitFor(() => expect(api.setActorRoles).toHaveBeenCalledWith('elev-1', 'a-admin', []));
    await waitFor(() => expect(screen.getByText(/last_admin: this would leave/)).toBeTruthy());
  });
});

describe('PeopleAccessPanel — sign-in keys (Law F)', () => {
  it('shows an issued key once, then never again', async () => {
    const { reload } = renderPanel();
    selectPerson('p-mgr');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Issue sign-in key' }));
    await waitFor(() => expect(screen.getByText(ISSUED_KEY)).toBeTruthy());
    expect(api.issueActorCredential).toHaveBeenCalledWith('elev-1', 'a-mgr');
    expect(screen.getByText(/It will not be shown again/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'I have stored it' }));
    expect(screen.queryByText(ISSUED_KEY)).toBeNull();
    expect(reload).toHaveBeenCalled();
  });

  it('revokes an issued key only after a second confirmation', async () => {
    renderPanel();
    selectPerson('p-mgr');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Revoke' }));
    expect(api.revokeActorCredential).not.toHaveBeenCalled();
    fireEvent.click(within(detail()).getByRole('button', { name: 'Confirm revoke' }));
    await waitFor(() =>
      expect(api.revokeActorCredential).toHaveBeenCalledWith('elev-1', 'a-mgr', 'cred-1')
    );
  });

  it('shows a key file as such, with nothing to revoke', () => {
    renderPanel();
    selectPerson('p-admin');
    expect(within(detail()).getByText(/read from a key file at start-up/)).toBeTruthy();
    expect(within(detail()).queryByRole('button', { name: 'Revoke' })).toBeNull();
  });

  it('offers no key where the identity provider issues them', () => {
    renderPanel({ catalog: catalog({ credentialIssuing: false, credentials: [] }) });
    selectPerson('p-mgr');
    expect(within(detail()).queryByRole('button', { name: 'Issue sign-in key' })).toBeNull();
    expect(within(detail()).getByText(/issued by your identity provider/)).toBeTruthy();
  });
});

describe('PeopleAccessPanel — taking access away', () => {
  it('disables and enables a person', async () => {
    renderPanel();
    selectPerson('p-mgr');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Disable' }));
    await waitFor(() =>
      expect(api.updateActor).toHaveBeenCalledWith('elev-1', 'a-mgr', { enabled: false })
    );
  });

  it('removes access only after a second confirmation', async () => {
    renderPanel();
    selectPerson('p-mgr');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Remove access' }));
    expect(api.deleteActor).not.toHaveBeenCalled();
    fireEvent.click(within(detail()).getByRole('button', { name: 'Confirm remove access' }));
    await waitFor(() => expect(api.deleteActor).toHaveBeenCalledWith('elev-1', 'a-mgr'));
    await waitFor(() =>
      expect(
        screen.getByText('Manager User no longer has access. Their record is kept.')
      ).toBeTruthy()
    );
  });

  it('removes a sign-in actor that shares a principal, and says only that', async () => {
    const shared = {
      ...MANAGER_A,
      actorId: 'a-shared',
      principalId: 'p-admin',
      displayName: 'Company Admin',
    };
    renderPanel({ catalog: catalog({ allActors: [ADMIN_A, MANAGER_A, shared] } as never) });
    selectPerson('a-shared');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Remove access' }));
    fireEvent.click(within(detail()).getByRole('button', { name: 'Confirm remove access' }));
    await waitFor(() => expect(api.deleteActor).toHaveBeenCalledWith('elev-1', 'a-shared'));
    await waitFor(() =>
      expect(screen.getByText('The sign-in actor Company Admin is removed.')).toBeTruthy()
    );
  });

  it('removes the record of a person with no access, after a second confirmation', async () => {
    renderPanel();
    selectPerson('p-former');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Remove record' }));
    expect(api.removePrincipal).not.toHaveBeenCalled();
    fireEvent.click(within(detail()).getByRole('button', { name: 'Confirm remove record' }));
    await waitFor(() => expect(api.removePrincipal).toHaveBeenCalledWith('elev-1', 'p-former'));
  });

  it('prints the refusal when a record with history is kept', async () => {
    api.removePrincipal.mockResolvedValue({
      ok: false,
      error: 'has_history: principal p-former is referred to by other records and is kept.',
    });
    renderPanel();
    selectPerson('p-former');
    fireEvent.click(within(detail()).getByRole('button', { name: 'Remove record' }));
    fireEvent.click(within(detail()).getByRole('button', { name: 'Confirm remove record' }));
    await waitFor(() => expect(screen.getByText(/has_history: principal p-former/)).toBeTruthy());
  });
});
