// @ts-check
// The checks behind `chp check`, the check_repo MCP tool and the pipeline gate.
// Each check maps to one or more controls in standards/controls.yaml. The same
// code runs on a laptop, in the agent and in CI, so a pass locally means a pass
// in the pipeline.

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { budgetWords, costSummary, estimateCost } from './cost.js';
import { lifecycleStatus, longDate } from './lifecycle.js';
import { loadManifest, MANIFEST_FILE, tierSummary } from './manifest.js';
import { controlsForTier, getConnector, hostMatches, loadStandards, tierRank } from './standards.js';

/**
 * @typedef {'pass' | 'fail' | 'warn' | 'skip'} Status
 * @typedef {{ file?: string, line?: number, message: string, level: 'fail' | 'warn' }} Finding
 * @typedef {{ id: string, title: string, controls: string[], status: Status, summary: string,
 *   findings: Finding[], fix?: string }} CheckResult
 * @typedef {'local' | 'pr' | 'deploy'} Stage
 * @typedef {{ dir: string, repo: Repo, stage: Stage, standards: import('./standards.js').Standards,
 *   loaded: ReturnType<typeof loadManifest>, m: any, tier: ReturnType<typeof tierSummary> | undefined,
 *   effective: string }} Context
 * @typedef {{ id: string, title: string, controls: string[], always?: boolean, needsManifest?: boolean,
 *   run: (ctx: Context) => { status?: Status, summary: string, findings?: Finding[], fix?: string } }} Check
 */

const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'coverage', '.chp-platform', '.state', '.next', '.nuxt',
  '.venv', 'venv', '__pycache__', '.terraform', 'obj',
]);
const MAX_BYTES = 1_000_000;
const CODE_EXT = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx', '.vue', '.svelte',
  '.py', '.cs', '.java', '.go', '.rb', '.php',
]);
const MARKUP_EXT = new Set(['.html', '.htm']);
const INFRA_EXT = new Set(['.bicep', '.bicepparam', '.tf', '.tfvars']);
const DATA_EXT = new Set(['.csv', '.tsv', '.json', '.jsonl', '.ndjson']);
const BINARY_DATA_EXT = new Set(['.xlsx', '.xls', '.xlsm', '.accdb', '.mdb', '.sqlite', '.sqlite3', '.db', '.parquet']);
const SERVER_ARCHETYPES = new Set(['web-app', 'api', 'ai-agent']);
/** Where an app's sign-in module may live. */
const AUTH_FILES = ['src/auth.js', 'src/auth.mjs', 'src/auth.ts'];

// ---------------------------------------------------------------- files

/**
 * Files to check: tracked and untracked-but-not-ignored files when the folder
 * is a git repo (so .gitignored files don't count), otherwise a walk.
 * @param {string} dir
 * @returns {string[]} posix-style relative paths
 */
export function listFiles(dir) {
  /** @type {string[]} */
  let rels;
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    });
    rels = out.split('\0').filter(Boolean);
  } catch {
    rels = walk(dir, '');
  }
  return rels
    .filter((r) => !r.split('/').some((seg) => SKIP_DIRS.has(seg)))
    .filter((r) => {
      try {
        return statSync(path.join(dir, r)).isFile();
      } catch {
        return false; // deleted but still in the index
      }
    })
    .sort();
}

/** @param {string} root @param {string} rel @returns {string[]} */
function walk(root, rel) {
  /** @type {string[]} */
  const out = [];
  for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(root, child));
    else if (entry.isFile()) out.push(child);
  }
  return out;
}

export class Repo {
  /** @param {string} dir */
  constructor(dir) {
    this.dir = dir;
    this.files = listFiles(dir);
    this.fileSet = new Set(this.files);
    /** @type {Map<string, string | null>} */
    this.cache = new Map();
  }

  /** @param {string} rel */
  has(rel) {
    return this.fileSet.has(rel);
  }

  /** Text content, or null for binary or very large files. @param {string} rel */
  read(rel) {
    if (this.cache.has(rel)) return /** @type {string | null} */ (this.cache.get(rel));
    /** @type {string | null} */
    let text = null;
    try {
      const full = path.join(this.dir, rel);
      if (statSync(full).size <= MAX_BYTES) {
        const buf = readFileSync(full);
        if (!buf.subarray(0, 8000).includes(0)) text = buf.toString('utf8');
      }
    } catch {
      text = null;
    }
    this.cache.set(rel, text);
    return text;
  }

  /** @param {(rel: string) => boolean} pred */
  where(pred) {
    return this.files.filter(pred);
  }
}

const ext = (/** @type {string} */ rel) => path.posix.extname(rel).toLowerCase();
const base = (/** @type {string} */ rel) => path.posix.basename(rel);
const isTest = (/** @type {string} */ rel) =>
  /(^|\/)(test|tests|__tests__|spec)\//.test(rel) || /\.(test|spec)\.[a-z]+$/.test(rel);
const isCode = (/** @type {string} */ rel) => CODE_EXT.has(ext(rel));
const isMarkup = (/** @type {string} */ rel) => MARKUP_EXT.has(ext(rel));
const isAppCode = (/** @type {string} */ rel) => (isCode(rel) || isMarkup(rel)) && !isTest(rel);

/**
 * Code files, other than the sign-in module, that read the hosting service's
 * sign-in header themselves. Each one is a place to change if the app moves host.
 * @param {Repo} repo
 */
export function signInHeaderReaders(repo) {
  const header = loadStandards().platform.hosting.signInHeader?.toLowerCase();
  if (!header) return [];
  return repo.where((f) => isCode(f) && !isTest(f) && !AUTH_FILES.includes(f)).filter((f) => (repo.read(f) ?? '').toLowerCase().includes(header));
}
const isCommentLine = (/** @type {string} */ line) => /^\s*(\/\/|\/\*|\*|#|<!--)/.test(line);
/** Drops a trailing // comment (but not the // in https://). @param {string} line */
const code = (line) => line.replace(/(^|\s)\/\/.*$/, '');
const isInfra = (/** @type {string} */ rel) =>
  INFRA_EXT.has(ext(rel)) ||
  /^(infra|deploy|deployment|iac)\//.test(rel) ||
  /(^|\/)Dockerfile[^/]*$/.test(rel) ||
  /(^|\/)docker-compose[^/]*\.ya?ml$/.test(rel) ||
  /^\.github\/workflows\/[^/]+\.ya?ml$/.test(rel);

/** @param {string} text @param {number} index */
function lineAt(text, index) {
  return text.slice(0, index).split('\n').length;
}

/** @param {string} text @returns {[number, string][]} */
function numberedLines(text) {
  return text.split(/\r?\n/).map((l, i) => [i + 1, l]);
}

/** Line of a top-level key in the manifest, for annotations. @param {Repo} repo @param {string} key */
function manifestLine(repo, key) {
  const text = repo.read(MANIFEST_FILE) ?? '';
  const m = new RegExp(`^${key}\\s*:`, 'm').exec(text);
  return m ? lineAt(text, m.index) : undefined;
}

/** @param {string} id e.g. staffDirectory -> staff-directory */
const kebab = (id) => id.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

/** @param {Context} ctx */
const gateLevel = (ctx) => /** @type {'fail' | 'warn'} */ (ctx.stage === 'local' ? 'warn' : 'fail');

/** @param {number} n @param {string} one @param {string} [many] */
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------- secrets

const SECRET_PATTERNS = [
  { name: 'Private key', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/ },
  { name: 'AWS access key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'Azure storage account key', re: /AccountKey=[A-Za-z0-9+/=]{40,}/ },
  { name: 'Azure shared access key', re: /SharedAccessKey=[A-Za-z0-9+/=]{20,}/ },
  { name: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/ },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'AI service API key', re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Demo API key', re: /\bCHPDEMO-[A-Z0-9]{16}\b/ },
  {
    name: 'Hard-coded credential',
    re: /\b(?:api[_-]?key|apikey|secret|client[_-]?secret|password|passwd|pwd|token|access[_-]?key|connection[_-]?string)\b["']?\s*[:=]\s*["'`]([^"'`\s]{8,})["'`]/i,
    generic: true,
  },
];
const PLACEHOLDER =
  /^(?:<[^>]*>|\$\{[^}]*\}|\{\{[^}]*\}\}|x{3,}|\*{3,}|\.{3,}|changeme|change-me|your[-_].*|example.*|placeholder|todo|redacted|dummy|test|password|secret|process\.env.*)$/i;

/** @param {string} value */
const redact = (value) => `${value.slice(0, 4)}… (${value.length} chars)`;

/** @param {string} rel */
function isEnvFile(rel) {
  const b = base(rel);
  return (b === '.env' || b.startsWith('.env.')) && !/\.(example|sample|template|dist)$/.test(b);
}

// ---------------------------------------------------------------- the checks

/** @type {Check[]} */
export const CHECKS = [
  {
    id: 'manifest',
    title: 'Manifest',
    controls: ['C05'],
    always: true,
    run({ loaded }) {
      if (!loaded.found) {
        return {
          status: 'fail',
          summary: `${MANIFEST_FILE} not found`,
          findings: [{ message: `${MANIFEST_FILE} not found`, level: 'fail' }],
          fix: 'Ask your agent to use the chp-new-app skill, or copy app.manifest.yaml from the template and fill it in.',
        };
      }
      if (loaded.errors.length) {
        return {
          summary: `${MANIFEST_FILE} has ${plural(loaded.errors.length, 'problem')}`,
          findings: loaded.errors.map((e) => ({ file: MANIFEST_FILE, message: e, level: /** @type {const} */ ('fail') })),
          fix: 'Fix the fields listed. The schema is standards/manifest.schema.json in chp-platform.',
        };
      }
      return { summary: `${MANIFEST_FILE} is valid` };
    },
  },

  {
    id: 'tier',
    title: 'Risk tier',
    controls: ['C05'],
    always: true,
    needsManifest: true,
    run({ tier, standards, repo }) {
      const t = /** @type {NonNullable<typeof tier>} */ (tier);
      const why = t.reasons.map((r) => r.reason).join('; ');
      const name = standards.tiers[t.derived]?.name ?? '';
      if (tierRank(t.declared ?? 'T0') < tierRank(t.derived)) {
        const approvals = standards.tiers[t.derived]?.approvals ?? [];
        return {
          summary: `Declared ${t.declared}, but the manifest describes a ${t.derived} ${name} app: ${why}`,
          findings: [
            { file: MANIFEST_FILE, line: manifestLine(repo, 'tier'), message: `tier is ${t.declared}; the rules give ${t.derived} (${why})`, level: 'fail' },
          ],
          fix:
            `Set tier: ${t.derived} in ${MANIFEST_FILE}.` +
            (approvals.length ? ` At ${t.derived} you'll also need: ${approvals.join('; ')}.` : ''),
        };
      }
      if (tierRank(t.declared ?? 'T0') > tierRank(t.derived)) {
        return {
          summary: `Declared ${t.declared}; the rules give ${t.derived}. Controls apply at ${t.declared}.`,
          findings: [{ file: MANIFEST_FILE, line: manifestLine(repo, 'tier'), message: `tier ${t.declared} is higher than needed (${t.derived})`, level: 'warn' }],
          fix: `If ${t.declared} is deliberate, leave it. Otherwise set tier: ${t.derived} to drop the extra approvals.`,
        };
      }
      return { summary: `${t.derived} ${name}: ${why}` };
    },
  },

  {
    id: 'ownership',
    title: 'Ownership',
    controls: ['C15'],
    needsManifest: true,
    run({ m, standards, repo, effective }) {
      const domain = standards.platform.staffEmailDomain.toLowerCase();
      /** @type {Finding[]} */
      const findings = [];
      for (const key of ['owner', 'backupOwner']) {
        const email = String(m[key]).toLowerCase();
        if (!email.endsWith(`@${domain}`)) {
          findings.push({ file: MANIFEST_FILE, line: manifestLine(repo, key), message: `${key} ${m[key]} isn't a staff address (@${domain})`, level: 'fail' });
        }
      }
      if (String(m.owner).toLowerCase() === String(m.backupOwner).toLowerCase()) {
        findings.push({ file: MANIFEST_FILE, line: manifestLine(repo, 'backupOwner'), message: 'backupOwner must be a different person from owner', level: 'fail' });
      }
      const owners = findings.length === 0;
      const life = lifecycleStatus(m, effective);
      const line = manifestLine(repo, 'lifecycle');
      /** @type {string[]} */
      const late = [];
      if (life.expired && life.expiresOn) {
        late.push(`sandbox expired ${longDate(life.expiresOn)}`);
        findings.push({ file: MANIFEST_FILE, line, message: `This sandbox expired on ${longDate(life.expiresOn)}. The platform deletes it unless it's promoted to a team app.`, level: 'warn' });
      }
      if (life.recertification === 'overdue' && life.recertifyBy) {
        late.push(`recertification overdue since ${longDate(life.recertifyBy)}`);
        findings.push({ file: MANIFEST_FILE, line, message: `Recertification was due on ${longDate(life.recertifyBy)}`, level: 'warn' });
      }
      const when = life.expiresOn ? `; sandbox expires ${longDate(life.expiresOn)}` : life.recertifyBy ? `; recertify by ${longDate(life.recertifyBy)}` : '';
      return {
        summary: !owners ? 'Owner and backup owner need fixing' : late.length ? `Owner ${m.owner}: ${late.join('; ')}` : `Owner ${m.owner}, backup ${m.backupOwner}${when}`,
        findings,
        fix: owners
          ? 'The owner confirms the app is still needed and both owners are current, then sets lifecycle.recertifiedOn to today in app.manifest.yaml. To keep a sandbox, raise its tier (run chp tier) or start again with chp new.'
          : `Name two different current staff (@${domain}). The platform checks them against HR nightly and asks the owner to recertify each year.`,
      };
    },
  },

  {
    id: 'sign-in',
    title: 'Sign-in and access',
    controls: ['C01', 'C02'],
    run({ repo, m, standards }) {
      /** @type {Finding[]} */
      const findings = [];
      const archetype = m?.archetype ?? 'web-app';
      if (SERVER_ARCHETYPES.has(archetype)) {
        const authFile = AUTH_FILES.find((f) => repo.has(f));
        if (!authFile) {
          findings.push({ file: 'src/auth.js', message: 'Sign-in module src/auth.js is missing', level: 'fail' });
        } else if (!/export\s+(?:async\s+)?function\s+requirePrincipal\b|export\s*\{[^}]*\brequirePrincipal\b/.test(repo.read(authFile) ?? '')) {
          findings.push({ file: authFile, message: `${authFile} doesn't export requirePrincipal`, level: 'fail' });
        }
        const guarded = repo.where((f) => isCode(f) && !isTest(f) && f !== authFile).some((f) => /\brequirePrincipal\s*\(/.test(repo.read(f) ?? ''));
        if (authFile && !guarded) {
          findings.push({ message: 'No code calls requirePrincipal(req, res), so requests are not checked for a signed-in user', level: 'fail' });
        }
      }
      for (const f of repo.where((r) => (isCode(r) || isMarkup(r)) && !isTest(r))) {
        const text = repo.read(f);
        if (!text) continue;
        const hasRoleCheck = /\bhasRole\s*\(|requirePrincipal\s*\([^)]*\brole\b/.test(text);
        for (const [n, line] of numberedLines(text)) {
          if (isCommentLine(line)) continue;
          if (/\btype\s*=\s*\{?\s*["'`]password["'`]/i.test(line) || /<input\b[^>]*\btype\s*=\s*password\b/i.test(line)) {
            findings.push({ file: f, line: n, message: 'Password field: people sign in through the identity provider, never the app', level: 'fail' });
          }
          if (/\b(bcrypt|argon2|passport-local|password_?hash|hashPassword)\b/i.test(line) || /create\s+table\s+\w*users?\b/i.test(line)) {
            findings.push({ file: f, line: n, message: 'Looks like a local user store or password hashing', level: 'fail' });
          }
          if (/\[\s*(["'`])[^"'`\s]+@[^"'`\s]+\1\s*,\s*(["'`])[^"'`\s]+@/.test(line)) {
            findings.push({ file: f, line: n, message: 'Hard-coded list of email addresses used for access: use Entra groups and hasRole()', level: 'fail' });
          }
          if (/\.(email|upn|preferred_username|userPrincipalName)\s*[!=]==?\s*["'`][^"'`]+@/.test(line)) {
            findings.push({ file: f, line: n, message: 'Access decided by comparing an email address: use Entra groups and hasRole()', level: 'fail' });
          }
          if (isCode(f) && !f.startsWith('public/') && /["'`]\/(?:api\/)?admin\b/.test(line) && !hasRoleCheck) {
            findings.push({ file: f, line: n, message: 'Admin route without a role check (hasRole)', level: 'fail' });
          }
        }
      }
      const header = standards.platform.hosting.signInHeader;
      for (const f of signInHeaderReaders(repo)) {
        findings.push({
          file: f,
          message: `Reads the ${header} sign-in header itself: get the user from requirePrincipal in src/auth.js, so sign-in stays in one file and the app can move to another host`,
          level: 'warn',
        });
      }
      const fails = findings.filter((f) => f.level === 'fail').length;
      const spread = findings.length - fails;
      return {
        summary: fails
          ? `${plural(fails, 'sign-in or access problem')}`
          : spread
            ? `Sign-in header read outside src/auth.js in ${plural(spread, 'file')}`
            : SERVER_ARCHETYPES.has(archetype)
            ? 'Every request goes through requirePrincipal; no passwords or user lists'
            : 'Sign-in enforced by the platform; no passwords or user lists',
        findings,
        fix: "Use requirePrincipal(req, res) from src/auth.js for every route except /health, and hasRole(user, 'Admin') for admin features. Roles come from Entra groups assigned to the app.",
      };
    },
  },

  {
    id: 'secrets',
    title: 'Secrets',
    controls: ['C03'],
    run({ repo }) {
      /** @type {Finding[]} */
      const findings = [];
      for (const f of repo.files) {
        if (isEnvFile(f)) {
          findings.push({ file: f, message: `Environment file ${f} is in the repo; keep it out (.gitignore) and use Key Vault`, level: 'fail' });
          continue;
        }
        if (/\.(example|sample)$/.test(f) || base(f) === 'package-lock.json') continue;
        const text = repo.read(f);
        if (!text) continue;
        for (const [n, line] of numberedLines(text)) {
          for (const p of SECRET_PATTERNS) {
            const match = p.re.exec(line);
            if (!match) continue;
            const value = p.generic ? match[1] : match[0];
            if (p.generic && (PLACEHOLDER.test(value) || /process\.env|import\.meta\.env|getenv|environ/.test(line))) continue;
            findings.push({ file: f, line: n, message: `${p.name}: ${redact(value)}`, level: 'fail' });
            break;
          }
        }
      }
      return {
        summary: findings.length ? `${plural(findings.length, 'possible secret')} in the repo` : 'No secrets found',
        findings,
        fix: 'Remove it, then have the owner rotate it: once committed it stays in git history. Read secrets at run time from process.env; the platform fills them from Key Vault. Prefer managed identity so there is no secret at all. See skill chp-handling-secrets.',
      };
    },
  },

  {
    id: 'data-access',
    title: 'Data connections',
    controls: ['C04'],
    needsManifest: true,
    run(ctx) {
      const { m, repo, standards } = ctx;
      /** @type {Finding[]} */
      const findings = [];
      const declared = new Set();
      const sourcesLine = manifestLine(repo, 'dataSources');
      for (const s of m.dataSources) {
        declared.add(s.connector);
        const c = getConnector(s.connector);
        if (!c) {
          findings.push({ file: MANIFEST_FILE, line: sourcesLine, message: `${s.connector} isn't in the connector register`, level: 'fail' });
          continue;
        }
        if (!c.access.includes(s.access)) {
          findings.push({ file: MANIFEST_FILE, line: sourcesLine, message: `${c.id} doesn't offer ${s.access} access`, level: 'fail' });
        } else if (!c.preApproved.includes(s.access) && !s.approvalRef) {
          findings.push({
            file: MANIFEST_FILE,
            line: sourcesLine,
            message: `${s.access} access to ${c.id} needs approval from ${c.steward}: request it, then add approvalRef`,
            level: gateLevel(ctx),
          });
        }
        if (c.personalInfo && m.personalInfo !== true) {
          findings.push({ file: MANIFEST_FILE, line: manifestLine(repo, 'personalInfo'), message: `${c.id} holds personal information, so personalInfo must be true`, level: 'fail' });
        }
      }

      const allowedHosts = [
        ...standards.platform.allowedOutboundHosts,
        ...standards.platform.nonNetworkHosts,
        ...standards.platform.approvedAiEndpoints,
        ...standards.platform.unapprovedAiHosts, // reported by the ai-use check
      ];
      for (const f of repo.where(isAppCode)) {
        const text = repo.read(f);
        if (!text) continue;
        for (const [n, line] of numberedLines(text)) {
          if (isCommentLine(line)) continue;
          if (f !== 'src/connectors.js') {
            for (const match of line.matchAll(/(?<![/\w.])connectors\.(?!(?:js|mjs|cjs|ts)\b)([a-zA-Z][a-zA-Z0-9]*)/g)) {
              const id = kebab(match[1]);
              if (!getConnector(id)) {
                findings.push({ file: f, line: n, message: `connectors.${match[1]} isn't an approved connector`, level: 'fail' });
              } else if (!declared.has(id)) {
                findings.push({ file: f, line: n, message: `Code uses connectors.${match[1]} but ${MANIFEST_FILE} doesn't declare ${id}`, level: 'fail' });
              }
            }
          }
          for (const match of code(line).matchAll(/\b(?:https?|wss?):\/\/([a-z0-9.-]+)/gi)) {
            const host = match[1].toLowerCase().replace(/\.$/, '');
            if (!host.includes('.') && host !== 'localhost') continue;
            if (hostMatches(host, allowedHosts)) continue;
            findings.push({ file: f, line: n, message: `Calls ${host}, which isn't an approved connector or endpoint`, level: 'fail' });
          }
        }
      }

      for (const f of repo.where((r) => !isTest(r))) {
        const e = ext(f);
        if (BINARY_DATA_EXT.has(e)) {
          findings.push({ file: f, message: `Spreadsheet or database file ${f} in the repo: data belongs behind a connector`, level: 'warn' });
          continue;
        }
        if (!DATA_EXT.has(e) || /(^|\/)(package(-lock)?|tsconfig|jsconfig|composer)\.json$/.test(f) || f.startsWith('.vscode/') || f.startsWith('.claude/') || base(f) === '.mcp.json') continue;
        const emails = (repo.read(f) ?? '').match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) ?? [];
        if (emails.length >= 3) {
          findings.push({ file: f, message: `${f} holds ${emails.length} email addresses: personal information doesn't belong in the repo`, level: 'fail' });
        }
      }

      const used = [...declared].join(', ') || 'none';
      return {
        summary: findings.length ? `${plural(findings.length, 'data access problem')}` : `Connectors: ${used}; no other hosts called`,
        findings,
        fix: 'Use list_connectors to find an approved connection, declare it under dataSources and call it through src/connectors.js. Raise access that is not pre-approved with request_connector_access. Never copy data into the repo.',
      };
    },
  },

  {
    id: 'privacy',
    title: 'Privacy assessment',
    controls: ['C07'],
    needsManifest: true,
    run(ctx) {
      const { m, repo } = ctx;
      const pa = m.privacyAssessment;
      if (!m.personalInfo) return { summary: 'No personal information declared' };
      if (pa?.ref && (pa.status === 'approved' || pa.status === 'not-required')) {
        return { summary: `Assessment ${pa.ref}: ${pa.status}` };
      }
      const message =
        pa?.status === 'submitted'
          ? `Assessment ${pa.ref ?? ''} submitted; waiting for the privacy office`
          : 'Personal information, but no approved privacy threshold assessment';
      return {
        summary: message,
        findings: [{ file: MANIFEST_FILE, line: manifestLine(repo, 'privacyAssessment') ?? manifestLine(repo, 'personalInfo'), message, level: gateLevel(ctx) }],
        fix: 'Ask your agent to draft the privacy threshold assessment (skill chp-personal-information), send it to the privacy office, then record privacyAssessment.ref and status in app.manifest.yaml. Merging needs status approved.',
      };
    },
  },

  {
    id: 'residency',
    title: 'Data residency',
    controls: ['C06'],
    run({ repo, standards }) {
      /** @type {Finding[]} */
      const findings = [];
      const allowed = new Set([...standards.platform.allowedRegions, 'ap-southeast-2', 'ap-southeast-4', 'australia-southeast1', 'australia-southeast2']);
      const region =
        /\b(eastus2?|westus[23]?|centralus|northcentralus|southcentralus|westcentralus|canadacentral|canadaeast|brazilsouth|northeurope|westeurope|uksouth|ukwest|francecentral|germanywestcentral|switzerlandnorth|norwayeast|swedencentral|polandcentral|italynorth|spaincentral|uaenorth|qatarcentral|israelcentral|southafricanorth|centralindia|southindia|westindia|eastasia|southeastasia|japaneast|japanwest|koreacentral|koreasouth|newzealandnorth|indonesiacentral|malaysiawest|mexicocentral|australiacentral2?|australiaeast|australiasoutheast|(?:us|eu|ap|ca|sa|me|af|il|mx)-(?:north|south|east|west|central|northeast|southeast|southwest|northwest)-\d|(?:us|europe|asia|northamerica|southamerica|me|africa|australia)-[a-z]+\d)\b/gi;
      const files = repo.where((f) => (isInfra(f) || isCode(f) || /\.(ya?ml|json|env)$/.test(f)) && !isTest(f) && f !== MANIFEST_FILE && !f.startsWith('.claude/') && !f.startsWith('.github/skills/') && base(f) !== 'package-lock.json');
      for (const f of files) {
        const text = repo.read(f);
        if (!text) continue;
        for (const [n, line] of numberedLines(text)) {
          if (isCommentLine(line)) continue;
          for (const match of line.matchAll(region)) {
            const r = match[1].toLowerCase();
            if (allowed.has(r)) continue;
            findings.push({ file: f, line: n, message: `Region ${r} is outside Australia East / Southeast`, level: 'fail' });
          }
        }
      }
      return {
        summary: findings.length ? `${plural(findings.length, 'offshore region')}` : 'No regions outside Australia',
        findings,
        fix: `Use ${standards.platform.allowedRegions.join(' or ')}. Offshore processing needs an approved exception (C06).`,
      };
    },
  },

  {
    id: 'encryption',
    title: 'Encryption in transit',
    controls: ['C08'],
    run({ repo, standards }) {
      /** @type {Finding[]} */
      const findings = [];
      for (const f of repo.where((r) => (isAppCode(r) || isInfra(r)) && !isTest(r))) {
        const text = repo.read(f);
        if (!text) continue;
        for (const [n, line] of numberedLines(text)) {
          if (isCommentLine(line)) continue;
          for (const match of code(line).matchAll(/\bhttp:\/\/([a-z0-9.-]+)/gi)) {
            const host = match[1].toLowerCase();
            if (hostMatches(host, standards.platform.nonNetworkHosts) || /^(0\.0\.0\.0|\[::1\])$/.test(host)) continue;
            findings.push({ file: f, line: n, message: `Plain http to ${host}: use https`, level: 'fail' });
          }
          if (/rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*[=:]\s*["']?0|verify\s*=\s*False/.test(line)) {
            findings.push({ file: f, line: n, message: 'Certificate checks turned off', level: 'fail' });
          }
          if (/minTlsVersion\s*[:=]\s*["']?(1\.0|1\.1|TLS1_0|TLS1_1)/i.test(line) || /(httpsOnly|supportsHttpsTrafficOnly)\s*[:=]\s*false/i.test(line)) {
            findings.push({ file: f, line: n, message: 'TLS below 1.2 or HTTPS-only turned off', level: 'fail' });
          }
        }
      }
      return {
        summary: findings.length ? `${plural(findings.length, 'encryption problem')}` : 'HTTPS only; certificate checks on',
        findings,
        fix: 'Call other services over https and leave certificate checks on. The platform terminates TLS 1.2+ at ingress.',
      };
    },
  },

  {
    id: 'exposure',
    title: 'Exposure',
    controls: ['C12'],
    run({ repo, m }) {
      /** @type {Finding[]} */
      const findings = [];
      if (m?.audience === 'external' && !m.approvalRef) {
        findings.push({ file: MANIFEST_FILE, line: manifestLine(repo, 'audience'), message: 'External audience needs a T3 approval reference (approvalRef)', level: 'fail' });
      }
      for (const f of repo.where(isInfra)) {
        const text = repo.read(f);
        if (!text) continue;
        for (const [n, line] of numberedLines(text)) {
          if (/CHP_DEV_PRINCIPAL\s*[:=]\s*["']?true/i.test(line)) {
            findings.push({ file: f, line: n, message: 'Developer sign-in shortcut turned on in deployed configuration', level: 'fail' });
          }
          if (/AllowAnonymous/i.test(line)) {
            findings.push({ file: f, line: n, message: 'Anonymous access turned on', level: 'fail' });
          }
        }
      }
      const audience = m?.audience === 'external' ? 'External (approved)' : 'Internal only';
      return {
        summary: findings.length ? `${plural(findings.length, 'exposure problem')}` : `${audience}; sign-in enforced by the platform`,
        findings,
        fix: 'Keep the app internal and behind sign-in. External apps need T3 approval and go behind Front Door with a WAF.',
      };
    },
  },

  {
    id: 'accessibility',
    title: 'Accessibility',
    controls: ['C13'],
    run({ repo }) {
      /** @type {Finding[]} */
      const findings = [];
      const named = /\baria-label(ledby)?\s*=|\btitle\s*=/i;
      const textOf = (/** @type {string} */ html) => html.replace(/<[^>]*\balt\s*=\s*["']([^"']+)["'][^>]*>/gi, '$1').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
      for (const f of repo.where((r) => isMarkup(r) && !isTest(r))) {
        const text = repo.read(f);
        if (!text) continue;
        const html = /<html\b[^>]*>/i.exec(text);
        if (html && !/\blang\s*=\s*["']?[a-z]/i.test(html[0])) {
          findings.push({ file: f, line: lineAt(text, html.index), message: 'Page has no lang attribute', level: 'fail' });
        }
        for (const img of text.matchAll(/<img\b[^>]*>/gi)) {
          if (!/\balt\s*=/i.test(img[0])) findings.push({ file: f, line: lineAt(text, img.index ?? 0), message: 'Image without alt text', level: 'fail' });
        }
        for (const el of text.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/gi)) {
          if (!textOf(el[3]) && !named.test(el[2])) {
            findings.push({ file: f, line: lineAt(text, el.index ?? 0), message: `${el[1] === 'a' ? 'Link' : 'Button'} with no accessible name`, level: 'fail' });
          }
        }
        for (const field of text.matchAll(/<(input|select|textarea)\b([^>]*)>/gi)) {
          const attrs = field[2];
          const type = /\btype\s*=\s*["']?([a-z]+)/i.exec(attrs)?.[1]?.toLowerCase();
          if (type && ['hidden', 'submit', 'button', 'reset', 'image'].includes(type)) continue;
          if (named.test(attrs)) continue;
          const id = /\bid\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1];
          if (id && new RegExp(`<label\\b[^>]*\\bfor\\s*=\\s*["']?${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'\\s>]`, 'i').test(text)) continue;
          const before = text.slice(0, field.index);
          if (before.lastIndexOf('<label') > before.lastIndexOf('</label>')) continue;
          findings.push({ file: f, line: lineAt(text, field.index ?? 0), message: `Form field (${field[1]}) without a label`, level: 'fail' });
        }
        for (const tab of text.matchAll(/\btabindex\s*=\s*["']?([1-9]\d*)/gi)) {
          findings.push({ file: f, line: lineAt(text, tab.index ?? 0), message: 'Positive tabindex changes the keyboard order', level: 'warn' });
        }
      }
      for (const f of repo.where((r) => ext(r) === '.css' && !isTest(r))) {
        const text = repo.read(f) ?? '';
        const m = /outline\s*:\s*(none|0)\b/i.exec(text);
        if (m && !/:focus-visible/.test(text)) findings.push({ file: f, line: lineAt(text, m.index), message: 'Focus outline removed with no :focus-visible style', level: 'warn' });
      }
      const pages = repo.where((r) => isMarkup(r) && !isTest(r)).length;
      return {
        summary: findings.length ? `${plural(findings.length, 'accessibility issue')}` : pages ? `${plural(pages, 'page')} checked, no issues found` : 'No HTML pages',
        findings,
        fix: 'See skill chp-accessibility. Automated checks find about a third of issues: also try every page with the keyboard alone.',
      };
    },
  },

  {
    id: 'ai-use',
    title: 'AI use',
    controls: ['C14'],
    always: true,
    run({ repo, m, standards }) {
      /** @type {Finding[]} */
      const findings = [];
      const p = standards.platform;
      const declared = Boolean(m?.aiUse?.enabled);
      /** @type {string[]} */
      const signals = [];
      const pkgText = repo.has('package.json') ? repo.read('package.json') : null;
      if (pkgText) {
        try {
          const pkg = JSON.parse(pkgText);
          const deps = { ...pkg.dependencies, ...pkg.devDependencies };
          for (const name of p.aiPackages) if (deps[name]) signals.push(`package ${name}`);
        } catch {
          /* package.json errors are the dependencies check's job */
        }
      }
      for (const f of repo.where(isAppCode)) {
        const text = repo.read(f);
        if (!text) continue;
        for (const [n, line] of numberedLines(text)) {
          if (isCommentLine(line)) continue;
          for (const match of code(line).matchAll(/\bhttps?:\/\/([a-z0-9.-]+)/gi)) {
            const host = match[1].toLowerCase();
            if (hostMatches(host, p.unapprovedAiHosts)) {
              findings.push({ file: f, line: n, message: `Calls ${host} directly: use the approved Azure OpenAI endpoint`, level: 'fail' });
              signals.push(host);
            } else if (hostMatches(host, p.approvedAiEndpoints)) {
              signals.push(host);
            }
          }
        }
      }
      if (!declared && signals.length) {
        findings.push({ file: MANIFEST_FILE, message: `Code uses AI (${[...new Set(signals)].join(', ')}) but the manifest doesn't declare aiUse`, level: 'fail' });
      }
      if (declared) {
        const ai = m.aiUse;
        if (!ai.endpoint || !hostMatches(ai.endpoint, p.approvedAiEndpoints)) {
          findings.push({ file: MANIFEST_FILE, line: manifestLine(repo, 'aiUse'), message: `aiUse.endpoint must be an approved endpoint (${p.approvedAiEndpoints.join(', ')})`, level: 'fail' });
        }
        if (ai.disclosedToUsers !== true) {
          findings.push({ file: MANIFEST_FILE, line: manifestLine(repo, 'aiUse'), message: 'Tell users when AI is used, then set aiUse.disclosedToUsers: true', level: 'fail' });
        }
        if (typeof ai.humanReview !== 'boolean') {
          findings.push({ file: MANIFEST_FILE, line: manifestLine(repo, 'aiUse'), message: 'Say whether a person reviews AI output (aiUse.humanReview)', level: 'warn' });
        }
        if (m.dataClassification === 'highly-sensitive') {
          findings.push({ file: MANIFEST_FILE, message: 'Highly sensitive data cannot go to an AI model without an approved exception', level: 'fail' });
        }
      }
      if (!declared && !signals.length) return { status: 'skip', summary: 'Not an AI app' };
      return {
        summary: findings.length ? `${plural(findings.length, 'AI use problem')}` : `AI via ${m.aiUse.endpoint}, disclosed to users`,
        findings,
        fix: 'Use an approved Azure OpenAI / AI Foundry endpoint with managed identity, declare aiUse in the manifest and show users when AI is involved.',
      };
    },
  },

  {
    id: 'logging',
    title: 'Logging',
    controls: ['C11'],
    run({ repo, m }) {
      /** @type {Finding[]} */
      const findings = [];
      const archetype = m?.archetype ?? 'web-app';
      if (SERVER_ARCHETYPES.has(archetype)) {
        const usesLogger = repo.where((f) => isCode(f) && !isTest(f)).some((f) => /from\s+["'][./]+logging(\.js)?["']/.test(repo.read(f) ?? ''));
        if (!repo.has('src/logging.js') || !usesLogger) {
          findings.push({ file: 'src/logging.js', message: 'Structured logger (src/logging.js) missing or unused', level: 'warn' });
        }
      }
      for (const f of repo.where((r) => isCode(r) && !isTest(r) && !r.startsWith('public/') && r !== 'src/logging.js')) {
        const text = repo.read(f);
        if (!text) continue;
        for (const [n, line] of numberedLines(text)) {
          if (isCommentLine(line)) continue;
          if (/\bconsole\.(log|info|debug)\s*\(/.test(line)) findings.push({ file: f, line: n, message: 'console.log: use log() from src/logging.js', level: 'warn' });
          if (/\blog\s*\([^)]*\b(password|token|secret|apiKey)\b/i.test(line)) findings.push({ file: f, line: n, message: 'Looks like a secret is being logged', level: 'warn' });
        }
      }
      return {
        summary: findings.length ? `${plural(findings.length, 'logging issue')}` : 'Structured JSON logs to the central workspace',
        findings,
        fix: 'Log with log(level, message, fields) from src/logging.js. Include the user id for admin actions; never passwords, tokens or personal details.',
      };
    },
  },

  {
    id: 'operability',
    title: 'Health and runbook',
    controls: ['C16'],
    run({ repo, m, effective }) {
      /** @type {Finding[]} */
      const findings = [];
      const archetype = m?.archetype ?? 'web-app';
      if (SERVER_ARCHETYPES.has(archetype)) {
        const health = repo.where((f) => isCode(f) && !isTest(f)).some((f) => /["'`]\/health["'`]/.test(repo.read(f) ?? ''));
        if (!health) findings.push({ message: 'No /health route for the platform probe', level: 'fail' });
      }
      const runbook = repo.files.find((f) => /^(docs\/)?runbook\.md$/i.test(f));
      if (!runbook) {
        findings.push({ file: 'RUNBOOK.md', message: 'RUNBOOK.md missing', level: 'fail' });
      } else {
        const text = repo.read(runbook) ?? '';
        const gap = /\b(TODO|TBC|TBD|FIXME)\b/.exec(text);
        if (gap) findings.push({ file: runbook, line: lineAt(text, gap.index), message: 'Runbook has gaps to fill in', level: 'warn' });
        if (tierRank(effective) >= 2 && !/\brestor/i.test(text)) {
          findings.push({ file: runbook, message: 'From T2 the runbook needs a restore section', level: 'fail' });
        }
      }
      return {
        summary: findings.length ? `${plural(findings.length, 'operability issue')}` : '/health route and runbook present',
        findings,
        fix: 'Keep the /health route from the template and keep RUNBOOK.md current. Ask your agent to draft it (skill chp-go-live).',
      };
    },
  },

  {
    id: 'records',
    title: 'Records retention',
    controls: ['C17'],
    needsManifest: true,
    run({ m, effective }) {
      if (m.retention?.class) return { summary: `Retention class ${m.retention.class}` };
      if (tierRank(effective) < 2) return { summary: 'Retention class not needed until T2' };
      return {
        summary: `${effective} needs a retention class`,
        findings: [{ file: MANIFEST_FILE, message: 'Add retention.class from the records disposal authority', level: 'fail' }],
        fix: 'Ask the records team which disposal class covers what the app keeps, and record it under retention.class. Add a disposal job for stored data (skill chp-personal-information).',
      };
    },
  },

  {
    id: 'dependencies',
    title: 'Dependencies',
    controls: ['C10'],
    run(ctx) {
      const { repo } = ctx;
      /** @type {Finding[]} */
      const findings = [];
      if (!repo.has('package.json')) return { summary: 'No package.json' };
      let pkg;
      try {
        pkg = JSON.parse(repo.read('package.json') ?? '');
      } catch {
        return { summary: 'package.json is not valid JSON', findings: [{ file: 'package.json', message: 'package.json is not valid JSON', level: 'fail' }] };
      }
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      const names = Object.keys(deps);
      const lock = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock'].find((f) => repo.has(f));
      if (names.length && !lock) findings.push({ file: 'package.json', message: "No lockfile, so builds aren't repeatable", level: gateLevel(ctx) });
      for (const [name, version] of Object.entries(deps)) {
        if (/^[\^~><=*]|^latest$|\.x\b|^(git|github:|https?:|file:)/.test(String(version))) {
          findings.push({ file: 'package.json', message: `${name}@${version}: pin an exact version`, level: 'warn' });
        }
      }
      if (!repo.has('.github/dependabot.yml') && !repo.has('.github/dependabot.yaml')) {
        findings.push({ file: '.github/dependabot.yml', message: 'No Dependabot config, so nobody hears about patches', level: 'warn' });
      }
      return {
        summary: findings.length ? `${plural(findings.length, 'dependency issue')}` : names.length ? `${plural(names.length, 'dependency', 'dependencies')}, pinned, lockfile present` : 'No third-party dependencies',
        findings,
        fix: 'Prefer the standard library. Pin exact versions (npm install --save-exact), commit the lockfile and keep .github/dependabot.yml from the template.',
      };
    },
  },

  {
    id: 'pipeline',
    title: 'Shared pipeline',
    controls: ['C09'],
    run(ctx) {
      const { repo } = ctx;
      const workflows = repo.where((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f));
      const wired = workflows.some((f) => /chp-platform\/\.github\/workflows\/app-pipeline\.ya?ml@/.test(repo.read(f) ?? ''));
      if (wired) return { summary: 'Calls the shared app pipeline (CodeQL, gitleaks, chp check)' };
      return {
        summary: "Doesn't call the shared app pipeline",
        findings: [{ file: '.github/workflows/pipeline.yml', message: "No workflow calls chp-platform's app-pipeline.yml", level: gateLevel(ctx) }],
        fix: 'Keep .github/workflows/pipeline.yml from the template. Branch rulesets require it before merge.',
      };
    },
  },

  {
    id: 'cost',
    title: 'Cost and tags',
    controls: ['C18'],
    needsManifest: true,
    run({ m, standards, effective, repo }) {
      const estimate = estimateCost(m, { tier: effective });
      const summary = `Cost centre ${m.costCentre}; deploy tags ${standards.platform.requiredTags.join(', ')}; ${costSummary(estimate)}`;
      if (estimate.withinBudget) return { summary };
      return {
        summary,
        findings: [
          {
            file: MANIFEST_FILE,
            line: manifestLine(repo, 'cost') ?? manifestLine(repo, 'costCentre'),
            message: `Estimated A$${estimate.totalAud.toFixed(2)} a month is over ${budgetWords(estimate)}. Run chp cost to see what drives it.`,
            level: 'warn',
          },
        ],
        fix: 'Lower the expected use under cost: in app.manifest.yaml, or cut always-on replicas, logging or AI calls. If the cost is right, agree a higher budget with the business unit and record it as cost.budget with its approval reference.',
      };
    },
  },
];

// ---------------------------------------------------------------- runner

/**
 * @param {string} dir
 * @param {{ stage?: Stage, only?: string[] }} [opts]
 */
export function runChecks(dir, { stage = 'local', only } = {}) {
  const abs = path.resolve(dir);
  const standards = loadStandards();
  const repo = new Repo(abs);
  const loaded = loadManifest(abs);
  const m = loaded.found && loaded.errors.length === 0 ? loaded.manifest : undefined;
  const tier = m ? tierSummary(m) : undefined;
  const effective = tier?.effective ?? 'T1';
  const applicable = controlsForTier(effective, { aiUse: Boolean(m?.aiUse?.enabled) });
  const applicableIds = new Set(applicable.map((c) => c.id));
  /** @type {Context} */
  const ctx = { dir: abs, repo, stage, standards, loaded, m, tier, effective };

  /** @type {CheckResult[]} */
  const results = [];
  for (const check of CHECKS) {
    if (only && !only.includes(check.id)) continue;
    const head = { id: check.id, title: check.title, controls: check.controls };
    if (!check.always && !check.controls.some((id) => applicableIds.has(id))) {
      results.push({ ...head, status: 'skip', summary: `Not required at ${effective}`, findings: [] });
      continue;
    }
    if (check.needsManifest && !m) {
      results.push({ ...head, status: 'skip', summary: `Fix ${MANIFEST_FILE} first`, findings: [] });
      continue;
    }
    /** @type {ReturnType<Check['run']>} */
    let out;
    try {
      out = check.run(ctx);
    } catch (err) {
      out = { status: 'fail', summary: `Check crashed: ${/** @type {Error} */ (err).message}`, findings: [] };
    }
    const findings = (out.findings ?? []).slice(0, 25);
    /** @type {Status} */
    const status =
      out.status ?? (findings.some((f) => f.level === 'fail') ? 'fail' : findings.some((f) => f.level === 'warn') ? 'warn' : 'pass');
    /** @type {CheckResult} */
    const result = { ...head, status, summary: out.summary, findings };
    if ((status === 'fail' || status === 'warn') && out.fix) result.fix = out.fix;
    results.push(result);
  }

  const summary = { pass: 0, fail: 0, warn: 0, skip: 0 };
  for (const r of results) summary[r.status]++;
  return {
    app: loaded.manifest?.app ?? path.basename(abs),
    dir: abs,
    stage,
    standardsVersion: standards.version,
    tier: tier ?? null,
    tierName: standards.tiers[effective]?.name,
    controls: [...applicableIds],
    results,
    summary,
    ok: summary.fail === 0,
  };
}

/** @typedef {ReturnType<typeof runChecks>} Report */
