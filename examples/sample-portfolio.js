#!/usr/bin/env node
// @ts-check
// Builds a sample portfolio of twelve apps from the template, for trying
// `chp portfolio` and the get_portfolio MCP tool without real app repos.
// Each app is the template plus a believable history: a pasted key, a missing
// alt text, a privacy assessment still in review, an overdue recertification,
// an expired sandbox, a heavy AI user. Dates are relative to today, so the
// answers read the same whenever you build it.
//
//   node examples/sample-portfolio.js <out-dir> [--template <dir>]
//   node bin/chp.js portfolio <out-dir>

import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import YAML from 'yaml';
import { isoDate } from '../src/lifecycle.js';
import { MANIFEST_FILE } from '../src/manifest.js';
import { defaultTemplateDir, scaffoldApp } from '../src/scaffold.js';

const { values, positionals } = parseArgs({ options: { template: { type: 'string' } }, allowPositionals: true });
const out = positionals[0];
if (!out) {
  process.stderr.write('Usage: node examples/sample-portfolio.js <out-dir> [--template <dir>]\n');
  process.exit(2);
}
const templateDir = values.template ?? defaultTemplateDir();

const ago = (/** @type {number} */ days) => isoDate(new Date(Date.now() - days * 86_400_000));
const mail = (/** @type {string} */ name) => `${name}@example.edu`;
const ENDPOINT = 'example-edu.openai.azure.com';

/**
 * @typedef {{ manifest: Record<string, unknown>, lifecycle?: { createdOn?: string, recertifiedOn?: string } | null,
 *   change?: (dir: string) => void }} Sample
 */

/** @param {string} file @param {string} find @param {string} replace */
function patch(file, find, replace) {
  const text = readFileSync(file, 'utf8');
  if (!text.includes(find)) throw new Error(`${path.basename(file)} has no ${find}`);
  writeFileSync(file, text.replace(find, replace));
}

const base = { archetype: 'web-app', audience: 'internal-staff', dataClassification: 'internal', personalInfo: false, dataSources: [], criticality: 'team' };

/** @type {Sample[]} */
const SAMPLES = [
  {
    manifest: {
      ...base,
      app: 'staff-finder',
      description: 'Find the right person to contact in other departments.',
      owner: mail('alex.chen'),
      backupOwner: mail('sam.okafor'),
      businessUnit: 'Digital Platforms',
      costCentre: 'CC-2040',
      personalInfo: true,
      dataSources: [{ connector: 'staff-directory', access: 'read' }],
      retention: { class: 'Administrative records - 7 years' },
      privacyAssessment: { ref: 'PTA-2026-0142', status: 'approved' },
      cost: { users: 600, requestsPerUserPerDay: 6, busyHoursPerDay: 8 },
    },
    lifecycle: { createdOn: ago(1) },
  },
  {
    manifest: {
      ...base,
      app: 'room-finder',
      description: 'Shows free meeting rooms near you and how to book them.',
      owner: mail('priya.nair'),
      backupOwner: mail('tom.walsh'),
      businessUnit: 'Campus Services',
      costCentre: 'CC-3110',
      dataSources: [{ connector: 'room-bookings', access: 'read' }],
      cost: { users: 300, requestsPerUserPerDay: 4, busyHoursPerDay: 8 },
    },
    lifecycle: { createdOn: ago(420), recertifiedOn: ago(55) },
  },
  {
    manifest: {
      ...base,
      app: 'budget-dashboard',
      description: 'Monthly spend against budget for each cost centre in Finance.',
      owner: mail('priya.nair'),
      backupOwner: mail('daniel.ross'),
      businessUnit: 'Finance',
      costCentre: 'CC-1010',
      dataClassification: 'sensitive',
      dataSources: [{ connector: 'finance-ledger', access: 'read', approvalRef: 'FIN-ACC-2026-031' }],
      retention: { class: 'Financial records - 7 years' },
      cost: { users: 40, requestsPerUserPerDay: 30, busyHoursPerDay: 4 },
    },
    lifecycle: { createdOn: ago(150) },
  },
  {
    manifest: {
      ...base,
      app: 'course-planner',
      description: 'Helps students plan their units, with AI summaries of unit outlines.',
      owner: mail('mei.lin'),
      backupOwner: mail('priya.nair'),
      businessUnit: 'Faculty of Science',
      costCentre: 'CC-5120',
      audience: 'internal-all',
      dataSources: [{ connector: 'course-catalogue', access: 'read' }],
      aiUse: { enabled: true, endpoint: ENDPOINT, purpose: 'Summarise unit outlines', humanReview: true, disclosedToUsers: true },
      retention: { class: 'Student administration - 2 years' },
      cost: { users: 1500, requestsPerUserPerDay: 5, busyHoursPerDay: 10, ai: { requestsPerDay: 200, tokensPerRequest: 2500 } },
    },
    lifecycle: { createdOn: ago(240) },
  },
  {
    manifest: {
      ...base,
      app: 'assignment-feedback',
      description: 'Drafts feedback on student essays for tutors to review and edit.',
      owner: mail('chloe.martin'),
      backupOwner: mail('mei.lin'),
      businessUnit: 'Faculty of Arts',
      costCentre: 'CC-5300',
      personalInfo: true,
      aiUse: { enabled: true, endpoint: ENDPOINT, purpose: 'Draft essay feedback', humanReview: true, disclosedToUsers: true },
      retention: { class: 'Student assessment - 7 years' },
      privacyAssessment: { ref: 'PTA-2026-0118', status: 'approved' },
      cost: { users: 120, requestsPerUserPerDay: 20, busyHoursPerDay: 6, ai: { requestsPerDay: 900, tokensPerRequest: 4000 } },
    },
    lifecycle: { createdOn: ago(90) },
  },
  {
    manifest: {
      ...base,
      app: 'wellbeing-referrals',
      description: 'Lets student advisers refer a student to counselling and track the referral.',
      owner: mail('hannah.ito'),
      backupOwner: mail('sam.okafor'),
      businessUnit: 'Student Life',
      costCentre: 'CC-6200',
      personalInfo: true,
      dataClassification: 'highly-sensitive',
      criticality: 'department',
      dataSources: [{ connector: 'student-records', access: 'read', approvalRef: 'SR-2026-007' }],
      retention: { class: 'Student welfare - 7 years after last contact' },
      privacyAssessment: { ref: 'PIA-2026-0019', status: 'submitted' },
      approvalRef: 'ARB-2026-044',
    },
    lifecycle: { createdOn: ago(30) },
  },
  {
    manifest: {
      ...base,
      app: 'open-day-volunteers',
      description: 'Staff and students sign up for open day shifts.',
      owner: mail('chloe.martin'),
      backupOwner: mail('alex.chen'),
      businessUnit: 'Marketing',
      costCentre: 'CC-7300',
      audience: 'internal-all',
      personalInfo: true,
      retention: { class: 'Administrative records - 2 years' },
      privacyAssessment: { ref: 'PTA-2026-0151', status: 'approved' },
      cost: { users: 400, requestsPerUserPerDay: 3, busyHoursPerDay: 4 },
    },
    lifecycle: { createdOn: ago(20) },
    change(dir) {
      patch(path.join(dir, 'public', 'index.html'), '<main', '<img src="/open-day.png" />\n    <main');
    },
  },
  {
    manifest: {
      ...base,
      app: 'lab-inventory',
      description: 'Tracks chemicals and equipment in the teaching labs.',
      owner: mail('mei.lin'),
      backupOwner: mail('raj.patel'),
      businessUnit: 'Faculty of Science',
      costCentre: 'CC-5120',
    },
    lifecycle: { createdOn: ago(200) },
    change(dir) {
      patch(path.join(dir, 'src', 'server.js'), "import { log } from './logging.js';", "import { log } from './logging.js';\n\nconst SUPPLIER_API_KEY = 'CHPDEMO-L4B9INV7Q2X8K3M5';");
    },
  },
  {
    manifest: {
      ...base,
      app: 'timetable-bot',
      description: 'Answers questions about class times in the student portal.',
      owner: mail('liam.murphy'),
      backupOwner: mail('hannah.ito'),
      businessUnit: 'Student Systems',
      costCentre: 'CC-6400',
      dataSources: [{ connector: 'course-catalogue', access: 'read' }],
    },
    lifecycle: { createdOn: ago(520), recertifiedOn: ago(400) },
  },
  {
    manifest: {
      ...base,
      app: 'equipment-loans',
      description: 'Staff borrow laptops, cameras and projectors from IT.',
      owner: mail('tom.walsh'),
      backupOwner: mail('daniel.ross'),
      businessUnit: 'IT Services',
      costCentre: 'CC-2010',
    },
    lifecycle: { createdOn: ago(345) },
  },
  {
    manifest: {
      ...base,
      app: 'meeting-notes',
      description: 'A personal tool that tidies my meeting notes into actions.',
      owner: mail('raj.patel'),
      backupOwner: mail('mei.lin'),
      businessUnit: 'Faculty of Science',
      costCentre: 'CC-5120',
      criticality: 'personal',
    },
    lifecycle: { createdOn: ago(45) },
  },
  {
    manifest: {
      ...base,
      app: 'room-display',
      description: 'Shows the day\'s bookings on screens outside meeting rooms. Built before CHP and moved onto it.',
      owner: mail('tom.walsh'),
      backupOwner: mail('priya.nair'),
      businessUnit: 'Campus Services',
      costCentre: 'CC-3110',
      dataSources: [{ connector: 'room-bookings', access: 'read' }],
      cost: { users: 30, requestsPerUserPerDay: 200, busyHoursPerDay: 12 },
    },
    lifecycle: null,
  },
];

const parent = path.resolve(out);
for (const s of SAMPLES) {
  const name = String(s.manifest.app);
  const target = path.join(parent, name);
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  const result = scaffoldApp({ manifest: s.manifest, parentDir: parent, templateDir, mode: 'github', git: false });
  // Set the lifecycle dates (or remove them, for an app onboarded before CHP).
  const file = path.join(result.dir, MANIFEST_FILE);
  const doc = YAML.parseDocument(readFileSync(file, 'utf8'));
  if (s.lifecycle === null) doc.delete('lifecycle');
  else if (s.lifecycle) doc.set('lifecycle', doc.createNode(s.lifecycle));
  writeFileSync(file, doc.toString());
  s.change?.(result.dir);
  process.stdout.write(`${name.padEnd(20)} ${result.tier} ${result.tierName}\n`);
}
process.stdout.write(`\n${SAMPLES.length} apps in ${parent}. Next: node bin/chp.js portfolio ${out}\n`);
