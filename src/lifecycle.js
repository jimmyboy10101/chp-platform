// @ts-check
// Lifecycle dates for control C15: when a sandbox expires and when the owner
// must next recertify the app. The intervals live in standards/tiers.yaml; the
// dates live in the manifest's lifecycle block.

import { loadStandards } from './standards.js';

/** Days before the due date that count as "due soon". */
export const DUE_SOON_DAYS = 30;

const DAY = 86_400_000;

/** A date as YYYY-MM-DD in local time (today by default). @param {Date} [now] */
export function isoDate(now = new Date()) {
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** @param {unknown} s @returns {number | undefined} */
function parse(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isNaN(t) ? undefined : t;
}

/** @param {number} t */
const iso = (t) => new Date(t).toISOString().slice(0, 10);

/** "1 Sep 2026". @param {string} s */
export function longDate(s) {
  return new Date(`${s}T00:00:00Z`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/**
 * @typedef {'current' | 'due-soon' | 'overdue' | 'not-recorded' | 'not-required'} RecertStatus
 * @typedef {{ createdOn?: string, recertifiedOn?: string, lastReviewedOn?: string,
 *   recertifyBy?: string, recertification: RecertStatus, daysUntilDue?: number,
 *   expiresOn?: string, expired: boolean }} Lifecycle
 */

/**
 * Where an app stands on recertification and, for sandboxes, expiry.
 * The last review is recertifiedOn, or createdOn if it has never been recertified.
 * @param {{ lifecycle?: { createdOn?: string, recertifiedOn?: string } }} m the manifest
 * @param {string} tier the app's effective tier
 * @param {{ today?: Date }} [opts]
 * @returns {Lifecycle}
 */
export function lifecycleStatus(m, tier, { today = new Date() } = {}) {
  const t = loadStandards().tiers[tier];
  const now = parse(isoDate(today)) ?? today.getTime();
  const created = parse(m.lifecycle?.createdOn);
  const recertified = parse(m.lifecycle?.recertifiedOn);
  const last = recertified ?? created;
  /** @type {Lifecycle} */
  const out = {
    ...(created !== undefined ? { createdOn: iso(created) } : {}),
    ...(recertified !== undefined ? { recertifiedOn: iso(recertified) } : {}),
    ...(last !== undefined ? { lastReviewedOn: iso(last) } : {}),
    recertification: 'not-required',
    expired: false,
  };
  if (t?.expiresAfterDays !== undefined && created !== undefined) {
    const expires = created + t.expiresAfterDays * DAY;
    out.expiresOn = iso(expires);
    out.expired = now > expires;
  }
  if (t?.recertifyEveryDays === undefined) return out;
  if (last === undefined) return { ...out, recertification: 'not-recorded' };
  const due = last + t.recertifyEveryDays * DAY;
  const days = Math.round((due - now) / DAY);
  return {
    ...out,
    recertifyBy: iso(due),
    daysUntilDue: days,
    recertification: days < 0 ? 'overdue' : days <= DUE_SOON_DAYS ? 'due-soon' : 'current',
  };
}
