/** R77 phase 2: the same bound-link migration for the APPROVAL / EXCEPTION / VERIFICATION families. None of these records carries a commitment in its hashed payload (envelope actor is outside the hash), so a v1 link cannot be authenticated before migration (trust-on-migration; documented). */
import { describe, it, expect } from 'vitest';
import { harness, ACTOR_A, ACTOR_B, ACTOR_C, ITEM_1, ctx, resolvedObs, type Harness } from '../__mocks__/decisions-fixtures';
import { buildActorLink } from '../../src/domain/enterprise/actorLink';
import { createActorLinkStore } from '../../src/infra/enterprise/actorLinkStore';
import { MIGRATABLE_FAMILIES, runRecordLinkMigration, type DecisionMigrationPorts } from '../../src/infra/enterprise/decisionLinkMigrationService';
import { eraseActorEverywhere } from '../../src/infra/enterprise/remediationActorErasure';
import { actCtx, recordActorVerdict, verifyBoundRecordActor } from '../../src/domain/enterprise/attributionMigration';
import { buildLink } from '../../src/domain/enterprise/attributionBinding';
import { recordKey } from '../../src/domain/enterprise/storageKeys';
import { validateGovernanceRecord, type GovernanceRecord, type RecordKind } from '../../src/domain/enterprise/governanceRecord';
import { PAYLOAD_VALIDATORS } from '../../src/domain/enterprise/decisions/payloads';
import { attributionRig } from '../support/attributionRig.mts';

const nonce = (n: number) => n.toString(16).padStart(32, '0');
const FAMILIES: Array<{ kind: RecordKind; make: (h: Harness) => Promise<GovernanceRecord> }> = [];
FAMILIES.push({ kind: 'APPROVAL', make: async (h) => { const d = await h.decide({}, ctx(ACTOR_A)); const a = await h.approve(d); expect(a.status, JSON.stringify(a).slice(0, 200)).toBe('APPLIED'); return a.primary!; } });
// FAMILY-EXCEPTION
FAMILIES.push({ kind: 'EXCEPTION', make: async (h) => { const d = await h.decide({}, ctx(ACTOR_A)); const a = await h.approve(d); const g = await h.grant(d, a); expect(g.status, JSON.stringify(g).slice(0, 200)).toBe('APPLIED'); return g.primary!; } });
FAMILIES.push({ kind: 'VERIFICATION', make: async (h) => {
  await h.decide({ outcome: 'REMEDIATION_PLANNED', proposedExpiresAtUtc: null }); h.clock.t += 1000; await h.plan(); h.clock.t += 1000; await h.plan({ status: 'PENDING_VERIFICATION' }); h.clock.t += 1000;
  const r = await h.verify(resolvedObs()); expect(r.status, JSON.stringify(r).slice(0, 200)).toBe('APPLIED'); return r.primary!; } });

for (const F of FAMILIES.filter((f) => MIGRATABLE_FAMILIES.includes(f.kind))) describe(`${F.kind} family`, () => {
  async function world() {
    const h = harness(); const ar = attributionRig(); const kv = ar.kv; const links = createActorLinkStore(kv);
    const rec = await F.make(h); expect(rec.kind).toBe(F.kind); const who = rec.actor.ref as string;
    expect(await links.put(buildActorLink(rec.recordId, rec.actor, nonce(1))!)).toBe('CREATED');
    const load = async () => { const c = await h.store.get(recordKey(F.kind, rec.recordId)); const v = validateGovernanceRecord(JSON.parse(c!.value), { payloadValidators: PAYLOAD_VALIDATORS }); if (!v.ok) throw new Error('bad'); return v.value; };
    const ports = (o: Partial<DecisionMigrationPorts> = {}): DecisionMigrationPorts => ({ store: h.store, kv, links, slots: ar.links, keys: ar.keys, scopeDigest: ar.scopeDigest, allowed: async () => true, ...o });
    const verdict = async () => { const r = await load(); const b = await ar.links.get(rec.recordId, 'act'); const key = r.actor.ref ? await ar.keys.get(r.actor.ref) : null; return recordActorVerdict(actCtx(ar.scopeDigest, rec.recordId), r, b === 'UNREADABLE' ? { malformed: true } : b, (await links.get(rec.recordId)) !== null, key); };
    const eraseDeps = () => ({ store: h.store, kv: { async list(p: string, c: string | null, n: number) { const ks = [...h.store.keys(), ...kv.m.keys()].filter((k) => k.startsWith(p)).sort(); const f = c ? Number(c) : 0; return { keys: ks.slice(f, f + n), nextCursor: f + n < ks.length ? String(f + n) : null }; }, get: kv.get.bind(kv), set: kv.set.bind(kv) }, links, nowMs: Date.parse('2026-12-07T00:00:00Z') });
    return { h, ar, kv, links, rec, who, load, ports, verdict, eraseDeps };
  }
  const run = (w: Awaited<ReturnType<typeof world>>, o: Partial<DecisionMigrationPorts> = {}) => runRecordLinkMigration(w.ports(o), F.kind);
  it('v1-only reads UNVERIFIED (identity withheld); migration converts it, keeps the hash, disposes v1, is idempotent', async () => {
    const w = await world(); const hash = (await w.load()).contentHash;
    expect(await w.verdict()).toMatchObject({ state: 'ATTRIBUTION_UNVERIFIED', actorRef: null, reason: 'LEGACY_LINK_NOT_MIGRATED' });
    expect(await run(w)).toMatchObject({ status: 'COMPLETE', migrated: 1, nextAction: null });
    expect(await w.verdict()).toMatchObject({ state: 'ATTRIBUTED', actorRef: w.who }); expect(await w.links.get(w.rec.recordId)).toBeNull(); expect((await w.load()).contentHash).toBe(hash);
    expect(await run(w)).toMatchObject({ status: 'COMPLETE', migrated: 0 });
  });
  it('is scoped to its family: other families and remediation links are not touched; erasure job defers', async () => {
    const w = await world(); await w.links.put({ recordId: 'dec_' + 'b'.repeat(32), actorRef: w.who, nonce: nonce(7) });
    await run(w); expect(await w.links.get('dec_' + 'b'.repeat(32))).not.toBeNull();
    const w2 = await world(); expect(await run(w2, { allowed: async () => false })).toMatchObject({ status: 'MIGRATION_PENDING', blocked: 'ERASURE_OPEN', migrated: 0 });
  });
  for (const step of ['BOUND_WRITTEN', 'BOUND_SEALED', 'V1_DISPOSED'] as const) it(`crash after ${step} converges on re-run`, async () => {
    const w = await world(); await expect(run(w, { afterStep: (s) => { if (s === step) throw new Error('TEST_KILL_' + step); } })).rejects.toThrow('TEST_KILL');
    expect(await run(w)).toMatchObject({ status: 'COMPLETE' }); expect((await w.verdict()).state).toBe('ATTRIBUTED');
  });
  it('hostile: a v1 link naming another person is never bound; a forged bound cell is never overwritten or trusted; replay on another record hash / envelope swap refused', async () => {
    const w = await world(); await w.links.erase(w.rec.recordId); await w.links.put(buildActorLink(w.rec.recordId, w.who === ACTOR_A.ref ? ACTOR_B : ACTOR_A, 'e'.repeat(32))!);
    const rep = await run(w); expect(rep).toMatchObject({ status: 'MIGRATION_PENDING', nextAction: 'RESOLVE_SKIPPED_LINKS' }); expect(rep.skipped).toMatchObject({ ACTOR_MISMATCH: 1 }); expect(await w.ar.links.get(w.rec.recordId, 'act')).toBeNull();
    const f = await world(); const key = await f.ar.keys.getOrCreate(f.who);
    await f.ar.links.put({ ...buildLink(key, actCtx(f.ar.scopeDigest, f.rec.recordId), f.who).link, nonce: nonce(1), mac: 'f'.repeat(64) } as never);
    expect((await run(f)).skipped).toMatchObject({ BOUND_LINK_INVALID: 1 }); expect((await f.verdict()).state).not.toBe('ATTRIBUTED');
    const g = await world(); await run(g); const r = await g.load(); const st = await g.ar.links.get(r.recordId, 'act'); const k = (await g.ar.keys.get(g.who))!;
    expect(verifyBoundRecordActor(actCtx(g.ar.scopeDigest, r.recordId), 'a'.repeat(64), st, k).state).toBe('ATTRIBUTION_UNVERIFIED');
    expect(recordActorVerdict(actCtx(g.ar.scopeDigest, r.recordId), { contentHash: r.contentHash, actor: { kind: 'PSEUDONYM', ref: g.who === ACTOR_C.ref ? ACTOR_A.ref : ACTOR_C.ref } }, st, false, k).state).toBe('ATTRIBUTION_MISMATCH');
  });
  it('erasure: after migration the slot is tombstoned and never re-linked (even with a re-created v1 link); during migration erasure wins; no pseudonym remains', async () => {
    const w = await world(); await run(w); await eraseActorEverywhere(w.eraseDeps() as never, { actorRef: w.who });
    expect((await w.verdict()).state).toBe('ATTRIBUTION_ERASED'); await w.links.put(buildActorLink(w.rec.recordId, w.rec.actor, nonce(1))!).catch(() => undefined);
    await run(w); expect((await w.verdict()).state).toBe('ATTRIBUTION_ERASED'); expect(await w.links.get(w.rec.recordId)).toBeNull();
    const d = await world(); let fired = false;
    await run(d, { afterStep: async (s) => { if (s === 'BOUND_WRITTEN' && !fired) { fired = true; await eraseActorEverywhere(d.eraseDeps() as never, { actorRef: d.who }); } } });
    expect((await d.verdict()).state).not.toBe('ATTRIBUTED'); expect(JSON.stringify([...d.kv.m.entries()])).not.toContain(d.who); expect(await d.links.get(d.rec.recordId)).toBeNull();
  });
});
void ITEM_1;
