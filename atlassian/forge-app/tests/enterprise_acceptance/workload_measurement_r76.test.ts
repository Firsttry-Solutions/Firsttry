// @vitest-environment jsdom
/**
 * R76 item 13: workflow workload measurement. SYNTHETIC ONLY. Drives the REAL gadget (main.ts) wired in-process to the REAL resolvers (Jira REST and Forge storage doubled) for the
 * steps the jsdom harness can reach, derives reachability of every other step from the shipped source, builds ledger entries from docs/enterprise/workload_measurement_r76.json
 * and runs the UNMODIFIED ledger (assessWorkloadV2 / workloadGateV2). Nothing here is a customer or hosted measurement; no savings claim follows from it (docs/enterprise/WORKLOAD_MEASUREMENT_R76.md).
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import YAML from 'yaml';
import { ENTERPRISE_MODULES } from '../../src/resolvers/enterprise/modules';
import { enterpriseClassificationRows } from '../../src/resolvers/enterprise/registry';
import { PUMP_STEP_TIERS } from '../../src/infra/enterprise/pumpMaintenance';
import { assessWorkloadV2, workloadGateV2, deriveFeatureInventory, type AssessContext, type StoredArtefact, type TaskV2, type WorkloadEntryV2, type WorkloadAssessmentV2 } from '../../src/domain/enterprise/reporting/workloadLedger';

const kv = new Map<string, unknown>();
let admin = true;
let userCount = 7;
const mkUsers = () => Array.from({ length: userCount }, (_, i) => ({ accountId: `acc-${i}`, accountType: i % 3 === 0 ? 'app' : i % 3 === 1 ? 'atlassian' : 'customer', displayName: `Person ${i}`, active: true }));
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
function jira(u: string) {
  if (u.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: admin } } });
  if (u.startsWith('/rest/api/3/users/search')) { const s = Number(new URL('http://x' + u).searchParams.get('startAt')); return json(200, mkUsers().slice(s, s + 50)); }
  if (u.startsWith('/rest/api/3/project/search')) return json(200, { isLast: true, values: [{ id: '1', key: 'AAA', name: 'Alpha', projectTypeKey: 'software', style: 'classic', isPrivate: false }] });
  if (u.startsWith('/rest/api/3/user/groups')) return json(200, new URL('http://x' + u).searchParams.get('accountId') === 'acc-1' ? [{ name: 'site-admins' }] : []);
  if (u.startsWith('/rest/api/3/permissionscheme')) return json(200, { permissionSchemes: [{ id: 10, name: 'Default scheme', permissions: [{ permission: 'BROWSE_PROJECTS', holder: { type: 'anyone' } }, { permission: 'ADMINISTER_PROJECTS', holder: { type: 'group', parameter: 'site-admins' } }] }] });
  if (/^\/rest\/api\/3\/project\/[A-Z]+\/permissionscheme/.test(u)) return json(200, { id: 10, name: 'Default scheme' });
  return json(404, {});
}
vi.mock('@forge/api', () => {
  const storage = { get: vi.fn(async (k: string) => kv.get(k)), set: vi.fn(async (k: string, v: unknown) => { kv.set(k, v); }), delete: vi.fn(async (k: string) => { kv.delete(k); }), query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })) };
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }), asUser: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });
const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444' };
vi.mock('@forge/bridge', () => ({
  invoke: async (functionKey: string, payload: any) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload }); },
  view: { getContext: async () => ({}) }, requestJira: async () => ({}),
}));

const downloads: Array<{ name: string; bytes: Uint8Array }> = [];
const visibleText = () => { const c = document.body.cloneNode(true) as HTMLElement; c.querySelectorAll('#ft-proof,[data-ft-proof]').forEach(n => n.remove()); return (c.textContent || '').replace(/\s+/g, ' '); };
async function boot(): Promise<string> {
  vi.resetModules(); document.head.innerHTML = ''; document.body.innerHTML = '<div id="root"></div>';
  await import('../../src/gadget-ui/src/main');
  // R76: the poll budget was a fixed 3 s, which the cold import of the (now much larger) resolver graph exceeds on a loaded runner (empty text => 6 false failures). Poll up to 60 s; it exits as soon as the page has rendered.
  for (let i = 0; i < 2400; i++) { await new Promise(r => setTimeout(r, 25)); if (visibleText().length > 120) break; }
  await new Promise(r => setTimeout(r, 300));
  return visibleText();
}
const waitFor = async (cond: () => boolean, ms = 30000) => { for (let i = 0; i < ms / 25 && !cond(); i++) await new Promise(r => setTimeout(r, 25)); };
let verify: (b: Buffer) => { ok: boolean; failures: string[] };

beforeAll(async () => {
  process.env.FT_VERIFY_NO_MAIN = '1';
  verify = ((await import('../../tools/verify_evidence_pack.mjs')) as any).verifyPack;
  (URL as any).createObjectURL = (b: Blob) => { (b as any).__bytes = true; (globalThis as any).__lastBlob = b; return 'blob:test'; };
  (URL as any).revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = function () { downloads.push({ name: (this as any).download, bytes: new Uint8Array() }); };
});


// ===================================================================================================================================================
const ROOT = join(__dirname, '../..');
interface Assumption { kind: string; note: string }
interface ManualTask { taskId: string; description: string; role: string; activeSeconds: number; occurrences: number; period: string; classification: string; assumption: Assumption; controls?: string[] }
interface FtStep { taskId: string; description: string; role: string; activeSeconds: number; occurrences: number; period: string; classification: string; humanKind: string; requires: Array<Record<string, string>>; realUserActions: number | null; secondsBasis: string; actionEvidence: string }
interface Workflow { id: string; title: string; anchorFeature: string; controlsSource: 'DOM_CATALOGUE' | 'LISTED'; controls?: { before: string[]; after: string[] }; manual: ManualTask[]; firsttry: FtStep[]; pain: string[]; honestyNote?: string; overlapNote?: string }
const DATA = JSON.parse(readFileSync(join(ROOT, 'docs/enterprise/workload_measurement_r76.json'), 'utf8')) as { workflows: Workflow[]; evidenceClass: string };
const DOC = readFileSync(join(ROOT, 'docs/enterprise/WORKLOAD_MEASUREMENT_R76.md'), 'utf8');
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const COMMIT = ((): string => { try { return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { return process.env.GITHUB_SHA && /^[0-9a-f]{40}$/.test(process.env.GITHUB_SHA) ? process.env.GITHUB_SHA : '0'.repeat(40); } })();
const PER_YEAR: Record<string, number> = { ONCE: 1, MONTH: 12, QUARTER: 4, YEAR: 1 };
const firstYear = (t: { activeSeconds: number; occurrences: number; period: string }): number => t.activeSeconds * t.occurrences * PER_YEAR[t.period];
const steady = (t: { activeSeconds: number; occurrences: number; period: string }): number => (t.period === 'ONCE' ? 0 : firstYear(t));
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// ---- DOM drive (jsdom, real main.ts + real resolvers): three runs of the same procedure ------------------------------------------------------------
interface Drive { actions: string[]; catalogue: Array<{ name: string; evaluated: boolean }>; hasText: string[]; controls: Record<string, boolean>; packOk: boolean; packFailures: string[] }
const RUNS: Drive[] = [];
async function oneRun(): Promise<Drive> {
  kv.clear(); userCount = 7; admin = true; downloads.length = 0;
  const actions: string[] = [];
  const act = (kind: string, label: string, el: Element | null): void => { if (!el) throw new Error(`control missing: ${label}`); actions.push(`${kind}:${label}`); if (kind === 'CLICK') (el as HTMLElement).click(); };
  await boot();
  const first = document.getElementById('ft-first-run-collect-btn');
  act('CLICK', 'ft-first-run-collect-btn', first);
  await waitFor(() => [...kv.keys()].some(k => k.startsWith('ft:snapshot:governance:')));
  const text = await boot();      // reload to read the result: not a human action (the person simply looks at the page)
  const h2 = [...document.querySelectorAll('h2')].find(e => /^What was checked/.test((e.textContent || '').trim()));
  const catalogue = h2 ? [...h2.parentElement!.querySelectorAll(':scope > div > div')].map(row => { const sp = row.querySelectorAll('span'); return { name: (sp[0]?.textContent || '').trim(), evaluated: /^✓/.test((sp[1]?.textContent || '').trim()) }; }).filter(r => r.name) : [];
  const exportBtn = document.querySelector('.ft-history-export-btn');
  act('CLICK', 'ft-history-export-btn', exportBtn);
  await waitFor(() => downloads.length > 0 && downloads[downloads.length - 1].name !== '');
  const blob: Blob = (globalThis as any).__lastBlob;
  const bytes = await new Promise<Buffer>((res, rej) => { const fr = new FileReader(); fr.onload = () => res(Buffer.from(fr.result as ArrayBuffer)); fr.onerror = () => rej(fr.error); fr.readAsArrayBuffer(blob); });
  const v = verify(bytes);
  return { actions, catalogue, hasText: ['Evidence collected'].filter(t => text.includes(t)), controls: { 'ft-first-run-collect-btn': !!first, '.ft-history-export-btn': !!exportBtn, 'ft-erase-confirm-btn': !!document.getElementById('ft-erase-confirm-btn'), 'ft-erase-preview-btn': !!document.getElementById('ft-erase-preview-btn'), 'ft-erase-list-btn': !!document.getElementById('ft-erase-list-btn') }, packOk: v.ok, packFailures: v.failures };
}

// ---- static reachability from the shipped source -------------------------------------------------------------------------------------------------
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'node_modules' || n === 'dist' || n === '__tests__' ? [] : walk(p)) : [p]; });
const uiSources = walk(join(ROOT, 'src/gadget-ui/src')).filter((f) => f.endsWith('.ts') && !/\.test\./.test(f));
const uiText = uiSources.map((f) => readFileSync(f, 'utf8')).join('\n');
const uiRefs = new Set([...uiText.matchAll(/['"`](ft_[A-Za-z0-9]+_v1)['"`]/g)].map((m) => m[1]));
const classOf = new Map(enterpriseClassificationRows(ENTERPRISE_MODULES).map((r) => [r.key, r.classification] as const));
const manifestText = readFileSync(join(ROOT, 'manifest.yml'), 'utf8');
const manifest = YAML.parse(manifestText);
const hasLicensingBlock = /^\s*licensing:/m.test(manifestText);
type Reach = 'REACHABLE' | 'REACHABLE_DEFAULT_OFF' | 'NOT_REACHABLE';
function reachOf(req: Record<string, string>, dom: Drive): { r: Reach; why: string } {
  switch (req.type) {
    case 'PLATFORM': return { r: 'REACHABLE', why: 'platform step (Marketplace install, dashboard gadget): ASSUMED, not driven' };
    case 'UI_KEY': {
      if (!uiRefs.has(req.key)) return { r: 'NOT_REACHABLE', why: `${req.key} is not referenced by any gadget UI source` };
      const c = classOf.get(req.key);
      if (c === 'ADMIN_LICENSED' && !hasLicensingBlock) return { r: 'REACHABLE_DEFAULT_OFF', why: `${req.key} is referenced by the gadget UI but is ADMIN_LICENSED and the production manifest has no licensing block` };
      return { r: 'REACHABLE', why: `${req.key} is referenced by the gadget UI${c ? ` (${c})` : ''}` };
    }
    case 'PUMP_STEP': {
      const s = (PUMP_STEP_TIERS as Record<string, { tier: string }>)[req.step];
      if (!s) return { r: 'NOT_REACHABLE', why: `pump step ${req.step} is not registered` };
      return s.tier === 'PAID' && !hasLicensingBlock ? { r: 'REACHABLE_DEFAULT_OFF', why: `pump step ${req.step} is PAID and the production manifest has no licensing block` } : { r: 'REACHABLE', why: `pump step ${req.step} is ${s.tier}` };
    }
    case 'MANIFEST_SCHEDULED_TRIGGER': return (manifest.modules.scheduledTrigger ?? []).some((t: { key: string }) => t.key === req.key) ? { r: 'REACHABLE', why: `manifest scheduledTrigger ${req.key}` } : { r: 'NOT_REACHABLE', why: `no scheduledTrigger ${req.key}` };
    case 'DOM_CONTROL': { const k = req.id ?? req.selector; return dom.controls[k] ? { r: 'REACHABLE', why: `control ${k} present in the driven DOM` } : { r: 'NOT_REACHABLE', why: `control ${k} not present in the driven DOM` }; }
    case 'DOM_TEXT': return dom.hasText.includes(req.text) ? { r: 'REACHABLE', why: `text "${req.text}" rendered` } : { r: 'NOT_REACHABLE', why: `text "${req.text}" not rendered` };
    case 'BRIEFING_READ_SURFACE': {   // R76 final closure: not a word search. The gadget must INVOKE the briefing resolver, IMPORT the renderer that shows its sections, and MOUNT it from the governance sections that main.ts mounts.
      const mounts = uiSources.some((f) => /governanceSections\.ts$/.test(f) && /ft_getBriefing_v1/.test(readFileSync(f, 'utf8')) && /from '\.\/components\/BriefingPanel'/.test(readFileSync(f, 'utf8')));
      const mainMounts = /mountGovernanceSections\(/.test(readFileSync(join(ROOT, 'src/gadget-ui/src/main.ts'), 'utf8'));
      return mounts && mainMounts ? { r: 'REACHABLE', why: 'main.ts mounts the governance sections, which invoke ft_getBriefing_v1 and render it with BriefingPanel' } : { r: 'NOT_REACHABLE', why: 'the gadget does not invoke ft_getBriefing_v1 through a mounted BriefingPanel' };
    }
    case 'OFFLINE_VERIFIER': return dom.packOk ? { r: 'REACHABLE', why: 'tools/verify_evidence_pack.mjs accepted the pack downloaded through the UI' } : { r: 'NOT_REACHABLE', why: `verifier rejected the pack: ${dom.packFailures.join(';')}` };
    default: return { r: 'NOT_REACHABLE', why: `unknown requirement ${req.type}` };
  }
}
type Status = 'COMPLETE' | 'COMPLETE_DEFAULT_OFF' | 'INCOMPLETE';
interface Evaluated { w: Workflow; status: Status; blockers: string[]; defaultOff: string[] }
const evaluate = (w: Workflow, dom: Drive): Evaluated => {
  const blockers: string[] = []; const defaultOff: string[] = [];
  for (const s of w.firsttry) for (const rq of s.requires) { const x = reachOf(rq, dom); if (x.r === 'NOT_REACHABLE') blockers.push(`${s.taskId}: ${x.why}`); else if (x.r === 'REACHABLE_DEFAULT_OFF') defaultOff.push(`${s.taskId}: ${x.why}`); }
  return { w, status: blockers.length > 0 ? 'INCOMPLETE' : defaultOff.length > 0 ? 'COMPLETE_DEFAULT_OFF' : 'COMPLETE', blockers: [...new Set(blockers)], defaultOff: [...new Set(defaultOff)] };
};

// ---- the real inventory (same derivation as workload_ledger.test.ts) ------------------------------------------------------------------------------
function realInventory() {
  const reachable = (handler: string): string[] => {
    const file = join(ROOT, 'src', `${handler.replace(/\.[A-Za-z0-9_]+$/, '')}.ts`);
    const cfg = ts.getParsedCommandLineOfConfigFile(join(ROOT, 'tsconfig.json'), {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined })!;
    const program = ts.createProgram({ rootNames: [file], options: cfg.options });
    return program.getSourceFiles().filter((f) => !f.fileName.includes('/node_modules/') && f.fileName.startsWith(join(ROOT, 'src') + '/')).map((f) => relative(join(ROOT, 'src'), f.fileName)).sort();
  };
  const functions = (manifest.modules.function as Array<{ key: string; handler: string }>).map((f) => ({ key: f.key, reachableModules: reachable(f.handler) }));
  const gadgetKeys = [...readFileSync(join(ROOT, 'src/gadget-resolver.ts'), 'utf8').matchAll(/resolver\.define\(\s*['"]([A-Za-z0-9_]+)['"]/g)].map((m) => m[1]);
  const enterpriseKeys = enterpriseClassificationRows(ENTERPRISE_MODULES).map((r) => r.key);
  const uiKeys = [...new Set(uiSources.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/\binvoke(?:<[^>]*>)?\(\s*['"]([A-Za-z0-9_]+)['"]/g)].map((m) => m[1])))].sort();
  return deriveFeatureInventory({
    functions, scheduledTriggers: (manifest.modules.scheduledTrigger ?? []).map((t: { key: string; function: string }) => ({ key: t.key, functionKey: t.function })),
    consumers: (manifest.modules.consumer ?? []).map((c: { key: string; function: string }) => ({ key: c.key, functionKey: c.function })),
    resources: (manifest.resources ?? []).map((r: { key: string }) => r.key), resolverKeys: [...new Set([...gadgetKeys, ...enterpriseKeys])].sort(), uiInvokeKeys: uiKeys,
    customerFacingModulePrefixes: ['domain/enterprise/reporting', 'domain/enterprise/campaigns', 'domain/enterprise/decisions', 'domain/enterprise/inventory', 'domain/enterprise/exceptions', 'domain/enterprise/briefing', 'domain/enterprise/remediation', 'resolvers/', 'ui/'],
  });
}

const toTask = (t: { taskId: string; classification: string; role: string; activeSeconds: number; occurrences: number; period: string; description: string }): TaskV2 =>
  ({ taskId: t.taskId, classification: t.classification as TaskV2['classification'], kind: 'NONE', role: t.role as TaskV2['role'], activeSeconds: t.activeSeconds, occurrences: t.occurrences, period: t.period as TaskV2['period'], description: t.description });

function buildEntry(e: Evaluated, dom: Drive, store: Map<string, StoredArtefact>): WorkloadEntryV2 {
  const w = e.w;
  const eliminated = w.manual.map(toTask);
  const introduced = w.firsttry.filter((s) => s.humanKind === 'ACTIVE_HUMAN' && s.activeSeconds > 0).map(toTask);
  const evaluatedSlugs = dom.catalogue.filter((c) => c.evaluated).map((c) => slug(c.name));
  const before = w.controlsSource === 'DOM_CATALOGUE' ? [...new Set(w.manual.flatMap((m) => m.controls ?? []))].sort() : [...w.controls!.before];
  const after = w.controlsSource === 'DOM_CATALOGUE' ? evaluatedSlugs.sort() : [...w.controls!.after];
  const record = { workflow: w.id, evidenceClass: 'SYNTHETIC', provenance: 'harness-derived; manual seconds are AUTHOR_ESTIMATE; FirstTry action counts from the shipped UI source / jsdom-driven DOM; NOT a measurement', status: e.status, manual: w.manual, firsttry: w.firsttry, drivenRuns: RUNS.length, drivenActions: RUNS.map((r) => r.actions), catalogue: dom.catalogue };
  const bytes = Uint8Array.from(Buffer.from(JSON.stringify(record), 'utf8'));   // global Uint8Array of this realm (jsdom's TextEncoder returns another realm's)
  const id = `ev-r76-${w.id.toLowerCase()}`;
  const observed: Record<string, { kind: 'NONE'; activeSeconds: number }> = {};
  for (const t of [...eliminated, ...introduced]) observed[t.taskId] = { kind: 'NONE', activeSeconds: t.activeSeconds };
  store.set(id, { bytes, meta: { evidenceClass: 'SYNTHETIC', sourceCommit: COMMIT, observedTasks: observed } });
  return { featureId: w.anchorFeature, eliminated, introduced, transferred: [], controlCoverage: { before, after }, evidence: [{ id, sha256: sha(bytes) }],
    benchmark: { benchmarkId: `wl-r76-${w.id.toLowerCase()}`, commit: COMMIT, method: 'SYNTHETIC harness derivation: DOM-driven jsdom procedure (3 deterministic runs) plus static source reachability; manual baseline is an author estimate', runs: RUNS.length } };
}

describe('R76 workflow workload measurement (SYNTHETIC ONLY)', { timeout: 280_000 }, () => {
  it('drives the shipped gadget three times: the real user-action count is stable and the offline verifier accepts the downloaded pack', async () => {
    for (let i = 0; i < 3; i++) RUNS.push(await oneRun());
    for (const r of RUNS) {
      expect(r.actions).toEqual(['CLICK:ft-first-run-collect-btn', 'CLICK:ft-history-export-btn']);   // W1: ONE click to first evidence; W8: ONE click to the pack
      expect(r.packFailures).toEqual([]); expect(r.packOk).toBe(true);
      expect(r.hasText).toEqual(['Evidence collected']);
      expect(r.catalogue.length).toBeGreaterThanOrEqual(5);
    }
    expect(JSON.stringify(RUNS[1])).toBe(JSON.stringify(RUNS[0])); expect(JSON.stringify(RUNS[2])).toBe(JSON.stringify(RUNS[0]));
  }, 60_000);

  it('the DOM-driven action counts recorded in the data equal the actions the harness performed', () => {
    const w1 = DATA.workflows.find((w) => w.id === 'W1')!, w8 = DATA.workflows.find((w) => w.id === 'W8')!;
    expect(w1.firsttry.find((s) => s.taskId === 'w1-f-004')!.realUserActions).toBe(RUNS[0].actions.filter((a) => a === 'CLICK:ft-first-run-collect-btn').length);
    expect(w8.firsttry.find((s) => s.taskId === 'w8-f-001')!.realUserActions).toBe(RUNS[0].actions.filter((a) => a === 'CLICK:ft-history-export-btn').length);
  });

  it('the data is well formed: unique task ids, only SYNTHETIC, every manual second labelled AUTHOR_ESTIMATE, nine workflows', () => {
    expect(DATA.evidenceClass).toBe('SYNTHETIC_ONLY'); expect(DATA.workflows.map((w) => w.id)).toEqual(['W1', 'W2', 'W3', 'W4', 'W5', 'W6', 'W7', 'W8', 'W9']);
    const ids = DATA.workflows.flatMap((w) => [...w.manual.map((m) => m.taskId), ...w.firsttry.map((s) => s.taskId)]); expect(new Set(ids).size).toBe(ids.length);
    for (const w of DATA.workflows) { for (const m of w.manual) { expect(m.assumption.kind).toBe('AUTHOR_ESTIMATE'); expect(m.assumption.note.length).toBeGreaterThan(20); } expect(new Set(w.manual.map((m) => m.taskId)).size).toBe(w.manual.length); }
    expect(new Set(DATA.workflows.map((w) => w.anchorFeature)).size).toBe(9);
  });

  it('runs the unmodified ledger: every entry is SYNTHETIC_ONLY or NOT_ELIGIBLE, nothing is claimable, and the gate over the real inventory is reported as it is', () => {
    const dom = RUNS[0]; const evaluated = DATA.workflows.map((w) => evaluate(w, dom));
    const store = new Map<string, StoredArtefact>(); const entries: WorkloadEntryV2[] = [];
    for (const e of evaluated) if (e.status !== 'INCOMPLETE') entries.push(buildEntry(e, dom, store));
    const ctx: AssessContext = { store, sha256Hex: sha, findings: new Set(), testedCommit: COMMIT };
    const derived = realInventory(); const byId = new Map(derived.map((f) => [f.featureId, f]));
    for (const w of DATA.workflows) expect(byId.get(w.anchorFeature)?.kind, `anchor ${w.anchorFeature}`).toBe('CUSTOMER_FEATURE');
    const assessments = new Map<string, WorkloadAssessmentV2>(entries.map((en) => [en.featureId, assessWorkloadV2(en, ctx)]));
    for (const a of assessments.values()) { expect(['SYNTHETIC_ONLY', 'NOT_ELIGIBLE']).toContain(a.verdict); expect(a.verdict).not.toBe('NOT_ASSESSED'); }
    const gate = workloadGateV2(derived, entries, ctx);
    expect(gate.claimable).toEqual([]); expect(gate.pass).toBe(false);        // SYNTHETIC evidence can never pass the release gate
    for (const en of entries) expect(gate.problems.some((p) => p.startsWith(`NOT_RELEASE_ELIGIBLE:${en.featureId}:`))).toBe(true);
    const omitted = gate.problems.filter((p) => p.startsWith('FEATURE_OMITTED:'));
    expect(omitted.length).toBeGreaterThan(30);
    // the report (printed for the record; the document table is asserted against it below)
    const rows = evaluated.map((e) => {
      const a = assessments.get(e.w.anchorFeature);
      return { id: e.w.id, status: e.status, manualFirstYear: e.w.manual.reduce((s, t) => s + firstYear(t), 0), manualSteady: e.w.manual.reduce((s, t) => s + steady(t), 0),
        ftFirstYear: e.status === 'INCOMPLETE' ? null : e.w.firsttry.filter((s) => s.humanKind === 'ACTIVE_HUMAN').reduce((s, t) => s + firstYear(t), 0), ftSteady: e.status === 'INCOMPLETE' ? null : e.w.firsttry.filter((s) => s.humanKind === 'ACTIVE_HUMAN').reduce((s, t) => s + steady(t), 0),
        ftActions: e.status === 'INCOMPLETE' ? null : e.w.firsttry.filter((s) => s.humanKind === 'ACTIVE_HUMAN').reduce((s, t) => s + (t.realUserActions ?? 0) * t.occurrences * PER_YEAR[t.period], 0),
        verdict: a?.verdict ?? 'NO_ENTRY', net1: a?.firstYearNetSecondsPerYear ?? null, netSteady: a?.steadyStateNetSecondsPerYear ?? null, reasons: a?.reasons ?? [], blockers: e.blockers, defaultOff: e.defaultOff };
    });
    process.stdout.write(`\nWL_REPORT ${JSON.stringify({ commit: COMMIT, gatePass: gate.pass, problems: gate.problems.length, omitted: omitted.length, customerFeatures: derived.filter((f) => f.kind === 'CUSTOMER_FEATURE').length, rows })}\n`);
    for (const r of rows) {
      expect(DOC, `doc row ${r.id}`).toMatch(new RegExp(`\\|\\s*${r.id}\\s*\\|`));
      expect(DOC).toContain(`${r.id}: ${r.status}`);
      expect(DOC).toContain(`${r.id} manual ${r.manualFirstYear}/${r.manualSteady}`);
      if (r.status !== 'INCOMPLETE') { expect(DOC).toContain(`${r.id} firsttry ${r.ftFirstYear}/${r.ftSteady} actions ${r.ftActions}`); expect(DOC).toContain(`${r.id} net ${r.net1}/${r.netSteady} ${r.verdict}`); }
    }
  });

  it('determinism: the derivation repeated gives identical entries and assessments', () => {
    const dom = RUNS[0]; const run = () => { const store = new Map<string, StoredArtefact>(); const ev = DATA.workflows.map((w) => evaluate(w, dom)).filter((e) => e.status !== 'INCOMPLETE').map((e) => buildEntry(e, dom, store)); const ctx: AssessContext = { store, sha256Hex: sha, findings: new Set(), testedCommit: COMMIT }; return JSON.stringify(ev.map((en) => assessWorkloadV2(en, ctx))); };
    expect(run()).toBe(run());
  });

  it('hostile: the evidence class is whatever the collector wrote, a changed duration is rejected, and this collector writes only SYNTHETIC', () => {
    const dom = RUNS[0]; const w1 = evaluate(DATA.workflows.find((w) => w.id === 'W9')!, dom); const store = new Map<string, StoredArtefact>(); const en = buildEntry(w1, dom, store);
    const ctx: AssessContext = { store, sha256Hex: sha, findings: new Set(), testedCommit: COMMIT };
    const stored = store.get(en.evidence[0].id)!;
    expect(assessWorkloadV2({ ...en, eliminated: en.eliminated.map((t, i) => (i === 0 ? { ...t, activeSeconds: t.activeSeconds + 1 } : t)) }, ctx).verdict).toBe('NOT_ASSESSED');
    expect(assessWorkloadV2(en, { ...ctx, store: new Map([[en.evidence[0].id, { ...stored, meta: { ...stored.meta, evidenceClass: 'CUSTOMER' as const } }]]) }).verdict).toBe('ELIGIBLE');   // the CLASS is whatever the collector wrote: so the collector (this test) must never write CUSTOMER
    expect(store.get(en.evidence[0].id)!.meta.evidenceClass).toBe('SYNTHETIC');
    for (const s of store.values()) expect(s.meta.evidenceClass).toBe('SYNTHETIC');
  });

  it('reachability is derived from the shipped source: findings below must match the document', () => {
    const dom = RUNS[0]; const ev = DATA.workflows.map((w) => evaluate(w, dom));
    for (const e of ev) { for (const b of e.blockers) expect(DOC, `doc must record blocker ${b}`).toContain(b.split(':')[0]); if (e.status === 'INCOMPLETE') expect(DOC).toContain(`${e.w.id}: INCOMPLETE`); }
  });

  it('the document states the claim rules and the SYNTHETIC_ONLY class', () => {
    expect(DOC).toMatch(/SYNTHETIC_ONLY/); expect(DOC).toMatch(/No savings claim/i); expect(DOC).toMatch(/not reachable: workflow incomplete/); expect(DOC).toMatch(/steady[- ]state/i); expect(DOC).toMatch(/first[- ]year/i);
    expect(existsSync(join(ROOT, 'tests/runtime/acceptance/30_pump_shipped_path.test.ts'))).toBe(true); expect(existsSync(join(ROOT, 'tests/runtime/acceptance/31_monitoring_switches.test.ts'))).toBe(true);
  });
});
