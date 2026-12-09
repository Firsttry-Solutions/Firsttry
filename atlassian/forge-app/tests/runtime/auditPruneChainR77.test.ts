/**
 * R77 A8: an audit-log prune (cap AND age) keeps the remaining chain verifiable from the declared new base, the signed-export pin (`head`) is unchanged by a prune,
 * and the prune does not make tampering undetectable. Hostile negative controls: a forged base, an altered retained entry, a removed retained entry, an undeclared
 * (platform-expiry style) removal of the oldest entry and a forged "first sequence" must each break verification.
 */
import { describe, it, expect } from 'vitest';
import { AuditCapableGovernanceStore } from '../support/runtime/auditCapableStore.mts';
import { createAuditStore } from '../../src/infra/enterprise/auditStore';
import { auditEventKey, auditHeadKey } from '../../src/domain/enterprise/storageKeys';
import { DAY_MS } from '../../src/domain/enterprise/auditRetention';

const T = 'tenant-A'; const T0 = Date.UTC(2026, 0, 1);
const input = (i: number, atMs: number) => ({ tenantId: T, class: 'BEST_EFFORT' as const, kind: 'CAMPAIGN_ASSIGNED', outcome: 'ALLOWED' as const, subjectRef: null, operationId: `op-test-${String(i).padStart(7, '0')}`, occurredAtUtc: new Date(atMs).toISOString() });
async function pruned() {
  let now = T0 + 5 * DAY_MS; const gs = new AuditCapableGovernanceStore() as any;
  const st = createAuditStore({ store: gs, kv: gs, binder: null, nowMs: () => now, retention: async () => ({ ttlDays: 30, cap: 5000 }) });
  for (let i = 0; i < 6; i++) expect((await st.append(input(i, T0 + i * DAY_MS))).status).toBe('APPENDED');
  await st.append(input(50, T0 + 39 * DAY_MS)); await st.append(input(51, T0 + 40 * DAY_MS));
  const before = await st.head(); now = T0 + 41 * DAY_MS;
  const r = await st.reconcile(T); expect(r.trimmed).toBeGreaterThan(0);
  return { gs, st, before, trimmed: r.trimmed };
}
const page = async (st: any) => (await st.page({ tenantId: T, limit: 100 })) as any;
async function rewrite(gs: any, key: string, f: (o: any) => void) { const c = await gs.get(key); const o = JSON.parse(c.value); f(o); expect((await gs.transact([{ key, expectVersion: c.version, value: JSON.stringify(o) }])).status).toBe('COMMITTED'); }

describe('R77 A8: pruning keeps the chain verifiable and keeps tampering detectable', () => {
  it('after an age prune the retained chain verifies from the declared base, the truncation is declared, and the export pin (head seq/hash) is unchanged', async () => {
    const { st, before } = await pruned(); const pg = await page(st);
    expect(pg.chain).toEqual({ verified: true, problems: [] }); expect(pg.coverage.truncatedByRetention).toBe(true); expect(pg.records.length).toBeLessThan(8);
    const after = await st.head(); expect(after).toMatchObject({ seq: before!.seq, headHash: before!.headHash });
  });
  it('a second prune is idempotent and the chain still verifies; appends after a prune extend the same chain', async () => {
    const { st } = await pruned(); expect((await st.reconcile(T)).trimmed).toBe(0);
    expect((await st.append(input(60, T0 + 41 * DAY_MS))).status).toBe('APPENDED'); expect((await page(st)).chain.verified).toBe(true);
  });
  it('NEGATIVE: a forged base hash in the head is detected', async () => {
    const { gs, st } = await pruned(); await rewrite(gs, auditHeadKey(), (h) => { h.baseHash = 'f'.repeat(64); });
    expect((await page(st)).chain.verified).toBe(false);
  });
  it('NEGATIVE: an altered retained entry is detected', async () => {
    const { gs, st } = await pruned(); const h = JSON.parse((await gs.get(auditHeadKey())).value);
    await rewrite(gs, auditEventKey(h.seq), (e) => { e.kind = 'TAMPERED_KIND'; });
    expect((await page(st)).chain.verified).toBe(false);
  });
  it('NEGATIVE: an undeclared removal of the oldest retained entry (as a platform expiry would) is not reported as a verified chain', async () => {
    const { gs, st } = await pruned(); const h = JSON.parse((await gs.get(auditHeadKey())).value);
    (gs as any).cells.delete(auditEventKey(h.firstSeq));
    const pg = await page(st); expect(pg.status === 'UNAVAILABLE' || pg.chain?.verified === false).toBe(true);
  });
  it('NEGATIVE: a forged firstSeq that hides retained events or invents earlier ones is detected', async () => {
    const { gs, st } = await pruned(); const h = JSON.parse((await gs.get(auditHeadKey())).value);
    await rewrite(gs, auditHeadKey(), (x) => { x.firstSeq = h.firstSeq + 1; });
    const pg = await page(st); expect(pg.chain?.verified ?? false).toBe(false);
  });
});
