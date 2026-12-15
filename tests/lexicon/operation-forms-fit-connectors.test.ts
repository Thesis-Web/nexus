/**
 * AMEND-nexus-lexicon-operation-forms-v0-1-0 (DRAFT, pending owner
 * ratification) Law 2: every operation form in the signed lexicon fits the
 * input shape its connector type publishes (Connector.describeToolSchemas)
 * for the node's capability on the node's system. Every form field is a
 * property of that shape, and every required property has a field.
 *
 * The node's system is the one its intent's target terms name in the
 * target catalog; the connector type is the one the connector manifest
 * gives that system.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import yaml from 'js-yaml';
import type { Connector, NonEmpty } from '@nexus/contracts';
import { loadLexiconFixtures, type LexiconTablesV1 } from '@nexus/planner-db-lexicon';
import { buildMailpitConnector } from '@nexus/connector-mailpit';

const DEV_PUBLIC_KEY = 'zlwFwfovYQTY85H2DIy1jbFgBpNP868RH0As5bbLb4A';

/** A connector of each type, enough to read the shapes it publishes. */
const BUILDERS: Readonly<Record<string, (system: string) => Connector>> = {
  mailpit: system =>
    buildMailpitConnector({
      systemType: system as NonEmpty,
      dataClass: 'internal',
      smtpHost: '127.0.0.1',
      smtpPort: 1025,
      apiBaseUrl: 'http://127.0.0.1:8025',
      tlsMode: 'none',
      authMode: 'none',
      allowedSenders: [],
      allowedRecipients: [],
      allowedDomains: ['nexlabco.test'],
      queryLimit: 25,
      payloadsRoot: os.tmpdir(),
    }),
};

interface ManifestEntry {
  connectorType: string;
  allowedSystems?: string[];
}

let tables: LexiconTablesV1;
let connectorTypeOf: Map<string, string>;

beforeAll(async () => {
  tables = await loadLexiconFixtures({
    fixtureRoot: 'fixtures/planner/db-lexicon',
    controlPlanePublicKey: DEV_PUBLIC_KEY,
  });
  const manifest = yaml.load(fs.readFileSync('config/connectors/connectors.v1.yaml', 'utf-8')) as {
    body: { connectors: ManifestEntry[] };
  };
  connectorTypeOf = new Map();
  for (const entry of manifest.body.connectors) {
    for (const system of entry.allowedSystems ?? [])
      connectorTypeOf.set(system, entry.connectorType);
  }
});

/** The systems a template's intent names through its target terms. */
function systemsOf(templateId: string): string[] {
  const template = tables.templateById.get(templateId);
  const intent = template ? tables.intentById.get(template.intentId) : undefined;
  const tokens = (intent?.name ?? '').split(/\s+/);
  return [
    ...new Set(
      tokens.flatMap(t => {
        const entry = tables.targetByBusinessTerm.get(t);
        return entry ? [entry.system as string] : [];
      })
    ),
  ];
}

describe('operation forms fit the shape their connector publishes (Law 2)', () => {
  it('the lexicon has forms to check', () => {
    expect(tables.workflowNodes.filter(n => n.operationForm !== undefined).length).toBeGreaterThan(
      0
    );
  });

  it('every form field is a property of the tool shape; every required property has a field', () => {
    const problems: string[] = [];
    for (const node of tables.workflowNodes) {
      if (node.operationForm === undefined) continue;
      const where = `${node.templateId}/${node.nodeKey}`;
      const systems = systemsOf(node.templateId);
      if (systems.length !== 1) {
        problems.push(`${where}: its intent names ${systems.length} systems, expected one`);
        continue;
      }
      const system = systems[0]!;
      const type = connectorTypeOf.get(system);
      const build = type === undefined ? undefined : BUILDERS[type];
      if (build === undefined) {
        problems.push(`${where}: no connector type for system '${system}' in this test`);
        continue;
      }
      const tool = build(system)
        .describeToolSchemas()
        .find(t => t.capability === node.capability && t.target.system === system);
      if (tool === undefined) {
        problems.push(`${where}: connector '${type}' publishes no tool for ${node.capability}`);
        continue;
      }
      const fields = new Set(node.operationForm.fields.map(f => f.path.split('.')[0]!));
      for (const field of fields) {
        if (!(field in tool.inputSchema.properties)) {
          problems.push(`${where}: field '${field}' is not in ${tool.name}'s shape`);
        }
      }
      for (const required of tool.inputSchema.required) {
        if (!fields.has(required)) {
          problems.push(
            `${where}: ${tool.name} requires '${required}' and the form has no field for it`
          );
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
