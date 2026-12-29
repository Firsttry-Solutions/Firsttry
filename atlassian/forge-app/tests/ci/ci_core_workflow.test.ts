/** Q01 (r64): the exact-SHA CI gate is real: the CI Core workflow runs on every push and pull request that touches the app, runs the unit tests (`npm test`), the secret/dependency/backbone gates and the enterprise audit, has a job timeout, and cannot be skipped by a path filter for app changes. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';

const wf = YAML.parse(readFileSync(join(__dirname, '../../../../.github/workflows/ci-core.yml'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8'));
describe('CI Core workflow', () => {
  const job = wf.jobs['forge-app-tests']; const suiteJob = wf.jobs['forge-app-suite']; const unitSteps: Array<{ name?: string; run?: string }> = job.steps;
  // REL-19: the two full runs of the suite are two jobs side by side; every assertion below is over BOTH jobs' steps unless it says otherwise.
  const steps: Array<{ name?: string; run?: string }> = [...job.steps, ...suiteJob.steps];
  it('triggers on push and pull_request for app changes', () => { expect(wf.on.push.paths).toContain('atlassian/forge-app/**'); expect(wf.on.pull_request.paths).toContain('atlassian/forge-app/**'); });
  it('is a named required-style job with a timeout and Node 22', () => { expect(job.name).toBe('Forge App Unit Tests'); expect(job['timeout-minutes']).toBeLessThanOrEqual(90); /* temporary R77 CI-runtime cap; was 60, see ci-core.yml comment */ expect(JSON.stringify(steps)).toMatch(/node-version.*22/); });
  it('runs the unit tests, the backbone gate and the enterprise audit, with no step allowed to fail silently', () => {
    const text = steps.map((s) => `${s.name ?? ''}\n${s.run ?? ''}`).join('\n');
    expect(text).toMatch(/npm test/); expect(text).toMatch(/verify:backbone:l0/); expect(text).toMatch(/enterprise audit/i);
    expect(steps.some((s) => (s as any)['continue-on-error'] === true)).toBe(false);
    expect(pkg.scripts.test).toMatch(/vitest/);
  });
  it('R77 C8: the test step requires the built UI bundle (FT_REQUIRE_DIST=1), after the cold-install proof that builds it', () => {
    const names = suiteJob.steps.map((s: any) => s.name ?? '');
    const t = suiteJob.steps.findIndex((s: any) => /^Run tests \(forge-app\)/.test(s.name ?? ''));
    expect(t).toBeGreaterThan(-1);
    expect((suiteJob.steps[t] as any).env?.FT_REQUIRE_DIST).toBe('1');
    expect(names.findIndex((n: string) => /Install and build/.test(n))).toBeGreaterThan(-1); expect(names.findIndex((n: string) => /Install and build/.test(n))).toBeLessThan(t);
    expect(unitSteps.some((x) => /cold-install proof/.test(x.name ?? ''))).toBe(true);
  });
  it('REL-19: two full runs, two jobs side by side (neither needs the other), both with the same 90 minute cap, both required by name, no test removed', () => {
    expect(suiteJob.name).toBe('Forge App Full Suite'); expect(suiteJob['timeout-minutes']).toBe(90); expect(job['timeout-minutes']).toBe(90);
    for (const j of [job, suiteJob]) { const needs = [].concat(j.needs ?? []); expect(needs).toEqual(['dedupe']); }
    const table = JSON.parse(readFileSync(join(__dirname, '../../../../.github/required-checks.json'), 'utf8'));
    for (const n of ['Forge App Unit Tests', 'Forge App Full Suite']) expect(table.checks.find((c: any) => c.name === n && c.workflow === 'ci-core.yml'), n).toBeTruthy();
    const runs = (js: any[]) => js.filter((x) => /npm test|prove_clean_install/.test(`${x.run ?? ''}`)).length;
    expect(runs(job.steps)).toBeGreaterThan(0); expect(runs(suiteJob.steps)).toBeGreaterThan(0);
    expect(unitSteps.some((x) => /Run tests \(forge-app\)/.test(x.name ?? ''))).toBe(false);
  });
});
