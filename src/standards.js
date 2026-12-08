// @ts-check
// Loads the standards in ../standards: one source of truth for the CLI,
// the MCP server, the agent pack and the pipeline.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

export const PLATFORM_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const STANDARDS_DIR = path.join(PLATFORM_ROOT, 'standards');
export const TIERS = /** @type {const} */ (['T0', 'T1', 'T2', 'T3']);

/**
 * @typedef {{ id: string, title: string, statement: string,
 *   appliesTo: { tiers: string[], when?: string }, sources: string[], owner: string, status: string,
 *   checks: { advise: { skill?: string, guidance: string },
 *             gate: { chpCheck?: string | string[], tool: string, blocking: boolean, rule: string },
 *             enforce: Record<string, string> },
 *   evidence?: string[] }} Control
 * @typedef {{ id: string, name: string, description: string, access: string[], preApproved: string[],
 *   personalInfo: boolean, classification: string, steward: string, envVar: string }} Connector
 * @typedef {{ name: string, summary: string, landingZone: string, environment: string,
 *   monthlyBudgetAud: number, approvals: string[], deploy: string, expiresAfterDays?: number,
 *   recertifyEveryDays?: number }} Tier
 * @typedef {{ cpu: number, memoryGi: number, minReplicas: number, maxReplicas: number }} Replica
 * @typedef {{ provider: string, service: string, containerAppsEnvironment: string, registry: string,
 *   port: number, connectorGateway?: string, signInHeader?: string, replica: Replica }} Hosting
 * @typedef {{ organisation: string, staffEmailDomain: string, identityProvider: string, platformRepo: string,
 *   hosting: Hosting, allowedRegions: string[], requiredTags: string[],
 *   approvedAiEndpoints: string[], allowedOutboundHosts: string[], nonNetworkHosts: string[],
 *   unapprovedAiHosts: string[], aiPackages: string[] }} Platform
 * @typedef {{ asOf: string, currency: string, region: string, source: string, usdToAud: number,
 *   containerApps: { vcpuSecondActive: number, vcpuSecondIdle: number, gibSecond: number, perMillionRequests: number,
 *     freeGrant: { vcpuSeconds: number, gibSeconds: number, requests: number } },
 *   logAnalytics: { perGbIngested: number, retentionDaysIncluded: number },
 *   ai: { usdPerMillionTokens: number, placeholder: boolean },
 *   assumptions: { daysPerMonth: number, workingDaysPerMonth: number, logKbPerRequest: number,
 *     baselineLogGbPerMonth: number,
 *     defaults: { users: number, requestsPerUserPerDay: number, busyHoursPerDay: number } } }} Prices
 * @typedef {{ version: string, controls: Control[], connectors: Connector[], platform: Platform,
 *   tiers: Record<string, Tier>, prices: Prices, manifestSchema: object }} Standards
 */

/** @type {Standards | undefined} */
let cache;

/** @returns {Standards} */
export function loadStandards() {
  if (cache) return cache;
  /** @param {string} file */
  const yaml = (file) => YAML.parse(readFileSync(path.join(STANDARDS_DIR, file), 'utf8'));
  const controls = yaml('controls.yaml');
  cache = {
    version: controls.version,
    controls: controls.controls,
    connectors: yaml('connectors.yaml').connectors,
    platform: yaml('platform.yaml'),
    tiers: yaml('tiers.yaml').tiers,
    prices: yaml('prices.yaml'),
    manifestSchema: JSON.parse(readFileSync(path.join(STANDARDS_DIR, 'manifest.schema.json'), 'utf8')),
  };
  return cache;
}

/** @param {string} tier */
export function tierRank(tier) {
  return TIERS.indexOf(/** @type {any} */ (tier));
}

/** @param {...string} tiers */
export function maxTier(...tiers) {
  return tiers.filter((t) => tierRank(t) >= 0).reduce((a, b) => (tierRank(b) > tierRank(a) ? b : a), 'T0');
}

/**
 * Controls that apply to an app at this tier.
 * @param {string} tier
 * @param {{ aiUse?: boolean }} [opts]
 */
export function controlsForTier(tier, { aiUse = false } = {}) {
  return loadStandards().controls.filter(
    (c) => c.appliesTo.tiers.includes(tier) && (c.appliesTo.when !== 'aiUse' || aiUse),
  );
}

/** @param {string} id */
export function getControl(id) {
  const wanted = id.trim().toUpperCase();
  return loadStandards().controls.find((c) => c.id === wanted);
}

/** @param {string} id */
export function getConnector(id) {
  return loadStandards().connectors.find((c) => c.id === id);
}

/**
 * Matches a host against a pattern list. '*.example.edu' matches any subdomain
 * (and example.edu itself).
 * @param {string} host
 * @param {string[]} patterns
 */
export function hostMatches(host, patterns) {
  const h = host.toLowerCase();
  return patterns.some((p) => {
    const pat = p.toLowerCase();
    if (pat.startsWith('*.')) return h === pat.slice(2) || h.endsWith(pat.slice(1));
    return h === pat;
  });
}
