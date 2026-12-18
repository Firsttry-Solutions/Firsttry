/**
 * R77 CR-14 / A9 / A10 acceptance through the REAL registry: changes since last review (read-only list over committed runs), baseline designation, drift acknowledgement.
 * Hostile cases: installation isolation, licence lapse class per key, paging bounds, truncation disclosure, tampered stores, forged hashes, expired baseline, free-text guard, no person identifier stored.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';

const who = { accountId: 'SYN_admin' };
const spec = () => customSpec('small', { name: 'chg', users: 30, projects: 4, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never;
const schemesOf = (a: any) => (a.rt.world as any).tenant.schemes as Array<{ permissions: any[] }>;
async function setup() {
  const a = makeAcceptance({ identity: 'ON', tenant: spec() });
  let n = 0;
  const collect = async () => { const req = `chg-collect-${String(++n).padStart(4, '0')}`; await a.rt.world.advance(25 * 3_600_000); let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); return r.data.job.jobId as string; };
  const get = (p: Record<string, unknown> = {}) => a.call('ft_getChangesSinceReview_v1', p as never, who);
  return { a, collect, get };
}
const widen = (a: any) => { const g = ((a.rt.world as any).tenant.groups as string[])[2]; for (const sc of schemesOf(a)) sc.permissions.push({ permission: 'BROWSE_PROJECTS', holder: { type: 'group', parameter: g, group: { name: g, groupId: 'abcdef012345' } } }); };
const narrow = (a: any) => { for (const sc of schemesOf(a)) sc.permissions = sc.permissions.filter((p: any) => !(p.holder?.type === 'anyone')); };

describe('changes since last review (CR-14), baseline (A9), acknowledgement (A10)', () => {
  it('no deep run, one run, and two identical runs: NOT_AVAILABLE with a reason, then an empty list labelled with the two times and never "all clear"', async () => {
    const { a, collect, get } = await setup();
    expect((await get()).data).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS' });
    await collect(); const d1 = (await get()).data;
    expect(d1).toMatchObject({ status: 'NOT_AVAILABLE' }); expect(['ONLY_ONE_RUN_WITH_DEEP_DATASETS', 'NO_COMMITTED_RUN_WITH_DEEP_DATASETS']).toContain(d1.reason);
    await collect(); const d = (await get()).data;
    expect(d.status).toBe('COMPARED'); expect(d.items).toEqual([]); expect(d.emptyStatement).toMatch(/^No change between \d{4}-.*Z and \d{4}-.*Z\.$/); expect(d.emptyStatement).not.toMatch(/all.clear/i);
    expect(d.basis).toBe('PREVIOUS_RUN'); expect(d.summary.permissionRelevant).toBe(0);
    expect(a.errors).toEqual([]);
  }, 300000);

  it('seeded scheme-grant widening and narrowing are listed with direction, labelled with both times, attribution UNKNOWN_NO_AUDIT_SOURCE, paged, and never name an actor', async () => {
    const { a, collect, get } = await setup();
    const r1 = await collect(); widen(a); narrow(a); const r2 = await collect();
    const d = (await get()).data;
    expect(d.status).toBe('COMPARED'); expect(d.basis).toBe('PREVIOUS_RUN'); expect(d.from.runId).toBe(r1); expect(d.to.runId).toBe(r2);
    expect(d.from.collectedAtUtc < d.to.collectedAtUtc).toBe(true);
    expect(d.items.length).toBeGreaterThan(1);
    const dirs = new Set(d.items.map((x: any) => x.direction)); expect(dirs.has('WIDENED')).toBe(true); expect(dirs.has('NARROWED')).toBe(true);
    expect(d.items.some((x: any) => x.entity === 'GROUP_GRANT' && x.direction === 'WIDENED')).toBe(true); expect(d.items.some((x: any) => x.entity === 'ANYONE_GRANT' && x.direction === 'NARROWED')).toBe(true);
    for (const x of d.items) { expect(x.attribution).toBe('UNKNOWN_NO_AUDIT_SOURCE'); expect(['PROJECT_NAME', 'PROJECT_KEY_LABEL', 'ACCOUNT_TOTAL']).not.toContain(x.entity); }
    expect(d.attribution.status).toBe('UNKNOWN_NO_AUDIT_SOURCE'); expect(d.notEvaluated.length).toBeGreaterThan(0);
    expect(JSON.stringify(d)).not.toMatch(/SYN_admin|accountId/); expect(JSON.stringify(d.display)).toMatch(/Who: UNKNOWN_NO_AUDIT_SOURCE/);
    // paging bounds and truncation disclosure
    const p1 = (await get({ limit: 1 })).data; expect(p1.items).toHaveLength(1); expect(p1.nextOffset).toBe(1);
    const p2 = (await get({ limit: 1, offset: 1 })).data; expect(p2.items[0].id).not.toBe(p1.items[0].id);
    const all: string[] = []; for (let off: number | null = 0; off !== null;) { const pg = (await get({ limit: 2, offset: off })).data; all.push(...pg.items.map((x: any) => x.id)); off = pg.nextOffset; }
    expect(all).toEqual(d.items.map((x: any) => x.id)); expect(new Set(all).size).toBe(all.length); expect(all.length).toBe(d.summary.permissionRelevant);
    expect(d.summary).toMatchObject({ engineOmittedItems: 0, truncated: false });
    for (const bad of [{ limit: 0 }, { limit: 51 }, { limit: 1.5 }, { offset: -1 }, { offset: 5001 }, { offset: '1' }, { includeAcknowledged: 'yes' }, { extra: 1 }]) expect(await get(bad), JSON.stringify(bad)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(a.errors).toEqual([]);
  }, 300000);

  it('baseline: designate (audited, idempotent, versioned), compare against it, stale/foreign/forged requests refused, newest-as-baseline is not "no change", lapse stops only the write', async () => {
    const { a, collect, get } = await setup();
    const r1 = await collect(); widen(a); const r2 = await collect(); narrow(a); const r3 = await collect();
    const v0 = (await get()).data; expect(v0.basis).toBe('PREVIOUS_RUN'); expect(v0.candidates.map((c: any) => c.runId)).toEqual([r3, r2, r1]);
    const des = (runId: string, expectedSeq: number, w: any = who) => a.call('ft_designateBaseline_v1', { runId, expectedSeq } as never, w);
    const first = await des(r1, 0); expect(first).toMatchObject({ ok: true, data: { status: 'APPLIED', baseline: { seq: 1, runId: r1 } } }); expect(first.data.auditEventIds).toHaveLength(1);
    expect(await des(r1, 0)).toMatchObject({ ok: true, data: { status: 'REPLAY', baseline: { seq: 1 } } });
    expect(await des(r2, 0)).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(await des('run-does-not-exist-1', 1)).toMatchObject({ ok: false, code: 'RUN_NOT_ELIGIBLE' });
    for (const bad of [{ runId: r1 }, { runId: '', expectedSeq: 1 }, { runId: 'a b', expectedSeq: 1 }, { runId: r1, expectedSeq: -1 }, { runId: r1, expectedSeq: 1.2 }, { runId: r1, expectedSeq: 1, extra: 1 }, { runId: 5, expectedSeq: 1 }]) expect(await a.call('ft_designateBaseline_v1', bad as never, who), JSON.stringify(bad)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    const d = (await get()).data; expect(d.basis).toBe('BASELINE'); expect(d.baseline).toMatchObject({ seq: 1, runId: r1 }); expect(d.from.runId).toBe(r1); expect(d.to.runId).toBe(r3);
    const stored = a.rt.world.kvs.rawGet('ft:gov:v1:policy:_review-baseline:0000000001') as any;
    expect(Object.keys(stored).sort()).toEqual(['collectedAtUtc', 'contentHash', 'designatedAtUtc', 'kind', 'previous', 'runContentHash', 'runId', 'schemaVersion', 'seq']); expect(JSON.stringify(stored)).not.toMatch(/SYN_|accountId|actor/i);
    // a second version links to the first; designating the newest run says nothing-to-compare, not "no change"
    expect(await des(r3, 1)).toMatchObject({ ok: true, data: { status: 'APPLIED', baseline: { seq: 2 } } });
    expect((a.rt.world.kvs.rawGet('ft:gov:v1:policy:_review-baseline:0000000002') as any).previous).toEqual({ seq: 1, contentHash: stored.contentHash });
    const nw = (await get()).data; expect(nw.status).toBe('BASELINE_IS_NEWEST'); expect(nw.statement).toMatch(/not an all-clear/); expect(nw.items).toBeUndefined();
    // licence lapse: the list stays readable, designation (new governance write) is refused
    const lapsed = { ...who, license: { active: false } };
    expect(await des(r1, 2, lapsed)).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    expect(await a.call('ft_getChangesSinceReview_v1', {} as never, lapsed)).toMatchObject({ ok: true });
    // not an administrator: every key refused
    a.transport.script = 'NOT_ADMIN';
    for (const [k, p] of [['ft_getChangesSinceReview_v1', {}], ['ft_designateBaseline_v1', { runId: r1, expectedSeq: 2 }], ['ft_acknowledgeChanges_v1', { baselineSeq: 1, driftHash: 'a'.repeat(64), reasonCode: 'EXPECTED_CHANGE', expectedSeq: 0 }]] as const) expect(await a.call(k, p as never, who), k).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
    expect(a.errors).toEqual([]);
  }, 300000);

  it('acknowledgement: bound to the change set shown (forged or stale hash refused), idempotent, hides the set, REAPPEARS on a different change, privacy-guarded note, no actor stored, tampered store refused', async () => {
    const { a, collect, get } = await setup();
    const r1 = await collect(); await a.call('ft_designateBaseline_v1', { runId: r1, expectedSeq: 0 } as never, who);
    widen(a); await collect();
    const d = (await get()).data; expect(d).toMatchObject({ status: 'COMPARED', basis: 'BASELINE' }); expect(d.acknowledgement.state).toBe('NONE'); const hash = d.driftHash as string; const n = d.summary.permissionRelevant as number; expect(n).toBeGreaterThan(0);
    const ack = (p: Record<string, unknown>) => a.call('ft_acknowledgeChanges_v1', { baselineSeq: 1, driftHash: hash, reasonCode: 'EXPECTED_CHANGE', expectedSeq: 0, ...p } as never, who);
    expect(await ack({ driftHash: 'f'.repeat(64) })).toMatchObject({ ok: false, code: 'CHANGE_SET_CHANGED' });
    expect(await ack({ baselineSeq: 2 })).toMatchObject({ ok: false, code: 'CONFLICT' });
    for (const bad of [{ reasonCode: 'WHATEVER' }, { driftHash: 'xyz' }, { note: 'mail me at jane.doe@example.com' }, { note: 'ping @jdoe' }, { note: 'a'.repeat(201) }, { note: 'bad\u0000note' }, { note: 5 }, { expectedSeq: -1 }, { baselineSeq: 0 }, { extra: 1 }]) expect(await ack(bad), JSON.stringify(bad).slice(0, 50)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    const ok1 = await ack({ note: 'Planned change ticket reviewed offline' }); expect(ok1).toMatchObject({ ok: true, data: { status: 'APPLIED', acknowledgement: { seq: 1, itemCount: n } } }); expect(ok1.data.auditEventIds).toHaveLength(1);
    expect(await ack({ reasonCode: 'ACCEPTED_RISK' })).toMatchObject({ ok: true, data: { status: 'REPLAY', acknowledgement: { seq: 1, reasonCode: 'EXPECTED_CHANGE' } } });
    const stored = a.rt.world.kvs.rawGet('ft:gov:v1:policy:_drift-ack:0000000001') as any; expect(stored.note).toBe('Planned change ticket reviewed offline'); expect(JSON.stringify(stored)).not.toMatch(/SYN_|accountId|actor/i);
    const h = (await get()).data; expect(h.acknowledgement).toMatchObject({ state: 'ACKNOWLEDGED', reasonCode: 'EXPECTED_CHANGE', seq: 1 }); expect(h.items).toEqual([]); expect(h.itemsHiddenAsAcknowledged).toBe(true); expect(h.summary.permissionRelevant).toBe(n);
    const sh = (await get({ includeAcknowledged: true })).data; expect(sh.items.length).toBeGreaterThan(0); expect(sh.itemsHiddenAsAcknowledged).toBe(false);
    // re-change: a different change set is a different hash, so the change reappears and the old acknowledgement does not cover it
    narrow(a); await collect();
    const again = (await get()).data; expect(again.driftHash).not.toBe(hash); expect(again.acknowledgement.state).toBe('EARLIER_SET_ACKNOWLEDGED_SET_CHANGED'); expect(again.items.length).toBeGreaterThan(0);
    expect(await ack({})).toMatchObject({ ok: false, code: 'CHANGE_SET_CHANGED' });
    expect(await ack({ driftHash: again.driftHash, expectedSeq: 0 })).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(await ack({ driftHash: again.driftHash, expectedSeq: 1, reasonCode: 'CHANGE_APPROVED_ELSEWHERE' })).toMatchObject({ ok: true, data: { status: 'APPLIED', acknowledgement: { seq: 2 } } });
    expect((a.rt.world.kvs.rawGet('ft:gov:v1:policy:_drift-ack:0000000002') as any).previous.contentHash).toBe(stored.contentHash);
    // lapse: write refused, list still readable
    expect(await a.call('ft_acknowledgeChanges_v1', { baselineSeq: 1, driftHash: again.driftHash, reasonCode: 'ACCEPTED_RISK', expectedSeq: 2 } as never, { ...who, license: { active: false } })).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    // tampered stores are refused, never silently ignored
    const k2 = 'ft:gov:v1:policy:_drift-ack:0000000002'; const v2 = a.rt.world.kvs.rawGet(k2) as any;
    a.rt.world.kvs.rawSet(k2, { ...v2, reasonCode: 'ACCEPTED_RISK' }); expect(await get()).toMatchObject({ ok: false, code: 'ACK_STORE_INVALID' }); a.rt.world.kvs.rawSet(k2, v2); expect(await get()).toMatchObject({ ok: true });
    const kb = 'ft:gov:v1:policy:_review-baseline:0000000001'; const vb = a.rt.world.kvs.rawGet(kb) as any;
    a.rt.world.kvs.rawSet(kb, { ...vb, runId: 'other-run-id-1' }); expect(await get()).toMatchObject({ ok: false, code: 'BASELINE_STORE_INVALID' });
    expect(a.errors).toEqual([]);
  }, 300000);

  it('an acknowledgement needs a baseline and something to acknowledge; an expired baseline is BASELINE_NOT_READABLE, never "no change"', async () => {
    const { a, collect, get } = await setup();
    const r1 = await collect();
    const ack = (p: Record<string, unknown>) => a.call('ft_acknowledgeChanges_v1', { baselineSeq: 1, driftHash: 'a'.repeat(64), reasonCode: 'EXPECTED_CHANGE', expectedSeq: 0, ...p } as never, who);
    const before = a.rt.world.kvs.rawKeys('ft:gov:v1:chunk:');
    await collect(); expect(await ack({})).toMatchObject({ ok: false, code: 'NO_BASELINE_DESIGNATED' });
    expect(await a.call('ft_designateBaseline_v1', { runId: r1, expectedSeq: 0 } as never, who)).toMatchObject({ ok: true });
    const keep = new Map(before.map((k) => [k, a.rt.world.kvs.rawGet(k)]));
    for (const k of keep.keys()) a.rt.world.kvs.rawDelete(k);
    const d = (await get()).data; expect(d.status).toBe('NOT_AVAILABLE'); expect(['BASELINE_NOT_READABLE', 'RUN_NOT_READABLE']).toContain(d.reason); expect(d.items).toBeUndefined();
    expect(await ack({})).toMatchObject({ ok: false, code: 'NOTHING_COMPARED' });
    for (const [k, v] of keep) a.rt.world.kvs.rawSet(k, v);
  }, 300000);

  it('installation isolation and storage footprint: a baseline in one installation is invisible in another; only the two declared id prefixes are written', async () => {
    const A = await setup(), B = await setup();
    const a1 = await A.collect(); await A.collect(); await B.collect(); await B.collect();
    await A.a.call('ft_designateBaseline_v1', { runId: a1, expectedSeq: 0 } as never, who);
    expect((await A.get()).data.basis).toBe('BASELINE'); expect((await B.get()).data.basis).toBe('PREVIOUS_RUN');
    expect(await B.a.call('ft_designateBaseline_v1', { runId: a1, expectedSeq: 1 } as never, who)).toMatchObject({ ok: false, code: 'CONFLICT' });   // A's baseline version is not visible here
    expect(B.a.rt.world.kvs.rawKeys('ft:gov:v1:policy:')).toEqual([]);
    expect(A.a.rt.world.kvs.rawKeys('ft:gov:v1:policy:')).toEqual(['ft:gov:v1:policy:_review-baseline:0000000001']);
  }, 300000);
});
