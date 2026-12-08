// @ts-check
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { appContract, contractSchema, INFRA_DIR, platformInputs, validateContract } from '../src/infra.js';
import { loadManifest } from '../src/manifest.js';
import { loadStandards, PLATFORM_ROOT } from '../src/standards.js';
import { BASE_MANIFEST, cleanUp, makeApp } from './fixture.js';

after(cleanUp);

const chp = path.join(PLATFORM_ROOT, 'bin', 'chp.js');
const IMAGE = 'ghcr.io/example-org/fixture-app@sha256:0123456789abcdef';

/**
 * Top-level field names of the object type in a .tf file's `variable "<name>"`.
 * @param {string} text @param {string} name
 */
function objectVariableFields(text, name) {
  const start = text.indexOf(`variable "${name}"`);
  if (start < 0) return undefined;
  const open = text.indexOf('object({', start) + 'object({'.length;
  /** @type {string[]} */
  const fields = [];
  let depth = 0;
  for (const line of text.slice(open).split('\n')) {
    if (depth === 0) {
      const m = /^\s*([a-z_]+)\s*=/.exec(line);
      if (m) fields.push(m[1]);
    }
    for (const ch of line) {
      if (ch === '{' || ch === '(') depth++;
      else if (ch === '}' || ch === ')') depth--;
    }
    if (depth < 0) break;
  }
  return fields.sort();
}

/** @param {string} dir all .tf text in a folder */
const tfText = (dir) =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.tf'))
    .map((f) => readFileSync(path.join(dir, f), 'utf8'))
    .join('\n');

describe('infra inputs', () => {
  it('writes the platform variables from the standards', () => {
    const { platform, tiers } = loadStandards();
    const p = platformInputs();
    assert.equal(p.location, platform.allowedRegions[0]);
    assert.deepEqual(p.allowed_locations, platform.allowedRegions);
    assert.deepEqual(p.required_tags, platform.requiredTags);
    assert.equal(p.environment_name, platform.hosting.containerAppsEnvironment);
    assert.deepEqual(Object.keys(p.tiers), Object.keys(tiers));
    assert.deepEqual(p.tiers.T2, { name: tiers.T2.name, resource_group: tiers.T2.landingZone, environment: tiers.T2.environment });
  });

  it('only writes variables the platform root declares', () => {
    const declared = [...tfText(path.join(INFRA_DIR, 'azure', 'platform')).matchAll(/variable "(\w+)"/g)].map((m) => m[1]);
    for (const key of Object.keys(platformInputs())) assert.ok(declared.includes(key), `infra/azure/platform has no variable "${key}"`);
  });

  it('writes a valid hosting contract for an app', () => {
    const { platform } = loadStandards();
    const c = appContract(BASE_MANIFEST, { image: IMAGE });
    assert.deepEqual(validateContract(c), { valid: true, errors: [] });
    assert.equal(c.name, 'fixture-app');
    assert.equal(c.tier, 'T1');
    assert.equal(c.image, IMAGE);
    assert.equal(c.port, platform.hosting.port);
    assert.equal(c.max_replicas, platform.hosting.replica.maxReplicas);
    assert.deepEqual(c.sign_in, { required: true, public_paths: [] });
    assert.deepEqual(c.budget, { monthly_aud: 20, contacts: ['owner@example.edu', 'backup@example.edu'] });
    for (const tag of platform.requiredTags) assert.equal(typeof c.tags[tag], 'string', `tag ${tag}`);
    assert.equal(c.env.NODE_ENV, 'production');
  });

  it('points each declared connector at the gateway', () => {
    const gateway = loadStandards().platform.hosting.connectorGateway;
    const c = appContract(
      { ...BASE_MANIFEST, personalInfo: true, tier: 'T2', dataSources: [{ connector: 'staff-directory', access: 'read' }] },
      { image: IMAGE },
    );
    assert.equal(c.env.CHP_CONNECTOR_STAFF_DIRECTORY_URL, `${gateway}/staff-directory`);
    assert.equal(Object.keys(c.env).filter((k) => k.startsWith('CHP_CONNECTOR_')).length, 1);
  });

  it('uses an approved budget instead of the tier budget', () => {
    const c = appContract({ ...BASE_MANIFEST, cost: { budget: { monthlyAud: 300, approvalRef: 'FIN-2026-0001' } } }, { image: IMAGE });
    assert.equal(c.budget.monthly_aud, 300);
  });

  it('rejects a contract that breaks the schema', () => {
    const c = appContract(BASE_MANIFEST, { image: IMAGE });
    const { valid, errors } = validateContract({ ...c, name: 'Not_A_Name', extra: true });
    assert.equal(valid, false);
    assert.ok(errors.some((e) => e.startsWith('name:')));
    assert.ok(errors.some((e) => e.includes('additional properties')));
  });

  it('keeps every hosting module in step with the contract', () => {
    const schema = contractSchema();
    const expected = Object.keys(schema.properties).sort();
    const modules = readdirSync(path.join(INFRA_DIR, 'modules'));
    assert.ok(modules.length >= 2, 'at least two clouds');
    for (const m of modules) {
      const fields = objectVariableFields(tfText(path.join(INFRA_DIR, 'modules', m)), 'app');
      assert.deepEqual(fields, expected, `infra/modules/${m} variable "app" fields`);
    }
  });

  it('chp infra app prints a variables file for the template-shaped app', () => {
    const dir = makeApp();
    const out = JSON.parse(execFileSync(process.execPath, [chp, 'infra', 'app', dir, '--image', IMAGE], { encoding: 'utf8' }));
    const loaded = loadManifest(dir);
    assert.deepEqual(out, { app: appContract(loaded.manifest, { image: IMAGE }) });
  });

  it('chp infra app needs the image the pipeline built', () => {
    const r = spawnSync(process.execPath, [chp, 'infra', 'app', makeApp()], { encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--image/);
  });
});
