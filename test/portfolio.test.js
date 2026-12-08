// @ts-check
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isoDate } from '../src/lifecycle.js';
import { buildPortfolio, findApps, forAudience, formatPortfolioMarkdown, formatPortfolioText, QUESTIONS } from '../src/portfolio.js';
import { loadStandards, PLATFORM_ROOT } from '../src/standards.js';
import { BASE_FILES, cleanUp, makeApp, tempDir } from './fixture.js';

after(cleanUp);

const ago = (/** @type {number} */ days) => isoDate(new Date(Date.now() - days * 86_400_000));
const recent = { lifecycle: { createdOn: ago(400), recertifiedOn: ago(20) } };

/**
 * Copies fixture apps into one folder, as a portfolio of repos.
 * @param {Record<string, Parameters<typeof makeApp>[0]>} apps
 */
function portfolioOf(apps) {
  const root = tempDir();
  for (const [name, opts] of Object.entries(apps)) {
    const app = makeApp({ ...opts, manifest: opts?.manifest === null ? null : { ...opts?.manifest, app: name } });
    cpSync(app, path.join(root, name), { recursive: true });
  }
  return root;
}

describe('chp portfolio', () => {
  /** @type {string} */
  let root;
  /** @type {ReturnType<typeof buildPortfolio>} */
  let p;

  before(() => {
    root = portfolioOf({
      'clean-app': { manifest: { ...recent, owner: 'pat@example.edu' } },
      'leaky-app': { manifest: { ...recent, owner: 'pat@example.edu' }, files: { 'src/server.js': `${BASE_FILES['src/server.js']}\nconst key = 'CHPDEMO-ABCD1234EFGH5678';\n` } },
      'people-app': {
        manifest: {
          ...recent,
          owner: 'pat@example.edu',
          businessUnit: 'People',
          tier: 'T2',
          personalInfo: true,
          dataSources: [{ connector: 'staff-directory', access: 'read' }],
          retention: { class: 'Admin 7y' },
          privacyAssessment: { ref: 'PTA-9', status: 'submitted' },
        },
      },
      'late-app': { manifest: { owner: 'pat@example.edu', lifecycle: { createdOn: ago(600), recertifiedOn: ago(400) } } },
      'pricey-app': {
        manifest: {
          ...recent,
          aiUse: { enabled: true, endpoint: 'example.openai.azure.com', purpose: 'Summaries', humanReview: true, disclosedToUsers: true },
          cost: { users: 50, ai: { requestsPerDay: 2000, tokensPerRequest: 4000 } },
        },
      },
      'old-sandbox': { manifest: { criticality: 'personal', tier: 'T0', lifecycle: { createdOn: ago(60) } } },
      'broken-app': { manifest: null, files: { 'app.manifest.yaml': 'app: broken-app\ntier: T9\n' } },
    });
    mkdirSync(path.join(root, 'not-an-app'));
    writeFileSync(path.join(root, 'notes.txt'), 'not an app either');
    p = buildPortfolio(root);
  });

  it('finds each app folder, or a single app', () => {
    const found = findApps(root).map((d) => path.basename(d));
    assert.deepEqual(found, ['broken-app', 'clean-app', 'late-app', 'leaky-app', 'old-sandbox', 'people-app', 'pricey-app']);
    const one = makeApp();
    assert.deepEqual(findApps(one), [path.resolve(one)]);
  });

  it('answers every question in a sentence', () => {
    for (const q of QUESTIONS) assert.ok(p.answers[q.id].answer.length > 20, q.id);
    assert.equal(p.apps.length, 6);
    assert.match(p.answers.inventory.answer, /^6 apps across 2 business units: 1 Sandbox, 4 Team, 1 Department\. .*1 more folder has a manifest that can't be read/);
  });

  it('says which apps would not pass today, and why', () => {
    const c = p.answers.compliance;
    assert.deepEqual(c.notReady.map((x) => x.app).sort(), ['leaky-app', 'people-app']);
    assert.deepEqual(c.unreadable.map((u) => u.dir), ['broken-app']);
    assert.match(c.answer, /^4 of 7 apps pass every check/);
    assert.match(c.answer, /leaky-app \(secrets\)/);
    assert.match(c.answer, /broken-app \(manifest can't be read\)/);
    assert.deepEqual(c.warnings.map((x) => x.app).sort(), ['late-app', 'old-sandbox', 'pricey-app']);
  });

  it('shows where personal information is and which privacy assessments are waiting', () => {
    const d = p.answers.data;
    assert.deepEqual(d.apps.map((x) => x.app), ['people-app']);
    assert.match(d.answer, /people-app \(submitted\) is still waiting and can't merge until approved/);
    assert.deepEqual(d.connectors.map((c) => [c.connector, c.apps.map((x) => x.app)]), [['staff-directory', ['people-app']]]);
  });

  it('flags late reviews, expired sandboxes and people who own too much', () => {
    const o = p.answers.ownership;
    assert.deepEqual(o.overdue, ['late-app']);
    assert.deepEqual(o.expired, ['old-sandbox']);
    assert.deepEqual(
      o.keyPeople.map((k) => [k.person, k.owns.length, k.backs.length]),
      [
        ['backup@example.edu', 0, 6],
        ['pat@example.edu', 4, 0],
      ],
    );
    assert.match(o.answer, /Recertification is overdue for late-app \(due /);
    assert.match(o.answer, /pat@example\.edu is owner or backup for 4 apps, a key-person risk/);
  });

  it('totals the cost, names who is over budget and who should move to a supported team', () => {
    const c = p.answers.cost;
    const sum = p.apps.reduce((s, a) => s + a.cost.monthlyAud, 0);
    assert.ok(Math.abs(c.monthlyAud - sum) < 0.01);
    assert.deepEqual(c.overBudget.map((x) => x.app), ['pricey-app']);
    assert.ok(c.aiAud > 0);
    assert.match(c.answer, /pricey-app is A\$[\d.,]+ over its budget/);
    assert.deepEqual(p.answers.graduation.apps.map((x) => x.app), ['pricey-app']);
  });

  it('shows evidence control by control', () => {
    const rows = Object.fromEntries(p.answers.evidence.controls.map((r) => [r.control, r]));
    assert.deepEqual(rows.C03.failing, ['leaky-app']);
    assert.deepEqual(rows.C07.failing, ['people-app']);
    assert.equal(rows.C14.applies, 1, 'the AI control applies only to the AI app');
    assert.equal(rows.C01.failing.length, 0);
  });

  it('writes text and Markdown, whole or one question', () => {
    const text = formatPortfolioText(p);
    for (const q of QUESTIONS) assert.ok(text.includes(q.question), q.id);
    assert.match(text, /Not measured yet/);
    const md = formatPortfolioMarkdown(p, { question: 'cost' });
    assert.match(md, /^# CHP portfolio/);
    assert.match(md, /## What do the apps cost, who pays, and is any over budget\?/);
    assert.match(md, /\| Business unit \| Cost centres \| Apps \| Per month \| Budget \|/);
    assert.ok(!md.includes('Who owns'), 'only the question asked');
    assert.ok(!md.includes(QUESTIONS[0].question));
  });

  it('tells the cloud team where apps run and what they would use flat out', () => {
    const { platform, tiers } = loadStandards();
    const e = p.answers.estate;
    assert.deepEqual(
      e.landingZones.map((z) => [z.landingZone, z.apps.length]),
      [
        [tiers.T0.landingZone, 1],
        [tiers.T1.landingZone, 4],
        [tiers.T2.landingZone, 1],
      ],
    );
    assert.ok(e.answer.startsWith(`6 apps would run in one shared environment (${platform.hosting.containerAppsEnvironment} in ${platform.allowedRegions[0]})`));
    assert.match(e.answer, /Every app carries the 5 required tags/);
    assert.deepEqual(e.untagged, []);

    const c = p.answers.capacity;
    const r = platform.hosting.replica;
    assert.deepEqual(c.peak, { vcpu: 6 * r.maxReplicas * r.cpu, memoryGi: 6 * r.maxReplicas * r.memoryGi });
    assert.ok(c.flatOutAud > c.hostingExpectedAud, 'flat out costs more than expected use');
    assert.equal(c.apps.length, 6);
    assert.match(c.answer, /Flat out all month, hosting would cost at most A\$[\d.,]+ a month/);
  });

  it('says what a change of cloud would touch and what the cloud team should do', () => {
    const { tiers } = loadStandards();
    const pt = p.answers.portability;
    assert.ok(pt.modules.includes('azure-container-app') && pt.modules.includes('google-cloud-run'));
    assert.deepEqual(pt.aiEndpoints, [{ endpoint: 'example.openai.azure.com', apps: ['pricey-app'] }]);
    assert.deepEqual(pt.signInSpread, []);
    assert.match(pt.answer, /one-file change in each/);

    const a = p.answers.actions;
    assert.deepEqual(
      a.actions.map((x) => [x.action, x.apps]),
      [
        ['Delete or promote expired sandboxes', ['old-sandbox']],
        ['Check apps estimated over budget', ['pricey-app']],
        ['Plan a handover to a supported team', ['pricey-app']],
        ['Chase overdue recertifications', ['late-app']],
      ],
    );
    assert.ok(a.answer.startsWith(`4 things this month: delete or promote old-sandbox (an expired sandbox in ${tiers.T0.landingZone});`));
  });

  it('names apps that read sign-in outside src/auth.js', () => {
    const { signInHeader } = loadStandards().platform.hosting;
    const spread = buildPortfolio(
      portfolioOf({ 'spread-app': { manifest: recent, files: { 'src/server.js': `${BASE_FILES['src/server.js']}\nconst who = (req) => req.headers['${signInHeader}'];\n` } } }),
    );
    assert.deepEqual(spread.answers.portability.signInSpread, [{ app: 'spread-app', files: ['src/server.js'] }]);
    assert.match(spread.answers.portability.answer, /spread-app reads it in src\/server\.js as well as src\/auth\.js/);
    assert.deepEqual(
      spread.answers.actions.actions.map((x) => x.action),
      ['Keep sign-in in src/auth.js'],
    );
  });

  it('shows one audience at a time', () => {
    const cloud = forAudience(p, 'cloud');
    assert.deepEqual(
      cloud.questions.map((q) => q.id),
      ['estate', 'capacity', 'portability', 'actions'],
    );
    assert.ok(cloud.notYetMeasured.length && cloud.notYetMeasured.every((n) => n.audience === 'cloud'));
    const text = formatPortfolioText(cloud);
    assert.match(text, /^CHP portfolio · cloud team view · 7 apps/);
    assert.match(text, /^1\. Where will these apps run/m);
    assert.ok(!text.includes(QUESTIONS[0].question));
    assert.equal(forAudience(p, 'leaders').questions.length, 7);
  });

  it('runs from the CLI', () => {
    const chp = path.join(PLATFORM_ROOT, 'bin', 'chp.js');
    const out = JSON.parse(execFileSync(process.execPath, [chp, 'portfolio', root, '--format', 'json', '--question', 'graduation'], { encoding: 'utf8' }));
    assert.equal(out.question.id, 'graduation');
    assert.deepEqual(out.apps.map((/** @type {{ app: string }} */ x) => x.app), ['pricey-app']);
    const text = execFileSync(process.execPath, [chp, 'portfolio', root], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    assert.match(text, /^CHP portfolio · 7 apps/);
    const cloud = JSON.parse(execFileSync(process.execPath, [chp, 'portfolio', root, '--format', 'json', '--audience', 'cloud'], { encoding: 'utf8' }));
    assert.deepEqual(Object.keys(cloud.answers), ['estate', 'capacity', 'portability', 'actions']);
  });
});
