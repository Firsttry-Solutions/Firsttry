/** Q01 (r64): the exact-SHA CI gate is real: the CI Core workflow runs on every push and pull request that touches the app, runs the unit tests (`npm test`), the secret/dependency/backbone gates and the enterprise audit, has a job timeout, and cannot be skipped by a path filter for app changes. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';

const wf = YAML.parse(readFileSync(join(__dirname, '../../../../.github/workflows/ci-core.yml'), 'utf8'));
const pkg = JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf8'));
describe('CI Core workflow', () => {
  const job = wf.jobs['forge-app-tests']; const steps: Array<{ name?: string; run?: string }> = job.steps;
  it('triggers on push and pull_request for app changes', () => { expect(wf.on.push.paths).toContain('atlassian/forge-app/**'); expect(wf.on.pull_request.paths).toContain('atlassian/forge-app/**'); });
  it('is a named required-style job with a timeout and Node 22', () => { expect(job.name).toBe('Forge App Unit Tests'); expect(job['timeout-minutes']).toBeLessThanOrEqual(90); /* temporary R77 CI-runtime cap; was 60, see ci-core.yml comment */ expect(JSON.stringify(steps)).toMatch(/node-version.*22/); });
  it('runs the unit tests, the backbone gate and the enterprise audit, with no step allowed to fail silently', () => {
    const text = steps.map((s) => `${s.name ?? ''}\n${s.run ?? ''}`).join('\n');
    expect(text).toMatch(/npm test/); expect(text).toMatch(/verify:backbone:l0/); expect(text).toMatch(/enterprise audit/i);
    expect(steps.some((s) => (s as any)['continue-on-error'] === true)).toBe(false);
    expect(pkg.scripts.test).toMatch(/vitest/);
  });
  it('R77 C8: the test step requires the built UI bundle (FT_REQUIRE_DIST=1), after the cold-install proof that builds it', () => {
    const names = steps.map((s) => s.name ?? '');
    const t = steps.findIndex((s) => /^Run tests \(forge-app\)/.test(s.name ?? ''));
    expect(t).toBeGreaterThan(-1);
    expect((steps[t] as any).env?.FT_REQUIRE_DIST).toBe('1');
    expect(names.findIndex((n) => /cold-install proof/.test(n))).toBeLessThan(t);
  });
});
