// @ts-check
// Builds small throwaway apps in a temp folder for the tests.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import YAML from 'yaml';

export const BASE_MANIFEST = {
  app: 'fixture-app',
  description: 'A fixture app for the platform tests.',
  owner: 'owner@example.edu',
  backupOwner: 'backup@example.edu',
  businessUnit: 'Testing',
  costCentre: 'CC-1234',
  audience: 'internal-staff',
  dataClassification: 'internal',
  personalInfo: false,
  dataSources: [],
  archetype: 'web-app',
  criticality: 'team',
  tier: 'T1',
};

/** @type {Record<string, string>} */
export const BASE_FILES = {
  'src/server.js': `import { createServer } from 'node:http';
import { requirePrincipal } from './auth.js';
import { log } from './logging.js';

export const app = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/health') return res.end('ok');
  const user = requirePrincipal(req, res);
  if (!user) return;
  log('info', 'hello', { user: user.id });
  res.end('hi');
});
`,
  'src/auth.js': `export function requirePrincipal(req, res) { return null; }
export function hasRole(user, role) { return false; }
`,
  'src/logging.js': `export function log(level, message, fields = {}) {
  process.stdout.write(JSON.stringify({ level, message, ...fields }) + '\\n');
}
`,
  'public/index.html': `<!doctype html>
<html lang="en">
<head><title>Fixture</title></head>
<body>
  <main>
    <h1>Fixture</h1>
    <label for="q">Search</label>
    <input id="q" type="search">
    <button type="button">Go</button>
    <img src="/logo.png" alt="Logo">
  </main>
</body>
</html>
`,
  'RUNBOOK.md': '# Runbook\n\nHealth: /health. Restore: redeploy from the last good commit.\n',
  'package.json': `${JSON.stringify({ name: 'fixture-app', private: true, type: 'module' }, null, 2)}\n`,
  'package-lock.json': `${JSON.stringify({ name: 'fixture-app', lockfileVersion: 3, requires: true, packages: { '': { name: 'fixture-app' } } }, null, 2)}\n`,
  '.github/workflows/pipeline.yml': 'jobs:\n  chp:\n    uses: example/chp-platform/.github/workflows/app-pipeline.yml@main\n',
  '.github/dependabot.yml': 'version: 2\nupdates: []\n',
};

/** @type {string[]} */
const made = [];

/**
 * @param {{ manifest?: Record<string, unknown> | null, files?: Record<string, string | null> }} [opts]
 *   files: extra or replacement files; null removes a base file. manifest: null omits it.
 */
export function makeApp({ manifest = {}, files = {} } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'chp-fixture-'));
  made.push(dir);
  /** @type {Record<string, string | null>} */
  const all = { ...BASE_FILES, ...files };
  if (manifest !== null) all['app.manifest.yaml'] = YAML.stringify({ ...BASE_MANIFEST, ...manifest });
  for (const [rel, content] of Object.entries(all)) {
    if (content === null) continue;
    const file = path.join(dir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return dir;
}

export function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'chp-test-'));
  made.push(dir);
  return dir;
}

export function cleanUp() {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
}
