// Gate for the exact-candidate integration job. usage: node candidate_gate.mjs <evidence.json> <expected commit> <candidate dir> [--historical-allowed]
// Red unless the 31 tests ran against EXACTLY the commit under test: the evidence names that commit (not the historical 89d1026a), its tree and manifest hash re-derived from the
// candidate directory, a clean tree before and after, an unchanged build digest, and proof that an approval written for another commit is refused.
import { readFileSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { HISTORICAL_CANDIDATE } from './candidate_under_test.mjs';

const H64 = /^[0-9a-f]{64}$/, H40 = /^[0-9a-f]{40}$/;
export function evaluateCandidateEvidence(ev, expectedCommit, { candDir, git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim(), readFile = (p) => readFileSync(p), allowHistorical = false } = {}) {
  const why = [];
  if (!ev || typeof ev !== 'object') return ['evidence missing or not an object'];
  if (!H40.test(expectedCommit || '')) why.push('expected commit is not a full 40-hex commit');
  if (!allowHistorical && expectedCommit === HISTORICAL_CANDIDATE) why.push('the exact-candidate job was given the historical candidate 89d1026a');
  for (const phase of ['start', 'end']) {
    const p = ev[phase];
    if (!p) { why.push(`evidence ${phase} missing`); continue; }
    if (p.commit !== expectedCommit) why.push(`${phase}: candidate commit ${p.commit} is not the commit under test ${expectedCommit}`);
    if (!allowHistorical && p.commit === HISTORICAL_CANDIDATE) why.push(`${phase}: evidence names the historical candidate`);
    for (const k of ['tree', 'applicationSha']) if (k === 'tree' ? !H40.test(p.tree || '') : false) why.push(`${phase}: tree missing`);
    for (const k of ['manifestSha256', 'buildDigest', 'assetsSha256', 'bindingDigest']) if (!H64.test(p[k] || '')) why.push(`${phase}: ${k} missing or malformed`);
    if (p.dirty !== false) why.push(`${phase}: candidate working tree not proven clean`);
  }
  if (ev.start && ev.end) for (const k of ['commit', 'tree', 'manifestSha256', 'buildDigest', 'assetsSha256', 'bindingDigest']) if (ev.start[k] !== ev.end[k]) why.push(`${k} changed during the run (${ev.start[k]} -> ${ev.end[k]})`);
  if (ev.otherCommitApprovalRefused !== true) why.push('no proof that an approval for another commit is refused');
  if (ev.candidateShaEnv !== expectedCommit) why.push('the tests were not parameterised with the commit under test');
  if (candDir) {
    try {
      if (git(candDir, 'rev-parse', 'HEAD') !== expectedCommit) why.push('candidate directory HEAD is not the commit under test');
      if (ev.start?.tree && git(candDir, 'rev-parse', 'HEAD^{tree}') !== ev.start.tree) why.push('evidence tree differs from the candidate directory tree');
      if (ev.start?.manifestSha256 && createHash('sha256').update(readFile(join(candDir, 'atlassian/forge-app/manifest.yml'))).digest('hex') !== ev.start.manifestSha256) why.push('evidence manifest hash differs from the candidate manifest');
    } catch (e) { why.push('cannot re-derive candidate identity: ' + e.message); }
  }
  return why;
}
if (import.meta.url === 'file://' + process.argv[1]) {
  const [file, commit, dir] = process.argv.slice(2);
  if (!file || !existsSync(file)) { console.error('candidate_gate=FAIL evidence file missing'); process.exit(1); }
  let ev; try { ev = JSON.parse(readFileSync(file, 'utf8')); } catch { console.error('candidate_gate=FAIL evidence not JSON'); process.exit(1); }
  // Without the candidate directory the commit, tree and manifest cannot be re-derived: that is a failure, never a pass.
  if (!dir || !existsSync(dir) || !statSync(dir).isDirectory()) { console.error('candidate_gate=FAIL candidate directory missing or not a directory (third argument): commit, tree and manifest cannot be re-derived'); process.exit(1); }
  const why = evaluateCandidateEvidence(ev, commit, { candDir: dir });
  if (why.length) { console.error('candidate_gate=FAIL\n' + why.join('\n')); process.exit(1); }
  console.log(`candidate_gate=PASS commit=${ev.start.commit} tree=${ev.start.tree} manifest=${ev.start.manifestSha256} buildDigest=${ev.start.buildDigest}`);
}
