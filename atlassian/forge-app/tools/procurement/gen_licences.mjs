#!/usr/bin/env node
// Dependency licence inventory from the DECLARED licence fields of the package-lock files (offline, deterministic) classified by tools/procurement/licence_policy.json.
//   node tools/procurement/gen_licences.mjs [--write]
// Verdicts: ALLOWED, ALLOWED_WITH_NOTE, DENIED, REVIEWED_EXCEPTION (policy lists the package and the reason), UNKNOWN (no declared licence; listed explicitly), NEEDS_REVIEW (declared but not covered by the policy).
// The gate (tests/procurement) fails on DENIED, NEEDS_REVIEW, and on any UNKNOWN or exception that the policy does not name. No claim is made about the actual licence text of any package.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sha256, parseLock } from './lock_lib.mjs';

const APP = resolve(new URL('../..', import.meta.url).pathname);
export const LOCKS = Object.freeze(['package-lock.json', 'src/gadget-ui/package-lock.json']);
export const INVENTORY_OUT = 'docs/trust/generated/licence_inventory.json';

/** SPDX expression -> verdict of its alternatives: OR = the licensee may choose (allowed when ANY side is), AND = all sides must be allowed. Anything unparsable is NEEDS_REVIEW. */
export function classifyExpression(expr, policy) {
  const tokens = (String(expr).match(/\(|\)|[^\s()]+/g) ?? []); let i = 0;
  const atom = (id) => { if (policy.allow.includes(id)) return 'ALLOWED'; if (Object.hasOwn(policy.allowWithNote, id)) return 'ALLOWED_WITH_NOTE'; if (policy.denyPrefixes.some((p) => id.startsWith(p))) return 'DENIED'; return 'NEEDS_REVIEW'; };
  const rank = { ALLOWED: 0, ALLOWED_WITH_NOTE: 1, NEEDS_REVIEW: 2, DENIED: 3 };
  const worst = (a, b) => (rank[a] >= rank[b] ? a : b); const best = (a, b) => (rank[a] <= rank[b] ? a : b);
  function parseOr() { let v = parseAnd(); while (tokens[i] === 'OR') { i++; v = best(v, parseAnd()); } return v; }
  function parseAnd() { let v = parsePrim(); while (tokens[i] === 'AND') { i++; v = worst(v, parsePrim()); } return v; }
  function parsePrim() { const t = tokens[i++]; if (t === '(') { const v = parseOr(); if (tokens[i++] !== ')') throw new Error('PAREN'); return v; } if (!t || t === ')' || t === 'OR' || t === 'AND') throw new Error('SYNTAX'); if (t === 'WITH') throw new Error('SYNTAX'); const exc = tokens[i] === 'WITH' ? (i += 2, true) : false; return exc ? worst(atom(t), 'ALLOWED_WITH_NOTE') : atom(t); }
  try { const v = parseOr(); return i === tokens.length ? v : 'NEEDS_REVIEW'; } catch { return 'NEEDS_REVIEW'; }
}

export function buildInventory(readLock, policy) {
  const locks = LOCKS.map((lock) => {
    const text = readLock(lock); const parsed = parseLock(text);
    const rows = parsed.entries.map((e) => {
      const scope = e.dev ? 'development' : 'runtime'; let verdict; let reason = null;
      const reviewed = policy.reviewed.find((r) => r.lock === lock && r.scope === scope && r.license === e.license && r.packages.includes(e.name));
      const unknown = policy.acknowledgedUnknown.find((r) => r.lock === lock && r.scope === scope && r.packages.includes(e.name));
      if (e.license === null) { verdict = 'UNKNOWN'; reason = unknown ? unknown.reason : null; }
      else { verdict = classifyExpression(e.license, policy); if (verdict === 'NEEDS_REVIEW' && reviewed) { verdict = 'REVIEWED_EXCEPTION'; reason = reviewed.reason; } else if (verdict === 'ALLOWED_WITH_NOTE') reason = policy.allowWithNote[e.license] ?? 'compound expression contains a licence allowed with a note'; }
      return { path: e.path, name: e.name, version: e.version, scope, license: e.license, verdict, reason };
    });
    const count = (scope, v) => rows.filter((r) => r.scope === scope && r.verdict === v).length;
    const byLicence = (scope) => Object.fromEntries([...new Set(rows.filter((r) => r.scope === scope).map((r) => r.license ?? '<not declared>'))].sort().map((l) => [l, rows.filter((r) => r.scope === scope && (r.license ?? '<not declared>') === l).length]));
    const VERDICTS = ['ALLOWED', 'ALLOWED_WITH_NOTE', 'REVIEWED_EXCEPTION', 'UNKNOWN', 'NEEDS_REVIEW', 'DENIED'];
    return { lock, lockfileSha256: sha256(text), counts: Object.fromEntries(['runtime', 'development'].map((s) => [s, { total: rows.filter((r) => r.scope === s).length, ...Object.fromEntries(VERDICTS.map((v) => [v, count(s, v)])) }])),
      byLicence: { runtime: byLicence('runtime'), development: byLicence('development') },
      runtimePackages: rows.filter((r) => r.scope === 'runtime'), developmentNotPlainAllowed: rows.filter((r) => r.scope === 'development' && r.verdict !== 'ALLOWED') };
  });
  return { schema: 'firsttry.licence_inventory/1', claims: 'Declared licence fields of the lockfiles classified by tools/procurement/licence_policy.json. No claim about the actual licence text of any package; UNKNOWN means not declared, not assumed.', policySha256: sha256(JSON.stringify(policy)), locks };
}
export const renderInventory = (readLock, policy) => JSON.stringify(buildInventory(readLock, policy), null, 2) + '\n';

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  const policy = JSON.parse(readFileSync(join(APP, 'tools/procurement/licence_policy.json'), 'utf8')); const want = renderInventory((l) => readFileSync(join(APP, l), 'utf8'), policy);
  if (process.argv.includes('--write')) { writeFileSync(join(APP, INVENTORY_OUT), want); console.log(`[LICENCES] wrote ${INVENTORY_OUT}`); }
  else { let have = ''; try { have = readFileSync(join(APP, INVENTORY_OUT), 'utf8'); } catch { /* absent */ } console.log(have === want ? '[LICENCES] OK' : '[LICENCES] DRIFT'); process.exit(have === want ? 0 : 1); }
}
