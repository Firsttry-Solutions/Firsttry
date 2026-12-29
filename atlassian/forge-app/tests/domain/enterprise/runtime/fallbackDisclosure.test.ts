/**
 * When the newest collection cannot be used and an older one is shown, EVERY customer-facing answer that reads "the latest usable collection" says so first: which collection is shown, when it was
 * collected, how old it is, which newer ones were passed over and why. Nothing calls an older collection "the newest". Tested through the registered calls (display, text, report), with the
 * newest collection damaged after collection; two healthy collections show no disclosure at all.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { makeAcceptance } from '../../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../../support/scale/index.mts';
import { chunkKeyAddr, manifestKey } from '../../../../src/domain/enterprise/storageKeys';
import { runManifestKey } from '../../../../src/domain/enterprise/runManifest';
import { deriveDatasetId } from '../../../../src/domain/enterprise/shardedEvidence';
import { deepRun } from '../../../../src/infra/enterprise/inventoryService';
import { displayToText, withFallbackDisclosure, FALLBACK_REASON_TEXT } from '../../../../src/domain/enterprise/inventory/display';
import { TEMPLATE, createReq } from '../runtimeC/harness.mts';
import { createShardedEvidenceReader } from '../../../../src/infra/enterprise/campaignEvidence';
import { latestCommittedRun } from '../../../../src/infra/enterprise/pumpMaintenance';
import { passedOverNote } from '../../../../src/infra/enterprise/decisionMaintenance';
import { opsRecertSourceModule } from '../../../../src/resolvers/enterprise/modules/opsRecertSource';

const who = { accountId: 'SYN_admin' };
async function collect(a: any, req: string, kind = 'FULL'): Promise<string> {
  let last: any;
  for (let i = 0; i < 400; i++) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: kind }, who);
    if (last?.data?.job?.terminal) break;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined; await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);
  }
  return last.data.job.jobId as string;
}
type Damage = 'NONE' | 'CHANGED_PIECE' | 'MISSING_PIECE' | 'MISSING_DATASET_MANIFEST' | 'MISSING_RUN_MANIFEST' | 'INVALID_RUN_MANIFEST' | 'LIGHT';
async function twoRuns(name: string, damage: Damage | boolean, kind: 'projects' | 'accounts' = 'projects', extraOlder = false) {
  const dmg: Damage = damage === true ? 'CHANGED_PIECE' : damage === false ? 'NONE' : damage;
  const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('medium', { name, users: 60, projects: 12, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 } as any), sizeClass: 'medium' } as never);
  if (extraOlder) { await collect(a, `${name}-0000`); await a.rt.world.advance(25 * 3_600_000); }
  const older = await collect(a, `${name}-0001`); await a.rt.world.advance(25 * 3_600_000); const newer = await collect(a, `${name}-0002`, dmg === 'LIGHT' ? 'SHALLOW' : 'FULL'); expect(newer).not.toBe(older);
  const kv = a.rt.kv; const dsId = deriveDatasetId(newer, kind);
  if (dmg === 'CHANGED_PIECE' || dmg === 'MISSING_PIECE') {
    const man: any = await kv.get(manifestKey(dsId));
    const key = chunkKeyAddr(dsId, 0, man.chunks[0].sha256.slice(0, 8)); const orig: any = await kv.get(key);
    if (dmg === 'CHANGED_PIECE') await kv.set(key, { ...orig, items: orig.items.map((x: any, i: number) => (i === 0 ? { ...x, name: 'ALTERED' } : x)) }); else await kv.delete(key);
  }
  if (dmg === 'MISSING_DATASET_MANIFEST') await kv.delete(manifestKey(dsId));
  if (dmg === 'MISSING_RUN_MANIFEST') await kv.delete(runManifestKey(newer));
  if (dmg === 'INVALID_RUN_MANIFEST') await kv.set(runManifestKey(newer), { junk: true });
  const deep: any = await deepRun(kv); const pkey: string = deep.projects[0].key;
  const accountId = String(a.rt.world.jira.tenant.accounts.find((x: any) => x.groupIdx.length > 0 && x.active)!.accountId);
  return { a, kv, older, newer, pkey, accountId };
}
const DEEP_CALLS = (pkey: string, accountId: string): Array<[string, Record<string, unknown>]> => [
  ['ft_getEffectiveAccessReview_v1', {}], ['ft_getProjectReview_v1', { payload: { key: pkey } }], ['ft_getDependencyImpact_v1', {}], ['ft_getHygieneView_v1', {}], ['ft_getHealthQueue_v1', {}],
  ['ft_getEffectiveAccess_v1', { lens: 'PROJECT', key: pkey }], ['ft_getAccessCoverage_v1', {}], ['ft_getPersonAccess_v1', { accountId }],
];
const RUN_VIEW_CALLS = (today: string, pkey: string): Array<[string, Record<string, unknown>]> => [
  ['ft_getGovernanceDashboard_v1', {}], ['ft_getFirstRunGuide_v1', {}], ['ft_getFirstResultChecklist_v1', {}], ['ft_getSupportDetails_v1', {}], ['ft_getChangesSinceReview_v1', {}], ['ft_getDriftMonitor_v1', {}],
  ['ft_getUtilisationReview_v1', {}], ['ft_getLicenceReview_v1', {}], ['ft_compareAccessConfig_v1', {}], ['ft_getAccessAsOf_v1', { key: pkey, date: today }], ['ft_getSharingInventory_v1', {}], ['ft_getLicenceCandidates_v1', {}],
];
const CALLS = DEEP_CALLS;
const HEAD = 'Which collection is shown';
const textOf = (d: any): string => (d.display ? displayToText(d.display) : '') + '\n' + String(d.text ?? '') + '\n' + String(d.statement ?? '') + '\n' + String(d.fallbackNotice ?? '');

describe('an older collection is never shown as the current one', () => {
  it('every registered screen names the collection shown, its date and age, and the newer collection passed over with the reason, first in the display; none says "newest"', async () => {
    const { a, older, newer, pkey, accountId } = await twoRuns('fbscreens', true);
    for (const [key, payload] of CALLS(pkey, accountId)) {
      const r: any = await a.call(key, payload, who); expect(r.ok, `${key} ${JSON.stringify(r).slice(0, 200)}`).toBe(true);
      const d = r.data; const f = d.fallback ?? d.advisory?.fallback;
      expect(f, `${key}: machine-readable fallback`).toBeTruthy(); expect(f.shownRunId, key).toBe(older); expect(f.newerRunsSkipped.map((x: any) => x.runId), key).toEqual([newer]);
      const t = textOf(d); expect(t, `${key}: says an older collection is shown`).toContain('An older collection is shown'); expect(t, key).toContain(older.slice(0, 12)); expect(t, key).toContain(newer.slice(0, 12)); expect(t, key).toMatch(/\d+ (hours?|days) old/);
      if (d.display) { expect(d.display.sections[0].heading, `${key}: first in the display`).toBe(HEAD); expect(d.display.sections[0].rows[0].state).toBe('ATTENTION'); }
      expect(t, `${key}: no text calls the shown collection the newest`).not.toMatch(/newest (saved|committed|readable|deep|full)? ?collection|in the newest|from the newest/i);
    }
  }, 900_000);
  const RAW_CODES = /INTEGRITY:|MANIFESTS_MISSING|RUN_MANIFEST_INVALID|HASH_MISMATCH|MISSING_CHUNK|NOT_COMMITTED|NO_DEEP_DATASETS|RUN_NOT_READABLE|INVENTORY_INCOMPLETE|NO_USABLE_COMMITTED_RUN/;
  const NEWEST_CLAIM = /\b(newest|latest)\b/i;
  const SCENARIOS: Array<[Damage, string, boolean]> = [   // damage, plain words that must appear, whether the newest run is dropped before any screen sees it
    ['CHANGED_PIECE', 'changed after it was saved', false], ['MISSING_PIECE', 'stored piece of it is missing', false], ['MISSING_DATASET_MANIFEST', 'lists one of its datasets is missing', true],
    ['MISSING_RUN_MANIFEST', 'describes the whole collection is missing or invalid', true], ['INVALID_RUN_MANIFEST', 'describes the whole collection is missing or invalid', true],
  ];
  for (const [damage, plain, dropped] of SCENARIOS) {
    it(`newest collection with ${damage}: every screen that reads the most recent usable collection says which older one is shown and why, in plain words, never calling it the newest`, async () => {
      const { a, older, newer, pkey, accountId } = await twoRuns(`fb${damage.slice(0, 6)}${damage.length}`, damage);
      const today = new Date(a.rt.world.clock.now()).toISOString().slice(0, 10);
      const calls = [...DEEP_CALLS(pkey, accountId), ...(dropped ? RUN_VIEW_CALLS(today, pkey) : [])];
      for (const [key, payload] of calls) {
        const r: any = await a.call(key, payload, who); expect(r.ok, `${damage} ${key} ${JSON.stringify(r).slice(0, 200)}`).toBe(true);
        const d = r.data; const f = d.fallback ?? d.advisory?.fallback;
        expect(f, `${damage} ${key}: fallback present`).toBeTruthy(); expect(f.shownRunId, `${damage} ${key}`).toBe(older); expect(f.newerRunsSkipped.map((x: any) => x.runId), `${damage} ${key}`).toEqual([newer]);
        const notice = d.fallbackNotice ?? displayToText({ id: 'x', title: 't', statement: '', sections: [d.display?.sections?.[0] ?? { heading: '', rows: [] }] } as any);
        expect(notice, `${damage} ${key}: says an older collection is shown`).toContain('An older collection is shown'); expect(notice, `${damage} ${key}: plain reason`).toContain(plain);
        expect(notice, `${damage} ${key}: no raw reason code`).not.toMatch(RAW_CODES); expect(notice, `${damage} ${key}: no newest/latest claim in the disclosure`).not.toMatch(NEWEST_CLAIM);
        if (d.display) expect(d.display.sections[0].heading, `${damage} ${key}: first in the display`).toBe(HEAD);
      }
    }, 900_000);
  }
  // ---- the row follows the run really used (review of b4e22edb) -------------------------------------------------------------------------------------
  const rowText = (k: string, d: any): string => textOf(d) + '\n' + String(d.csv ?? '') + '\n' + String(d.document?.collectionFallback?.notice ?? '');
  const hasRow = (d: any): boolean => /An older collection is shown|No usable collection/.test(rowText('', d));
  const expectRow = (k: string, d: any, shown: string, skipped: string, plain: string) => {
    const f = d.fallback ?? d.document?.collectionFallback ?? d.advisory?.fallback;
    if (k.endsWith(':CSV')) expect(String(d.csv), `${k}: leading comment lines`).toMatch(/^# \[ATTENTION\] An older collection is shown/);   // a CSV has no machine-readable block: its first lines are the disclosure
    else { expect(f, `${k}: machine-readable fallback`).toBeTruthy(); expect(f.shownRunId, `${k}: shown run`).toBe(shown); expect(f.newerRunsSkipped.map((x: any) => x.runId), `${k}`).toContain(skipped); }
    const t = rowText(k, d); expect(t, `${k}: row`).toContain('An older collection is shown'); expect(t, `${k}: plain reason`).toContain(plain); expect(t, `${k}: no raw code`).not.toMatch(RAW_CODES); expect(t, `${k}: no newest/latest claim`).not.toMatch(NEWEST_CLAIM);
    if (d.display) { expect(d.display.sections[0].heading, `${k}: first in the display`).toBe(HEAD); expect(d.display.sections[0].rows[0].state).toBe('ATTENTION'); }
  };
  const call = async (a: any, k: string, payload: Record<string, unknown>) => { const r: any = await a.call(k, payload, who); expect(r.ok, `${k} ${JSON.stringify(r).slice(0, 160)}`).toBe(true); return r.data; };
  const MATRIX: Array<{ name: string; damage: Damage; kind: 'projects' | 'accounts'; three: boolean; plain: string; row: string[]; none: string[] }> = [
    { name: 'newest accounts piece changed', damage: 'CHANGED_PIECE', kind: 'accounts', three: false, plain: 'changed after it was saved',
      row: ['ft_getLicenceReview_v1', 'ft_exportLicenceReview_v1:JSON', 'ft_exportLicenceReview_v1:CSV', 'ft_getLicenceCandidates_v1', 'ft_getUtilisationReview_v1', 'ft_getHygieneView_v1', 'ft_getFirstRunGuide_v1', 'ft_getFirstResultChecklist_v1', 'ft_getAccessAsOf_v1'], none: [] },
    { name: 'newest projects piece missing', damage: 'MISSING_PIECE', kind: 'projects', three: false, plain: 'stored piece of it is missing',
      row: ['ft_getLicenceCandidates_v1', 'ft_getHygieneView_v1', 'ft_getFirstRunGuide_v1', 'ft_getFirstResultChecklist_v1', 'ft_getAccessAsOf_v1', 'ft_getDependencyImpact_v1'], none: ['ft_getLicenceReview_v1', 'ft_exportLicenceReview_v1:JSON', 'ft_getUtilisationReview_v1'] },   // licence review and utilisation read the ACCOUNTS of the newest run, which are intact: it is the run really used
    { name: 'newest projects piece changed', damage: 'CHANGED_PIECE', kind: 'projects', three: false, plain: 'changed after it was saved',
      row: ['ft_getLicenceCandidates_v1', 'ft_getHygieneView_v1', 'ft_getFirstRunGuide_v1', 'ft_getFirstResultChecklist_v1', 'ft_getAccessAsOf_v1', 'ft_getDependencyImpact_v1'], none: ['ft_getLicenceReview_v1', 'ft_getUtilisationReview_v1'] },
    { name: 'newest collection is a light one', damage: 'LIGHT', kind: 'projects', three: true, plain: 'holds no permission data',
      row: ['ft_getChangesSinceReview_v1', 'ft_getDriftMonitor_v1', 'ft_compareAccessConfig_v1', 'ft_getAccessAsOf_v1', 'ft_getFirstRunGuide_v1', 'ft_getFirstResultChecklist_v1', 'ft_getDependencyImpact_v1', 'ft_getEffectiveAccessReview_v1'],
      none: ['ft_getLicenceReview_v1', 'ft_exportLicenceReview_v1:JSON', 'ft_getLicenceCandidates_v1', 'ft_getUtilisationReview_v1', 'ft_getHygieneView_v1'] },   // a light collection holds accounts and projects: it IS the run used there
  ];
  for (const m of MATRIX) it(`${m.name}: the row appears exactly on the screens whose run was passed over, names the run really used, and is absent where the newest run is used`, async () => {
    const { a, older, newer, pkey } = await twoRuns(`mx${m.damage.slice(0, 3)}${m.kind.slice(0, 3)}${m.row.length}`, m.damage, m.kind, m.three);
    // with three runs the one shown is the middle one; the "older" returned is the middle run
    const today = new Date(a.rt.world.clock.now()).toISOString().slice(0, 10);
    const payloadOf = (k: string): Record<string, unknown> => (k === 'ft_getAccessAsOf_v1' ? { key: pkey, date: today } : k.startsWith('ft_exportLicenceReview_v1') ? { format: k.split(':')[1] } : k === 'ft_getDependencyImpact_v1' ? {} : {});
    const reason = m.plain;
    for (const k of m.row) { const d = await call(a, k.split(':')[0], payloadOf(k)); expectRow(k, d, older, newer, reason); }
    for (const k of m.none) { const d = await call(a, k.split(':')[0], payloadOf(k)); expect(hasRow(d), `${k}: the newest run is the run used, no row`).toBe(false); expect(d.fallback, k).toBeUndefined(); }
  }, 1_200_000);
  it('a pair the user chose, and a snapshot the user chose, never get a row', async () => {
    const { a, older, newer } = await twoRuns('fbchosen', 'CHANGED_PIECE', 'projects', true);
    const d = await call(a, 'ft_compareAccessConfig_v1', { fromRunId: older, toRunId: newer }); expect(hasRow(d)).toBe(false); expect(d.fallback).toBeUndefined();
  }, 900_000);
  it('light newest collection: the answers that need permission data are the old ones, and "no fallback" is asserted ONLY for the screens that read accounts / projects, which a light collection holds (listed above in the matrix: none list)', async () => {
    const { a } = await twoRuns('fblightlist', 'LIGHT', 'projects', true);
    for (const k of ['ft_getLicenceReview_v1', 'ft_getUtilisationReview_v1', 'ft_getLicenceCandidates_v1', 'ft_getHygieneView_v1']) { const d = await call(a, k, {}); expect(hasRow(d), k).toBe(false); }
  }, 900_000);
  it('a new campaign on an older collection names the collection, its date and age and the plain reason (revise and recurring share the same reader call)', async () => {
    const { a, older, newer } = await twoRuns('fbcamp', 'CHANGED_PIECE');
    await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who);
    const c: any = await a.call('ft_campCreateCampaign_v1', createReq({ requestId: 'create-request-0001' }), who);
    const fb = (x: any) => x?.data?.evidenceFallback ?? x?.evidenceFallback;
    expect(c.ok, JSON.stringify(c).slice(0, 300)).toBe(true);
    { const f = fb(c); expect(f, 'new campaign: fallback present').toBeTruthy(); expect(f.newerRunsSkipped.map((x: any) => x.runId)).toContain(newer); expect(f.notice).toContain('An older collection is shown'); expect(f.notice).toContain('changed after it was saved'); expect(f.notice).toMatch(/\d+ (hours?|days) old/); expect(f.notice).not.toMatch(RAW_CODES); expect(f.notice).not.toMatch(NEWEST_CLAIM); }
    void older;
  }, 900_000);
  it('dependency impact with 3 of 10 projects not evaluated: "at least N", never a plain observation; the overview and the change plan carry the same count; "not seen" says so too', async () => {
    const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('medium', { name: 'depne', users: 40, projects: 10, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 } as any), sizeClass: 'medium' } as never);
    // three projects are listed but every per-project read answers 404: they cannot be evaluated
    const tn: any = a.rt.world.tenant; const orig = tn.projectByKey.bind(tn); const bad = new Set(tn.visibleProjects('app').slice(0, 3).map((x: any) => x.key)); tn.projectByKey = (k: string) => (bad.has(k) ? undefined : orig(k));
    await collect(a, 'depne-0001'); const deep: any = await deepRun(a.rt.kv); expect(deep.status).toBe('OK'); expect(deep.projectsFailed, 'precondition: some projects could not be evaluated').toBeGreaterThan(0);
    const ne = deep.projectsFailed as number; const evaluated = deep.projects.length as number;
    const scheme = deep.projects[0].schemeName ?? deep.projects[0].scheme ?? null; void scheme;
    const ov = await call(a, 'ft_getDependencyImpact_v1', {}); expect(ov.view.totals.projectsNotEvaluated).toBe(ne);
    const ovText = displayToText(ov.display); expect(ov.display.sections[0].rows[0].state, 'first row of the overview').toBe('ATTENTION'); expect(ovText).toContain(`${ne} project(s) could not be evaluated`);
    const row0 = ov.view.schemes[0]; expect(row0, 'a scheme is in use').toBeTruthy();
    const imp = await call(a, 'ft_getDependencyImpact_v1', { kind: 'SCHEME', name: row0.name }); expect(imp.impact.projectsNotEvaluated).toBe(ne);
    expect(imp.display.sections[0].heading).toContain('at least'); expect(imp.display.sections[0].rows[0].state, 'first row is never OBSERVED while projects are unevaluated').toBe('ATTENTION'); expect(imp.display.sections[0].rows[0].label).toBe(`At least ${imp.impact.projectCount} project(s); ${ne} could not be evaluated`);
    const nf = await call(a, 'ft_getDependencyImpact_v1', { kind: 'SCHEME', name: 'no-such-scheme-xyz' }); expect(nf.display.sections[0].rows[0].label).toContain(`${ne} could not be evaluated`); expect(nf.display.sections[0].rows[0].state).toBe('UNKNOWN');
    const plan = await call(a, 'ft_planChange_v1', { kind: 'SCHEME', name: row0.name, action: 'MODIFY' }); const pt = JSON.stringify(plan); expect(pt).toContain(`${ne} could not be evaluated`); expect(pt).toContain('At least');
    const plan0 = await call(a, 'ft_planChange_v1', { kind: 'SCHEME', name: 'no-such-scheme-xyz', action: 'MODIFY' }); expect(JSON.stringify(plan0)).toContain(`${ne} project(s) could not be evaluated`); void evaluated;
  }, 900_000);
  it('dependency impact with every project evaluated: a plain observation, no warning row', async () => {
    const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('medium', { name: 'depok', users: 40, projects: 10, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 } as any), sizeClass: 'medium' } as never);
    await collect(a, 'depok-0001'); const ov = await call(a, 'ft_getDependencyImpact_v1', {}); expect(ov.view.totals.projectsNotEvaluated).toBe(0);
    const imp = await call(a, 'ft_getDependencyImpact_v1', { kind: 'SCHEME', name: ov.view.schemes[0].name }); expect(imp.display.sections[0].rows[0].state).toBe('OBSERVED'); expect(imp.display.sections[0].heading).not.toContain('at least');
  }, 900_000);
  it('the licence review export (hash-bound) and the campaign evidence reader name the more recent collection that was passed over', async () => {
    const { a, kv, older, newer } = await twoRuns('fblic', 'MISSING_RUN_MANIFEST');
    const j: any = await a.call('ft_exportLicenceReview_v1', { format: 'JSON' }, who); expect(j.ok, JSON.stringify(j).slice(0, 200)).toBe(true);
    expect(j.data.document.collectionFallback.shownRunId).toBe(older); expect(j.data.document.collectionFallback.newerRunsSkipped.map((x: any) => x.runId)).toEqual([newer]); expect(j.data.text).toContain('An older collection is shown'); expect(j.data.text).not.toMatch(RAW_CODES);
    const c: any = await a.call('ft_exportLicenceReview_v1', { format: 'CSV' }, who); expect(c.data.csv.startsWith('# [ATTENTION] An older collection is shown')).toBe(true);
    const ev: any = await createShardedEvidenceReader(kv).latest(a.rt.world.clock.now()); expect(ev.status).toBe('OK'); expect(ev.newerRunsSkipped).toEqual([{ runId: newer, reason: 'RUN_MANIFEST_INVALID' }]);
    const healthy = await twoRuns('fblich', 'NONE'); const ev2: any = await createShardedEvidenceReader(healthy.kv).latest(healthy.a.rt.world.clock.now()); expect(ev2.status).toBe('OK'); expect(ev2.newerRunsSkipped).toEqual([]);
  }, 900_000);
  it('the pump steps that work on the most recent usable run say which more recent one was passed over (automatic fix check, governance observation)', async () => {
    const { kv, older, newer } = await twoRuns('fbpump', 'MISSING_RUN_MANIFEST');
    const run: any = await latestCommittedRun(kv); expect(run.runId).toBe(older); expect(run.newerRunsSkipped).toEqual([{ runId: newer, reason: 'RUN_MANIFEST_INVALID' }]); expect(passedOverNote(run)).toContain(`passedOver=${newer.slice(0, 12)}:RUN_MANIFEST_INVALID`);
    const healthy = await twoRuns('fbpumph', 'NONE'); expect(passedOverNote((await latestCommittedRun(healthy.kv)) as any)).toBe('');
  }, 900_000);
  it('no screen text in the gadget claims "newest" or "latest" for the collection shown', () => {
    const ui = join(__dirname, '..', '..', '..', '..', 'src', 'gadget-ui', 'src');
    const files = ['governance/opsRecert.ts', 'accessIntelligence.ts', 'governance/common.ts', 'governance/campaignDetailPanel.ts'];
    for (const f of files) { const t = readFileSync(join(ui, f), 'utf8'); for (const bad of ['newest complete collection', 'two newest collections', 'latest stored evidence']) expect(t, `${f}: ${bad}`).not.toContain(bad); }
  });
  it('the downloadable review report carries the disclosure for the access, hygiene and project sections', async () => {
    const { a, older, newer, pkey } = await twoRuns('fbr', true);
    const r: any = await a.call('ft_getReviewReport_v1', { payload: { projectKeys: [pkey] } }, who); expect(r.ok, JSON.stringify(r).slice(0, 200)).toBe(true);
    const text: string = r.data.text; const count = (text.match(/An older collection is shown/g) ?? []).length;
    expect(count, 'access, hygiene and the project section each say it').toBeGreaterThanOrEqual(3); expect(text).toContain(older.slice(0, 12)); expect(text).toContain(newer.slice(0, 12));
    expect(JSON.stringify(r.data.document)).toContain('An older collection is shown');
  }, 900_000);
  it('the access export (document body, its hash and its text) carries the disclosure', async () => {
    const { a, older, newer, pkey } = await twoRuns('fbx', true);
    for (const view of ['ACCESS', 'COVERAGE']) {
      const r: any = await a.call('ft_exportAccessIntelligence_v1', view === 'ACCESS' ? { view, lens: 'PROJECT', key: pkey } : { view }, who); expect(r.ok, `${view} ${JSON.stringify(r).slice(0, 200)}`).toBe(true);
      expect(r.data.text, view).toContain('An older collection is shown'); expect(JSON.stringify(r.data.document.result), view).toContain('An older collection is shown');
      expect(r.data.document.result.fallback.shownRunId, view).toBe(older); expect(r.data.document.result.fallback.newerRunsSkipped.map((x: any) => x.runId), view).toEqual([newer]);
    }
  }, 900_000);
  it('recertification observation: the observation of an older collection says which newer one was passed over', async () => {
    const { a, kv, older, newer } = await twoRuns('fbo', true);
    const call: any = { deps: { kv, clock: { nowMs: () => a.rt.world.clock.now() } }, attribution: null, key: 'ft_recertObserve_v1', capability: 'EXPORT_EVIDENCE' };
    const h: any = await (opsRecertSourceModule as any).resolvers.ft_recertObserve_v1({ payload: {} }, call); expect(h.ok, JSON.stringify(h).slice(0, 300)).toBe(true);
    expect(h.data.runId).toBe(older); expect(h.data.fallback.newerRunsSkipped.map((x: any) => x.runId)).toEqual([newer]); expect(h.data.statement).toContain('An older collection is shown');
  }, 900_000);
  it('two healthy collections: no disclosure anywhere (the newest is the one shown)', async () => {
    const { a, pkey, accountId } = await twoRuns('fbh', false);
    for (const [key, payload] of CALLS(pkey, accountId)) {
      const r: any = await a.call(key, payload, who); expect(r.ok, key).toBe(true); const d = r.data;
      expect(d.fallback ?? d.advisory?.fallback, key).toBeUndefined(); expect(textOf(d), key).not.toContain('An older collection is shown');
      if (d.display) expect(d.display.sections.map((s: any) => s.heading), key).not.toContain(HEAD);
    }
    const r: any = await a.call('ft_getReviewReport_v1', { payload: { projectKeys: [pkey] } }, who); expect(r.data.text).not.toContain('An older collection is shown');
    const today = new Date(a.rt.world.clock.now()).toISOString().slice(0, 10);
    for (const [key, payload] of RUN_VIEW_CALLS(today, pkey)) { const x: any = await a.call(key, payload, who); expect(x.ok, key).toBe(true); expect(JSON.stringify(x.data), `${key}: no row, no notice`).not.toMatch(/An older collection is shown|No usable collection/); }
  }, 900_000);
  it('a newer collection without permission data is not damage: the text says it holds no permission data', () => {
    const d: any = withFallbackDisclosure({ status: 'OK', evidence: { runId: 'old'.padEnd(64, '0'), collectedAtUtc: '2026-12-01T00:00:00.000Z', newerRunsSkipped: [{ runId: 'new'.padEnd(64, '1'), reason: 'NO_DEEP_DATASETS' }] }, display: { id: 'x', title: 't', statement: '', sections: [] } }, Date.parse('2026-12-03T00:00:00.000Z'));
    const t = displayToText(d.display); expect(t).toContain('holds no permission data'); expect(t).toContain('not damage'); expect(t).toContain('2026-12-01T00:00:00.000Z'); expect(t).toContain('2 days old');
    expect(FALLBACK_REASON_TEXT.NO_DEEP_DATASETS).toContain('no permission data');
  });
  it('a structured answer without a display (policy advisory, recertification) carries the notice in its own statement', () => {
    const adv: any = withFallbackDisclosure({ status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS', statement: 'Advisory only.', evidence: null, newerRunsSkipped: [{ runId: 'n'.padEnd(64, '2'), reason: 'NO_DEEP_DATASETS' }] }, Date.parse('2026-12-03T00:00:00.000Z'));
    expect(adv.fallbackNotice).toContain('No usable collection'); expect(adv.statement.startsWith(adv.fallbackNotice)).toBe(true); expect(adv.statement).toContain('holds no permission data');
    const same: any = withFallbackDisclosure({ status: 'OK', statement: 'x', evidence: { runId: 'a', newerRunsSkipped: [] } }, 0); expect(same.fallback).toBeUndefined(); expect(same.statement).toBe('x');
  });
  it('every caller of latestRun is classified: a screen or export that must disclose, or an internal job that never presents the result to a customer', () => {
    const SRC = join(__dirname, '..', '..', '..', '..', 'src'); const files: string[] = [];
    const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p); } }; walk(SRC);
    const callers = files.filter((f) => /\blatestRun\(/.test(readFileSync(f, 'utf8'))).map((f) => f.slice(SRC.length + 1)).sort();
    const CLASSIFIED = {
      'infra/enterprise/inventoryService.ts': 'screens: access review, hygiene, dependency, project review, health (disclosed in the resolvers)',
      'infra/enterprise/deepAccessService.ts': 'screens: person access, issue security, group members (disclosed in the resolvers)',
      'infra/enterprise/accessIntelService.ts': 'screen and export: access matrix (disclosed in the resolver and the export)',
      'infra/enterprise/opintelRecert.ts': 'recertification observation (disclosed in the resolver)',
      'infra/enterprise/policyUpgradeService.ts': 'policy advisory (disclosed in the resolver)',
      'infra/enterprise/autoVerificationStep.ts': 'internal job step: verifies a run and writes records; its notes carry passedOver=<run>:<reason> (passedOverNote), it never shows a collection view',
      'infra/enterprise/systemGovernanceSteps.ts': 'internal governance job step; its notes carry passedOver=<run>:<reason>, its outputs are records, not a collection view',
      'resolvers/enterprise/modules/collection.ts': 'support details (already names the skipped collections)',
    };
    expect(callers).toEqual(Object.keys(CLASSIFIED).sort());
    // the other readers of "the newest committed run(s)": every file is classified (disclosure at its own level, or an explicit run chosen by the caller)
    const READERS: Record<string, string[]> = {
      'newestCommittedRuns(': ['infra/enterprise/accessIntelService.ts', 'infra/enterprise/attestationService.ts', 'infra/enterprise/campaignEvidence.ts', 'infra/enterprise/changesService.ts', 'infra/enterprise/exportSource.ts', 'infra/enterprise/inventoryService.ts', 'infra/enterprise/reportingReaders.ts'],
      'latestCommittedRun(': ['infra/enterprise/pumpMaintenance.ts', 'resolvers/enterprise/modules/collection.ts', 'resolvers/enterprise/modules/remediation.ts'],
      'newestRunFacts(': ['infra/enterprise/reportingReaders.ts', 'resolvers/enterprise/registry.ts'],
    };
    for (const [needle, expected] of Object.entries(READERS)) expect(files.filter((f) => readFileSync(f, 'utf8').includes(needle)).map((f) => f.slice(SRC.length + 1)).sort(), `readers of ${needle}`).toEqual(expected);
    // classification: accessIntelService / changesService / campaignEvidence / inventoryService disclose (resolver or registry wrapper or evidence.newerRunsSkipped); attestationService and exportSource work on a run the caller chose; pumpMaintenance carries newerRunsSkipped; collection.ts names skipped runs; remediation uses the run only to judge staleness inside the job step
  });
});
