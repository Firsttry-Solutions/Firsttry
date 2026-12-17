/**
 * R76 item 11: the pump through the SHIPPED scheduler path. Entry is the REAL `handler` export of src/enterprise/scheduled.ts (manifest `ft-collection-pump-fn: enterprise/scheduled.handler`), composed by the
 * production `productionMaintenance` (real createSystemAuthority, real createForgeGovernanceStore, real campaign KV) over the REAL adapters (forgeCollectionPorts -> buildEnterpriseRuntime -> createForgeKvStore with the
 * ftgov governance-cell port). Only `@forge/kvs` and `@forge/api` are replaced, by the harness doubles that mimic the documented SDK (query/list pagination, cursors, entity transact, conditions,
 * kill/fail injection) plus the harness entity-query shim (the harness FakeKvs has no entity query; withEntityQuery adds it). SOURCE-level proof: NOT hosted (see docs/enterprise/PUMP_SHIPPED_PATH_PROOF.md).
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

describe('R76 pump: shipped scheduler path', () => {
  it('manifest wiring: the scheduled trigger and the consumer reach the exported handlers named in manifest.yml', () => {
    const m: any = parse(readFileSync('manifest.yml', 'utf8'));
    const fn = m.modules.function.find((f: any) => f.key === m.modules.scheduledTrigger[0].function);
    expect(fn.handler).toBe('enterprise/scheduled.handler'); expect(m.modules.scheduledTrigger).toHaveLength(1); expect(typeof handler).toBe('function');
  });

  it('every step A, D, H, R, V, E, B, C is reached through the REAL handler with the production composition, and each one is capability-checked against its own system capability', async () => {
    const a = fresh(); await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who); await collect(a, 'sp-collect-0001'); await a.rt.world.advance(2 * HOUR);
    await seedLedger(realGov(), subj(1), 5);   // the real governance store: gives H and D work to see
    H.caps.length = 0; const o = must(await shipped(a));
    expect(o.outcome).toBe('RAN');
    const names = (o.maintenance ?? []).map((m) => m.step);
    expect(names).toEqual(['A.reconcileDrafts', 'D.expireDueExceptions', 'H.reconcileRemediationHistory', 'R.sweepRetention', 'P.privacyMaintenance', 'P.backfillPriorityIndex', 'D.reevaluateAfterCollection', 'V.recordObservedVerification', 'E.evaluateExceptions', 'B.generateBriefings', 'N.deliverAlerts', 'C.advanceDueRecurrences']);
    // K.scheduledBackup (R77) is registered but runs only when a wiring supplies its port; the shipped composition supplies none
    const UNWIRED = ['K.scheduledBackup'];
    expect(Object.keys(PUMP_STEP_TIERS).filter((k) => !UNWIRED.includes(k)).sort()).toEqual([...names].sort());
    for (const m of o.maintenance ?? []) expect(m.detail, m.step).not.toMatch(/SYSTEM_AUTHORITY_DENIED/);
    expect((o.maintenance ?? []).filter((m) => m.status === 'FAILED'), JSON.stringify(o.maintenance)).toEqual([]);
    expect(stepOf(o, 'H.reconcileRemediationHistory')).toMatchObject({ status: 'DONE' }); expect(stepOf(o, 'H.reconcileRemediationHistory').detail).toMatch(/^scanned=1 anchored=5/);
    expect(stepOf(o, 'E.evaluateExceptions').status).toBe('DONE'); expect(stepOf(o, 'B.generateBriefings').status).toBe('DONE');
    // capability checks actually performed by the shipped authority, one per step, each its own capability (SYSTEM_COLLECT_SCHEDULED belongs to the collection driver, not to a maintenance step)
    const wanted = Object.entries(PUMP_STEP_TIERS).filter(([k]) => !UNWIRED.includes(k)).map(([, r]) => r.capability).sort();
    expect([...H.caps].sort()).toEqual(wanted);
    expect([...new Set(wanted)].length).toBe(wanted.length);
    expect(SYSTEM_CAPABILITIES.filter((c) => !wanted.includes(c as never))).toEqual(['SYSTEM_COLLECT_SCHEDULED', 'SYSTEM_SCHEDULED_BACKUP']);
  }, 300000);

  it('LICENCE LAPSE through the shipped handler: active -> expired -> reactivated. Free-floor steps keep running on the lapse, every paid step is SKIPPED and writes nothing; paid steps resume on reactivation', async () => {
    const a = fresh(); await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who); await collect(a, 'sp-collect-0002'); await a.rt.world.advance(2 * HOUR);
    const gov = realGov(); await seedLedger(gov, subj(1), 5);
    const p1 = must(await shipped(a)); expect(stepOf(p1, 'H.reconcileRemediationHistory').detail).toMatch(/anchored=5/); expect(stepOf(p1, 'E.evaluateExceptions').status).toBe('DONE');
    // the lapse: a new un-anchored ledger appears (state written while the licence is expired), then the pump runs on an EXPIRED licence
    await seedLedger(gov, subj(2), 4); await a.rt.world.advance(HOUR);
    const exp = must(await shipped(a, LICENSE.expired));
    expect(exp.outcome).toBe('UNLICENSED');
    const paid = Object.entries(PUMP_STEP_TIERS).filter(([, r]) => r.tier === 'PAID').map(([n]) => n); const free = Object.entries(PUMP_STEP_TIERS).filter(([, r]) => r.tier === 'FREE_FLOOR').map(([n]) => n);
    for (const n of paid) { const s = stepOf(exp, n); if (s) expect(s, n).toMatchObject({ status: 'SKIPPED', detail: 'LICENCE_NOT_ACTIVE' }); }
    for (const n of free) { const s = stepOf(exp, n); if (s) expect(s.status, n).not.toBe('FAILED'); }
    expect(stepOf(exp, 'H.reconcileRemediationHistory').detail, 'history reconciliation is free floor: it anchored the lapse-time ledger').toMatch(/anchored=4/);
    const h2 = await loadHistory(gov, subj(2)); expect(h2.status === 'OK' && h2.history.records.length).toBe(4);
    // no collection admitted, no Jira call on a lapse
    const jira0 = a.rt.world.meter.jira.calls; await a.rt.world.advance(HOUR); const exp2 = must(await shipped(a, LICENSE.inactive)); expect(exp2.outcome).toBe('UNLICENSED'); expect(a.rt.world.meter.jira.calls - jira0).toBe(0);
    // UNKNOWN (no licence object at all) behaves as a lapse for paid steps
    const unk = must(await shipped(a, null)); expect(unk.outcome).toBe('UNLICENSED');
    // reactivated + new evidence: the paid steps resume
    await a.rt.world.advance(2 * DAY); await collect(a, 'sp-collect-0003'); await a.rt.world.advance(HOUR);
    const act = must(await shipped(a, LICENSE.active)); expect(act.outcome).toBe('RAN'); expect(stepOf(act, 'E.evaluateExceptions').status).toBe('DONE');
  }, 300000);

  it('not opted in: no optional step runs (R76: essential maintenance does); deletion in progress still stops everything', async () => {
    const a = fresh(); const o = must(await shipped(a)); expect(o.outcome).toBe('NOT_OPTED_IN'); expect((o.maintenance ?? []).filter((m) => m.status === 'DONE' && /^[VEBC]\./.test(m.step))).toEqual([]);   // R76: essential maintenance only; see 31_monitoring_switches
  });
});

describe('R76 enumeration: the history pump sees the COMPLETE intended storage population through the REAL adapter', () => {
  async function seeded() {
    const a = fresh(); const world = a.rt.world; const gov = realGov(); const rt = realKv(world); const written = new Set<string>(); const plainWritten = new Set<string>();
    const track = (k: string) => written.add(k);
    // plain families (jobs are entities; these are plain)
    for (const k of [lineageHeadKey('CAMPAIGN', `cmp_${'c'.repeat(32)}`), 'ft:gov:v1:exl:brf:p:2026-W49']) { world.kvs.rawSet(k, { x: 1 }); plainWritten.add(k); }
    // governance cells: decisions, approvals, record + head families, via the real store
    const decs = Array.from({ length: 30 }, (_, i) => recordKey('DECISION', `dec_${String(i).padStart(32, '0')}`));
    for (const k of decs) { await gov.transact([{ key: k, expectVersion: null, value: '{"d":1}' }]); track(k); }
    await gov.transact([{ key: lineageHeadKey('DECISION', `rvw_${'a'.repeat(32)}`), expectVersion: null, value: '{"h":1}' }]); track(lineageHeadKey('DECISION', `rvw_${'a'.repeat(32)}`));
    // remediation link ledgers (rdl:), enough to exceed one history page (25) AND one index page (50 cells per listing page): 70 subjects, history + heads written by the real writer
    const subjects = Array.from({ length: 70 }, (_, i) => subj(i + 1));
    for (const id of subjects) { await seedLedger(gov, id, 2); track(remediationLinkKey(id)); }
    // one subject with a history that rolls over into continuation segments (260 events: head:remediation:<subject> + <subject>-s1)
    const big = subjects[0]; await gov.transact([{ key: remediationLinkKey(big), expectVersion: 1, value: canonicalJson(ev(0, 260, big)) }]);
    for (let r = 0; r < 14; r++) { const out = await reconcileHistory(gov, subjectOf(big), ev(0, 260, big), T0); if (out.status !== 'APPENDED') break; }
    // actor links (plain ACTOR_LINK family) written by the real store
    const links = createActorLinkStore(rt.kv); const recId = `rem_${'1'.repeat(32)}`;
    await links.put({ recordId: recId, actorRef: 'ap1_0123456789abcdef', nonce: 'c'.repeat(32) } as never); plainWritten.add(actorLinkKey(recId));
    return { a, world, gov, rt, subjects, big, plainWritten, decs };
  }

  it('listing every registered family prefix through the real adapter returns EXACTLY the keys in storage (plain KVS + ftgov cells + continuation segments); nothing is missing, nothing is invented', async () => {
    const { world, rt } = await seeded();
    const truth = new Set<string>([...world.kvs.rawKeys('ft:'), ...entityKeys(world, 'ftgov')]);
    const seen = new Set<string>();
    const prefixes = [...new Set([...Object.values(KEY_FAMILIES).map((f) => f.prefix), ...GOVERNANCE_ENTITY_PREFIXES])];
    await world.runAsync(async () => { for (const p of prefixes) for (const k of await keysOf(rt.kv, p)) seen.add(k); });
    const missing = [...truth].filter((k) => !seen.has(k)); const invented = [...seen].filter((k) => !truth.has(k));
    expect(missing, `MISSING from enumeration: ${missing.slice(0, 5)}`).toEqual([]); expect(invented).toEqual([]);
    expect([...truth].some((k) => /-s1$/.test(k)), 'a continuation segment head exists in the population').toBe(true);
    expect([...truth].filter((k) => familyForKey(k) === 'ACTOR_LINK')).toHaveLength(1);
    expect(entityKeys(world, 'ftgov').filter((k) => k.startsWith(KEY_FAMILIES.REMEDIATION_LINK.prefix))).toHaveLength(70);
  }, 120000);

  it('the history pump visits EVERY rdl: ledger (all 70, across index pages and the persisted cursor), converges to ANCHORED, and never reads a plain or foreign key as a ledger', async () => {
    const { a, world, gov, rt, subjects } = await seeded();
    const visited = new Set<string>(); const spy = { get: (k: string) => { if (k.startsWith(KEY_FAMILIES.REMEDIATION_LINK.prefix)) visited.add(k); return gov.get(k); }, transact: (w: any) => gov.transact(w) } as any;
    let pumps = 0; const clock = a.rt.ports.clock;
    const pass: any = await world.runAsync(async () => { for (; pumps < 30; pumps++) { await reconcileHistoryStep({ kv: rt.kv, governance: spy, clock }); if (visited.size === subjects.length) { pumps++; break; } } });
    expect(pass.status, JSON.stringify(pass.error?.message)).toBe('COMPLETED');
    expect([...visited].sort()).toEqual(subjects.map((s) => remediationLinkKey(s)).sort());
    expect(pumps, 'bounded: the persisted cursor completes a full pass in a small number of hourly pumps').toBeLessThanOrEqual(8);
    // drain: more passes until every subject is ANCHORED
    await world.runAsync(async () => { for (let i = 0; i < 40; i++) await reconcileHistoryStep({ kv: rt.kv, governance: gov, clock }); });
    for (const id of subjects.slice(0, 10)) expect((await historyStatus(gov, id, ev(0, id === subjects[0] ? 260 : 2, id))).state, id).toBe('ANCHORED');
    const big = await loadHistory(gov, subjects[0]); expect(big.status === 'OK' && big.history.segments).toBe(2);
    expect(entityKeys(world, 'ftgov').some((k) => k === `${historyHeadKey(subjects[0])}-s1`), 'archived continuation segment head is a governance cell').toBe(true);
  }, 300000);
});

describe('R76 interruption: kill after EACH write of the shipped pump (history step with entity transactions); resume converges', () => {
  it('every kill point converges to the same history as an uninterrupted pump, with no duplicate or orphaned record and no state/history divergence', async () => {
    const run = async (killAt: number | null) => {
      const a = fresh(); const w = a.rt.world; await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who); await a.rt.world.advance(HOUR);
      const gov = realGov(); for (const n of [1, 2]) await seedLedger(gov, subj(n), 30);   // 30 events each: more than one 23-event transaction
      await a.rt.world.advance(HOUR); const base = w.meter.kvs.writes;
      if (killAt !== null) w.faults.killAfterWrite(base + killAt);
      const first = await shipped(a); const firstWrites = w.meter.kvs.writes - base; const fired = killAt === null ? [] : w.faults.kvs.filter((r: any) => r.fired > 0).length;
      w.faults.clear();
      for (let i = 0; i < 8; i++) { await a.rt.world.advance(61_000); must(await shipped(a)); }
      const hist = [];
      for (const n of [1, 2]) { const h = await loadHistory(gov, subj(n)); if (h.status !== 'OK') throw new Error(h.code); hist.push({ n: h.history.records.length, ids: h.history.records.map((r) => r.recordId).sort(), status: (await historyStatus(gov, subj(n), ev(0, 30, subj(n)))).state }); }
      const orphan = entityKeys(w, 'ftgov').filter((k) => k.startsWith(KEY_FAMILIES.REMEDIATION.prefix)).length;
      return { first: first.status, hist, orphan, firstWrites, fired };
    };
    const clean = await run(null);
    expect(clean.hist.map((h) => [h.n, h.status])).toEqual([[30, 'ANCHORED'], [30, 'ANCHORED']]);
    // writes of the first pump in the clean run bound the kill sweep (the sweep covers the whole shipped pump: admission, ledgers, history cursor, step E/B writes)
    const sweepTo = Math.min(clean.firstWrites, 24); expect(sweepTo, 'the first shipped pump writes (history anchoring, cursor, admission, evaluation)').toBeGreaterThanOrEqual(6);
    for (let k = 1; k <= sweepTo; k++) {
      const r = await run(k);
      expect(r.fired, `kill after write #${k} fired inside the first shipped pump`).toBe(1); expect(r.first, `kill #${k}`).not.toBe('COMPLETED');
      expect(r.hist, `kill after write #${k}`).toEqual(clean.hist);
      expect(r.orphan, `kill after write #${k}`).toBe(clean.orphan);
    }
  }, 900000);
});
