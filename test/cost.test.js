// @ts-check
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { runChecks } from '../src/checks.js';
import { estimateCost, formatCost } from '../src/cost.js';
import { validateManifest } from '../src/manifest.js';
import { loadStandards, PLATFORM_ROOT } from '../src/standards.js';
import { BASE_MANIFEST, cleanUp, makeApp } from './fixture.js';

after(cleanUp);

/** @param {ReturnType<typeof estimateCost>} e @param {string} id */
const line = (e, id) => {
  const l = e.lines.find((x) => x.id === id);
  assert.ok(l, `no ${id} line`);
  return l.aud;
};

/** @param {ReturnType<typeof runChecks>} report */
const costResult = (report) => {
  const r = report.results.find((x) => x.id === 'cost');
  assert.ok(r);
  return r;
};

describe('cost estimate', () => {
  it('prices a default app at a few dollars, within the tier budget', () => {
    const e = estimateCost(BASE_MANIFEST, { tier: 'T1' });
    // 2 busy hours x 22 working days at 0.25 vCPU and 0.5 GiB, scaled to zero otherwise.
    assert.equal(line(e, 'hosting'), 2.51);
    assert.equal(line(e, 'requests'), 0.01);
    assert.equal(line(e, 'logs'), 0.34);
    assert.equal(line(e, 'ai'), 0);
    assert.equal(e.totalAud, 2.86);
    assert.deepEqual(e.budget, { aud: 20, source: 'tier' });
    assert.equal(e.withinBudget, true);
    assert.equal(e.assumptions.fromManifest, false);
  });

  it('prices AI tokens and says the rate is a placeholder', () => {
    const e = estimateCost(
      { ...BASE_MANIFEST, aiUse: { enabled: true }, cost: { ai: { requestsPerDay: 2000, tokensPerRequest: 3000 } } },
      { tier: 'T1' },
    );
    // 132 million tokens a month at US$1 per million, A$1.507 per US$.
    assert.equal(line(e, 'ai'), 198.92);
    assert.equal(e.withinBudget, false);
    assert.equal(e.overByAud, Math.round((e.totalAud - 20) * 100) / 100);
    assert.ok(e.notes.some((n) => /placeholder/.test(n)));
  });

  it('leaves declared but unestimated AI out of the total and says so', () => {
    const e = estimateCost({ ...BASE_MANIFEST, aiUse: { enabled: true } }, { tier: 'T1' });
    assert.equal(line(e, 'ai'), 0);
    assert.ok(e.notes.some((n) => /not estimated/.test(n)));
    assert.match(formatCost(e), /Not estimated: add cost\.ai/);
  });

  it('uses an approved budget from the manifest instead of the tier', () => {
    const e = estimateCost({ ...BASE_MANIFEST, cost: { budget: { monthlyAud: 300, approvalRef: 'FIN-2026-014' } } }, { tier: 'T1' });
    assert.deepEqual(e.budget, { aud: 300, source: 'manifest', approvalRef: 'FIN-2026-014' });
    assert.match(formatCost(e), /within the agreed budget of A\$300 \(FIN-2026-014\)/);
  });

  it('needs an approval reference for a budget override', () => {
    const { valid, errors } = validateManifest({ ...BASE_MANIFEST, cost: { budget: { monthlyAud: 300 } } });
    assert.equal(valid, false);
    assert.ok(errors.includes("cost.budget: missing 'approvalRef'"), errors.join('\n'));
  });
});

describe('cost check (C18)', () => {
  it('shows the estimate in the summary', () => {
    const r = costResult(runChecks(makeApp(), { stage: 'pr' }));
    assert.equal(r.status, 'pass');
    assert.match(r.summary, /Cost centre CC-1234; .*estimate A\$2\.86\/month of A\$20 budget/);
  });

  it('warns, but does not block, when the estimate is over budget', () => {
    const report = runChecks(makeApp({ manifest: { cost: { users: 500, requestsPerUserPerDay: 100, busyHoursPerDay: 24 } } }), { stage: 'pr' });
    const r = costResult(report);
    assert.equal(r.status, 'warn');
    assert.match(r.findings[0].message, /over the T1 Team budget of A\$20/);
    assert.match(r.fix ?? '', /cost\.budget/);
    assert.equal(report.ok, true);
  });
});

describe('chp cost', () => {
  const cli = (/** @type {string[]} */ ...args) => execFileSync(process.execPath, [path.join(PLATFORM_ROOT, 'bin', 'chp.js'), 'cost', ...args], { encoding: 'utf8' });

  it('prints a readable estimate and JSON', () => {
    const dir = makeApp({ manifest: { cost: { users: 40, requestsPerUserPerDay: 30, busyHoursPerDay: 3 } } });
    assert.match(cli(dir), /estimated A\$\d+\.\d\d a month, within the T1 Team budget of A\$20/);
    const e = JSON.parse(cli(dir, '--format', 'json'));
    assert.equal(e.app, 'fixture-app');
    assert.equal(e.assumptions.users, 40);
    assert.equal(e.assumptions.fromManifest, true);
    assert.deepEqual(e.lines.map((/** @type {{ id: string }} */ l) => l.id), ['hosting', 'requests', 'logs', 'ai']);
  });
});

describe('hosting defaults', () => {
  it('match the replica size the deploy job uses', () => {
    const { replica } = loadStandards().platform.hosting;
    const pipeline = readFileSync(path.join(PLATFORM_ROOT, '.github', 'workflows', 'app-pipeline.yml'), 'utf8');
    const flags = /--min-replicas (\d+) --max-replicas (\d+) --cpu ([\d.]+) --memory ([\d.]+)Gi/.exec(pipeline);
    assert.ok(flags, 'deploy step sets replica flags');
    assert.deepEqual(flags.slice(1).map(Number), [replica.minReplicas, replica.maxReplicas, replica.cpu, replica.memoryGi]);
  });
});
