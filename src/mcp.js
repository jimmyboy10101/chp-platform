// @ts-check
// The chp MCP server: the platform's tools, available to any coding agent that
// speaks MCP (Claude Code, GitHub Copilot in VS Code, Cursor, Antigravity...).
// Every tool is a thin layer over the same code the CLI and pipeline run.

import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { writeAgentPack } from './agentpack.js';
import { runChecks } from './checks.js';
import { estimateCost, formatCost } from './cost.js';
import { deriveTier, loadManifest, tierSummary } from './manifest.js';
import { buildPortfolio, forAudience, QUESTIONS } from './portfolio.js';
import { formatText } from './report.js';
import { scaffoldApp } from './scaffold.js';
import { controlsForTier, getConnector, getControl, loadStandards, PLATFORM_ROOT, TIERS } from './standards.js';

const VERSION = '0.1.0';

const INSTRUCTIONS = `Citizen Hosting Pipeline (CHP) platform tools. They keep apps built by staff inside the organisation's hosting standards.
- New app: ask the person the intake questions (get_intake_questions), call derive_tier with their answers, then estimate_cost with the tier and expected use. Explain the tier, what it means and the monthly cost, then call scaffold_app once they agree.
- Before touching organisational data: call list_connectors and use only approved connectors. Raise access that isn't pre-approved with request_connector_access.
- When a rule is unclear: call explain_control.
- Questions about all the apps (what we run, data, compliance, owners, cost, evidence; for the cloud team: where they run, capacity, portability, what to do): call get_portfolio on the folder of app repos and answer from it.
- Before finishing any change: call check_repo and fix every failing check. Never report work as done while a check fails.`;

const audience = z.enum(['internal-staff', 'internal-all', 'external']);
const classification = z.enum(['public', 'internal', 'sensitive', 'highly-sensitive']);
const archetype = z.enum(['static', 'web-app', 'api', 'job', 'ai-agent']);
const criticality = z.enum(['personal', 'team', 'department', 'enterprise']);
const dataSource = z.object({
  connector: z.string().describe('Connector id from list_connectors, e.g. staff-directory'),
  access: z.enum(['read', 'write']),
  approvalRef: z.string().optional().describe('Access request reference, when the access is not pre-approved'),
});
const aiUse = z.object({
  enabled: z.boolean(),
  endpoint: z.string().optional().describe('Approved AI endpoint host, e.g. myorg.openai.azure.com'),
  purpose: z.string().optional(),
  humanReview: z.boolean().optional(),
  disclosedToUsers: z.boolean().optional(),
});

const cost = z.object({
  users: z.number().int().min(1).optional().describe('People who use the app in a typical month'),
  requestsPerUserPerDay: z.number().min(0).optional().describe('Page loads and API calls per person on a working day'),
  busyHoursPerDay: z.number().min(0).max(24).optional().describe('Hours each working day the app is in use'),
  ai: z
    .object({ requestsPerDay: z.number().min(0), tokensPerRequest: z.number().min(0) })
    .optional()
    .describe('Expected AI use, if the app calls a model: requests a working day across all users, tokens per request'),
  budget: z
    .object({ monthlyAud: z.number().positive(), approvalRef: z.string() })
    .optional()
    .describe('Only if the business unit agreed a budget other than the tier\'s, with its approval reference'),
});

const manifestShape = {
  app: z.string().describe('Short name: lowercase letters, numbers and hyphens, 3-32 characters'),
  description: z.string().describe('One or two sentences on what the app does and for whom'),
  owner: z.string().describe("Owner's staff email"),
  backupOwner: z.string().describe("Backup owner's staff email (a different person)"),
  businessUnit: z.string(),
  costCentre: z.string().describe('Cost centre code, e.g. CC-1234'),
  audience: audience.describe('internal-staff: staff only; internal-all: all staff and students; external: outside the organisation'),
  dataClassification: classification.describe('Highest classification of data the app stores, shows or sends'),
  personalInfo: z.boolean().describe('Does the app store, show or send information about identifiable people?'),
  dataSources: z.array(dataSource).describe('Approved connectors the app uses (empty if none)'),
  archetype: archetype.describe('web-app for most apps'),
  criticality: criticality.describe('How far the impact spreads if the app is down or wrong'),
  aiUse: aiUse.optional(),
  retention: z
    .object({ class: z.string(), notes: z.string().optional() })
    .optional()
    .describe('Needed from T2: retention class from the records disposal authority'),
  privacyAssessment: z
    .object({ ref: z.string().optional(), status: z.enum(['not-started', 'submitted', 'approved', 'not-required']) })
    .optional()
    .describe('Privacy threshold assessment, if one already exists'),
  approvalRef: z.string().optional().describe('Approval reference, for T3 apps and external audiences'),
  cost: cost.optional().describe('Expected use for the cost estimate; leave out to use the platform defaults'),
};

/** @param {unknown} value */
const text = (value) => ({ content: [{ type: /** @type {const} */ ('text'), text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }] });
/** @param {string} message */
const error = (message) => ({ ...text(message), isError: true });

/** @param {string | undefined} dir */
const resolveDir = (dir) => path.resolve(process.cwd(), dir ?? '.');

export function createServer() {
  const server = new McpServer({ name: 'chp', version: VERSION }, { instructions: INSTRUCTIONS });
  const standards = loadStandards();

  server.registerTool(
    'get_intake_questions',
    {
      title: 'Intake questions for a new app',
      description: 'The questions to ask the person before building a new app. Each answer fills a field of app.manifest.yaml. Ask them in plain language, a few at a time.',
      inputSchema: {},
    },
    async () =>
      text({
        questions: [
          { field: 'description', ask: 'What will the app do, and who is it for?' },
          { field: 'audience', ask: 'Who will use it: just staff, all staff and students, or people outside the organisation?', options: audience.options },
          { field: 'criticality', ask: 'If it stopped working for a day, who would notice: just you, your team, your department, or the whole organisation?', options: criticality.options },
          { field: 'dataSources', ask: 'What organisational data does it need? (Check list_connectors and offer the matching connectors.)' },
          { field: 'personalInfo', ask: 'Will it show, store or send anything about identifiable people: names, emails, IDs, photos?' },
          { field: 'dataClassification', ask: 'What is the most sensitive data it touches?', options: classification.options },
          { field: 'aiUse', ask: 'Will it use AI to generate, summarise or decide anything?' },
          { field: 'retention', ask: 'Only if the tier comes out T2 or higher: what does the app keep, and for how long? Suggest they confirm the retention class with the records team.' },
          { field: 'owner / backupOwner', ask: 'Who owns the app, and who covers when they are away? (Two different staff emails.)' },
          { field: 'businessUnit / costCentre', ask: 'Which business unit and cost centre pay for hosting?' },
          { field: 'cost', ask: 'Roughly how many people will use it, how often, and for how many hours a working day? If it uses AI, about how many AI requests a day? (For the cost estimate; skip to use the defaults.)' },
          { field: 'app', ask: 'What short name should it have? (lowercase, hyphens, e.g. staff-finder)' },
        ],
        then: 'Call derive_tier with the answers, then estimate_cost with the tier and expected use. Explain the tier, its approvals and the monthly cost in plain words, and call scaffold_app once the person agrees.',
        staffEmailDomain: standards.platform.staffEmailDomain,
      }),
  );

  server.registerTool(
    'derive_tier',
    {
      title: 'Derive the risk tier',
      description: 'Work out the risk tier (T0 Sandbox to T3 Enterprise) from manifest answers, with the reasons, the controls that will apply and the approvals needed. Pass the answers you have, or dir to read an existing app.manifest.yaml.',
      inputSchema: {
        dir: z.string().optional().describe('Folder containing app.manifest.yaml (instead of passing answers)'),
        audience: audience.optional(),
        dataClassification: classification.optional(),
        personalInfo: z.boolean().optional(),
        dataSources: z.array(dataSource).optional(),
        criticality: criticality.optional(),
        aiUse: aiUse.optional(),
      },
    },
    async (args) => {
      let input = args;
      if (args.dir) {
        const loaded = loadManifest(resolveDir(args.dir));
        if (!loaded.found) return error(loaded.errors.join('\n'));
        input = loaded.manifest;
      }
      const unknown = (input.dataSources ?? []).filter((s) => !getConnector(s.connector)).map((s) => s.connector);
      const { tier, reasons } = deriveTier(input);
      const t = standards.tiers[tier];
      return text({
        tier,
        name: t.name,
        reasons: reasons.map((r) => r.reason),
        summary: t.summary,
        approvals: t.approvals,
        deploy: t.deploy,
        monthlyBudgetAud: t.monthlyBudgetAud,
        controls: controlsForTier(tier, { aiUse: Boolean(input.aiUse?.enabled) }).map((c) => `${c.id} ${c.title}`),
        ...(unknown.length ? { warning: `Not in the connector register: ${unknown.join(', ')}` } : {}),
      });
    },
  );

  server.registerTool(
    'estimate_cost',
    {
      title: 'Estimate the monthly cost',
      description: "Estimate an app's monthly cost (hosting, requests, logs and AI) against its tier's budget. At intake, pass the tier from derive_tier with the expected use; for an existing app, pass dir. Tell the person the total and what drives it, in plain words.",
      inputSchema: {
        dir: z.string().optional().describe('Folder containing app.manifest.yaml (instead of tier and answers)'),
        tier: z.enum(TIERS).optional().describe('Tier from derive_tier; sets the default budget'),
        aiUse: aiUse.optional(),
        cost: cost.optional(),
      },
    },
    async (args) => {
      /** @type {import('./cost.js').EstimateInput} */
      let input = args;
      let tier = args.tier;
      if (args.dir) {
        const loaded = loadManifest(resolveDir(args.dir));
        if (!loaded.found || loaded.errors.length) return error(loaded.errors.join('\n'));
        input = loaded.manifest;
        tier = tierSummary(loaded.manifest).effective;
      }
      if (!tier) return error('Pass dir for an existing app, or the tier from derive_tier.');
      const estimate = estimateCost(input, { tier });
      return text({ ...estimate, report: formatCost(estimate) });
    },
  );

  server.registerTool(
    'get_applicable_controls',
    {
      title: 'Controls for a tier',
      description: 'The controls that apply at a tier, with the guidance for building to each one.',
      inputSchema: {
        tier: z.enum(TIERS),
        aiUse: z.boolean().optional().describe('True if the app calls an AI model'),
      },
    },
    async ({ tier, aiUse: ai }) =>
      text(
        controlsForTier(tier, { aiUse: Boolean(ai) }).map((c) => ({
          id: c.id,
          title: c.title,
          statement: c.statement,
          guidance: c.checks.advise.guidance,
          skill: c.checks.advise.skill,
          gate: c.checks.gate.rule,
        })),
      ),
  );

  server.registerTool(
    'explain_control',
    {
      title: 'Explain a control',
      description: 'Everything about one control (C01-C18): what it requires, why (sources), who owns it, and how it is advised, gated and enforced.',
      inputSchema: { id: z.string().describe('Control id, e.g. C03') },
    },
    async ({ id }) => {
      const c = getControl(id);
      return c ? text(c) : error(`No control ${id}. Controls run from C01 to C${String(standards.controls.length).padStart(2, '0')}.`);
    },
  );

  server.registerTool(
    'list_connectors',
    {
      title: 'Approved data connections',
      description: 'The approved register of data connectors. Apps reach organisational data only through these (control C04).',
      inputSchema: {},
    },
    async () =>
      text(
        standards.connectors.map((c) => ({
          id: c.id,
          name: c.name,
          description: c.description,
          access: c.access,
          preApproved: c.preApproved,
          personalInfo: c.personalInfo,
          classification: c.classification,
          usage: `Declare { connector: ${c.id}, access: read } under dataSources, then call connectors.${c.id.replace(/-([a-z])/g, (_, x) => x.toUpperCase())}.read() from src/connectors.js`,
        })),
      ),
  );

  server.registerTool(
    'request_connector_access',
    {
      title: 'Request connector access',
      description: 'Raise an access request with the data steward for connector access that is not pre-approved. Returns a reference to record as approvalRef in the manifest.',
      inputSchema: {
        app: z.string(),
        connector: z.string(),
        access: z.enum(['read', 'write']),
        justification: z.string().describe('Why the app needs this data, in a sentence or two'),
        requestedBy: z.string().describe("Requester's staff email"),
      },
    },
    async ({ app, connector, access, justification, requestedBy }) => {
      const c = getConnector(connector);
      if (!c) return error(`${connector} is not in the connector register. Call list_connectors.`);
      if (!c.access.includes(access)) return error(`${connector} does not offer ${access} access.`);
      if (c.preApproved.includes(access)) {
        return text({ status: 'pre-approved', message: `${access} access to ${connector} is pre-approved: declare it in app.manifest.yaml, no request needed.` });
      }
      const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
      const ref = `CAR-${date}-${randomBytes(2).toString('hex').toUpperCase()}`;
      const stateDir = process.env.CHP_STATE_DIR ?? path.join(PLATFORM_ROOT, '.state');
      mkdirSync(stateDir, { recursive: true });
      appendFileSync(
        path.join(stateDir, 'access-requests.jsonl'),
        `${JSON.stringify({ ref, app, connector, access, justification, requestedBy, steward: c.steward, status: 'pending', at: new Date().toISOString() })}\n`,
      );
      return text({
        ref,
        status: 'pending',
        steward: c.steward,
        message: `Request ${ref} sent to ${c.steward}. Add approvalRef: ${ref} to this data source in app.manifest.yaml. The pull request check stays red until the steward approves.`,
      });
    },
  );

  server.registerTool(
    'scaffold_app',
    {
      title: 'Create a new app',
      description: 'Create a new app from the organisation template: copies the template into parentDir/<app>, writes app.manifest.yaml with the derived tier, and adds the agent instructions, skills and MCP config. Confirm the tier with the person first.',
      inputSchema: {
        parentDir: z.string().optional().describe('Folder to create the app in (default: current folder)'),
        ...manifestShape,
      },
    },
    async ({ parentDir, ...manifest }) => {
      try {
        return text(scaffoldApp({ manifest, parentDir: resolveDir(parentDir) }));
      } catch (err) {
        return error(/** @type {Error} */ (err).message);
      }
    },
  );

  server.registerTool(
    'check_repo',
    {
      title: 'Check an app against the standards',
      description: 'Run every check that applies to the app\'s tier: the same checks the pipeline runs on pull requests. Fix every ✖ before finishing.',
      inputSchema: {
        dir: z.string().optional().describe('App folder (default: current folder)'),
        stage: z.enum(['local', 'pr', 'deploy']).optional().describe('local (default) is lenient on approvals still in progress; pr and deploy are what the pipeline uses'),
      },
    },
    async ({ dir, stage }) => {
      const report = runChecks(resolveDir(dir), { stage: stage ?? 'local' });
      return text(formatText(report));
    },
  );

  server.registerTool(
    'get_portfolio',
    {
      title: 'Answer questions about every app',
      description:
        'Check every app in a folder of app repos and answer the questions leaders ask (what we run, where personal and sensitive data is, whether apps pass today, owners and reviews, cost against budget, which apps have outgrown citizen hosting, evidence for each control) and the cloud team asks (where apps run and whether they meet placement and tagging rules, peak capacity and cost, what a change of cloud would touch, what the cloud team needs to do). With no question, returns each answer in a sentence; audience narrows that to one group. Pass question for the detail behind one answer, or app for one app.',
      inputSchema: {
        dir: z.string().optional().describe('Folder holding the app repos, one per subfolder (default: current folder)'),
        question: z
          .enum(/** @type {[string, ...string[]]} */ (QUESTIONS.map((q) => q.id)))
          .optional()
          .describe(QUESTIONS.map((q) => `${q.id}: ${q.question}`).join(' ')),
        app: z.string().optional().describe('One app by name, for everything the portfolio knows about it'),
        audience: z.enum(['leaders', 'cloud']).optional().describe('Only the questions leaders ask, or only those the cloud team asks'),
      },
    },
    async ({ dir, question, app, audience }) => {
      try {
        const whole = buildPortfolio(resolveDir(dir));
        const p = audience ? forAudience(whole, audience) : whole;
        if (app) {
          const one = p.apps.find((a) => a.app === app);
          return one ? text(one) : error(`No app called ${app}. Apps: ${p.apps.map((a) => a.app).join(', ') || 'none'}`);
        }
        const q = QUESTIONS.find((x) => x.id === question);
        if (q) return text({ question: q.question, askedBy: q.who, ...p.answers[q.id] });
        return text({
          generatedOn: p.generatedOn,
          standardsVersion: p.standardsVersion,
          apps: p.apps.length,
          answers: p.questions.map((x) => ({ id: x.id, question: x.question, askedBy: x.who, answer: p.answers[x.id].answer })),
          notYetMeasured: p.notYetMeasured,
          next: 'Call get_portfolio with question for the detail behind an answer, or app for one app.',
        });
      } catch (err) {
        return error(/** @type {Error} */ (err).message);
      }
    },
  );

  server.registerTool(
    'refresh_agent_pack',
    {
      title: 'Refresh the agent pack',
      description: "Regenerate AGENTS.md, CLAUDE.md, Copilot and Cursor rules, skills and MCP config from the app's manifest. Run after the tier or data sources change.",
      inputSchema: { dir: z.string().optional().describe('App folder (default: current folder)') },
    },
    async ({ dir }) => {
      try {
        const result = writeAgentPack(resolveDir(dir));
        return text({ dir: result.dir, written: result.written });
      } catch (err) {
        return error(/** @type {Error} */ (err).message);
      }
    },
  );

  return server;
}
