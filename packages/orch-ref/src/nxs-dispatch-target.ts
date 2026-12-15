// packages/orch-ref/src/nxs-dispatch-target.ts
//
// The target the orchestrator hands NXS for a planner-written node. NXS
// classifies the action again at Gate 02 from its verb and target, and
// Gate 03 checks that classified capability against the delegation; the
// planner's declared capability is not taken on trust. Gate 02 tells the
// create / update / send / publish capabilities external from internal by
// the target's `externalFacing` alone, which NxsActionTemplate.target does
// not carry. Without it every *:external node read as internal and was
// refused at Gate 03 (capability_not_in_delegation).
//
// The target therefore states what the planner declared: external-facing
// exactly when the node's capability is one of the taxonomy's external
// capabilities (engineering spec §12.4). System, resource type and scope
// pass unchanged.

import { CAPABILITY_IDS } from '@nexus/contracts';
import type { NonEmpty, NxsActionTemplate } from '@nexus/contracts';

const EXTERNAL_FACING: ReadonlySet<string> = new Set([
  CAPABILITY_IDS.CREATE_RECORD_EXTERNAL,
  CAPABILITY_IDS.UPDATE_RECORD_EXTERNAL,
  CAPABILITY_IDS.SEND_MESSAGE_EXTERNAL,
  CAPABILITY_IDS.PUBLISH_CONTENT_EXTERNAL,
]);

export interface NxsDispatchTarget {
  system: NonEmpty;
  resourceType: NonEmpty;
  resourceScope: NonEmpty;
  externalFacing: boolean;
}

export function nxsDispatchTarget(template: NxsActionTemplate): NxsDispatchTarget {
  return {
    system: template.target.system,
    resourceType: template.target.resourceType,
    resourceScope: template.target.resourceScope,
    externalFacing: EXTERNAL_FACING.has(template.capability),
  };
}
