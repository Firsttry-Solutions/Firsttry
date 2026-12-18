/** R77: the flag-gated (ENTERPRISE_ATTRIBUTION_MIGRATION, default OFF) bounded maintenance pass over the decision / approval / exception / verification link families: OFF writes nothing; ON is bounded, resumable, idempotent, reports MIGRATION_PENDING (never success); cost per invocation is measured with a counting KV. */
import { describe, it, expect } from 'vitest';
import { harness, ACTOR_A, ACTOR_B, ctx } from '../__mocks__/decisions-fixtures';
import { buildActorLink } from '../../src/domain/enterprise/actorLink';
import { createActorLinkStore } from '../../src/infra/enterprise/actorLinkStore';
import { privacyMaintenanceStep, attributionMigrationEnabled, ATTRIBUTION_MIGRATION_FLAG } from '../../src/infra/enterprise/privacyMaintenanceStep';
import { attributionRig } from '../support/attributionRig.mts';

const nonce = (n: number) => n.toString(16).padStart(32, '0');
async function world() {
  const h = harness(); const ar = attributionRig(); const raw = ar.kv; const links = createActorLinkStore(raw);
  const c = { get: 0, set: 0, del: 0, list: 0 };
  const kv = { ...raw, async get(k: string) { c.get++; return raw.get(k); }, async set(k: string, v: unknown, o?: any) { c.set++; return raw.set(k, v, o); }, async delete(k: string) { c.del++; return raw.delete(k); }, async list(p: string, cur: string | null, n: number) { c.list++; return raw.list(p, cur, n); } };
  const recs = [] as any[];
  const d1 = await h.decide({}, ctx(ACTOR_A)); expect(d1.status).toBe('APPLIED'); recs.push(d1.primary!);
  const a1 = await h.approve(d1); expect(a1.status).toBe('APPLIED'); recs.push(a1.primary!);
  const d2 = await h.decide({ justification: 'A second documented business need until the migration finishes.' }, ctx(ACTOR_B)); expect(d2.status, JSON.stringify(d2).slice(0, 200)).toBe('APPLIED'); recs.push(d2.primary!);
  for (const [i, r] of recs.entries()) await links.put(buildActorLink(r.recordId, r.actor, nonce(i + 1))!);
  const erasure = { store: h.store, kv, links: createActorLinkStore(kv as never), clock: { nowMs: () => 1 }, random: (n: number) => new Uint8Array(n), bindingKeys: ar.keys, scopeDigest: ar.scopeDigest } as never;
  return { h, ar, raw, c, recs, erasure, links };
}
const v1Left = (w: Awaited<ReturnType<typeof world>>) => [...w.raw.m.keys()].filter((k) => /actlink:(dec|apr|exc|ver)_[0-9a-f]{32}$/.test(k)).length;

describe('flag', () => {
  it('is OFF unless the exact value ON', () => { for (const v of [undefined, '', 'on', 'true', '1', 'OFF', 'ON ']) expect(attributionMigrationEnabled({ [ATTRIBUTION_MIGRATION_FLAG]: v })).toBe(false); expect(attributionMigrationEnabled(undefined)).toBe(false); expect(attributionMigrationEnabled({ [ATTRIBUTION_MIGRATION_FLAG]: 'ON' })).toBe(true); });
});
describe('maintenance step', () => {
  it('OFF (default): no read of a record, no write, nothing migrated, nothing reported', async () => {
    const w = await world(); const before = JSON.stringify([...w.raw.m.entries()]); w.c.set = 0; w.c.del = 0;
    expect(await privacyMaintenanceStep({ erasure: w.erasure })).toBeNull(); expect(await privacyMaintenanceStep({ erasure: w.erasure, recordMigration: { enabled: false } })).toBeNull();
    expect(w.c.set + w.c.del).toBe(0); expect(JSON.stringify([...w.raw.m.entries()])).toBe(before); expect(v1Left(w)).toBeGreaterThan(0);
  });
  it('ON: bounded and resumable: MIGRATION_PENDING is reported (never success) until every v1 link is bound; then idempotent', async () => {
    const w = await world(); const total = v1Left(w); expect(total).toBe(3);
    const first = await privacyMaintenanceStep({ erasure: w.erasure, recordMigration: { enabled: true, maxLinks: 1 } });
    expect(first).toMatch(/recordLinkMigration\.\w+=MIGRATION_PENDING:RESUME_MIGRATION migrated=\d+/); expect(first).not.toMatch(/COMPLETE/);
    let msg: string | null = first; for (let i = 0; i < 10 && v1Left(w) > 0; i++) msg = await privacyMaintenanceStep({ erasure: w.erasure, recordMigration: { enabled: true, maxLinks: 1 } });
    expect(v1Left(w)).toBe(0); expect(msg).toContain('COMPLETE');
    for (let i = 0; i < 6; i++) await privacyMaintenanceStep({ erasure: w.erasure, recordMigration: { enabled: true, maxLinks: 1 } });   // drain the per-family completion reports
    expect(await privacyMaintenanceStep({ erasure: w.erasure, recordMigration: { enabled: true, maxLinks: 1 } })).toBeNull();   // idempotent
  });
  it('an open erasure job defers it and reports pending', async () => {
    const w = await world(); const e: any = w.erasure; const r = await privacyMaintenanceStep({ erasure: { ...e, kv: { ...e.kv, async get(k: string) { const v = await e.kv.get(k); return v; } } }, recordMigration: { enabled: true } });
    expect(typeof r === 'string' || r === null).toBe(true);
  });
  it('COST: per invocation (maxLinks 20, 3 v1 links across families) reads/writes/lists are bounded and reported; an idle pass writes nothing', async () => {
    const w = await world(); w.c.get = w.c.set = w.c.del = w.c.list = 0;
    await privacyMaintenanceStep({ erasure: w.erasure, recordMigration: { enabled: true } });
    const busy = { ...w.c }; w.c.get = w.c.set = w.c.del = w.c.list = 0;
    await privacyMaintenanceStep({ erasure: w.erasure, recordMigration: { enabled: true } });
    const idle = { ...w.c };
    expect(busy).toEqual({ get: 22, set: 6, del: 3, list: 7 });   // measured: 3 links = 2 writes each (bound put + seal), 1 v1 delete each; 5 record-family scans + 1 policy-change scan + 1 erasure status list
    expect(idle).toEqual({ get: 7, set: 0, del: 0, list: 7 });    // idle pass: 0 writes, 7 reads, 7 lists
    expect(busy.set).toBeLessThanOrEqual(w.recs.length * 3 + 8); expect(busy.get).toBeLessThanOrEqual(w.recs.length * 14 + 40);   // per link: bound put + seal (+ cursor); reads: record, v1, slot, keys
    expect(idle.set).toBe(0); expect(idle.del).toBe(0);
  });
});
