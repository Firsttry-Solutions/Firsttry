/**
 * Doc gate for docs/enterprise/TRACEABILITY_MATRIX_R76.md and traceability_matrix_r76.json (R76). Fails when: an original ID of the 139-row matrix, an epic E01-E16 or an
 * XP01-XP23 row is missing or duplicated; a row claims SHIPPED_REACHABLE without a non-empty entry point that resolves (checked here independently of the generator, by plain
 * text search of the registry modules, the gadget sources, manifest.yml and the pump step table); the JSON and the Markdown disagree; or a regeneration would change a file.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
type Entry = { spec: string; kind: string; resolved: boolean; reach: string; callers: string[]; gates: string[] };
type Row = { id: string; namespace: string; primaryEpic: string; epics: string[]; state: string; entryPoint: string; entries: Entry[]; localEvidence: string[]; ciEvidence: string; hostedEvidence: string; missingFiles: string[] };
const J = JSON.parse(read('docs/enterprise/traceability_matrix_r76.json')) as { asOfSha: string; states: string[]; summary: { byState: Record<string, number>; totalRows: number }; ci: { sha: string | null }; rows: Row[]; epics: { id: string }[] };
const MD = read('docs/enterprise/TRACEABILITY_MATRIX_R76.md');
const GROUPS: Record<string, number> = { F: 18, C: 14, D: 11, S: 13, G: 20, P: 12, M: 7, L: 18, X: 16, Q: 10 };
const ORIGINAL = Object.entries(GROUPS).flatMap(([g, n]) => Array.from({ length: n }, (_, i) => `${g}${String(i + 1).padStart(2, '0')}`));
const sources = (dir: string): string => { const out: string[] = []; const walk = (d: string): void => { for (const e of readdirSync(d)) { if (e === 'node_modules' || e === 'dist') continue; const p = join(d, e); if (statSync(p).isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(p) && !/\.test\./.test(p)) out.push(readFileSync(p, 'utf8')); } }; walk(join(ROOT, dir)); return out.join('\n'); };

describe('TRACEABILITY_MATRIX_R76', () => {
  it('keeps all 139 original IDs exactly once and never renames or drops one', () => {
    expect(ORIGINAL.length).toBe(139);
    const ids = J.rows.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ORIGINAL) expect(ids, id).toContain(id);
    expect(J.rows.filter((r) => ORIGINAL.includes(r.id)).length).toBe(139);
    for (let i = 1; i <= 23; i++) expect(ids).toContain(`XP${String(i).padStart(2, '0')}`);
    for (const r of J.rows.filter((x) => x.namespace === 'R76')) expect(r.id).toMatch(/^R76-\d\d$/);
    expect(J.rows.filter((x) => x.namespace === 'R76').length).toBeGreaterThanOrEqual(10);
  });
  it('contains epics E01-E16 in the JSON and as Markdown sections', () => {
    for (let i = 1; i <= 16; i++) { const e = `E${String(i).padStart(2, '0')}`; expect(J.epics.map((x) => x.id), e).toContain(e); expect(MD, e).toMatch(new RegExp(`^### ${e} `, 'm')); }
    for (const r of J.rows) expect(r.epics.length, r.id).toBeGreaterThan(0);
  });
  it('uses only the allowed states, with consistent summary counts', () => {
    const allowed = ['SHIPPED_REACHABLE', 'IMPLEMENTED_UNREACHABLE', 'DEFAULT_OFF', 'DESIGN_ONLY', 'PLANNED', 'NOT_STARTED', 'NOT_A_CUSTOMER_FEATURE'];
    expect(J.states).toEqual(allowed);
    const c: Record<string, number> = {}; for (const r of J.rows) { expect(allowed, r.id).toContain(r.state); c[r.state] = (c[r.state] ?? 0) + 1; }
    for (const s of allowed) expect(J.summary.byState[s], s).toBe(c[s] ?? 0);
    expect(J.summary.totalRows).toBe(J.rows.length);
  });
  it('no row is SHIPPED_REACHABLE without a non-empty entry point that resolves (checked independently of the generator)', () => {
    const modules = sources('src/resolvers/enterprise/modules') + sources('src/domain/enterprise/reporting');
    const gadget = join(ROOT, 'src/gadget-resolver.ts');
    const gadgetResolver = readFileSync(gadget, 'utf8');
    const manifest = read('manifest.yml'); const pump = read('src/infra/enterprise/pumpMaintenance.ts');
    let checked = 0;
    for (const r of J.rows.filter((x) => x.state === 'SHIPPED_REACHABLE')) {
      expect(r.entryPoint, r.id).not.toBe('none'); expect(r.entryPoint.length, r.id).toBeGreaterThan(4);
      const open = r.entries.filter((e) => e.resolved && ['UI', 'PUMP'].includes(e.reach) && e.gates.length === 0);
      expect(open.length, `${r.id} has an ungated resolved customer entry`).toBeGreaterThan(0);
      for (const e of open) {
        const name = e.spec.slice(2);
        if (e.kind === 'ENTERPRISE_RESOLVER_KEY') { expect(modules.includes(name), `${r.id}: ${name} registered in a module`).toBe(true); }
        else if (e.kind === 'SHIPPED_RESOLVER_KEY') { expect(gadgetResolver.includes(`resolver.define('${name}'`) || gadgetResolver.includes(`resolver.define("${name}"`), `${r.id}: ${name} defined`).toBe(true); }
        else if (e.kind === 'MANIFEST_MODULE') { expect(new RegExp(`- key:\\s*${name}\\b`).test(manifest), `${r.id}: manifest ${name}`).toBe(true); }
        else if (e.kind === 'PUMP_STEP') { expect(pump.includes(`'${name}'`), `${r.id}: pump step ${name}`).toBe(true); }
        else if (e.kind === 'GADGET_COMPONENT') { expect(existsSync(join(ROOT, `src/gadget-ui/src/components/${name}.ts`)), `${r.id}: component ${name}`).toBe(true); }
        else throw new Error(`${r.id}: entry kind ${e.kind} cannot make a row SHIPPED_REACHABLE`);
        if (e.kind === 'ENTERPRISE_RESOLVER_KEY' || e.kind === 'SHIPPED_RESOLVER_KEY') {
          expect(e.callers.length, `${r.id}: ${name} has a gadget caller`).toBeGreaterThan(0);
          for (const f of e.callers) expect(read(f).includes(name), `${r.id}: ${f} names ${name}`).toBe(true);
        }
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(30);
  });
  it('is honest about evidence: hosted NONE, CI UNKNOWN unless attached, every cited file exists', () => {
    for (const r of J.rows) {
      expect(r.hostedEvidence, r.id).toBe('NONE');
      if (!J.ci.sha) expect(r.ciEvidence, r.id).toBe('UNKNOWN');
      expect(r.missingFiles, r.id).toEqual([]);
      for (const t of r.localEvidence) expect(existsSync(join(ROOT, t)) || existsSync(join(ROOT, '..', '..', t)), `${r.id}: ${t}`).toBe(true);
    }
  });
  it('Markdown and JSON are in sync (header SHA, every row and its state, counts) and a regeneration changes nothing', () => {
    expect(MD).toContain(`**As of SHA: \`${J.asOfSha}\`**`);
    for (const r of J.rows) { const line = MD.split('\n').find((l) => l.startsWith(`| ${r.id} | `) && l.includes('**')); expect(line, r.id).toBeDefined(); expect(line!.includes(`**${r.state}**`), `${r.id} state in Markdown`).toBe(true); }
    for (const [s, n] of Object.entries(J.summary.byState)) expect(MD).toContain(`| ${s} | ${n} |`);
    expect(MD).toContain(`| TOTAL | ${J.rows.length} |`);
    expect(existsSync(join(ROOT, 'docs/enterprise/COMPETITOR_COVERAGE_R76.md'))).toBe(true);
    expect(() => execFileSync(process.execPath, [join(ROOT, 'tools/gen_traceability_matrix.mjs'), '--check'], { cwd: ROOT, stdio: 'pipe', timeout: 120000 })).not.toThrow();
  }, 150000);
});
