import { describe, test, expect } from 'vitest';
import { spawnSync } from 'child_process';
import { join } from 'path';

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
});
