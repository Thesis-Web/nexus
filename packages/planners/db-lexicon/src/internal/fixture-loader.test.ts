// packages/planners/db-lexicon/src/internal/fixture-loader.test.ts
// AMEND-nexus-planner-db-lexicon-v0-2-1.md §9.1 fixture-loader tests.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  checkOperationForms,
  loadLexiconFixtures,
  validateOperationForm,
} from './fixture-loader.js';
import type { PlannerWorkflowEdge, PlannerWorkflowNode } from './types.js';

const PROD_FIXTURE_ROOT = 'fixtures/planner/db-lexicon';
const DEV_PUBLIC_KEY = 'zlwFwfovYQTY85H2DIy1jbFgBpNP868RH0As5bbLb4A';

describe('loadLexiconFixtures — happy path against signed prod fixtures', () => {
  it('loads + verifies the 8 signed fixtures and builds the in-memory tables', async () => {
    const tables = await loadLexiconFixtures({
      fixtureRoot: PROD_FIXTURE_ROOT,
      controlPlanePublicKey: DEV_PUBLIC_KEY,
    });

    expect(tables.lexicalTerms.length).toBeGreaterThan(0);
    expect(tables.aliasRules.length).toBeGreaterThan(0);
    expect(tables.taskIntents.length).toBeGreaterThan(0);
    expect(tables.taskCapabilities.length).toBeGreaterThan(0);
    expect(tables.targetCatalog.length).toBeGreaterThan(0);
    expect(tables.workflowTemplates.length).toBeGreaterThan(0);
    expect(tables.workflowNodes.length).toBeGreaterThan(0);
    expect(tables.workflowEdges.length).toBeGreaterThan(0);

    // Spot-check warehouse worked-example entries are present
    expect(tables.intentById.has('inventory.adjust_from_receiving')).toBe(true);
    expect(tables.templateById.has('workflow_inventory_adjust_from_receiving_v1')).toBe(true);
    expect(tables.nodesByTemplate.get('workflow_inventory_adjust_from_receiving_v1')?.length).toBe(
      3
    );
    expect(tables.edgesByTemplate.get('workflow_inventory_adjust_from_receiving_v1')?.length).toBe(
      2
    );
  });
});

describe('loadLexiconFixtures — fail-closed paths', () => {
  let tempRoot: string;

  beforeEach(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-lexicon-test-'));
    // Copy the prod fixtures so we can tamper with them per test
    const filenames = await fs.readdir(PROD_FIXTURE_ROOT);
    for (const f of filenames) {
      const src = path.join(PROD_FIXTURE_ROOT, f);
      const dst = path.join(tempRoot, f);
      await fs.copyFile(src, dst);
    }
  });

  afterEach(async () => {
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('rejects when a fixture file is missing', async () => {
    await fs.unlink(path.join(tempRoot, 'planner-lexical-term.v1.jsonl'));
    await expect(
      loadLexiconFixtures({
        fixtureRoot: tempRoot,
        controlPlanePublicKey: DEV_PUBLIC_KEY,
      })
    ).rejects.toThrow(/cannot read/i);
  });

  it('rejects on contentDigest mismatch (tampered record)', async () => {
    const filePath = path.join(tempRoot, 'planner-task-intent.v1.jsonl');
    const raw = await fs.readFile(filePath, 'utf-8');
    const lines = raw.split('\n').filter(l => l.length > 0);
    // Modify the first record line so the digest no longer matches
    const records = lines.slice(1);
    records[0] = records[0]!.replace('inventory.adjust_from_receiving', 'tampered_intent');
    const newContent = [lines[0], ...records].join('\n') + '\n';
    await fs.writeFile(filePath, newContent, 'utf-8');

    await expect(
      loadLexiconFixtures({
        fixtureRoot: tempRoot,
        controlPlanePublicKey: DEV_PUBLIC_KEY,
      })
    ).rejects.toThrow(/contentDigest mismatch/i);
  });

  it('rejects on invalid Ed25519 signature', async () => {
    const filePath = path.join(tempRoot, 'planner-alias-rule.v1.jsonl');
    const raw = await fs.readFile(filePath, 'utf-8');
    const lines = raw.split('\n').filter(l => l.length > 0);
    const header = JSON.parse(lines[0]!);
    // Flip the signature so verification fails
    header.signature = 'AAAA' + header.signature.slice(4);
    const newContent = [JSON.stringify(header), ...lines.slice(1)].join('\n') + '\n';
    await fs.writeFile(filePath, newContent, 'utf-8');

    await expect(
      loadLexiconFixtures({
        fixtureRoot: tempRoot,
        controlPlanePublicKey: DEV_PUBLIC_KEY,
      })
    ).rejects.toThrow(/signature verification failed/i);
  });

  it('rejects on recordCount mismatch', async () => {
    const filePath = path.join(tempRoot, 'planner-workflow-edge.v1.jsonl');
    const raw = await fs.readFile(filePath, 'utf-8');
    const lines = raw.split('\n').filter(l => l.length > 0);
    // Remove one record line — header still says 2 but only 1 record present
    const newContent = [lines[0], lines[1]].join('\n') + '\n';
    await fs.writeFile(filePath, newContent, 'utf-8');

    await expect(
      loadLexiconFixtures({
        fixtureRoot: tempRoot,
        controlPlanePublicKey: DEV_PUBLIC_KEY,
      })
    ).rejects.toThrow(/recordCount/i);
  });
});

// ─── AMEND-nexus-lexicon-operation-forms-v0-1-0 (DRAFT) — operation forms ───

describe('validateOperationForm — the shape of a form (Laws 1, 4)', () => {
  const where = 'planner-workflow-node.v1.jsonl record 0';

  it('accepts literal, value and slot fields', () => {
    const form = validateOperationForm(
      {
        fields: [
          { path: 'limit', source: 'literal', literal: 25 },
          {
            path: 'to',
            source: 'value',
            valueClass: 'email_address',
            after: ['to'],
            required: true,
            many: true,
          },
          {
            path: 'subject',
            source: 'value',
            valueClass: 'text',
            after: ['about'],
            required: false,
            whenAbsent: '',
          },
          { path: 'body', source: 'slot', fromNodeKey: 'compose', slotId: 'draft_body' },
        ],
      },
      where
    );
    expect(form.fields.map(f => f.source)).toEqual(['literal', 'value', 'value', 'slot']);
  });

  it.each([
    ['no fields', { fields: [] }, /at least one field/],
    ['unknown source', { fields: [{ path: 'a', source: 'llm' }] }, /source/],
    [
      'unknown value class',
      { fields: [{ path: 'a', source: 'value', valueClass: 'sql', after: ['x'], required: true }] },
      /valueClass/,
    ],
    [
      'no role word',
      { fields: [{ path: 'a', source: 'value', valueClass: 'text', after: [], required: true }] },
      /after/,
    ],
    [
      'a role word that is not one lower-case word',
      {
        fields: [
          { path: 'a', source: 'value', valueClass: 'text', after: ['To X'], required: true },
        ],
      },
      /after/,
    ],
    [
      'whenAbsent on a required value',
      {
        fields: [
          {
            path: 'a',
            source: 'value',
            valueClass: 'text',
            after: ['x'],
            required: true,
            whenAbsent: '',
          },
        ],
      },
      /whenAbsent/,
    ],
    [
      'an optional value with no whenAbsent',
      {
        fields: [{ path: 'a', source: 'value', valueClass: 'text', after: ['x'], required: false }],
      },
      /whenAbsent/,
    ],
    [
      'many on a text value',
      {
        fields: [
          {
            path: 'a',
            source: 'value',
            valueClass: 'text',
            after: ['x'],
            required: true,
            many: true,
          },
        ],
      },
      /many/,
    ],
    ['a literal field with no literal', { fields: [{ path: 'a', source: 'literal' }] }, /literal/],
    [
      'a slot field with no slot',
      { fields: [{ path: 'a', source: 'slot', fromNodeKey: 'n' }] },
      /slotId/,
    ],
    [
      'the same path twice',
      {
        fields: [
          { path: 'a', source: 'literal', literal: 1 },
          { path: 'a', source: 'literal', literal: 2 },
        ],
      },
      /twice/,
    ],
    [
      'a path that is not a field name',
      { fields: [{ path: 'a..b', source: 'literal', literal: 1 }] },
      /path/,
    ],
    [
      'an unknown key',
      { fields: [{ path: 'a', source: 'literal', literal: 1, sql: 'DROP' }] },
      /unknown key/,
    ],
  ])('refuses %s', (_label, raw, message) => {
    expect(() => validateOperationForm(raw, where)).toThrow(message);
  });
});

describe('checkOperationForms — forms against the template (cross-fixture)', () => {
  const node = (kind: 'nxs' | 'nvg', nodeKey: string, form?: unknown): PlannerWorkflowNode =>
    ({
      templateId: 't',
      nodeKey,
      capability: 'send:message:external',
      kind,
      expectedOutputSlots: ['out'],
      ...(form === undefined ? {} : { operationForm: form }),
    }) as PlannerWorkflowNode;
  const slotForm = {
    fields: [{ path: 'body', source: 'slot', fromNodeKey: 'compose', slotId: 'draft_body' }],
  };
  const edge: PlannerWorkflowEdge = {
    templateId: 't',
    sourceNodeKey: 'compose',
    targetNodeKey: 'send',
    edgeType: 'data_dependency',
    outputSlotRef: 'draft_body',
  } as PlannerWorkflowEdge;

  it('accepts a slot field backed by an edge from that node and slot', () => {
    expect(() =>
      checkOperationForms([node('nvg', 'compose'), node('nxs', 'send', slotForm)], [edge])
    ).not.toThrow();
  });

  it('refuses a form on a node that is not an NXS node', () => {
    expect(() => checkOperationForms([node('nvg', 'compose', slotForm)], [])).toThrow(/nxs/);
  });

  it('refuses a slot field with no edge carrying that slot into the node', () => {
    expect(() => checkOperationForms([node('nxs', 'send', slotForm)], [])).toThrow(/edge/);
    expect(() =>
      checkOperationForms(
        [node('nxs', 'send', slotForm)],
        [{ ...edge, outputSlotRef: 'other' } as PlannerWorkflowEdge]
      )
    ).toThrow(/edge/);
  });
});
