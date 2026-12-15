// @vitest-environment jsdom
//
// CLAUDE-CODE-ADMIN-PANELS-PHASE-D §4 — ChannelSetupPanel tests.
// Verifies the panel:
//   - renders the CLI channel from real surface data
//   - falls back to the placeholder when no data is supplied
//   - surfaces CLI approval instructions when the CLI channel is selected
//   - surfaces the enabled column

import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { ChannelSetupPanel } from './channel-setup-panel.js';
import type { DashboardSurfaceStatus } from '@nexus/contracts';
import type { AdminCatalog } from '../../../admin-catalog-api.js';

const writer = vi.hoisted(() => ({
  addApprovalChannel: vi.fn(),
  updateApprovalChannel: vi.fn(),
  removeApprovalChannel: vi.fn(),
}));
vi.mock('../../../admin-writer-api.js', () => writer);

afterEach(cleanup);

const REAL_SURFACE: DashboardSurfaceStatus = {
  surfaceId: 'channels_approval',
  title: 'Approval Channels',
  category: 'channels_approval',
  state: 'configured',
  sourcePaths: ['config/channels/channels.v1.yaml'],
  currentConfiguredValue: {
    entries: [
      {
        channelId: 'cli',
        channelType: 'cli',
        configuration: {},
        approverIds: [],
        enabled: true,
      },
    ],
  },
  secretFields: [],
  blockers: [],
  evidence: [],
  allowedActions: ['view'],
};

describe('ChannelSetupPanel', () => {
  it('renders the CLI channel from real surface data', () => {
    render(<ChannelSetupPanel data={REAL_SURFACE} />);
    // 'cli' appears in both the channelId column and the channelType
    // column — assert presence rather than uniqueness.
    expect(screen.getAllByText('cli').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/✓ enabled/i).length).toBeGreaterThanOrEqual(1);
  });

  it('shows CLI approval instructions when the CLI channel is selected', () => {
    render(<ChannelSetupPanel data={REAL_SURFACE} />);
    // The CLI channel is the only entry, so it's auto-selected.
    const cliBlock = screen.getByTestId('cli-channel-instructions');
    expect(cliBlock).toBeDefined();
    // The block names the actual CLI commands operators run.
    expect(cliBlock.textContent).toMatch(/nexus approve/);
    expect(cliBlock.textContent).toMatch(/nexus deny/);
  });

  it('falls back to the placeholder surface when no data is provided', () => {
    // Without `data`, the panel uses CHANNELS_PLACEHOLDER. The test
    // only asserts that something renders — the placeholder content
    // shape is allowed to evolve, but the panel must not blow up.
    expect(() => render(<ChannelSetupPanel />)).not.toThrow();
  });

  it('omits CLI instruction block for non-CLI channels', () => {
    const surface: DashboardSurfaceStatus = {
      ...REAL_SURFACE,
      currentConfiguredValue: {
        entries: [
          {
            channelId: 'webhook-1',
            channelType: 'webhook',
            configuration: {},
            enabled: true,
          },
        ],
      },
    };
    render(<ChannelSetupPanel data={surface} />);
    expect(screen.queryByTestId('cli-channel-instructions')).toBeNull();
  });
});

// AMEND-nexus-admin-in-browser-approval-ux-v0-1-0 §4: the Channels panel has a
// required approver multi-select and says when a channel is disabled because
// it names no approvers (§2.1, Q5).
const OWNER = '00000000-0000-4000-a000-000000000001';
const OPS = '00000000-0000-4000-a000-000000000005';
const CATALOG = {
  principals: [
    { principalId: OWNER, displayName: 'Dev Admin', email: 'a@x.test' },
    { principalId: OPS, displayName: 'Ops Lead', email: 'o@x.test' },
  ],
} as unknown as AdminCatalog;

function surfaceWith(approverIds: string[]): DashboardSurfaceStatus {
  return {
    ...REAL_SURFACE,
    currentConfiguredValue: {
      entries: [
        { channelId: 'cli', channelType: 'cli', configuration: {}, approverIds, enabled: true },
      ],
    },
  };
}

describe('ChannelSetupPanel — approvers (approval-ux AMEND §4)', () => {
  it('says a channel with no approvers is disabled', () => {
    render(<ChannelSetupPanel data={surfaceWith([])} catalog={CATALOG} />);
    expect(screen.getByTestId('channel-approvers-empty').textContent).toMatch(
      /disabled because no approvers are configured/i
    );
  });

  it('names the approvers of the selected channel', () => {
    render(<ChannelSetupPanel data={surfaceWith([OPS])} catalog={CATALOG} />);
    expect(screen.getByTestId('channel-approvers').textContent).toContain('Ops Lead');
    expect(screen.queryByTestId('channel-approvers-empty')).toBeNull();
  });

  it('adds a channel only with at least one approver, and sends them', async () => {
    writer.addApprovalChannel.mockResolvedValue({ ok: true, data: { channelId: 'inbox' } });
    render(
      <ChannelSetupPanel data={surfaceWith([OWNER])} catalog={CATALOG} elevatedSessionId="es-1" />
    );
    fireEvent.click(screen.getByText('+ Add channel'));
    fireEvent.change(screen.getByTestId('add-channel-id'), { target: { value: 'inbox' } });
    const add = screen.getByTestId('add-channel-submit') as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    fireEvent.click(screen.getByTestId(`add-approver-${OPS}`));
    expect(add.disabled).toBe(false);
    fireEvent.click(add);
    await waitFor(() => expect(writer.addApprovalChannel).toHaveBeenCalled());
    expect(writer.addApprovalChannel.mock.calls[0]![1]).toMatchObject({
      channelId: 'inbox',
      approverIds: [OPS],
    });
  });

  it('saves the approvers of the selected channel', async () => {
    writer.updateApprovalChannel.mockResolvedValue({ ok: true, data: { channelId: 'cli' } });
    render(<ChannelSetupPanel data={surfaceWith([])} catalog={CATALOG} elevatedSessionId="es-1" />);
    const save = screen.getByTestId('save-approvers') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByTestId(`edit-approver-${OWNER}`));
    fireEvent.click(save);
    await waitFor(() => expect(writer.updateApprovalChannel).toHaveBeenCalled());
    expect(writer.updateApprovalChannel.mock.calls[0]!.slice(1)).toEqual([
      'cli',
      { approverIds: [OWNER] },
    ]);
  });
});
