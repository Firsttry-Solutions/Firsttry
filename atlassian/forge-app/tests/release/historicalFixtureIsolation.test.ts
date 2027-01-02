// The historical build-output fixture may be used by exactly one job (the historical regression job) and by nothing that gates an enterprise candidate or a production release.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const WF = '.github/workflows/forge-guarded-integration-selftests.yml';
const job = (t: string, name: string) => { const a = t.indexOf(`\n  ${name}:\n`); const m = /\n  [a-z][a-z-]*:\n/g; m.lastIndex = a + 3; const b = m.exec(t); return t.slice(a, b ? b.index : t.length); };
function problems(t: string): string[] {
  const why: string[] = []; const hist = job(t, 'integration'); const cand = job(t, 'integration-candidate');
  if (!/historical_fixture\.mjs" restore "\$RUNNER_TEMP\/cand"/.test(hist)) why.push('the historical job does not restore the fixture');
  if (/build:gadget|npm ci/.test(hist)) why.push('the historical job builds');
  if (/historical_fixture/.test(cand)) why.push('the candidate job uses the fixture');
  if (!/npm ci --no-audit --no-fund/.test(cand) || !/npm run build:gadget/.test(cand)) why.push('the candidate job no longer runs the complete build');
  if (/89d1026a69f7f82c545f55cb76c55cbfa4a20b01/.test(cand.replace(/\[\[ "\$CANDIDATE_SHA" != "89d1026a69f7f82c545f55cb76c55cbfa4a20b01" \]\][^\n]*/, ''))) why.push('the candidate job names the historical commit');
  return why;
}
function walk(dir: string, out: string[] = []): string[] { for (const n of readdirSync(dir)) { if (n === 'node_modules' || n === '.git') continue; const p = join(dir, n); const s = statSync(p); if (s.isDirectory()) walk(p, out); else out.push(p); } return out; }

describe('historical build-output fixture: reachable only from the historical regression job', () => {
  it('the real workflow is wired as reviewed', () => { expect(problems(read(WF))).toEqual([]); });
  it('a candidate job that restores the fixture, a historical job that builds, a candidate job without the complete build are all red', () => {
    const t = read(WF); const restore = 'node "$GITHUB_WORKSPACE/.github/forge-guarded/selftest/historical_fixture.mjs" restore "$RUNNER_TEMP/cand"';
    const cand = job(t, 'integration-candidate'); const hist = job(t, 'integration');
    expect(problems(t.replace(cand, cand.replace('          npm ci --no-audit --no-fund >/dev/null', '          ' + restore))).length).toBeGreaterThan(0);
    expect(problems(t.replace(hist, hist.replace(restore, 'npm ci\n          ' + restore))).length).toBeGreaterThan(0);
    expect(problems(t.replace(hist, hist.replace(restore, 'npm run build:gadget'))).length).toBeGreaterThan(0);
    expect(problems(t.replace(cand, cand.replace('          npm run build:gadget >/dev/null', '          true'))).length).toBeGreaterThan(0);
  });
  it('no other workflow, guard module, release tool or package script refers to the fixture; the candidate selftests do not import it', () => {
    const hits = walk(join(ROOT, '.github')).concat(walk(join(ROOT, 'atlassian/forge-app/tools')), [join(ROOT, 'atlassian/forge-app/package.json')])
      .filter((p) => /historical_fixture/.test(readFileSync(p, 'utf8'))).map((p) => p.slice(ROOT.length + 1)).sort();
    expect(hits).toEqual(['.github/forge-guarded/selftest/historical_fixture.mjs', '.github/forge-guarded/selftest/historical_fixture.selftest.mjs', '.github/workflows/forge-guarded-cli-compat.yml', WF].sort());
  });
  it('the fixture is not part of the code that deploy and install copy into their trusted checkout (the selftest directory is excluded from that copy)', () => {
    const d = read('.github/forge-guarded/selftest/deploy_job_paths.selftest.mjs'); expect(d).toMatch(/filter: \(s\) => !s\.includes\('\/selftest'\)/);
  });
});
