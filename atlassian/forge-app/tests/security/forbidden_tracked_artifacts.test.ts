import { describe, test, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { join } from 'path';
import { readFileSync } from 'fs';

// Guard (r77 security cleanup): artifacts that once held credentials/PII must never be tracked again.
describe('forbidden tracked artifacts guard', () => {
  const root = join(process.cwd(), '../..');
  const script = join(root, 'tools/security/forbidden_tracked_paths.sh');

  test('no forbidden credential/PII artifact paths are tracked', () => {
    const r = spawnSync('bash', [script], { cwd: root, encoding: 'utf8' });
    expect(r.stdout).toContain('forbidden_tracked_paths: OK');
    expect(r.status).toBe(0);
  });

  test('guard detects a re-added forbidden path', () => {
    const r = spawnSync('bash', ['-c', `
      set -e; d=$(mktemp -d); cd "$d"; git init -q; mkdir -p .playwright-smoke-artifacts
      echo x > .playwright-smoke-artifacts/a.bin; git add -f .; bash "${script}"`], { encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('FORBIDDEN_TRACKED_PATHS');
  });

  test('guard also catches a path that was committed (HEAD tree) even when the commit hook was bypassed, for every forbidden name pattern', () => {
    for (const p of ['audit_artifacts/rg_secrets_copy.txt', 'x/smoke_trace_1.zip', 'docs/S3_INTEGRATION_GUIDE.md']) {
      const r = spawnSync('bash', ['-c', `
        set -e; d=$(mktemp -d); cd "$d"; git init -q; mkdir -p "$(dirname '${p}')"; : > '${p}'
        git add -f .; git -c user.name=t -c user.email=t@x commit -q --no-verify -m scratch; git rm -q --cached -r . ; bash "${script}"`], { encoding: 'utf8' });
      expect(r.status, p).toBe(1); expect(r.stdout).toContain(p);
    }
  });

  test('CI Core runs the guard as a blocking step (no continue-on-error)', () => {
    const wf = readFileSync(join(root, '.github/workflows/ci-core.yml'), 'utf8');
    const i = wf.indexOf('tools/security/forbidden_tracked_paths.sh');
    expect(i).toBeGreaterThan(-1);
    const step = wf.slice(wf.lastIndexOf('- name:', i), wf.indexOf('\n      - ', i));
    expect(step).not.toMatch(/continue-on-error|\|\|\s*true/);
  });
});
