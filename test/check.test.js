// @ts-check
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { runChecks } from '../src/checks.js';
import { isoDate, lifecycleStatus } from '../src/lifecycle.js';
import { formatGithub, formatText } from '../src/report.js';
import { loadStandards, PLATFORM_ROOT } from '../src/standards.js';
import { BASE_FILES, cleanUp, makeApp } from './fixture.js';

after(cleanUp);

/**
 * @param {ReturnType<typeof runChecks>} report
 * @param {string} id
 */
const result = (report, id) => {
  const r = report.results.find((x) => x.id === id);
  assert.ok(r, `no result for ${id}`);
  return r;
};

/** Adds a line of code to the fixture's server. @param {string} line */
const serverWith = (line) => ({ 'src/server.js': `${BASE_FILES['src/server.js']}\n${line}\n` });

describe('chp check', () => {
  it('passes a clean T1 app', () => {
    const report = runChecks(makeApp(), { stage: 'pr' });
    const failing = report.results.filter((r) => r.status !== 'pass' && r.status !== 'skip');
    assert.deepEqual(failing.map((r) => `${r.id}: ${r.summary} ${JSON.stringify(r.findings)}`), []);
    assert.equal(report.ok, true);
    assert.equal(report.tier?.effective, 'T1');
  });

  it('fails without a manifest and skips what depends on it', () => {
    const report = runChecks(makeApp({ manifest: null }));
    assert.equal(result(report, 'manifest').status, 'fail');
    assert.equal(result(report, 'ownership').status, 'skip');
    assert.equal(report.ok, false);
  });

  describe('secrets (C03)', () => {
    it('finds a key and redacts it', () => {
      const report = runChecks(makeApp({ files: serverWith("const key = 'CHPDEMO-ABCD1234EFGH5678';") }));
      const r = result(report, 'secrets');
      assert.equal(r.status, 'fail');
      assert.equal(r.findings[0].file, 'src/server.js');
      assert.equal(r.findings[0].line, 14);
      assert.ok(!JSON.stringify(r.findings).includes('ABCD1234EFGH5678'), 'secret value must not be echoed');
    });

    it('finds generic credentials but not placeholders or env reads', () => {
      const bad = runChecks(makeApp({ files: serverWith("const client = { password: 'hunter2hunter2' };") }));
      assert.equal(result(bad, 'secrets').status, 'fail');
      const fine = runChecks(makeApp({ files: serverWith("const client = { password: '<your-password>', token: process.env.TOKEN ?? 'unset-value' };") }));
      assert.equal(result(fine, 'secrets').status, 'pass');
    });

    it('fails a committed .env file but not .env.example', () => {
      assert.equal(result(runChecks(makeApp({ files: { '.env': 'X=1\n' } })), 'secrets').status, 'fail');
      assert.equal(result(runChecks(makeApp({ files: { '.env.example': 'X=\n' } })), 'secrets').status, 'pass');
    });
  });

  describe('data access (C04) and tier (C05)', () => {
    it('fails code that uses an undeclared connector', () => {
      const report = runChecks(
        makeApp({ files: serverWith("import { connectors } from './connectors.js';\nconst people = await connectors.staffDirectory.read();") }),
      );
      const r = result(report, 'data-access');
      assert.equal(r.status, 'fail');
      assert.equal(r.findings.length, 1, JSON.stringify(r.findings));
      assert.match(r.findings[0].message, /doesn't declare staff-directory/);
    });

    it('needs personalInfo and a higher tier for the staff directory', () => {
      const report = runChecks(makeApp({ manifest: { dataSources: [{ connector: 'staff-directory', access: 'read' }] } }));
      assert.match(result(report, 'data-access').findings.map((f) => f.message).join('\n'), /personalInfo must be true/);
      assert.equal(result(report, 'tier').status, 'fail');
      assert.equal(report.tier?.effective, 'T2');
    });

    it('flags calls to unapproved hosts but allows approved ones and comments', () => {
      const bad = runChecks(makeApp({ files: serverWith("await fetch('https://api.weather-example.io/v1');") }));
      assert.match(result(bad, 'data-access').findings[0].message, /api\.weather-example\.io/);
      const fine = runChecks(makeApp({ files: serverWith("await fetch('https://graph.microsoft.com/v1.0/me'); // see https://nodejs.org/docs") }));
      assert.equal(result(fine, 'data-access').status, 'pass');
    });

    it('fails data files full of email addresses', () => {
      const csv = 'name,email\nA,a@example.edu\nB,b@example.edu\nC,c@example.edu\n';
      assert.equal(result(runChecks(makeApp({ files: { 'data/staff.csv': csv } })), 'data-access').status, 'fail');
    });

    it('warns locally and fails at pr for access that needs approval', () => {
      const app = makeApp({ manifest: { tier: 'T2', dataClassification: 'sensitive', dataSources: [{ connector: 'finance-ledger', access: 'read' }] } });
      assert.equal(result(runChecks(app, { stage: 'local' }), 'data-access').status, 'warn');
      assert.equal(result(runChecks(app, { stage: 'pr' }), 'data-access').status, 'fail');
    });
  });

  describe('privacy (C07) and records (C17)', () => {
    const t2 = { tier: 'T2', personalInfo: true, dataSources: [{ connector: 'staff-directory', access: 'read' }] };

    it('warns locally, fails at pr, passes once approved', () => {
      const pending = makeApp({ manifest: { ...t2, retention: { class: 'Admin 7y' } } });
      assert.equal(result(runChecks(pending, { stage: 'local' }), 'privacy').status, 'warn');
      assert.equal(result(runChecks(pending, { stage: 'pr' }), 'privacy').status, 'fail');
      const approved = makeApp({ manifest: { ...t2, retention: { class: 'Admin 7y' }, privacyAssessment: { ref: 'PTA-1', status: 'approved' } } });
      const report = runChecks(approved, { stage: 'deploy' });
      assert.equal(result(report, 'privacy').status, 'pass');
      assert.equal(report.ok, true, JSON.stringify(report.results.filter((r) => r.status === 'fail')));
    });

    it('needs a retention class from T2', () => {
      assert.equal(result(runChecks(makeApp({ manifest: t2 })), 'records').status, 'fail');
      assert.equal(result(runChecks(makeApp()), 'records').status, 'pass');
    });
  });

  describe('sign-in (C01, C02)', () => {
    it('fails password fields and hard-coded user lists', () => {
      const report = runChecks(
        makeApp({
          files: {
            'public/login.html': '<!doctype html><html lang="en"><body><label for="p">Password</label><input id="p" type="password"></body></html>',
            ...serverWith("const ADMINS = ['ann@example.edu', 'bo@example.edu'];"),
          },
        }),
      );
      const messages = result(report, 'sign-in').findings.map((f) => f.message).join('\n');
      assert.match(messages, /Password field/);
      assert.match(messages, /Hard-coded list of email addresses/);
    });

    it('fails when no route checks the user', () => {
      const report = runChecks(makeApp({ files: { 'src/server.js': "import { log } from './logging.js';\nlog('info', 'up');\n// '/health'\nconst health = '/health';\n" } }));
      assert.match(result(report, 'sign-in').findings.map((f) => f.message).join('\n'), /No code calls requirePrincipal/);
    });

    it('fails admin routes without a role check', () => {
      const report = runChecks(makeApp({ files: serverWith("if (url.pathname === '/admin') res.end('secret');") }));
      assert.match(result(report, 'sign-in').findings[0].message, /Admin route/);
    });

    it('warns when code outside src/auth.js reads the sign-in header, so the app stays portable', () => {
      const { signInHeader } = loadStandards().platform.hosting;
      const r = result(runChecks(makeApp({ files: serverWith(`const who = req.headers['${signInHeader}'];`) })), 'sign-in');
      assert.equal(r.status, 'warn');
      assert.equal(r.findings[0].file, 'src/server.js');
      assert.match(r.findings[0].message, /requirePrincipal in src\/auth\.js/);
      assert.match(r.summary, /outside src\/auth\.js in 1 file/);
    });

    it('passes when only src/auth.js reads the sign-in header', () => {
      const { signInHeader } = loadStandards().platform.hosting;
      const auth = `export function requirePrincipal(req, res) { return req.headers['${signInHeader}'] ?? null; }\nexport function hasRole() { return false; }\n`;
      assert.equal(result(runChecks(makeApp({ files: { 'src/auth.js': auth } })), 'sign-in').status, 'pass');
    });
  });

  describe('accessibility (C13)', () => {
    it('finds missing alt text, unnamed buttons and unlabelled fields', () => {
      const html = '<!doctype html><html><body><img src="a.png"><button><svg></svg></button><input type="text"><label>Name <input type="text"></label><button aria-label="Close"><svg></svg></button></body></html>';
      const r = result(runChecks(makeApp({ files: { 'public/index.html': html } })), 'accessibility');
      const messages = r.findings.map((f) => f.message);
      assert.deepEqual(messages.sort(), ['Button with no accessible name', 'Form field (input) without a label', 'Image without alt text', 'Page has no lang attribute']);
    });
  });

  describe('residency (C06), encryption (C08), exposure (C12)', () => {
    it('fails offshore regions and accepts Australian ones', () => {
      const bad = runChecks(makeApp({ files: { 'infra/main.bicep': "param location string = 'eastus'\n" } }));
      assert.match(result(bad, 'residency').findings[0].message, /eastus/);
      const fine = runChecks(makeApp({ files: { 'infra/main.bicep': "param location string = 'australiaeast'\n" } }));
      assert.equal(result(fine, 'residency').status, 'pass');
    });

    it('fails plain http and disabled certificate checks', () => {
      const report = runChecks(makeApp({ files: serverWith("await fetch('http://api.example.edu/x', { agent: new Agent({ rejectUnauthorized: false }) });") }));
      assert.equal(result(report, 'encryption').findings.length, 2);
    });

    it('needs an approval for external apps and never the dev sign-in in deployed config', () => {
      const report = runChecks(makeApp({ manifest: { audience: 'external', tier: 'T3' }, files: { Dockerfile: 'FROM node:24\nENV CHP_DEV_PRINCIPAL=true\n' } }));
      const messages = result(report, 'exposure').findings.map((f) => f.message).join('\n');
      assert.match(messages, /approvalRef/);
      assert.match(messages, /Developer sign-in shortcut/);
    });
  });

  describe('AI use (C14)', () => {
    it('fails undeclared AI and direct calls to public AI APIs', () => {
      const report = runChecks(makeApp({ files: serverWith("await fetch('https://api.openai.com/v1/chat/completions');") }));
      const r = result(report, 'ai-use');
      assert.equal(r.status, 'fail');
      assert.equal(r.findings.length, 2);
    });

    it('passes a declared, approved, disclosed AI endpoint', () => {
      const report = runChecks(
        makeApp({
          manifest: { aiUse: { enabled: true, endpoint: 'demo.openai.azure.com', purpose: 'Summaries', humanReview: true, disclosedToUsers: true } },
          files: serverWith("await fetch('https://demo.openai.azure.com/openai/deployments/x');"),
        }),
      );
      assert.equal(result(report, 'ai-use').status, 'pass');
      assert.ok(report.controls.includes('C14'));
    });

    it('skips apps that use no AI', () => {
      assert.equal(result(runChecks(makeApp()), 'ai-use').status, 'skip');
    });
  });

  describe('operations', () => {
    it('warns on loose versions and fails a missing lockfile at pr', () => {
      const pkg = JSON.stringify({ name: 'fixture-app', dependencies: { express: '^5.1.0' } });
      const report = runChecks(makeApp({ files: { 'package.json': pkg, 'package-lock.json': null } }), { stage: 'pr' });
      const r = result(report, 'dependencies');
      assert.equal(r.status, 'fail');
      assert.ok(r.findings.some((f) => f.level === 'warn' && /express/.test(f.message)));
    });

    it('fails without a health route, runbook or pipeline', () => {
      const report = runChecks(
        makeApp({ files: { 'RUNBOOK.md': null, '.github/workflows/pipeline.yml': null, 'src/server.js': BASE_FILES['src/server.js'].replace("'/health'", "'/status'") } }),
        { stage: 'pr' },
      );
      assert.equal(result(report, 'operability').findings.length, 2);
      assert.equal(result(report, 'pipeline').status, 'fail');
    });

    it('skips controls a sandbox app does not need', () => {
      const report = runChecks(makeApp({ manifest: { criticality: 'personal', tier: 'T0' } }));
      assert.equal(report.tier?.effective, 'T0');
      for (const id of ['accessibility', 'logging', 'data-access', 'pipeline']) assert.equal(result(report, id).status, 'skip', id);
      assert.equal(result(report, 'secrets').status, 'pass');
    });
  });

  describe('recertification and sandbox expiry (C15)', () => {
    const ago = (/** @type {number} */ days) => isoDate(new Date(Date.now() - days * 86_400_000));

    it('warns when recertification is overdue and passes once it is done', () => {
      const late = runChecks(makeApp({ manifest: { lifecycle: { createdOn: ago(500), recertifiedOn: ago(400) } } }), { stage: 'pr' });
      const r = result(late, 'ownership');
      assert.equal(r.status, 'warn');
      assert.match(r.findings[0].message, /^Recertification was due on /);
      assert.equal(r.findings[0].file, 'app.manifest.yaml');
      assert.equal(late.ok, true, 'a late review warns; it must not block security fixes');

      const done = runChecks(makeApp({ manifest: { lifecycle: { createdOn: ago(500), recertifiedOn: ago(10) } } }), { stage: 'pr' });
      assert.equal(result(done, 'ownership').status, 'pass');
      assert.match(result(done, 'ownership').summary, /recertify by /);
    });

    it('counts from createdOn until the first recertification, and recertifies T3 apps twice a year', () => {
      assert.equal(lifecycleStatus({ lifecycle: { createdOn: ago(300) } }, 'T1').recertification, 'current');
      assert.equal(lifecycleStatus({ lifecycle: { createdOn: ago(350) } }, 'T1').recertification, 'due-soon');
      assert.equal(lifecycleStatus({ lifecycle: { createdOn: ago(200) } }, 'T3').recertification, 'overdue');
      assert.equal(lifecycleStatus({}, 'T2').recertification, 'not-recorded');
      assert.equal(lifecycleStatus({ lifecycle: { createdOn: ago(10) } }, 'T0').recertification, 'not-required');
    });

    it('warns when a sandbox has expired', () => {
      const sandbox = { criticality: 'personal', tier: 'T0' };
      const expired = runChecks(makeApp({ manifest: { ...sandbox, lifecycle: { createdOn: ago(45) } } }));
      assert.equal(result(expired, 'ownership').status, 'warn');
      assert.match(result(expired, 'ownership').findings[0].message, /sandbox expired/);
      const fresh = runChecks(makeApp({ manifest: { ...sandbox, lifecycle: { createdOn: ago(5) } } }));
      assert.equal(result(fresh, 'ownership').status, 'pass');
      assert.match(result(fresh, 'ownership').summary, /sandbox expires /);
    });

    it('rejects a lifecycle date that is not YYYY-MM-DD', () => {
      const report = runChecks(makeApp({ manifest: { lifecycle: { createdOn: '7/12/2026' } } }));
      assert.equal(result(report, 'manifest').status, 'fail');
    });
  });

  describe('output', () => {
    it('writes GitHub annotations and a readable report', () => {
      const report = runChecks(makeApp({ files: serverWith("const key = 'CHPDEMO-ABCD1234EFGH5678';") }));
      const github = formatGithub(report);
      assert.match(github, /^::error file=src\/server\.js,line=14,title=C03 Secrets::Demo API key/m);
      const text = formatText(report);
      assert.match(text, /✖ secrets/);
      assert.match(text, /Not ready/);
    });
  });

  const template = path.resolve(PLATFORM_ROOT, '..', 'chp-template-web-app');
  it('passes the real template at the pr stage', { skip: !existsSync(template) && 'template not checked out next to the platform' }, () => {
    const report = runChecks(template, { stage: 'pr' });
    assert.equal(report.ok, true, formatText(report));
    assert.equal(report.summary.warn, 0, formatText(report));
  });
});
