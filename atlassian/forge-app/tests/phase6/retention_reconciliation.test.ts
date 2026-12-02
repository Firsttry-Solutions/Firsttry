/**
 * SYNTHETIC retention / export compatibility tests (R18). In-memory fake of @forge/api storage; no network, no production data.
 *
 * Proves: approved defaults (export schema 1.0, 90-day retention); new tenants get the default; explicit settings are preserved;
 * historically unknown tenants are NOT deleted at the default window but are bounded by the plan ceiling and flagged;
 * exact boundaries; retries and overlapping jobs are safe; plan maximums are distinct from defaults.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const kv = new Map<string, string>();
vi.mock('@forge/api', () => ({
  storage: {
    get: vi.fn(async (k: string) => (kv.has(k) ? kv.get(k) : undefined)),
    set: vi.fn(async (k: string, v: string) => { kv.set(k, v); }),
    delete: vi.fn(async (k: string) => { kv.delete(k); }),
    list: vi.fn(async function* ({ prefix }: { prefix: string }) {
      for (const k of [...kv.keys()]) if (k.startsWith(prefix)) yield { key: k, value: kv.get(k) };
    }),
  },
  api: { asUser: vi.fn(), asApp: vi.fn() },
}));

import {
  RetentionEnforcer,
  RetentionPolicyStorage,
  LEGACY_RETENTION_CEILING_DAYS,
  RETENTION_RECONCILIATION_GRACE_DAYS,
  getRetentionReconciliation,
  getRetentionOriginKey,
} from '../../src/phase6/snapshot_storage';
import { getSnapshotKey, DEFAULT_RETENTION_POLICY } from '../../src/phase6/constants';
import { EXPORT_SCHEMA_VERSION } from '../../src/phase9/export_truth';
import { BASELINE_ENTITLEMENTS, PRO_ENTITLEMENTS, ENTERPRISE_ENTITLEMENTS } from '../../src/entitlements/plan_types';
import { setTenantPlan, clearAllTenantPlans } from '../../src/entitlements/entitlement_engine';

const DAY = 86_400_000;
const NOW = '2026-12-01T00:00:00.000Z';
const nowMs = Date.parse(NOW);
const T = 'tenant-syn';
const C = 'cloud-syn';

function snap(id: string, ageDays: number, type: 'daily' | 'weekly' = 'daily') {
  const s = {
    tenant_id: T, cloud_id: C, snapshot_id: id, captured_at: new Date(nowMs - ageDays * DAY).toISOString(),
    snapshot_type: type, schema_version: '1.0.0', canonical_hash: `h-${id}`, hash_algorithm: 'sha256', clock_source: 'system',
    scope: { projects_included: ['ALL'], projects_excluded: [] },
    input_provenance: { endpoints_queried: [], available_scopes: [], filters_applied: [] }, missing_data: [], payload: { id },
  };
  kv.set(getSnapshotKey(T, id), JSON.stringify(s));
}
const ids = () => [...kv.keys()].filter((k) => k.includes('phase6_snapshot') && !k.includes('run')).length;
const policy = (days: number) => ({
  tenant_id: T, max_days: days, max_records_daily: 1000, max_records_weekly: 1000, deletion_strategy: 'FIFO' as const,
  uninstall_behavior: 'retain_for_days' as const, uninstall_retain_days: 90, created_at: NOW, updated_at: NOW,
});
const enforce = (nowIso: string = NOW) => new RetentionEnforcer(T, C).enforceRetention('daily', nowIso);
const LATER = new Date(nowMs + 31 * DAY).toISOString(); // after the 30-day reconciliation grace

beforeEach(() => { kv.clear(); clearAllTenantPlans(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

describe('approved defaults', () => {
  it('export schema is 1.0 and default retention is 90 days', () => {
    expect(EXPORT_SCHEMA_VERSION).toBe('1.0');
    expect(DEFAULT_RETENTION_POLICY.max_days).toBe(90);
  });
  it('plan maximums are distinct from the default: baseline 90, pro 180, enterprise 365', () => {
    expect([BASELINE_ENTITLEMENTS, PRO_ENTITLEMENTS, ENTERPRISE_ENTITLEMENTS].map((p) => p.retentionDaysMax)).toEqual([90, 180, 365]);
    expect(LEGACY_RETENTION_CEILING_DAYS).toBe(PRO_ENTITLEMENTS.retentionDaysMax);
  });
});

describe('new tenants (no stored policy, evidence inside the default window)', () => {
  it('get exactly the 90-day default and are classified "default"', async () => {
    snap('a', 10); snap('b', 89);
    await enforce();
    expect(ids()).toBe(2);
    expect(JSON.parse(kv.get(getRetentionOriginKey(T))!).state).toBe('default');
  });
  it('later, once evidence passes 90 days, default deletion applies (not mistaken for historical)', async () => {
    snap('a', 10);
    await enforce(); // classified default
    snap('old', 95);
    const r = await enforce();
    expect(r.deleted_count).toBe(1);
    expect(kv.has(getSnapshotKey(T, 'old'))).toBe(false);
    expect(kv.has(getSnapshotKey(T, 'a'))).toBe(true);
  });
});

describe('historically unknown tenants (no stored policy, evidence already older than the default)', () => {
  it('delete NOTHING during the grace period (not by age, not by record count) and are flagged with a review deadline', async () => {
    snap('a', 5); snap('b', 120); snap('c', 179); snap('d', 400);
    const r = await enforce();
    expect(r.deleted_count).toBe(0);
    expect(r.reason).toContain('grace period');
    expect(ids()).toBe(4);
    const m = await getRetentionReconciliation(T);
    expect(m?.state).toBe('historical_unknown');
    expect(Date.parse(m!.review_by!) - Date.parse(m!.decided_at)).toBe(RETENTION_RECONCILIATION_GRACE_DAYS * DAY);
    expect(console.warn).toHaveBeenCalledWith('[FT_RETENTION_RECONCILE_REQUIRED]', expect.objectContaining({ action: 'no deletion during grace' }));
  });
  it('after the deadline without an explicit policy the bounded 180-day ceiling applies (never indefinite)', async () => {
    snap('a', 5); snap('b', 120); snap('d', 400);
    await enforce();
    const r = await enforce(LATER);
    expect(r.deleted_count).toBe(1);
    expect(kv.has(getSnapshotKey(T, 'd'))).toBe(false);
    expect(kv.has(getSnapshotKey(T, 'b'))).toBe(true);
    expect(console.warn).toHaveBeenCalledWith('[FT_RETENTION_RECONCILE_OVERDUE]', expect.objectContaining({ effective_days: 180 }));
  });
  it('an explicit stored policy chosen during the grace period governs exclusively', async () => {
    snap('b', 120);
    await enforce();
    await new RetentionPolicyStorage(T).setPolicy(policy(90));
    const r = await enforce(); // still inside grace, but an explicit policy now exists
    expect(r.deleted_count).toBe(1);
  });
  it('interrupted reconciliation: if the marker cannot be written, nothing is deleted (fail closed) and a retry succeeds', async () => {
    snap('b', 120); snap('old', 500);
    const forge = await import('@forge/api');
    const realSet = forge.storage.set as unknown as ReturnType<typeof vi.fn>;
    realSet.mockImplementationOnce(async () => { throw new Error('storage unavailable'); });
    await expect(enforce()).rejects.toThrow('storage unavailable');
    expect(ids()).toBe(2);
    const r = await enforce();
    expect(r.deleted_count).toBe(0); // grace
    expect(ids()).toBe(2);
  });
});

describe('plan entitlements: maximum vs default', () => {
  it('setPolicy rejects a policy above the plan maximum (baseline 90) and accepts one at or below it', async () => {
    const ps = new RetentionPolicyStorage(T);
    await expect(ps.setPolicy(policy(91))).rejects.toThrow(/RETENTION_EXCEEDS_PLAN/);
    await expect(ps.setPolicy(policy(90))).resolves.toBeTruthy();
    await expect(ps.setPolicy(policy(30))).resolves.toBeTruthy();
    await expect(ps.setPolicy(policy(0))).rejects.toThrow(/INVALID_RETENTION_POLICY/);
    await expect(ps.setPolicy(policy(1.5))).rejects.toThrow(/INVALID_RETENTION_POLICY/);
  });
  it('Pro allows up to 180 and not 181; the 90-day default is not changed by the plan', async () => {
    setTenantPlan(T, 'pro');
    const ps = new RetentionPolicyStorage(T);
    await expect(ps.setPolicy(policy(180))).resolves.toBeTruthy();
    await expect(ps.setPolicy(policy(181))).rejects.toThrow(/RETENTION_EXCEEDS_PLAN/);
    kv.clear();
    expect((await ps.getPolicy()).max_days).toBe(90);
  });
  it('tenant isolation: a policy for another tenant is rejected', async () => {
    await expect(new RetentionPolicyStorage(T).setPolicy({ ...policy(90), tenant_id: 'other' })).rejects.toThrow('Tenant mismatch');
  });
  it('plan DOWNGRADE is non-destructive: a stored policy above the new plan maximum keeps its evidence and is flagged', async () => {
    setTenantPlan(T, 'enterprise');
    await new RetentionPolicyStorage(T).setPolicy(policy(365));
    setTenantPlan(T, 'baseline');
    snap('x', 300);
    const r = await enforce();
    expect(r.deleted_count).toBe(0);
    expect(kv.has(getSnapshotKey(T, 'x'))).toBe(true);
    expect(console.warn).toHaveBeenCalledWith('[FT_RETENTION_ENTITLEMENT_EXCEEDED]', expect.objectContaining({ stored_days: 365, plan_max_days: 90 }));
  });
});

describe('explicit settings are preserved', () => {
  it('a stored 365-day policy keeps 300-day-old evidence and ignores the ceiling logic', async () => {
    setTenantPlan(T, 'enterprise');
    await new RetentionPolicyStorage(T).setPolicy(policy(365));
    snap('x', 300);
    const r = await enforce();
    expect(r.deleted_count).toBe(0);
    expect(kv.has(getRetentionOriginKey(T))).toBe(false); // reconciliation never runs for explicit policies
  });
  it('a stored 30-day policy is honoured (shorter than default)', async () => {
    await new RetentionPolicyStorage(T).setPolicy(policy(30));
    snap('x', 31); snap('y', 29);
    await enforce();
    expect(kv.has(getSnapshotKey(T, 'x'))).toBe(false);
    expect(kv.has(getSnapshotKey(T, 'y'))).toBe(true);
  });
});

describe('exact boundaries', () => {
  it('evidence exactly max_days old is kept; one day older is deleted (strictly-older rule)', async () => {
    await new RetentionPolicyStorage(T).setPolicy(policy(90));
    snap('edge', 90); snap('over', 90.0001);
    await enforce();
    expect(kv.has(getSnapshotKey(T, 'edge'))).toBe(true);
    expect(kv.has(getSnapshotKey(T, 'over'))).toBe(false);
  });
  it('the 180-day ceiling boundary behaves the same for historical tenants (after the grace deadline)', async () => {
    snap('old', 95);
    await enforce(); // classify
    // snapshots age by 31 days between NOW and LATER: 149 days old at NOW is exactly 180 days old at LATER
    snap('edge', 149); snap('over', 149.0001);
    await enforce(LATER);
    expect(kv.has(getSnapshotKey(T, 'edge'))).toBe(true);
    expect(kv.has(getSnapshotKey(T, 'over'))).toBe(false);
  });
});

describe('retries and overlapping jobs', () => {
  it('a retried run deletes nothing further and does not change the classification', async () => {
    snap('b', 120); snap('d', 200);
    await enforce();
    const before = kv.get(getRetentionOriginKey(T));
    const r2 = await enforce();
    expect(r2.deleted_count).toBe(0);
    expect(kv.get(getRetentionOriginKey(T))).toBe(before);
    expect(ids()).toBe(2);
  });
  it('two overlapping runs reach the same decision; after the deadline both are idempotent', async () => {
    snap('keep1', 100); snap('keep2', 140); snap('gone', 400);
    await Promise.all([enforce(), enforce()]);
    expect(ids()).toBe(3); // grace: nothing deleted
    await Promise.all([enforce(LATER), enforce(LATER)]);
    expect(kv.has(getSnapshotKey(T, 'keep1'))).toBe(true);
    expect(kv.has(getSnapshotKey(T, 'keep2'))).toBe(true);
    expect(kv.has(getSnapshotKey(T, 'gone'))).toBe(false);
  });
});

describe('existing evidence is preserved and is not mutated', () => {
  it('surviving snapshots are byte-identical after reconciliation', async () => {
    snap('keep', 120);
    const before = kv.get(getSnapshotKey(T, 'keep'));
    await enforce();
    expect(kv.get(getSnapshotKey(T, 'keep'))).toBe(before);
  });
});
