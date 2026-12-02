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
  getRetentionOriginKey,
} from '../../src/phase6/snapshot_storage';
import { getSnapshotKey, DEFAULT_RETENTION_POLICY } from '../../src/phase6/constants';
import { EXPORT_SCHEMA_VERSION } from '../../src/phase9/export_truth';
import { BASELINE_ENTITLEMENTS, PRO_ENTITLEMENTS, ENTERPRISE_ENTITLEMENTS } from '../../src/entitlements/plan_types';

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
const enforce = () => new RetentionEnforcer(T, C).enforceRetention('daily', NOW);

beforeEach(() => { kv.clear(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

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
  it('are not deleted at 90 days, are flagged, and are bounded by the 180-day ceiling', async () => {
    snap('a', 5); snap('b', 120); snap('c', 179); snap('d', 181);
    const r = await enforce();
    expect(r.deleted_count).toBe(1);
    expect(kv.has(getSnapshotKey(T, 'd'))).toBe(false); // beyond the ceiling is still deleted: not an indefinite exemption
    for (const k of ['a', 'b', 'c']) expect(kv.has(getSnapshotKey(T, k))).toBe(true);
    expect(JSON.parse(kv.get(getRetentionOriginKey(T))!).state).toBe('historical_unknown');
    expect(console.warn).toHaveBeenCalledWith('[FT_RETENTION_RECONCILE_REQUIRED]', expect.objectContaining({ effective_days: 180 }));
  });
  it('an explicit stored policy then governs exclusively (tightening to 90 deletes; evidence is only lost by decision)', async () => {
    snap('b', 120);
    await enforce();
    expect(ids()).toBe(1);
    await new RetentionPolicyStorage(T).setPolicy(policy(90));
    const r = await enforce();
    expect(r.deleted_count).toBe(1);
  });
});

describe('explicit settings are preserved', () => {
  it('a stored 365-day policy keeps 300-day-old evidence and ignores the ceiling logic', async () => {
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
  it('the 180-day ceiling boundary behaves the same for historical tenants', async () => {
    snap('old', 95); snap('edge', 180); snap('over', 180.0001);
    await enforce();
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
    expect(kv.has(getSnapshotKey(T, 'b'))).toBe(true);
  });
  it('two overlapping runs reach the same decision and never delete evidence inside the window', async () => {
    snap('keep1', 100); snap('keep2', 150); snap('gone', 200);
    await Promise.all([enforce(), enforce()]);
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
