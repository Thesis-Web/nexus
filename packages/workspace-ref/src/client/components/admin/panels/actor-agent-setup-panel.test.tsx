// @vitest-environment jsdom
//
// ActorAgentSetupPanel — what changed with People & Access
// (AMEND-nexus-admin-people-access-v0-1-0 §5): people are made on their own
// page, so this panel lists and makes agents only; it offers the systems
// connectors serve, never a wildcard; and it prints a refusal in full.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { ActorAgentSetupPanel } from './actor-agent-setup-panel.js';
import type { AdminCatalog } from '../../../admin-catalog-api.js';

const api = vi.hoisted(() => ({
  addActor: vi.fn(),
  updateActor: vi.fn(),
  deleteActor: vi.fn(),
}));
vi.mock('../../../admin-writer-api.js', () => api);

const person = {
  actorId: 'a-person',
  actorClass: 'HUMAN',
  principalId: 'p-person',
  displayName: 'Dana Whitfield',
  environment: 'reference',
  octLevel: 'OCT-OPEN',
  riskCeiling: 'low',
  allowedSystems: ['sales-finance'],
  allowedCapabilities: [],
  enabled: true,
  registeredAt: '2026-12-14T21:00:00.000Z',
  roles: ['workspace-user'],
};
const agent = {
  ...person,
  actorId: 'g-sales',
  actorClass: 'SUPERVISED_AGENT',
  principalId: 'p-admin',
  displayName: 'nexus-sales-agent',
  allowedSystems: ['sales-finance', 'legacy-crm'],
  roles: [],
  owner: 'ops',
  purpose: 'sales lookups',
  reviewCadence: 'quarterly',
};

const CATALOG = {
  actorClasses: [
    { id: 'HUMAN', label: 'HUMAN' },
    { id: 'HUMAN_WITH_COPILOT', label: 'HUMAN_WITH_COPILOT' },
    { id: 'SUPERVISED_AGENT', label: 'SUPERVISED_AGENT' },
    { id: 'AUTONOMOUS_AGENT', label: 'AUTONOMOUS_AGENT' },
  ],
  octLevels: [{ id: 'OCT-OPEN', label: 'OCT-OPEN' }],
  riskTiers: [{ id: 'low', label: 'low', order: 0 }],
  capabilityIds: ['search:data'],
  allConnectors: [
    { connectorId: 'postgres-sales-finance', allowedSystems: ['sales-finance'] },
    { connectorId: 'postgres-warehouse', allowedSystems: ['warehouse'] },
  ],
  allActors: [person, agent],
  principals: [],
} as unknown as AdminCatalog;

function renderPanel(): void {
  render(
    <ActorAgentSetupPanel
      elevatedSessionId="elev-1"
      adminPrincipalId="p-admin"
      catalog={CATALOG}
      onCatalogReload={vi.fn()}
    />
  );
}

const systemsGroup = (): HTMLElement => screen.getByRole('group', { name: /^Allowed systems/ });

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockResolvedValue({ ok: true, data: {} });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('ActorAgentSetupPanel', () => {
  it('lists agents and leaves people to the People & Access page', () => {
    renderPanel();
    expect(screen.getByText('nexus-sales-agent')).toBeTruthy();
    expect(screen.queryByText('Dana Whitfield')).toBeNull();
  });

  it('does not offer to make a person', () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: '+ Add agent' }));
    const classes = within(screen.getByLabelText('Class')).getAllByRole('option');
    expect(classes.map(option => option.textContent)).toEqual([
      'SUPERVISED_AGENT',
      'AUTONOMOUS_AGENT',
    ]);
  });

  it('offers the systems connectors serve: no wildcard, no connector ids', () => {
    renderPanel();
    fireEvent.click(screen.getByRole('button', { name: '+ Add agent' }));
    const offered = within(systemsGroup())
      .getAllByRole('checkbox')
      .map(box => box.parentElement?.textContent);
    expect(offered).toEqual(['sales-finance', 'warehouse']);
  });

  it('keeps a system an agent already has when no connector serves it', () => {
    renderPanel();
    fireEvent.click(document.querySelector('[data-row-id="g-sales"]')!);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect((within(systemsGroup()).getByLabelText('legacy-crm') as HTMLInputElement).checked).toBe(
      true
    );
  });

  it('prints every reason the server refuses', async () => {
    api.updateActor.mockResolvedValue({
      ok: false,
      error: 'Validation failed',
      details: [{ path: 'allowedSystems', message: 'an agent needs at least one system' }],
    });
    renderPanel();
    fireEvent.click(document.querySelector('[data-row-id="g-sales"]')!);
    fireEvent.click(screen.getByRole('button', { name: 'Disable' }));
    await waitFor(() => expect(screen.getByText(/Validation failed/)).toBeTruthy());
    expect(screen.getByText(/allowedSystems: an agent needs at least one system/)).toBeTruthy();
  });
});
