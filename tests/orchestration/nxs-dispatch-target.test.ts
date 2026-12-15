/**
 * A planner-written NXS node declares its capability (AMEND-nexus-planner-
 * dispatch-correctness-v0-2-0 HL #5). NXS does not take that declaration on
 * trust: Gate 02 classifies the action again from its verb and target, and
 * Gate 03 checks the classified capability against the delegation. For the
 * two to meet, the target the orchestrator hands NXS must state what the
 * planner declared, including whether the target is external-facing: Gate
 * 02 tells create/update/send/publish external from internal by the
 * target's `externalFacing` alone (capability-registry resolveCapability).
 *
 * NxsActionTemplate.target carries no externalFacing, so the dispatch
 * handed NXS a target that read internal for every *:external node: a
 * planned Mailpit send (send:message:external, held by the delegation) was
 * classified send:message:internal and refused at Gate 03
 * (capability_not_in_delegation), live 2026-12-14.
 */
import { describe, it, expect } from 'vitest';
import { TargetNormalizer, resolveCapability } from '@nexus/core';
import { ACTION_VERB, CAPABILITY_IDS } from '@nexus/contracts';
import type { ActionVerb, NonEmpty, NxsActionTemplate } from '@nexus/contracts';
import { nxsDispatchTarget } from '@nexus/orch-ref';

/** Gate 02's classification of a dispatched action, from its verb and target JSON. */
function classify(capability: string, rawTarget: string): string | null {
  const verb = capability.split(':')[0] as ActionVerb;
  const target = new TargetNormalizer().normalize(rawTarget, `${verb}_x`, 'reference');
  return target === null ? null : resolveCapability(verb, target, []);
}

const template = (capability: string): NxsActionTemplate => ({
  capability: capability as NonEmpty,
  target: {
    system: 'mailpit-local' as NonEmpty,
    resourceType: 'message' as NonEmpty,
    resourceScope: 'single' as NonEmpty,
  },
  rawPayload: {},
});

/** Every capability Gate 02 tells apart by externalFacing, both sides. */
const BY_FACING = [
  CAPABILITY_IDS.CREATE_RECORD_EXTERNAL,
  CAPABILITY_IDS.CREATE_RECORD_INTERNAL,
  CAPABILITY_IDS.UPDATE_RECORD_EXTERNAL,
  CAPABILITY_IDS.UPDATE_RECORD_INTERNAL,
  CAPABILITY_IDS.SEND_MESSAGE_EXTERNAL,
  CAPABILITY_IDS.SEND_MESSAGE_INTERNAL,
  CAPABILITY_IDS.PUBLISH_CONTENT_EXTERNAL,
  CAPABILITY_IDS.PUBLISH_CONTENT_INTERNAL,
];

describe('nxsDispatchTarget — the target NXS is handed states what the planner declared', () => {
  it('the template target alone reads internal for an external send (the refusal seen live)', () => {
    const t = template(CAPABILITY_IDS.SEND_MESSAGE_EXTERNAL);
    expect(classify(t.capability, JSON.stringify(t.target))).toBe(
      CAPABILITY_IDS.SEND_MESSAGE_INTERNAL
    );
  });

  it.each(BY_FACING)('%s is classified back to itself at Gate 02', capability => {
    const t = template(capability);
    expect(classify(capability, JSON.stringify(nxsDispatchTarget(t)))).toBe(capability);
  });

  it('keeps system, resource type and scope exactly', () => {
    const t: NxsActionTemplate = {
      ...template(CAPABILITY_IDS.READ_RECORD_BULK),
      target: {
        system: 'warehouse' as NonEmpty,
        resourceType: 'inventory_row' as NonEmpty,
        resourceScope: 'bulk' as NonEmpty,
      },
    };
    expect(nxsDispatchTarget(t)).toEqual({
      system: 'warehouse',
      resourceType: 'inventory_row',
      resourceScope: 'bulk',
      externalFacing: false,
    });
    expect(classify(t.capability, JSON.stringify(nxsDispatchTarget(t)))).toBe(
      CAPABILITY_IDS.READ_RECORD_BULK
    );
  });

  it('a verb the taxonomy does not split by facing is not marked external', () => {
    for (const capability of [
      CAPABILITY_IDS.READ_RECORD_SINGLE,
      CAPABILITY_IDS.DELETE_RECORD,
      CAPABILITY_IDS.SEARCH_DATA,
    ]) {
      expect(nxsDispatchTarget(template(capability)).externalFacing).toBe(false);
    }
    expect(ACTION_VERB.SEND).toBe('send');
  });
});
