#!/usr/bin/env node
// `npm run lint`: project-pinned ESLint (eslint.config.mjs) with a deliberate, documented ratchet.
//
//   - Every ESLint finding is an error. There are no warnings and no `--max-warnings` slack.
//   - Rules NOT listed in lint-ratchet.json are zero-tolerance: any finding (including parse errors and unused disable directives) fails.
//   - Rules listed in lint-ratchet.json carry findings that pre-date the lint gate. They are recorded per file with exact counts and may only SHRINK:
//       * a count above the recorded one (or a finding in a file that has no record) fails;
//       * a count below the recorded one also fails until the record is lowered (`npm run lint:baseline`), so the record never holds slack.
//   - `--update` rewrites lint-ratchet.json from the current findings, but refuses to RAISE any count or add a new rule/file entry
//     (fix the finding instead). `--update --allow-increase` exists for a reviewed, deliberate rule introduction; it is never used by CI.
//   - No `eslint-disable` mass suppression: reportUnusedDisableDirectives is an error, and this script never rewrites source.
// Always uses the eslint package resolved from this project (node_modules), never a global binary.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';

// FT_LINT_ROOT is for the gate's own tests (a throw-away fixture project); production runs always lint this app.
const APP = process.env.FT_LINT_ROOT ? path.resolve(process.env.FT_LINT_ROOT) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RATCHET = path.join(APP, 'lint-ratchet.json');
const args = new Set(process.argv.slice(2));
const update = args.has('--update');
const allowIncrease = args.has('--allow-increase');
process.chdir(APP);

const eslint = new ESLint({ cwd: APP });
const results = await eslint.lintFiles(['src', 'tools']);

// counts[rule][file] = n
const counts = {};
let fatal = 0;
for (const r of results) {
  const rel = path.relative(APP, r.filePath).split(path.sep).join('/');
  for (const m of r.messages) {
    const rule = m.ruleId ?? (m.fatal ? '(parse-error)' : '(unused-disable-directive-or-other)');
    if (m.fatal) fatal++;
    ((counts[rule] ??= {})[rel] ??= 0);
    counts[rule][rel]++;
  }
}

const recorded = fs.existsSync(RATCHET) ? JSON.parse(fs.readFileSync(RATCHET, 'utf8')).rules ?? {} : {};
const total = (o) => Object.values(o).reduce((a, b) => a + b, 0);
const problems = [];
const raises = [];

for (const [rule, files] of Object.entries(counts)) {
  const rec = recorded[rule];
  if (!rec) { for (const [f, n] of Object.entries(files)) problems.push(`NEW ${rule}: ${f} (${n})`); continue; }
  for (const [f, n] of Object.entries(files)) {
    const was = rec[f] ?? 0;
    if (n > was) { problems.push(`REGRESSION ${rule}: ${f} ${n} > recorded ${was}`); raises.push(`${rule} ${f}`); }
  }
}
for (const [rule, rec] of Object.entries(recorded)) {
  for (const [f, was] of Object.entries(rec)) {
    const n = counts[rule]?.[f] ?? 0;
    if (n < was) problems.push(`STALE-RECORD ${rule}: ${f} ${n} < recorded ${was} (lower it: npm run lint:baseline)`);
  }
}

const summary = Object.entries(counts).map(([r, f]) => `${r}=${total(f)}`).sort().join(' ');
console.log(`[lint] eslint ${ESLint.version}; files linted: ${results.length}; findings: ${Object.values(counts).reduce((a, f) => a + total(f), 0)} (fatal ${fatal})`);
if (summary) console.log(`[lint] by rule: ${summary}`);

if (update) {
  if (raises.length && !allowIncrease) {
    console.error(`[lint] refusing to update: ${raises.length} count(s) would increase or be added. Fix the findings instead.`);
    for (const p of problems.filter((x) => !x.startsWith('STALE'))) console.error(`  ${p}`);
    process.exit(1);
  }
  const next = {};
  for (const [rule, files] of Object.entries(counts)) {
    if (!recorded[rule] && !allowIncrease) continue; // zero-tolerance rules are never baselined without --allow-increase
    next[rule] = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
  }
  const doc = { schema: 'ft.lint-ratchet.v1', note: 'Pre-existing ESLint findings recorded per rule and file. Counts may only shrink (tools/lint_ratchet.mjs). Not an exemption list: fix and lower.', rules: Object.fromEntries(Object.entries(next).sort(([a], [b]) => (a < b ? -1 : 1))) };
  fs.writeFileSync(RATCHET, JSON.stringify(doc, null, 1) + '\n');
  console.log(`[lint] wrote ${path.relative(APP, RATCHET)}: ${Object.keys(doc.rules).length} rules, ${Object.values(doc.rules).reduce((a, f) => a + total(f), 0)} recorded findings`);
  process.exit(0);
}

if (problems.length) {
  const SHOW = 40;
  for (const p of problems.slice(0, SHOW)) console.error(`[lint] ${p}`);
  if (problems.length > SHOW) console.error(`[lint] ... ${problems.length - SHOW} more`);
  console.error(`[lint] FAIL: ${problems.length} problem(s)`);
  process.exit(1);
}
console.log('[lint] OK (no findings beyond the recorded ratchet)');
