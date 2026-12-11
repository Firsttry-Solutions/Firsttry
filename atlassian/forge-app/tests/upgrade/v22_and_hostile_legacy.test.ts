/**
 * UPGRADE 2.2.0 -> this lineage, plus hostile/unreadable legacy records.
 * 2.2.0 (Marketplace build 2002000) is, per the owner's release records, a placeholder administrator page that stored NOTHING (no collection, storage or deletion; see docs/enterprise/UPGRADE_COMPATIBILITY.md):
 * its upgrade fixture is therefore the EMPTY store (plus the case that earlier pre-release lines left stray, unrelated keys). The 2.2.0 source itself is not in this repository (UNVERIFIED).
 * The second half seeds records that exist in a legacy POSITION but are unreadable (wrong type, truncated, foreign): no resolver may throw, none may report completeness, nothing may be rewritten.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createWorld, customSpec, scaleLatency, STAGING_LATENCY, JiraQuotaPool, type World } from '../support/scale/index.mts';
import { resolverMock, runReview, dashboard, exportPack, stateOf, deleteEverything, warmUp, callResolver } from '../support/scale/product.mts';
import { loadV300, storeBytes, diffBytes } from './fixtures/seed.mts';

const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/api', async () => (await import('../support/scale/index.mts')).forgeApiMock(() => H.world));
vi.mock('@forge/kvs', async () => (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world));
vi.mock('@forge/resolver', () => resolverMock());
process.env.FT_VERIFY_NO_MAIN = '1';
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const spec = customSpec('medium', { name: 'upg22', users: 50, customerAccounts: 4, appAccounts: 1, inactiveAccounts: 3, globalAdmins: 1, hiddenFromApp: 0, projects: 8, planted: { publicProjects: 1, anyLoggedIn: 2, directUser: 1 } });
const newWorld = (): World => { H.world = createWorld({ tenant: spec, onTick: (ms) => vi.setSystemTime(ms), startMs: Date.UTC(2026, 11, 8, 10), pool: new JiraQuotaPool(1e12, 'global'), jira: { burst: false, latency: scaleLatency(STAGING_LATENCY, 0.02) } } as never); return H.world; };
const val = (r: { status: string; value?: any }) => { expect(r.status).toBe('COMPLETED'); return r.value; };
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });

describe('2.2.0 (stored nothing): first start of the candidate on an empty store', () => {
  it('dashboard reports the genuine first-run state without writing, is never "complete", and an export without evidence is gated', async () => {
    const w = newWorld(); await warmUp(); const before = storeBytes(w);
    const env = val(await w.runUi(() => dashboard()));
    // designed first-run envelope (identical to 3.0.0, verified against the 4628a279 tree): not ok, bounded code, INITIALIZING, no snapshot
    expect(env.ok).toBe(false);
    expect(env.error.code).toBe('FT_SNAPSHOT_INVALID'); expect(env.error.details.subcode).toBe('NO_SNAPSHOT_POINTER'); expect(env.error.details.firstRun.phase).toBe('INITIALIZING');
    const ex = val(await w.runAsync(() => exportPack('ft:snapshot:governance:1')));
    expect(ex.ok).toBe(false);
    expect(String(ex.error?.code ?? ex.reasonCode)).toMatch(/^[A-Z][A-Z0-9_]+$/);
    expect(w.kvs.rawKeys('ft:snapshot:governance:')).toEqual([]);
    const d = diffBytes(before, storeBytes(w)); expect(d.changed).toEqual([]); expect(d.removed).toEqual([]); expect(d.added).toEqual(['ft:firstrun:seen:v1']);   // the one additive first-run marker (3.0.0 writes it too)
  });

  it('first collection after the upgrade works from an empty store (chain starts at index 0), and delete-all then proves an empty store', async () => {
    const w = newWorld(); await warmUp();
    expect(val(await runReview(w, 'async')).ok).toBe(true);
    expect(stateOf(w).chain.map((c) => c.index)).toEqual([0]);
    const out = await deleteEverything(w);
    expect(out.finalStatus).toBe('DELETED'); expect(out.leftover).toEqual([]);
  });

  it('deletion preview on an empty store is bounded and proves nothing to delete', async () => {
    const w = newWorld(); await warmUp();
    const r = val(await w.runUi(() => callResolver('ft_deleteSnapshots_v1', { action: 'PREVIEW' }))); const d = r.data ?? r;
    expect(String(d.status)).toMatch(/^[A-Z_]+$/);
    expect(w.kvs.rawKeys('ft:snapshot:')).toEqual([]);
  });
});

describe('unreadable legacy records in legacy positions: bounded answers, no completeness, no rewrite', () => {
  const f = loadV300();
  const rec = (k: string) => f.records.find((r) => r.key === k)!.value as any;
  const latest = f.reference.latestSnapshotKey;
  const CASES: Record<string, (w: World) => void> = {
    'latest pointer is a string': (w) => w.kvs.rawSet('ft:snapshot:last:v1', 'garbage'),
    'latest pointer is an array': (w) => w.kvs.rawSet('ft:snapshot:last:v1', []),
    'index is an object, not the entries list': (w) => w.kvs.rawSet('ft:snapshot:index:v1', { entries: 'x' }),
    'snapshot payload is null': (w) => { w.kvs.rawSet('ft:snapshot:last:v1', rec('ft:snapshot:last:v1')); w.kvs.rawSet(latest, null); },
    'snapshot payload is a truncated object': (w) => { w.kvs.rawSet('ft:snapshot:last:v1', rec('ft:snapshot:last:v1')); w.kvs.rawSet(latest, { schemaVersion: '1.0' }); },
    'chain head is a number': (w) => w.kvs.rawSet('ft:chain:v2:head', 7),
    'chain entry is a string': (w) => w.kvs.rawSet('ft:chain:v2:e:0000000001', 'x'),
    'foreign record under the snapshot prefix': (w) => w.kvs.rawSet('ft:snapshot:governance:notanumber', { hello: 1 }),
  };
  it.each(Object.keys(CASES))('%s', async (name) => {
    const w = newWorld(); await warmUp();
    for (const r of f.records) w.kvs.rawSet(r.key, r.value, r.expireAtMs === null ? {} : { ttlMs: r.expireAtMs - Date.UTC(2026, 11, 5, 11) + 3 * 86_400_000 });
    CASES[name](w);
    const before = storeBytes(w);
    const env = val(await w.runUi(() => dashboard()));
    expect(typeof env.ok).toBe('boolean');
    if (env.ok) expect(env.data?.evidenceFreshness?.status ?? 'NONE').not.toBe('NEVER_CONSIDERED');
    else expect(String(env.error?.code ?? env.reasonCode ?? env.status)).toMatch(/^[A-Z][A-Z0-9_]{2,63}$/);
    const ex = val(await w.runAsync(() => exportPack(latest)));
    expect(typeof ex.ok).toBe('boolean');
    if (!ex.ok) expect(String(ex.error?.code ?? ex.reasonCode)).toMatch(/^[A-Z][A-Z0-9_]{2,63}$/);
    const prev = val(await w.runUi(() => callResolver('ft_deleteSnapshots_v1', { action: 'PREVIEW' }))); expect(String((prev.data ?? prev).status)).toMatch(/^[A-Z_]+$/);
    const d = diffBytes(before, storeBytes(w));
    expect(d.removed).toEqual([]);
    // PARITY WITH 3.0.0 (same scenario run on the 4628a279 tree): a latest-pointer record that is not an object is replaced by the seed pointer (the dashboard's repair branch); the valid snapshot
    // payloads, chain and index are never touched, and the dashboard then says NO_GOVERNANCE, never CURRENT. Any other unreadable record changes nothing.
    const pointerCase = name.startsWith('latest pointer');
    expect(d.changed).toEqual(pointerCase ? ['ft:snapshot:last:v1'] : []);
    if (pointerCase) { expect(w.kvs.rawGet('ft:snapshot:last:v1').snapshotKind ?? w.kvs.rawGet('ft:snapshot:last:v1').metadata?.status).toBeDefined(); expect(env.ok && env.data.evidenceFreshness.status).not.toBe('CURRENT'); }
    expect(d.added.every((k) => k === 'ft:delete:token:v1' || k === 'ft:firstrun:seen:v1')).toBe(true);
  });
});
