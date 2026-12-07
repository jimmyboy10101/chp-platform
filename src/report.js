// @ts-check
// Renders a check report as text (people and agents), JSON (tools) or GitHub
// annotations plus a job summary (the pipeline).

import { appendFileSync } from 'node:fs';

/** @typedef {import('./checks.js').Report} Report */

const ICON = { pass: '✔', fail: '✖', warn: '!', skip: '–' };

/** @param {boolean} on */
function palette(on) {
  /** @param {string} code */
  const wrap = (code) => (/** @type {string} */ s) => (on ? `\x1b[${code}m${s}\x1b[0m` : s);
  return { red: wrap('31'), green: wrap('32'), yellow: wrap('33'), dim: wrap('2'), bold: wrap('1') };
}

export function useColour() {
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR) return true;
  return Boolean(process.stdout.isTTY);
}

/**
 * @param {Report} report
 * @param {{ colour?: boolean }} [opts]
 */
export function formatText(report, { colour = false } = {}) {
  const c = palette(colour);
  const tone = { pass: c.green, fail: c.red, warn: c.yellow, skip: c.dim };
  const out = [];
  out.push(c.bold(`chp check · ${report.app} · stage ${report.stage}`));
  if (report.tier) {
    const t = report.tier;
    const declared = t.declared === t.effective ? `declared ${t.declared}` : `declared ${t.declared}, derived ${t.derived}`;
    out.push(`Tier ${t.effective} ${report.tierName ?? ''} (${declared}): ${t.reasons.map((r) => r.reason).join('; ')}`);
  }
  out.push(c.dim(`${report.controls.length} controls apply: ${report.controls.join(' ')}`));
  out.push('');
  const width = Math.max(...report.results.map((r) => r.id.length));
  for (const r of report.results) {
    const controls = r.controls.join(',').padEnd(8);
    out.push(`${tone[r.status](ICON[r.status])} ${r.id.padEnd(width)}  ${c.dim(controls)} ${r.status === 'skip' ? c.dim(r.summary) : r.summary}`);
    if (r.status === 'fail' || r.status === 'warn') {
      for (const f of r.findings) {
        const where = f.file ? `${f.file}${f.line ? `:${f.line}` : ''}  ` : '';
        out.push(`    ${tone[f.level](f.level === 'fail' ? '✖' : '!')} ${where}${f.message}`);
      }
      if (r.fix) out.push(`    ${c.dim('Fix:')} ${r.fix}`);
    }
  }
  const s = report.summary;
  out.push('');
  const parts = [
    s.fail ? c.red(`${s.fail} failed`) : '',
    s.warn ? c.yellow(`${s.warn} ${s.warn === 1 ? 'warning' : 'warnings'}`) : '',
    c.green(`${s.pass} passed`),
    s.skip ? c.dim(`${s.skip} skipped`) : '',
  ].filter(Boolean);
  out.push(`${report.ok ? c.green('✔ Ready') : c.red('✖ Not ready')}: ${parts.join(' · ')}`);
  return out.join('\n');
}

/** @param {string} s */
const escData = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
/** @param {string} s */
const escProp = (s) => escData(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

/**
 * GitHub workflow commands (annotations on the PR diff) followed by the text
 * report for the log. Also appends a Markdown table to the job summary.
 * @param {Report} report
 */
export function formatGithub(report) {
  const lines = [];
  for (const r of report.results) {
    if (r.status !== 'fail' && r.status !== 'warn') continue;
    for (const f of r.findings) {
      const cmd = f.level === 'fail' ? 'error' : 'warning';
      const props = [];
      if (f.file) props.push(`file=${escProp(f.file)}`);
      if (f.line) props.push(`line=${f.line}`);
      props.push(`title=${escProp(`${r.controls.join('/')} ${r.title}`)}`);
      lines.push(`::${cmd} ${props.join(',')}::${escData(`${f.message}${r.fix ? `\nFix: ${r.fix}` : ''}`)}`);
    }
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, formatMarkdown(report));
    } catch {
      /* summary is a nice-to-have */
    }
  }
  lines.push(formatText(report, { colour: false }));
  return lines.join('\n');
}

/** @param {Report} report */
export function formatMarkdown(report) {
  const emoji = { pass: '✅', fail: '❌', warn: '⚠️', skip: '➖' };
  const t = report.tier;
  const rows = report.results.map(
    (r) => `| ${emoji[r.status]} | \`${r.id}\` | ${r.controls.join(', ')} | ${r.summary.replace(/\|/g, '\\|')} |`,
  );
  return [
    `## Citizen Hosting Pipeline: ${report.app}`,
    '',
    t ? `**Tier ${t.effective} ${report.tierName ?? ''}**: ${t.reasons.map((x) => x.reason).join('; ')}` : '**Tier unknown**: manifest missing or invalid',
    '',
    `${report.ok ? '✅ All gates pass' : `❌ ${report.summary.fail} failed`} · ${report.summary.warn} warnings · ${report.summary.pass} passed · ${report.summary.skip} skipped`,
    '',
    '| | Check | Controls | Result |',
    '|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}
