/**
 * R77 scanner coverage: the Phase 10 shell gate scans 8 directories (export, exports, evidence, governance, resolvers, backbone, milestone1, access-review). This test applies the SAME
 * syntax-tree scanner (catch_scan.mjs, rules unchanged) to ALL shipped source (src/** except the browser bundle src/gadget-ui and test files) and ratchets:
 *   - the 8 gated directories must have ZERO findings;
 *   - every other file's findings must equal the committed baseline (tools/audit/v3_1/allowlists/silent_failure_baseline_r77.json): a NEW finding, or a finding in a new file, FAILS;
 *     a removed finding also fails until the baseline is regenerated (UPDATE_SILENT_BASELINE=1), so the baseline can only shrink.
 * Baseline entries are REVIEWED_R77 (docs/enterprise/SILENT_FAILURE_TRIAGE_R77.json classifies every finding as CONFIRMED_DEFECT / INTENTIONAL_DOCUMENTED / FALSE_POSITIVE with evidence), not exemptions: each carries `reachable` (statically reachable from a manifest function handler). Excluded from scanning, with reasons:
 *   src/gadget-ui (browser bundle: no server-side failure semantics; has its own UI gates), *.test.ts / __tests__ (not shipped), node_modules.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
// @ts-expect-error plain ESM tool
import { scanSource } from '../../tools/audit/v3_1/lib/catch_scan.mjs';

const APP = path.join(__dirname, '..', '..'); const SRC = path.join(APP, 'src');
const BASELINE = path.join(APP, 'tools/audit/v3_1/allowlists/silent_failure_baseline_r77.json');
const GATED = ['export', 'exports', 'evidence', 'governance', 'resolvers', 'backbone', 'milestone1', 'access-review'].map((d) => `src/${d}/`);
const walk = (d: string, o: string[] = []): string[] => { for (const n of fs.readdirSync(d)) { if (['gadget-ui', '__tests__', 'node_modules'].includes(n)) continue; const p = path.join(d, n); if (fs.statSync(p).isDirectory()) walk(p, o); else if (/\.(ts|mts)$/.test(n) && !/\.test\./.test(n)) o.push(p); } return o; };
function reachable(): Set<string> {
  const man: any = YAML.parse(fs.readFileSync(path.join(APP, 'manifest.yml'), 'utf8')); const roots: string[] = [];
  const c = (o: any): void => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (k === 'handler' && typeof v === 'string') roots.push(path.resolve(SRC, v.split('.')[0] + '.ts')); else c(v); } }; c(man);
  const res = (from: string, sp: string): string | null => { const b = path.resolve(path.dirname(from), sp); for (const x of [b + '.ts', b + '.mts', path.join(b, 'index.ts')]) if (fs.existsSync(x) && fs.statSync(x).isFile()) return x; return null; };
  const seen = new Set<string>(); const q = roots.filter((r) => fs.existsSync(r));
  while (q.length) { const f = q.pop()!; if (seen.has(f)) continue; seen.add(f); for (const m of fs.readFileSync(f, 'utf8').matchAll(/(?:from|import\()\s*['"](\.[^'"]+)['"]/g)) { const r = res(f, m[1].replace(/\.m?js$/, '')); if (r && !seen.has(r)) q.push(r); } }
  return seen;
}
type Entry = { reachable: boolean; findings: Record<string, number> };
function current(): Record<string, Entry> {
  const r = reachable(); const out: Record<string, Entry> = {};
  for (const f of walk(SRC)) {
    const rel = path.relative(APP, f); const hits: Array<{ pattern?: string; cls?: string }> = scanSource(rel, fs.readFileSync(f, 'utf8'));
    if (hits.length === 0) continue; const findings: Record<string, number> = {};
    for (const h of hits as any[]) { const k = String(h[2] ?? 'unknown'); findings[k] = (findings[k] ?? 0) + 1; }
    out[rel] = { reachable: r.has(f), findings };
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

describe('R77 silent-failure scanner: full shipped scope', () => {
  const cur = current();
  it('scope: scans every shipped source file outside the browser bundle (file count is large, not a sample)', () => { expect(walk(SRC).length).toBeGreaterThan(500); });
  it('the eight directories gated by the Phase 10 shell step have no findings', () => {
    expect(Object.keys(cur).filter((f) => GATED.some((g) => f.startsWith(g)))).toEqual([]);
  });
  it('every finding outside them equals the committed baseline (no new silent catch anywhere in shipped code)', () => {
    if (process.env.UPDATE_SILENT_BASELINE === '1') fs.writeFileSync(BASELINE, JSON.stringify({ schema: 'ft.silent-failure-baseline.v1', status: 'REVIEWED_R77', files: cur }, null, 1) + '\n');
    const base = JSON.parse(fs.readFileSync(BASELINE, 'utf8')); expect(base.status).toBe('REVIEWED_R77');
    expect(cur).toEqual(base.files);
  });
  it('the triage register classifies every remaining baseline finding (file + scanner class counts match), with evidence, and no baseline entry is unreviewed', () => {
    const tri = JSON.parse(fs.readFileSync(path.join(APP, 'docs/enterprise/SILENT_FAILURE_TRIAGE_R77.json'), 'utf8'));
    const CLASSES = ['CONFIRMED_DEFECT', 'INTENTIONAL_DOCUMENTED', 'FALSE_POSITIVE'];
    const want: Record<string, number> = {};
    for (const e of tri.entries) {
      expect(CLASSES).toContain(e.classification); expect(String(e.evidence).length).toBeGreaterThan(20);
      if (e.classification === 'CONFIRMED_DEFECT') expect(e.fixedBy !== undefined || e.status === 'OPEN_NOT_FIXED').toBe(true);
      if (e.removedFromBaseline === true) continue;
      const k = `${e.file}#${e.scannerClass}`; want[k] = (want[k] ?? 0) + 1;
    }
    const have: Record<string, number> = {};
    for (const [f, v] of Object.entries(cur)) for (const [c, n] of Object.entries(v.findings)) have[`${f}#${c}`] = n;
    expect(have).toEqual(want);
  });
  it('hostile control: the scanner still flags a synthetic swallowed failure in a path outside the gated directories', () => {
    expect(scanSource('src/infra/x.ts', 'async function f(){ try { await a(); } catch (e) { return null; } }').length).toBe(1);
    expect(scanSource('src/infra/x.ts', 'async function f(){ try { await a(); } catch (e) { throw e; } }').length).toBe(0);
  });
});
