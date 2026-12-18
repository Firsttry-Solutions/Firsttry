/** R76 PRIV3 (C6.3 / C6.7): v1 -> bound migration of remediation-history actor links. Synthetic actors only. Hostile: substitution, replay, cross-record / cross-installation reuse, crash mid-migration, erasure during migration, resurrection. */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../src/domain/enterprise/decisions';
import { loadHistory, readHistory, verifyAttributionBound, type BoundAttributionPort } from '../../src/domain/enterprise/remediationHistory';
import { buildActorLink } from '../../src/domain/enterprise/actorLink';
import { installationScopeDigest } from '../../src/domain/enterprise/attributionBinding';
import { createActorLinkStore } from '../../src/infra/enterprise/actorLinkStore';
import { runAttributionMigration, type MigrationPorts } from '../../src/infra/enterprise/attributionMigrationService';
import { eraseActorEverywhere } from '../../src/infra/enterprise/remediationActorErasure';
import { actorLinkKey } from '../../src/domain/enterprise/storageKeys';
import { ACTOR_A, ACTOR_B, ITEM_1, ITEM_2 } from '../__mocks__/decisions-fixtures';
import { attributionRig } from '../support/attributionRig.mts';
import { attestorOver, rig } from '../support/remediationHistoryRig.mts';
import { scopeId } from '../support/remediationHistoryRig.mts';

const A = ACTOR_A.ref as string, B = ACTOR_B.ref as string, SUBJ = scopeId('res');
type R = ReturnType<typeof rig>;

async function world() {
  const ar = attributionRig(); const kv = ar.kv;
  const r = rig({ scopeOf: () => 'res', attest: attestorOver(kv) });
  expect((await r.svc().confirmLink(r.who(ACTOR_A), { reviewItemId: ITEM_1, issueId: '11', idempotencyKey: 'confirm-key-0001' })).status).toBe('OK');
  expect((await r.svc().rejectLink(r.who(ACTOR_B), { reviewItemId: ITEM_1, idempotencyKey: 'reject-key-0001' })).status).toBe('OK');
  const store = r.store as InMemoryGovernanceStore;
  const hist = async () => { const l = await loadHistory(r.store, SUBJ); if (l.status !== 'OK') throw new Error(l.code); return l.history.records; };
  const ports = (o: Partial<MigrationPorts> = {}): MigrationPorts => ({ store: r.store, kv, links: createActorLinkStore(kv), slots: ar.links, keys: ar.keys, scopeDigest: ar.scopeDigest, allowed: async () => true, ...o });
  const bound = (scope = ar.scopeDigest): BoundAttributionPort => ({ scopeDigest: scope, getBound: async (id) => { const v = await ar.links.get(id, 'hist'); return v === 'UNREADABLE' ? { malformed: true } : v; }, keyFor: (a) => ar.keys.get(a) });
  const states = async (scope?: string) => { const out: Record<string, string> = {}; for (const rec of await hist()) out[rec.recordId] = await verifyAttributionBound(rec, await createActorLinkStore(kv).get(rec.recordId), bound(scope)); return out; };
  const everything = async () => (await Promise.all(store.keys().map(async (k) => (await store.get(k))!.value))).join('\n') + '\n' + JSON.stringify([...kv.m.entries()]);
  const eraseDeps = () => ({ store: r.store, kv: { async list(p: string, c: string | null, n: number) { const ks = [...store.keys(), ...kv.m.keys()].filter((k) => k.startsWith(p)).sort(); const f = c ? Number(c) : 0; return { keys: ks.slice(f, f + n), nextCursor: f + n < ks.length ? String(f + n) : null }; }, get: kv.get.bind(kv), set: kv.set.bind(kv) }, links: createActorLinkStore(kv), nowMs: Date.parse('2026-12-07T00:00:00Z') });
  return { r, ar, kv, store, hist, ports, bound, states, everything, eraseDeps };
}
const kill = (at: string) => (s: string) => { if (s === at) throw new Error('TEST_KILL_' + at); };

describe('dual-read before migration: a v1 link is never authority', () => {
  it('reads every v1-linked event as ATTRIBUTION_UNVERIFIED (not ATTRIBUTED) until migrated', async () => {
    const w = await world(); const st = await w.states();
    expect(Object.values(st)).toEqual(['ATTRIBUTION_UNVERIFIED', 'ATTRIBUTION_UNVERIFIED']);
  });
  it('readHistory with the bound port reports UNVERIFIED for v1-only and ATTRIBUTED after migration', async () => {
    const w = await world();
    const before = await readHistory(w.r.store, SUBJ, createActorLinkStore(w.kv), w.bound()); if (before.status !== 'OK') throw new Error();
    expect(before.events.map((e) => e.attribution)).toEqual(['ATTRIBUTION_UNVERIFIED', 'ATTRIBUTION_UNVERIFIED']);
    expect((await runAttributionMigration(w.ports())).status).toBe('COMPLETE');
    const after = await readHistory(w.r.store, SUBJ, createActorLinkStore(w.kv), w.bound()); if (after.status !== 'OK') throw new Error();
    expect(after.events.map((e) => e.attribution)).toEqual(['ATTRIBUTED', 'ATTRIBUTED']);
  });
});

describe('migration: versioned, bounded, resumable, idempotent', () => {
  it('migrates every v1 link, disposes the v1 cells, leaves hashes and chain untouched, and is idempotent on re-run', async () => {
    const w = await world(); const before = (await w.hist()).map((x) => x.contentHash);
    const rep = await runAttributionMigration(w.ports());
    expect(rep).toMatchObject({ status: 'COMPLETE', nextAction: null, migrated: 2, passComplete: true, skipped: {} });
    expect([...w.kv.m.keys()].filter((k) => /actlink:rem_[0-9a-f]{32}$/.test(k))).toEqual([]);   // no v1 cell remains
    expect((await w.hist()).map((x) => x.contentHash)).toEqual(before);
    expect(Object.values(await w.states())).toEqual(['ATTRIBUTED', 'ATTRIBUTED']);
    const again = await runAttributionMigration(w.ports()); expect(again).toMatchObject({ status: 'COMPLETE', migrated: 0 });
  });
  it('MIGRATION_PENDING is not success: a bounded pass reports RESUME_MIGRATION, resumes from the persisted cursor and then completes', async () => {
    const w = await world();
    const a = await runAttributionMigration(w.ports({ maxLinks: 1 }));
    expect(a).toMatchObject({ status: 'MIGRATION_PENDING', nextAction: 'RESUME_MIGRATION', passComplete: false }); expect(a.migrated).toBe(1);
    const b = await runAttributionMigration(w.ports({ maxLinks: 1 })); const c = b.status === 'COMPLETE' ? b : await runAttributionMigration(w.ports({ maxLinks: 1 }));
    expect(c.status).toBe('COMPLETE'); expect(Object.values(await w.states())).toEqual(['ATTRIBUTED', 'ATTRIBUTED']);
  });
  it('an open erasure job defers the pass (blocked, nothing written)', async () => {
    const w = await world(); const rep = await runAttributionMigration(w.ports({ allowed: async () => false }));
    expect(rep).toMatchObject({ status: 'MIGRATION_PENDING', blocked: 'ERASURE_OPEN', migrated: 0 });
    expect([...w.kv.m.keys()].some((k) => k.includes('.hist'))).toBe(false);
  });
  it('a v1 link that does not match its record (actor swapped, other record, forged commitment) is NEVER bound: skipped, status stays MIGRATION_PENDING', async () => {
    const w = await world(); const recs = await w.hist(); const [r0, r1] = recs;
    const links = createActorLinkStore(w.kv); await links.erase(r0.recordId);
    await links.put(buildActorLink(r0.recordId, r0.actor.ref === A ? ACTOR_B : ACTOR_A, 'e'.repeat(32))!);   // substituted person + nonce
    const rep = await runAttributionMigration(w.ports());
    expect(rep.status).toBe('MIGRATION_PENDING'); expect(rep.nextAction).toBe('RESOLVE_SKIPPED_LINKS'); expect(Object.keys(rep.skipped)).toEqual(['ACTOR_MISMATCH']); expect(rep.migrated).toBe(1);
    expect(await w.ar.links.get(r0.recordId, 'hist')).toBeNull();
    expect((await w.states())[r1.recordId]).toBe('ATTRIBUTED');
  });
});

describe('hostile: substitution, replay, reuse', () => {
  it('a bound link re-pointed at another person (storage write) is not trusted', async () => {
    const w = await world(); await runAttributionMigration(w.ports()); const [r0] = await w.hist();
    const cell = (await w.ar.links.get(r0.recordId, 'hist')) as { actorRef: string };
    await w.kv.set(actorLinkKey(`${r0.recordId}.hist`), { ...cell, actorRef: cell.actorRef === A ? B : A });
    expect((await w.states())[r0.recordId]).not.toBe('ATTRIBUTED');
  });
  it('replay / cross-record: the bound link of record 1 copied onto record 2 does not verify', async () => {
    const w = await world(); await runAttributionMigration(w.ports()); const [r0, r1] = await w.hist();
    const c0 = await w.ar.links.get(r0.recordId, 'hist'); await w.kv.set(actorLinkKey(`${r1.recordId}.hist`), c0);
    expect((await w.states())[r1.recordId]).toBe('ATTRIBUTION_UNVERIFIED'); expect((await w.states())[r0.recordId]).toBe('ATTRIBUTED');
  });
  it('replay of an old mac on changed content: verification against another content hash fails', async () => {
    const w = await world(); await runAttributionMigration(w.ports()); const [r0] = await w.hist();
    const forged = { ...r0, contentHash: 'f'.repeat(64) } as typeof r0;
    expect(await verifyAttributionBound(forged, null, w.bound())).toBe('ATTRIBUTION_UNVERIFIED');
  });
  it('cross-installation: the same storage read under another installation scope is UNVERIFIED', async () => {
    const w = await world(); await runAttributionMigration(w.ports());
    expect(Object.values(await w.states(installationScopeDigest('inst-other')))).toEqual(['ATTRIBUTION_UNVERIFIED', 'ATTRIBUTION_UNVERIFIED']);
  });
  it('a missing binding key (destroyed) makes the attribution UNVERIFIED, never trusted', async () => {
    const w = await world(); await runAttributionMigration(w.ports()); await w.ar.keys.destroy(A);
    const st = Object.values(await w.states()); expect(st).toContain('ATTRIBUTION_UNVERIFIED'); expect(st.filter((s) => s === 'ATTRIBUTED').length).toBe(1);   // B still verifies
  });
  it('a forged unsealed or foreign bound cell is never overwritten by the migration', async () => {
    const w = await world(); const [r0] = await w.hist(); const v1 = (await createActorLinkStore(w.kv).get(r0.recordId))!;
    await w.kv.set(actorLinkKey(`${r0.recordId}.hist`), { v: 2, recordId: r0.recordId, slotId: 'hist', actorRef: v1.actorRef, nonce: 'a'.repeat(32), purpose: 'record-actor', mac: 'b'.repeat(64) });
    const rep = await runAttributionMigration(w.ports()); expect(rep.skipped).toEqual({ BOUND_LINK_INVALID: 1 }); expect(rep.status).toBe('MIGRATION_PENDING');
  });
});

describe('hostile: crash mid-migration, erasure during migration, resurrection', () => {
  for (const at of ['BOUND_WRITTEN', 'BOUND_SEALED', 'V1_DISPOSED'] as const) {
    it(`killed after ${at}: no success is reported, a re-run converges, no record is left without a verifying link`, async () => {
      const w = await world();
      await expect(runAttributionMigration(w.ports({ afterStep: kill(at) as never }))).rejects.toThrow('TEST_KILL_' + at);
      const mid = await w.states(); expect(Object.values(mid)).not.toContain('ATTRIBUTION_LINK_MISSING');   // v1 or bound link always present
      const done = await runAttributionMigration(w.ports()); expect(done.status).toBe('COMPLETE');
      expect(Object.values(await w.states())).toEqual(['ATTRIBUTED', 'ATTRIBUTED']);
      expect([...w.kv.m.keys()].filter((k) => /actlink:rem_[0-9a-f]{32}$/.test(k))).toEqual([]);
    });
  }
  it('erasure of A DURING the migration (between the bound write and the seal): A is not resurrected and no identity remains', async () => {
    const w = await world(); let fired = false;
    const rep = await runAttributionMigration(w.ports({ afterStep: async (s) => { if (s === 'BOUND_WRITTEN' && !fired) { fired = true; await eraseActorEverywhere(w.eraseDeps() as never, { actorRef: A }); } } }));
    expect(rep.status).toBe('COMPLETE');
    expect(await w.everything()).not.toContain(A); expect(await w.everything()).toContain(B);
    const st = await w.states(); expect(Object.values(st).filter((s) => s === 'ATTRIBUTED').length).toBeLessThanOrEqual(1); expect(Object.values(st)).toContain('ATTRIBUTION_ERASED');
  });
  it('resurrection: a stale retry that re-writes a v1 link for an erased record is disposed, never bound', async () => {
    const w = await world(); const [r0] = await w.hist(); const who = r0.actor.ref as string;
    await eraseActorEverywhere(w.eraseDeps() as never, { actorRef: who });
    await createActorLinkStore(w.kv).put(buildActorLink(r0.recordId, { kind: 'PSEUDONYM', ref: who } as never, 'c'.repeat(32))!);   // stale queued bind
    const rep = await runAttributionMigration(w.ports()); expect(rep.status).toBe('COMPLETE');
    expect(await w.everything()).not.toContain(who);
    const cell = await w.ar.links.get(r0.recordId, 'hist'); expect(cell === null || 'erased' in (cell as object)).toBe(true);
  });
  it('erasure after migration: the bound link becomes a tombstone and the event reads ATTRIBUTION_ERASED', async () => {
    const w = await world(); await runAttributionMigration(w.ports()); await eraseActorEverywhere(w.eraseDeps() as never, { actorRef: A });
    expect(await w.everything()).not.toContain(A); expect(Object.values(await w.states())).toContain('ATTRIBUTION_ERASED');
  });
});

describe('maintenance step wiring', () => {
  it('privacyMaintenanceStep runs the migration when binding keys and scope are supplied and reports pending as pending', async () => {
    const { privacyMaintenanceStep } = await import('../../src/infra/enterprise/privacyMaintenanceStep');
    const w = await world();
    const erasure = { store: w.r.store, kv: w.kv, links: createActorLinkStore(w.kv), clock: { nowMs: () => 1 }, random: (n: number) => new Uint8Array(n), bindingKeys: w.ar.keys, scopeDigest: w.ar.scopeDigest } as never;
    const msg = await privacyMaintenanceStep({ erasure });
    expect(msg).toContain('attributionMigration=COMPLETE migrated=2');
    expect(Object.values(await w.states())).toEqual(['ATTRIBUTED', 'ATTRIBUTED']);
    expect(await privacyMaintenanceStep({ erasure })).toBeNull();   // idempotent: nothing to report
  });
});
