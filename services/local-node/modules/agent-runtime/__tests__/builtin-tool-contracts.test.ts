import { BROWSER_TOOLS } from "../../../../mcp/browser/browser-manifest.js";
import fs from 'node:fs';
import { asSchema } from "../../../infrastructure/llm-runtime/tool-schema.js";
import { describe, expect, it } from 'vitest';
import { buildLoopToolSet } from '../loop-ai-tools.js';
import { capabilityContract } from '../native-capabilities/disclosure.js';
import { ensureAgentRuntimeToolsRegistered } from "../../../composition/agent-runtime-tools.js";
import { toolRegistry } from '../tool-registry.js';
import { subagentProfileSchema } from '../subagent-config.js';

ensureAgentRuntimeToolsRegistered();

const modelTools = buildLoopToolSet(toolRegistry.list());
function modelTool(id: string) {
  const name = modelTools.resolveModelToolName(id);
  if (!name) throw new Error(`Missing tool ${id}`);
  return modelTools.tools[name];
}
async function definition(id: string) {
  const tool = modelTool(id);
  if (typeof tool.description !== 'string') throw new Error(`Expected static description for ${id}`);
  const registered = toolRegistry.get(id);
  const detail = [registered.description, registered.progressiveDetails].filter(Boolean).join(' ');
  return { description: tool.description, detail, schema: await asSchema(tool.inputSchema).jsonSchema };
}
type ObjectSchema = {
  properties: Record<string, { description?: string; items: { required?: string[] } }>;
};

const specialist = {
  name: 'Scoped writer', description: 'Implementer', instructions: 'Edit the assigned files.',
  capabilities: ['file.edit', 'file.multi_edit'], skillIds: [],
};

describe('model-visible builtin tool contracts', () => {
  it('publishes the literal edit contract with a top-level file_path', async () => {
    const exposed = await definition('file.edit');
    const schema = exposed.schema as ObjectSchema;
    expect(schema.properties.file_path.description).toContain('Existing file path');
    expect(schema.properties.old_string.description).toContain('occur once');
    expect(schema.properties.new_string.description).toContain('empty');
    expect(schema.properties.replace_all.description).toContain('every occurrence');
    expect((schema as unknown as { required: string[] }).required).toEqual([
      'actionTitle', 'file_path', 'old_string', 'new_string',
    ]);
    expect(exposed.description).toContain('exact string');
    expect(exposed.description).toContain('after calling file.read');
    expect(exposed.description.length).toBeLessThanOrEqual(700);
  });

  it('publishes one argument schema in discovery and in the loop', () => {
    const tool = toolRegistry.get('file.multi_edit');
    const loop = asSchema(tool.inputSchema).jsonSchema as ObjectSchema;
    const discovered = capabilityContract(tool, false).inputSchema as ObjectSchema;
    expect(discovered.properties.file_path).toEqual(loop.properties.file_path);
    expect((discovered as unknown as { required: string[] }).required).toEqual(
      (loop as unknown as { required: string[] }).required,
    );
  });

  it('exports every registered builtin and keeps the inventory complete', async () => {
    const inventory = fs.readFileSync(new URL('../../../../../docs/builtin-tool-contracts.md', import.meta.url), 'utf8');
    const tools = toolRegistry.list();
    expect(tools.map(tool => tool.id).filter(id => !inventory.includes(`\`${id}\``))).toEqual([]);
    for (const tool of tools) {
      const exposed = await definition(tool.id);
      expect(exposed.description.trim(), tool.id).not.toBe('');
      expect(exposed.schema, tool.id).toMatchObject({ type: 'object' });
    }
  });

  it('exposes one automatically configured subagent profile with optional safe scopes', async () => {
    const exposed = await definition('subagent.delegate');
    expect(exposed.description).toContain('general-purpose subagent');
    expect(exposed.detail).toContain('waits for its result');
    expect(exposed.schema).toMatchObject({ type: 'object', properties: {
      profile: { type: 'object', properties: { capabilities: { type: 'array' }, writeScope: { type: 'array' } } },
      templateId: { type: 'string' },
    } });
    expect((exposed.schema as { properties: object }).properties).not.toHaveProperty('profileId');
    expect((exposed.schema as { properties: object }).properties).not.toHaveProperty('specialist');
    expect(subagentProfileSchema.parse({ ...specialist, writeScope: ['client/src/', './services/local-node'] }).writeScope)
      .toEqual(['client/src', 'services/local-node']);
    for (const path of ['.', '././', '/', '/tmp/file', '../file', 'client/../file', 'client/**', '*.ts', 'client\\src', '~/file', ' file', 'file ', 'file%20', 'C:/file'])
      expect(subagentProfileSchema.safeParse({ ...specialist, writeScope: [path] }).success, path).toBe(false);
  });

  it('lets the parent inherit a selected custom profile without naming the child', async () => {
    for (const id of ['subagent.delegate', 'subagent.lifecycle']) {
      const schema = toolRegistry.get(id).inputSchema!;
      const start = id === 'subagent.lifecycle' ? { action: 'start' } : {};
      expect(schema.safeParse({ ...start, prompt: 'Inspect the API' }).success).toBe(true);
      expect(schema.safeParse({ ...start, prompt: 'Inspect', templateId: 'custom', profile: { thinkingMode: 'deep' } }).success).toBe(true);
    }
  });

  it('documents non-exportable media argument conditions', async () => {
    const media = await definition('media.read');
    expect(media.detail).toContain('exactly one');
    expect(media.detail).toContain('100 MiB');
    expect(media.detail).toContain('offset and limit');
    const mediaSchema = toolRegistry.get('media.read').inputSchema!;
    expect(mediaSchema.safeParse({ assetId: 'asset_id' }).success).toBe(true);
    expect(mediaSchema.safeParse({ path: 'image.png' }).success).toBe(true);
    expect(mediaSchema.safeParse({}).success).toBe(false);
    expect(mediaSchema.safeParse({ assetId: 'asset_id', path: 'image.png' }).success).toBe(false);
    expect(mediaSchema.safeParse({ assetId: 'asset_id', offset: 100_000, limit: 100_000 }).success).toBe(true);
    expect(mediaSchema.safeParse({ assetId: 'asset_id', assetOnly: true, offset: 0 }).success).toBe(false);
  });

  it('publishes Browser contracts through MCP and excludes the old built-in ids', () => {
    const tools = new Map(BROWSER_TOOLS.map((tool) => [tool.name, tool]));
    expect(tools.get('navigate')?.description).toContain('url takes precedence');
    expect(tools.get('network')?.description).toContain('seq takes precedence');
    expect(tools.get('wait')?.description).toContain('exactly one');
    for (const { name } of BROWSER_TOOLS)
      expect(() => toolRegistry.get(`browser.${name}`)).toThrow();
  });

  it('exposes question and plan dependency constraints omitted by JSON Schema', async () => {
    expect((await definition('human.ask')).detail).toContain('Question IDs must be unique');
    expect((await definition('plan.propose')).detail).toContain('earlier steps');
    const askSchema = toolRegistry.get('human.ask').inputSchema!;
    const question = { id: 'choice', type: 'single_select', label: 'Choose', options: [{ value: 'a', label: 'A' }] };
    expect(askSchema.safeParse({ title: 'Choice', questions: [{ ...question, recommended: ['a'] }] }).success).toBe(true);
    expect(askSchema.safeParse({ title: 'Choice', questions: [{ ...question, recommended: ['b'] }] }).success).toBe(false);
    expect(askSchema.safeParse({ title: 'Choice', questions: [question, question] }).success).toBe(false);
    const plan = { title: 'Plan', objective: 'Do work', acceptanceCriteria: ['Done'], steps: [
      { id: 'first', title: 'First', description: 'First step' },
      { id: 'second', title: 'Second', description: 'Second step', dependsOn: ['first'] },
    ] };
    const planSchema = toolRegistry.get('plan.propose').inputSchema!;
    expect(planSchema.safeParse(plan).success).toBe(true);
    expect(planSchema.safeParse({ ...plan, steps: [...plan.steps].reverse() }).success).toBe(false);
    const independent = planSchema.parse({ ...plan, humanAcceptanceCriteria: ['User approves the result'] });
    expect(independent).toMatchObject({
      humanAcceptanceCriteria: ['User approves the result'],
      acceptanceCriteria: ['Done'],
    });
    expect(planSchema.safeParse({ ...plan, humanAcceptanceCriteria: ['Done'] }).success).toBe(true);
    expect(planSchema.safeParse({ ...plan, humanAcceptanceCriteria: ['   '] }).success).toBe(false);
    expect(planSchema.safeParse({ ...plan, humanAcceptanceCriteria: Array(31).fill('Review') }).success).toBe(false);
    expect(planSchema.safeParse({ ...plan, acceptanceCriteria: ['Done', 'Done'] }).success).toBe(false);
    expect((await definition('plan.propose')).detail).toContain('entries missing from acceptanceCriteria are appended');
    expect((await definition('plan.propose')).schema).toMatchObject({ properties: {
      humanAcceptanceCriteria: { description: expect.stringContaining('appended to it') },
    } });
  });

  it('requires the search query and does not warn against supported hyphen patterns', async () => {
    const rg = await definition('rg');
    expect(rg.description).not.toContain('never begin');
    expect(rg.schema).toMatchObject({
      required: expect.arrayContaining(['query']),
      properties: {
        limit: { description: expect.stringContaining('effective cap 200') },
        query: { description: expect.stringContaining('Leading hyphens') },
      },
    });
    expect((rg.schema as { properties: object }).properties).not.toHaveProperty('mode');
    expect((rg.schema as { properties: object }).properties).not.toHaveProperty('pattern');
    const rgSchema = toolRegistry.get('rg').inputSchema!;
    expect(rgSchema.safeParse({ query: '--color' }).success).toBe(true);
    expect(rgSchema.safeParse({}).success).toBe(false);
    expect(rgSchema.safeParse({ mode: 'files', pattern: '**/*.ts' }).success).toBe(false);
    const glob = await definition('file.glob');
    expect(glob.schema).toMatchObject({ required: ['actionTitle', 'pattern'] });
  });

  it('bounds an oversize limit instead of rejecting the call', async () => {
    
    const cases: [string, Record<string, unknown>, number][] = [
      ['rg', { query: 'tool', limit: 500 }, 200],
      ['code.result', { executionId: 'exec_1', limit: 3000 }, 2000],
      ['context.read', { kind: 'message', id: 'message_1', limit: 13000 }, 12000],
      ['webSearch', { query: 'release notes', limit: 25 }, 10],
      ['media.list', { limit: 250 }, 100],
    ];
    for (const [id, args, cap] of cases) {
      const schema = toolRegistry.get(id).inputSchema!;
      expect(schema.safeParse(args).success, id).toBe(true);
      const published = (await definition(id)).schema as ObjectSchema;
      expect(published.properties.limit.description, id).toEqual(expect.stringContaining(String(cap)));
    }
  });

  it('exposes image adapter conditions before execution', async () => {
    const image = await definition('media.generate');
    expect(image.schema).toMatchObject({ properties: {
      api: { description: expect.stringContaining('responses requires n=1') },
      size: { description: expect.stringContaining('655360-8294400') },
      partialImages: { description: expect.stringContaining('rejected by Native adapters or stream=false') },
      aspectRatio: { description: expect.stringContaining('Images/Responses reject') },
    } });
    expect(image.detail).toContain('smaller than 50 MB');
    const schema = toolRegistry.get('media.generate').inputSchema!;
    expect(schema.safeParse({ prompt: 'Draw a leaf', size: '1024x1024' }).success).toBe(true);
    expect(schema.safeParse({ prompt: 'Draw a leaf', size: '1024x0' }).success).toBe(false);
  });

  it('describes the actual batch search input shape', async () => {
    const web = await definition('webSearch');
    expect(web.detail).toContain('array of 1-5 query strings');
    const schema = toolRegistry.get('webSearch').inputSchema!;
    expect(schema.safeParse({ queries: ['first', 'second'], domains: ['example.com'] }).success).toBe(true);
    expect(schema.safeParse({ query: 'first', queries: ['second'] }).success).toBe(false);
    expect(schema.safeParse({ queries: [{ query: 'first', limit: 2 }] }).success).toBe(false);
    expect(schema.safeParse({ query: 'first', domains: ['https://example.com'] }).success).toBe(false);
  });

  it('keeps subagent lifecycle arguments an object schema with per-action rules', async () => {
    const lifecycle = await definition('subagent.lifecycle');
    expect(lifecycle.detail).toContain('start requires prompt');
    expect(lifecycle.schema).toMatchObject({
      type: 'object',
      properties: { childSessionId: { type: 'string' }, timeoutMs: { type: 'integer' } },
    });
    const schema = toolRegistry.get('subagent.lifecycle').inputSchema!;
    for (const input of [
      { action: 'start', prompt: 'Investigate the failing test' },
      { action: 'start', prompt: 'Investigate', profile: { access: 'read-only', thinkingMode: 'deep' }, name: 'Scout' },
      { action: 'list' },
      { action: 'inspect', childSessionId: 'child' },
      { action: 'wait', childSessionId: 'child', timeoutMs: 1_000 },
      { action: 'message', childSessionId: 'child', message: 'Continue' },
      { action: 'terminate', childSessionId: 'child', reason: 'User asked to stop' },
    ])
      expect(schema.safeParse(input).success, JSON.stringify(input)).toBe(true);
    for (const input of [
      {},
      { action: 'start' },
      { action: 'start', prompt: 'Investigate', childSessionId: 'child' },
      { action: 'list', childSessionId: 'child' },
      { action: 'inspect' },
      { action: 'inspect', childSessionId: 'child', prompt: 'Investigate' },
      { action: 'message', childSessionId: 'child' },
      { action: 'wait', childSessionId: 'child', timeoutMs: 30_001 },
      { action: 'nope', childSessionId: 'child' },
    ])
      expect(schema.safeParse(input).success, JSON.stringify(input)).toBe(false);
  });
});
