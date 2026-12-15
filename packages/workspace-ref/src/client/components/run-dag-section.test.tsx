// @vitest-environment jsdom
/**
 * A governed-action step waiting at Gate 05 says so on its card
 * (AMEND approval-ux §3.4: the requester sees what the run waits on).
 */
import { afterEach, describe, it, expect } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { RunDagSection } from './run-dag-section.js';
import type { RunDagNode, RunDagState } from './run-stage-reducer.js';

afterEach(cleanup);

function node(over: Partial<RunDagNode>): RunDagNode {
  return {
    nodeId: 'n',
    subTaskKey: 'k',
    taskSummary: 's',
    nodeType: 'nxs_dispatch',
    agentId: 'agent',
    expectedOutputSlots: [],
    inputSlotReads: [],
    planOrderIndex: 0,
    status: 'dispatched',
    failureReason: null,
    governanceDenied: false,
    toolTurnCount: null,
    toolCallsPerTurn: null,
    capReached: false,
    unsolicitedToolCallNames: null,
    writtenSlots: [],
    dispatchedAt: null,
    completedAt: null,
    awaitingApprovalOn: null,
    ...over,
  };
}

function dagOf(nodes: RunDagNode[]): RunDagState {
  return { nodes, edges: [], isMultiNode: true };
}

describe('RunDagSection — approval wait', () => {
  it('names the channel on the step that waits', () => {
    render(
      <RunDagSection
        dag={dagOf([
          node({
            nodeId: 'a',
            subTaskKey: 'compose_message_body',
            nodeType: 'nvg_dispatch',
            status: 'completed',
          }),
          node({
            nodeId: 'b',
            subTaskKey: 'send_composed_message',
            planOrderIndex: 1,
            awaitingApprovalOn: 'cli',
          }),
        ])}
        runStartedAt={null}
      />
    );
    expect(screen.getByTestId('rundag-awaiting-b').textContent).toMatch(
      /Waiting for approval on channel cli/
    );
    expect(screen.queryByTestId('rundag-awaiting-a')).toBeNull();
  });
});
