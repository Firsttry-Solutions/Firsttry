/** Citation hygiene (r64 Q10) for the enterprise documents: every backticked repository path (tools/, scripts/, src/, tests/, docs/, manifest.yml) cited in docs/enterprise/*.md exists. */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = join(__dirname, '../../../..');
const DIR = join(ROOT, 'docs/enterprise');
const PATH = /^(?:tools|scripts|src|tests|docs|manifest\.yml|package\.json)(?:\/[A-Za-z0-9._\-\/]+)?$/;
describe('enterprise documents cite files that exist', () => {
  it('every cited path exists (globs and generated outputs are not paths and are skipped)', () => {
    const missing: string[] = [];
    for (const f of readdirSync(DIR).filter((n) => n.endsWith('.md'))) {
      for (const m of readFileSync(join(DIR, f), 'utf8').matchAll(/`([^`\s]+)`/g)) {
        const p = m[1].replace(/[.,;:]+$/, '');
        if (!PATH.test(p) || p.includes('*') || p.startsWith('src/build/')) continue;   // src/build is generated and git-ignored
        if (!existsSync(resolve(ROOT, p))) missing.push(`${f}: ${p}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
