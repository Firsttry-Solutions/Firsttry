#!/usr/bin/env node
// Ratcheted baseline of the DISCARDED-FAILURE sites that the strengthened AST detector (silent_failure_ast.mjs) finds in shipped source and that are NOT in the hard scope list
// (allowlists/silent_failure_ast_scope.txt). The baseline is not an exemption: it is a ceiling. tests/audit_scanner/silent_failure_ast_ratchet_r77.test.ts fails when a NEW site
// appears, when a site's count grows, or when a baseline site disappears without the baseline being regenerated (so it can only shrink). Each site carries a PRIORITY and the
// CONSEQUENCE assessment that docs/enterprise/DISCARDED_FAILURE_BACKLOG_R77.md is generated from.
//   site id: <file>::<enclosing function>::<finding kind>#<n>   (line numbers are deliberately not part of the id)
//   usage:   silent_failure_ast_baseline.mjs --update      regenerate the site list, KEEPING priority / consequence of sites that still exist; new sites get priority null (the test fails until assessed)
import fs from 'node:fs';
import path from 'node:path';
import { scanSilentFailures } from './silent_failure_ast.mjs';

export const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../../..');
export const BASELINE = path.join(APP, 'tools/audit/v3_1/allowlists/silent_failure_ast_baseline_r77.json');
export const SCOPE = path.join(APP, 'tools/audit/v3_1/allowlists/silent_failure_ast_scope.txt');
const SKIP_DIRS = new Set(['gadget-ui', '__tests__', 'node_modules']);   // gadget-ui = browser bundle (no server-side failure semantics); tests are not shipped

export function scopeFiles() { return fs.readFileSync(SCOPE, 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#')); }
export function shippedFiles(dir = path.join(APP, 'src'), out = []) {
  for (const n of fs.readdirSync(dir).sort()) {
    if (SKIP_DIRS.has(n)) continue; const p = path.join(dir, n);
    if (fs.statSync(p).isDirectory()) shippedFiles(p, out); else if (/\.(ts|mts)$/.test(n) && !/\.test\./.test(n)) out.push(p);
  }
  return out;
}
/** every finding in every shipped file: [{ id, file, line, kind, why, fn }] ; ids are unique and stable across line shifts */
export function currentSites(files = shippedFiles()) {
  const out = [];
  for (const f of files) {
    const rel = path.relative(APP, f).split(path.sep).join('/'); const seen = new Map();
    for (const x of scanSilentFailures(fs.readFileSync(f, 'utf8'), rel)) {
      const base = `${rel}::${x.fn}::${x.kind}`; const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
      out.push({ id: `${base}#${n}`, file: rel, line: x.line, kind: x.kind, why: x.why, fn: x.fn });
    }
  }
  return out;
}
export function loadBaseline() { return JSON.parse(fs.readFileSync(BASELINE, 'utf8')); }

if (import.meta.url === `file://${process.argv[1]}` && process.argv[2] === '--update') {
  const old = fs.existsSync(BASELINE) ? loadBaseline().sites : {}; const sites = {};
  for (const s of currentSites()) sites[s.id] = { why: s.why, priority: old[s.id]?.priority ?? null, consequence: old[s.id]?.consequence ?? null, ...(old[s.id]?.reachable === undefined ? {} : { reachable: old[s.id].reachable }) };
  fs.writeFileSync(BASELINE, JSON.stringify({ schema: 'ft.silent-failure-ast-baseline.v1', status: 'RATCHETED_BASELINE', total: Object.keys(sites).length, sites }, null, 1) + '\n');
  console.log(`baseline written: ${Object.keys(sites).length} sites`);
}
