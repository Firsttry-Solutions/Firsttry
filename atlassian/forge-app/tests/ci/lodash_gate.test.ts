import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const SCRIPT = path.resolve(__dirname, '../../tools/verify_no_vuln_lodash_versions.sh');
const lock = (versions: string[]) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-lodash-'));
  const packages: Record<string, unknown> = { '': { name: 'x' } };
  versions.forEach((v, i) => {
    packages[i === 0 ? 'node_modules/lodash' : `node_modules/a${i}/node_modules/lodash`] = {
      version: v,
      resolved: `https://registry.npmjs.org/lodash/-/lodash-${v}.tgz`,
    };
  });
  const f = path.join(d, 'package-lock.json');
  fs.writeFileSync(f, JSON.stringify({ lockfileVersion: 3, packages }));
  return f;
};
const run = (f: string) =>
  spawnSync('bash', [SCRIPT], { encoding: 'utf8', env: { ...process.env, FT_LOCKFILE_PATH: f } });

describe('lodash version gate (patched baseline 4.18.1)', () => {
  it('fails for 4.17.23, which is in the advisory range (the old pinned value)', () => {
    const r = run(lock(['4.17.23']));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('lockfile contains lodash below 4.18.1: 4.17.23');
  });
  it('fails when any nested copy is below the baseline', () => {
    const r = run(lock(['4.18.1', '4.17.21']));
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('4.17.21');
  });
  it('fails when the lockfile has no lodash at all', () => {
    expect(run(lock([])).status).toBe(1);
  });
  it('passes the lockfile scan for 4.18.1', () => {
    expect(run(lock(['4.18.1'])).stdout).toContain('lockfile scan verified');
  });
});
