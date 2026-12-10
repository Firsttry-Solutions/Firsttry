#!/usr/bin/env node
// Branch registry check (R77), schema 2. Deterministic, offline, git-only, cheap (one `git rev-list HEAD`, git calls only for hits and trailers).
// Usage: node tools/release/branch_registry_check.mjs [--registry <file>] [--head <ref>] [--strict] [--classify <branch-name>]
// Purpose: stop obsolete or unreviewed work being reintroduced by accident while NOT blocking authorised reconciliation or legitimate shared ancestry.
// Fails when:
//   - the registry is malformed (unknown class, bad SHA, misaligned names/tips, authorised entry without sha/reason/approver);
//   - a FROZEN_RELEASE, PRODUCTION_MAINTENANCE, UNRECONCILED, HISTORICAL_EVIDENCE or EXPERIMENTAL_OR_ABANDONED tip is contained in HEAD and is not covered
//     by an authorised[] entry (covered = the tip equals, or is an ancestor of, an authorised sha: shared history of an authorised base is legitimate);
//   - an INTEGRATED_AND_SUPERSEDED tip is contained in HEAD while its successor is not (the superseded stage was merged without its successor) and it is not authorised;
//   - an INTEGRATED_AND_SUPERSEDED group via "ancestor" has a tip that is not an ancestor of its successor, or via "cherry-pick" a recorded commit has no
//     "(cherry picked from commit <sha>)" trailer in HEAD (the integration claim is checked, not trusted).
// Ancestry and trailers are PROVENANCE, not proof that the content is correct or complete: UNRECONCILED means content not yet reconciled against requirements.
// Objects not present locally are UNVERIFIABLE (listed; failure only with --strict, which CI should use with fetch-depth 0).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const CLASSES = ['ACTIVE_MAINTAINED', 'FROZEN_RELEASE', 'PRODUCTION_MAINTENANCE', 'UNRECONCILED', 'INTEGRATED_AND_SUPERSEDED', 'HISTORICAL_EVIDENCE', 'EXPERIMENTAL_OR_ABANDONED'];
const SHA = /^[0-9a-f]{40}$/;
const here = path.dirname(fileURLToPath(import.meta.url));
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 256 << 20 });
const has = (cwd, sha) => git(cwd, 'cat-file', '-e', `${sha}^{commit}`).status === 0;
const isAnc = (cwd, a, b) => git(cwd, 'merge-base', '--is-ancestor', a, b).status === 0;
const reach = (cwd, ref) => { const r = git(cwd, 'rev-list', ref); return r.status === 0 ? new Set(r.stdout.split('\n').filter(Boolean)) : null; };

/** Class for a branch name by the ordered rules, else the registry default. Explicit entries win over rules (callers pass the registry). */
export function classify(reg, name) {
  for (const k of ['active', 'frozen', 'production', 'unreconciled']) {
    const e = (reg[k] ?? []).find((x) => x.name === name);
    if (e) return { active: 'ACTIVE_MAINTAINED', frozen: 'FROZEN_RELEASE', production: 'PRODUCTION_MAINTENANCE', unreconciled: 'UNRECONCILED' }[k];
  }
  for (const g of reg.obsolete ?? []) if ((g.names ?? []).includes(name)) return g.class;
  for (const r of reg.rules ?? []) if (new RegExp(r.match).test(name)) return r.class;
  return reg.defaultClass ?? 'UNRECONCILED';
}

/** Returns { problems, unverifiable, checked } for HEAD `head` in git directory `cwd`. */
export function checkRegistry(reg, { cwd, head = 'HEAD' }) {
  const problems = []; const unverifiable = [];
  const headSha = git(cwd, 'rev-parse', '--verify', `${head}^{commit}`).stdout.trim();
  if (!SHA.test(headSha)) return { problems: [`cannot resolve ${head}`], unverifiable, checked: 0 };
  if (reg?.schema !== 2) return { problems: ['registry schema must be 2'], unverifiable, checked: 0 };
  const inHead = reach(cwd, headSha);
  const auth = reg.authorised ?? [];
  for (const [i, a] of auth.entries()) if (!SHA.test(a?.sha ?? '') || String(a?.reason ?? '').length < 20 || !String(a?.approver ?? '').trim()) problems.push(`authorised[${i}]: needs a 40-hex sha, a reason of at least 20 characters and an approver reference`);
  const authorisedHit = (tip) => auth.some((a) => SHA.test(a?.sha ?? '') && has(cwd, a.sha) && (a.sha === tip || isAnc(cwd, tip, a.sha)));
  let checked = 0;
  const watch = (label, tip, why) => { // tip must not be contained in HEAD unless authorised
    checked++;
    if (!SHA.test(tip ?? '')) { problems.push(`${label}: tip is not a 40-hex SHA`); return; }
    if (inHead.has(tip) && !authorisedHit(tip)) problems.push(`${label}: tip ${tip.slice(0, 8)} is contained in ${head} (${why}); record an authorised reconciliation (sha, reason, approver) or reclassify it with evidence`);
  };
  for (const e of reg.frozen ?? []) watch(`${e.name} (FROZEN_RELEASE)`, e.tip, 'frozen release tip reintroduced');
  for (const e of reg.production ?? []) watch(`${e.name} (PRODUCTION_MAINTENANCE)`, e.tip, 'production line tip reintroduced');
  for (const e of reg.unreconciled ?? []) {
    if (!e.verdict || !e.nextStep) problems.push(`${e.name} (UNRECONCILED): needs verdict and nextStep`);
    watch(`${e.name} (UNRECONCILED)`, e.tip, 'content not reconciled against requirements');
  }
  for (const g of reg.obsolete ?? []) {
    const id = `${g.class}${g.successor ? ' -> ' + g.successor.slice(0, 8) : ''}`;
    if (!CLASSES.includes(g.class) || ['ACTIVE_MAINTAINED', 'FROZEN_RELEASE', 'PRODUCTION_MAINTENANCE', 'UNRECONCILED'].includes(g.class)) { problems.push(`obsolete group ${id}: class not allowed here`); continue; }
    if (!Array.isArray(g.tips) || !g.tips.length || (g.names && g.names.length !== g.tips.length)) { problems.push(`obsolete group ${id}: tips[] missing or names[] misaligned`); continue; }
    const nameOf = (i) => g.names?.[i] ?? g.tips[i].slice(0, 8);
    if (g.class !== 'INTEGRATED_AND_SUPERSEDED') {
      if (g.class === 'EXPERIMENTAL_OR_ABANDONED' && !g.evidence) problems.push(`obsolete group ${id}: EXPERIMENTAL_OR_ABANDONED requires stated evidence`);
      g.tips.forEach((t, i) => watch(`${nameOf(i)} (${g.class})`, t, 'obsolete tip reintroduced'));
      continue;
    }
    if (!SHA.test(g.successor ?? '') || !['ancestor', 'cherry-pick', 'patch-equivalent'].includes(g.via)) { problems.push(`obsolete group ${id}: needs a 40-hex successor and via ancestor|cherry-pick|patch-equivalent`); continue; }
    const succHave = has(cwd, g.successor);
    if (!succHave) unverifiable.push(`${id}: successor object not present locally`);
    const succSet = succHave && g.via === 'ancestor' ? reach(cwd, g.successor) : null;
    if (g.via === 'cherry-pick') {
      if (!Array.isArray(g.commits) || !g.commits.length || !g.commits.every((c) => SHA.test(c))) problems.push(`obsolete group ${id}: cherry-pick needs commits[] of 40-hex SHAs`);
      else for (const c of g.commits) if (!git(cwd, 'log', headSha, '--format=%H', '-F', `--grep=cherry picked from commit ${c}`, '-n', '1').stdout.trim()) problems.push(`obsolete group ${id}: no commit in ${head} carries "(cherry picked from commit ${c.slice(0, 8)})"`);
    }
    g.tips.forEach((t, i) => {
      checked++;
      if (!SHA.test(t)) { problems.push(`${nameOf(i)}: tip is not a 40-hex SHA`); return; }
      if (succSet && !succSet.has(t)) { if (has(cwd, t)) problems.push(`${nameOf(i)}: tip ${t.slice(0, 8)} is NOT an ancestor of its recorded successor ${g.successor.slice(0, 8)} (superseded without integration evidence)`); else unverifiable.push(`${nameOf(i)}: tip object not present locally`); }
      if (inHead.has(t) && succHave && !inHead.has(g.successor) && !authorisedHit(t)) problems.push(`${nameOf(i)}: superseded tip ${t.slice(0, 8)} is contained in ${head} but its successor ${g.successor.slice(0, 8)} is not (stage merged without its successor)`);
    });
  }
  return { problems, unverifiable, checked };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const val = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const reg = JSON.parse(fs.readFileSync(val('--registry', path.join(here, 'branch_registry.json')), 'utf8'));
  if (args.includes('--classify')) { console.log(classify(reg, val('--classify'))); process.exit(0); }
  const strict = args.includes('--strict');
  const r = checkRegistry(reg, { cwd: path.resolve(here, '..', '..'), head: val('--head', 'HEAD') });
  for (const u of r.unverifiable) console.log(`UNVERIFIABLE ${u}`);
  for (const p of r.problems) console.log(`FAIL ${p}`);
  const bad = r.problems.length > 0 || (strict && r.unverifiable.length > 0);
  console.log(`branch registry: ${r.checked} tips, ${r.problems.length} problems, ${r.unverifiable.length} unverifiable${strict ? ' (strict)' : ''}: ${bad ? 'FAIL' : 'PASS'}`);
  process.exit(bad ? 1 : 0);
}
