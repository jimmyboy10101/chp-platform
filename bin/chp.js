#!/usr/bin/env node
// @ts-check
// chp: the Citizen Hosting Pipeline CLI. Developers, agents and the pipeline
// all run these same commands.

import path from 'node:path';
import { parseArgs } from 'node:util';
import { writeAgentPack } from '../src/agentpack.js';
import { runChecks } from '../src/checks.js';
import { estimateCost, formatCost } from '../src/cost.js';
import { loadManifest, resourceTags, tierSummary } from '../src/manifest.js';
import { formatGithub, formatText, useColour } from '../src/report.js';
import { scaffoldApp } from '../src/scaffold.js';
import { controlsForTier, getControl, loadStandards, TIERS } from '../src/standards.js';

const HELP = `chp: Citizen Hosting Pipeline

Usage
  chp check [dir] [--stage local|pr|deploy] [--format text|json|github]
      Run every check that applies to the app's tier. Exit code 1 if any fail.
  chp tier [dir] [--format text|json|value]
      Show the declared and derived tier and why.
  chp cost [dir] [--format text|json]
      Estimate the app's monthly cost (hosting, requests, logs, AI) against its budget.
  chp controls [--tier T0..T3] [--ai] [--format text|json]
      List the controls that apply at a tier.
  chp explain <control-id>
      Show one control: statement, sources, how it's advised, gated and enforced.
  chp connectors [--format text|json]
      List the approved data connections.
  chp tags [dir]
      Print the resource tags for the deploy step as JSON.
  chp agent-pack [dir] [--mcp local|github]
      Write AGENTS.md, CLAUDE.md, Copilot and Cursor rules, skills and MCP config.
  chp new <app-name> --description <text> --owner <email> --backup-owner <email>
          --business-unit <name> --cost-centre <code> [--audience internal-staff|internal-all|external]
          [--classification public|internal|sensitive|highly-sensitive] [--personal-info]
          [--criticality personal|team|department|enterprise] [--archetype web-app]
          [--connector id:read|write]... [--retention <class>] [--dir <parent>] [--template <dir>] [--mcp local|github]
      Create a new app from the template.
`;

const options = /** @type {const} */ ({
  stage: { type: 'string' },
  format: { type: 'string' },
  tier: { type: 'string' },
  ai: { type: 'boolean' },
  mcp: { type: 'string' },
  dir: { type: 'string' },
  template: { type: 'string' },
  description: { type: 'string' },
  owner: { type: 'string' },
  'backup-owner': { type: 'string' },
  'business-unit': { type: 'string' },
  'cost-centre': { type: 'string' },
  audience: { type: 'string' },
  classification: { type: 'string' },
  'personal-info': { type: 'boolean' },
  criticality: { type: 'string' },
  archetype: { type: 'string' },
  connector: { type: 'string', multiple: true },
  retention: { type: 'string' },
  'no-git': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
});

/** @param {string} message */
function usage(message) {
  process.stderr.write(`chp: ${message}\n\nRun chp --help for usage.\n`);
  process.exit(2);
}

/**
 * @param {string | undefined} value
 * @param {string[]} allowed
 * @param {string} name
 */
function oneOf(value, allowed, name) {
  if (value !== undefined && !allowed.includes(value)) usage(`--${name} must be one of ${allowed.join(', ')}`);
  return value;
}

let parsed;
try {
  parsed = parseArgs({ args: process.argv.slice(2), options, allowPositionals: true, strict: true });
} catch (err) {
  usage(/** @type {Error} */ (err).message);
}
const { values: v, positionals } = /** @type {NonNullable<typeof parsed>} */ (parsed);
const [command, arg] = positionals;

if (v.help || !command) {
  process.stdout.write(HELP);
  process.exit(command || v.help ? 0 : 2);
}

const print = (/** @type {string} */ s) => process.stdout.write(`${s}\n`);
const json = (/** @type {unknown} */ x) => print(JSON.stringify(x, null, 2));

switch (command) {
  case 'check': {
    const stage = /** @type {'local' | 'pr' | 'deploy'} */ (oneOf(v.stage, ['local', 'pr', 'deploy'], 'stage') ?? 'local');
    const format = oneOf(v.format, ['text', 'json', 'github'], 'format') ?? 'text';
    const report = runChecks(arg ?? '.', { stage });
    if (format === 'json') json(report);
    else if (format === 'github') print(formatGithub(report));
    else print(formatText(report, { colour: useColour() }));
    process.exit(report.ok ? 0 : 1);
  }

  case 'tier': {
    const format = oneOf(v.format, ['text', 'json', 'value'], 'format') ?? 'text';
    const dir = path.resolve(arg ?? '.');
    const loaded = loadManifest(dir);
    if (!loaded.found || loaded.errors.length) {
      process.stderr.write(`chp: ${loaded.errors.join('\n')}\n`);
      process.exit(1);
    }
    const t = tierSummary(loaded.manifest);
    const tier = loadStandards().tiers[t.effective];
    if (format === 'value') print(t.effective);
    else if (format === 'json') json({ app: loaded.manifest.app, ...t, ...tier });
    else {
      print(`${loaded.manifest.app}: ${t.effective} ${tier.name}`);
      print(`  declared ${t.declared}, rules give ${t.derived}`);
      for (const r of t.reasons) print(`  · ${r.reason}`);
      print(`  landing zone ${tier.landingZone}, budget A$${tier.monthlyBudgetAud}/month`);
      if (tier.approvals.length) print(`  approvals: ${tier.approvals.join('; ')}`);
    }
    break;
  }

  case 'cost': {
    const format = oneOf(v.format, ['text', 'json'], 'format') ?? 'text';
    const loaded = loadManifest(path.resolve(arg ?? '.'));
    if (!loaded.found || loaded.errors.length) {
      process.stderr.write(`chp: ${loaded.errors.join('\n')}\n`);
      process.exit(1);
    }
    const estimate = estimateCost(loaded.manifest, { tier: tierSummary(loaded.manifest).effective });
    if (format === 'json') json(estimate);
    else print(formatCost(estimate, { colour: useColour() }));
    break;
  }

  case 'controls': {
    const tier = oneOf(v.tier, [...TIERS], 'tier');
    const list = tier ? controlsForTier(tier, { aiUse: Boolean(v.ai) }) : loadStandards().controls;
    if (v.format === 'json') json(list);
    else {
      if (tier) print(`${list.length} controls apply at ${tier}${v.ai ? ' (AI app)' : ''}:`);
      for (const c of list) print(`${c.id}  ${c.title.padEnd(42)} ${c.appliesTo.tiers.join(',')}${c.appliesTo.when ? ` (${c.appliesTo.when})` : ''}`);
    }
    break;
  }

  case 'explain': {
    if (!arg) usage('explain needs a control id, e.g. chp explain C03');
    const c = getControl(/** @type {string} */ (arg));
    if (!c) usage(`no control ${arg}`);
    const ctl = /** @type {NonNullable<typeof c>} */ (c);
    print(`${ctl.id} ${ctl.title}`);
    print(ctl.statement);
    print('');
    print(`Applies to: ${ctl.appliesTo.tiers.join(', ')}${ctl.appliesTo.when ? ` (${ctl.appliesTo.when} only)` : ''}`);
    print(`Sources:    ${ctl.sources.join('; ')}`);
    print(`Owner:      ${ctl.owner} (${ctl.status})`);
    print('');
    print(`Advise:  ${ctl.checks.advise.guidance}${ctl.checks.advise.skill ? ` [skill ${ctl.checks.advise.skill}]` : ''}`);
    print(`Gate:    ${ctl.checks.gate.rule} [${ctl.checks.gate.tool}${ctl.checks.gate.blocking ? ', blocking' : ''}]`);
    for (const [cloud, how] of Object.entries(ctl.checks.enforce)) print(`Enforce: ${cloud}: ${how}`);
    break;
  }

  case 'connectors': {
    const { connectors } = loadStandards();
    if (v.format === 'json') json(connectors);
    else for (const c of connectors) print(`${c.id.padEnd(18)} ${c.access.join('/').padEnd(11)} pre-approved: ${c.preApproved.join('/') || 'none'}${c.personalInfo ? ' · personal info' : ''} · ${c.classification}`);
    break;
  }

  case 'tags': {
    const loaded = loadManifest(path.resolve(arg ?? '.'));
    if (!loaded.found || loaded.errors.length) {
      process.stderr.write(`chp: ${loaded.errors.join('\n')}\n`);
      process.exit(1);
    }
    json(resourceTags(loaded.manifest));
    break;
  }

  case 'agent-pack': {
    const mode = /** @type {'local' | 'github' | undefined} */ (oneOf(v.mcp, ['local', 'github'], 'mcp'));
    const result = writeAgentPack(arg ?? '.', { mode });
    print(`Agent pack written to ${result.dir} (MCP: ${result.launch.mode})`);
    for (const f of result.written) print(`  ${f}`);
    break;
  }

  case 'new': {
    if (!arg) usage('new needs an app name, e.g. chp new staff-finder');
    const required = ['description', 'owner', 'backup-owner', 'business-unit', 'cost-centre'];
    const missing = required.filter((k) => !v[/** @type {keyof typeof v} */ (k)]);
    if (missing.length) usage(`new needs ${missing.map((k) => `--${k}`).join(', ')}`);
    const manifest = {
      app: arg,
      description: v.description,
      owner: v.owner,
      backupOwner: v['backup-owner'],
      businessUnit: v['business-unit'],
      costCentre: v['cost-centre'],
      audience: v.audience ?? 'internal-staff',
      dataClassification: v.classification ?? 'internal',
      personalInfo: Boolean(v['personal-info']),
      dataSources: (v.connector ?? []).map((s) => {
        const [connector, access = 'read'] = s.split(':');
        return { connector, access };
      }),
      archetype: v.archetype ?? 'web-app',
      criticality: v.criticality ?? 'team',
      ...(v.retention ? { retention: { class: v.retention } } : {}),
    };
    try {
      const result = scaffoldApp({
        manifest,
        parentDir: v.dir ?? '.',
        templateDir: v.template,
        mode: /** @type {'local' | 'github' | undefined} */ (oneOf(v.mcp, ['local', 'github'], 'mcp')),
        git: !v['no-git'],
      });
      print(`Created ${result.app} at ${result.dir}`);
      print(`Tier ${result.tier} ${result.tierName}: ${result.reasons.join('; ')}`);
      print(`${result.controls.length} controls apply. Approvals: ${result.approvals.join('; ') || 'none'}`);
      print('');
      for (const step of result.nextSteps) print(`  → ${step}`);
    } catch (err) {
      process.stderr.write(`chp: ${/** @type {Error} */ (err).message}\n`);
      process.exit(1);
    }
    break;
  }

  default:
    usage(`unknown command ${command}`);
}
