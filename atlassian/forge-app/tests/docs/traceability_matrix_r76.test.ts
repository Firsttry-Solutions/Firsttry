/**
 * Doc gate for docs/enterprise/TRACEABILITY_MATRIX_R76.md and traceability_matrix_r76.json (R76). Fails when: an original ID of the 139-row matrix, an epic E01-E16 or an
 * XP01-XP23 row is missing or duplicated; a row claims CANDIDATE_REACHABLE without a non-empty entry point that resolves (checked here independently of the generator, by plain
 * text search of the registry modules, the gadget sources, manifest.yml and the pump step table); the JSON and the Markdown disagree; or a regeneration would change a file.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
type Entry = { spec: string; kind: string; resolved: boolean; reach: string; callers: string[]; gates: string[] };
type Maturity = { IMPLEMENTED: boolean; LOCALLY_REACHABLE: boolean; CI_PROVEN: boolean; HOSTED_PROVEN: boolean; PRODUCTION_DEPLOYED: boolean; CUSTOMER_VALIDATED: boolean };
type Row = { productionDeployed: boolean; maturity: Maturity; maturityLabel: string; productionTreeCheck: { entries: { spec: string; inProductionTree: boolean }[]; treeEntriesPresent: boolean; implementationFilesInProductionTree: string; r64Consistency: string }; implementation: string[]; id: string; namespace: string; primaryEpic: string; epics: string[]; state: string; entryPoint: string; entries: Entry[]; localEvidence: string[]; ciEvidence: string; hostedEvidence: string; missingFiles: string[] };
const J = JSON.parse(read('docs/enterprise/traceability_matrix_r76.json')) as { productionBaseline: { sha: string; version: string; entries: Record<string, boolean>; files: Record<string, boolean>; manifestDeclaresLicensing: boolean | null }; asOfSha: string; states: string[]; summary: { byState: Record<string, number>; totalRows: number; byMaturityDimension: Record<string, number>; productionDeployedRows: string[] }; ci: { sha: string | null }; rows: Row[]; epics: { id: string }[] };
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
    const allowed = ['CANDIDATE_REACHABLE', 'IMPLEMENTED_UNREACHABLE', 'DEFAULT_OFF', 'DESIGN_ONLY', 'PLANNED', 'NOT_STARTED', 'NOT_A_CUSTOMER_FEATURE'];
    expect(J.states).toEqual(allowed);
    const c: Record<string, number> = {}; for (const r of J.rows) { expect(allowed, r.id).toContain(r.state); c[r.state] = (c[r.state] ?? 0) + 1; }
    for (const s of allowed) expect(J.summary.byState[s], s).toBe(c[s] ?? 0);
    expect(J.summary.totalRows).toBe(J.rows.length);
  });
  it('no row is CANDIDATE_REACHABLE without a non-empty entry point that resolves (checked independently of the generator)', () => {
    const modules = sources('src/resolvers/enterprise/modules') + sources('src/domain/enterprise/reporting');
    const gadget = join(ROOT, 'src/gadget-resolver.ts');
    const gadgetResolver = readFileSync(gadget, 'utf8');
    const manifest = read('manifest.yml'); const pump = read('src/infra/enterprise/pumpMaintenance.ts');
    let checked = 0;
    for (const r of J.rows.filter((x) => x.state === 'CANDIDATE_REACHABLE')) {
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
        else throw new Error(`${r.id}: entry kind ${e.kind} cannot make a row CANDIDATE_REACHABLE`);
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

// ---------------------------------------------------------------- R76 release: maturity dimension and production baseline (production 3.0.0 = commit 4628a279, not on main)
const PROD_SHA = J.productionBaseline.sha;
const gitOut = (args: string[]): string => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
const prodAvailable = ((): boolean => { try { gitOut(['cat-file', '-e', `${PROD_SHA}^{commit}`]); return true; } catch { return false; } })();
const prefix = prodAvailable ? gitOut(['rev-parse', '--show-prefix']).trim() : '';
const prodShow = (p: string): string | null => { try { return gitOut(['show', `${PROD_SHA}:${prefix}${p}`]); } catch { return null; } };
const prodFileExists = (p: string): boolean => { try { gitOut(['cat-file', '-e', `${PROD_SHA}:${prefix}${p}`]); return true; } catch { return false; } };
const prodGrep = (needle: string): string[] => { try { return gitOut(['grep', '-l', '-F', needle, PROD_SHA, '--', 'src/gadget-ui/src']).split('\n').filter((l) => l && !/\.test\./.test(l)); } catch { return []; } };
/** Independent re-implementation (plain git text search, no generator code): is this entry point present in the production commit's tree? */
function entryInProductionTree(spec: string): boolean {
  const kind = spec[0]; const name = spec.slice(2);
  if (kind === 'r' || kind === 's') return /resolver\.define\(/.test(prodShow('src/gadget-resolver.ts') ?? '') && new RegExp(`resolver\\.define\\(\\s*['"]${name}['"]`).test(prodShow('src/gadget-resolver.ts') ?? '') && prodGrep(`'${name}'`).length + prodGrep(`"${name}"`).length > 0;
  if (kind === 'm') return new RegExp(`- key:\\s*${name}\\b`).test(prodShow('manifest.yml') ?? '') && !/scheduledTrigger/.test(name);
  if (kind === 'g') return prodFileExists(`src/gadget-ui/src/components/${name}.ts`) && prodGrep(`/${name}'`).some((l) => !l.endsWith(`/${name}.ts`));
  return false; // pump steps: the production manifest has no scheduledTrigger
}
/** The rule: a row may claim PRODUCTION_DEPLOYED only if it is candidate-reachable and every ungated customer entry point exists in the production tree and no implementation file is missing. Returns the violations. */
function productionClaimViolations(r: Row, inTree: (spec: string) => boolean): string[] {
  const v: string[] = [];
  if (!r.productionDeployed && !r.maturity.PRODUCTION_DEPLOYED) return v;
  if (r.productionDeployed !== r.maturity.PRODUCTION_DEPLOYED) v.push('flag and maturity disagree');
  if (r.state !== 'CANDIDATE_REACHABLE') v.push(`state ${r.state} is not CANDIDATE_REACHABLE`);
  const open = r.entries.filter((e) => e.resolved && ['UI', 'PUMP'].includes(e.reach) && e.gates.length === 0);
  if (open.length === 0) v.push('no ungated customer entry point');
  for (const e of open) if (!inTree(e.spec)) v.push(`entry ${e.spec} not in the production tree`);
  if (['SOME', 'NONE'].includes(r.productionTreeCheck.implementationFilesInProductionTree)) v.push('implementation files absent from production');
  return v;
}
describe('TRACEABILITY_MATRIX_R76 maturity dimension and production baseline', () => {
  it('keeps all 183 rows, renames the misleading state and carries an explicit maturity dimension per row', () => {
    expect(J.rows.length).toBe(183);
    expect(J.states).not.toContain('SHIPPED_REACHABLE');
    expect(MD).not.toMatch(/\*\*SHIPPED_REACHABLE\*\*/);
    for (const r of J.rows) {
      expect(Object.keys(r.maturity).sort(), r.id).toEqual(['CI_PROVEN', 'CUSTOMER_VALIDATED', 'HOSTED_PROVEN', 'IMPLEMENTED', 'LOCALLY_REACHABLE', 'PRODUCTION_DEPLOYED']);
      expect(r.maturity.HOSTED_PROVEN, r.id).toBe(false); expect(r.maturity.CUSTOMER_VALIDATED, r.id).toBe(false);
      if (!J.ci.sha) expect(r.maturity.CI_PROVEN, `${r.id} CI_PROVEN needs attached exact-SHA CI`).toBe(false);
      if (r.maturity.LOCALLY_REACHABLE) { expect(r.state, r.id).toBe('CANDIDATE_REACHABLE'); expect(r.localEvidence.length, r.id).toBeGreaterThan(0); }
      if (r.state === 'DEFAULT_OFF') expect(r.maturity.LOCALLY_REACHABLE, `${r.id} DEFAULT_OFF stays distinct`).toBe(false);
      expect(MD.split('\n').find((l) => l.startsWith(`| ${r.id} | `) && l.includes('**'))!.includes(r.productionDeployed ? '| yes' : '| no'), `${r.id} Prod 3.0.0 column`).toBe(true);
    }
    const c = (k: keyof Maturity): number => J.rows.filter((r) => r.maturity[k]).length;
    for (const k of ['IMPLEMENTED', 'LOCALLY_REACHABLE', 'CI_PROVEN', 'HOSTED_PROVEN', 'PRODUCTION_DEPLOYED', 'CUSTOMER_VALIDATED'] as const) expect(J.summary.byMaturityDimension[k], k).toBe(c(k));
    expect(J.summary.productionDeployedRows.sort()).toEqual(J.rows.filter((r) => r.productionDeployed).map((r) => r.id).sort());
  });
  it('the production baseline constant in the generator names the production commit that the JSON records', () => {
    expect(read('tools/gen_traceability_matrix.mjs')).toContain(`const PRODUCTION_SHA = '${PROD_SHA}'`);
    expect(PROD_SHA).toMatch(/^4628a279[0-9a-f]{32}$/);
    expect(J.productionBaseline.version).toBe('3.0.0');
    expect(J.productionBaseline.manifestDeclaresLicensing).toBe(false);
  });
  it('no row claims PRODUCTION_DEPLOYED unless its entry points exist in the production commit tree (independent git check)', () => {
    const inTree = prodAvailable ? entryInProductionTree : (spec: string): boolean => J.productionBaseline.entries[spec] === true;
    let deployed = 0;
    for (const r of J.rows) {
      expect(productionClaimViolations(r, inTree), r.id).toEqual([]);
      if (r.productionDeployed) deployed++;
      // an enterprise-registry key does not exist in production (no src/resolvers/enterprise there): such a row can never be deployed through it
      for (const e of r.entries.filter((x) => x.kind === 'ENTERPRISE_RESOLVER_KEY' && r.productionDeployed)) expect(inTree(e.spec), `${r.id}:${e.spec}`).toBe(true);
    }
    expect(deployed).toBe(J.summary.productionDeployedRows.length);
    expect(deployed).toBeGreaterThan(0);
    expect(deployed).toBeLessThan(40); // candidate-only functionality must not be counted as production
  });
  it('negative control: the production rule rejects a candidate-only row, a gated row and a row whose implementation is absent', () => {
    const inTree = prodAvailable ? entryInProductionTree : (spec: string): boolean => J.productionBaseline.entries[spec] === true;
    const cand = J.rows.find((r) => r.state === 'CANDIDATE_REACHABLE' && !r.productionDeployed && r.entries.some((e) => e.spec.startsWith('r:ft_startCollectionJob_v1')))!;
    expect(cand).toBeDefined();
    expect(productionClaimViolations({ ...cand, productionDeployed: true, maturity: { ...cand.maturity, PRODUCTION_DEPLOYED: true } }, inTree).join(';')).toMatch(/not in the production tree/);
    const gated = J.rows.find((r) => r.state === 'DEFAULT_OFF')!;
    expect(productionClaimViolations({ ...gated, productionDeployed: true, maturity: { ...gated.maturity, PRODUCTION_DEPLOYED: true } }, inTree).join(';')).toMatch(/not CANDIDATE_REACHABLE/);
    const real = J.rows.find((r) => r.productionDeployed)!;
    expect(productionClaimViolations({ ...real, productionTreeCheck: { ...real.productionTreeCheck, implementationFilesInProductionTree: 'SOME' } }, inTree).join(';')).toMatch(/implementation files absent/);
    expect(productionClaimViolations({ ...real, maturity: { ...real.maturity, PRODUCTION_DEPLOYED: false } }, inTree).join(';')).toMatch(/disagree/);
  });
  it('a row whose r64 status says DONE-in-3.0.0 is never accepted on that word alone: unverified claims stay visible', () => {
    for (const r of J.rows) {
      const claim = (r as unknown as { productionTreeCheck: { r64StatusClaim: string | null } }).productionTreeCheck.r64StatusClaim;
      if (claim && /DONE-in-3\.0\.0/.test(claim) && !r.productionDeployed && r.state === 'CANDIDATE_REACHABLE') expect(r.productionTreeCheck.r64Consistency, r.id).toMatch(/^(R64_CLAIMS_3\.0\.0_NOT_VERIFIED_IN_PRODUCTION_TREE|ENTRY_IN_PRODUCTION_TREE)/);
    }
  });
  it('regeneration is deterministic: two runs into separate directories are byte-identical to each other and to the committed files', () => {
    const a = mkdtempSync(join(tmpdir(), 'tm76a-')); const b = mkdtempSync(join(tmpdir(), 'tm76b-'));
    try {
      for (const d of [a, b]) execFileSync(process.execPath, [join(ROOT, 'tools/gen_traceability_matrix.mjs'), '--out-dir', d], { cwd: ROOT, stdio: 'pipe', timeout: 120000 });
      for (const f of ['traceability_matrix_r76.json', 'TRACEABILITY_MATRIX_R76.md', 'COMPETITOR_COVERAGE_R76.md', 'RESOLVER_REACHABILITY_CLASSIFICATION.md']) {
        const x = readFileSync(join(a, f), 'utf8'); expect(x, f).toBe(readFileSync(join(b, f), 'utf8')); expect(x, `${f} equals committed`).toBe(read(`docs/enterprise/${f}`));
      }
    } finally { rmSync(a, { recursive: true, force: true }); rmSync(b, { recursive: true, force: true }); }
  }, 300000);
  it('the competitor document separates production from candidate', () => {
    const C = read('docs/enterprise/COMPETITOR_COVERAGE_R76.md');
    expect(C).toContain('Production 3.0.0 (what customers can use today)');
    expect(C).toContain('Rows in production 3.0.0');
    expect(C).not.toMatch(/SHIPPED_REACHABLE/);
  });
});

