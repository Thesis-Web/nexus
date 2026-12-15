/**
 * ActorRegistryAgentReader — unit tests
 * AMEND-nexus-planner-agent-assignment-v0-1-0 Law 2: the planner's view of
 * an agent says which systems the agent may touch.
 */
import { describe, it, expect } from 'vitest';
import type { Actor, ActorRegistry, NonEmpty, Uuid } from '@nexus/contracts';
import { ActorRegistryAgentReader } from './ref-agent-registry-reader.js';

const SALES = '00000000-0000-4000-a000-000000000031' as Uuid;
const PERSON = '00000000-0000-4000-a000-000000000002' as Uuid;

const actor = (overrides: Partial<Actor>): Actor => ({
  actorId: SALES,
  actorClass: 'SUPERVISED_AGENT',
  principalId: '00000000-0000-4000-a000-000000000001' as Uuid,
  displayName: 'nexus-sales-agent' as NonEmpty,
  environment: 'reference' as NonEmpty,
  riskCeiling: 'medium',
  octLevel: 'OCT-OPEN',
  allowedSystems: ['sales-finance' as NonEmpty],
  allowedCapabilities: ['search:data' as NonEmpty],
  registeredAt: '2026-12-14T22:00:00.000Z',
  owner: 'ops' as NonEmpty,
  purpose: 'fixture' as NonEmpty,
  reviewCadence: 'quarterly' as NonEmpty,
  ...overrides,
});

function registryOf(actors: Actor[]): ActorRegistry {
  return {
    get: async (id: Uuid) => actors.find(a => a.actorId === id) ?? null,
    list: async () => actors,
  } as unknown as ActorRegistry;
}

describe('ActorRegistryAgentReader', () => {
  const reader = new ActorRegistryAgentReader(
    registryOf([actor({}), actor({ actorId: PERSON, actorClass: 'HUMAN' })])
  );

  it('projects the systems an agent may touch', async () => {
    expect((await reader.getById(SALES))?.allowedSystems).toEqual(['sales-finance']);
    const found = await reader.findByCapability('search:data' as NonEmpty);
    expect(found.map(a => [a.agentId, a.allowedSystems])).toEqual([[SALES, ['sales-finance']]]);
    expect((await reader.listVisible(['search:data' as NonEmpty]))[0]?.allowedSystems).toEqual([
      'sales-finance',
    ]);
  });

  // Outline line 137 (fail-closed), §B line 277 (the ceiling caps what may
  // be planned): no wildcard opens the catalog, and an empty ceiling shows
  // no agent.
  it('gives a wildcard ceiling no meaning: "*" shows no agent', async () => {
    expect(await reader.listVisible(['*' as NonEmpty])).toEqual([]);
  });

  it('an empty ceiling shows no agent', async () => {
    expect(await reader.listVisible([])).toEqual([]);
  });

  it('never offers a person as an agent', async () => {
    expect(await reader.getById(PERSON)).toBeNull();
  });
});
