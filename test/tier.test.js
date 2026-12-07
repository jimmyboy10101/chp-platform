// @ts-check
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { deriveTier, validateManifest } from '../src/manifest.js';
import { controlsForTier, loadStandards } from '../src/standards.js';
import { BASE_MANIFEST } from './fixture.js';

/** @param {Record<string, unknown>} change */
const tierOf = (change) => deriveTier({ ...BASE_MANIFEST, ...change }).tier;

describe('deriveTier', () => {
  it('starts a team app at T1', () => {
    assert.equal(tierOf({}), 'T1');
  });

  it('gives a personal experiment with no data T0', () => {
    assert.equal(tierOf({ criticality: 'personal' }), 'T0');
  });

  it('keeps a personal app at T1 once it uses organisational data', () => {
    assert.equal(tierOf({ criticality: 'personal', dataSources: [{ connector: 'course-catalogue', access: 'read' }] }), 'T1');
  });

  it('moves AI apps out of the sandbox', () => {
    assert.equal(tierOf({ criticality: 'personal', aiUse: { enabled: true } }), 'T1');
  });

  it('raises personal information, sensitive data and wide audiences to T2', () => {
    assert.equal(tierOf({ personalInfo: true }), 'T2');
    assert.equal(tierOf({ dataClassification: 'sensitive' }), 'T2');
    assert.equal(tierOf({ audience: 'internal-all' }), 'T2');
    assert.equal(tierOf({ criticality: 'department' }), 'T2');
  });

  it('raises connectors by what they hold', () => {
    const r = deriveTier({ ...BASE_MANIFEST, dataSources: [{ connector: 'staff-directory', access: 'read' }] });
    assert.equal(r.tier, 'T2');
    assert.ok(r.reasons.some((x) => /staff-directory/.test(x.reason)));
    assert.equal(tierOf({ dataSources: [{ connector: 'finance-ledger', access: 'read' }] }), 'T2');
    assert.equal(tierOf({ dataSources: [{ connector: 'student-records', access: 'read' }] }), 'T3');
    assert.equal(tierOf({ dataSources: [{ connector: 'room-bookings', access: 'write' }] }), 'T2');
  });

  it('raises external audiences, highly sensitive data and enterprise criticality to T3', () => {
    assert.equal(tierOf({ audience: 'external' }), 'T3');
    assert.equal(tierOf({ dataClassification: 'highly-sensitive' }), 'T3');
    assert.equal(tierOf({ criticality: 'enterprise' }), 'T3');
  });

  it('copes with a partial manifest', () => {
    assert.equal(deriveTier({}).tier, 'T1');
    assert.equal(deriveTier({ personalInfo: true }).tier, 'T2');
  });
});

describe('validateManifest', () => {
  it('accepts the base manifest', () => {
    assert.deepEqual(validateManifest(BASE_MANIFEST), { valid: true, errors: [] });
  });

  it('explains what is wrong in plain terms', () => {
    const { valid, errors } = validateManifest({ ...BASE_MANIFEST, audience: 'everyone', app: 'Bad Name', extra: 1 });
    assert.equal(valid, false);
    assert.ok(errors.some((e) => e.startsWith('audience: must be one of')));
    assert.ok(errors.some((e) => e.startsWith('app:')));
    assert.ok(errors.some((e) => e.includes("unknown field 'extra'")));
  });

  it('reports missing fields', () => {
    const { owner, ...rest } = BASE_MANIFEST;
    assert.ok(validateManifest(rest).errors.includes("manifest: missing 'owner'"));
  });
});

describe('standards', () => {
  it('has 18 controls, each with advise, gate and enforce', () => {
    const { controls } = loadStandards();
    assert.equal(controls.length, 18);
    for (const c of controls) {
      assert.ok(c.checks.advise.guidance, `${c.id} advise`);
      assert.ok(c.checks.gate.rule, `${c.id} gate`);
      assert.ok(c.checks.enforce.azure, `${c.id} enforce`);
    }
  });

  it('applies C14 only to AI apps and C07 only from T2', () => {
    const ids = (/** @type {string} */ t, ai = false) => controlsForTier(t, { aiUse: ai }).map((c) => c.id);
    assert.ok(!ids('T1').includes('C14'));
    assert.ok(ids('T1', true).includes('C14'));
    assert.ok(!ids('T1').includes('C07'));
    assert.ok(ids('T2').includes('C07'));
    assert.deepEqual(ids('T0'), ['C01', 'C03', 'C05', 'C12', 'C15', 'C18']);
  });
});
