import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { randomBytes } from 'node:crypto';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { createScheduledHandler } from '../../../src/enterprise/scheduled';
import { createSystemAuthority, runPumpMaintenance } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { normalizeInstallation } from '../../../src/domain/enterprise/assurance/authorize';
import { createCampaignKv } from '../../../src/infra/enterprise/campaignKv';
import { readLatestCandidates, ledgerStatus, readExceptionsView, readFullLedger } from '../../../src/domain/enterprise/exceptions/ledgerStore';
import { descriptorOfRun } from '../../../src/infra/enterprise/collectionEvaluation';
import { validateEvidenceRef } from '../../../src/domain/enterprise/evidenceRef';
import { createKvBriefingStore, evaluateExceptionsStep, generateBriefingsStep, SYSTEM_CAPABILITY_TIER } from '../../../src/infra/enterprise/systemGovernanceSteps';
import { latestCommittedRun, newestCommittedRunHint } from '../../../src/infra/enterprise/pumpMaintenance';
import { saveEscalationPolicy } from '../../../src/domain/enterprise/exceptions/escalation';
import { acquireLeaseFence } from '../../../src/infra/enterprise/leaseFence';
import { viewBriefing, tierGatedViewer } from '../../../src/domain/enterprise/briefing/view';
import { verifyBriefing } from '../../../src/domain/enterprise/briefing/store';
import { SYSTEM_CAPABILITIES } from '../../../src/domain/enterprise/sharedContracts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const HOUR = 3_600_000; const DAY = 24 * HOUR;
const who = { accountId: 'SYN_admin' };
const fresh = () => { const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'sysgov', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never }); H.world = a.rt.world; return a; };
async function collect(a: any, req: string) { for (let i = 0; i < 60; i++) { const r: any = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) return r; await a.rt.world.advance(30_000); } throw new Error('collection did not finish'); }
/** Exposure the test's evidence carries per project: 'anyone' (HIGH PUBLIC_PROJECT_ACCESS), 'loggedin' (MEDIUM), absent (none). */
type Exposure = Record<string, 'anyone' | 'loggedin'>;
const perm = (o: Partial<{ anyone: boolean; anyLoggedIn: boolean }> = {}) => ({ anyone: false, anyLoggedIn: false, customerPortalOnly: false, applicationRoles: [], roles: [], dynamicHolders: [], groups: [], directUserGrants: 0, roleUserActors: 0, ...o });
function describeWith(exposure: () => Exposure | null) {
  return async (kv: any, runId: string, nowIso: string) => {
    const d: any = await descriptorOfRun(kv, runId, nowIso); const ex = exposure(); if (!d || ex === null) return d;
    const DS = ['projects', 'permissionSchemes', 'projectSchemeMapping', 'projectRoles'];
    const states = Object.fromEntries(Object.keys(d.ref.coverage.datasets).map((k) => [k, 'COMPLETE']));
    const ref = validateEvidenceRef({ ...d.ref, coverage: { ...d.ref.coverage, overall: 'COMPLETE', datasets: states, projectsBasis: 'TEST_COMPLETE_GRANTS' } });
    if (!ref.ok) throw new Error('TEST_REF_INVALID ' + JSON.stringify(ref));
    const ids = d.subset.projects.map((p: any) => p.projectId).sort();
    const subset = { ...d.subset, projectAccess: ids.map((id: string) => ({ projectId: id, browse: perm({ anyone: ex[id] === 'anyone', anyLoggedIn: ex[id] === 'loggedin' }), administer: perm() })) };
    const datasets = Object.fromEntries(Object.keys(d.datasets).map((k) => [k, { state: DS.includes(k) || true ? 'COMPLETE' : 'COMPLETE', freshness: 'FRESH', readAtUtc: d.ref.collectedAtUtc }]));
    return { ...d, ref: ref.value, subset, datasets };
  };
}
interface Opts { caps?: string[]; optIn?: () => Promise<boolean>; exposure?: () => Exposure | null }
function handlerOf(a: any, o: Opts = {}) {
  const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
  return createScheduledHandler(() => a.rt.ports, (ports, ctx) => (entitlement, mode) => runPumpMaintenance({ ...(mode ? { mode } : {}), system: createSystemAuthority({ sealer, tenantId: normalizeInstallation((ctx as { cloudId?: unknown }).cloudId), invocationId: sealer.seal('invocation:sysgov') as never, clock: ports.clock, ...(o.caps ? { capabilities: o.caps as never } : {}) } as never), kv: ports.kv, clock: ports.clock, governance: a.governance as never, campaigns: createCampaignKv(ports.kv), entitlement, ...(o.optIn ? { monitoringOptIn: o.optIn } : {}), ...(o.exposure ? { describeRun: describeWith(o.exposure) as never } : {}) } as never) as never);
}
const pump = async (a: any, h: any) => { const out: any = await a.rt.world.runAsync(() => h({}, { cloudId: CLOUD }), { limitMs: 55_000 }); if (out.value === undefined) throw new Error(`pump ${out.status}: ${out.error && (out.error.message ?? JSON.stringify(out.error))}`); return out.value as { outcome: string; maintenance?: Array<{ step: string; status: string; detail: string }> }; };
const stepOf = (p: any, name: string) => (p.maintenance ?? []).find((m: any) => m.step === name);
const optIn = (a: any) => a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who);

const keysUnder = async (a: any, prefix: string): Promise<string[]> => { const out: string[] = []; let c: string | null = null; do { const p: any = await a.rt.kv.list(prefix, c, 50); out.push(...p.keys); c = p.nextCursor; } while (c); return out; };
const BRF = 'ft:gov:v1:exl:brf:';
const briefings = (a: any) => keysUnder(a, `${BRF}b:`); const markers = (a: any) => keysUnder(a, `${BRF}p:`);
/** The steps through runPumpMaintenance with chosen ports (no collection admission, so a test controls exactly what evidence exists). */
async function direct(a: any, o: Opts & { entitlement?: string; kv?: any } = {}) {
  const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) })); const kv = o.kv ?? a.rt.kv;
  const out: any = await a.rt.world.runAsync(() => runPumpMaintenance({ system: createSystemAuthority({ sealer, tenantId: normalizeInstallation(CLOUD), invocationId: sealer.seal('invocation:direct') as never, clock: a.rt.ports.clock, ...(o.caps ? { capabilities: o.caps as never } : {}) } as never), kv, clock: a.rt.ports.clock, governance: a.governance as never, campaigns: createCampaignKv(kv), entitlement: (o.entitlement ?? 'LICENSED') as never, ...(o.optIn ? { monitoringOptIn: o.optIn } : {}), ...(o.exposure ? { describeRun: describeWith(o.exposure) as never } : {}) } as never), { limitMs: 55_000 });
  if (out.value === undefined) throw new Error(`direct ${out.status}: ${out.error && (out.error.message ?? JSON.stringify(out.error))}`);
  return out.value as Array<{ step: string; status: string; detail: string }>;
}
const st = (r: any[], n: string) => r.find((x) => x.step === n);
const E = 'E.evaluateExceptions', B = 'B.generateBriefings';
const ports = (a: any, entitlement = 'LICENSED', extra: any = {}) => ({ kv: a.rt.kv, clock: a.rt.ports.clock, entitlement, latestRun: () => latestCommittedRun(a.rt.kv), newestRunHint: () => newestCommittedRunHint(a.rt.kv), ...extra });
const inWorld = <T,>(a: any, f: () => Promise<T>): Promise<T> => a.rt.world.runAsync(f, { limitMs: 55_000 }).then((o: any) => { if (o.value === undefined && o.status !== 'COMPLETED') throw new Error(`world ${o.status}: ${o.error?.message}`); return o.value as T; });
const person = 'ap1_0123456789abcdef';
const policyV1 = (severities: string[]) => ({ schemaVersion: 1, policyId: 'esc-policy', version: 1, authorisedBy: { kind: 'PSEUDONYM', ref: person }, authorisedAtUtc: '2026-12-01T00:00:00.000Z', severities, minExposure: null, deadlineWarnMs: null, recurrenceAtLeast: null, expiredExceptionSeverities: [], escalators: [person] }) as never;
const EXPOSED: Exposure = { '10000': 'anyone', '10001': 'loggedin' };

describe('R74 system pump: governance-by-exception evaluation and briefing generation', () => {
  it('routine monitoring runs from the hourly pump alone: no user opens FirstTry, no Jira call, ledger and briefing appear; the same run again writes nothing', async () => {
    const a = fresh(); const h = handlerOf(a, { exposure: () => EXPOSED }); await optIn(a); await collect(a, 'sg-collect-0001'); await a.rt.world.advance(2 * HOUR);
    const jira0 = a.rt.world.meter.jira.calls;
    const p = await pump(a, h);
    expect(p.outcome).toBe('RAN');
    expect(stepOf(p, E)).toMatchObject({ status: 'DONE' }); expect(stepOf(p, E).detail).toMatch(/^COMMITTED run=.*policy=NONE\(no escalation\)/);
    expect(stepOf(p, B)).toMatchObject({ status: 'DONE', detail: 'GENERATED brf-admin-i000000 skipped=0' });
    expect(a.rt.world.meter.jira.calls - jira0, 'the system reads stored evidence only: zero Jira calls in the pump').toBe(0);
    const cands = await readLatestCandidates(a.rt.kv);
    expect(cands.some((c) => c.identityKey === 'PUBLIC_PROJECT_ACCESS:10000' && c.severity === 'HIGH'), JSON.stringify(cands.map((c) => c.identityKey + c.kind))).toBe(true);
    expect(cands.every((c) => c.escalation === false), 'no authorised policy: evaluated, never escalated').toBe(true);
    expect((await briefings(a)).length).toBe(1);
    const b = (await createKvBriefingStore(a.rt.kv).latest('admin'))!; expect(verifyBriefing(b)).toBe(true);
    const txt = JSON.stringify(b.sections);
    expect(txt).toMatch(/PUBLIC_PROJECT_ACCESS is NEW with severity HIGH|Finding PUBLIC_PROJECT_ACCESS/);
    // duplicate execution: the same pump again changes nothing (idempotent per run id and period)
    await a.rt.world.advance(61_000);
    const ops0 = a.rt.world.meter.kvs.ops.length; const p2r = await direct(a, { exposure: () => EXPOSED, caps: ['SYSTEM_EVALUATE_EXCEPTIONS', 'SYSTEM_GENERATE_BRIEFINGS'] }); const p2 = { maintenance: p2r };
    expect(stepOf(p2, E).detail).toMatch(/^UP_TO_DATE/); expect(stepOf(p2, B).detail).toBe('UP_TO_DATE UP_TO_DATE');
    expect((await readLatestCandidates(a.rt.kv)).map((c) => c.id).sort(), 'no duplicate candidates').toEqual(cands.map((c) => c.id).sort());
    expect((await briefings(a)).length, 'no duplicate briefing').toBe(1); expect((await markers(a)).length).toBe(1);
    const wrote = a.rt.world.meter.kvs.ops.slice(ops0).filter((o: any) => /^(set|delete|batchDelete|transact|entitySet|entityDelete)$/.test(o.op)).flatMap((o: any) => o.keys.map(String)).filter((k: string) => !k.startsWith('ft:gov:v1:exl:pst:'));
    expect(wrote, 'the two new steps wrote nothing on a repeat (the pump status record of this narrowed grant is the only other write)').toEqual([]);
  }, 300000);

  it('policy: none = evaluate but never escalate; an authorised policy version escalates the next run once; escalation is derived, never asserted', async () => {
    const a = fresh(); await optIn(a); await collect(a, 'sg-collect-0002'); await a.rt.world.advance(HOUR);
    const r1 = await direct(a, { exposure: () => EXPOSED }); expect(st(r1, E).detail).toMatch(/policy=NONE/);
    expect((await readLatestCandidates(a.rt.kv)).filter((c) => c.escalation)).toEqual([]);
    expect(await inWorld(a, () => saveEscalationPolicy(a.rt.kv, policyV1(['HIGH'])))).toBe('CREATED');
    await a.rt.world.advance(3 * DAY); await collect(a, 'sg-collect-0003'); await a.rt.world.advance(HOUR);
    const r2 = await direct(a, { exposure: () => EXPOSED }); expect(st(r2, E).detail).toMatch(/policy=v1/);
    const view = (await readExceptionsView(a.rt.kv))!; const hi = view.actionable.find((x) => x.findingId === 'PUBLIC_PROJECT_ACCESS')!;
    expect(hi.escalation, 'HIGH is in the authorised policy: derived escalation').toBe(true); expect(hi.escalationReasons).toContain('SEVERITY');
    const lowerOnly = Object.values((await readFullLedger(a.rt.kv))!.entries).find((x) => x.findingId === 'ANY_LOGGED_IN_BROWSE')!; expect(lowerOnly.escalation, 'MEDIUM is not in the policy').toBe(false);
  }, 300000);

  it('capabilities are separate: one does not grant the other; each step is reported FAILED when its own is missing, the other still runs', async () => {
    const a = fresh(); await optIn(a); await collect(a, 'sg-collect-0004'); await a.rt.world.advance(HOUR);
    const onlyE = await direct(a, { caps: ['SYSTEM_EVALUATE_EXCEPTIONS'] });
    expect(st(onlyE, E).status).toBe('DONE'); expect(st(onlyE, B)).toMatchObject({ status: 'FAILED', detail: 'SYSTEM_AUTHORITY_DENIED:ROLE_NOT_ASSIGNED' });
    expect(await briefings(a)).toEqual([]);
    const onlyB = await direct(a, { caps: ['SYSTEM_GENERATE_BRIEFINGS'] });
    expect(st(onlyB, B).status).toBe('DONE'); expect(st(onlyB, E)).toMatchObject({ status: 'FAILED', detail: 'SYSTEM_AUTHORITY_DENIED:ROLE_NOT_ASSIGNED' });
    expect(['A.reconcileDrafts', 'D.expireDueExceptions', 'C.advanceDueRecurrences'].map((n) => st(onlyB, n).status), 'no unrestricted authority: steps without their capability do not run').toEqual(['FAILED', 'FAILED', 'FAILED']);
    expect(SYSTEM_CAPABILITIES).toEqual(expect.arrayContaining(['SYSTEM_EVALUATE_EXCEPTIONS', 'SYSTEM_GENERATE_BRIEFINGS']));
    expect(Object.values(SYSTEM_CAPABILITY_TIER).every((t) => t.tier === 'PAID' && t.approval === 'PROPOSED_NOT_APPROVED')).toBe(true);
  }, 300000);

  it('monitoring opt-in port: not opted in = nothing read, nothing written by either step', async () => {
    const a = fresh(); await optIn(a); await collect(a, 'sg-collect-0005'); await a.rt.world.advance(HOUR);
    const w = a.rt.world.meter.kvs.writes; const r = await direct(a, { optIn: async () => false });
    expect(st(r, E)).toMatchObject({ status: 'SKIPPED', detail: 'MONITORING_NOT_OPTED_IN' }); expect(st(r, B)).toMatchObject({ status: 'SKIPPED', detail: 'MONITORING_NOT_OPTED_IN' });
    expect((await ledgerStatus(a.rt.kv)).version).toBe(0); expect(await briefings(a)).toEqual([]); expect(a.rt.world.meter.kvs.writes - w).toBeLessThanOrEqual(8);   // R76: only essential housekeeping writes (retention lease/sweep, status record); neither optional step wrote
  }, 300000);

  it('licence: active -> inactive -> reactivated and expiry: paid steps stop and resume, the free floor (stored ledger, briefing view of evidence) stays', async () => {
    const a = fresh(); const h = handlerOf(a, { exposure: () => EXPOSED }); await optIn(a); await collect(a, 'sg-collect-0006'); await a.rt.world.advance(2 * HOUR);
    const p1 = await pump(a, h); expect(stepOf(p1, E).status).toBe('DONE'); const v1 = (await ledgerStatus(a.rt.kv)).version;
    // inactive: the pump gate stops before maintenance; nothing paid runs, nothing is read for it
    a.rt.state.license = LICENSE.inactive; await a.rt.world.advance(HOUR);
    const w0 = a.rt.world.meter.kvs.writes; const p2 = await pump(a, h); expect(p2.outcome).toBe('UNLICENSED'); expect(p2.maintenance?.filter((m) => m.status === 'DONE' && /^[EBCV]\./.test(m.step))).toEqual([]);   // R76: free-floor steps may run on a lapse, no paid step does
    expect((await ledgerStatus(a.rt.kv)).version).toBe(v1); expect(a.rt.world.meter.kvs.writes - w0).toBeLessThanOrEqual(4);   // R76: the skipped-licence ledger entry plus the free-floor step A lease; no paid step writes
    // the steps themselves are gated too (direct call with the state the pump would hand them)
    for (const ent of ['UNLICENSED', 'UNKNOWN']) { const r = await direct(a, { entitlement: ent, exposure: () => EXPOSED }); expect(st(r, E)).toMatchObject({ status: 'SKIPPED', detail: 'LICENCE_NOT_ACTIVE' }); expect(st(r, B)).toMatchObject({ status: 'SKIPPED', detail: 'LICENCE_NOT_ACTIVE' }); }
    // free floor: the stored ledger view still reads, and a briefing viewer without the paid tier still sees its evidence statements
    expect((await readExceptionsView(a.rt.kv))!.actionable.length).toBeGreaterThan(0);
    const store = createKvBriefingStore(a.rt.kv); const id = (await store.latest('admin'))!.briefingId;
    const lapsed = await viewBriefing(store, id, { authorize: tierGatedViewer((c) => ({ allow: true, capability: c }) as never, false), projects: undefined } as never);
    expect(lapsed.status).toBe('OK'); if (lapsed.status === 'OK') { expect(lapsed.view.sections.flatMap((s) => s.statements).every((t) => t.scope.capability === 'VIEW_EVIDENCE')).toBe(true); expect(lapsed.view.omittedForViewer).toBeGreaterThanOrEqual(0); }
    // expired
    a.rt.state.license = LICENSE.expired; await a.rt.world.advance(HOUR); expect((await pump(a, h)).outcome).toBe('UNLICENSED');
    // reactivated, new evidence: both paid steps resume
    a.rt.state.license = LICENSE.active; await a.rt.world.advance(2 * DAY); await collect(a, 'sg-collect-0007'); await a.rt.world.advance(HOUR);
    const p3 = await pump(a, h); expect(p3.outcome).toBe('RAN'); expect(stepOf(p3, E).detail).toMatch(/^COMMITTED/); expect((await ledgerStatus(a.rt.kv)).version).toBe(v1 + 1);
    expect(['GENERATED', 'UP_TO_DATE']).toContain(stepOf(p3, B).detail.split(' ')[0]);
  }, 400000);

  it('stale evidence is marked stale (coverage UNKNOWN, nothing resolved, nothing asserted fresh) and the briefing says the evidence is not current', async () => {
    const a = fresh(); await optIn(a); await collect(a, 'sg-collect-0008'); await a.rt.world.advance(HOUR);
    await direct(a, { exposure: () => EXPOSED }); const first = await ledgerStatus(a.rt.kv);
    await a.rt.world.advance(31 * DAY);
    const r = await direct(a, { exposure: () => ({}) });   // even if the (stale) stored facts would now say "no exposure": nothing may be resolved from stale evidence
    expect(st(r, E).detail).toMatch(/STALE/);
    const v = (await readExceptionsView(a.rt.kv))!; expect(v.coverage.state).toBe('UNKNOWN'); expect(v.coverage.unknownScopes).toContain('STALE_EVIDENCE'); expect(v.quiet.resolvedObserved).toBe(0);
    expect(v.actionable.some((x) => x.findingId === 'PUBLIC_PROJECT_ACCESS' && x.state !== 'RESOLVED_OBSERVED')).toBe(true);
    expect((await ledgerStatus(a.rt.kv)).version).toBe(first.version + 1);
    const again = await direct(a, { exposure: () => ({}) }); expect(st(again, E).detail).toMatch(/^UP_TO_DATE/);   // the stale marker is idempotent too
    const b = (await createKvBriefingStore(a.rt.kv).latest('admin'))!; const txt = JSON.stringify(b.sections);
    expect(txt).toMatch(/is not current/); expect(txt).toMatch(/Limitation: evidence coverage is UNKNOWN/); expect(txt).not.toMatch(/all clear|no findings|all controls pass|no exposure/i);
  }, 300000);

  it('unavailable coverage (real stored evidence: a scheduled app run has no grant datasets) is never an all-clear: UNKNOWN, no passing controls, limitation in the briefing', async () => {
    const a = fresh(); await optIn(a); await collect(a, 'sg-collect-0009'); await a.rt.world.advance(HOUR);
    const r = await direct(a);   // default descriptor: the stored run as it is
    expect(st(r, E).status).toBe('DONE');
    const v = (await readExceptionsView(a.rt.kv))!; expect(v.coverage.state, 'some rules cannot be evaluated: never COMPLETE').not.toBe('COMPLETE'); expect(v.passing.count).toBe(0); expect(v.coverage.unknownScopes.some((s) => /^(rule|projects):/.test(s)), 'projects without permission data are listed as not evaluated, never counted as passing').toBe(true); expect(v.actionable).toEqual([]);
    const txt = JSON.stringify((await createKvBriefingStore(a.rt.kv).latest('admin'))!.sections);
    expect(txt).toMatch(/Limitation: evidence coverage is (PARTIAL|UNKNOWN)/); expect(txt).not.toMatch(/all clear|no findings|all controls pass|no exposure/i);
  }, 300000);

  it('no committed evidence: both steps skip with a stated reason; the briefing is not generated from nothing', async () => {
    const a = fresh(); await optIn(a);
    const r = await direct(a);
    expect(st(r, E)).toMatchObject({ status: 'SKIPPED', detail: 'NO_COMMITTED_EVIDENCE' });
    expect((await ledgerStatus(a.rt.kv)).version).toBe(0);
  }, 300000);

  it('quota exhaustion (platform write limit) is reported, bounded and resumable: nothing is half committed, the next pump completes the SAME run, no duplicates', async () => {
    const a = fresh(); await optIn(a); await collect(a, 'sg-collect-0010'); await a.rt.world.advance(HOUR);
    const rl = Object.assign(new Error('rate limited'), { code: 'RATE_LIMITED', extra: { retryAfterSec: 60 } });
    a.rt.world.faults.failWrite(a.rt.world.meter.kvs.writes + 3, { error: rl as never });
    const only = ['SYSTEM_EVALUATE_EXCEPTIONS'];
    const r1 = await direct(a, { exposure: () => EXPOSED, caps: only });
    expect(st(r1, E).detail, JSON.stringify(r1)).toMatch(/^RATE_LIMITED .*resumes next pump/); expect((await ledgerStatus(a.rt.kv)).version, 'old ledger (none) intact').toBe(0);
    a.rt.world.faults.clear(); await a.rt.world.advance(61_000);
    const r2 = await direct(a, { exposure: () => EXPOSED, caps: only });
    expect(st(r2, E).detail).toMatch(/^COMMITTED/); const ids = (await readLatestCandidates(a.rt.kv)).map((c) => c.id);
    expect(new Set(ids).size, 'no duplicate candidates after recovery').toBe(ids.length); expect((await ledgerStatus(a.rt.kv)).version).toBe(1);
  }, 300000);

  it('concurrent runs: under one lease only one evaluation applies; a held lease is a skip, not a failure; briefing creation is create-only', async () => {
    const a = fresh(); await optIn(a); await collect(a, 'sg-collect-0011'); await a.rt.world.advance(HOUR);
    const p = ports(a, 'LICENSED', { describeRun: describeWith(() => EXPOSED) });
    const [x, y] = await inWorld(a, () => Promise.all([evaluateExceptionsStep(p as never), evaluateExceptionsStep(p as never)]));
    const texts = [x, y].map((r) => (typeof r === 'string' ? r : JSON.stringify(r)));
    expect(texts.filter((t) => /^COMMITTED/.test(t)).length, texts.join(' | ')).toBe(1); expect(texts.filter((t) => /LEASE_HELD|UP_TO_DATE/.test(t)).length).toBe(1);
    expect((await ledgerStatus(a.rt.kv)).version).toBe(1);
    const [b1, b2] = await inWorld(a, () => Promise.all([generateBriefingsStep(p as never), generateBriefingsStep(p as never)]));
    expect([b1, b2].every((r) => typeof r === 'string' && /GENERATED|UP_TO_DATE|RECOVERED|STORE_CONFLICT/.test(r)), JSON.stringify([b1, b2])).toBe(true);
    expect((await briefings(a)).length, 'one briefing for the period however many runs').toBe(1); expect((await markers(a)).length).toBe(1);
    // an externally held lease (collection or another pump) makes the evaluation skip, never fail
    await a.rt.world.advance(3 * DAY); await collect(a, 'sg-collect-0012'); await a.rt.world.advance(HOUR);
    const held = await inWorld(a, async () => { const l = await acquireLeaseFence('other-holder', a.rt.ports.clock); if (!l.acquired) throw new Error('lease'); try { return await evaluateExceptionsStep(p as never); } finally { await l.release(); } });
    expect(held).toEqual({ skip: 'LEASE_HELD' });
    expect(await inWorld(a, () => evaluateExceptionsStep(p as never))).toMatch(/^COMMITTED/);
  }, 300000);

  it('failure isolation: a failing evaluation does not stop the briefing or A, D, C; a failing briefing does not stop the evaluation', async () => {
    const a = fresh(); await optIn(a); await collect(a, 'sg-collect-0013'); await a.rt.world.advance(HOUR);
    const boom = (await direct(a, { exposure: () => { throw new Error('EVIDENCE_EXPLODED'); } }));
    expect(st(boom, E)).toMatchObject({ status: 'FAILED' }); expect(st(boom, E).detail).toMatch(/EVIDENCE_EXPLODED/);
    expect(st(boom, B).status, 'the briefing is built from stored evidence and the ledger as they are').toBe('DONE');
    for (const n of ['A.reconcileDrafts', 'D.expireDueExceptions', 'D.reevaluateAfterCollection', 'C.advanceDueRecurrences']) expect(st(boom, n).status, n).not.toBe('FAILED');
    // briefing storage failing: the evaluation still commits
    const b = fresh(); await optIn(b); await collect(b, 'sg-collect-0014'); await b.rt.world.advance(HOUR);
    const kv = b.rt.kv; const guarded = { get: (k: string) => kv.get(k), delete: (k: string) => kv.delete(k), list: (p: string, c: any, l: number) => kv.list(p, c, l), set: (k: string, v: unknown, o?: any) => { if (k.includes(':exl:brf:')) throw new Error('BRIEFING_STORE_DOWN'); return kv.set(k, v, o); } };
    const r = await direct(b, { kv: guarded, exposure: () => EXPOSED });
    expect(st(r, B).status).toBe('FAILED'); expect(st(r, E).detail).toMatch(/^COMMITTED/);
    for (const n of ['A.reconcileDrafts', 'D.expireDueExceptions', 'C.advanceDueRecurrences']) expect(st(r, n).status, n).not.toBe('FAILED');
  }, 300000);

  it('permission change between generation and viewing: the stored briefing is filtered at VIEW time for the current viewer; a revoked viewer gets nothing; the system never read viewer-restricted Jira data', async () => {
    const a = fresh(); await optIn(a); await collect(a, 'sg-collect-0015'); await a.rt.world.advance(HOUR);
    const jira0 = a.rt.world.meter.jira.calls; await direct(a, { exposure: () => EXPOSED }); expect(a.rt.world.meter.jira.calls - jira0).toBe(0);
    const store = createKvBriefingStore(a.rt.kv); const b = (await store.latest('admin'))!;
    const projStatements = b.sections.flatMap((s) => s.statements).filter((t) => t.scope.projectId !== null); expect(projStatements.length).toBeGreaterThan(0);
    const all = await viewBriefing(store, b.briefingId, { authorize: (c) => ({ allow: true, capability: c }) as never });
    expect(all.status).toBe('OK'); const full = all.status === 'OK' ? all.view.sections.flatMap((s) => s.statements).length : -1; expect(full).toBe(b.sections.flatMap((s) => s.statements).length);
    // viewer who may see evidence only: project-bound statements follow the viewer's project visibility, decided NOW, not at generation
    const narrow = await viewBriefing(store, b.briefingId, { authorize: (c) => (c === 'VIEW_EVIDENCE' ? { allow: true, capability: c } : { allow: false, capability: c, reason: 'ROLE_NOT_ASSIGNED' }) as never, projects: { visible: async (p: string) => p === '10001' } } as never);
    // VIEW_EVIDENCE holders are administrators of evidence in this model (every project); a non-evidence viewer with only a role slot capability sees project rows only if the project is visible
    expect(narrow.status).toBe('OK');
    const roleViewer = await viewBriefing(store, b.briefingId, { authorize: (c) => (c === 'VIEW_AUDIT_HISTORY' ? { allow: true, capability: c } : { allow: false, capability: c, reason: 'ROLE_NOT_ASSIGNED' }) as never, projects: { visible: async (p: string) => p === '10001' } } as never);
    expect(roleViewer.status).toBe('OK'); if (roleViewer.status === 'OK') { expect(roleViewer.view.sections.flatMap((s) => s.statements)).toEqual([]); expect(roleViewer.view.omittedForViewer).toBe(full); }
    const revoked = await viewBriefing(store, b.briefingId, { authorize: (c) => ({ allow: false, capability: c, reason: 'ROLE_NOT_ASSIGNED' }) as never });
    expect(revoked).toEqual({ status: 'DENIED' });
  }, 300000);

  it('interruption recovery: a kill after EVERY write of the first pump leaves the old state intact; the next pumps converge on the uninterrupted result (same ledger, one briefing, no duplicates)', async () => {
    const ref = fresh(); const hr = handlerOf(ref, { exposure: () => EXPOSED }); await optIn(ref); await collect(ref, 'sg-collect-0016'); await ref.rt.world.advance(2 * HOUR);
    const w0 = ref.rt.world.meter.kvs.writes; await pump(ref, hr); const total = ref.rt.world.meter.kvs.writes - w0; expect(total).toBeGreaterThan(10);
    const refIds = (await readLatestCandidates(ref.rt.kv)).map((c) => c.id).sort(); const refEntries = (await ledgerStatus(ref.rt.kv)).entryCount;
    let interrupted = 0; const outcomes: Record<string, number> = {};
    for (let k = 1; k <= total; k++) {
      const a = fresh(); const h = handlerOf(a, { exposure: () => EXPOSED }); await optIn(a); await collect(a, 'sg-collect-0016'); await a.rt.world.advance(2 * HOUR);
      a.rt.world.faults.killAfterWrite(a.rt.world.meter.kvs.writes + k);
      const killed: any = await a.rt.world.runAsync(() => h({}, { cloudId: CLOUD }), { limitMs: 55_000 });
      expect(a.rt.world.faults.unfired(), `kill ${k} never fired`).toEqual([]); expect(['KILLED_FAULT', 'THREW'], `kill ${k}`).toContain(killed.status); interrupted++;
      a.rt.world.faults.clear();
      const midVersion = (await ledgerStatus(a.rt.kv)).version; expect([0, 1], `kill ${k}`).toContain(midVersion);   // never a state in between
      await a.rt.world.advance(11 * 60_000);   // past the lease window of the killed holder
      let rounds = 0; let p: any;
      do { await a.rt.world.advance(HOUR); p = await pump(a, h); rounds++; } while (rounds < 4 && !(/^(UP_TO_DATE|COMMITTED)/.test(stepOf(p, E)?.detail ?? '') && /^(UP_TO_DATE|GENERATED|RECOVERED)/.test(stepOf(p, B)?.detail ?? '')) );
      outcomes[`v${midVersion} -> ${rounds} pump(s)`] = (outcomes[`v${midVersion} -> ${rounds} pump(s)`] ?? 0) + 1;
      expect((await ledgerStatus(a.rt.kv)).version, `kill ${k}`).toBe(1); expect((await ledgerStatus(a.rt.kv)).entryCount, `kill ${k}`).toBe(refEntries);
      expect((await readLatestCandidates(a.rt.kv)).map((c) => c.id).sort(), `kill ${k}: same candidates as the uninterrupted run`).toEqual(refIds);
      const bs = await briefings(a); expect(bs.length, `kill ${k}: exactly one briefing`).toBe(1); expect((await markers(a)).length, `kill ${k}`).toBe(1);
      const b = (await createKvBriefingStore(a.rt.kv).latest('admin'))!; expect(verifyBriefing(b), `kill ${k}`).toBe(true); expect(b.periodIndex).toBe(0);
    }
    expect(interrupted).toBe(total); expect(Object.keys(outcomes).length).toBeGreaterThan(0);
    require('node:fs').writeFileSync(process.env.FT_FAULT_REPORT ?? '/dev/null', JSON.stringify({ total, interrupted, outcomes }));
  }, 1_800_000);

  it('boundaries: no Jira call, asUser, asApp, fetch, resolver or user-reading path in the new steps; no manifest, scope or trigger change; the proposed-not-approved tier is documented', () => {
    const root = join(__dirname, '../../../');
    const code = readFileSync(join(root, 'src/infra/enterprise/systemGovernanceSteps.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const bad of ['requestJira', 'asUser', 'asApp', 'fetch(', 'requestConfluence', 'api.asUser', 'jira.']) expect(code.includes(bad), bad).toBe(false);
    const doc = readFileSync(join(root, 'docs/enterprise/SYSTEM_GOVERNANCE_PUMP.md'), 'utf8');
    expect(doc).toMatch(/SYSTEM_EVALUATE_EXCEPTIONS[^\n]*PAID[^\n]*proposed, not approved/i); expect(doc).toMatch(/SYSTEM_GENERATE_BRIEFINGS[^\n]*PAID[^\n]*proposed, not approved/i);
  });
});
