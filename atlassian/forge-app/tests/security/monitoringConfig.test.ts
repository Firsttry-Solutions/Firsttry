/** Monitoring configuration pins: lockfile coverage is complete and deliberate, escalation is least-privilege, serialised (no duplicate issues under concurrent failures) and minimal for a PUBLIC repository. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { execSync, execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';

const ROOT = join(__dirname, '../../../..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const EXCLUDED = ['dashboard', 'vscode-extension', 'FirstTry---Audit-Evidence-for-Jira', 'FirstTry---Audit-Evidence-for-Jira/src/gadget-ui'];   // dormant or frozen historical copies, listed in dependabot.yml
describe('dependency monitoring coverage', () => {
  const yml = read('.github/dependabot.yml');
  const dirs = [...yml.matchAll(/package-ecosystem: (\w[\w-]*)\n\s+directory: "([^"]+)"/g)].map((m) => `${m[1]}:${m[2]}`);
  it('every tracked npm lockfile is either monitored or explicitly excluded; excluded ones are named in the file', () => {
    const locks = execSync('git ls-files "*package-lock.json"', { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean).map((f) => dirname(f).replace(/^\.$/, ''));
    for (const d of locks) { const want = `npm:/${d}`; expect(dirs.includes(want) || EXCLUDED.includes(d), d).toBe(true); }
    for (const d of EXCLUDED) expect(yml).toContain(d.split('/')[0]);
    expect(locks.filter((d) => dirs.includes(`npm:/${d}`)).length).toBeGreaterThanOrEqual(4);
  });
  it('the npm and docs-pip entries are security-only (no routine version-update pull requests) and nothing merges automatically', () => {
    for (const blk of yml.split('  - package-ecosystem: ').slice(1)) { if (/^npm|^pip\n\s+directory: "\/docs"/.test(blk)) expect(blk, blk.split('\n')[0]).toMatch(/open-pull-requests-limit: 0/); }
    expect(yml.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')).not.toMatch(/auto-?merge/i);   // comments may say there is none; no key enables it
  });
});
describe('failure escalation (public repository)', () => {
  const w = read('.github/workflows/security-failure-escalation.yml');
  it('least privilege, default-branch scheduled failures only, serialised without cancelling, minimal body', () => {
    expect(w).toMatch(/permissions:\n  contents: read\n  issues: write\n/); expect(w).not.toMatch(/pull-requests:\s*write|contents:\s*write|actions:\s*write/);
    expect(w).toMatch(/concurrency:\n  group: security-failure-escalation\n  cancel-in-progress: false/);
    expect(w).toMatch(/workflow_run\.conclusion == 'failure' && github\.event\.workflow_run\.event == 'schedule'/);
    expect(w).toMatch(/select\(\.title == \$t\)/);   // exact-title dedupe
    const body = /body="([^"]*)"/.exec(w)?.[1] ?? ''; expect(body).toMatch(/^Scheduled run failed at \$\{RUN_AT\} on \$\{HEAD_SHA:0:12\}: \$\{RUN_URL\}$/);
    expect(w).not.toMatch(/gh run view|--log/);   // never copies log text into a public issue
  });
});

describe('exact-title deduplication (the workflow jq filter run on fixtures)', () => {
  const w = read('.github/workflows/security-failure-escalation.yml');
  const filter = /jq -r --arg t "\$title" '([^']+)'/.exec(w)?.[1] ?? '';
  const pick = (title: string, issues: Array<{ number: number; title: string }>) => execFileSync('jq', ['-r', '--arg', 't', title, filter], { input: JSON.stringify(issues), encoding: 'utf8' }).trim();
  const T = 'Scheduled security workflow failing: Dependency Advisory Watch';
  it('finds the open issue with the identical title, ignores near-miss titles, and returns nothing when none exists (so exactly one issue is created per workflow)', () => {
    expect(filter.length).toBeGreaterThan(10);
    expect(pick(T, [{ number: 7, title: T + ' (copy)' }, { number: 9, title: T }, { number: 11, title: 'x' + T }])).toBe('9');
    expect(pick(T, [{ number: 7, title: 'Scheduled security workflow failing: Security Lite' }])).toBe('');
    expect(pick(T, [])).toBe('');
    expect(pick(T, [{ number: 3, title: T }, { number: 4, title: T }])).toBe('3');   // a pre-existing duplicate resolves to the first, never creates a third
  });
});
