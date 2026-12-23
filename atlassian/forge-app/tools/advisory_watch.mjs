#!/usr/bin/env node
/**
 * Upstream advisory watch (zero cost). `npm audit` depends on the npm advisory database, which can lag the GitHub advisory database (the undici 7.30.4 security release of 2026-12-04 was not
 * visible to `npm audit` for 7.30.2). This asks the GitHub advisory REST endpoint (public data; the workflow token is enough) about every WATCHED package at the version the lockfile resolves,
 * and fails when any published advisory's vulnerable range contains that version. It never edits anything. Usage: node tools/advisory_watch.mjs [--lock <path>] [--watch <path>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const parse = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(v).trim()); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null; };
const cmp = (a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
/** GitHub "vulnerable_version_range" such as ">= 7.29.1, < 7.30.4" or "< 2.0.0" or "= 1.2.3". Unparseable input is treated as AFFECTED (fail closed). */
export function inVulnerableRange(version, range) {
  const v = parse(version); if (!v) return true;
  if (typeof range !== 'string' || range.trim() === '') return true;
  for (const clause of range.split(',').map((c) => c.trim()).filter(Boolean)) {
    const m = /^(>=|<=|>|<|=)?\s*(\d+\.\d+\.\d+)/.exec(clause); if (!m) return true;
    const r = parse(m[2]); const c = cmp(v, r); const op = m[1] ?? '=';
    const ok = op === '>=' ? c >= 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : op === '<' ? c < 0 : c === 0;
    if (!ok) return false;
  }
  return true;
}
/** Resolved versions of watched packages from a lockfile (every instance; dev flag preserved). */
export function resolvedVersions(lock, watched) {
  const out = [];
  for (const [k, e] of Object.entries(lock.packages ?? {})) {
    const i = k.lastIndexOf('node_modules/'); if (i < 0) continue;
    const name = k.slice(i + 'node_modules/'.length);
    if (watched.includes(name) && e.version) out.push({ name, version: e.version, dev: e.dev === true });
  }
  return out;
}
export async function watch({ lock, watched, fetchAdvisories }) {
  const findings = [];
  for (const r of resolvedVersions(lock, watched)) {
    const advs = await fetchAdvisories(r.name);
    for (const a of advs) for (const v of a.vulnerabilities ?? []) {
      if (v.package?.name === r.name && inVulnerableRange(r.version, v.vulnerable_version_range)) findings.push({ package: r.name, version: r.version, dev: r.dev, ghsa: a.ghsa_id, severity: a.severity, range: v.vulnerable_version_range, patched: v.first_patched_version ?? null });
    }
  }
  return findings;
}
async function ghFetch(name) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const res = await fetch(`https://api.github.com/advisories?ecosystem=npm&affects=${encodeURIComponent(name)}&per_page=100&page=${page}`, { headers: { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}), 'user-agent': 'advisory-watch' } });
    if (!res.ok) throw new Error(`advisory API ${res.status} for ${name}`);
    const arr = await res.json(); out.push(...arr); if (arr.length < 100) break;
  }
  return out;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
  const lock = JSON.parse(fs.readFileSync(arg('--lock', 'package-lock.json'), 'utf8'));
  const watched = JSON.parse(fs.readFileSync(arg('--watch', path.join(path.dirname(fileURLToPath(import.meta.url)), 'advisory_watchlist.json')), 'utf8')).packages;
  const findings = await watch({ lock, watched, fetchAdvisories: ghFetch });
  for (const f of findings) console.log(`ADVISORY ${f.ghsa} ${f.severity} ${f.package}@${f.version}${f.dev ? ' (dev)' : ''} vulnerable ${f.range} patched ${f.patched}`);
  console.log(`advisory watch: ${findings.length} finding(s) for ${watched.length} watched package(s)`);
  process.exit(findings.length === 0 ? 0 : 1);
}
