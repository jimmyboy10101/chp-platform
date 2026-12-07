// @ts-check
// Monthly cost estimate for an app (control C18): hosting, requests, logs and
// AI, priced from standards/prices.yaml at the replica size in
// standards/platform.yaml, against the tier's budget or an approved override.
// Behind `chp cost`, the cost check and the estimate_cost MCP tool.

import { loadStandards } from './standards.js';

/**
 * @typedef {{ users?: number, requestsPerUserPerDay?: number, busyHoursPerDay?: number,
 *   ai?: { requestsPerDay: number, tokensPerRequest: number },
 *   budget?: { monthlyAud: number, approvalRef: string } }} CostInput
 * @typedef {{ app?: string, aiUse?: { enabled?: boolean }, cost?: CostInput }} EstimateInput
 * @typedef {{ id: 'hosting' | 'requests' | 'logs' | 'ai', label: string, aud: number, basis: string }} CostLine
 */

const round2 = (/** @type {number} */ n) => Math.round(n * 100) / 100;
const aud = (/** @type {number} */ n) => `A$${round2(n).toFixed(2)}`;
const budgetAud = (/** @type {number} */ n) => (Number.isInteger(n) ? `A$${n}` : aud(n));
const count = (/** @type {number} */ n) => Math.round(n).toLocaleString('en-AU');
/** @param {number} n */
const num = (n) => (Number.isInteger(n) ? String(n) : String(round2(n)));
/** @param {number} n @param {string} one @param {string} [many] */
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

/**
 * Estimate an app's monthly cost.
 * @param {EstimateInput} input a manifest, or the parts of one: aiUse and cost
 * @param {{ tier: string }} opts the app's effective tier, which sets the default budget
 */
export function estimateCost(input, { tier }) {
  const { prices, platform, tiers } = loadStandards();
  const t = tiers[tier];
  if (!t) throw new Error(`Unknown tier ${tier}. Use T0, T1, T2 or T3.`);
  const ca = prices.containerApps;
  const a = prices.assumptions;
  const replica = platform.hosting.replica;
  const cost = input.cost ?? {};
  const users = cost.users ?? a.defaults.users;
  const requestsPerUserPerDay = cost.requestsPerUserPerDay ?? a.defaults.requestsPerUserPerDay;
  const busyHoursPerDay = Math.min(cost.busyHoursPerDay ?? a.defaults.busyHoursPerDay, 24);
  const days = a.workingDaysPerMonth;

  // Hosting: one replica runs while the app is busy. With zero minimum
  // replicas it scales to zero the rest of the month and costs nothing then.
  const busySeconds = busyHoursPerDay * 3600 * days;
  const idleSeconds = replica.minReplicas > 0 ? Math.max(a.daysPerMonth * 86400 - busySeconds, 0) * replica.minReplicas : 0;
  const hosting =
    busySeconds * (replica.cpu * ca.vcpuSecondActive + replica.memoryGi * ca.gibSecond) +
    idleSeconds * (replica.cpu * ca.vcpuSecondIdle + replica.memoryGi * ca.gibSecond);

  const requests = users * requestsPerUserPerDay * days;
  const logGb = a.baselineLogGbPerMonth + (requests * a.logKbPerRequest) / 1_000_000;

  const aiDeclared = Boolean(input.aiUse?.enabled);
  const tokens = cost.ai ? cost.ai.requestsPerDay * cost.ai.tokensPerRequest * days : 0;
  const aiAud = (tokens / 1_000_000) * prices.ai.usdPerMillionTokens * prices.usdToAud;

  /** @type {CostLine[]} */
  const lines = [
    {
      id: 'hosting',
      label: 'Hosting',
      aud: round2(hosting),
      basis: `${num(replica.cpu)} vCPU, ${num(replica.memoryGi)} GiB for ${plural(busyHoursPerDay, 'busy hour')} a working day; ${replica.minReplicas > 0 ? `${plural(replica.minReplicas, 'replica')} always on` : 'scales to zero otherwise'}`,
    },
    { id: 'requests', label: 'Requests', aud: round2((requests / 1_000_000) * ca.perMillionRequests), basis: `${count(requests)} requests a month` },
    { id: 'logs', label: 'Logs', aud: round2(logGb * prices.logAnalytics.perGbIngested), basis: `${round2(logGb).toFixed(2)} GB a month into Log Analytics` },
    {
      id: 'ai',
      label: 'AI',
      aud: round2(aiAud),
      basis: cost.ai
        ? `${count(tokens)} tokens a month at US$${prices.ai.usdPerMillionTokens.toFixed(2)} per million${prices.ai.placeholder ? ' (placeholder rate)' : ''}`
        : aiDeclared
          ? 'Not estimated: add cost.ai to app.manifest.yaml'
          : 'No AI declared',
    },
  ];
  const totalAud = round2(lines.reduce((sum, l) => sum + l.aud, 0));

  const budget = cost.budget
    ? { aud: cost.budget.monthlyAud, source: /** @type {const} */ ('manifest'), approvalRef: cost.budget.approvalRef }
    : { aud: t.monthlyBudgetAud, source: /** @type {const} */ ('tier') };
  const withinBudget = totalAud <= budget.aud;

  const grantAud = round2(
    ca.freeGrant.vcpuSeconds * ca.vcpuSecondActive + ca.freeGrant.gibSeconds * ca.gibSecond + (ca.freeGrant.requests / 1_000_000) * ca.perMillionRequests,
  );
  /** @type {string[]} */
  const notes = [
    `Prices: ${prices.source}, ${prices.region}, as of ${prices.asOf}.`,
    `Shown before the subscription's free grant (${count(ca.freeGrant.vcpuSeconds)} vCPU-seconds, ${count(ca.freeGrant.gibSeconds)} GiB-seconds and ${count(ca.freeGrant.requests)} requests a month, about ${aud(grantAud)}), which every app shares.`,
  ];
  if (cost.ai && prices.ai.placeholder) {
    notes.push(`AI is priced at a placeholder US$${prices.ai.usdPerMillionTokens.toFixed(2)} per million tokens. Ask the platform team for the approved endpoint's price.`);
  }
  if (aiDeclared && !cost.ai) notes.push('AI use is declared but not estimated, so the total leaves it out. Add cost.ai with requests a day and tokens a request.');

  return {
    app: input.app,
    tier,
    tierName: t.name,
    currency: prices.currency,
    asOf: prices.asOf,
    lines,
    totalAud,
    budget,
    withinBudget,
    overByAud: withinBudget ? 0 : round2(totalAud - budget.aud),
    assumptions: {
      fromManifest: Boolean(input.cost && (cost.users !== undefined || cost.requestsPerUserPerDay !== undefined || cost.busyHoursPerDay !== undefined)),
      users,
      requestsPerUserPerDay,
      busyHoursPerDay,
      workingDaysPerMonth: days,
      replica,
      ...(cost.ai ? { aiRequestsPerDay: cost.ai.requestsPerDay, aiTokensPerRequest: cost.ai.tokensPerRequest } : {}),
    },
    notes,
  };
}

/** @typedef {ReturnType<typeof estimateCost>} Estimate */

/** The budget in words: "the T1 Team budget of A$20". @param {Estimate} e */
export function budgetWords(e) {
  return e.budget.source === 'manifest'
    ? `the agreed budget of ${budgetAud(e.budget.aud)} (${e.budget.approvalRef})`
    : `the ${e.tier} ${e.tierName} budget of ${budgetAud(e.budget.aud)}`;
}

/** One line for check summaries and the PR step summary. @param {Estimate} e */
export function costSummary(e) {
  const ai = e.lines.find((l) => l.id === 'ai');
  const aiNote = ai && ai.basis.startsWith('Not estimated') ? ' (AI not included)' : '';
  return `estimate ${aud(e.totalAud)}/month${aiNote} of ${budgetAud(e.budget.aud)} budget`;
}

/**
 * The estimate as a short readable report.
 * @param {Estimate} e
 * @param {{ colour?: boolean }} [opts]
 */
export function formatCost(e, { colour = false } = {}) {
  const paint = (/** @type {string} */ code) => (/** @type {string} */ s) => (colour ? `\x1b[${code}m${s}\x1b[0m` : s);
  const green = paint('32');
  const yellow = paint('33');
  const dim = paint('2');
  const who = e.app ? `${e.app}: ` : '';
  const head = e.withinBudget
    ? `${green('✔')} ${who}estimated ${aud(e.totalAud)} a month, within ${budgetWords(e)}`
    : `${yellow('!')} ${who}estimated ${aud(e.totalAud)} a month, ${aud(e.overByAud)} over ${budgetWords(e)}`;
  const width = Math.max(...e.lines.map((l) => aud(l.aud).length), aud(e.totalAud).length);
  const out = [head, ''];
  for (const l of e.lines) out.push(`  ${l.label.padEnd(9)} ${aud(l.aud).padStart(width)}   ${dim(l.basis)}`);
  out.push(`  ${'Total'.padEnd(9)} ${aud(e.totalAud).padStart(width)}`);
  out.push('');
  const s = e.assumptions;
  out.push(
    `Based on ${plural(s.users, 'user')}, ${plural(s.requestsPerUserPerDay, 'request')} per user a working day, ${plural(s.busyHoursPerDay, 'busy hour')} a working day and ${s.workingDaysPerMonth} working days a month${s.fromManifest ? '' : ' (the platform defaults)'}.`,
  );
  for (const n of e.notes) out.push(dim(n));
  if (!e.withinBudget) {
    out.push('');
    out.push('To bring it under budget: lower the expected use, cut always-on replicas, logging or AI calls, or agree a higher budget with the business unit and record it under cost.budget with its approval reference.');
  }
  out.push(dim('Change the assumptions under cost: in app.manifest.yaml.'));
  return out.join('\n');
}
