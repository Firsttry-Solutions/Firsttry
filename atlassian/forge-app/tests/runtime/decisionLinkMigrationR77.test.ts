/** R77 C3: v1 -> bound migration of the DECISION actor-link family. Synthetic actors only. Functional, regression (v1 dual read), security/hostile (substitution, forgery, replay, cross-record), crash recovery, erasure + resurrection. */
import { describe, it, expect } from 'vitest';
import { harness, ACTOR_A, ACTOR_B, ctx } from '../__mocks__/decisions-fixtures';
import { buildActorLink } from '../../src/domain/enterprise/actorLink';
import { createActorLinkStore } from '../../src/infra/enterprise/actorLinkStore';
import { runDecisionLinkMigration, type DecisionMigrationPorts } from '../../src/infra/enterprise/decisionLinkMigrationService';
import { eraseActorEverywhere } from '../../src/infra/enterprise/remediationActorErasure';
import { actCtx, recordActorVerdict, verifyBoundRecordActor } from '../../src/domain/enterprise/attributionMigration';
import { buildLink, macOf, sealLink } from '../../src/domain/enterprise/attributionBinding';
import { recordKey } from '../../src/domain/enterprise/storageKeys';
import { validateGovernanceRecord } from '../../src/domain/enterprise/governanceRecord';
import { PAYLOAD_VALIDATORS } from '../../src/domain/enterprise/decisions/payloads';
import { attributionRig } from '../support/attributionRig.mts';

const A = ACTOR_A.ref as string, B = ACTOR_B.ref as string;
const nonce = (n: number) => n.toString(16).padStart(32, '0');

async function world() {
  const h = harness(); const ar = attributionRig(); const kv = ar.kv; const links = createActorLinkStore(kv);
  const d1 = await h.decide({}, ctx(ACTOR_A)); const d2 = await h.decide({ outcome: 'ACCEPT_RISK', justification: 'Second documented business need until the migration finishes.' }, ctx(ACTOR_B));
  expect(d1.status, JSON.stringify(d1).slice(0, 200)).toBe('APPLIED'); expect(d2.status, JSON.stringify(d2).slice(0, 200)).toBe('APPLIED');
  const recs = [d1.primary!, d2.primary!];
  for (const [i, r] of recs.entries()) expect(await links.put(buildActorLink(r.recordId, r.actor, nonce(i + 1))!)).toBe('CREATED');   // the v1 link a pre-R77 write left
  const load = async (id: string) => { const c = await h.store.get(recordKey('DECISION', id)); const v = validateGovernanceRecord(JSON.parse(c!.value), { payloadValidators: PAYLOAD_VALIDATORS }); if (!v.ok) throw new Error('bad'); return v.value; };
  const ports = (o: Partial<DecisionMigrationPorts> = {}): DecisionMigrationPorts => ({ store: h.store, kv, links, slots: ar.links, keys: ar.keys, scopeDigest: ar.scopeDigest, allowed: async () => true, ...o });
  const verdict = async (id: string) => { const r = await load(id); const b = await ar.links.get(id, 'act'); const key = r.actor.ref ? await ar.keys.get(r.actor.ref) : null; return recordActorVerdict(actCtx(ar.scopeDigest, id), r, b === 'UNREADABLE' ? { malformed: true } : b, (await links.get(id)) !== null, key); };
  const eraseDeps = () => ({ store: h.store, kv: { async list(p: string, c: string | null, n: number) { const ks = [...h.store.keys(), ...kv.m.keys()].filter((k) => k.startsWith(p)).sort(); const f = c ? Number(c) : 0; return { keys: ks.slice(f, f + n), nextCursor: f + n < ks.length ? String(f + n) : null }; }, get: kv.get.bind(kv), set: kv.set.bind(kv) }, links, nowMs: Date.parse('2026-12-07T00:00:00Z') });
  return { h, ar, kv, links, recs, load, ports, verdict, eraseDeps };
}
const kill = (at: string) => (s: string) => { if (s === at) throw new Error('TEST_KILL_' + at); };

describe('dual read: a v1 link is never authority', () => {
  it('reads v1-only decisions as ATTRIBUTION_UNVERIFIED (identity withheld), ATTRIBUTED after migration', async () => {
    const w = await world();
    for (const r of w.recs) expect(await w.verdict(r.recordId)).toMatchObject({ state: 'ATTRIBUTION_UNVERIFIED', actorRef: null, reason: 'LEGACY_LINK_NOT_MIGRATED' });
    expect(await runDecisionLinkMigration(w.ports())).toMatchObject({ status: 'COMPLETE', migrated: 2, nextAction: null });
    for (const r of w.recs) expect((await w.verdict(r.recordId)).state).toBe('ATTRIBUTED');
  });
});

describe('migration: versioned, bounded, resumable, idempotent', () => {
  it('disposes v1 cells, keeps hashes untouched, is idempotent, and never touches other families or remediation links', async () => {
    const w = await world(); const before = await Promise.all(w.recs.map(async (r) => (await w.load(r.recordId)).contentHash));
    await w.links.put({ recordId: 'rem_' + 'a'.repeat(32), actorRef: A, nonce: nonce(9) });
    const rep = await runDecisionLinkMigration(w.ports()); expect(rep).toMatchObject({ status: 'COMPLETE', migrated: 2, passComplete: true, skipped: {} });
    expect([...w.kv.m.keys()].filter((k) => /actlink:dec_[0-9a-f]{32}$/.test(k))).toEqual([]);
    expect(await w.links.get('rem_' + 'a'.repeat(32))).not.toBeNull();
    expect(await Promise.all(w.recs.map(async (r) => (await w.load(r.recordId)).contentHash))).toEqual(before);
    expect(await runDecisionLinkMigration(w.ports())).toMatchObject({ status: 'COMPLETE', migrated: 0 });
  });
  it('MIGRATION_PENDING is never success: bounded passes resume from the cursor and complete', async () => {
    const w = await world(); const a = await runDecisionLinkMigration(w.ports({ maxLinks: 1 }));
    expect(a).toMatchObject({ status: 'MIGRATION_PENDING', nextAction: 'RESUME_MIGRATION', passComplete: false, migrated: 1 });
    let last = a; for (let i = 0; i < 4 && last.status !== 'COMPLETE'; i++) last = await runDecisionLinkMigration(w.ports({ maxLinks: 1 }));
    expect(last.status).toBe('COMPLETE'); for (const r of w.recs) expect((await w.verdict(r.recordId)).state).toBe('ATTRIBUTED');
  });
  it('an open erasure job defers the pass: nothing written', async () => {
    const w = await world(); expect(await runDecisionLinkMigration(w.ports({ allowed: async () => false }))).toMatchObject({ status: 'MIGRATION_PENDING', blocked: 'ERASURE_OPEN', migrated: 0 });
    expect([...w.kv.m.keys()].some((k) => k.includes('.act'))).toBe(false);
  });
  for (const step of ['BOUND_WRITTEN', 'BOUND_SEALED', 'V1_DISPOSED'] as const) {
    it(`a crash after ${step} leaves no unlinked record and a re-run converges`, async () => {
      const w = await world(); await expect(runDecisionLinkMigration(w.ports({ afterStep: kill(step) }))).rejects.toThrow('TEST_KILL');
      for (const r of w.recs.slice(0, 1)) expect(((await w.links.get(r.recordId)) !== null) || ((await w.ar.links.get(r.recordId, 'act')) !== null)).toBe(true);
      expect(await runDecisionLinkMigration(w.ports())).toMatchObject({ status: 'COMPLETE' });
      for (const r of w.recs) expect((await w.verdict(r.recordId)).state).toBe('ATTRIBUTED');
    });
  }
});

describe('hostile', () => {
  it('a v1 link that does not match its record (other person) is never bound; status stays MIGRATION_PENDING', async () => {
    const w = await world(); const [r0] = w.recs; await w.links.erase(r0.recordId);
    await w.links.put(buildActorLink(r0.recordId, r0.actor.ref === A ? ACTOR_B : ACTOR_A, 'e'.repeat(32))!);
    const rep = await runDecisionLinkMigration(w.ports()); expect(rep).toMatchObject({ status: 'MIGRATION_PENDING', nextAction: 'RESOLVE_SKIPPED_LINKS', migrated: 1 }); expect(Object.keys(rep.skipped)).toEqual(['ACTOR_MISMATCH']);
    expect(await w.ar.links.get(r0.recordId, 'act')).toBeNull();
  });
  it('a forged bound cell (wrong mac) is never overwritten and never read as ATTRIBUTED', async () => {
    const w = await world(); const [r0] = w.recs; const key = await w.ar.keys.getOrCreate(A);
    const forged = { ...buildLink(key, actCtx(w.ar.scopeDigest, r0.recordId), A).link, nonce: nonce(1), mac: 'f'.repeat(64) };
    await w.ar.links.put(forged as never);
    const rep = await runDecisionLinkMigration(w.ports()); expect(rep.status).toBe('MIGRATION_PENDING'); expect(rep.skipped).toMatchObject({ BOUND_LINK_INVALID: 1 });
    expect((await w.verdict(r0.recordId)).state).not.toBe('ATTRIBUTED'); expect(await w.ar.links.get(r0.recordId, 'act')).toMatchObject({ mac: 'f'.repeat(64) });
  });
  it('replay / cross-record / cross-installation / envelope-actor swap are refused', async () => {
    const w = await world(); await runDecisionLinkMigration(w.ports()); const [r0, r1] = await Promise.all(w.recs.map((r) => w.load(r.recordId)));
    const key = (await w.ar.keys.get(A))!; const stored = await w.ar.links.get(r0.recordId, 'act');
    expect(verifyBoundRecordActor(actCtx(w.ar.scopeDigest, r0.recordId), r1.contentHash, stored, key).state).toBe('ATTRIBUTION_UNVERIFIED');                 // other record hash
    expect(verifyBoundRecordActor(actCtx(w.ar.scopeDigest, r1.recordId), r0.contentHash, stored, key).state).toBe('ATTRIBUTION_UNVERIFIED');                 // other record id
    expect(verifyBoundRecordActor(actCtx('9'.repeat(64), r0.recordId), r0.contentHash, stored, key).state).not.toBe('ATTRIBUTED');                          // other installation
    expect(recordActorVerdict(actCtx(w.ar.scopeDigest, r0.recordId), { contentHash: r0.contentHash, actor: { kind: 'PSEUDONYM', ref: B } }, stored, false, key)).toMatchObject({ state: 'ATTRIBUTION_MISMATCH', actorRef: null });   // envelope re-pointed
    expect(verifyBoundRecordActor(actCtx(w.ar.scopeDigest, r0.recordId), r0.contentHash, stored, new Uint8Array(32).fill(1)).state).toBe('ATTRIBUTION_UNVERIFIED');   // wrong key
    void macOf; void sealLink;
  });
});

describe('erasure and resurrection', () => {
  it('a decision erased before migration gets a tombstone and no link; v1 disposed', async () => {
    const w = await world(); const [r0] = w.recs;
    await eraseActorEverywhere(w.eraseDeps() as never, { actorRef: A });
    // the erasure may already have removed the v1 link; re-create it as a stale copy to prove it is not resurrected
    await w.links.put(buildActorLink(r0.recordId, r0.actor, nonce(1))!).catch(() => undefined);
    await runDecisionLinkMigration(w.ports());
    expect(await w.links.get(r0.recordId)).toBeNull(); const s = await w.ar.links.get(r0.recordId, 'act'); expect(s === null || (s !== 'UNREADABLE' && 'erased' in s)).toBe(true);
    expect(JSON.stringify([...w.kv.m.entries()])).not.toContain(A);
  });
  it('erasure DURING the migration (after the bound cell is written) wins: tombstone, no seal, no identity left', async () => {
    const w = await world(); let fired = false; const mineId = w.recs.find((r) => r.actor.ref === A)!.recordId;
    await runDecisionLinkMigration(w.ports({ afterStep: async (s) => { if (s === 'BOUND_WRITTEN' && !fired && (await w.ar.links.get(mineId, 'act')) !== null) { fired = true; await eraseActorEverywhere(w.eraseDeps() as never, { actorRef: A }); } } }));
    const mine = w.recs.find((r) => r.actor.ref === A)!; const s = await w.ar.links.get(mine.recordId, 'act');
    expect(s !== null && s !== 'UNREADABLE' && 'erased' in s).toBe(true); expect((await w.verdict(mine.recordId)).state).toBe('ATTRIBUTION_ERASED');
    expect(await w.links.get(mine.recordId)).toBeNull(); expect(JSON.stringify([...w.kv.m.entries()])).not.toContain(A);
  });
  it('erasure after migration tombstones the bound link; a re-run never re-attributes (no resurrection) even with a re-created v1 link', async () => {
    const w = await world(); await runDecisionLinkMigration(w.ports()); await eraseActorEverywhere(w.eraseDeps() as never, { actorRef: A });
    const mine = w.recs.find((r) => r.actor.ref === A)!;
    expect((await w.verdict(mine.recordId)).state).toBe('ATTRIBUTION_ERASED');
    await w.links.put(buildActorLink(mine.recordId, mine.actor, nonce(1))!).catch(() => undefined);
    await runDecisionLinkMigration(w.ports());
    expect((await w.verdict(mine.recordId)).state).toBe('ATTRIBUTION_ERASED'); expect(await w.links.get(mine.recordId)).toBeNull();
    expect((await w.verdict(w.recs.find((r) => r.actor.ref === B)!.recordId)).state).toBe('ATTRIBUTED');   // others untouched
  });
  it('destroying the subject binding key makes the bound link UNVERIFIED (identity withheld)', async () => {
    const w = await world(); await runDecisionLinkMigration(w.ports()); await w.ar.keys.destroy(A);
    const mine = w.recs.find((r) => r.actor.ref === A)!; expect(await w.verdict(mine.recordId)).toMatchObject({ state: 'ATTRIBUTION_UNVERIFIED', actorRef: null, reason: 'BINDING_KEY_UNAVAILABLE' });
  });
});
