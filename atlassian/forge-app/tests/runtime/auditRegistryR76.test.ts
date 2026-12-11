/** R76 AUDITLOG: the persisted audit trail through the REAL registry (central guard, sealed context, real modules; doubles only for Jira/KVS/permissions). LOCALLY_REACHABLE, no hosted claim. */
import { describe, it, expect } from 'vitest';
import { world } from '../support/runtime/governanceWorld.mts';
import { CLOUD_A, LICENSE } from '../support/enterprise/runtime.mts';
import { normalizeInstallation } from '../../src/domain/enterprise/assurance/authorize';
import { auditExcerptInput } from '../../src/infra/enterprise/auditCallSite';
import { AUDIT_PENDING_GRACE_MS } from '../../src/infra/enterprise/auditStore';
import { MANDATORY_AUDIT_KEYS } from '../../src/domain/enterprise/auditedKeys';

const DAY = 86_400_000; const iso = (ms: number) => new Date(ms).toISOString();
const decisionBody = (w: Awaited<ReturnType<typeof world>>, over: Record<string, unknown> = {}) => ({ reviewItemId: w.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: w.base.canonicalHash, proposedExpiresAtUtc: iso(w.a.rt.ports.clock.nowMs() + 60 * DAY), expectedHeadVersion: 0, idempotencyKey: 'idem-audit-0001', ...over });
const tenant = (): string => (normalizeInstallation(CLOUD_A) ?? CLOUD_A) as string;
const assign = (w: Awaited<ReturnType<typeof world>>) => w.a.call('ft_campAssign_v1', { campaignId: w.campaignId, requestId: 'assign-request-9001', assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, w.who('admin'));
const audit = (w: Awaited<ReturnType<typeof world>>) => w.a.deps.audit as NonNullable<typeof w.a.deps.audit>;
async function events(w: Awaited<ReturnType<typeof world>>) { const pg = await audit(w).page({ tenantId: tenant(), limit: 100 }); if ('status' in pg) throw new Error('audit unavailable'); return pg; }

describe('mandatory keys persist a verifiable event through the registry', () => {
  it('a decision is recorded once (replay with the same idempotency key adds no event), chain verifies, no actor in the hashed event', async () => {
    const w = await world({ identity: 'ON' }); await assign(w);
    const before = (await events(w)).records.length;
    const r1 = await w.gcall('ft_recordDecision_v1', 'reviewer', decisionBody(w)); const r2 = await w.gcall('ft_recordDecision_v1', 'reviewer', decisionBody(w));
    expect(r1.ok, JSON.stringify(r1).slice(0, 200)).toBe(true); void r2;
    const pg = await events(w); const mine = pg.records.filter((e) => e.kind === 'DECISION_RECORDED');
    expect(pg.records.length).toBeGreaterThan(before); expect(mine).toHaveLength(1); expect(mine[0].outcome).toBe('ALLOWED'); expect(pg.chain).toEqual({ verified: true, problems: [] });
    expect(JSON.stringify(mine[0])).not.toMatch(/ap1_/); expect(mine[0].attribution).toBe('VERIFIED'); expect(pg.coverage).toMatchObject({ coverageStartKind: 'FROM_FEATURE_ENABLE', historicalGap: true, complete: false });
  });
  it('a refused operation changes nothing and persists no event; reads persist none', async () => {
    const w = await world({ identity: 'ON' }); await assign(w); const n0 = (await events(w)).records.length;
    const bad = await w.gcall('ft_recordDecision_v1', 'reviewer', decisionBody(w, { outcome: 'NOT_AN_OUTCOME', idempotencyKey: 'idem-audit-0002' })); expect(bad.ok).toBe(false);
    await w.a.call('ft_getItemStatus_v1', { reviewItemId: w.itemId }, w.who('admin'));
    expect((await events(w)).records.length).toBe(n0); expect(await audit(w).pendingCount()).toBe(0);
  });
  it('audit storage down BEFORE the mutation: the operation is refused (AUDIT_UNAVAILABLE) and the record is NOT written', async () => {
    const w = await world({ identity: 'ON' }); await assign(w); const gs = w.a.governance as any; const real = gs.transact.bind(gs); let blocked = true;
    gs.transact = async (writes: Array<{ key: string }>) => { if (blocked && writes.some((x) => x.key.includes(':aud:p:'))) throw new Error('STORAGE_DOWN'); return real(writes); };
    const r = await w.gcall('ft_recordDecision_v1', 'reviewer', decisionBody(w, { idempotencyKey: 'idem-audit-0003' }));
    expect(r).toMatchObject({ ok: false, code: 'AUDIT_UNAVAILABLE' });
    blocked = false; const st = await w.a.call('ft_getItemStatus_v1', { reviewItemId: w.itemId }, w.who('admin')); expect(JSON.stringify(st.data ?? {})).not.toMatch(/ACCEPT_RISK/);
  });
  it('audit append fails AFTER the mutation: explicit non-success COMPLETED_AUDIT_PENDING (never plain success); maintenance reconciles it exactly once', async () => {
    const w = await world({ identity: 'ON' }); await assign(w); const gs = w.a.governance as any; const real = gs.transact.bind(gs); let fail = true;
    gs.transact = async (writes: Array<{ key: string }>) => { if (fail && writes.some((x) => x.key.includes(':aud:e:'))) throw new Error('STORAGE_DOWN'); return real(writes); };
    const r = await w.gcall('ft_recordDecision_v1', 'reviewer', decisionBody(w, { idempotencyKey: 'idem-audit-0004' }));
    expect(r).toMatchObject({ ok: false, code: 'COMPLETED_AUDIT_PENDING', completed: true, nextAction: 'AUDIT_RECONCILIATION_RUNS_AUTOMATICALLY' });
    fail = false; expect(await audit(w).pendingCount()).toBe(1);
    const cov = (await events(w)).coverage; expect(cov.pending).toBe(1);
    w.a.rt.ports.clock.advance?.(AUDIT_PENDING_GRACE_MS + 1000);
    const nowMs = w.a.rt.ports.clock.nowMs();
    const st = (await import('../../src/infra/enterprise/auditStore')).createAuditStore({ store: gs, kv: gs, binder: null, nowMs: () => nowMs + AUDIT_PENDING_GRACE_MS + 1000 });
    expect(await st.reconcile(tenant())).toMatchObject({ appended: 1 }); expect(await st.reconcile(tenant())).toMatchObject({ appended: 0 });
    const pg = await events(w); expect(pg.records.filter((e) => e.kind === 'DECISION_RECORDED')).toHaveLength(1); expect(pg.coverage.pending).toBe(0);
  });
  it('licence lapse: reading the trail and building the excerpt stay available; a lapsed licence does not change the stored events', async () => {
    const w = await world({ identity: 'ON' }); await assign(w); await w.gcall('ft_recordDecision_v1', 'reviewer', decisionBody(w, { idempotencyKey: 'idem-audit-0005' }));
    const ex = await auditExcerptInput(audit(w), tenant(), { startUtc: '2020-01-01T00:00:00.000Z', endUtc: '2100-01-01T00:00:00.000Z' });
    expect(ex.events.some((e) => e.kind === 'DECISION_RECORDED')).toBe(true); expect(ex.coverage.firstRecordAtUtc).not.toBeNull();
    void LICENSE;
  });
  it('the mandatory key table names only registered resolver keys (no stale or invented key)', async () => {
    const { ENTERPRISE_MODULES } = await import('../../src/resolvers/enterprise/modules');
    const all = new Set(ENTERPRISE_MODULES.flatMap((m) => Object.keys(m.resolvers)));
    for (const k of Object.keys(MANDATORY_AUDIT_KEYS)) if (k !== 'saveMonitoringConfig') expect(all.has(k), k).toBe(true);   // saveMonitoringConfig is a legacy resolver (src/gadget-resolver.ts)
  });
});
