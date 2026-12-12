/**
 * The scripted SYNTH-OPS evaluation run (R77): drives the shipped read-side flow and the candidate journeys over the SYNTHETIC dataset through the REAL registered resolvers (acceptance world) and the REAL
 * ops-journey resolvers (journey world), and returns a deterministic transcript (no timestamps, no generated ids that depend on the clock). Test support only: no network, no customer data.
 * Every number in the transcript is read back from the generator or from a resolver response; the run ASSERTS that the two agree. Every section is labelled SYNTHETIC.
 */
import { expect } from 'vitest';
import { makeAcceptance } from '../runtime/acceptanceWorld.mts';
import { collectInventoryAll } from '../runtime/inventoryHelpers.mts';
import { journeyWorld } from '../r77/journeyWorld.mts';
import { EFFECTS_HASH } from '../../../src/domain/enterprise/writes/trashField';
import { generateSynthOps, readBack, fakeFieldRows, fakeTrashedRows, journeyJiraOf, SYNTH_OPS_TARGETS as T, CAPTURE_T0, CAPTURE_T1, type SynthOps } from './synthOps.mts';

const who = { accountId: 'SYN_admin' };
const WEEK = 7 * 86_400_000;

export async function evaluationRun(ds: SynthOps = generateSynthOps()): Promise<string[]> {
  const out: string[] = []; const say = (s = '') => out.push(s); const rb = readBack(ds);
  const full = async (a: any, req: string) => { let r: any; for (let i = 0; i < 400; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(r?.data?.job?.state === 'WAITING_QUOTA' ? 600_000 : 30_000); } expect(r.data.job.state).toBe('COMMITTED'); return r.data.job.jobId as string; };
  say(`SYNTHETIC EVALUATION RUN  seed=${ds.seed}  dataset=${ds.digest.slice(0, 16)}`);
  say('Everything below is generated test data. No customer data, no network. Counts are read back from the generator and compared with what the product reports.');
  say(); say('GENERATED (read back from the generator)');
  for (const [k, v] of Object.entries(rb.t0)) say(`  T0 ${k}: ${v}`);
  for (const [k, v] of Object.entries(rb.t1)) if ((rb.t0 as any)[k] !== v) say(`  T1 ${k}: ${v}   (T0: ${(rb.t0 as any)[k]})`);
  say(`  drift removedObjects: ${rb.drift.removedObjects}   changedAttributes: ${rb.drift.changedAttributes}   widenedBetweenCaptures: ${rb.drift.widenedBetweenCaptures}`);
  expect(rb.t0).toMatchObject({ users: T.users, projects: T.projects, customFields: T.customFields, unusedFields: T.unusedFields, duplicateNamePairs: T.duplicateNamePairs, permissionSchemes: T.permissionSchemes, schemesWithAnyoneGrant: T.schemesWithAnyoneGrant, roleActors: T.roleActors, staleRoleActors: T.staleRoleActors });
  expect(rb.drift).toMatchObject({ removedObjects: T.removedObjects, changedAttributes: T.changedAttributes, widenedBetweenCaptures: T.widenedBetweenCaptures });

  // ---------------------------------------------------------------- Part A: the shipped read-side flow, capture T0
  say(); say(`PART A  shipped read-side flow on capture T0 (${CAPTURE_T0.slice(0, 10)})  [SYNTHETIC]`);
  const a = makeAcceptance({ identity: 'ON', tenant: ds.t0.tenant as never }); const jira = a.rt.world.jira;
  jira.fieldData.fields = fakeFieldRows(ds.t0); jira.fieldData.trashed = fakeTrashedRows(ds.t0);
  const run0 = await full(a, 'synth-full-0001');
  const c1 = (await collectInventoryAll(a, 'synth-snap-0001')).last; expect(c1.data, JSON.stringify(c1).slice(0, 300)).toMatchObject({ status: 'CREATED', seq: 1, fieldsState: 'COMPLETE' });
  const s1 = (await a.call('ft_getInventorySnapshot_v1', {}, who)).data;
  expect(s1.snapshot.fields.readCount).toBe(rb.t0.customFields);
  const dup1 = s1.candidates.duplicateNameCandidates.length; const noScreen1 = s1.candidates.noScreenCandidates.length;
  say(`  1 collect      the inventory snapshot has ${s1.snapshot.fields.readCount} custom fields (state ${s1.snapshot.fields.state}; generated ${rb.t0.customFields})`);
  say(`  2 findings     duplicate-name candidates: ${dup1} (generated pairs: ${rb.t0.duplicateNamePairs});  on no screen: ${noScreen1} (generated unused: ${rb.t0.unusedFields})`);
  expect(dup1).toBe(rb.t0.duplicateNamePairs); expect(noScreen1).toBe(rb.t0.unusedFields);
  const acc0 = (await a.call('ft_getEffectiveAccessReview_v1', {}, who)).data;
  say(`  3 access       effective-access review status ${acc0.status}; findings: ${acc0.findings.map((f: any) => f.id).join(', ') || 'none'}`);
  const open = await a.call('ft_exportOpen_v1', { runRef: run0 }, who); expect(open.ok, JSON.stringify(open).slice(0, 200)).toBe(true);
  const { assembleExport } = await import('../../../src/domain/enterprise/reporting/exportAssembler');
  const { webcrypto } = await import('node:crypto'); const hasher = { sha256Hex: async (b: Uint8Array) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
  const exp: any = await assembleExport({ plan: open.data.plan ?? open.data, hasher, fetchPage: async (q: { planHash: string; pageIndex: number }) => { const res = await a.call('ft_exportPage_v1', { runRef: run0, planHash: q.planHash, pageIndex: q.pageIndex }, who); return res.ok ? { ok: true, data: res.data } : { ok: false, code: res.code ?? 'ERR', message: res.message } as never; } });
  expect(exp.status).toBe('COMPLETE');
  process.env.FT_VERIFY_NO_MAIN = '1'; const ver: any = await import('../../../tools/verify_evidence_pack.mjs'); const zip = Buffer.from(exp.zip);
  const good = ver.verifyPack(zip); const bad = Buffer.from(zip); bad[Math.floor(bad.length / 2)] ^= 1; const neg = ver.verifyPack(bad);
  say(`  4 export       evidence pack assembled (${exp.status}); offline verification: ${good.ok ? 'PASS' : 'FAIL'}`);
  say(`  5 negative     one byte changed: offline verification ${neg.ok ? 'PASS (unexpected)' : 'FAIL (expected)'}`);
  expect(good.ok, good.failures?.join()).toBe(true); expect(neg.ok).toBe(false);

  // ---------------------------------------------------------------- Part B1: drift between the two captures
  say(); say(`PART B  candidate journeys  [SYNTHETIC]`);
  say(`  B1 drift       capture T1 (${CAPTURE_T1.slice(0, 10)}): the site changed 7 days later`);
  jira.setTenant(ds.t1.tenant); jira.fieldData.fields = fakeFieldRows(ds.t1); jira.fieldData.trashed = fakeTrashedRows(ds.t1);
  await a.rt.world.advance(WEEK); await full(a, 'synth-full-0002');
  const c2 = (await collectInventoryAll(a, 'synth-snap-0002')).last; expect(c2.data).toMatchObject({ status: 'CREATED', seq: 2, fieldsState: 'COMPLETE' });
  const d = (await a.call('ft_diffInventory_v1', { fromSeq: 1, toSeq: 2 }, who)).data; expect(d.fields.status).toBe('COMPARED');
  say(`                 fields removed: ${d.fields.removed.length} (generated ${rb.drift.removedObjects});  changed: ${d.fields.changed.length} (generated ${rb.drift.changedAttributes});  added: ${d.fields.added.length}`);
  expect(d.fields.removed.length).toBe(rb.drift.removedObjects); expect(d.fields.changed.length).toBe(rb.drift.changedAttributes);
  expect(acc0.findings.map((f: any) => f.id)).not.toContain('PUBLIC_PROJECT_ACCESS');
  const dm = (await a.call('ft_getDriftMonitor_v1', {}, who)).data; expect(dm.status, JSON.stringify(dm).slice(0, 300)).toBe('COMPARED');
  say(`                 access drift monitor: ${dm.status}; widened ${dm.summary.widened}, added ${dm.summary.added}, removed ${dm.summary.removed}, changed ${dm.summary.changed} (generated widened projects ${rb.drift.widenedBetweenCaptures}). ${dm.limitations.find((l: string) => /who made a change/.test(l)) ?? ''}`);
  expect(dm.summary.widened + dm.summary.added + dm.summary.changed).toBeGreaterThan(0);
  const acc1 = (await a.call('ft_getEffectiveAccessReview_v1', {}, who)).data;
  expect(acc1.findings.map((f: any) => f.id)).toContain('PUBLIC_PROJECT_ACCESS');
  say(`  B2 access      review at T1: ${acc1.findings.map((f: any) => f.id).join(', ') || 'none'}  (remediation of an anyone grant is review-only: no write path is shipped for permission schemes)`);
  const hq = (await a.call('ft_getHealthQueue_v1', {}, who)).data;
  say(`  B3 health      work queue items: ${hq.items.length}; ${hq.statement}`);

  // ---------------------------------------------------------------- Part B4: governed clean-up (real ops-journey resolvers, same generated fields)
  const w = journeyWorld({ jira: journeyJiraOf(ds.t0) });
  const col = await w.invoke('ft_opsJourneyCollect_v1', {}); expect(col.ok, JSON.stringify(col).slice(0, 300)).toBe(true); const f = col.data.finding;
  const uniqueUnused = f.candidates.length; const reviewOnly = f.excluded.filter((e: any) => /DUPLICATE_GROUP_ALL_UNUSED/.test(e.reason)).length;
  const nm = (x: { name: string }) => x.name.trim().toLowerCase(); const unused0 = ds.t0.fields.filter((x) => x.screens === 0); const dupNames = new Set(ds.t0.fields.filter((x) => ds.t0.fields.filter((y) => nm(y) === nm(x)).length > 1).map(nm));
  const expCand = unused0.filter((x) => !dupNames.has(nm(x)) || ds.t0.fields.some((y) => nm(y) === nm(x) && y.screens > 0)).length; const expReview = unused0.filter((x) => dupNames.has(nm(x)) && !ds.t0.fields.some((y) => nm(y) === nm(x) && y.screens > 0)).length;
  expect([uniqueUnused, reviewOnly]).toEqual([expCand, expReview]);
  say(`  B4 clean-up    finding: ${uniqueUnused} candidates (generated: ${expCand}); ${reviewOnly} unused duplicates held for review only (generated: ${expReview}); ${f.identification}`);
  const pick = f.candidates[0].fieldId as string;
  const p = await w.invoke('ft_opsJourneyPropose_v1', { fieldId: pick, acknowledgeEffects: EFFECTS_HASH }, 1); expect(p.ok, JSON.stringify(p).slice(0, 300)).toBe(true);
  say(`     propose     ${p.data.impact.verdict}; ${p.data.recommendation.state}; platform writes so far: ${w.jira.posts.length}`);
  const ids = { changeId: p.data.view.changeId, recId: p.data.recommendation.recId };
  const self = await w.invoke('ft_opsJourneyApprove_v1', { ...ids, planHash: p.data.view.planHash }, 1); expect(self.ok).toBe(false);
  const ap = await w.invoke('ft_opsJourneyApprove_v1', { ...ids, planHash: p.data.view.planHash }, 2); expect(ap.ok).toBe(true);
  say(`     approve     proposer refused (${self.code ?? 'REFUSED'}); second administrator: ${ap.data.recommendation.state}`);
  const dry = await w.invoke('ft_opsJourneyExecute_v1', ids, 2); expect(dry.ok).toBe(true); expect(w.jira.posts).toHaveLength(0);
  say(`     dry run     would change ${dry.data.wouldTrash.length} field; platform writes: ${w.jira.posts.length}`);
  const ex = await w.invoke('ft_opsJourneyExecute_v1', { ...ids, mode: 'EXECUTE', confirm: { planHash: ap.data.view.planHash, effectsHash: EFFECTS_HASH, actions: ['TRASH_FIELD'], itemCount: 1, fieldIds: [pick] } }, 2); expect(ex.ok, JSON.stringify(ex).slice(0, 300)).toBe(true);
  say(`     execute     ${ex.data.recommendation.state}; counted as remediation: ${ex.data.recommendation.countsAsRemediation}`);
  const v = await w.invoke('ft_opsJourneyVerify_v1', ids, 1); expect(v.data.verified).toBe(true);
  say(`     verify      independent read: ${v.data.evidence.observedState}; ${v.data.recommendation.state}; counted as remediation: ${v.data.recommendation.countsAsRemediation}; automated rollback: ${v.data.evidence.rollback.automated}`);
  say(`  B5 restore     preview of a stored snapshot is NOT driven here: it is default OFF and its trust source is an owner decision (see the configuration-snapshot tests)`);
  say(); say('END OF SYNTHETIC EVALUATION RUN');
  return out;
}
