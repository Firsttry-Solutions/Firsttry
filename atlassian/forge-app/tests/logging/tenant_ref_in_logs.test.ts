/**
 * The eleven log calls that still wrote the tenant's own identifier (the unkeyed site hash, the storage prefix or key that contains it) or an unkeyed hash of a person or group name.
 * Each is driven through the real function; the identifiers are built at run time. A log line may carry only the keyed tenantRef / subjectRef.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const KV = vi.hoisted(() => ({ m: new Map<string, unknown>(), failSet: false, listThrows: false, listItems: [] as Array<{ key: string; value: unknown }>, getBad: false }));
vi.mock('@forge/kvs', () => {
  const kvs = {
    get: async (k: string) => { if (KV.getBad) return 'not json {'; return KV.m.get(k); },
    set: async (k: string, v: unknown) => { if (KV.failSet) throw new Error('KVS_SET_DOWN'); KV.m.set(k, v); },
    delete: async (k: string) => { KV.m.delete(k); },
  };
  return { kvs, default: kvs };
});
vi.mock('../../src/infra/list_by_prefix', () => ({ listByPrefix: async () => { if (KV.listThrows) throw new Error('LIST_DOWN'); return KV.listItems; } }));

import { createHash } from 'node:crypto';
import { getBuildInfo_resolver } from '../../src/resolvers/getBuildInfo';
import { refreshNow_resolver } from '../../src/resolvers/refreshNow';
import { collectSnapshotCore } from '../../src/status/collectSnapshotCore';
import { resolveTenantKey } from '../../src/security/resolveTenantKey';
import { SnapshotRunStorage, SnapshotStorage } from '../../src/phase6/snapshot_storage';
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { tenantRef, subjectRef } from '../../src/shared/safeLog';

const SITE = 'plantsite-' + 'Zq91cd';
const ctx = { cloudId: SITE, installationId: undefined } as any;
const lines: string[] = [];
beforeEach(() => {
  KV.m.clear(); KV.failSet = false; KV.listThrows = false; KV.listItems = []; KV.getBad = false; lines.length = 0;
  for (const m of ['log', 'warn', 'error', 'info', 'debug'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); });
});
afterEach(() => vi.restoreAllMocks());

const tenant = resolveTenantKey(ctx);
const secrets = () => [SITE, tenant.tenantKey, tenant.tenantKeyHash];
const clean = (label: string) => { const out = lines.join('\n'); for (const s of secrets()) expect(out, `${label}: ${s}`).not.toContain(s); expect(lines.length, `${label}: it must still log something`).toBeGreaterThan(0); return out; };

describe('tenant identifier in logs', () => {
  it('getBuildInfo logs the keyed tenantRef, not the tenant hash', async () => {
    await getBuildInfo_resolver({ context: ctx, payload: {} } as any);
    expect(clean('getBuildInfo')).toContain(tenantRef(tenant.tenantKeyHash));
  });
  it('refreshNow success logs the keyed tenantRef', async () => {
    const r: any = await refreshNow_resolver({ context: ctx, payload: { uiReqId: 'req-1' } } as any);
    expect(r.ok).toBe(true);
    const out = lines.join('\n'); expect(out).toContain('REFRESH_NOW_SUCCESS');
    for (const l of lines.filter((x) => x.includes('REFRESH_NOW_SUCCESS'))) { expect(l).not.toContain(r.tenantKeyHash); expect(l).not.toContain(SITE); }
  });
  it('collectSnapshotCore: write, write proof and read proof lines carry no tenant hash', async () => {
    const snap = await collectSnapshotCore(ctx, 'req-2');
    for (const m of ['SNAPSHOT_WRITE_INITIATED', 'SNAPSHOT_WRITE_PROOF', 'SNAPSHOT_READ_PROOF']) {
      const l = lines.filter((x) => x.includes(m)); expect(l.length, m).toBe(1);
      expect(l[0], m).not.toContain(snap.tenantKeyHash); expect(l[0], m).not.toContain(SITE); expect(l[0], m).toContain('tenantRef');
    }
  });
  it('collectSnapshotCore: the error line carries no tenant hash', async () => {
    KV.failSet = true;
    await expect(collectSnapshotCore(ctx, 'req-3')).rejects.toBeTruthy();
    const l = lines.filter((x) => x.includes('SNAPSHOT_COLLECTION_ERROR')); expect(l.length).toBe(1);
    expect(l[0]).not.toContain(SITE); expect(l[0]).toContain('tenantRef');
    for (const s of secrets()) expect(lines.join('\n')).not.toContain(s);
  });
});

describe('storage failure lines name no key or prefix', () => {
  const T = 'plantten-' + 'Zq92ab';
  it('a failed listing of runs and of snapshots', async () => {
    KV.listThrows = true;
    await new SnapshotRunStorage(T, 'c1').listRuns(); await new SnapshotStorage(T, 'c1').listSnapshots();
    const out = lines.join('\n'); expect(out).toContain('FT_STORAGE_LIST_FAILED'); expect(out).not.toContain(T);
  });
  it('an unreadable run and an unreadable snapshot', async () => {
    KV.getBad = true; KV.listItems = [{ key: `snapshot_run:${T}:k1`, value: 1 }, { key: `snapshot:${T}:k2`, value: 1 }];
    await new SnapshotRunStorage(T, 'c1').listRuns(); await new SnapshotStorage(T, 'c1').listSnapshots();
    const out = lines.join('\n'); expect(out).toContain('FT_STORAGE_ITEM_PARSE_FAILED'); expect(out).toContain('FT_STORAGE_SNAPSHOT_PARSE_FAILED'); expect(out).not.toContain(T); expect(out).not.toContain('k1'); expect(out).not.toContain('k2');
  });
});

describe('person and group references in the audit line are keyed', () => {
  const unkeyed = (kind: string, v: string) => createHash('sha256').update(`ft.${kind}-ref@1\n${v}`).digest('hex').slice(0, 10);
  it('the audit lines of the person and group reads use subjectRef, never the unkeyed hash of the account number or group name', async () => {
    const a: any = makeAcceptance({ identity: 'ON', auditors: 'ON', tenant: customSpec('small', { name: 'logref', users: 5, projects: 1, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never } as never);
    a.transport.script = 'ADMIN';
    const ACCT = 'SYN_user', GROUP = 'jira-administrators';
    const person: any = await a.call('ft_getPersonAccess_v1', { accountId: ACCT }, { accountId: 'SYN_admin' }); expect(person.ok).toBe(true);
    const group: any = await a.call('ft_getGroupMembers_v1', { groupName: GROUP }, { accountId: 'SYN_admin' }); expect(group.ok).toBe(true);
    const audit = lines.filter((l) => l.includes('FT_ENTERPRISE_AUDIT') && /PERSON_ACCESS_READ|GROUP_MEMBERS_READ/.test(l)); expect(audit.length).toBe(2);
    expect(audit[0]).toContain(subjectRef('person', ACCT)); expect(audit[1]).toContain(subjectRef('group', GROUP));
    const out = audit.join('\n'); expect(out).not.toContain(unkeyed('person', ACCT)); expect(out).not.toContain(unkeyed('group', GROUP));
  }, 120000);
  it('subjectRef is keyed, fixed-length, stable in one instance and separated by kind', () => {
    const v = '5b10ac8d82e05b22' + 'cc7d4ef5';
    expect(subjectRef('person', v)).toMatch(/^[0-9a-f]{12}$/); expect(subjectRef('person', v)).toBe(subjectRef('person', v)); expect(subjectRef('group', v)).not.toBe(subjectRef('person', v)); expect(subjectRef('person', '')).toBe('none'); expect(subjectRef('person', 5)).toBe('none');
    expect(subjectRef('person', v)).not.toBe(unkeyed('person', v));
  });
});
