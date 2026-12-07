// @ts-check
// Reads and validates app.manifest.yaml, and derives the tier from it.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Ajv from 'ajv';
import YAML from 'yaml';
import { getConnector, loadStandards, maxTier, tierRank } from './standards.js';

export const MANIFEST_FILE = 'app.manifest.yaml';

/** @type {import('ajv').ValidateFunction | undefined} */
let validator;

function getValidator() {
  if (!validator) {
    const ajv = new Ajv({ allErrors: true, strict: true });
    validator = ajv.compile(loadStandards().manifestSchema);
  }
  return validator;
}

/**
 * @param {unknown} manifest
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateManifest(manifest) {
  const validate = getValidator();
  const valid = /** @type {boolean} */ (validate(manifest));
  const errors = (validate.errors ?? []).map((e) => {
    const where = e.instancePath ? e.instancePath.slice(1).replaceAll('/', '.') : 'manifest';
    if (e.keyword === 'additionalProperties') return `${where}: unknown field '${e.params.additionalProperty}'`;
    if (e.keyword === 'enum') return `${where}: must be one of ${e.params.allowedValues.join(', ')}`;
    if (e.keyword === 'required') return `${where}: missing '${e.params.missingProperty}'`;
    return `${where}: ${e.message}`;
  });
  return { valid, errors };
}

/**
 * @param {string} dir
 * @returns {{ found: boolean, manifest?: any, errors: string[], file: string }}
 */
export function loadManifest(dir) {
  const file = path.join(dir, MANIFEST_FILE);
  if (!existsSync(file)) return { found: false, errors: [`${MANIFEST_FILE} not found`], file };
  let manifest;
  try {
    manifest = YAML.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    return { found: true, errors: [`${MANIFEST_FILE} is not valid YAML: ${/** @type {Error} */ (err).message}`], file };
  }
  const { errors } = validateManifest(manifest);
  return { found: true, manifest, errors, file };
}

/**
 * The tier rules. Starts at T1 (team app), drops to T0 only for a personal
 * experiment with no organisational data, and rises with data, audience and
 * criticality. Unknown or partial input is treated cautiously.
 *
 * @param {any} m manifest (may be partial)
 * @returns {{ tier: string, reasons: { tier: string, reason: string }[] }}
 */
export function deriveTier(m) {
  /** @type {{ tier: string, reason: string }[]} */
  const reasons = [];
  const sources = Array.isArray(m?.dataSources) ? m.dataSources : [];
  const ai = Boolean(m?.aiUse?.enabled);

  const sandbox =
    m?.criticality === 'personal' &&
    m?.audience === 'internal-staff' &&
    (m?.dataClassification === 'public' || m?.dataClassification === 'internal') &&
    m?.personalInfo === false &&
    sources.length === 0;

  let tier = sandbox ? 'T0' : 'T1';
  if (sandbox) reasons.push({ tier: 'T0', reason: 'personal experiment with no organisational data' });
  else reasons.push({ tier: 'T1', reason: 'starting tier for a team app' });

  /** @param {string} t @param {string} reason */
  const bump = (t, reason) => {
    reasons.push({ tier: t, reason });
    tier = maxTier(tier, t);
  };

  if (m?.personalInfo === true) bump('T2', 'handles personal information');
  if (m?.dataClassification === 'sensitive') bump('T2', 'sensitive data');
  if (m?.dataClassification === 'highly-sensitive') bump('T3', 'highly sensitive data');
  if (m?.audience === 'internal-all') bump('T2', 'open to all staff and students');
  if (m?.audience === 'external') bump('T3', 'open to people outside the organisation');
  if (m?.criticality === 'department') bump('T2', 'department-critical');
  if (m?.criticality === 'enterprise') bump('T3', 'enterprise-critical');

  for (const s of sources) {
    const c = getConnector(s?.connector);
    if (!c) continue;
    if (c.classification === 'highly-sensitive') bump('T3', `uses ${c.id} (highly sensitive)`);
    else if (c.classification === 'sensitive') bump('T2', `uses ${c.id} (sensitive)`);
    if (c.personalInfo) bump('T2', `uses ${c.id}, which holds personal information`);
    if (s.access === 'write' && tierRank(tier) < 2) bump('T2', `writes to ${c.id}`);
  }

  if (ai && tierRank(tier) < 1) bump('T1', 'calls an AI model');

  // Keep only the reasons that set the final tier, plus the base reason when nothing raised it.
  const decisive = reasons.filter((r) => r.tier === tier);
  return { tier, reasons: decisive.length ? decisive : reasons.slice(0, 1) };
}

/**
 * Declared vs derived tier, and the effective tier controls are applied at.
 * @param {any} manifest
 */
export function tierSummary(manifest) {
  const derived = deriveTier(manifest);
  const declared = typeof manifest?.tier === 'string' ? manifest.tier : undefined;
  const effective = declared ? maxTier(declared, derived.tier) : derived.tier;
  return { declared, derived: derived.tier, effective, reasons: derived.reasons };
}

/**
 * Resource tags for the deploy step (C18).
 * @param {any} manifest
 */
export function resourceTags(manifest) {
  const { effective } = tierSummary(manifest);
  return {
    app: manifest.app,
    owner: manifest.owner,
    backupOwner: manifest.backupOwner,
    costCentre: manifest.costCentre,
    businessUnit: manifest.businessUnit,
    tier: effective,
    dataClassification: manifest.dataClassification,
    managedBy: 'chp',
  };
}
