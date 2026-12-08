// @ts-check
// Inputs for the OpenTofu / Terraform code in infra/, written from the standards
// and an app's manifest so no region, tag, tier or size is typed twice.
//
// The app contract (infra/contract/app.schema.json) is cloud-neutral: every
// hosting module under infra/modules takes the same object, so moving an app to
// another cloud means changing the module, not the app or its manifest.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import Ajv from 'ajv';
import { estimateCost } from './cost.js';
import { resourceTags, tierSummary } from './manifest.js';
import { getConnector, loadStandards, PLATFORM_ROOT } from './standards.js';

export const INFRA_DIR = path.join(PLATFORM_ROOT, 'infra');
export const CONTRACT_SCHEMA = path.join(INFRA_DIR, 'contract', 'app.schema.json');

/**
 * @typedef {{ name: string, tier: string, image: string, port: number, cpu: number, memory_gi: number,
 *   min_replicas: number, max_replicas: number, env: Record<string, string>, tags: Record<string, string>,
 *   sign_in: { required: boolean, public_paths: string[] },
 *   budget: { monthly_aud: number, contacts: string[] } }} AppContract
 */

/** @type {import('ajv').ValidateFunction | undefined} */
let validator;

/** The contract's JSON schema. */
export function contractSchema() {
  return JSON.parse(readFileSync(CONTRACT_SCHEMA, 'utf8'));
}

/**
 * @param {unknown} contract
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateContract(contract) {
  validator ??= new Ajv({ allErrors: true, strict: true }).compile(contractSchema());
  const valid = /** @type {boolean} */ (validator(contract));
  const errors = (validator.errors ?? []).map((e) => `${e.instancePath.slice(1).replaceAll('/', '.') || 'app'}: ${e.message}`);
  return { valid, errors };
}

/**
 * Variables for the platform root (infra/azure/platform). The cloud team runs
 * `chp infra platform > standards.auto.tfvars.json` so Azure Policy, the
 * landing zones and the shared environment always match the standards.
 */
export function platformInputs() {
  const { platform, tiers } = loadStandards();
  return {
    location: platform.allowedRegions[0],
    allowed_locations: platform.allowedRegions,
    required_tags: platform.requiredTags,
    environment_name: platform.hosting.containerAppsEnvironment,
    tiers: Object.fromEntries(
      Object.entries(tiers).map(([id, t]) => [id, { name: t.name, resource_group: t.landingZone, environment: t.environment }]),
    ),
  };
}

/**
 * The app as the hosting contract: what to run, how big, which settings, who
 * signs in, the budget and who hears about it. Secrets are never part of it.
 * @param {any} manifest a valid app manifest
 * @param {{ image: string }} opts the image reference the pipeline built
 * @returns {AppContract}
 */
export function appContract(manifest, { image }) {
  const { platform } = loadStandards();
  const { hosting } = platform;
  const tier = tierSummary(manifest).effective;
  const estimate = estimateCost(manifest, { tier });

  /** @type {Record<string, string>} */
  const env = { NODE_ENV: 'production', CHP_APP_NAME: manifest.app };
  const gateway = hosting.connectorGateway?.replace(/\/+$/, '');
  for (const source of manifest.dataSources ?? []) {
    const connector = getConnector(source.connector);
    if (connector && gateway) env[connector.envVar] = `${gateway}/${connector.id}`;
  }

  const tags = Object.fromEntries(
    Object.entries(resourceTags(manifest))
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .map(([key, value]) => [key, String(value)]),
  );

  return {
    name: manifest.app,
    tier,
    image,
    port: hosting.port,
    cpu: hosting.replica.cpu,
    memory_gi: hosting.replica.memoryGi,
    min_replicas: hosting.replica.minReplicas,
    max_replicas: hosting.replica.maxReplicas,
    env,
    tags,
    // C01, C12: every CHP app signs people in at the platform, before any request reaches it.
    sign_in: { required: true, public_paths: [] },
    budget: {
      monthly_aud: estimate.budget.aud,
      contacts: [...new Set([manifest.owner, manifest.backupOwner].filter(Boolean))],
    },
  };
}
