/**
 * The staging fixture seeder (branch fixture/staging-seeder) must never be part of the commercial release artifact. This test fails if any
 * fixture identifier appears in the source, the manifest-reachable code, the UI source or (when built) the UI bundle of THIS commit.
 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { distUnavailable } from '../support/distGate.mts';

const ROOT = path.resolve(__dirname, '../..');
const NEEDLES = [/ft_seedFixture/i, /seedFixture/i, /ft-seed-fixture/i, /STAGING FIXTURE/i, /synthetic collections/i];
const walk = (d: string, out: string[] = []) => {
  for (const n of fs.readdirSync(d)) {
    if (n === 'node_modules' || n === '__tests__') continue;
    const p = path.join(d, n); const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out); else if (/\.(ts|js|mjs|json|yml|html|css|map)$/.test(n)) out.push(p);
  }
  return out;
};
describe('release artifact contains no fixture code', () => {
  it('no source, manifest or UI source file mentions the fixture seeder', () => {
    const files = [...walk(path.join(ROOT, 'src')).filter((f) => !f.includes(`${path.sep}dist${path.sep}`)), path.join(ROOT, 'manifest.yml')];
    const hits = files.filter((f) => NEEDLES.some((n) => n.test(fs.readFileSync(f, 'utf8'))));
    expect(hits.map((h) => path.relative(ROOT, h))).toEqual([]);
  });
  it('the built UI bundle, when present, contains no fixture identifier', (ctx) => {
    const dist = path.join(ROOT, 'src/gadget-ui/dist');
    if (!fs.existsSync(dist) || !walk(dist).some((f) => /\.(js|mjs)$/.test(f))) distUnavailable(ctx, 'UI bundle not built');
    const hits = walk(dist).filter((f) => NEEDLES.some((n) => n.test(fs.readFileSync(f, 'utf8'))));
    expect(hits.map((h) => path.relative(ROOT, h))).toEqual([]);
  });
});
