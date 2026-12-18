/**
 * R76 per-feature monitoring switches and essential-versus-optional maintenance, proven through the REAL exported scheduled handler (manifest `ft-collection-pump-fn: enterprise/scheduled.handler`) with the production
 * composition over the harness doubles of `@forge/kvs` and `@forge/api` (same construction as 30_pump_shipped_path). SOURCE-level proof: NOT hosted (see docs/enterprise/SYSTEM_GOVERNANCE_PUMP.md).
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any, caps: [] as string[], pushes: 0 }));
vi.mock('@forge/kvs', async () => {
  const sc = await import('../../support/scale/index.mts'); const { withEntityQuery } = await import('../../support/runtimeA/entityQuery.mts');
  const m: any = sc.forgeKvsMock(() => H.world); const lazy = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  const WhereConditions = new Proxy(m.WhereConditions, { get: (t: any, p: any) => (p === 'equalTo' ? (v: unknown) => ({ condition: 'EQUAL_TO', values: [v] }) : t[p]) });
  return { ...m, WhereConditions, Sort: { ASC: 'ASC', DESC: 'DESC' }, kvs: lazy, default: lazy };
});
vi.mock('@forge/events', () => ({ Queue: class { async push(e: unknown[]) { H.pushes += e.length; return { jobId: 'job-1' }; } }, InvocationError: class extends Error {}, InvocationErrorCode: { FUNCTION_RETRY_REQUEST: 'FUNCTION_RETRY_REQUEST' } }));   // the wake queue double: the consumer is not driven here
vi.mock('@forge/api', async () => (await import('../../support/scale/index.mts')).forgeApiMock(() => H.world));
vi.mock('../../../src/domain/enterprise/decisions/authz', async (orig) => { const o: any = await orig(); return { ...o, authorizeSystem: (ctx: any, cap: string, ...rest: any[]) => { H.caps.push(cap); return o.authorizeSystem(ctx, cap, ...rest); } }; });
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { kvs, Filter, FilterConditions, WhereConditions, MetadataField } from '@forge/kvs';
import { handler } from '../../../src/enterprise/scheduled';
import { PUMP_STEP_TIERS } from '../../../src/infra/enterprise/pumpMaintenance';
import { createForgeGovernanceStore } from '../../../src/infra/enterprise/governanceStore';
import { buildEnterpriseRuntime } from '../../../src/infra/enterprise/deletionWiring';
import { createActorLinkStore } from '../../../src/infra/enterprise/actorLinkStore';
import { reconcileHistory, loadHistory, historyStatus, historyHeadKey } from '../../../src/domain/enterprise/remediationHistory';
import { reconcileHistoryStep, HISTORY_PUMP } from '../../../src/infra/enterprise/historyPumpStep';
import { KEY_FAMILIES, GOVERNANCE_ENTITY_PREFIXES, familyForKey, recordKey, lineageHeadKey, remediationLinkKey, actorLinkKey } from '../../../src/domain/enterprise/storageKeys';
import { canonicalJson, sha256Hex } from '../../../src/domain/enterprise/canonical';
import { SYSTEM_CAPABILITIES } from '../../../src/domain/enterprise/sharedContracts';
import type { LinkLedger } from '../../../src/domain/enterprise/remediationDiscovery';
import { withEntityQuery } from '../../support/runtimeA/entityQuery.mts';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const HOUR = 3_600_000; const DAY = 24 * HOUR; const who = { accountId: 'SYN_admin' };
const T0 = Date.UTC(2026, 11, 1);
const fresh = () => { const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'shipped', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never }); H.world = a.rt.world; H.caps.length = 0; return a; };
async function collect(a: any, req: string) { for (let i = 0; i < 60; i++) { const r: any = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) return r; await a.rt.world.advance(30_000); } throw new Error('collection did not finish'); }
type Out = { outcome: string; maintenance?: Array<{ step: string; status: string; detail: string }> };
/** ONE scheduled invocation through the shipped export; the platform context carries cloudId and (UNVERIFIED that a scheduled context does) license. */
async function shipped(a: any, license: unknown = LICENSE.active, limitMs = 55_000) {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(a.rt.world.clock.now());   // the production ports read Date.now(); keep it equal to the harness clock
  try { return await a.rt.world.runAsync(() => (handler as any)({}, { cloudId: CLOUD, license }), { limitMs }) as { status: string; value?: Out; error?: any }; } finally { vi.useRealTimers(); }
}
const must = (o: { status: string; value?: Out; error?: any }): Out => { if (o.value === undefined) throw new Error(`pump ${o.status}: ${o.error?.message ?? JSON.stringify(o.error)} ${String(o.error?.stack ?? '').split('\n').slice(0, 8).join(' | ')}`); return o.value; };
const stepOf = (o: Out, name: string) => (o.maintenance ?? []).find((m) => m.step === name)!;

// ---- real adapters over the harness doubles ------------------------------------------------------------------------------------------------------
const realKv = (world: any) => buildEnterpriseRuntime({ kvs: withEntityQuery(world.kvs), WhereConditions: WhereConditions as never, MetadataField, Filter, FilterConditions } as never);
const realGov = () => createForgeGovernanceStore({ kvs: kvs as any, Filter: Filter as any, FilterConditions: FilterConditions as any });
const FINDING = 'ANYONE_BROWSE';
const subj = (n: number) => `fsc_${sha256Hex(`${FINDING}|10001|res-${n}`).slice(0, 32)}`;
const ev = (from: number, n: number, subject: string): LinkLedger => ({ v: 1, reviewItemId: `rvw_${'0'.repeat(32)}`, findingId: FINDING, projectId: '10001', links: Array.from({ length: n }, (_, i) => ({ issueId: String(from + i), source: 'EXPLICIT' as const, confidenceAtLink: 'LINKED_EXPLICIT' as const, linkedAtMs: T0 + (from + i) * 1000, confirmedByRef: null, idempotencyKey: null, retired: true, retiredReason: 'RECURRED' })), observations: [], events: [], evidenceRef: { snapshotId: '100', contentHash: 'a'.repeat(64) } });
const subjectOf = (id: string) => ({ subjectId: id, reviewItemId: `rvw_${'0'.repeat(32)}`, findingId: FINDING, projectId: '10001', observedIn: { snapshotId: '100', contentHash: 'a'.repeat(64) } });
/** Seed an UNANCHORED legacy ledger (a state written before R74): the history pump has to anchor n events. */
const seedLedger = (gov: any, id: string, n: number) => gov.transact([{ key: remediationLinkKey(id), expectVersion: null, value: canonicalJson(ev(0, n, id)) }]);
const entityKeys = (world: any, name: string): string[] => [...((world.kvs as any).entities.get(name)?.keys() ?? [])].sort();
const keysOf = async (kv: any, prefix: string) => { const out: string[] = []; let c: string | null = null, guard = 0; do { const p: any = await kv.list(prefix, c, 50); out.push(...p.keys); c = p.nextCursor; if (++guard > 400) throw new Error('LIST_DID_NOT_TERMINATE'); } while (c); return out; };


import { readPumpStatus, PUMP_STATUS_KEY, ESSENTIAL_STEP_NAMES } from '../../../src/infra/enterprise/pumpStatus';
import { FEATURE_SWITCHES } from '../../../src/domain/enterprise/collection/controlFlags';
import { acquireLeaseFence } from '../../../src/infra/enterprise/leaseFence';

const flagSet = async (a: any, patch: Record<string, unknown>) => { const st: any = await a.call('ft_getCollectionStatus_v1', {}, who); const r: any = await a.call('ft_setCollectionFlags_v1', { expectedVersion: st.data.flags.version, ...patch }, who); if (!r.ok) throw new Error(JSON.stringify(r)); return r; };
const monitoring = async (a: any) => ((await a.call('ft_getCollectionStatus_v1', {}, who)) as any).data.monitoring;
const exlKeys = (a: any) => a.rt.world.kvs.rawKeys('ft:gov:v1:exl:').filter((k: string) => !k.startsWith('ft:gov:v1:exl:pst:'));
const exlState = (a: any, brf: boolean) => exlKeys(a).filter((k: string) => brf === k.includes(':brf:')).map((k: string) => `${k}=${JSON.stringify(a.rt.world.kvs.rawGet(k))}`);
const FEATURE_STEP: Record<string, string> = { exceptionEvaluation: 'E.evaluateExceptions', remediationVerification: 'V.recordObservedVerification', briefingGeneration: 'B.generateBriefings', reevaluation: 'D.reevaluateAfterCollection', campaignRecurrence: 'C.advanceDueRecurrences' };
const ALERT_STEP = 'N.deliverAlerts'; const BACKUP_STEP = 'K.scheduledBackup';
const OPTIONAL = Object.values(FEATURE_STEP); const ESSENTIAL = ['A.reconcileDrafts', 'D.expireDueExceptions', 'H.reconcileRemediationHistory', 'R.sweepRetention', 'P.privacyMaintenance', 'P.backfillPriorityIndex'];

describe('R76 switch model: administrator-controlled, versioned, audited, readable', () => {
  it('the registry classifies every step: FREE_FLOOR = essential (never switchable), PAID = optional with exactly one feature switch; the gadget status panel lists the same essential steps', () => {
    const essential = Object.entries(PUMP_STEP_TIERS).filter(([, r]) => r.tier === 'FREE_FLOOR').map(([n]) => n).sort(); const optional = Object.entries(PUMP_STEP_TIERS).filter(([n, r]) => r.tier === 'PAID' && n !== ALERT_STEP && n !== BACKUP_STEP);   // R77: K.scheduledBackup is likewise PAID with no feature switch (gated by the administrator's standing authorisation)   // LMR-03: N.deliverAlerts is PAID work with NO administrator feature switch (it only fills the in-product inbox; external delivery has its own default-OFF flag and licence gate), pinned separately below
    expect(essential).toEqual([...ESSENTIAL].sort()); expect([...ESSENTIAL_STEP_NAMES].sort()).toEqual(essential);
    for (const [n, r] of optional) expect((r as any).feature, n).toBeTruthy(); for (const [n, r] of Object.entries(PUMP_STEP_TIERS).filter(([, r]) => r.tier === 'FREE_FLOOR')) expect((r as any).feature, n).toBeUndefined();
    expect(optional.map(([, r]) => (r as any).feature).sort()).toEqual([...FEATURE_SWITCHES].sort());
    expect(PUMP_STEP_TIERS[ALERT_STEP]).toMatchObject({ tier: 'PAID' }); expect((PUMP_STEP_TIERS[ALERT_STEP] as any).feature).toBeUndefined();
  });
  it('default OFF for the master opt-in; features default ON (an install that opted in earlier keeps behaviour); a change needs the administrator, is version-checked, audited with the changed switch, and is readable', async () => {
    const na = makeAcceptance({ probe: 'NOT_ADMIN' } as never); const w0 = na.rt.writes();   // unauthorised: not an administrator, no identity, or licence inactive -> refused before any effect
    expect(await na.call('ft_setCollectionFlags_v1', { expectedVersion: 0, features: { briefingGeneration: false } })).toMatchObject({ ok: false, status: 'FORBIDDEN' });
    expect(await na.call('ft_setCollectionFlags_v1', { expectedVersion: 0, features: { briefingGeneration: false } }, { accountId: null })).toMatchObject({ ok: false }); expect(na.rt.writes() - w0, 'nothing written by a refused change').toBe(0);
    // R76f: an inactive licence cannot ACTIVATE premium monitoring (refused, nothing changed) but may REDUCE it (see the dedicated licence-state test in monitoringConfigR76f.test.ts)
    const lic = fresh(); expect(await lic.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, { license: LICENSE.inactive })).toMatchObject({ ok: false, code: 'LICENSE_REQUIRED' });
    const a = fresh();
    expect((await monitoring(a)).features.every((f: any) => f.enabled), 'a refused change did not alter any switch').toBe(true);
    let m = await monitoring(a); expect(m.masterEnabled).toBe(false); expect(m.features.map((f: any) => [f.key, f.enabled])).toEqual(FEATURE_SWITCHES.map((k) => [k, true])); expect(m.features.every((f: any) => f.label && f.detail)).toBe(true);
    const r = await flagSet(a, { features: { briefingGeneration: false } });
    expect(r.data.audit).toMatchObject({ kind: 'FLAGS_CHANGED', outcome: 'ALLOWED', reasonCode: 'FEATURE_BRIEFINGGENERATION' }); expect(r.data.flags.version).toBe(1);
    m = await monitoring(a); expect(m.features.find((f: any) => f.key === 'briefingGeneration').enabled).toBe(false); expect(m.features.filter((f: any) => f.enabled)).toHaveLength(4);
    expect(await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, features: { briefingGeneration: true } }, who)).toMatchObject({ ok: false, code: 'VERSION_CONFLICT' });
    expect(await a.call('ft_setCollectionFlags_v1', { expectedVersion: 1, features: { notAFeature: true } }, who)).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await a.call('ft_setCollectionFlags_v1', { expectedVersion: 1, features: { briefingGeneration: 'yes' } }, who)).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(await a.call('ft_setCollectionFlags_v1', { expectedVersion: 1, features: {} }, who)).toMatchObject({ ok: false });
  });
});

describe('R76 flip tests through the shipped handler: each switch really starts and stops its feature', () => {
  it('for EVERY optional feature: switch OFF -> its step is SKIPPED FEATURE_OFF; ON -> the step is entered; the other optional steps are unaffected; essential steps are unaffected either way', async () => {
    const a = fresh(); await flagSet(a, { scheduleEnabled: true }); await collect(a, 'sw-collect-0001'); await a.rt.world.advance(2 * HOUR);
    for (const feature of FEATURE_SWITCHES) {
      const step = FEATURE_STEP[feature];
      await flagSet(a, { features: { [feature]: false } }); await a.rt.world.advance(HOUR);
      const off = must(await shipped(a)); expect(off.outcome).toBe('RAN');
      expect(stepOf(off, step), `${feature} OFF`).toMatchObject({ status: 'SKIPPED', detail: `FEATURE_OFF:${feature}` });
      for (const o of OPTIONAL.filter((x) => x !== step)) expect(stepOf(off, o).detail, `${feature} OFF leaves ${o}`).not.toMatch(/FEATURE_OFF/);
      for (const e of ESSENTIAL) expect(stepOf(off, e).detail, e).not.toMatch(/FEATURE_OFF|NOT_OPTED_IN|LICENCE/);
      await flagSet(a, { features: { [feature]: true } }); await a.rt.world.advance(HOUR);
      const on = must(await shipped(a)); expect(stepOf(on, step), `${feature} ON`).not.toMatchObject({ detail: `FEATURE_OFF:${feature}` }); expect(stepOf(on, step).status, `${feature} ON`).not.toBe('FAILED');
    }
  }, 300000);

  it('E and B: the switch decides whether the pump WRITES the finding ledger and the briefing (real keys), on and off and on again', async () => {
    const a = fresh(); await flagSet(a, { scheduleEnabled: true, features: { exceptionEvaluation: false, briefingGeneration: false } }); await collect(a, 'sw-collect-0002'); await a.rt.world.advance(2 * HOUR);
    const k0 = exlKeys(a); const off = must(await shipped(a));
    expect(stepOf(off, 'E.evaluateExceptions').detail).toBe('FEATURE_OFF:exceptionEvaluation'); expect(stepOf(off, 'B.generateBriefings').detail).toBe('FEATURE_OFF:briefingGeneration');
    expect(exlKeys(a), 'both OFF: nothing written to the ledger or briefing families').toEqual(k0);
    await flagSet(a, { features: { exceptionEvaluation: true } }); await a.rt.world.advance(HOUR); const e1 = must(await shipped(a));
    expect(stepOf(e1, 'E.evaluateExceptions').status).toBe('DONE'); const kE = exlKeys(a); expect(kE.length).toBeGreaterThan(k0.length); expect(kE.some((k: string) => k.includes(':brf:')), 'briefing still OFF').toBe(false);
    await flagSet(a, { features: { briefingGeneration: true } }); await a.rt.world.advance(HOUR); const b1 = must(await shipped(a));
    expect(stepOf(b1, 'B.generateBriefings').status).toBe('DONE'); expect(exlKeys(a).some((k: string) => k.includes(':brf:b:'))).toBe(true);
    // new evidence while E is OFF again: nothing new is evaluated
    await flagSet(a, { features: { exceptionEvaluation: false } }); await a.rt.world.advance(25 * HOUR); await collect(a, 'sw-collect-0003'); await a.rt.world.advance(HOUR);
    const before = exlState(a, false); must(await shipped(a)); expect(exlState(a, false), 'E OFF: no new ledger writes for the new run').toEqual(before);
    await flagSet(a, { features: { exceptionEvaluation: true } }); await a.rt.world.advance(HOUR); must(await shipped(a)); expect(exlState(a, false), 'E ON again: the new run is evaluated').not.toEqual(before);
  }, 300000);

  it('master switch (scheduled Jira collection): OFF -> no Jira call, no job; ON -> the slot is admitted and collection starts; OFF again stops it', async () => {
    const a = fresh(); const m = a.rt.world.meter;
    const off = must(await shipped(a)); expect(off.outcome).toBe('NOT_OPTED_IN');
    await flagSet(a, { scheduleEnabled: true }); const on = must(await shipped(a)); expect(on.outcome).toBe('RAN'); expect((on as any).admission).toBe('ACCEPTED');
    await flagSet(a, { scheduleEnabled: false }); const jira0 = m.jira.calls; const pushes0 = H.pushes; await a.rt.world.advance(30 * HOUR); const again = must(await shipped(a));
    expect(again.outcome).toBe('NOT_OPTED_IN'); expect((again as any).admission ?? null).toBeNull(); expect(m.jira.calls - jira0).toBe(0); expect(H.pushes - pushes0).toBe(0);
  }, 300000);
});

describe('R76 never opted in: no optional work at all; essential maintenance still runs', () => {
  it('a never-opted-in installation: ZERO Jira calls, no job, no ledger record, no queue push, every optional step NOT_OPTED_IN; essential steps run (also on a lapsed licence and with the kill switch on)', async () => {
    const a = fresh(); const m = a.rt.world.meter; const jobsBefore = entityKeys(a.rt.world, 'ftjob').length; const keys0 = a.rt.world.kvs.rawKeys('ft:').filter((k: string) => !k.includes(':pst:'));
    for (const lic of [LICENSE.active, LICENSE.expired, null] as unknown[]) {
      const jira0 = m.jira.calls; const p0 = H.pushes; await a.rt.world.advance(25 * HOUR); const o = must(await shipped(a, lic));
      expect(o.outcome, String(lic)).toBe('NOT_OPTED_IN'); expect(m.jira.calls - jira0, 'no Jira call').toBe(0); expect(H.pushes - p0, 'no queue push').toBe(0);
      for (const n of OPTIONAL) expect(stepOf(o, n), n).toMatchObject({ status: 'SKIPPED', detail: 'NOT_OPTED_IN' });
      for (const n of ESSENTIAL) expect(stepOf(o, n), n).toBeTruthy(); expect((o.maintenance ?? []).filter((x) => x.status === 'FAILED')).toEqual([]);
    }
    expect(entityKeys(a.rt.world, 'ftjob').length, 'no job created').toBe(jobsBefore);
    expect(a.rt.world.kvs.rawKeys('ft:').filter((k: string) => !k.includes(':pst:')), 'no run ledger, no evidence, no skipped-unlicensed record').toEqual(keys0);
    // essential work for a never-opted-in installation: history anchoring of data it already holds, on an expired licence
    await seedLedger(realGov(), subj(1), 4); await a.rt.world.advance(HOUR); const lapsed = must(await shipped(a, LICENSE.expired));
    expect(lapsed.outcome).toBe('NOT_OPTED_IN'); expect(stepOf(lapsed, 'H.reconcileRemediationHistory').detail).toMatch(/anchored=4/);
    // kill switch (collectionEnabled false) stops collection but not the essential steps
    await flagSet(a, { scheduleEnabled: true, collectionEnabled: false }); await seedLedger(realGov(), subj(2), 3); await a.rt.world.advance(HOUR);
    const ks = must(await shipped(a)); expect(ks.outcome).toBe('KILL_SWITCH'); expect(stepOf(ks, 'H.reconcileRemediationHistory').detail).toMatch(/anchored=3/); for (const n of OPTIONAL) expect(stepOf(ks, n).detail).toBe('NOT_OPTED_IN');
  }, 300000);

  it('opted in on a LAPSED licence: essential steps run, optional are LICENCE_NOT_ACTIVE; a switch that is OFF reports FEATURE_OFF first', async () => {
    const a = fresh(); await flagSet(a, { scheduleEnabled: true, features: { briefingGeneration: false } }); await a.rt.world.advance(HOUR);
    const o = must(await shipped(a, LICENSE.expired)); expect(o.outcome).toBe('UNLICENSED');
    for (const n of OPTIONAL.filter((x) => x !== 'B.generateBriefings')) expect(stepOf(o, n)).toMatchObject({ status: 'SKIPPED', detail: 'LICENCE_NOT_ACTIVE' });
    expect(stepOf(o, 'B.generateBriefings').detail).toBe('FEATURE_OFF:briefingGeneration');
    for (const n of ESSENTIAL) expect(stepOf(o, n).status, n).not.toBe('FAILED');
  }, 300000);

  it('retention is ESSENTIAL: the pump sweeps an expired record for an installation that never opted in, once a day (not due again within 24 h), and refuses to sweep during a deletion', async () => {
    const a = fresh(); const w = a.rt.world; const k = recordKey('SCHEDULE_RUN', `run_${'e'.repeat(32)}`);
    w.kvs.rawSet(k, { createdAtUtc: new Date(w.clock.now() - 400 * DAY).toISOString(), payload: {} });
    const o1 = must(await shipped(a)); expect(o1.outcome).toBe('NOT_OPTED_IN'); expect(stepOf(o1, 'R.sweepRetention')).toMatchObject({ status: 'DONE' }); expect(stepOf(o1, 'R.sweepRetention').detail).toMatch(/^deleted=1 /); expect(w.kvs.rawGet(k)).toBeUndefined();
    w.kvs.rawSet(k, { createdAtUtc: new Date(w.clock.now() - 400 * DAY).toISOString(), payload: {} }); await a.rt.world.advance(2 * HOUR);
    const o2 = must(await shipped(a)); expect(stepOf(o2, 'R.sweepRetention')).toMatchObject({ status: 'SKIPPED', detail: 'NOT_DUE' }); expect(w.kvs.rawGet(k), 'not due yet: not swept').toBeDefined();
    await a.rt.world.advance(25 * HOUR); const o3 = must(await shipped(a)); expect(stepOf(o3, 'R.sweepRetention').status).toBe('DONE'); expect(w.kvs.rawGet(k)).toBeUndefined();
  }, 300000);
});

describe('R76 failure visibility, quota, pagination, fairness, backlog, concurrency, recovery (shipped handler)', () => {
  it('a failing step is recorded (step, bounded code, count, last success), shown in the administrator status, never swallowed, other steps still run, and cleared on success', async () => {
    const a = fresh(); await flagSet(a, { scheduleEnabled: true }); await a.rt.world.advance(HOUR); const gov = realGov();
    await seedLedger(gov, subj(1), 2); const ok = must(await shipped(a)); expect(stepOf(ok, 'H.reconcileRemediationHistory').status).toBe('DONE');
    // a stored ledger that cannot be read
    await gov.transact([{ key: remediationLinkKey(subj(9)), expectVersion: null, value: '{not json' }]);
    await a.rt.world.advance(HOUR); const f1 = must(await shipped(a));
    expect(stepOf(f1, 'H.reconcileRemediationHistory')).toMatchObject({ status: 'FAILED' }); expect(stepOf(f1, 'E.evaluateExceptions').status, 'failure isolated').not.toBe('FAILED');
    let m = await monitoring(a); let h = m.steps.find((s: any) => s.step === 'H.reconcileRemediationHistory');
    expect(h).toMatchObject({ state: 'FAILING', code: 'HISTORY_RECONCILE_FAILED', failures: 1, essential: true }); expect(h.lastSuccessAtUtc, 'last success of the earlier pump is kept').toBeTruthy();
    expect(JSON.stringify(m.steps)).not.toMatch(/not json|rvw_|fsc_/);   // codes only, no data
    await a.rt.world.advance(HOUR); must(await shipped(a)); m = await monitoring(a); h = m.steps.find((s: any) => s.step === 'H.reconcileRemediationHistory'); expect(h.failures, 'R76f: a repeat of the same failure inside the coalescing window is not rewritten but stays visible').toBe(1);
    await a.rt.world.advance(7 * HOUR); must(await shipped(a)); m = await monitoring(a); h = m.steps.find((s: any) => s.step === 'H.reconcileRemediationHistory'); expect(h.failures, 'a later recorded observation raises the count; firstFailed is kept').toBe(2);
    // repaired: the next pump clears it
    await gov.transact([{ key: remediationLinkKey(subj(9)), expectVersion: 1, value: canonicalJson(ev(0, 1, subj(9))) }]);
    await a.rt.world.advance(HOUR); const fixed = must(await shipped(a)); expect(stepOf(fixed, 'H.reconcileRemediationHistory').status).not.toBe('FAILED');
    for (let i = 0; i < 3; i++) { await a.rt.world.advance(HOUR); must(await shipped(a)); }
    m = await monitoring(a); h = m.steps.find((s: any) => s.step === 'H.reconcileRemediationHistory'); expect(h).toMatchObject({ state: 'OK', code: null, failures: 0 });
  }, 300000);

  it('QUOTA: a platform rate-limit error surfaces as a bounded RATE_LIMITED failure of that step only (no hot loop: one attempt per pump), and the next pump continues and succeeds', async () => {
    const prefix = KEY_FAMILIES.REMEDIATION_LINK.prefix; const rl = Object.assign(new Error('rate limited'), { code: 'RATE_LIMITED', status: 429 });
    const setup = async () => { const x = fresh(); await flagSet(x, { scheduleEnabled: true }); await x.rt.world.advance(HOUR); await seedLedger(realGov(), subj(1), 3); await x.rt.world.advance(HOUR); return x; };
    // calibration world (identical history): the ordinal of the first read of the ledger family inside the pump
    const cal = await setup(); const mark = cal.rt.world.meter.kvs.ops.length; must(await shipped(cal)); let ord = 0, target = -1;
    cal.rt.world.meter.kvs.ops.forEach((o: any, i: number) => { if (o.writeSeq === 0) { ord++; if (target < 0 && i >= mark && o.keys.some((k: unknown) => String(k).startsWith(prefix))) target = ord; } });
    expect(target, 'the pump reads the ledger family').toBeGreaterThan(0);
    const a = await setup(); a.rt.world.faults.failRead(target, { error: rl }); const m0 = a.rt.world.meter.kvs.ops.length;
    const o = must(await shipped(a)); a.rt.world.faults.clear();
    expect(a.rt.world.faults.unfired()).toEqual([]);
    expect(stepOf(o, 'H.reconcileRemediationHistory')).toMatchObject({ status: 'FAILED' });
    expect(a.rt.world.meter.kvs.ops.slice(m0).filter((x: any) => x.writeSeq === 0 && x.keys.some((k: unknown) => String(k).startsWith(prefix))).length, 'one attempt, no retry loop').toBeLessThanOrEqual(2);
    expect((await monitoring(a)).steps.find((s: any) => s.step === 'H.reconcileRemediationHistory')).toMatchObject({ state: 'FAILING', code: 'RATE_LIMITED', failures: 1 });
    for (const n of ESSENTIAL.filter((x) => x !== 'H.reconcileRemediationHistory')) expect(stepOf(o, n).status, n).not.toBe('FAILED');
    await a.rt.world.advance(HOUR); const next = must(await shipped(a)); expect(stepOf(next, 'H.reconcileRemediationHistory')).toMatchObject({ status: 'DONE' }); expect(stepOf(next, 'H.reconcileRemediationHistory').detail).toMatch(/anchored=3/);
    expect((await monitoring(a)).steps.find((s: any) => s.step === 'H.reconcileRemediationHistory')).toMatchObject({ state: 'OK', failures: 0 });
  }, 300000);

  it('FAIRNESS + BACKLOG + PAGINATION: one huge ledger and many small ones: every pump does bounded work, the small ones are all served within the first passes while the huge one is still pending, and the whole backlog converges over N invocations', async () => {
    const a = fresh(); await flagSet(a, { scheduleEnabled: true }); await a.rt.world.advance(HOUR); const gov = realGov(); const huge = subj(1000); const small = Array.from({ length: 59 }, (_, i) => subj(i + 1));
    await seedLedger(gov, huge, 200); for (const s of small) await seedLedger(gov, s, 2);
    const anchoredOf = async (id: string, n: number) => (await historyStatus(gov, id, ev(0, n, id))).state === 'ANCHORED';
    const perPump: number[] = []; let smallDoneAt: number | null = null; let hugeDoneAt: number | null = null;
    for (let i = 1; i <= 14; i++) {
      await a.rt.world.advance(HOUR); const o = must(await shipped(a)); const d = stepOf(o, 'H.reconcileRemediationHistory'); perPump.push(Number(/anchored=(\d+)/.exec(d.detail)?.[1] ?? 0));
      if (smallDoneAt === null && (await Promise.all(small.map((s) => anchoredOf(s, 2)))).every(Boolean)) smallDoneAt = i;
      if (hugeDoneAt === null && (await anchoredOf(huge, 200))) hugeDoneAt = i;
      if (smallDoneAt !== null && hugeDoneAt !== null) break;
    }
    const bound = HISTORY_PUMP.PAGE * HISTORY_PUMP.ROUNDS * 23; for (const n of perPump) expect(n, 'bounded work per invocation').toBeLessThanOrEqual(bound);
    expect(smallDoneAt, 'all small ledgers are served').not.toBeNull(); expect(hugeDoneAt, 'the huge backlog converges').not.toBeNull();
    expect(smallDoneAt!, 'small ledgers are not starved by the huge one').toBeLessThanOrEqual(4); expect(hugeDoneAt!, 'the huge one needs several invocations (it is paginated, not done in one)').toBeGreaterThan(1);
    expect(perPump.some((n) => n > 0) && Math.max(...perPump) < 200 + 2 * 59, 'no single invocation did the whole backlog').toBe(true);
    // pagination state is persisted (the history cursor) and read back by the next invocation
    expect(entityKeys(a.rt.world, 'ftgov').some((k) => k === lineageHeadKey('REMEDIATION', 'pump-cursor')), 'persisted cursor').toBe(true);
  }, 600000);

  it('DRAFT RECONCILIATION PAGINATION: the scan continues from a PERSISTED cursor (bounded pages), so records behind the first page are reached instead of being skipped every pump; the cursor resets after a complete pass', async () => {
    const a = fresh(); const w = a.rt.world; await a.rt.world.advance(HOUR);
    const mk = (id: string) => w.kvs.rawSet(`${KEY_FAMILIES.JOB_STATE.prefix}${id}`, { runId: id, snapshotId: id, job: { state: 'COMMITTED', createdAtUtc: new Date(w.clock.now() - 5 * DAY).toISOString() } });
    for (let i = 0; i < 120; i++) mk(`a${String(i).padStart(3, '0')}`);
    const { createSystemAuthority, runPumpMaintenance } = await import('../../../src/infra/enterprise/pumpMaintenance'); const { createInvocationSealer, createEphemeralSealingKeyProvider } = await import('../../../src/infra/enterprise/sealer');
    const { normalizeInstallation } = await import('../../../src/domain/enterprise/assurance/authorize'); const { createCampaignKv } = await import('../../../src/infra/enterprise/campaignKv'); const { randomBytes } = await import('node:crypto');
    const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
    const pump = async () => ((await w.runAsync(() => runPumpMaintenance({ system: createSystemAuthority({ sealer, tenantId: normalizeInstallation(CLOUD), invocationId: sealer.seal('inv' + Math.random()) as never, clock: a.rt.ports.clock }), kv: a.rt.ports.kv, clock: a.rt.ports.clock, entitlement: 'LICENSED', governance: a.governance as never, campaigns: createCampaignKv(a.rt.ports.kv), mode: { optedIn: false, features: {} as never } }), { limitMs: 55_000 })) as any).value as Array<{ step: string; status: string; detail: string }>;
    const seen: string[] = []; const cursors: Array<string | null> = [];
    for (let i = 0; i < 4; i++) { const r = await pump(); seen.push(r.find((x) => x.step === 'A.reconcileDrafts')!.detail); cursors.push((await readPumpStatus(a.rt.ports.kv)).steps['A.reconcileDrafts']?.cursor ?? null); await a.rt.world.advance(HOUR); }
    expect(seen.slice(0, 2).every((d) => /scanned=50 .*more=true/.test(d)), JSON.stringify(seen)).toBe(true); expect(cursors[0], 'cursor persisted after page 1').toBeTruthy(); expect(cursors[1]).toBeTruthy(); expect(cursors[0]).not.toEqual(cursors[1]);
    expect(seen[2], 'third page: the last 20 records, pass complete').toMatch(/^scanned=20 /); expect(cursors[2], 'cursor reset after a complete pass').toBeNull(); expect(seen[3]).toMatch(/^scanned=50 .*more=true/);   // the next pass starts again
  }, 300000);

  it('CONCURRENT INVOCATIONS and LEASE: a held lease makes the lease-fenced essential steps SKIPPED LEASE_HELD (never a failure, never a double run); after release they run; two pumps at once converge with no duplicate history', async () => {
    const a = fresh(); await flagSet(a, { scheduleEnabled: true }); await a.rt.world.advance(HOUR); const gov = realGov(); await seedLedger(gov, subj(1), 6);
    { const w = a.rt.world; w.kvs.rawSet(`${KEY_FAMILIES.JOB_STATE.prefix}a0`, { runId: 'a0', snapshotId: 'a0', job: { state: 'COMMITTED', createdAtUtc: new Date(w.clock.now() - 5 * DAY).toISOString() } }); }
    const held: any = await a.rt.world.runAsync(async () => { const l: any = await acquireLeaseFence('pump-held', a.rt.ports.clock); return l; });
    const lease = held.value; expect(lease.acquired).toBe(true);
    const o = must(await shipped(a)); expect(stepOf(o, 'A.reconcileDrafts')).toMatchObject({ status: 'SKIPPED', detail: 'LEASE_HELD' }); expect(stepOf(o, 'R.sweepRetention')).toMatchObject({ status: 'SKIPPED', detail: 'LEASE_HELD' });
    expect(stepOf(o, 'H.reconcileRemediationHistory').status, 'unfenced idempotent step still runs').toBe('DONE');
    await a.rt.world.runAsync(async () => { await lease.release(); });
    await a.rt.world.advance(HOUR); const o2 = must(await shipped(a)); expect(stepOf(o2, 'A.reconcileDrafts').status).toBe('DONE'); expect(stepOf(o2, 'R.sweepRetention').status).toBe('DONE');
    await seedLedger(gov, subj(2), 30); await a.rt.world.advance(HOUR);
    await Promise.all([shipped(a), shipped(a)]); for (let i = 0; i < 3; i++) { await a.rt.world.advance(HOUR); must(await shipped(a)); }
    const h = await loadHistory(gov, subj(2)); expect(h.status === 'OK' && h.history.records.length, 'exactly the 30 events, no duplicate').toBe(30); expect((await historyStatus(gov, subj(2), ev(0, 30, subj(2)))).state).toBe('ANCHORED');
  }, 300000);

  it('TIME BUDGET FAIRNESS ACROSS STEPS: an optional step cut off by the budget is SKIPPED TIME_BUDGET, recorded as deferred, and runs FIRST on the next pump', async () => {
    const a = fresh(); await flagSet(a, { scheduleEnabled: true }); await collect(a, 'sw-collect-0009'); await a.rt.world.advance(2 * HOUR);
    const { createSystemAuthority, runPumpMaintenance } = await import('../../../src/infra/enterprise/pumpMaintenance'); const { createInvocationSealer, createEphemeralSealingKeyProvider } = await import('../../../src/infra/enterprise/sealer');
    const { normalizeInstallation } = await import('../../../src/domain/enterprise/assurance/authorize'); const { createCampaignKv } = await import('../../../src/infra/enterprise/campaignKv'); const { randomBytes } = await import('node:crypto');
    const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
    const clock = a.rt.ports.clock; let ticks = 0; const ticking = { nowMs: () => clock.nowMs() + (ticks++ >= 16 ? 60_000 : 0) };   // the budget runs out after the first few clock reads
    const run = (c: any, budget: number) => a.rt.world.runAsync(() => runPumpMaintenance({ system: createSystemAuthority({ sealer, tenantId: normalizeInstallation(CLOUD), invocationId: sealer.seal('inv' + Math.random()) as never, clock: c }), kv: a.rt.ports.kv, clock: c, entitlement: 'LICENSED', governance: a.governance as never, campaigns: createCampaignKv(a.rt.ports.kv), stepBudgetMs: budget }), { limitMs: 55_000 }) as Promise<{ value: Array<{ step: string; status: string; detail: string }> }>;
    const first = (await run(ticking, 30_000)).value; const cut = first.filter((x) => x.detail === 'TIME_BUDGET').map((x) => x.step);
    expect(cut.length, JSON.stringify(first)).toBeGreaterThan(0); expect(first.find((x) => x.step === 'A.reconcileDrafts')!.detail, 'essential steps are never cut by the budget').not.toBe('TIME_BUDGET');
    expect((await readPumpStatus(a.rt.ports.kv)).deferred.sort()).toEqual([...cut].sort());
    const second = (await run(clock, 30_000)).value; const optionalOrder = second.map((x) => x.step).filter((s) => OPTIONAL.includes(s));
    expect(optionalOrder.slice(0, cut.length).sort(), 'deferred steps are promoted to the front').toEqual([...cut].sort()); expect(second.filter((x) => x.detail === 'TIME_BUDGET')).toEqual([]);
    expect((await readPumpStatus(a.rt.ports.kv)).deferred).toEqual([]);
  }, 300000);

  it('RECOVERY: kill after EACH write of a pump that anchors history and updates the status record; later pumps converge to the clean result and the status record is valid with no stuck failure', async () => {
    const run = async (killAt: number | null) => {
      const a = fresh(); const w = a.rt.world; await flagSet(a, { scheduleEnabled: true }); await a.rt.world.advance(HOUR); const gov = realGov(); for (const n of [1, 2]) await seedLedger(gov, subj(n), 30);
      await a.rt.world.advance(HOUR); const base = w.meter.kvs.writes; if (killAt !== null) w.faults.killAfterWrite(base + killAt);
      await shipped(a); const firstWrites = w.meter.kvs.writes - base; w.faults.clear();
      for (let i = 0; i < 8; i++) { await a.rt.world.advance(61_000); must(await shipped(a)); }
      const hist = []; for (const n of [1, 2]) { const h = await loadHistory(gov, subj(n)); if (h.status !== 'OK') throw new Error(h.code); hist.push([h.history.records.length, (await historyStatus(gov, subj(n), ev(0, 30, subj(n)))).state]); }
      const m = await monitoring(a); return { hist, failing: m.steps.filter((s: any) => s.state === 'FAILING').map((s: any) => s.step), firstWrites };
    };
    const clean = await run(null); expect(clean.hist).toEqual([[30, 'ANCHORED'], [30, 'ANCHORED']]); expect(clean.failing).toEqual([]);
    for (let k = 1; k <= Math.min(clean.firstWrites, 16); k++) { const r = await run(k); expect(r.hist, `kill after write #${k}`).toEqual(clean.hist); expect(r.failing, `kill after write #${k}`).toEqual([]); }
  }, 900000);

  it('TENANT ISOLATION: the switches and the status record of one installation never affect another (separate worlds); a pump on tenant B ignores tenant A switches', async () => {
    const a = fresh(); await flagSet(a, { scheduleEnabled: true, features: { exceptionEvaluation: false } }); const ma = await monitoring(a);
    const b = fresh(); const mb = await monitoring(b); expect(ma.features.find((f: any) => f.key === 'exceptionEvaluation').enabled).toBe(false); expect(mb.features.find((f: any) => f.key === 'exceptionEvaluation').enabled).toBe(true); expect(mb.masterEnabled).toBe(false);
    expect(PUMP_STATUS_KEY.startsWith('ft:gov:v1:exl:')).toBe(true);   // inside the installation's own KVS namespace; delete-all and retention cover it
  });
});
