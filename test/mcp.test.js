// @ts-check
import assert from 'node:assert/strict';
import { cpSync, existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import YAML from 'yaml';
import { runChecks } from '../src/checks.js';
import { platformLaunch } from '../src/agentpack.js';
import { loadStandards, PLATFORM_ROOT } from '../src/standards.js';
import { BASE_MANIFEST, cleanUp, makeApp, tempDir } from './fixture.js';

/** @type {Client} */
let client;
const stateDir = tempDir();
const templateDir = makeApp();

before(async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(PLATFORM_ROOT, 'bin', 'chp-mcp.js')],
    env: { ...process.env, CHP_STATE_DIR: stateDir, CHP_TEMPLATE_DIR: templateDir, CHP_LAUNCH_MODE: 'local' },
    stderr: 'pipe',
  });
  client = new Client({ name: 'chp-test', version: '0.0.0' });
  await client.connect(transport);
});

after(async () => {
  await client?.close();
  cleanUp();
});

/**
 * @param {string} name
 * @param {Record<string, unknown>} [args]
 */
async function call(name, args = {}) {
  const res = /** @type {{ content: { type: string, text: string }[], isError?: boolean }} */ (await client.callTool({ name, arguments: args }));
  const text = res.content[0].text;
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { text, json, isError: Boolean(res.isError) };
}

describe('chp MCP server', () => {
  it('lists the platform tools and gives agents instructions', async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [
      'check_repo', 'derive_tier', 'estimate_cost', 'explain_control', 'get_applicable_controls', 'get_intake_questions', 'get_portfolio',
      'list_connectors', 'refresh_agent_pack', 'request_connector_access', 'scaffold_app',
    ]);
    assert.match(client.getInstructions() ?? '', /check_repo/);
  });

  it('derives a tier from intake answers', async () => {
    const { json } = await call('derive_tier', { audience: 'internal-staff', personalInfo: true, dataSources: [{ connector: 'staff-directory', access: 'read' }] });
    assert.equal(json.tier, 'T2');
    assert.ok(json.controls.some((/** @type {string} */ c) => c.startsWith('C07')));
    assert.ok(json.approvals.length > 0);
  });

  it('estimates cost at intake and for an existing app', async () => {
    const intake = await call('estimate_cost', { tier: 'T2', cost: { users: 300, requestsPerUserPerDay: 10, busyHoursPerDay: 8 } });
    assert.equal(intake.isError, false, intake.text);
    assert.deepEqual(intake.json.budget, { aud: 50, source: 'tier' });
    assert.match(intake.json.report, /within the T2 Department budget of A\$50/);
    const existing = await call('estimate_cost', { dir: makeApp() });
    assert.equal(existing.json.totalAud, 2.86);
    assert.equal((await call('estimate_cost', {})).isError, true);
  });

  it('explains controls and rejects unknown ones', async () => {
    assert.equal((await call('explain_control', { id: 'c03' })).json.title, 'No secrets in code');
    assert.equal((await call('explain_control', { id: 'C99' })).isError, true);
  });

  it('lists connectors with usage hints', async () => {
    const { json } = await call('list_connectors');
    const staff = json.find((/** @type {any} */ c) => c.id === 'staff-directory');
    assert.match(staff.usage, /connectors\.staffDirectory\.read\(\)/);
  });

  it('handles access requests: pre-approved, pending and invalid', async () => {
    const pre = await call('request_connector_access', { app: 'x', connector: 'staff-directory', access: 'read', justification: 'j', requestedBy: 'a@example.edu' });
    assert.equal(pre.json.status, 'pre-approved');
    const pending = await call('request_connector_access', { app: 'x', connector: 'finance-ledger', access: 'read', justification: 'Budget dashboard', requestedBy: 'a@example.edu' });
    assert.equal(pending.json.status, 'pending');
    assert.match(pending.json.ref, /^CAR-\d{8}-[0-9A-F]{4}$/);
    assert.match(readFileSync(path.join(stateDir, 'access-requests.jsonl'), 'utf8'), new RegExp(pending.json.ref));
    assert.equal((await call('request_connector_access', { app: 'x', connector: 'nope', access: 'read', justification: 'j', requestedBy: 'a@example.edu' })).isError, true);
  });

  it('answers portfolio questions, whole, one question or one app', async () => {
    const root = tempDir();
    cpSync(makeApp({ manifest: { app: 'one-app' } }), path.join(root, 'one-app'), { recursive: true });
    cpSync(makeApp({ manifest: { app: 'two-app', businessUnit: 'Finance' } }), path.join(root, 'two-app'), { recursive: true });
    const all = await call('get_portfolio', { dir: root });
    assert.equal(all.json.apps, 2);
    assert.deepEqual(
      all.json.answers.map((/** @type {{ id: string }} */ a) => a.id),
      ['inventory', 'data', 'compliance', 'ownership', 'cost', 'graduation', 'evidence', 'estate', 'capacity', 'portability', 'actions'],
    );
    const cloud = await call('get_portfolio', { dir: root, audience: 'cloud' });
    assert.deepEqual(
      cloud.json.answers.map((/** @type {{ id: string }} */ a) => a.id),
      ['estate', 'capacity', 'portability', 'actions'],
    );
    assert.match(all.json.answers[0].answer, /^2 apps across 2 business units/);
    const cost = await call('get_portfolio', { dir: root, question: 'cost' });
    assert.equal(cost.json.byBusinessUnit.length, 2);
    assert.match(cost.json.askedBy, /financial/);
    const one = await call('get_portfolio', { dir: root, app: 'two-app' });
    assert.equal(one.json.businessUnit, 'Finance');
    assert.equal((await call('get_portfolio', { dir: root, app: 'nope' })).isError, true);
    assert.match(client.getInstructions() ?? '', /get_portfolio/);
  });

  it('checks a repo', async () => {
    const { text } = await call('check_repo', { dir: makeApp(), stage: 'pr' });
    assert.match(text, /✔ Ready/);
  });

  it('scaffolds a new app with the derived tier and the agent pack', async () => {
    const parentDir = tempDir();
    const { json, isError, text } = await call('scaffold_app', {
      parentDir,
      ...BASE_MANIFEST,
      app: 'staff-finder',
      description: 'Find the right person to contact in other departments.',
      personalInfo: true,
      dataSources: [{ connector: 'staff-directory', access: 'read' }],
      retention: { class: 'Administrative records - 7 years' },
      tier: undefined,
    });
    assert.equal(isError, false, text);
    assert.equal(json.tier, 'T2');
    const dir = path.join(parentDir, 'staff-finder');
    const manifest = YAML.parse(readFileSync(path.join(dir, 'app.manifest.yaml'), 'utf8'));
    assert.equal(manifest.tier, 'T2');
    assert.deepEqual(manifest.privacyAssessment, { status: 'not-started' });
    for (const f of ['AGENTS.md', 'CLAUDE.md', '.mcp.json', '.vscode/mcp.json', '.cursor/rules/chp.mdc', '.github/copilot-instructions.md', '.claude/skills/chp-new-app/SKILL.md', '.github/skills/chp-go-live/SKILL.md']) {
      assert.ok(existsSync(path.join(dir, f)), f);
    }
    assert.match(readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), /T2 Department/);
    const mcp = JSON.parse(readFileSync(path.join(dir, '.mcp.json'), 'utf8'));
    assert.equal(mcp.mcpServers.chp.command, 'node');

    // A fresh app passes locally, with only the privacy assessment outstanding.
    const report = runChecks(dir, { stage: 'local' });
    assert.equal(report.ok, true);
    assert.deepEqual(report.results.filter((r) => r.status === 'warn').map((r) => r.id), ['privacy']);
  });

  it('points new apps at the platform repo on GitHub by default', () => {
    const launch = platformLaunch('github');
    const repo = loadStandards().platform.platformRepo;
    assert.deepEqual([launch.command, ...launch.args], ['npx', '-y', '-p', `github:${repo}`, 'chp-mcp']);
    assert.equal(launch.check, `npx -y -p github:${repo} chp check .`);
  });

  it('refuses to scaffold an invalid manifest', async () => {
    const { isError, text } = await call('scaffold_app', { parentDir: tempDir(), ...BASE_MANIFEST, owner: 'someone@gmail.com', app: 'Bad Name' });
    assert.equal(isError, true);
    assert.match(text, /app:/);
  });
});
