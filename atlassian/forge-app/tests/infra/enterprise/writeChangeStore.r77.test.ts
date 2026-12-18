import { describe, it, expect } from 'vitest';
import type { KvStore } from '../../../src/domain/enterprise/kvPort';
import { createKvWriteChangeStore } from '../../../src/infra/enterprise/writeChangeStore';
import { KEY_FAMILIES, familyForKey, ttlFor } from '../../../src/domain/enterprise/storageKeys';
import { EFFECTS_HASH, approveRestore, executeRestore, getRestore, proposeRestore } from '../../../src/domain/enterprise/writes/restoreField';
import { actorOf, ctxOf, makeDeps } from '../../support/r77/writeFakes.mts';

class CreateOnlyKv implements KvStore {
  m = new Map<string, unknown>(); sets: { key: string; ttl: unknown; failIfExists: boolean }[] = []; failNext: Error | null = null;
  async get(k: string) { await Promise.resolve(); return this.m.has(k) ? JSON.parse(JSON.stringify(this.m.get(k))) : undefined; }
  async set(k: string, v: unknown, o?: { ttl?: unknown; failIfExists?: boolean }) { await Promise.resolve(); if (this.failNext) { const e = this.failNext; this.failNext = null; throw e; } if (o?.failIfExists && this.m.has(k)) throw Object.assign(new Error('key already exists'), { code: 'KEY_EXISTS' }); this.sets.push({ key: k, ttl: o?.ttl, failIfExists: !!o?.failIfExists }); this.m.set(k, JSON.parse(JSON.stringify(v))); }
  async delete(k: string) { this.m.delete(k); }
  async list(p: string) { return { keys: [...this.m.keys()].filter((k) => k.startsWith(p)).sort(), nextCursor: null }; }
}
const rec = (id: string, state = 'PLANNED') => ({ schema: 'ft.writeChange.restoreField@1', changeId: id, state } as any);
const ID = 'wc_' + 'a'.repeat(32);

describe('KV change store: append-only create-only slots give compare-and-set', () => {
  it('create once; replace only against the latest version; every slot is create-only, family-prefixed and carries the 365-day TTL', async () => {
    const kv = new CreateOnlyKv(); const s = createKvWriteChangeStore(kv);
    expect(await s.get('sc', ID)).toBeNull(); expect(await s.create('sc', ID, rec(ID))).toBe(true); expect(await s.create('sc', ID, rec(ID))).toBe(false);
    expect(await s.replace('sc', ID, rec(ID, 'APPROVED'), 1)).toBe(2); expect(await s.replace('sc', ID, rec(ID, 'EXECUTING'), 1)).toBeNull();   // stale version loses
    expect((await s.get('sc', ID))!.record.state).toBe('APPROVED'); expect((await s.get('sc', ID))!.version).toBe(2);
    expect(kv.sets.every((x) => x.failIfExists && JSON.stringify(x.ttl) === JSON.stringify(ttlFor('WRITE_CHANGE')) && x.key.startsWith(KEY_FAMILIES.WRITE_CHANGE.prefix) && familyForKey(x.key) === 'WRITE_CHANGE')).toBe(true);
    expect(KEY_FAMILIES.WRITE_CHANGE.ttlClass).toBe('AUDIT_PERIOD_MAX_365D'); expect(kv.sets.some((x) => x.ttl === undefined)).toBe(false);
  });
  it('concurrent replaces: exactly one wins; a lost-race writer sees null; a corrupt stored record is refused; platform errors propagate', async () => {
    const kv = new CreateOnlyKv(); const s = createKvWriteChangeStore(kv); await s.create('sc', ID, rec(ID));
    const r = await Promise.all([s.replace('sc', ID, rec(ID, 'APPROVED'), 1), s.replace('sc', ID, rec(ID, 'CANCELLED'), 1), s.replace('sc', ID, rec(ID, 'EXPIRED'), 1)]); expect(r.filter((x) => x === 2)).toHaveLength(1); expect(r.filter((x) => x === null)).toHaveLength(2);
    kv.m.set(`${KEY_FAMILIES.WRITE_CHANGE.prefix}${ID}:s:0000000003`, { schema: 'x', changeId: 'other' }); await expect(s.get('sc', ID)).rejects.toThrow('STORED_CHANGE_CORRUPT');
    kv.failNext = Object.assign(new Error('rate limited'), { status: 429 }); await expect(s.create('sc', 'wc_' + 'b'.repeat(32), rec('wc_' + 'b'.repeat(32)))).rejects.toThrow('rate limited');
    await expect(s.create('sc', ID, rec('wc_' + 'c'.repeat(32)))).rejects.toThrow('STORED_CHANGE_CORRUPT');
  });
  it('daily counter: atomic reservation up to the cap, none beyond; concurrent reservations never exceed the cap', async () => {
    const kv = new CreateOnlyKv(); const s = createKvWriteChangeStore(kv); const day = '2026-12-09';
    expect(await s.reserveDaily('sc', day, 30, 50)).toBe(true); expect(await s.reserveDaily('sc', day, 21, 50)).toBe(false); expect(await s.reserveDaily('sc', day, 20, 50)).toBe(true); expect(await s.reserveDaily('sc', day, 1, 50)).toBe(false);
    const k2 = new CreateOnlyKv(); const s2 = createKvWriteChangeStore(k2); const res = await Promise.all(Array.from({ length: 6 }, () => s2.reserveDaily('sc', day, 10, 50))); expect(res.filter(Boolean).length).toBeLessThanOrEqual(5);
    const total = Math.max(...[...k2.m.entries()].filter(([k]) => k.includes(':day:')).map(([, v]: any) => v.total)); expect(total).toBeLessThanOrEqual(50);
    await expect(s.reserveDaily('sc', 'tomorrow', 1, 50)).rejects.toThrow('KEY_PART_INVALID');
  });
  it('the whole governed workflow runs on this store (propose, approve by another administrator, confirmed execute, replay) and every write is a slot of the family', async () => {
    const kv = new CreateOnlyKv(); const h = makeDeps(); const deps = { ...h.deps, store: createKvWriteChangeStore(kv) }; const ids = ['customfield_10001', 'customfield_10002'];
    const p = await proposeRestore(deps, ctxOf(1), { fieldIds: ids, acknowledgeEffects: EFFECTS_HASH }); if (!p.ok) throw new Error(p.code);
    await approveRestore(deps, ctxOf(2), { changeId: p.view.changeId, planHash: p.view.planHash });
    const r = await executeRestore(deps, ctxOf(2), { changeId: p.view.changeId, mode: 'EXECUTE', confirm: { planHash: p.view.planHash, effectsHash: EFFECTS_HASH, actions: ['RESTORE_FIELD'], itemCount: 2 } }); expect(r.ok && (r as any).view.state).toBe('COMPLETED');
    expect(((await getRestore(deps, ctxOf(3), { changeId: p.view.changeId })) as any).view.state).toBe('COMPLETED'); expect(h.port.restoreCalls).toHaveLength(2);
    expect([...kv.m.keys()].every((k) => familyForKey(k) === 'WRITE_CHANGE')).toBe(true); expect(JSON.stringify([...kv.m.values()])).not.toMatch(/[\w.]+@[\w.]+\.[a-z]{2,}|accountId/i);
  });
});
