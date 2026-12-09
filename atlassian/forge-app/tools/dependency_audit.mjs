#!/usr/bin/env node
/**
 * Offline dependency inventory and advisory-snapshot check (runtime builder F). `npm audit` needs the network and is NOT run here.
 *  - Reads package-lock.json and prints an inventory (name, version, resolved, integrity present).
 *  - Checks the inventory against a COMMITTED advisory snapshot file ONLY if one exists (tools/advisory_snapshot.json, or --snapshot <file>).
 *  - Without a snapshot the result is DEPENDENCY_AUDIT_NOT_PERFORMED: network audit not run, and the tool NEVER claims "clean".
 *  - With a snapshot, "no match" means only "no match in that snapshot" (its date and source are printed); it is not a vulnerability-free claim.
 * Usage: node tools/dependency_audit.mjs [--lock package-lock.json] [--snapshot file] [--json]    exit 0 = inventory produced and no snapshot match; 1 = snapshot match or integrity problem
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const NOT_PERFORMED = 'DEPENDENCY_AUDIT_NOT_PERFORMED';
const parseV = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(String(v)); return m ? { n: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null } : null; };
export function compareVersions(a, b) {
  const x = parseV(a), y = parseV(b);
  if (!x || !y) throw new Error('VERSION_UNPARSEABLE');
  for (let i = 0; i < 3; i++) if (x.n[i] !== y.n[i]) return x.n[i] < y.n[i] ? -1 : 1;
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  return x.pre < y.pre ? -1 : 1;
}
/** Range grammar: comparator sets joined by `||`; a set is space-separated `<`, `<=`, `>`, `>=`, `=` comparators with x.y.z versions. Anything else throws (never a silent miss). */
export function inRange(version, range) {
  if (typeof range !== 'string' || range.trim() === '') throw new Error('RANGE_INVALID');
  return range.split('||').some((set) => set.trim().split(/\s+/).every((c) => {
    const m = /^(<=|>=|<|>|=)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(c);
    if (!m) throw new Error('RANGE_INVALID');
    const k = compareVersions(version, m[2]);
    switch (m[1] ?? '=') { case '<': return k < 0; case '<=': return k <= 0; case '>': return k > 0; case '>=': return k >= 0; default: return k === 0; }
  }));
}
export function inventoryOf(lock) {
  if (!lock || typeof lock !== 'object' || lock.packages === null || typeof lock.packages !== 'object') throw new Error('LOCKFILE_UNSUPPORTED');
  const out = [];
  for (const [path, p] of Object.entries(lock.packages)) {
    if (path === '') continue;
    const name = p.name ?? path.split('node_modules/').pop();
    out.push({ name, version: p.version ?? null, resolved: p.resolved ?? null, integrityPresent: typeof p.integrity === 'string' && p.integrity.length > 0, link: p.link === true, dev: p.dev === true });
  }
  return out.sort((a, b) => (a.name === b.name ? String(a.version).localeCompare(String(b.version)) : a.name.localeCompare(b.name)));
}
export function auditLock(lock, snapshot) {
  const inventory = inventoryOf(lock);
  const integrityProblems = inventory.filter((e) => !e.link && e.resolved !== null && !e.integrityPresent).map((e) => `${e.name}@${e.version}`);
  const base = { packages: inventory.length, inventory, integrityProblems };
  if (snapshot === null || snapshot === undefined) return { ...base, status: NOT_PERFORMED, note: 'Network audit not run here (npm audit needs the registry). No advisory snapshot is committed. This is NOT a clean result.', matches: [] };
  if (!snapshot || !Array.isArray(snapshot.advisories) || typeof snapshot.generatedAtUtc !== 'string' || typeof snapshot.source !== 'string') throw new Error('SNAPSHOT_INVALID');
  const matches = [];
  for (const adv of snapshot.advisories) for (const e of inventory) if (e.name === adv.package && e.version && inRange(e.version, adv.vulnerableRange)) matches.push({ id: adv.id, severity: adv.severity ?? 'UNKNOWN', package: e.name, version: e.version, title: adv.title ?? '' });
  return { ...base, status: matches.length > 0 ? 'SNAPSHOT_MATCHES' : 'SNAPSHOT_NO_MATCH', note: `Checked against snapshot ${snapshot.source} (${snapshot.generatedAtUtc}). A snapshot has a date and may be incomplete: no match is NOT a vulnerability-free claim.`, matches };
}
const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2); const get = (f, d) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : d; };
  const lock = JSON.parse(readFileSync(get('--lock', 'package-lock.json'), 'utf8'));
  const snapPath = get('--snapshot', 'tools/advisory_snapshot.json');
  const snapshot = existsSync(snapPath) ? JSON.parse(readFileSync(snapPath, 'utf8')) : null;
  const r = auditLock(lock, snapshot);
  if (args.includes('--json')) process.stdout.write(JSON.stringify(r, null, 2) + '\n');
  else { process.stdout.write(`${r.status}: ${r.packages} packages, ${r.integrityProblems.length} without integrity, ${r.matches.length} snapshot matches\n${r.note}\n`); for (const m of r.matches) process.stdout.write(`  ${m.severity} ${m.id} ${m.package}@${m.version}\n`); }
  process.exit(r.matches.length > 0 || r.integrityProblems.length > 0 ? 1 : 0);
}
