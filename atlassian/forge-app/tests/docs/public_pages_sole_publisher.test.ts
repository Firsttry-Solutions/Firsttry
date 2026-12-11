/**
 * public_pages_sole_publisher.test.ts
 *
 * deploy-pages.yml is the ONLY workflow allowed to publish to GitHub Pages. Any other active workflow
 * (or composite action) that references the Pages deploy action, the Pages artifact upload action or
 * the pages: write permission fails this test. Files with a .disabled suffix are not active.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const WORKFLOWS = path.join(REPO_ROOT, '.github/workflows');
const SOLE = 'deploy-pages.yml';

const FORBIDDEN: Array<[string, RegExp]> = [
  ['deploy action', /actions\/deploy-pages/i],
  ['pages artifact upload action', /upload-pages-artifact/i],
  ['pages: write permission', /\bpages\s*:\s*write\b/i],
];

export function publishingReferences(text: string): string[] {
  return FORBIDDEN.filter(([, re]) => re.test(text)).map(([name]) => name);
}

function activeFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...activeFiles(abs));
    else if (/\.ya?ml$/i.test(e.name)) out.push(abs);
  }
  return out;
}

describe('Pages publication: deploy-pages.yml is the sole publisher', () => {
  const files = [...activeFiles(WORKFLOWS), ...activeFiles(path.join(REPO_ROOT, '.github/actions'))];

  it('finds the sole publisher and it does publish', () => {
    const sole = path.join(WORKFLOWS, SOLE);
    expect(fs.existsSync(sole)).toBe(true);
    expect(publishingReferences(fs.readFileSync(sole, 'utf8')).length).toBeGreaterThan(0);
  });

  it('no other active workflow or action references Pages publication', () => {
    const offenders = files
      .filter((f) => path.relative(WORKFLOWS, f) !== SOLE)
      .map((f) => ({ f: path.relative(REPO_ROOT, f), refs: publishingReferences(fs.readFileSync(f, 'utf8')) }))
      .filter((x) => x.refs.length > 0);
    expect(offenders).toEqual([]);
  });

  it('negative control: the detector flags each forbidden reference', () => {
    expect(publishingReferences('uses: actions/deploy-pages@v4')).toEqual(['deploy action']);
    expect(publishingReferences('uses: actions/upload-pages-artifact@v3')).toEqual(['pages artifact upload action']);
    expect(publishingReferences('permissions:\n  pages: write\n')).toEqual(['pages: write permission']);
    expect(publishingReferences('permissions:\n  pages: read\n  contents: read\n')).toEqual([]);
  });

  it('negative control: a planted workflow would be reported', () => {
    const planted = 'name: x\npermissions:\n  pages: write\njobs:\n  d:\n    steps:\n      - uses: actions/deploy-pages@v4\n';
    expect(publishingReferences(planted).length).toBe(2);
  });
});
