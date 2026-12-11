/**
 * R77 OPS-JOURNEY 2: scheduled recurrence monitoring of VERIFIED clean-ups against newer STORED inventory snapshots (real inventory store, real recommendation store, in-memory KV; no Jira call is possible).
 * Idle writes nothing; an incomplete snapshot is not used; a field active again regresses the record; replays are create-only.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { KvStore, SetOptions } from '../../../src/domain/enterprise/kvPort';
import { appendBatch, refOf, saveSnapshot, requestHashOf } from '../../../src/infra/enterprise/inventoryStore';
import { buildInventoryPayload, datasetIdFor } from '../../../src/domain/enterprise/inventory/inventory';
import { monitorRecurrenceStep } from '../../../src/infra/enterprise/opintelMonitorStep';
import { listRecommendations, loadRecommendation, saveRecommendationVersion } from '../../../src/infra/enterprise/opintelStore';
import { approve, buildRecommendation, countsAsRemediation, isFail, markHandedOff, recordExecution, recordProof, recordVerification, type Recommendation } from '../../../src/domain/enterprise/opintel/controlEngine';
import { SYSTEM_JOB_ACTOR, derivePseudonym } from '../../../src/domain/enterprise/actorRef';
import { testHmac, RAW_ACCOUNT_IDS } from '../../__mocks__/enterprise-fixtures';

function memoryKv(): KvStore & { data: Map<string, unknown>; sets: number } {
  const data = new Map<string, unknown>(); const o = { data, sets: 0 } as { data: Map<string, unknown>; sets: number };
  return Object.assign(o, {
    async get(k: string) { return data.get(k); },
    async set(k: string, v: unknown, opt?: SetOptions) { if (opt?.failIfExists && data.has(k)) { const e = new Error('KEY_ALREADY_EXISTS'); (e as any).code = 'KEY_ALREADY_EXISTS'; throw e; } o.sets++; data.set(k, JSON.parse(JSON.stringify(v))); },
    async delete(k: string) { data.delete(k); },
    async list(prefix: string, cursor: string | null, limit: number) { const all = [...data.keys()].filter((k) => k.startsWith(prefix)).sort(); const start = cursor ? Number(cursor) : 0; const keys = all.slice(start, start + limit); return { keys, nextCursor: start + limit < all.length ? String(start + limit) : null }; },
  }) as never;
}
const E = (i: string, n: string) => ({ i, n, t: 'text', c: true, s: 0, x: 0, u: 'UNKNOWN' as const, d: null, r: false });
const TR = (i: string, n: string) => ({ i, n, d: '2026-12-01' });
async function snap(kv: KvStore, id: string, at: string, fields: ReturnType<typeof E>[], trashed: ReturnType<typeof TR>[], o: { fieldsComplete?: boolean; trashedComplete?: boolean } = {}) {
  const fd = datasetIdFor(requestHashOf(id), 'fields'), td = datasetIdFor(requestHashOf(id), 'trashedFields');
  const a = await appendBatch(kv, fd, fields, 0), b = await appendBatch(kv, td, trashed, 0); if (a.ok === false || b.ok === false) throw new Error('PACK');
  return saveSnapshot(kv, { clientRequestId: id, nowIso: at, build: (seq) => buildInventoryPayload({ seq, runId: null, runContentHash: null, accounts: null, groupNames: null,
    fields: { complete: o.fieldsComplete !== false, reason: o.fieldsComplete === false ? 'X' : null, unreadable: 0, readCount: fields.length, dataset: refOf(fd, a.refs) }, trashed: { complete: o.trashedComplete !== false, reason: o.trashedComplete === false ? 'X' : null, unreadable: 0, readCount: trashed.length, dataset: refOf(td, b.refs) } }) });
}
const T0 = '2026-12-01T00:00:00.000Z', TP = '2026-12-02T00:00:00.000Z', T2 = '2026-12-03T00:00:00.000Z', T3 = '2026-12-04T00:00:00.000Z';
const clock = { nowMs: () => Date.parse('2026-12-10T00:00:00.000Z') } as never;
const A = derivePseudonym(RAW_ACCOUNT_IDS[0], testHmac());
/** a PROVEN clean-up of customfield_1 (proof recorded at TP) */
async function proven(kv: KvStore, field = 'customfield_1'): Promise<Recommendation> {
  const ok = (x: any): Recommendation => { if (isFail(x)) throw new Error(x.code); return x.rec; };
  let r = ok(buildRecommendation({ kind: 'CLEAN_UP_CANDIDATE', intent: 'CLEAN_UP', subject: { section: 'custom_field', id: field, name: 'Legacy' }, basis: { source: 'DUPLICATE_UNUSED', evidenceHash: 'a'.repeat(64), fromRef: null, toRef: null }, rationale: 'r', evidence: [], limitations: [], change: { operation: 'TRASH_FIELD', fieldId: field, fieldType: 'text' }, proposedBy: SYSTEM_JOB_ACTOR, nowUtc: T0 }));
  r = ok(approve(r, A, T0)); r = ok(markHandedOff(r, T0)); r = ok(recordExecution(r, { proposalHash: r.proposalHash, outcome: 'APPLIED', receiptRef: 'wc_1', executedAtUtc: T0 }, T0));
  const TV = '2026-12-01T12:00:00.000Z';
  r = ok(recordVerification(r, { observedEvidenceHash: 'b'.repeat(64), observedAtUtc: TV, independent: true, conditionHolds: true }, TV)); r = ok(recordProof(r, 'wc_1', TP));
  expect((await saveRecommendationVersion(kv, r)).status).toBe('CREATED'); return r;
}
const stateOf = async (kv: KvStore, r: Recommendation) => ((await loadRecommendation(kv, r.recId)) as any).rec.lifecycle.state as string;

describe('recurrence monitoring step (pump sub-step)', () => {
  it('IDLE writes nothing: no verified clean-up, or no snapshot newer than the record, changes no key and reports null', async () => {
    const kv = memoryKv(); expect(await monitorRecurrenceStep({ kv, clock })).toBeNull(); expect(kv.sets).toBe(0);
    const r = await proven(kv); await snap(kv, 'a', T0, [], [TR('customfield_1', 'Legacy')]);   // taken BEFORE the proof: not an observation of the proven state
    const w = kv.sets; expect(await monitorRecurrenceStep({ kv, clock })).toBeNull(); expect(kv.sets).toBe(w); expect(await stateOf(kv, r)).toBe('PROVEN');
  });
  it('a newer COMPLETE snapshot with the field still in the trash keeps it MONITORING; a replay writes nothing more', async () => {
    const kv = memoryKv(); const r = await proven(kv); await snap(kv, 'b', T2, [E('customfield_9', 'Other')], [TR('customfield_1', 'Legacy')]);
    expect(await monitorRecurrenceStep({ kv, clock })).toMatch(/holds=1 regressed=0/); expect(await stateOf(kv, r)).toBe('MONITORING'); const rec = ((await loadRecommendation(kv, r.recId)) as any).rec; expect(countsAsRemediation(rec)).toBe(true);
    const w = kv.sets; expect(await monitorRecurrenceStep({ kv, clock })).toBeNull(); expect(kv.sets).toBe(w);
    await snap(kv, 'c', T3, [], [TR('customfield_1', 'Legacy')]); expect(await monitorRecurrenceStep({ kv, clock })).toMatch(/holds=1/); expect(await stateOf(kv, r)).toBe('MONITORING');
  });
  it('the field ACTIVE again in a newer snapshot regresses the record: it stops counting as a clean-up; nothing is proposed or changed', async () => {
    const kv = memoryKv(); const r = await proven(kv); await snap(kv, 'b', T2, [E('customfield_1', 'Legacy')], []);
    expect(await monitorRecurrenceStep({ kv, clock })).toMatch(/regressed=1/); expect(await stateOf(kv, r)).toBe('REGRESSED'); expect(countsAsRemediation(((await loadRecommendation(kv, r.recId)) as any).rec)).toBe(false);
    expect((await listRecommendations(kv)).recommendations).toHaveLength(1);
  });
  it('NEGATIVE: an incomplete field list, an incomplete trashed list, a missing snapshot and a field in neither list change nothing (named skip or inconclusive, never "holds")', async () => {
    const a = memoryKv(); const ra = await proven(a); expect(await monitorRecurrenceStep({ kv: a, clock })).toEqual({ skip: 'NO_INVENTORY_SNAPSHOT' });
    await snap(a, 'b', T2, [], [TR('customfield_1', 'Legacy')], { fieldsComplete: false }); const w = a.sets; expect(await monitorRecurrenceStep({ kv: a, clock })).toEqual({ skip: 'SNAPSHOT_NOT_COMPLETE' }); expect(a.sets).toBe(w); expect(await stateOf(a, ra)).toBe('PROVEN');
    const b = memoryKv(); const rb = await proven(b); await snap(b, 'b', T2, [], [TR('customfield_1', 'Legacy')], { trashedComplete: false }); expect(await monitorRecurrenceStep({ kv: b, clock })).toEqual({ skip: 'SNAPSHOT_NOT_COMPLETE' }); expect(await stateOf(b, rb)).toBe('PROVEN');
    const c = memoryKv(); const rc = await proven(c); await snap(c, 'b', T2, [E('customfield_9', 'x')], []); expect(await monitorRecurrenceStep({ kv: c, clock })).toMatch(/inconclusive=1/); expect(await stateOf(c, rc)).toBe('PROVEN');
  });
  it('NEGATIVE: not opted in is skipped before anything is read; unreadable chunks are a named skip; non-clean-up and unverified recommendations are ignored', async () => {
    const kv = memoryKv(); await proven(kv); await snap(kv, 'b', T2, [], [TR('customfield_1', 'Legacy')]); let reads = 0; const spy = { ...kv, get: async (k: string) => { reads++; return kv.get(k); }, set: kv.set.bind(kv), delete: kv.delete.bind(kv), list: kv.list.bind(kv) } as KvStore;
    expect(await monitorRecurrenceStep({ kv: spy, clock, monitoringOptIn: async () => false })).toEqual({ skip: 'MONITORING_NOT_OPTED_IN' }); expect(reads).toBe(0);
    for (const k of [...kv.data.keys()]) if (k.includes(':ds_') || k.includes('chunk')) kv.data.delete(k); expect(await monitorRecurrenceStep({ kv, clock })).toMatchObject({ skip: expect.stringMatching(/SNAPSHOT_UNREADABLE|SNAPSHOT_NOT_COMPLETE/) });
    const k2 = memoryKv(); const un = buildRecommendation({ kind: 'CLEAN_UP_CANDIDATE', intent: 'CLEAN_UP', subject: { section: 'custom_field', id: 'customfield_1', name: 'L' }, basis: { source: 'DUPLICATE_UNUSED', evidenceHash: 'a'.repeat(64), fromRef: null, toRef: null }, rationale: 'r', evidence: [], limitations: [], change: { operation: 'TRASH_FIELD', fieldId: 'customfield_1', fieldType: 'text' }, proposedBy: SYSTEM_JOB_ACTOR, nowUtc: T0 });
    if (isFail(un)) throw new Error(un.code); await saveRecommendationVersion(k2, un.rec); await snap(k2, 'b', T2, [E('customfield_1', 'L')], []); const w = k2.sets; expect(await monitorRecurrenceStep({ kv: k2, clock })).toBeNull(); expect(k2.sets).toBe(w);
  });
  it('wiring pin: inside the existing E.evaluateExceptions step, no second scheduler, no Jira or write access in the module', () => {
    const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8'); const pump = src('src/infra/enterprise/pumpMaintenance.ts');
    expect(pump).toMatch(/monitorRecurrenceStep\(\{ kv: p\.kv, clock: p\.clock \}\)/); expect(pump).not.toMatch(/'M\.monitorRecurrence'/); expect(src('src/infra/enterprise/opintelMonitorStep.ts').replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/@forge|requestJira|fetch\(|asUser|asApp|routeFromAbsolute|writes\//);
  });
});
