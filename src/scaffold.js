// @ts-check
// Creates a new app from the template: copies it, writes the manifest with the
// derived tier, fills placeholders and generates the agent pack.

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { platformLaunch, writeAgentPack } from './agentpack.js';
import { isoDate } from './lifecycle.js';
import { deriveTier, MANIFEST_FILE, validateManifest } from './manifest.js';
import { controlsForTier, loadStandards, maxTier, PLATFORM_ROOT, tierRank } from './standards.js';

export function defaultTemplateDir() {
  return process.env.CHP_TEMPLATE_DIR ?? path.resolve(PLATFORM_ROOT, '..', 'chp-template-web-app');
}

/**
 * @param {{ manifest: any, parentDir: string, templateDir?: string, mode?: 'local' | 'github', git?: boolean }} opts
 */
export function scaffoldApp({ manifest, parentDir, templateDir = defaultTemplateDir(), mode, git = true }) {
  const { tiers, platform } = loadStandards();
  if (!existsSync(path.join(templateDir, MANIFEST_FILE))) {
    throw new Error(`Template not found at ${templateDir}. Set CHP_TEMPLATE_DIR to a checkout of chp-template-web-app.`);
  }
  const derived = deriveTier(manifest);
  const m = { ...manifest, tier: maxTier(manifest.tier ?? 'T0', derived.tier) };
  if (m.personalInfo && tierRank(m.tier) >= 2 && !m.privacyAssessment) m.privacyAssessment = { status: 'not-started' };
  if (!m.lifecycle?.createdOn) m.lifecycle = { ...m.lifecycle, createdOn: isoDate() };
  const { valid, errors } = validateManifest(m);
  if (!valid) throw new Error(`The manifest isn't valid yet:\n- ${errors.join('\n- ')}`);

  const target = path.resolve(parentDir, m.app);
  if (existsSync(target) && readdirSync(target).length) throw new Error(`${target} already exists and isn't empty`);
  cpSync(templateDir, target, {
    recursive: true,
    filter: (src) => !path.relative(templateDir, src).split(path.sep).some((seg) => seg === 'node_modules' || seg === '.git'),
  });

  // Manifest: keep the template's comments, replace the values.
  const manifestFile = path.join(target, MANIFEST_FILE);
  const doc = YAML.parseDocument(readFileSync(manifestFile, 'utf8'));
  for (const key of Object.keys(doc.toJS() ?? {})) if (!(key in m)) doc.delete(key);
  for (const [key, value] of Object.entries(m)) doc.set(key, doc.createNode(value));
  writeFileSync(manifestFile, doc.toString());

  const launch = platformLaunch(mode);
  const org = platform.platformRepo.split('/')[0];
  /** @type {Record<string, string>} */
  const placeholders = {
    __APP_NAME__: m.app,
    __APP_DESCRIPTION__: m.description,
    __OWNER__: m.owner,
    __BACKUP_OWNER__: m.backupOwner,
    __TIER__: m.tier,
    ...(org !== '__CHP_ORG__' ? { __CHP_ORG__: org } : {}),
  };
  for (const rel of ['README.md', 'RUNBOOK.md', '.github/workflows/pipeline.yml']) {
    const file = path.join(target, rel);
    if (!existsSync(file)) continue;
    let text = readFileSync(file, 'utf8');
    for (const [k, v] of Object.entries(placeholders)) text = text.replaceAll(k, v);
    writeFileSync(file, text);
  }

  const pkgFile = path.join(target, 'package.json');
  if (existsSync(pkgFile)) {
    const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
    pkg.name = m.app;
    pkg.description = m.description;
    pkg.scripts = { ...pkg.scripts, check: launch.check };
    writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
  }
  const lockFile = path.join(target, 'package-lock.json');
  if (existsSync(lockFile)) {
    const lock = JSON.parse(readFileSync(lockFile, 'utf8'));
    lock.name = m.app;
    if (lock.packages?.['']) lock.packages[''].name = m.app;
    writeFileSync(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
  }

  writeAgentPack(target, { manifest: m, mode });

  if (git) {
    try {
      execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: target, stdio: 'ignore' });
    } catch {
      /* git is optional */
    }
  }

  const controls = controlsForTier(m.tier, { aiUse: Boolean(m.aiUse?.enabled) });
  return {
    dir: target,
    app: m.app,
    tier: m.tier,
    tierName: tiers[m.tier].name,
    reasons: derived.reasons.map((r) => r.reason),
    controls: controls.map((c) => `${c.id} ${c.title}`),
    approvals: tiers[m.tier].approvals,
    nextSteps: [
      `Open ${target} in your editor; the agent instructions and MCP config are already there.`,
      'npm run dev  (signs you in as a dev user on http://localhost:3000)',
      'Build the feature, then npm run check and npm test.',
      'Push to a new repo in the organisation; the pipeline runs the same checks on every pull request.',
    ],
  };
}
