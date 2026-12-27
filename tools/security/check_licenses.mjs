// Production-dependency licence gate. Usage: node check_licenses.mjs <lockfile> <allowlist.json> [report.json]
// Fails on licences not in allowedSpdx (unless covered by a justified exception), on denied (copyleft) patterns,
// and on unknown/missing licences. SPDX expressions: every OR-alternative group must be satisfiable by allowed ids.
import fs from 'node:fs';
const [,, lockPath, allowPath, reportPath] = process.argv;
const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
const al = JSON.parse(fs.readFileSync(allowPath, 'utf8'));
const allowed = new Set(al.allowedSpdx);
const denied = al.deniedPatterns.map((d) => new RegExp(d, 'i'));
const excs = al.exceptions;
for (const e of excs) if (!e.justification || e.justification.length < 20) { console.error('exception lacks justification', e.match); process.exit(1); }
const matchExc = (key, lic) => excs.find((e) => (e.licence === lic) && (e.match.endsWith('/*') ? key.startsWith(e.match.slice(0, -1)) : key === e.match));
const okExpr = (expr) => expr.replace(/[()]/g, ' ').split(/\s+OR\s+/i).some((alt) => alt.split(/\s+AND\s+/i).every((id) => allowed.has(id.trim())));
const rows = []; const violations = [];
for (const [key, p] of Object.entries(lock.packages ?? {})) {
  if (!key || p.dev) continue;
  const lic = p.license === undefined ? '(missing)' : (typeof p.license === 'string' ? p.license : JSON.stringify(p.license));
  const name = key.replace(/^.*node_modules\//, '');
  let status = 'ok';
  const ex = matchExc(key, lic);
  if (ex) status = 'exception';
  else if (lic === '(missing)' || /^(UNKNOWN|UNLICENSED|SEE LICENSE)/i.test(lic)) status = 'unknown';
  else if (denied.some((r) => r.test(lic)) && !okExpr(lic)) status = 'denied';
  else if (!okExpr(lic)) status = 'not-allowlisted';
  rows.push({ name, version: p.version, licence: lic, status });
  if (status !== 'ok' && status !== 'exception') violations.push({ name, version: p.version, licence: lic, status });
}
const counts = rows.reduce((a, r) => ((a[r.licence] = (a[r.licence] ?? 0) + 1), a), {});
if (reportPath) fs.writeFileSync(reportPath, JSON.stringify({ lockfile: lockPath, production: rows.length, counts, violations, rows }, null, 1));
if (rows.length === 0) { console.error('LICENCE GATE: 0 production packages were evaluated; an empty result is not a pass (lockfile unreadable, wrong path or filter)'); process.exit(1); }
console.log(`${lockPath}: ${rows.length} production packages; licences: ${JSON.stringify(counts)}`);
if (violations.length) { console.error('LICENCE VIOLATIONS:'); for (const v of violations) console.error(`  ${v.status}: ${v.name}@${v.version} ${v.licence}`); process.exit(1); }
console.log('licence gate: PASS');
