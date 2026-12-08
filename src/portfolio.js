// @ts-check
// The portfolio: every app's manifest, checks and cost estimate, rolled up to
// answer the questions leaders and the cloud team ask, each in a sentence with
// the detail behind it. Behind `chp portfolio` and the get_portfolio MCP tool.
//
// It re-runs the checks with today's standards (stage pr, the bar for merging),
// so a changed standard shows its effect on every app the next time it runs.

import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { Repo, runChecks, signInHeaderReaders } from './checks.js';
import { estimateCost } from './cost.js';
import { INFRA_DIR } from './infra.js';
import { isoDate, lifecycleStatus, longDate } from './lifecycle.js';
import { loadManifest, MANIFEST_FILE, resourceTags, tierSummary } from './manifest.js';
import { getConnector, loadStandards, TIERS, tierRank } from './standards.js';

/** Who the questions are for: `chp portfolio --audience` shows one group. */
export const AUDIENCES = /** @type {const} */ ({ leaders: 'leadership view', cloud: 'cloud team view' });

/** @typedef {keyof typeof AUDIENCES} Audience */

/** The questions, in the order the report answers them. */
export const QUESTIONS = /** @type {const} */ ([
  { id: 'inventory', audience: 'leaders', question: 'What staff-built apps do we run, and how risky are they?', who: 'Chief information officer' },
  { id: 'data', audience: 'leaders', question: 'Where is personal and sensitive information, and is it protected?', who: 'Privacy officer and data stewards' },
  { id: 'compliance', audience: 'leaders', question: 'Would every app pass our rules today, and where do builders get stuck?', who: 'Chief information security officer' },
  { id: 'ownership', audience: 'leaders', question: 'Does every app have an owner, and has it been reviewed on time?', who: 'Chief operating officer and internal audit' },
  { id: 'cost', audience: 'leaders', question: 'What do the apps cost, who pays, and is any over budget?', who: 'Chief financial officer' },
  { id: 'graduation', audience: 'leaders', question: 'Which apps have outgrown citizen hosting?', who: 'Enterprise architecture' },
  { id: 'evidence', audience: 'leaders', question: 'Can we show evidence for every control on every app?', who: 'Audit and risk committee' },
  { id: 'estate', audience: 'cloud', question: 'Where will these apps run, and do they meet our placement and tagging rules?', who: 'Cloud platform team' },
  { id: 'capacity', audience: 'cloud', question: 'If every app got busy at once, how much would they use and cost?', who: 'Cloud platform team' },
  { id: 'portability', audience: 'cloud', question: 'If we changed cloud provider, what would we have to change?', who: 'Cloud platform team and enterprise architecture' },
  { id: 'actions', audience: 'cloud', question: 'What does the cloud team need to do this month?', who: 'Cloud platform team' },
]);

/** @typedef {typeof QUESTIONS[number]['id']} QuestionId */

/** Questions the portfolio can't answer from the repos alone, and where the answer will come from. */
export const NOT_YET_MEASURED = /** @type {{ question: string, source: string, audience: Audience }[]} */ ([
  { audience: 'leaders', question: 'Are people using the apps?', source: 'Entra ID sign-in logs for each app, once apps run on Azure.' },
  { audience: 'leaders', question: 'Are known vulnerabilities fixed in time?', source: 'Dependabot alerts across the app repos, from the GitHub API.' },
  { audience: 'leaders', question: 'What did each app actually cost last month?', source: 'Azure Cost Management exports (FOCUS), grouped by the app and costCentre tags.' },
  { audience: 'leaders', question: 'How long does an idea take to reach production?', source: 'GitHub: from the first commit to the first deploy to a tier environment.' },
  { audience: 'cloud', question: 'Has anything been changed by hand?', source: "A scheduled `tofu plan` against each app's state shows drift; the Azure activity log shows who made it." },
  { audience: 'cloud', question: 'How close is the shared environment to its quotas?', source: 'The environment\'s core usage against its quota (az containerapp env list-usages). Quotas depend on the subscription, so they are read, not assumed.' },
  { audience: 'cloud', question: 'Are the running images patched?', source: 'Registry or Defender for Containers image scans, and the age of each image\'s base layer.' },
  { audience: 'cloud', question: 'Which hosts do apps actually call?', source: 'Outbound traffic logs from the environment. Today the code is checked, not the traffic.' },
]);

/** A person named as owner or backup on this many apps is a key-person risk. */
export const KEY_PERSON_APPS = 4;
/** An app with this many expected users is a candidate for a supported team. */
export const LARGE_USER_BASE = 1000;

const round2 = (/** @type {number} */ n) => Math.round(n * 100) / 100;
const aud = (/** @type {number} */ n) => `A$${round2(n).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** "a", "a and b", "a, b and c". @param {string[]} xs */
const list = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/** @param {number} n @param {string} one @param {string} [many] */
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const PASSED = ['approved', 'not-required'];

/**
 * The app folders under root: root itself if it holds a manifest, otherwise
 * each folder directly inside it that does.
 * @param {string} root
 */
export function findApps(root) {
  const abs = path.resolve(root);
  if (existsSync(path.join(abs, MANIFEST_FILE))) return [abs];
  if (!existsSync(abs)) throw new Error(`Folder not found: ${abs}`);
  return readdirSync(abs, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && d.name !== 'node_modules')
    .map((d) => path.join(abs, d.name))
    .filter((dir) => existsSync(path.join(dir, MANIFEST_FILE)))
    .sort();
}

/** @param {import('./checks.js').CheckResult} r */
const brief = (r) => ({ check: r.id, title: r.title, controls: r.controls, summary: r.summary });

/**
 * One app: what the manifest says, how its checks and cost come out, and where
 * it stands on recertification.
 * @param {string} dir
 * @param {string} root
 * @param {Date} today
 */
function appRecord(dir, root, today) {
  const standards = loadStandards();
  const rel = path.relative(root, dir).split(path.sep).join('/') || '.';
  const loaded = loadManifest(dir);
  if (!loaded.found || loaded.errors.length) return { unreadable: { dir: rel, errors: loaded.errors } };
  const m = loaded.manifest;
  const report = runChecks(dir, { stage: 'pr' });
  const tier = tierSummary(m);
  const t = standards.tiers[tier.effective];
  const sources = (m.dataSources ?? []).map((/** @type {{ connector: string, access: string, approvalRef?: string }} */ s) => {
    const c = getConnector(s.connector);
    return {
      connector: s.connector,
      name: c?.name ?? s.connector,
      access: s.access,
      classification: c?.classification ?? 'unknown',
      personalInfo: Boolean(c?.personalInfo),
      ...(s.approvalRef ? { approvalRef: s.approvalRef } : {}),
    };
  });
  const sensitiveClass = (/** @type {string} */ c) => c === 'sensitive' || c === 'highly-sensitive';
  const personal = Boolean(m.personalInfo) || sources.some((s) => s.personalInfo);
  const sensitive = personal || sensitiveClass(m.dataClassification) || sources.some((s) => sensitiveClass(s.classification));
  const privacyNeeded = personal && report.controls.includes('C07');
  const estimate = estimateCost(m, { tier: tier.effective });
  const tags = resourceTags(m);
  const lineAud = (/** @type {string} */ id) => estimate.lines.find((l) => l.id === id)?.aud ?? 0;

  /** @type {Record<string, 'pass' | 'warn' | 'fail'>} */
  const controlStatus = {};
  for (const id of report.controls) {
    const gating = report.results.filter((r) => r.controls.includes(id) && r.status !== 'skip');
    if (!gating.length) continue;
    controlStatus[id] = gating.some((r) => r.status === 'fail') ? 'fail' : gating.some((r) => r.status === 'warn') ? 'warn' : 'pass';
  }

  /** @type {string[]} */
  const graduate = [];
  if (tier.effective === 'T3') graduate.push(`T3 ${t.name}: ${tier.reasons.map((r) => r.reason).join('; ')}`);
  if (!estimate.withinBudget) graduate.push(`estimated ${aud(estimate.totalAud)} a month, over its ${aud(estimate.budget.aud)} budget`);
  if (estimate.assumptions.users >= LARGE_USER_BASE) graduate.push(`about ${estimate.assumptions.users.toLocaleString('en-AU')} users`);

  return {
    app: {
      app: String(m.app),
      dir: rel,
      description: String(m.description),
      businessUnit: String(m.businessUnit),
      costCentre: String(m.costCentre),
      owner: String(m.owner),
      backupOwner: String(m.backupOwner),
      tier: tier.effective,
      tierName: t.name,
      declaredTier: tier.declared,
      derivedTier: tier.derived,
      tierReasons: tier.reasons.map((r) => r.reason),
      audience: String(m.audience),
      criticality: String(m.criticality),
      dataClassification: String(m.dataClassification),
      personalInfo: Boolean(m.personalInfo),
      sources,
      aiUse: Boolean(m.aiUse?.enabled),
      sensitive,
      privacy: {
        needed: privacyNeeded,
        status: privacyNeeded ? (m.privacyAssessment?.status ?? 'not-started') : (m.privacyAssessment?.status ?? 'not-required'),
        ...(m.privacyAssessment?.ref ? { ref: String(m.privacyAssessment.ref) } : {}),
      },
      ready: report.ok,
      failing: report.results.filter((r) => r.status === 'fail').map(brief),
      warnings: report.results.filter((r) => r.status === 'warn').map(brief),
      controls: report.controls,
      controlStatus,
      cost: {
        monthlyAud: estimate.totalAud,
        budgetAud: estimate.budget.aud,
        budgetSource: estimate.budget.source,
        withinBudget: estimate.withinBudget,
        overByAud: estimate.overByAud,
        aiAud: estimate.lines.find((l) => l.id === 'ai')?.aud ?? 0,
        users: estimate.assumptions.users,
      },
      lifecycle: lifecycleStatus(m, tier.effective, { today }),
      graduate,
      hosting: {
        landingZone: t.landingZone,
        deployEnvironment: t.environment,
        tags,
        missingTags: standards.platform.requiredTags.filter((k) => !tags[/** @type {keyof typeof tags} */ (k)]),
        hostingAud: lineAud('hosting'),
        flatOutAud: flatOutAud(),
        logsGb: round2(lineAud('logs') / standards.prices.logAnalytics.perGbIngested),
        aiEndpoint: m.aiUse?.enabled ? String(m.aiUse.endpoint ?? 'an unnamed endpoint') : undefined,
        signInHeaderFiles: signInHeaderReaders(new Repo(dir)),
      },
    },
  };
}

/**
 * Hosting cost of one app running at its replica limit all month: the most the
 * platform's sizing lets it spend, before requests, logs and AI.
 */
function flatOutAud() {
  const { platform, prices } = loadStandards();
  const r = platform.hosting.replica;
  const ca = prices.containerApps;
  return round2(r.maxReplicas * prices.assumptions.daysPerMonth * 86400 * (r.cpu * ca.vcpuSecondActive + r.memoryGi * ca.gibSecond));
}

/** @typedef {NonNullable<ReturnType<typeof appRecord>['app']>} AppRecord */

/**
 * Check every app under root and answer the portfolio questions.
 * @param {string} root a folder of app repos, or one app
 * @param {{ today?: Date }} [opts]
 */
export function buildPortfolio(root, { today = new Date() } = {}) {
  const standards = loadStandards();
  const abs = path.resolve(root);
  /** @type {AppRecord[]} */
  const apps = [];
  /** @type {{ dir: string, errors: string[] }[]} */
  const unreadable = [];
  for (const dir of findApps(abs)) {
    const rec = appRecord(dir, abs, today);
    if (rec.app) apps.push(rec.app);
    else if (rec.unreadable) unreadable.push(rec.unreadable);
  }
  apps.sort((a, b) => tierRank(b.tier) - tierRank(a.tier) || a.app.localeCompare(b.app));
  const total = apps.length + unreadable.length;
  const tierName = (/** @type {string} */ t) => standards.tiers[t].name;

  // 1. Inventory
  const byTier = Object.fromEntries(TIERS.map((t) => [t, apps.filter((a) => a.tier === t).length]));
  /** @type {Map<string, AppRecord[]>} */
  const unitMap = new Map();
  for (const a of apps) unitMap.set(a.businessUnit, [...(unitMap.get(a.businessUnit) ?? []), a]);
  const byBusinessUnit = [...unitMap].map(([businessUnit, as]) => ({
    businessUnit,
    apps: as.map((a) => a.app),
    costCentres: [...new Set(as.map((a) => a.costCentre))].sort(),
    monthlyAud: round2(as.reduce((s, a) => s + a.cost.monthlyAud, 0)),
    budgetAud: round2(as.reduce((s, a) => s + a.cost.budgetAud, 0)),
  }));
  const higher = byTier.T2 + byTier.T3;
  const inventory = {
    answer: apps.length
      ? `${plural(apps.length, 'app')} across ${plural(byBusinessUnit.length, 'business unit')}: ${TIERS.filter((t) => byTier[t]).map((t) => `${byTier[t]} ${tierName(t)}`).join(', ')}.` +
        (higher ? ` ${higher} of them ${higher === 1 ? 'is' : 'are'} Department or Enterprise tier, which need approvals before they deploy.` : '') +
        (unreadable.length ? ` ${plural(unreadable.length, 'more folder has', 'more folders have')} a manifest that can't be read.` : '')
      : 'No apps found.',
    byTier,
    byBusinessUnit: [...byBusinessUnit].sort((a, b) => b.apps.length - a.apps.length || a.businessUnit.localeCompare(b.businessUnit)),
  };

  // 2. Personal and sensitive data
  const sensitiveApps = apps.filter((a) => a.sensitive);
  const needing = apps.filter((a) => a.privacy.needed);
  const approved = needing.filter((a) => PASSED.includes(a.privacy.status));
  const pending = needing.filter((a) => !PASSED.includes(a.privacy.status));
  const connectorUse = standards.connectors
    .map((c) => ({
      connector: c.id,
      name: c.name,
      classification: c.classification,
      personalInfo: c.personalInfo,
      steward: c.steward,
      apps: apps.flatMap((a) => a.sources.filter((s) => s.connector === c.id).map((s) => ({ app: a.app, access: s.access }))),
    }))
    .filter((c) => c.apps.length);
  const data = {
    answer:
      `${sensitiveApps.length} of ${plural(apps.length, 'app')} handle personal or sensitive information.` +
      (needing.length
        ? ` ${approved.length} of the ${needing.length} that need a privacy assessment ${approved.length === 1 ? 'has' : 'have'} it approved` +
          (pending.length ? `; ${list(pending.map((a) => `${a.app} (${a.privacy.status.replace('-', ' ')})`))} ${pending.length === 1 ? 'is' : 'are'} still waiting and can't merge until approved.` : '.')
        : '') +
      (connectorUse.length ? ` Organisational data comes through ${plural(connectorUse.length, 'approved connection')}: ${list(connectorUse.map((c) => `${c.name} (${plural(c.apps.length, 'app')})`))}.` : ''),
    apps: sensitiveApps.map((a) => ({
      app: a.app,
      tier: a.tier,
      personalInfo: a.personalInfo,
      dataClassification: a.dataClassification,
      sources: a.sources.map((s) => `${s.connector} (${s.access})`),
      privacy: a.privacy,
      ready: a.ready,
    })),
    connectors: connectorUse,
  };

  // 3. Compliance
  const ready = apps.filter((a) => a.ready);
  const notReady = apps.filter((a) => !a.ready);
  const withWarnings = ready.filter((a) => a.warnings.length);
  /** @type {Map<string, { check: string, title: string, controls: string[], apps: string[] }>} */
  const failMap = new Map();
  for (const a of notReady) {
    for (const f of a.failing) {
      const row = failMap.get(f.check) ?? { check: f.check, title: f.title, controls: f.controls, apps: [] };
      row.apps.push(a.app);
      failMap.set(f.check, row);
    }
  }
  const topFailures = [...failMap.values()].sort((a, b) => b.apps.length - a.apps.length || a.check.localeCompare(b.check));
  const blocked = [...notReady.map((a) => `${a.app} (${a.failing.map((f) => f.title.toLowerCase()).join(', ')})`), ...unreadable.map((u) => `${u.dir} (manifest can't be read)`)];
  const compliance = {
    answer:
      `${ready.length} of ${plural(total, 'app')} pass every check under today's standards (version ${standards.version}).` +
      (blocked.length ? ` ${blocked.length} can't merge or deploy: ${list(blocked)}.` : '') +
      (withWarnings.length ? ` ${withWarnings.length} more pass with warnings: ${list(withWarnings.map((a) => `${a.app} (${a.warnings.map((w) => w.title.toLowerCase()).join(', ')})`))}.` : '') +
      (topFailures.length && topFailures[0].apps.length > 1 ? ` The most common problem is ${topFailures[0].title.toLowerCase()}, in ${topFailures[0].apps.length} apps.` : ''),
    ready: ready.map((a) => a.app),
    notReady: notReady.map((a) => ({ app: a.app, failing: a.failing })),
    warnings: withWarnings.map((a) => ({ app: a.app, warnings: a.warnings })),
    unreadable,
    topFailures,
    standardsVersion: standards.version,
  };

  // 4. Ownership and recertification
  const ownerProblems = apps.filter((a) => a.failing.some((f) => f.check === 'ownership'));
  const by = (/** @type {string} */ status) => apps.filter((a) => a.lifecycle.recertification === status);
  const overdue = by('overdue');
  const dueSoon = by('due-soon');
  const notRecorded = by('not-recorded');
  const expired = apps.filter((a) => a.lifecycle.expired);
  /** @type {Map<string, { person: string, owns: string[], backs: string[] }>} */
  const people = new Map();
  for (const a of apps) {
    for (const [person, role] of /** @type {const} */ ([[a.owner, 'owns'], [a.backupOwner, 'backs']])) {
      const key = person.toLowerCase();
      const p = people.get(key) ?? { person, owns: [], backs: [] };
      p[role].push(a.app);
      people.set(key, p);
    }
  }
  const keyPeople = [...people.values()].filter((p) => p.owns.length + p.backs.length >= KEY_PERSON_APPS).sort((a, b) => b.owns.length + b.backs.length - (a.owns.length + a.backs.length));
  const due = (/** @type {AppRecord} */ a) => `${a.app} (due ${longDate(/** @type {string} */ (a.lifecycle.recertifyBy))})`;
  const ownership = {
    answer: [
      ownerProblems.length ? `${list(ownerProblems.map((a) => a.app))} ${ownerProblems.length === 1 ? 'needs' : 'need'} a valid owner and backup.` : 'Every app names an owner and a different backup with a staff address.',
      overdue.length ? `Recertification is overdue for ${list(overdue.map(due))}.` : '',
      dueSoon.length ? `Due in the next 30 days: ${list(dueSoon.map(due))}.` : '',
      expired.length ? `${plural(expired.length, 'sandbox has', 'sandboxes have')} expired and will be deleted unless promoted: ${list(expired.map((a) => a.app))}.` : '',
      notRecorded.length ? `No review date is recorded for ${list(notRecorded.map((a) => a.app))}.` : '',
      !overdue.length && !dueSoon.length && !expired.length && !notRecorded.length ? 'Every review is up to date.' : '',
      ...keyPeople.map((p) => `${p.person} is owner or backup for ${p.owns.length + p.backs.length} apps, a key-person risk.`),
    ]
      .filter(Boolean)
      .join(' '),
    apps: apps.map((a) => ({ app: a.app, owner: a.owner, backupOwner: a.backupOwner, ...a.lifecycle })),
    ownerProblems: ownerProblems.map((a) => a.app),
    overdue: overdue.map((a) => a.app),
    dueSoon: dueSoon.map((a) => a.app),
    expired: expired.map((a) => a.app),
    notRecorded: notRecorded.map((a) => a.app),
    keyPeople,
  };

  // 5. Cost
  const monthly = round2(apps.reduce((s, a) => s + a.cost.monthlyAud, 0));
  const budget = round2(apps.reduce((s, a) => s + a.cost.budgetAud, 0));
  const ai = round2(apps.reduce((s, a) => s + a.cost.aiAud, 0));
  const over = apps.filter((a) => !a.cost.withinBudget).sort((a, b) => b.cost.overByAud - a.cost.overByAud);
  const spend = [...byBusinessUnit].sort((a, b) => b.monthlyAud - a.monthlyAud);
  const { prices } = standards;
  const cost = {
    answer: apps.length
      ? `About ${aud(monthly)} a month (${aud(monthly * 12)} a year) at list prices, against budgets of ${aud(budget)}.` +
        (over.length ? ` ${list(over.map((a) => `${a.app} is ${aud(a.cost.overByAud)} over its budget`))}.` : ' Every app is within its budget.') +
        ` ${spend[0].businessUnit} spends the most (${aud(spend[0].monthlyAud)} a month).` +
        (ai > 0 ? ` AI is ${aud(ai)} of the total${prices.ai.placeholder ? ', at a planning rate until the AI price is agreed' : ''}.` : '')
      : 'No apps, no cost.',
    monthlyAud: monthly,
    annualAud: round2(monthly * 12),
    budgetAud: budget,
    aiAud: ai,
    byBusinessUnit: spend,
    overBudget: over.map((a) => ({ app: a.app, monthlyAud: a.cost.monthlyAud, budgetAud: a.cost.budgetAud, overByAud: a.cost.overByAud })),
    topApps: [...apps].sort((a, b) => b.cost.monthlyAud - a.cost.monthlyAud).slice(0, 5).map((a) => ({ app: a.app, businessUnit: a.businessUnit, monthlyAud: a.cost.monthlyAud })),
    pricesAsOf: prices.asOf,
    basis: `Estimated from each app's expected use and Azure list prices for ${prices.region} as of ${longDate(prices.asOf)}, before the free monthly grant that every app shares. Actual spend comes from Cost Management once apps run on Azure.`,
  };

  // 6. Graduation
  const candidates = apps.filter((a) => a.graduate.length);
  const graduation = {
    answer: candidates.length
      ? `${plural(candidates.length, 'app')} should be considered for a supported team: ${list(candidates.map((a) => `${a.app} (${a.graduate.join('; ')})`))}.`
      : 'None yet: every app fits citizen hosting.',
    apps: candidates.map((a) => ({ app: a.app, tier: a.tier, owner: a.owner, reasons: a.graduate })),
  };

  // 7. Evidence for each control
  const matrix = standards.controls.map((c) => {
    const applies = apps.filter((a) => a.controls.includes(c.id));
    const checked = applies.filter((a) => a.controlStatus[c.id]);
    return {
      control: c.id,
      title: c.title,
      applies: applies.length,
      checked: checked.length,
      passing: checked.filter((a) => a.controlStatus[c.id] !== 'fail').length,
      failing: checked.filter((a) => a.controlStatus[c.id] === 'fail').map((a) => a.app),
      warning: checked.filter((a) => a.controlStatus[c.id] === 'warn').map((a) => a.app),
    };
  });
  const inUse = matrix.filter((r) => r.applies);
  const gaps = inUse.filter((r) => r.failing.length);
  const evidence = {
    answer: apps.length
      ? `${inUse.length - gaps.length} of the ${inUse.length} controls in use pass on every app they apply to.` +
        (gaps.length ? ` ${plural(gaps.length, 'has gaps', 'have gaps')}: ${list(gaps.map((r) => `${r.control} ${r.title} (${list(r.failing)})`))}.` : '') +
        ' Every pull request and deploy keeps its check results, so the evidence for each app is its pipeline history.'
      : 'No apps to show evidence for.',
    controls: matrix,
  };

  // 8. Estate: where the apps run (cloud team)
  const { platform } = standards;
  const location = platform.allowedRegions[0];
  const landingZones = TIERS.filter((tr) => byTier[tr]).map((tr) => ({
    tier: tr,
    name: tierName(tr),
    landingZone: standards.tiers[tr].landingZone,
    deployEnvironment: standards.tiers[tr].environment,
    apps: apps.filter((a) => a.tier === tr).map((a) => a.app),
  }));
  const untagged = apps.filter((a) => a.hosting.missingTags.length);
  const offshore = apps.filter((a) => [...a.failing, ...a.warnings].some((f) => f.check === 'residency'));
  const estate = {
    answer: apps.length
      ? [
          `${plural(apps.length, 'app')} would run in one shared environment (${platform.hosting.containerAppsEnvironment} in ${location}), across ${plural(landingZones.length, 'landing zone')}: ${list(landingZones.map((z) => `${z.landingZone} (${z.apps.length})`))}.`,
          untagged.length
            ? `${list(untagged.map((a) => `${a.app} is missing ${list(a.hosting.missingTags)}`))}.`
            : `Every app carries the ${plural(platform.requiredTags.length, 'required tag')} (${list(platform.requiredTags)}).`,
          offshore.length
            ? `${list(offshore.map((a) => a.app))} ${offshore.length === 1 ? 'refers' : 'refer'} to a region outside ${list(platform.allowedRegions)} and can't merge until that's fixed.`
            : `No app refers to a region outside ${list(platform.allowedRegions)}.`,
        ].join(' ')
      : 'No apps to place.',
    environment: platform.hosting.containerAppsEnvironment,
    location,
    allowedRegions: platform.allowedRegions,
    requiredTags: platform.requiredTags,
    landingZones,
    untagged: untagged.map((a) => ({ app: a.app, missing: a.hosting.missingTags })),
    offshore: offshore.map((a) => a.app),
  };

  // 9. Capacity: everything busy at once (cloud team)
  const replica = platform.hosting.replica;
  const peakCpu = round2(apps.length * replica.maxReplicas * replica.cpu);
  const peakGi = round2(apps.length * replica.maxReplicas * replica.memoryGi);
  const flatOut = round2(apps.reduce((s, a) => s + a.hosting.flatOutAud, 0));
  const hostingExpected = round2(apps.reduce((s, a) => s + a.hosting.hostingAud, 0));
  const logsGb = round2(apps.reduce((s, a) => s + a.hosting.logsGb, 0));
  const capacity = {
    answer: apps.length
      ? `At their limits (${plural(replica.maxReplicas, 'replica')} of ${replica.cpu} vCPU and ${replica.memoryGi} GiB each) the ${plural(apps.length, 'app')} would use ${peakCpu} vCPU and ${peakGi} GiB if every one got busy at once; compare that with the environment's core quota, which depends on the subscription.` +
        (replica.minReplicas
          ? ` Every app keeps ${plural(replica.minReplicas, 'replica')} running when idle.`
          : ' No app keeps a replica running when idle, so a quiet day costs next to nothing.') +
        ` Flat out all month, hosting would cost at most ${aud(flatOut)} a month, against about ${aud(hostingExpected)} expected. Logs come to about ${logsGb} GB a month.`
      : 'No apps, no load.',
    replica,
    peak: { vcpu: peakCpu, memoryGi: peakGi },
    flatOutAud: flatOut,
    hostingExpectedAud: hostingExpected,
    logsGbPerMonth: logsGb,
    apps: apps.map((a) => ({ app: a.app, users: a.cost.users, hostingAud: a.hosting.hostingAud, flatOutAud: a.hosting.flatOutAud, budgetAud: a.cost.budgetAud, logsGb: a.hosting.logsGb })),
  };

  // 10. Portability: what a change of cloud would touch (cloud team)
  const modulesDir = path.join(INFRA_DIR, 'modules');
  const modules = existsSync(modulesDir) ? readdirSync(modulesDir).sort() : [];
  const spread = apps.filter((a) => a.hosting.signInHeaderFiles.length);
  /** @type {Map<string, string[]>} */
  const aiMap = new Map();
  for (const a of apps) if (a.hosting.aiEndpoint) aiMap.set(a.hosting.aiEndpoint, [...(aiMap.get(a.hosting.aiEndpoint) ?? []), a.app]);
  const aiEndpoints = [...aiMap].map(([endpoint, as]) => ({ endpoint, apps: as }));
  const withConnectors = apps.filter((a) => a.sources.length);
  const portability = {
    answer: apps.length
      ? `Every app is a container image that listens on port ${platform.hosting.port} and takes its settings from environment variables, so it moves with the hosting module${modules.length > 1 ? `: the same contract deploys through ${list(modules)} (infra/modules)` : ''}.` +
        (spread.length
          ? ` Sign-in is the main tie, and ${list(spread.map((a) => `${a.app} reads it in ${list(a.hosting.signInHeaderFiles)}`))} as well as src/auth.js, so ${spread.length === 1 ? 'that app needs' : 'those apps need'} more than a one-file change.`
          : ' Sign-in, the main tie, is read in one file in every app (src/auth.js), so a move is the same one-file change in each.') +
        (aiEndpoints.length
          ? ` ${list(aiEndpoints.map((g) => `${plural(g.apps.length, 'app')} ${g.apps.length === 1 ? 'calls' : 'call'} AI at ${g.endpoint}`))}, tied to that provider's API unless the calls go through a gateway.`
          : '') +
        (withConnectors.length ? ` Organisational data comes through the connector gateway by URL, so the ${plural(withConnectors.length, 'app')} using connectors don't change.` : '')
      : 'No apps to move.',
    modules,
    signInSpread: spread.map((a) => ({ app: a.app, files: a.hosting.signInHeaderFiles })),
    aiEndpoints,
    apps: apps.map((a) => ({
      app: a.app,
      signIn: ['src/auth.js', ...a.hosting.signInHeaderFiles],
      aiEndpoint: a.hosting.aiEndpoint ?? null,
      connectors: a.sources.map((x) => x.connector),
    })),
  };

  // 11. What the cloud team needs to do
  /** @type {{ action: string, apps: string[], phrase: string }[]} */
  const todo = [];
  if (expired.length) {
    todo.push({ action: 'Delete or promote expired sandboxes', apps: expired.map((a) => a.app), phrase: `delete or promote ${list(expired.map((a) => `${a.app} (an expired sandbox in ${a.hosting.landingZone})`))}` });
  }
  if (over.length) {
    todo.push({
      action: 'Check apps estimated over budget',
      apps: over.map((a) => a.app),
      phrase: `check why ${list(over.map((a) => `${a.app} is estimated at ${aud(a.cost.monthlyAud)} against ${aud(a.cost.budgetAud)}`))}, before the budget alerts fire`,
    });
  }
  if (candidates.length) {
    todo.push({ action: 'Plan a handover to a supported team', apps: candidates.map((a) => a.app), phrase: `plan a handover to a supported team for ${list(candidates.map((a) => a.app))}` });
  }
  if (overdue.length) {
    todo.push({ action: 'Chase overdue recertifications', apps: overdue.map((a) => a.app), phrase: `chase the ${overdue.length === 1 ? 'owner' : 'owners'} of ${list(overdue.map((a) => a.app))}, overdue for recertification` });
  }
  if (spread.length) {
    todo.push({ action: 'Keep sign-in in src/auth.js', apps: spread.map((a) => a.app), phrase: `ask the ${spread.length === 1 ? 'builder' : 'builders'} of ${list(spread.map((a) => a.app))} to read sign-in only in src/auth.js` });
  }
  const phrases = todo.map((x) => x.phrase);
  const actions = {
    answer: todo.length
      ? `${plural(todo.length, 'thing')} this month: ${phrases.length > 1 ? `${phrases.slice(0, -1).join('; ')}; and ${phrases[phrases.length - 1]}` : phrases[0]}.`
      : 'Nothing needs the cloud team this month.',
    actions: todo.map(({ action, apps: as }) => ({ action, apps: as })),
  };

  return {
    generatedOn: isoDate(today),
    root: path.basename(abs),
    standardsVersion: standards.version,
    pricesAsOf: prices.asOf,
    stage: 'pr',
    /** @type {Audience | undefined} */
    audience: undefined,
    questions: /** @type {readonly (typeof QUESTIONS[number])[]} */ (QUESTIONS),
    answers: { inventory, data, compliance, ownership, cost, graduation, evidence, estate, capacity, portability, actions },
    apps,
    unreadable,
    notYetMeasured: NOT_YET_MEASURED,
  };
}

/** @typedef {ReturnType<typeof buildPortfolio>} Portfolio */

/**
 * The portfolio narrowed to one audience's questions. Every answer stays in
 * `answers`; the formats show only the questions listed.
 * @param {Portfolio} p
 * @param {Audience} audience
 * @returns {Portfolio}
 */
export function forAudience(p, audience) {
  return {
    ...p,
    audience,
    questions: p.questions.filter((q) => q.audience === audience),
    notYetMeasured: p.notYetMeasured.filter((n) => n.audience === audience),
  };
}

// ---------------------------------------------------------------- formats

/** @param {string[][]} rows @param {string} indent */
function textTable(rows, indent) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => indent + r.map((cell, i) => (i === r.length - 1 ? cell : cell.padEnd(widths[i]))).join('  ').trimEnd()).join('\n');
}

/** @param {string[][]} rows */
function mdTable(rows) {
  const esc = (/** @type {string} */ s) => s.replace(/\|/g, '\\|');
  return [rows[0], rows[0].map(() => '---'), ...rows.slice(1)].map((r) => `| ${r.map(esc).join(' | ')} |`).join('\n');
}

/**
 * The detail table behind each answer: a header row, then one row per item.
 * Used by the text and Markdown formats, and by anything that draws its own view.
 * @param {Portfolio} p
 * @param {QuestionId} id
 * @returns {string[][] | undefined}
 */
export function answerTable(p, id) {
  const a = p.answers;
  const money = (/** @type {number} */ n) => aud(n);
  switch (id) {
    case 'inventory':
      return p.apps.length
        ? [['App', 'Tier', 'Business unit', 'Owner', 'Checks', 'Per month'], ...p.apps.map((x) => [x.app, `${x.tier} ${x.tierName}`, x.businessUnit, x.owner, x.ready ? (x.warnings.length ? 'pass, warnings' : 'pass') : 'fail', money(x.cost.monthlyAud)])]
        : undefined;
    case 'data':
      return a.data.connectors.length ? [['Data', 'Steward', 'Used by'], ...a.data.connectors.map((c) => [`${c.name} (${c.classification}${c.personalInfo ? ', personal' : ''})`, c.steward, c.apps.map((x) => `${x.app} ${x.access}`).join(', ')])] : undefined;
    case 'compliance':
      return a.compliance.topFailures.length ? [['Problem', 'Controls', 'Apps'], ...a.compliance.topFailures.map((f) => [f.title, f.controls.join(', '), f.apps.join(', ')])] : undefined;
    case 'ownership':
      return p.apps.length
        ? [
            ['App', 'Owner', 'Backup', 'Last review', 'Next due'],
            ...a.ownership.apps.map((x) => [
              x.app,
              x.owner,
              x.backupOwner,
              x.lastReviewedOn ? longDate(x.lastReviewedOn) : 'not recorded',
              x.expiresOn ? `expires ${longDate(x.expiresOn)}${x.expired ? ' (expired)' : ''}` : x.recertifyBy ? `${longDate(x.recertifyBy)}${x.recertification === 'overdue' ? ' (overdue)' : x.recertification === 'due-soon' ? ' (soon)' : ''}` : '-',
            ]),
          ]
        : undefined;
    case 'cost':
      return a.cost.byBusinessUnit.length ? [['Business unit', 'Cost centres', 'Apps', 'Per month', 'Budget'], ...a.cost.byBusinessUnit.map((u) => [u.businessUnit, u.costCentres.join(', '), String(u.apps.length), money(u.monthlyAud), money(u.budgetAud)])] : undefined;
    case 'graduation':
      return a.graduation.apps.length ? [['App', 'Tier', 'Owner', 'Why'], ...a.graduation.apps.map((x) => [x.app, x.tier, x.owner, x.reasons.join('; ')])] : undefined;
    case 'evidence':
      return a.evidence.controls.some((c) => c.applies)
        ? [['Control', 'Applies to', 'Passing', 'Gaps'], ...a.evidence.controls.filter((c) => c.applies).map((c) => [`${c.control} ${c.title}`, String(c.applies), String(c.passing), c.failing.join(', ') || '-'])]
        : undefined;
    case 'estate':
      return a.estate.landingZones.length
        ? [['Landing zone', 'Tier', 'Deploys from', 'Apps'], ...a.estate.landingZones.map((z) => [z.landingZone, `${z.tier} ${z.name}`, `${z.deployEnvironment} environment`, z.apps.join(', ')])]
        : undefined;
    case 'capacity':
      return a.capacity.apps.length
        ? [['App', 'Users', 'Hosting expected', 'Flat out', 'Budget', 'Logs'], ...a.capacity.apps.map((x) => [x.app, x.users.toLocaleString('en-AU'), money(x.hostingAud), money(x.flatOutAud), money(x.budgetAud), `${x.logsGb} GB`])]
        : undefined;
    case 'portability':
      return a.portability.apps.length
        ? [['App', 'Sign-in read in', 'AI endpoint', 'Connectors'], ...a.portability.apps.map((x) => [x.app, x.signIn.join(', '), x.aiEndpoint ?? '-', x.connectors.join(', ') || '-'])]
        : undefined;
    case 'actions':
      return a.actions.actions.length ? [['Action', 'Apps'], ...a.actions.actions.map((x) => [x.action, x.apps.join(', ')])] : undefined;
    default:
      return undefined;
  }
}

/** @param {Portfolio} p @param {QuestionId | undefined} only */
const chosen = (p, only) => p.questions.filter((q) => !only || q.id === only);

/** @param {Portfolio} p */
const header = (p) =>
  `CHP portfolio${p.audience ? ` · ${AUDIENCES[p.audience]}` : ''} · ${plural(p.apps.length + p.unreadable.length, 'app')} · standards ${p.standardsVersion} · ${longDate(p.generatedOn)}`;

/**
 * Each question with its answer in a sentence, then the detail behind it.
 * @param {Portfolio} p
 * @param {{ question?: QuestionId, colour?: boolean }} [opts]
 */
export function formatPortfolioText(p, { question, colour = false } = {}) {
  const paint = (/** @type {string} */ code) => (/** @type {string} */ s) => (colour ? `\x1b[${code}m${s}\x1b[0m` : s);
  const bold = paint('1');
  const dim = paint('2');
  const out = [bold(header(p)), ''];
  chosen(p, question).forEach((q) => {
    out.push(bold(`${p.questions.indexOf(q) + 1}. ${q.question}`));
    out.push(dim(`   Asked by: ${q.who}`));
    out.push(`   ${p.answers[q.id].answer}`);
    const rows = answerTable(p, q.id);
    if (rows) out.push('', textTable(rows, '   '));
    if (q.id === 'cost') out.push('', dim(`   ${p.answers.cost.basis}`));
    out.push('');
  });
  if (!question) {
    out.push(bold('Not measured yet'));
    for (const n of p.notYetMeasured) out.push(`   ${n.question} ${dim(n.source)}`);
  }
  return out.join('\n').trimEnd();
}

/**
 * The same report in Markdown, for a GitHub job summary, a wiki page or an email.
 * @param {Portfolio} p
 * @param {{ question?: QuestionId }} [opts]
 */
export function formatPortfolioMarkdown(p, { question } = {}) {
  const out = [`# ${header(p)}`, ''];
  if (!question) {
    out.push('| Question | Answer |', '| --- | --- |');
    for (const q of p.questions) out.push(`| ${q.question} | ${p.answers[q.id].answer.replace(/\|/g, '\\|')} |`);
    out.push('');
  }
  for (const q of chosen(p, question)) {
    out.push(`## ${q.question}`, '', `*Asked by: ${q.who}*`, '', p.answers[q.id].answer, '');
    const rows = answerTable(p, q.id);
    if (rows) out.push(mdTable(rows), '');
    if (q.id === 'cost') out.push(`*${p.answers.cost.basis}*`, '');
  }
  if (!question) {
    out.push('## Not measured yet', '');
    for (const n of p.notYetMeasured) out.push(`- **${n.question}** ${n.source}`);
  }
  return out.join('\n').trimEnd();
}
