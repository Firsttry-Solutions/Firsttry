#!/usr/bin/env node
// Branch registry check (R77). Deterministic, offline, git-only. Usage: node tools/release/branch_registry_check.mjs [--registry <file>] [--head <ref>] [--strict]
// Purpose: stop an obsolete branch from being reintroduced by accident. The registry (tools/release/branch_registry.json) records, per branch,
//   a status and the evidence for it. This check fails when:
//   - the registry is malformed (unknown status, bad SHA, missing successor/integration for INTEGRATED_AND_SUPERSEDED);
//   - an INTEGRATED_AND_SUPERSEDED branch tip is not an ancestor of its recorded successor (integration.kind "ancestor"), or one of its recorded
//     cherry-picked commits is not present in HEAD with a "(cherry picked from commit <sha>)" trailer (kind "cherry-pick");
//   - a successor flagged successorInHead is not an ancestor of HEAD (the successor must be contained in the line being checked);
//   - a branch flagged mustNotBeAncestorOfHead (FROZEN_RELEASE, PRODUCTION_MAINTENANCE, HISTORICAL_EVIDENCE, EXPERIMENTAL_OR_ABANDONED) has its tip
//     inside HEAD, i.e. it was merged into this line without being reclassified in the same change.
// Objects that are not present locally are reported as UNVERIFIABLE and fail only with --strict (CI uses fetch-depth 0 and passes --strict).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const STATUSES = ['ACTIVE_MAINTAINED', 'FROZEN_RELEASE', 'PRODUCTION_MAINTENANCE', 'INTEGRATED_AND_SUPERSEDED', 'HISTORICAL_EVIDENCE', 'EXPERIMENTAL_OR_ABANDONED'];
const SHA = /^[0-9a-f]{40}$/;
const here = path.dirname(fileURLToPath(import.meta.url));

const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 64 << 20 });
const has = (cwd, sha) => git(cwd, 'cat-file', '-e', `${sha}^{commit}`).status === 0;
const isAnc = (cwd, a, b) => git(cwd, 'merge-base', '--is-ancestor', a, b).status === 0;

/** Pure over a git directory: returns { problems: string[], unverifiable: string[], checked: number }. */
export function checkRegistry(reg, { cwd, head = 'HEAD' }) {
  const problems = []; const unverifiable = [];
  const headSha = git(cwd, 'rev-parse', '--verify', `${head}^{commit}`).stdout.trim();
  if (!SHA.test(headSha)) return { problems: [`cannot resolve ${head}`], unverifiable, checked: 0 };
  if (!reg || !Array.isArray(reg.branches) || reg.branches.length === 0) return { problems: ['registry has no branches (fail-closed)'], unverifiable, checked: 0 };
  const seen = new Set();
  for (const b of reg.branches) {
    const id = String(b?.name);
    if (seen.has(id)) problems.push(`${id}: duplicate entry`); seen.add(id);
    if (!STATUSES.includes(b.status)) { problems.push(`${id}: unknown status ${b.status}`); continue; }
    if (!SHA.test(b.tip ?? '')) { problems.push(`${id}: tip is not a 40-hex SHA`); continue; }
    if (b.status === 'INTEGRATED_AND_SUPERSEDED') {
      const ig = b.integration;
      if (!SHA.test(b.successor ?? '') || !ig || !['ancestor', 'cherry-pick'].includes(ig.kind)) { problems.push(`${id}: INTEGRATED_AND_SUPERSEDED needs a 40-hex successor and integration.kind ancestor|cherry-pick`); continue; }
      if (ig.kind === 'ancestor') {
        if (!has(cwd, b.tip) || !has(cwd, b.successor)) unverifiable.push(`${id}: tip or successor object not present locally`);
        else if (!isAnc(cwd, b.tip, b.successor)) problems.push(`${id}: tip ${b.tip.slice(0, 8)} is NOT an ancestor of its recorded successor ${b.successor.slice(0, 8)} (superseded without integration evidence)`);
      } else {
        if (!Array.isArray(ig.commits) || !ig.commits.length || !ig.commits.every((c) => SHA.test(c))) problems.push(`${id}: cherry-pick integration needs commits[] of 40-hex SHAs`);
        else for (const c of ig.commits) {
          const r = git(cwd, 'log', head, '--format=%H', '-F', `--grep=cherry picked from commit ${c}`, '-n', '1');
          if (!r.stdout.trim()) problems.push(`${id}: no commit in ${head} carries "(cherry picked from commit ${c.slice(0, 8)})"`);
        }
      }
      if (b.successorInHead === true) {
        if (!has(cwd, b.successor)) unverifiable.push(`${id}: successor object not present locally`);
        else if (!isAnc(cwd, b.successor, headSha)) problems.push(`${id}: successor ${b.successor.slice(0, 8)} is not contained in ${head}`);
      }
    }
    if (b.mustNotBeAncestorOfHead === true) {
      if (!has(cwd, b.tip)) unverifiable.push(`${id}: tip object not present locally`);
      else if (isAnc(cwd, b.tip, headSha)) problems.push(`${id} (${b.status}): tip ${b.tip.slice(0, 8)} is contained in ${head}; reclassify it with evidence or remove it from this line`);
    }
  }
  return { problems, unverifiable, checked: reg.branches.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const val = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const regFile = val('--registry', path.join(here, 'branch_registry.json'));
  const strict = args.includes('--strict');
  const r = checkRegistry(JSON.parse(fs.readFileSync(regFile, 'utf8')), { cwd: path.resolve(here, '..', '..'), head: val('--head', 'HEAD') });
  for (const u of r.unverifiable) console.log(`UNVERIFIABLE ${u}`);
  for (const p of r.problems) console.log(`FAIL ${p}`);
  const bad = r.problems.length > 0 || (strict && r.unverifiable.length > 0);
  console.log(`branch registry: ${r.checked} entries, ${r.problems.length} problems, ${r.unverifiable.length} unverifiable${strict ? ' (strict)' : ''}: ${bad ? 'FAIL' : 'PASS'}`);
  process.exit(bad ? 1 : 0);
}
