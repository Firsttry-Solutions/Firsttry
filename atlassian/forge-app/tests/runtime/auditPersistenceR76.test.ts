/** R76 AUDITLOG: persistent audit evidence. Unit + hostile tests against the in-memory governance store (LOCAL; no hosted claim). Synthetic ids only. */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { InMemoryGovernanceStore } from '../../src/domain/enterprise/decisions';
import type { StoreWrite, TransactResult } from '../../src/domain/enterprise/decisions/ports';
import { createAuditStore, AUDIT_PENDING_GRACE_MS } from '../../src/infra/enterprise/auditStore';
import { withMandatoryAudit, bestEffortAudit, auditExcerptInput } from '../../src/infra/enterprise/auditCallSite';
import { verifyAuditChain, coverageOf, parseHead, scopeDigestOf, type AuditAppendInput } from '../../src/domain/enterprise/auditEvent';
import { auditEventKey, auditHeadKey, auditLinkKey, KEY_FAMILIES } from '../../src/domain/enterprise/storageKeys';
import { OPERATING_COST_INVENTORY } from '../../src/domain/enterprise/familyInventories';
import type { ActorRef } from '../../src/domain/enterprise/actorRef';

class Store extends InMemoryGovernanceStore {
  failKey: RegExp | null = null; failAll = false; written = 0;
  raw = new Map<string, string>();
  async transact(w: readonly StoreWrite[]): Promise<TransactResult> {
    if (this.failAll || (this.failKey && w.some((x) => this.failKey!.test(x.key)))) throw new Error('STORAGE_DOWN');
    const r = await super.transact(w); if (r.status === 'COMMITTED') this.written += w.length; return r;
  }
  del(key: string): void { (this as unknown as { cells: Map<string, unknown> }).cells.delete(key); }
  put(key: string, value: string): void { const c = (this as unknown as { cells: Map<string, { value: string; version: number }> }).cells; c.set(key, { value, version: (c.get(key)?.version ?? 0) + 1 }); }
}
const T = 'SYN_tenant_a', T2 = 'SYN_tenant_b';
const secret = (s: string) => ({ mac: (m: string) => createHmac('sha256', s).update(m).digest('hex') });
const REF = 'ap1_0123456789abcdef', REF2 = 'ap1_fedcba9876543210';
const actor = (ref: string) => ({ kind: 'PSEUDONYM', ref }) as unknown as ActorRef;
let clockMs = Date.parse('2026-12-01T00:00:00.000Z');
function mk(opts: { maxRecords?: number; binder?: ReturnType<typeof secret> | null; beforeCommit?: () => Promise<void> | void } = {}) {
  const store = new Store();
  const kv = { list: async (prefix: string, cursor: string | null, limit: number) => { const ks = store.keys().filter((k) => k.startsWith(prefix)); const i = cursor ? Number(cursor) : 0; const keys = ks.slice(i, i + limit); return { keys, nextCursor: i + limit < ks.length ? String(i + limit) : null }; }, delete: async (k: string) => { store.del(k); } };
  const audit = createAuditStore({ store, kv, binder: opts.binder === undefined ? secret('install-secret') : opts.binder, nowMs: () => clockMs, maxRecords: opts.maxRecords, beforeCommit: opts.beforeCommit, random: (n) => new Uint8Array(n).fill(7) });
  return { store, kv, audit };
}
let n = 0;
const inp = (o: Partial<AuditAppendInput> = {}): AuditAppendInput => ({ tenantId: T, class: 'MANDATORY', kind: 'DECISION_RECORDED', outcome: 'ALLOWED', subjectRef: 'rvw_' + 'a'.repeat(32), operationId: `op-${++n}-0000000`, occurredAtUtc: new Date(clockMs).toISOString(), ...o });
const allOk = (r: { status: string }) => r.status === 'APPENDED' || r.status === 'REPLAY';

describe('append, chain and verification', () => {
  it('appends a contiguous per-installation chain that verifies, with a truthful coverage statement', async () => {
    const { audit } = mk();
    for (let i = 0; i < 5; i++) expect((await audit.append(inp())).status).toBe('APPENDED');
    const pg = await audit.page({ tenantId: T, limit: 100 }); if ('status' in pg) throw new Error('unavailable');
    expect(pg.records.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5]); expect(pg.chain).toEqual({ verified: true, problems: [] });
    expect(pg.coverage).toMatchObject({ coverageStartKind: 'FROM_FEATURE_ENABLE', historicalGap: true, truncatedByRetention: false, totalKnown: true, total: 5, complete: false });
  });
  it('an empty trail with unknown total is labelled NOT complete and never presented as an empty complete excerpt', async () => {
    const { audit } = mk();
    const ex = await auditExcerptInput(audit, T, { startUtc: '2026-01-01T00:00:00.000Z', endUtc: '2026-12-31T00:00:00.000Z' });
    expect(ex.events).toEqual([]); expect(ex.totalInPeriod).toBeNull();
    expect(ex.coverage).toMatchObject({ complete: false, totalKnown: false, total: null, firstRecordAtUtc: null }); expect(ex.coverage.statement).toMatch(/NOT a complete trail/);
    expect(coverageOf(null, null).complete).toBe(false);
  });
  it('validation refuses identifier shapes, bad class/kind/operation id without echoing input', async () => {
    const { audit } = mk();
    for (const bad of [inp({ subjectRef: 'someone@example.com' }), inp({ kind: 'lower' }), inp({ operationId: 'x' }), inp({ class: 'OTHER' as never }), inp({ occurredAtUtc: 'yesterday' }), inp({ tenantId: '' })]) { const r = await audit.append(bad); expect(r.status).toBe('REFUSED'); expect(JSON.stringify(r)).not.toMatch(/example|someone/); }
  });
});

describe('idempotency, replay and concurrency', () => {
  it('the same operation twice (and replayed after other events) is ONE event; REPLAY returns the original', async () => {
    const { audit } = mk(); const a = inp(); const r1 = await audit.append(a); await audit.append(inp()); const r2 = await audit.append(a);
    expect(r1.status).toBe('APPENDED'); expect(r2).toMatchObject({ status: 'REPLAY', eventId: (r1 as { eventId: string }).eventId, seq: 1 });
    const pg = await audit.page({ tenantId: T }); if ('status' in pg) throw new Error(); expect(pg.records).toHaveLength(2);
  });
  it('concurrent duplicates of one operation produce exactly one event', async () => {
    const { audit } = mk(); const a = inp(); const rs = await Promise.all(Array.from({ length: 6 }, () => audit.append(a)));
    expect(rs.filter((r) => r.status === 'APPENDED')).toHaveLength(1); expect(rs.every(allOk)).toBe(true);
    const pg = await audit.page({ tenantId: T }); if ('status' in pg) throw new Error(); expect(pg.records).toHaveLength(1);
  });
  it('concurrent distinct operations never fork or lose the chain: every APPENDED event is in a verified contiguous chain', async () => {
    const { audit } = mk(); const rs = await Promise.all(Array.from({ length: 6 }, () => audit.append(inp())));
    const ok = rs.filter((r) => r.status === 'APPENDED'); expect(ok.length).toBe(6);
    const pg = await audit.page({ tenantId: T, limit: 100 }); if ('status' in pg) throw new Error(); expect(pg.chain.verified).toBe(true); expect(pg.records.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it('an unreadable head fails closed (UNAVAILABLE) instead of starting a second chain', async () => {
    const { audit, store } = mk(); await audit.append(inp()); store.put(auditHeadKey(), '{broken');
    expect(await audit.append(inp())).toMatchObject({ status: 'UNAVAILABLE', code: 'HEAD_UNREADABLE' });
  });
});

describe('isolation and tamper detection', () => {
  it('an entry verified under another installation scope fails (cross-installation)', async () => {
    const { audit, store } = mk(); await audit.append(inp());
    const e = JSON.parse((await store.get(auditEventKey(1)))!.value);
    expect(verifyAuditChain([e], { seq: 0, hash: '0'.repeat(64) }, scopeDigestOf(T2)).problems).toContain('SCOPE_MISMATCH');
    const pg = await audit.page({ tenantId: T2 }); if ('status' in pg) throw new Error(); expect(pg.chain.verified).toBe(false); expect(pg.chain.problems).toContain('SCOPE_MISMATCH'); expect(pg.records).toHaveLength(0);
  });
  async function seeded() { const m = mk(); for (let i = 0; i < 5; i++) await m.audit.append(inp({ kind: `K${i}` })); return m; }
  const read = async (m: ReturnType<typeof mk>) => { const pg = await m.audit.page({ tenantId: T, limit: 100 }); if ('status' in pg) throw new Error(); return pg; };
  it('detects a modified event (hash mismatch)', async () => { const m = await seeded(); const c = (await m.store.get(auditEventKey(3)))!; m.store.put(auditEventKey(3), c.value.replace('"ALLOWED"', '"DENIED"')); const pg = await read(m); expect(pg.chain.problems).toContain('HASH_MISMATCH'); expect(pg.records.length).toBe(2); });
  it('detects reordering (swapped events)', async () => { const m = await seeded(); const a = (await m.store.get(auditEventKey(2)))!.value, b = (await m.store.get(auditEventKey(3)))!.value; m.store.put(auditEventKey(2), b); m.store.put(auditEventKey(3), a); const pg = await read(m); expect(pg.chain.verified).toBe(false); });
  it('detects an omitted middle event and an omitted tail event', async () => {
    const m = await seeded(); m.store.del(auditEventKey(3)); expect((await read(m)).chain.problems).toContain('OMISSION');
    const m2 = await seeded(); m2.store.del(auditEventKey(5)); expect((await read(m2)).chain.verified).toBe(false);
  });
  it('detects a rewound head (events beyond the head are not silently ignored: tail verification fails against the head count)', async () => {
    const m = await seeded(); const h = JSON.parse((await m.store.get(auditHeadKey()))!.value); m.store.put(auditHeadKey(), JSON.stringify({ ...h, seq: 4, count: 4 }));
    expect((await read(m)).records).toHaveLength(4);   // the head defines the trail; a rewound head is caught when the head hash is compared
    const pg = await read(m); expect(pg.chain.problems).toContain('HEAD_MISMATCH');
  });
  it('the hashed body and the stored event never contain an actor or pseudonym', async () => {
    const m = mk(); await m.audit.append(inp({ attribution: actor(REF) }));
    expect((await m.store.get(auditEventKey(1)))!.value).not.toMatch(/ap1_|actor/); expect((await m.store.get(auditHeadKey()))!.value).not.toMatch(/ap1_/);
  });
});

describe('attribution: bound while it exists, erasable, no resurrection', () => {
  it('a verified link is VERIFIED; substitution, cross-record reuse, cross-installation reuse and a wrong secret are UNVERIFIED', async () => {
    const m = mk(); const r1 = await m.audit.append(inp({ attribution: actor(REF) })) as { eventId: string }; const r2 = await m.audit.append(inp({ attribution: actor(REF2) })) as { eventId: string };
    const state = async (t = T) => { const pg = await m.audit.page({ tenantId: t, limit: 10 }); if ('status' in pg) throw new Error(); return pg.records.map((r) => r.attribution); };
    expect(await state()).toEqual(['VERIFIED', 'VERIFIED']); expect(await state(T2)).toEqual([]);   // another installation scope verifies nothing and returns nothing
    const l1 = JSON.parse((await m.store.get(auditLinkKey(r1.eventId)))!.value), l2 = JSON.parse((await m.store.get(auditLinkKey(r2.eventId)))!.value);
    m.store.put(auditLinkKey(r1.eventId), JSON.stringify({ ...l1, actorRef: REF2 })); expect((await state())[0]).toBe('UNVERIFIED');        // substitution
    m.store.put(auditLinkKey(r1.eventId), JSON.stringify(l1)); m.store.put(auditLinkKey(r2.eventId), JSON.stringify({ ...l1, eventId: r2.eventId })); expect((await state())[1]).toBe('UNVERIFIED'); // link of another record
    m.store.put(auditLinkKey(r2.eventId), JSON.stringify(l2)); expect(await state()).toEqual(['VERIFIED', 'VERIFIED']);
    const other = createAuditStore({ store: m.store, kv: m.kv, binder: secret('other-secret'), nowMs: () => clockMs }); const pg = await other.page({ tenantId: T }); if ('status' in pg) throw new Error(); expect(pg.records.map((r) => r.attribution)).toEqual(['UNVERIFIED', 'UNVERIFIED']);
  });
  it('erasure tombstones the link: record, hashes and chain stay valid, ONE non-identifying event, idempotent, no identity remains', async () => {
    const m = mk(); await m.audit.append(inp({ attribution: actor(REF) })); await m.audit.append(inp({ attribution: actor(REF2) }));
    const before = JSON.parse((await m.store.get(auditEventKey(1)))!.value).entryHash;
    expect(await m.audit.countAttribution(REF)).toMatchObject({ links: 1 });
    expect(await m.audit.scrubAttribution(T, REF, 'erasure-job-0001')).toMatchObject({ links: 1, conflicts: 0 });
    expect(await m.audit.scrubAttribution(T, REF, 'erasure-job-0001')).toMatchObject({ links: 0 });
    const pg = await m.audit.page({ tenantId: T, limit: 10 }); if ('status' in pg) throw new Error();
    expect(pg.chain.verified).toBe(true); expect(pg.records[0].attribution).toBe('ERASED'); expect(pg.records[1].attribution).toBe('VERIFIED'); expect(pg.records[0].entryHash).toBe(before);
    expect(pg.records.filter((r) => r.kind === 'AUDIT_ATTRIBUTION_ERASED')).toHaveLength(1);
    const text = [...(m.store as Store).keys()].map((k) => k); const all = (await Promise.all(text.map(async (k) => (await m.store.get(k))!.value))).join('\n'); expect(all).not.toContain(REF);
  });
  it('no resurrection: a replayed or reconciled append after erasure cannot recreate the link, and a pending intent loses its actor', async () => {
    const m = mk(); const a = inp({ attribution: actor(REF) }); await m.audit.append(a);
    await m.audit.beginIntent(inp({ attribution: actor(REF), operationId: 'op-pending-0001', kind: 'ROLE_GRANTED' }));
    await m.audit.scrubAttribution(T, REF, 'erasure-job-0002');
    expect((await m.audit.append(a)).status).toBe('REPLAY');
    const p = JSON.parse((await m.store.get(m.store.keys().find((k) => k.includes(':aud:p:')) as string))!.value); expect(p.actorRef).toBeNull();
    clockMs += AUDIT_PENDING_GRACE_MS + 1000; await m.audit.reconcile(T);
    const pg = await m.audit.page({ tenantId: T, limit: 10 }); if ('status' in pg) throw new Error(); expect(pg.records.find((r) => r.kind === 'ROLE_GRANTED')!.attribution).toBe('NONE');
  });
});

describe('mandatory-class failure: never success without audit; interrupted-operation recovery', () => {
  const op = (o: Partial<Omit<AuditAppendInput, 'class' | 'outcome' | 'reasonCode'>> = {}) => { const { class: _c, outcome: _o, reasonCode: _r, ...rest } = inp(o); return rest; };
  it('intent write fails: REFUSED before the mutation (fail closed), mutation never runs', async () => {
    const m = mk(); m.store.failKey = /:aud:p:/; let ran = 0;
    const r = await withMandatoryAudit(m.audit, op(), async () => { ran++; return { outcome: 'ALLOWED' as const, value: 1 }; });
    expect(r).toMatchObject({ status: 'REFUSED_AUDIT_UNAVAILABLE' }); expect(ran).toBe(0);
  });
  it('append fails after the mutation: explicit COMPLETED_AUDIT_PENDING with nextAction; reconcile records it idempotently; pending count reaches zero', async () => {
    const m = mk(); const o = op({ operationId: 'op-mand-0000001' });
    const r = await withMandatoryAudit(m.audit, o, async () => { m.store.failKey = /:aud:e:/; return { outcome: 'ALLOWED' as const, value: 'done' }; });
    m.store.failKey = null;
    expect(r).toEqual({ status: 'COMPLETED_AUDIT_PENDING', value: 'done', nextAction: 'AUDIT_RECONCILIATION_RUNS_AUTOMATICALLY' });
    expect(await m.audit.pendingCount()).toBe(1);
    expect(await m.audit.reconcile(T)).toMatchObject({ appended: 0, pending: 1 });          // inside the grace window: the owner may still be running
    clockMs += AUDIT_PENDING_GRACE_MS + 1000;
    expect(await m.audit.reconcile(T)).toMatchObject({ appended: 1, pending: 0 });
    expect(await m.audit.reconcile(T)).toMatchObject({ appended: 0, cleared: 0 });          // idempotent
    const pg = await m.audit.page({ tenantId: T }); if ('status' in pg) throw new Error();
    expect(pg.records).toHaveLength(1); expect(pg.records[0]).toMatchObject({ outcome: 'INTERRUPTED', reasonCode: 'COMPLETION_UNKNOWN' }); expect(pg.coverage.pending).toBe(0);
  });
  it('crash after mutation before audit (process dies: no append, no clear) is recovered by maintenance; a pending count is declared in coverage meanwhile', async () => {
    const m = mk(); const o = { ...op({ operationId: 'op-crash-000001' }), class: 'MANDATORY' as const, outcome: 'ALLOWED' as const, reasonCode: null };
    expect((await m.audit.beginIntent(o)).ok).toBe(true); /* mutation happens; process killed here */
    const mid = await m.audit.page({ tenantId: T }); if ('status' in mid) throw new Error(); expect(mid.coverage.pending).toBe(1); expect(mid.coverage.complete).toBe(false);
    clockMs += AUDIT_PENDING_GRACE_MS + 1; await m.audit.reconcile(T); await m.audit.reconcile(T);
    const pg = await m.audit.page({ tenantId: T }); if ('status' in pg) throw new Error(); expect(pg.records).toHaveLength(1); expect(pg.coverage.pending).toBe(0);
  });
  it('success path records the real outcome (DENIED/ALLOWED) and clears the intent; a throwing mutation records FAILED and rethrows', async () => {
    const m = mk();
    expect(await withMandatoryAudit(m.audit, op({ operationId: 'op-ok-00000001' }), async () => ({ outcome: 'DENIED' as const, value: 7, reasonCode: 'NO_CAPABILITY' }))).toEqual({ status: 'COMPLETED', value: 7 });
    await expect(withMandatoryAudit(m.audit, op({ operationId: 'op-throw-000001' }), async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    const pg = await m.audit.page({ tenantId: T }); if ('status' in pg) throw new Error(); expect(pg.records.map((r) => r.outcome)).toEqual(['DENIED', 'FAILED']); expect(await m.audit.pendingCount()).toBe(0);
  });
  it('best-effort failure never changes the operation outcome', async () => { const m = mk(); m.store.failAll = true; expect(await bestEffortAudit(m.audit, { ...op(), outcome: 'ALLOWED' })).toBe(false); });
  it('no recursive auditing: reading, reconciling and verifying append nothing', async () => {
    const m = mk(); await m.audit.append(inp()); const k = m.store.keys().length; const w = m.store.stats.committed;
    await m.audit.page({ tenantId: T }); await m.audit.reconcile(T); await m.audit.countAttribution(null); await auditExcerptInput(m.audit, T, { startUtc: '2026-01-01T00:00:00.000Z', endUtc: '2027-01-01T00:00:00.000Z' });
    expect(m.store.keys().length).toBe(k); expect(m.store.stats.committed).toBe(w);
  });
});

describe('retention: bounded, truthful truncation, chain still verifies from the new base', () => {
  it('trims beyond the cap in batches, flags truncatedByRetention, removes markers and links, verifies across pages', async () => {
    const m = mk({ maxRecords: 5 }); for (let i = 0; i < 9; i++) await m.audit.append(inp({ attribution: actor(REF) }));
    const r = await m.audit.reconcile(T); expect(r.trimmed).toBe(4);
    const h = parseHead(JSON.parse((await m.store.get(auditHeadKey()))!.value))!; expect(h).toMatchObject({ firstSeq: 5, count: 5, truncated: true });
    expect(m.store.keys().filter((k) => k.includes(':aud:e:'))).toHaveLength(5); expect(m.store.keys().filter((k) => k.includes(':aud:l:'))).toHaveLength(5); expect(m.store.keys().filter((k) => k.includes(':aud:o:'))).toHaveLength(5);
    const p1 = await m.audit.page({ tenantId: T, limit: 3 }); if ('status' in p1) throw new Error(); expect(p1.chain.verified).toBe(true); expect(p1.records.map((x) => x.seq)).toEqual([5, 6, 7]); expect(p1.coverage).toMatchObject({ truncatedByRetention: true, complete: false, total: 5 });
    const p2 = await m.audit.page({ tenantId: T, limit: 3, cursor: p1.nextCursor }); if ('status' in p2) throw new Error(); expect(p2.chain.verified).toBe(true); expect(p2.records.map((x) => x.seq)).toEqual([8, 9]); expect(p2.nextCursor).toBeNull();
    expect((await m.audit.reconcile(T)).trimmed).toBe(0);
  });
  it('undeclared truncation (events removed without the head flag) is detected', async () => {
    const m = mk(); for (let i = 0; i < 4; i++) await m.audit.append(inp()); const h = JSON.parse((await m.store.get(auditHeadKey()))!.value);
    m.store.put(auditHeadKey(), JSON.stringify({ ...h, firstSeq: 3, baseHash: JSON.parse((await m.store.get(auditEventKey(2)))!.value).entryHash, count: 2 }));
    const v = verifyAuditChain([], { seq: 0, hash: '0'.repeat(64) }, scopeDigestOf(T), parseHead(JSON.parse((await m.store.get(auditHeadKey()))!.value)));
    expect(v.problems).toContain('TRUNCATION_UNDECLARED');
  });
});

describe('pack excerpt, licence lapse, cost', () => {
  it('the excerpt carries persisted events, no actor, INTERRUPTED exported as FAILED, and the coverage statement', async () => {
    const m = mk(); await m.audit.append(inp({ attribution: actor(REF), outcome: 'DENIED' }));
    const ex = await auditExcerptInput(m.audit, T, { startUtc: '2026-01-01T00:00:00.000Z', endUtc: '2027-01-01T00:00:00.000Z' });
    expect(ex.events).toHaveLength(1); expect(ex.events[0].actor).toEqual({ kind: 'NONE', ref: null }); expect(JSON.stringify(ex)).not.toContain(REF); expect(ex.totalInPeriod).toBe(1); expect(ex.coverage.firstRecordAtUtc).not.toBeNull(); expect(ex.chainVerified).toBe(true);
  });
  it('reading, verifying and excerpting stored audit is free floor: no entitlement or licence input anywhere in the audit modules', () => {
    for (const f of ['src/infra/enterprise/auditStore.ts', 'src/infra/enterprise/auditCallSite.ts', 'src/domain/enterprise/auditEvent.ts', 'src/domain/enterprise/auditAttribution.ts']) expect(readFileSync(join(__dirname, '..', '..', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/entitlement|licen[cs]e|@forge/i);
  });
  it('measured write amplification matches the operating-cost inventory (cell writes per event)', async () => {
    const m = mk(); const c0 = m.store.written; await m.audit.append(inp()); const plain = m.store.written - c0;
    const c1 = m.store.written; await m.audit.append(inp({ attribution: actor(REF) })); const withLink = m.store.written - c1;
    expect(plain).toBe(OPERATING_COST_INVENTORY.AUDIT_EVENT.cellWritesPerMutation); expect(withLink).toBe(plain + 1);
    const c2 = m.store.written; await withMandatoryAudit(m.audit, (({ class: _a, outcome: _b, reasonCode: _c, ...r }) => r)(inp({ operationId: 'op-cost-0000001' })), async () => ({ outcome: 'ALLOWED' as const, value: 0 })); expect(m.store.written - c2).toBe(plain + 1);
    expect(KEY_FAMILIES.AUDIT_EVENT.ttlClass).toBe('AUDIT_PERIOD_MAX_365D');
  });
});
