/**
 * R77 OPINTEL: scheduled drift detection against STORED inventory snapshots -> typed recommendations (real inventory store, in-memory KV). Read-only on Jira, idempotent, resumable, bounded.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { KvStore, SetOptions } from '../../../src/domain/enterprise/kvPort';
import { appendBatch, refOf, saveSnapshot, requestHashOf } from '../../../src/infra/enterprise/inventoryStore';
import { buildInventoryPayload, datasetIdFor } from '../../../src/domain/enterprise/inventory/inventory';
import { detectDriftRecommendationsStep } from '../../../src/infra/enterprise/opintelDriftStep';
import { listRecommendations, loadRecommendation, saveRecommendationVersion } from '../../../src/infra/enterprise/opintelStore';
import { approve, buildRecommendation, countsAsRemediation, isFail, markHandedOff, recordExecution, recordVerification } from '../../../src/domain/enterprise/opintel/controlEngine';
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
const f = (i: string, n: string, t = 'text') => ({ i, n, t, c: false, s: 1, x: 1, u: 'UNKNOWN' as const, d: null, r: false });
async function snap(kv: KvStore, id: string, at: string, fields: ReturnType<typeof f>[], complete = true) {
  const ds = datasetIdFor(requestHashOf(id), 'fields'); const a = await appendBatch(kv, ds, fields, 0); if (a.ok === false) throw new Error(a.errors.join());
  return saveSnapshot(kv, { clientRequestId: id, nowIso: at, build: (seq) => buildInventoryPayload({ seq, runId: null, runContentHash: null, accounts: null, groupNames: null, fields: { complete, reason: complete ? null : 'X', unreadable: 0, readCount: fields.length, dataset: refOf(ds, a.refs) }, trashed: null }) });
}
const T1 = '2026-12-01T00:00:00.000Z', T2 = '2026-12-02T00:00:00.000Z', T3 = '2026-12-03T00:00:00.000Z';
const clock = { nowMs: () => Date.parse('2026-12-10T00:00:00.000Z') } as never;

describe('drift detection step over stored inventory snapshots', () => {
  it('fewer than two snapshots: NOT_APPLICABLE (null), nothing written', async () => {
    const kv = memoryKv(); expect(await detectDriftRecommendationsStep({ kv, clock })).toBeNull(); await snap(kv, 'a', T1, [f('customfield_1', 'Budget')]); const w = kv.sets; expect(await detectDriftRecommendationsStep({ kv, clock })).toBeNull(); expect(kv.sets).toBe(w);
  });
  it('two snapshots: a removed field becomes a RESTORE recommendation, a changed one a REVERT, an added one review-only; stored, verifiable, PROPOSED, not remediation', async () => {
    const kv = memoryKv(); await snap(kv, 'a', T1, [f('customfield_1', 'Budget'), f('customfield_2', 'Owner')]); await snap(kv, 'b', T2, [f('customfield_2', 'Owner renamed'), f('customfield_3', 'Extra')]);
    const d = await detectDriftRecommendationsStep({ kv, clock }); expect(d).toMatch(/status=RECOMMENDED created=3 existing=0 omitted=0/);
    const l = await listRecommendations(kv); expect(l.invalid).toEqual([]); expect(l.recommendations.map((r) => r.proposal.kind).sort()).toEqual(['DRIFT_RESTORE', 'DRIFT_REVERT', 'DRIFT_REVIEW']);
    expect(l.recommendations.every((r) => r.lifecycle.state === 'PROPOSED' && !countsAsRemediation(r) && r.lifecycle.proposedBy.kind === 'SYSTEM_JOB')).toBe(true);
    expect(l.recommendations.every((r) => r.proposal.createdAtUtc === T2)).toBe(true);   // deterministic: the newer snapshot's time, not the clock
  });
  it('IDEMPOTENT: a second run on the same pair writes nothing; a new snapshot makes a new pair; a crash before the marker re-creates nothing (existing counted)', async () => {
    const kv = memoryKv(); await snap(kv, 'a', T1, [f('customfield_1', 'Budget')]); await snap(kv, 'b', T2, [f('customfield_9', 'Other')]);
    await detectDriftRecommendationsStep({ kv, clock }); const w = kv.sets; expect(await detectDriftRecommendationsStep({ kv, clock })).toEqual({ skip: 'PAIR_ALREADY_EVALUATED' }); expect(kv.sets).toBe(w);
    const mk = [...kv.data.keys()].find((k) => k.includes('rec:m:'))!; kv.data.delete(mk);   // simulate a crash after the records and before the marker
    expect(await detectDriftRecommendationsStep({ kv, clock })).toMatch(/created=0 existing=2/);
    await snap(kv, 'c', T3, [f('customfield_9', 'Other'), f('customfield_8', 'N')]); expect(await detectDriftRecommendationsStep({ kv, clock })).toMatch(/created=1/);
  });
  it('NEGATIVE: an incomplete side is NOT compared: no recommendation, marker records notCompared, and the step does not report "no drift"', async () => {
    const kv = memoryKv(); await snap(kv, 'a', T1, [f('customfield_1', 'Budget')]); await snap(kv, 'b', T2, [f('customfield_2', 'Other')], false);
    const d = await detectDriftRecommendationsStep({ kv, clock }); expect(d).toMatch(/status=NOT_COMPARABLE created=0/); expect(d).toMatch(/notCompared=\d+/); expect((await listRecommendations(kv)).recommendations).toEqual([]);
  });
  it('NEGATIVE: not opted in -> skipped before anything is read; corrupt index entry or unreadable snapshot are named skips, never a silent success', async () => {
    const kv = memoryKv(); await snap(kv, 'a', T1, [f('customfield_1', 'B')]); await snap(kv, 'b', T2, [f('customfield_2', 'C')]);
    let reads = 0; const spy = { ...kv, get: async (k: string) => { reads++; return kv.get(k); }, set: kv.set.bind(kv), delete: kv.delete.bind(kv), list: kv.list.bind(kv) } as KvStore;
    expect(await detectDriftRecommendationsStep({ kv: spy, clock, monitoringOptIn: async () => false })).toEqual({ skip: 'MONITORING_NOT_OPTED_IN' }); expect(reads).toBe(0);
    const idx = [...kv.data.keys()].filter((k) => k.includes('_inventory-index')).sort(); kv.data.set(idx[1], { junk: true }); expect(await detectDriftRecommendationsStep({ kv, clock })).toEqual({ skip: 'INDEX_ENTRY_INVALID' });
    const kv2 = memoryKv(); await snap(kv2, 'a', T1, [f('customfield_1', 'B')]); await snap(kv2, 'b', T2, [f('customfield_2', 'C')]); for (const k of [...kv2.data.keys()]) if (k.includes(':pev_')) kv2.data.delete(k);
    expect(await detectDriftRecommendationsStep({ kv: kv2, clock })).toEqual({ skip: 'SNAPSHOT_UNREADABLE' });
  });
  it('bounded: more than 25 changes store exactly 25 and report the exact omitted count', async () => {
    const kv = memoryKv(); const many = Array.from({ length: 33 }, (_, i) => f(`customfield_${100 + i}`, `F${i}`)); await snap(kv, 'a', T1, many); await snap(kv, 'b', T2, [f('customfield_1', 'Keep')]);
    const d = await detectDriftRecommendationsStep({ kv, clock }); expect(d).toMatch(/created=25 existing=0 omitted=9/);   // 33 removed + 1 added = 34 candidates
  });
});

describe('recommendation store: create-only versions, re-verified on read', () => {
  const H = 'a'.repeat(64); const A = derivePseudonym(RAW_ACCOUNT_IDS[0], testHmac());
  const rec = () => { const r = buildRecommendation({ kind: 'DRIFT_RESTORE', intent: 'RESTORE', subject: { section: 'fields', id: 'customfield_1', name: null }, basis: { source: 'INVENTORY_DRIFT', evidenceHash: H, fromRef: null, toRef: null }, rationale: 'r', evidence: [], limitations: [], proposedBy: SYSTEM_JOB_ACTOR, nowUtc: T1 }); if (isFail(r)) throw new Error(r.code); return r.rec; };
  it('versions are create-only (a lost race reports EXISTS), the newest version wins on read, and the full lifecycle persists to a verified remediation only after read-back', async () => {
    const kv = memoryKv(); let r = rec(); expect(await saveRecommendationVersion(kv, r)).toEqual({ status: 'CREATED', code: null }); expect(await saveRecommendationVersion(kv, r)).toEqual({ status: 'EXISTS', code: null });
    const ok = <T>(x: any): T => { if (isFail(x)) throw new Error(x.code); return x.rec; };
    r = ok(approve(r, A, T1)); await saveRecommendationVersion(kv, r); r = ok(markHandedOff(r, T1)); await saveRecommendationVersion(kv, r);
    r = ok(recordExecution(r, { proposalHash: r.proposalHash, outcome: 'APPLIED', receiptRef: 'wc_1', executedAtUtc: T2 }, T2)); await saveRecommendationVersion(kv, r);
    const mid = await loadRecommendation(kv, r.recId); expect(mid).toMatchObject({ status: 'FOUND' }); expect((mid as any).rec.lifecycle.state).toBe('EXECUTED_UNVERIFIED'); expect(countsAsRemediation((mid as any).rec)).toBe(false);
    r = ok(recordVerification(r, { observedEvidenceHash: 'b'.repeat(64), observedAtUtc: T3, independent: true, conditionHolds: true }, T3)); await saveRecommendationVersion(kv, r);
    const end = await loadRecommendation(kv, r.recId); expect(countsAsRemediation((end as any).rec)).toBe(true); expect((await listRecommendations(kv)).recommendations).toHaveLength(1);
  });
  it('NEGATIVE: a tampered stored record is reported INVALID with its key (never skipped, never trusted); an altered proposal cannot be saved; bad ids are refused', async () => {
    const kv = memoryKv(); const r = rec(); await saveRecommendationVersion(kv, r); const key = [...kv.data.keys()].find((k) => k.includes(':r:'))!;
    kv.data.set(key, { ...r, proposal: { ...r.proposal, subject: { ...r.proposal.subject, id: 'customfield_9' } } });
    expect(await loadRecommendation(kv, r.recId)).toMatchObject({ status: 'INVALID', code: 'PROPOSAL_TAMPERED', key }); const l = await listRecommendations(kv); expect(l.recommendations).toEqual([]); expect(l.invalid).toEqual([{ key, code: 'PROPOSAL_TAMPERED' }]);
    expect(await saveRecommendationVersion(memoryKv(), { ...r, proposalHash: 'f'.repeat(64) })).toMatchObject({ status: 'REFUSED', code: 'PROPOSAL_TAMPERED' }); expect(await loadRecommendation(kv, 'bad')).toMatchObject({ status: 'INVALID' }); expect(await loadRecommendation(memoryKv(), 'rec_' + '0'.repeat(32))).toEqual({ status: 'NOT_FOUND' });
  });
});

describe('wiring pins', () => {
  const src = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');
  it('the step is wired inside E.evaluateExceptions (same switch, same capability, no second scheduler, no new tier row); neither module can call Jira or write config', () => {
    const pump = src('src/infra/enterprise/pumpMaintenance.ts'); expect(pump).toMatch(/detectDriftRecommendationsStep\(\{ kv: p\.kv, clock: p\.clock \}\)/); expect(pump).not.toMatch(/'M\.detectDriftRecommendations'/);
    for (const f of ['src/infra/enterprise/opintelDriftStep.ts', 'src/infra/enterprise/opintelStore.ts']) expect(src(f).replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/@forge|requestJira|fetch\(|asUser|asApp|routeFromAbsolute|writes\//);
    const manifest = src('manifest.yml'); expect(manifest).not.toMatch(/write:|manage:|delete:/);
  });
});
