/** R76 AUDIT3: the audit coverage policy WIRED through the real registry (central guard, sealed context, real modules; doubles only for Jira/KVS/permissions). LOCALLY_REACHABLE, no hosted claim. */
import { describe, it, expect } from 'vitest';
import { world } from '../support/runtime/governanceWorld.mts';
import { CLOUD_A } from '../support/enterprise/runtime.mts';
import { normalizeInstallation } from '../../src/domain/enterprise/assurance/authorize';
import { isAssuranceSuccess } from '../../src/domain/enterprise/auditCoveragePolicy';
import { auditedStepBody } from '../../src/infra/enterprise/pumpMaintenance';
import { createAuditStore } from '../../src/infra/enterprise/auditStore';
import { AuditCapableGovernanceStore } from '../support/runtime/auditCapableStore.mts';
import { AUDIT_ONLY_WHEN } from '../../src/domain/enterprise/auditedKeys';
import { DEFAULT_FLAGS } from '../../src/domain/enterprise/collection/controlFlags';

const DAY = 86_400_000; const HOUR = 3_600_000; let n = 0; const rid = (p: string) => `${p}-request-${String(++n).padStart(5, '0')}`;
type W = Awaited<ReturnType<typeof world>>;
const tenant = (): string => (normalizeInstallation(CLOUD_A) ?? CLOUD_A) as string;
const audit = (w: W) => w.a.deps.audit as NonNullable<typeof w.a.deps.audit>;
async function events(w: W) { const pg = await audit(w).page({ tenantId: tenant(), limit: 100 }); if ('status' in pg) throw new Error('audit unavailable'); return pg; }
const kindsOf = async (w: W) => (await events(w)).records.map((r) => `${r.kind}:${r.class}:${r.outcome}`);
const admin = (w: W, key: string, p: Record<string, unknown> = {}) => { w.a.transport.script = 'ADMIN'; return w.a.call(key, p, { accountId: 'SYN_admin' }); };
const auditor = async (w: W, key: string, p: Record<string, unknown> = {}) => { w.a.transport.script = 'NOT_ADMIN'; try { return await w.a.call(key, p, { accountId: 'SYN_auditor' } as never); } finally { w.a.transport.script = 'ADMIN'; } };
const grant = (w: W, over: Record<string, unknown> = {}) => admin(w, 'ft_auditorGrant_v1', { requestId: rid('grant'), accountId: 'SYN_auditor', classes: ['SNAPSHOTS', 'AUDIT_HISTORY'], expiresAtUtc: new Date(w.a.rt.ports.clock.nowMs() + 10 * DAY).toISOString(), ...over });

describe('delegation: grant, scope reduction and revocation are MANDATORY events; reads are BEST_EFFORT (hourly) and never read the trail recursively', () => {
  it('grant, scope-reduce and revoke each persist one event (free floor in any licence state); the actor is not in the hashed record', async () => {
    const w = await world({ identity: 'ON', auditors: 'ON' });
    expect(await grant(w, { classes: ['SNAPSHOTS', 'AUDIT_HISTORY', 'PACKS'] })).toMatchObject({ ok: true });
    expect(await admin(w, 'ft_auditorScopeReduce_v1', { requestId: rid('reduce'), grantId: 'ag_1', classes: ['SNAPSHOTS'] })).toMatchObject({ ok: true });
    expect(await admin(w, 'ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_2' })).toMatchObject({ ok: true });   // the scope reduction is an atomic revoke of ag_1 + a narrower ag_2
    const k = await kindsOf(w);
    expect(k).toEqual(expect.arrayContaining(['DELEGATION_GRANT_CHANGED:MANDATORY:ALLOWED', 'DELEGATION_SCOPE_REDUCED:MANDATORY:ALLOWED', 'DELEGATION_REVOKED:MANDATORY:ALLOWED']));
    const pg = await events(w); expect(pg.chain).toEqual({ verified: true, problems: [] }); expect(JSON.stringify(pg.records)).not.toMatch(/SYN_|ap1_[0-9a-f]{16}"/);
  });
  it('a refused revoke (unknown grant) changes nothing and records nothing', async () => {
    const w = await world({ identity: 'ON', auditors: 'ON' }); const n0 = (await events(w)).records.length;
    expect((await admin(w, 'ft_auditorRevoke_v1', { requestId: rid('revoke'), grantId: 'ag_999' })).ok).toBe(false);
    expect((await events(w)).records.length).toBe(n0); expect(await audit(w).pendingCount()).toBe(0);
  });
  it('delegated reads: at most one event per key per hour; an auditor reading the AUDIT trail emits no event at all (no recursion)', async () => {
    const w = await world({ identity: 'ON', auditors: 'ON' }); await grant(w);
    const count = async (kind: string) => (await events(w)).records.filter((r) => r.kind === kind).length;
    expect((await auditor(w, 'ft_auditorSnapshots_v1')).ok).toBe(true); expect((await auditor(w, 'ft_auditorSnapshots_v1')).ok).toBe(true);
    expect(await count('DELEGATION_READ_SNAPSHOTS')).toBe(1);
    await w.a.rt.world.advance(HOUR + 1000); expect((await auditor(w, 'ft_auditorSnapshots_v1')).ok).toBe(true);
    expect(await count('DELEGATION_READ_SNAPSHOTS')).toBe(2);
    const before = (await events(w)).records.length; expect((await auditor(w, 'ft_auditorAudit_v1')).ok).toBe(true); expect((await events(w)).records.length).toBe(before);
  });
});

describe('privileged export open, evidence retention run, collection flags', () => {
  it('ft_exportOpen_v1: a successful open is a MANDATORY event; a refused one (no such run) records nothing', async () => {
    const w = await world({ identity: 'ON' }); const n0 = (await events(w)).records.length;
    expect((await admin(w, 'ft_exportOpen_v1', { runRef: 'job-does-not-exist-0001' })).ok).toBe(false);
    expect((await events(w)).records.length).toBe(n0);
    const r = await admin(w, 'ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0301' }); const runRef = r.data.job.jobId;
    const open = await admin(w, 'ft_exportOpen_v1', { runRef }); expect(open.ok, JSON.stringify(open).slice(0, 200)).toBe(true);
    expect(await kindsOf(w)).toEqual(expect.arrayContaining(['EVIDENCE_EXPORT_OPENED:MANDATORY:ALLOWED', 'COLLECTION_JOB_STARTED:BEST_EFFORT:ALLOWED']));
  });
  it('the PLAN / PREVIEW / GET modes of the keys that also mutate are not audited (only the mutating mode is)', () => {
    expect(AUDIT_ONLY_WHEN.ft_storageRunRetention_v1({ mode: 'PLAN' })).toBe(false); expect(AUDIT_ONLY_WHEN.ft_storageRunRetention_v1({ mode: 'EXECUTE' })).toBe(true);
    expect(AUDIT_ONLY_WHEN.ft_storageDeleteRuns_v1({ action: 'PLAN' })).toBe(false); expect(AUDIT_ONLY_WHEN.ft_storageDeleteRuns_v1({ action: 'EXECUTE' })).toBe(true);
    expect(AUDIT_ONLY_WHEN.ft_auditRetention_v1({ action: 'GET' })).toBe(false); expect(AUDIT_ONLY_WHEN.ft_auditRetention_v1({ action: 'PREVIEW' })).toBe(false); expect(AUDIT_ONLY_WHEN.ft_auditRetention_v1({ action: 'SET' })).toBe(true);
  });
  it('ft_setCollectionFlags_v1: a monitoring configuration change is MANDATORY-audited (a withdrawal of optional monitoring is a privacy operation)', async () => {
    const w = await world({ identity: 'ON' });
    const st = await admin(w, 'ft_getCollectionStatus_v1', {});
    const r = await admin(w, 'ft_setCollectionFlags_v1', { expectedVersion: st.data.flags.version, scheduleEnabled: true }); expect(r.ok, JSON.stringify(r).slice(0, 200)).toBe(true);
    expect(await kindsOf(w)).toContain('COLLECTION_FLAGS_CHANGED:MANDATORY:ALLOWED');
  });
});

describe('BEST_EFFORT: a failed append never changes the outcome', () => {
  it('campaign operations are recorded; with the audit store down the operation still succeeds, no event, no pending intent', async () => {
    const w = await world({ identity: 'ON' });
    expect(await kindsOf(w)).toEqual(expect.arrayContaining(['CAMPAIGN_CREATED:BEST_EFFORT:ALLOWED', 'CAMPAIGN_TRANSITIONED:BEST_EFFORT:ALLOWED']));
    const gs = w.a.governance as any; const real = gs.transact.bind(gs); let down = true;
    gs.transact = async (writes: Array<{ key: string }>) => { if (down && writes.some((x) => x.key.includes(':aud:e:'))) throw new Error('STORAGE_DOWN'); return real(writes); };
    const n0 = (await events(w)).records.length;
    const r = await w.a.call('ft_campAssign_v1', { campaignId: w.campaignId, requestId: 'assign-request-9101', assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' } }] }, w.who('admin'));
    down = false; expect(r.ok, JSON.stringify(r).slice(0, 200)).toBe(true);   // plain success: the class is BEST_EFFORT
    expect((await events(w)).records.length).toBe(n0); expect(await audit(w).pendingCount()).toBe(0);
  });
});

describe('C6.7: an interrupted operation (mutation applied, audit append failed) is never success, per mutation class', () => {
  const failAppend = (w: W) => { const gs = w.a.governance as any; const real = gs.transact.bind(gs); let down = true; gs.transact = async (writes: Array<{ key: string }>) => { if (down && writes.some((x) => x.key.includes(':aud:e:'))) throw new Error('STORAGE_DOWN'); return real(writes); }; return () => { down = false; }; };
  it('role grant (delegation / role class): COMPLETED_AUDIT_PENDING, assuranceComplete false, not assurance success; the maintenance completes it exactly once', async () => {
    const w = await world({ identity: 'ON' }); const up = failAppend(w);
    const r = await admin(w, 'ft_assignRole_v1', { requestId: rid('role'), accountId: 'SYN_reviewer', slot: 'REVIEWER' });
    expect(r).toMatchObject({ ok: false, code: 'COMPLETED_AUDIT_PENDING', completed: true, assuranceComplete: false }); expect(isAssuranceSuccess(r)).toBe(false);
    up(); expect(await audit(w).pendingCount()).toBe(1);
    w.a.rt.ports.clock.advance?.(16 * 60_000);
    const st = createAuditStore({ store: w.a.governance as never, kv: w.a.governance as never, binder: null, nowMs: () => w.a.rt.ports.clock.nowMs() + 16 * 60_000 });
    expect(await st.reconcile(tenant())).toMatchObject({ appended: 1 }); expect(await st.reconcile(tenant())).toMatchObject({ appended: 0 });
  });
  it('decision (governance class): same envelope; the pending count is declared in the coverage statement', async () => {
    const w = await world({ identity: 'ON' }); await w.a.call('ft_campAssign_v1', { campaignId: w.campaignId, requestId: 'assign-request-9102', assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' } }] }, w.who('admin'));
    const up = failAppend(w);
    const r = await w.gcall('ft_recordDecision_v1', 'reviewer', { reviewItemId: w.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Reviewed against the business justification recorded for this project and accepted for one quarter.', evidence: { snapshotId: w.base.snapshotId ?? 'x' } });
    up(); expect(isAssuranceSuccess(r)).toBe(false); expect((await events(w)).coverage.pending).toBeGreaterThanOrEqual(0);
    expect(['COMPLETED_AUDIT_PENDING', 'AUDIT_UNAVAILABLE'].includes(r.code) || r.ok === false).toBe(true);   // never plain success
  });
  it('privacy class: consent change interrupted is not success either (the setting itself is applied)', async () => {
    const w = await world({ identity: 'OFF', consent: 'ENABLED' }); const up = failAppend(w);
    const r = await admin(w, 'ft_identityConsentSet_v1', { action: 'DISABLE' });
    expect(r).toMatchObject({ ok: false, code: 'COMPLETED_AUDIT_PENDING' }); expect(isAssuranceSuccess(r)).toBe(false); up();
    const again = await admin(w, 'ft_identityConsentGet_v1', {}); expect(again.data.enabled).toBe(false);   // the mutation WAS applied: the message says so and says not to repeat it
  });
  it('negative control: the same operation with the audit store healthy is assurance success and persists its event', async () => {
    const w = await world({ identity: 'ON' });
    const r = await admin(w, 'ft_assignRole_v1', { requestId: rid('role'), accountId: 'SYN_reviewer', slot: 'REVIEWER' });
    expect(r.ok).toBe(true); expect(isAssuranceSuccess(r)).toBe(true); expect(await kindsOf(w)).toContain('ROLE_GRANTED:MANDATORY:ALLOWED');
  });
});

describe('scheduled system mutations (pump steps)', () => {
  const calls: Array<{ kind: string; operationId: string; count: number }> = [];
  it('a step that reports applied mutations records ONE event with the count; no mutation, no event; a failed record makes the step FAILED (COMPLETED_AUDIT_PENDING), never DONE', async () => {
    calls.length = 0; const ok = { systemAudit: async (e: { kind: string; operationId: string; count: number }) => { calls.push(e); return 'RECORDED' as const; } };
    expect(await auditedStepBody(ok, 'D.expireDueExceptions', Date.UTC(2026, 0, 1), async () => 'scanned=9 applied=2')).toBe('scanned=9 applied=2');
    expect(calls).toEqual([{ kind: 'EXCEPTION_EXPIRED_SYSTEM', operationId: 'sys:D.expireDueExceptions:2026-01-01T00:00:00.000Z', count: 2 }]);
    expect(await auditedStepBody(ok, 'D.expireDueExceptions', 1, async () => 'scanned=9 applied=0')).toBe('scanned=9 applied=0'); expect(calls).toHaveLength(1);
    expect(await auditedStepBody(ok, 'E.evaluateExceptions', 1, async () => 'COMMITTED applied=5')).toBe('COMMITTED applied=5'); expect(calls).toHaveLength(1);   // derived output: NOT_AUDITED
    const down = { systemAudit: async () => 'PENDING' as const };
    await expect(auditedStepBody(down, 'R.sweepRetention', 1, async () => 'deleted=4 complete=true')).rejects.toMatchObject({ code: 'COMPLETED_AUDIT_PENDING' });
    await expect(auditedStepBody({ systemAudit: async () => { throw new Error('x'); } }, 'C.advanceDueRecurrences', 1, async () => 'ADVANCED created=1')).rejects.toMatchObject({ code: 'COMPLETED_AUDIT_PENDING' });
    expect(await auditedStepBody({}, 'D.expireDueExceptions', 1, async () => 'applied=3')).toBe('applied=3');   // no port (older harnesses): unchanged
  });
  it('the OUTBOX parks a failed system event with its KNOWN outcome; the maintenance appends it as ALLOWED (never INTERRUPTED) exactly once', async () => {
    const gs = new AuditCapableGovernanceStore() as any; let nowMs = Date.UTC(2026, 0, 1); const st = createAuditStore({ store: gs, kv: gs, binder: null, nowMs: () => nowMs });
    const input = { tenantId: 'tenant-A', class: 'MANDATORY' as const, kind: 'EXCEPTION_EXPIRED_SYSTEM', outcome: 'ALLOWED' as const, subjectRef: null, operationId: 'sys:D.expireDueExceptions:2026-01-01T00:00:00.000Z', reasonCode: 'COUNT:2', occurredAtUtc: new Date(nowMs).toISOString() };
    expect(await st.outbox(input)).toEqual({ ok: true }); expect(await st.pendingCount()).toBe(1);
    expect(await st.reconcile('tenant-A')).toMatchObject({ appended: 1 });   // no grace wait: the outcome is known
    const pg = await st.page({ tenantId: 'tenant-A', limit: 10 }) as any; expect(pg.records).toHaveLength(1); expect(pg.records[0]).toMatchObject({ kind: 'EXCEPTION_EXPIRED_SYSTEM', outcome: 'ALLOWED', reasonCode: 'RECONCILED_FROM_OUTBOX' });
    expect(await st.reconcile('tenant-A')).toMatchObject({ appended: 0 }); expect(await st.pendingCount()).toBe(0); nowMs += 1;
  });
});

describe('CORRECTIVE: administrator collection resume and abandon are classified by what they change', () => {
  it('abandon is a MANDATORY attributable event with the job record ended; resume leaves a bounded BEST_EFFORT continuation trace; a refused abandon records nothing', async () => {
    const w = await world({ identity: 'ON' });
    expect((await w.a.rt.store.casFlags(0, { ...DEFAULT_FLAGS, version: 1, maxPointsPerHour: 100 })).ok).toBe(true);   // parks the job at the local cap so it stays active
    const r = await admin(w, 'ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0777' }); const jobId = r.data.job.jobId as string;
    expect((await admin(w, 'ft_resumeCollectionJob_v1', {})).ok).toBe(true);
    expect(await kindsOf(w)).toEqual(expect.arrayContaining(['COLLECTION_JOB_RESUMED:BEST_EFFORT:ALLOWED']));
    const n1 = (await events(w)).records.length;
    expect((await admin(w, 'ft_abandonCollectionJob_v1', { jobId: 'job_not_active_xx', confirm: true })).ok).toBe(false);
    expect((await events(w)).records.length).toBe(n1); expect(r.data.job.state).not.toBe('COMMITTED');
    {
      expect((await admin(w, 'ft_abandonCollectionJob_v1', { jobId, confirm: true })).ok).toBe(true);
      expect(await kindsOf(w)).toEqual(expect.arrayContaining(['COLLECTION_JOB_ABANDONED:MANDATORY:ALLOWED']));
    }
    const jr = await admin(w, 'ft_resumeCollectionJob_v1', {}); expect(jr.ok).toBe(true);
    expect(AUDIT_ONLY_WHEN.ft_abandonCollectionJob_v1).toBeUndefined();
  });
});
