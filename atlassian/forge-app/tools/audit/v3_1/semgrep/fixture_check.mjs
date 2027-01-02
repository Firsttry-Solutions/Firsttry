// Proves the local Semgrep rules detect what they claim: runs them on controlled fixtures and requires the findings to equal the annotated expectations EXACTLY
// ("// ruleid: a, b" = next line reported by exactly those rules; "// ok: x" = next line not reported by x) and every rule id of both rule files to have a positive and a negative fixture.
// usage: node fixture_check.mjs [--semgrep <binary>]   (exit 0 = pass; prints one line)
import { readFileSync, readdirSync, statSync, mkdtempSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
export const ruleIds = (yml) => [...yml.matchAll(/^ {2}- id: (\S+)\s*$/gm)].map((m) => m[1]);
const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
export const parseExpectations = (rel, text) => {
  const want = new Set(), ok = new Set(); const lines = text.split('\n');
  lines.forEach((l, i) => {
    const m = /^\s*\/\/ (ruleid|ok): (.+)$/.exec(l); if (!m) return;
    for (const id of m[2].split(',').map((s) => s.trim()).filter(Boolean)) (m[1] === 'ruleid' ? want : ok).add(`${id}|${rel}|${i + 2}`);
  });
  return { want, ok };
};
export const compare = (rules, expectations, found) => {
  const why = [];
  const wantAll = new Set(), okAll = new Set();
  for (const e of expectations) { e.want.forEach((x) => wantAll.add(x)); e.ok.forEach((x) => okAll.add(x)); }
  for (const w of wantAll) if (!found.has(w)) why.push(`MISSED ${w}`);
  for (const f of found) if (!wantAll.has(f) && !okAll.has(f)) why.push(`UNEXPECTED ${f}`);
  for (const o of okAll) if (found.has(o)) why.push(`FALSE_POSITIVE ${o}`);
  for (const x of [...wantAll, ...okAll]) if (!rules.includes(x.split('|')[0])) why.push(`UNKNOWN_RULE_ID ${x}`);
  for (const id of rules) {
    if (![...wantAll].some((x) => x.startsWith(id + '|'))) why.push(`NO_POSITIVE_FIXTURE ${id}`);
    if (![...okAll].some((x) => x.startsWith(id + '|'))) why.push(`NO_NEGATIVE_FIXTURE ${id}`);
  }
  return why;
};
// Made-up secrets are built HERE at run time and written only to a temporary copy of the fixtures: the repository never holds a secret-shaped literal (it is public and secret scanners run on it).
export const PLACEHOLDERS = {
  SLACK: () => ['xox', 'b-1234567890-abcdefghij'].join(''), ATBB: () => ['AT', 'BB1234567890abcdefghijKLMN'].join(''), AWS: () => ['AK', 'IA', 'ABCDEFGHIJKLMNOP'].join(''),
  JWT: () => ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'abcDEF123'].join('.'), PEMPRIV: () => ['-----BEGIN RSA PRIV', 'ATE KEY-----'].join(''),
  HEX32: () => '0123456789abcdef'.repeat(2), HEX48: () => '0123456789abcdef'.repeat(3), HEX64: () => '0123456789abcdef'.repeat(4),
  LONGSECRET: () => ['this-is-a-long-', 'secret-of-more-than-twenty-chars'].join(''), PASSWD: () => ['hunt', 'er2'].join(''),
};
export const expandPlaceholders = (text) => text.replace(/@@([A-Z0-9]+)@@/g, (m, n) => { if (!(n in PLACEHOLDERS)) throw new Error(`unknown fixture placeholder ${m}`); return PLACEHOLDERS[n](); });
const materialise = (from, to) => { for (const f of walk(from)) { const rel = relative(from, f); const dst = join(to, rel); mkdirSync(dirname(dst), { recursive: true }); writeFileSync(dst, /\.(ts|tsx|js|mjs|cjs|jsx)$/.test(f) ? expandPlaceholders(readFileSync(f, 'utf8')) : readFileSync(f)); } };
export const runFixtureCheck = (semgrep = 'semgrep', rulesDir = here) => {
  const fxSrc = join(here, 'fixtures'); const fx = join(mkdtempSync(join(tmpdir(), 'ft-fxsrc-')), 'fixtures'); materialise(fxSrc, fx); const rulesFiles = ['forge.yml', 'semgrep.local.yml'].map((f) => join(rulesDir, f));
  const rules = rulesFiles.flatMap((f) => ruleIds(readFileSync(f, 'utf8')));
  // the SAME scan function the audit uses (lib/sast.sh: sast_scan), run from the fixtures folder, which is laid out like the real tree (src/, export/)
  const tmp = mkdtempSync(join(tmpdir(), 'ft-fx-')); const out = join(tmp, 'o.json'), err = join(tmp, 'e.txt');
  const r = spawnSync('bash', ['-c', `source "${join(here, '..', 'lib', 'sast.sh')}"; sast_scan "${fx}" "${rulesFiles[1]}" "${rulesFiles[0]}" "${out}" "${err}" .`], { encoding: 'utf8', env: { ...process.env, PATH: semgrep === 'semgrep' ? process.env.PATH : `${dirname(semgrep)}:${process.env.PATH}` } });
  r.stdout = existsSync(out) ? readFileSync(out, 'utf8') : ''; r.stderr = existsSync(err) ? readFileSync(err, 'utf8') : '';
  let j; try { j = JSON.parse(r.stdout); } catch { return { ok: false, why: [`semgrep produced no JSON (exit ${r.status}): ${(r.stderr || '').slice(0, 200)}`] }; }
  const why = [];
  if (r.status !== 0 && r.status !== 1) why.push(`semgrep exit ${r.status}`);
  const errs = j.errors ?? []; if (errs.length) why.push(`${errs.length} semgrep error(s) (any level fails): ${errs.map((e) => String(e.message).slice(0, 80)).join(' | ')}`);
  if ((j.skipped_rules ?? []).length) why.push(`skipped_rules: ${JSON.stringify(j.skipped_rules).slice(0, 200)}`);
  const found = new Set((j.results ?? []).map((x) => `${x.check_id.split('.').pop()}|${x.path}|${x.start.line}`));
  const exps = walk(fxSrc).filter((f) => /\.(ts|tsx|js|mjs)$/.test(f)).map((f) => parseExpectations(relative(fxSrc, f), readFileSync(f, 'utf8')));
  why.push(...compare(rules, exps, found));
  return { ok: why.length === 0, why, rules: rules.length, findings: found.size };
};
if (import.meta.url === 'file://' + process.argv[1]) {
  const i = process.argv.indexOf('--semgrep'); const v = runFixtureCheck(i > 0 ? process.argv[i + 1] : 'semgrep');
  console.log(v.ok ? `semgrep_fixtures=PASS rules=${v.rules} findings=${v.findings}` : `semgrep_fixtures=FAIL\n${v.why.join('\n')}`); process.exit(v.ok ? 0 : 1);
}
