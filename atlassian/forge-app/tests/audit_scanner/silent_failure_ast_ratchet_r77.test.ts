/**
 * R77 silent-failure controls: RATCHET for the discarded-failure sites that the strengthened AST detector (silent_failure_ast.mjs) finds in shipped source outside the hard scope list.
 *  - scope files (allowlists/silent_failure_ast_scope.txt) must have ZERO findings (hard Phase 10 failure);
 *  - every other site must be in the committed baseline: a NEW site, or growth of a function's count, FAILS; a baseline site that no longer exists also fails until the baseline is
 *    regenerated (UPDATE_SILENT_AST_BASELINE=1 or `node tools/audit/v3_1/lib/silent_failure_ast_baseline.mjs --update`), so the baseline can only SHRINK;
 *  - every site carries a priority (P1..P4) and a consequence assessment, and docs/enterprise/DISCARDED_FAILURE_BACKLOG_R77.md lists them (a stale document fails).
 * The baseline is a ceiling, not an exemption. These sites are NOT blockers of the deletion correction; they are prioritised in the backlog document.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
// @ts-expect-error plain ESM tool
import { currentSites, loadBaseline, scopeFiles, APP, shippedFiles } from '../../tools/audit/v3_1/lib/silent_failure_ast_baseline.mjs';
// @ts-expect-error plain ESM tool
import { scanSilentFailures } from '../../tools/audit/v3_1/lib/silent_failure_ast.mjs';

const DOC = path.join(APP, 'docs/enterprise/DISCARDED_FAILURE_BACKLOG_R77.md');
type Site = { id: string; file: string; line: number; kind: string; why: string; fn: string };
type Meta = { why: string; priority: string | null; consequence: string | null; reachable?: boolean };

/** the ratchet decision, factored so the hostile controls below exercise the same code */
function judge(sites: Site[], baseline: Record<string, Meta>) {
  const cur = new Set(sites.map((s) => s.id));
  return { added: [...cur].filter((id) => !(id in baseline)).sort(), removed: Object.keys(baseline).filter((id) => !cur.has(id)).sort() };
}

describe('R77 discarded-failure ratchet (strengthened AST detector, shipped source outside the browser bundle)', () => {
  if (process.env.UPDATE_SILENT_AST_BASELINE === '1') throw new Error('regenerate with: node tools/audit/v3_1/lib/silent_failure_ast_baseline.mjs --update (then assess new sites and regenerate the backlog document)');
  const sites: Site[] = currentSites();
  const base = loadBaseline();
  it('scope: scans every shipped source file outside the browser bundle (not a sample)', () => { expect(shippedFiles().length).toBeGreaterThan(500); });
  it('the hard scope files have no discarded failure', () => {
    const scope: string[] = scopeFiles();
    expect(scope.length).toBeGreaterThanOrEqual(3);
    expect(sites.filter((s) => scope.includes(s.file)).map((s) => s.id)).toEqual([]);
    expect(Object.keys(base.sites).filter((id) => scope.includes(id.split('::')[0]))).toEqual([]);   // a scope file is never baselined
  });
  it('no NEW site and no growth: every current site is in the committed baseline', () => {
    const j = judge(sites, base.sites);
    expect(j.added, `new discarded-failure site(s): account for the failure (throw / failure-signalling return / state that is read / structured attempt() outcome that is checked) instead of adding to the baseline`).toEqual([]);
  });
  it('the baseline can only shrink: a fixed site must be removed from it (regenerate)', () => {
    const j = judge(sites, base.sites);
    expect(j.removed, 'site(s) fixed or moved: run `node tools/audit/v3_1/lib/silent_failure_ast_baseline.mjs --update` and regenerate the backlog document').toEqual([]);
    expect(base.total).toBe(Object.keys(base.sites).length);
    expect(sites.length).toBeLessThanOrEqual(base.total);
  });
  it('every site is assessed: a priority P1..P4 and a consequence text', () => {
    for (const [id, m] of Object.entries<Meta>(base.sites)) { expect(['P1', 'P2', 'P3', 'P4'], id).toContain(m.priority); expect((m.consequence ?? '').length, id).toBeGreaterThan(20); }
  });
  it('the backlog document is current: total, per-priority counts and every P1 site', () => {
    const doc = fs.readFileSync(DOC, 'utf8'); const metas = Object.entries<Meta>(base.sites);
    expect(doc).toContain(`Total sites: ${metas.length}`);
    for (const p of ['P1', 'P2', 'P3', 'P4']) expect(doc, p).toContain(`| ${p} |`);
    for (const [id, m] of metas) if (m.priority === 'P1') expect(doc, id).toContain(id.split('::')[0]);
    for (const [p] of [['P1'], ['P2'], ['P3'], ['P4']]) expect(doc).toContain(`(${metas.filter(([, m]) => m.priority === p).length}`);
  });
  it('hostile control: a synthetic NEW site and a synthetic extra occurrence in a baselined function are both rejected by the ratchet', () => {
    const fake: Site = { id: 'src/x.ts::f::CATCH_DISCARDS_FAILURE#1', file: 'src/x.ts', line: 1, kind: 'CATCH_DISCARDS_FAILURE', why: 'EMPTY_HANDLER', fn: 'f' };
    expect(judge([...sites, fake], base.sites).added).toEqual([fake.id]);
    const some = sites.find((s) => s.id.endsWith('#1'))!;
    const grown: Site = { ...some, id: some.id.replace(/#1$/, '#2') };
    if (!(grown.id in base.sites)) expect(judge([...sites, grown], base.sites).added).toEqual([grown.id]);
  });
  it('hostile control: the detector in this ratchet still flags a concealed discard (so an all-clear cannot come from a neutered detector)', () => {
    expect(scanSilentFailures('async function f(){ try { await a(); } catch { return { ok: true }; } }', 'src/x.ts').length).toBe(1);
    expect(scanSilentFailures('async function f(){ try { await a(); } catch (e) { throw e; } }', 'src/x.ts').length).toBe(0);
  });
  it('a file outside src is not scanned by the ratchet (tests and the browser bundle are excluded by design)', () => {
    expect(shippedFiles().some((f: string) => f.includes(`${path.sep}gadget-ui${path.sep}`) || /\.test\./.test(f))).toBe(false);
  });
});
