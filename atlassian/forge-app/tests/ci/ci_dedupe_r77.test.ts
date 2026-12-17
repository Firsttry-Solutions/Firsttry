/** R77 CI cost control: .github/scripts/ci_dedupe.sh skips ONLY an identical-SHA push re-validation after an earlier successful push run of the same workflow; fail-open everywhere else. Stubbed `gh`; no network. */
import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import YAML from 'yaml';

const ROOT = join(__dirname, '../../../..'); const SCRIPT = join(ROOT, '.github/scripts/ci_dedupe.sh');
function run(env: Record<string, string>, gh: string) {
  const d = mkdtempSync(join(tmpdir(), 'ft-dedupe-')); writeFileSync(join(d, 'gh'), `#!/usr/bin/env bash\n${gh}\n`); chmodSync(join(d, 'gh'), 0o755); const out = join(d, 'out'); writeFileSync(out, '');
  const r = spawnSync('bash', [SCRIPT, env.WF ?? 'ci-core.yml'], { env: { PATH: `${d}:${process.env.PATH}`, GITHUB_OUTPUT: out, GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'a'.repeat(40), GITHUB_RUN_ID: '9', GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'dev/x', ...env }, encoding: 'utf8' });
  return { rc: r.status, skip: /skip=(\w+)/.exec(readFileSync(out, 'utf8'))?.[1], log: r.stdout };
}
const found = (n: number) => `echo ${n}`;
describe('ci_dedupe.sh', () => {
  it('skips a push when the same workflow already succeeded on a push for this exact SHA', () => { expect(run({}, found(1))).toMatchObject({ rc: 0, skip: 'true' }); });
  it('runs when no earlier success exists', () => { expect(run({}, found(0)).skip).toBe('false'); });
  it('NEVER skips pull_request (merge-result validation), main, develop or release-candidate refs', () => {
    expect(run({ GITHUB_EVENT_NAME: 'pull_request' }, found(1)).skip).toBe('false');
    for (const ref of ['main', 'develop', 'release/candidate-9', 'prep/candidate-1']) expect(run({ GITHUB_REF_NAME: ref }, found(1)).skip, ref).toBe('false');
    expect(run({ GITHUB_EVENT_NAME: 'workflow_dispatch' }, found(1)).skip).toBe('false');
  });
  it('fails open on API error, unreadable answer or missing context', () => {
    expect(run({}, 'exit 1').skip).toBe('false'); expect(run({}, 'echo oops').skip).toBe('false'); expect(run({ GITHUB_SHA: '' }, found(1)).skip).toBe('false');
  });
  it('queries exactly this workflow, this SHA, event push, status success', () => {
    const d = mkdtempSync(join(tmpdir(), 'ft-dedupe-q-')); const log = join(d, 'args'); const r = run({}, `echo "$@" > ${log}; echo 0`.replace(log, '/dev/null')); expect(r.skip).toBe('false');
    const d2 = mkdtempSync(join(tmpdir(), 'ft-dedupe-q2-')); writeFileSync(join(d2, 'gh'), `#!/usr/bin/env bash\necho "$@" > ${log}\necho 0\n`); chmodSync(join(d2, 'gh'), 0o755);
    spawnSync('bash', [SCRIPT, 'ci-core.yml'], { env: { PATH: `${d2}:${process.env.PATH}`, GITHUB_OUTPUT: join(d2, 'o'), GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'b'.repeat(40), GITHUB_RUN_ID: '9', GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'dev/x' }, encoding: 'utf8' });
    const a = readFileSync(log, 'utf8'); expect(a).toContain('actions/workflows/ci-core.yml/runs'); expect(a).toContain(`head_sha=${'b'.repeat(40)}`); expect(a).toContain('event=push'); expect(a).toContain('status=success'); expect(a).toContain('"9"');
  });
  it('workflows wire it as a cheap first job; the expensive job needs it, is skipped only on skip=true, and still runs if the check itself fails', () => {
    for (const [f, job] of [['ci-core.yml', 'forge-app-tests'], ['reviewer_demo_guard.yml', 'reviewer-demo-guard']] as const) {
      const wf = YAML.parse(readFileSync(join(ROOT, '.github/workflows', f), 'utf8')); const d = wf.jobs.dedupe;
      expect(d['timeout-minutes']).toBeLessThanOrEqual(5); expect(d.permissions).toEqual({ contents: 'read', actions: 'read' });
      expect(wf.jobs[job].needs).toBe('dedupe'); expect(wf.jobs[job].if).toMatch(/!cancelled\(\)/); expect(wf.jobs[job].if).toMatch(/skip != 'true'/);
      expect(wf.on.pull_request).toBeDefined();   // PR validation is untouched
    }
  });
});
