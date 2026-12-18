/** R77 ATTR: the last two link families (POLICY_EVAL policy-upgrade decisions, verification-policy change links `vpc_`): bounded, resumable, idempotent, default-OFF migration; sealing is present-day protection, never historical proof;
 *  an erased identity is never re-linked or re-sealed (erase-then-migrate, resume-after-erase, duplicate run, interrupted run, budget exhaustion). Synthetic data only. */
import { describe, it, expect } from 'vitest';
import { harness, ACTOR_A, ACTOR_B } from '../__mocks__/decisions-fixtures';
import { buildActorLink } from '../../src/domain/enterprise/actorLink';
import { createActorLinkStore } from '../../src/infra/enterprise/actorLinkStore';
import { runPolicyChangeLinkMigration, runRecordLinkMigration, MIGRATABLE_FAMILIES, type DecisionMigrationPorts, type PolicyChangeMigrationPorts } from '../../src/infra/enterprise/decisionLinkMigrationService';
import { eraseActorEverywhere } from '../../src/infra/enterprise/remediationActorErasure';
import { createGovernanceRecord, validateGovernanceRecord, deriveIdempotencyKey, deriveRecordId } from '../../src/domain/enterprise/governanceRecord';
import { recordKey, KEY_FAMILIES } from '../../src/domain/enterprise/storageKeys';
import { ACT_SLOT, SEALING_BASIS, SEALING_STATEMENT, actCtx, verifyBoundRecordActor } from '../../src/domain/enterprise/attributionMigration';
import { buildLink } from '../../src/domain/enterprise/attributionBinding';
import { changeAttributionOf, changeAttributionSealingOf, changeRecordId, proposeVerificationPolicy, resolveVerificationPolicy } from '../../src/infra/enterprise/customerVerificationPolicy';
import { PRODUCT_DEFAULT_POLICY } from '../../src/domain/enterprise/verificationPolicy';
import { privacyMaintenanceStep } from '../../src/infra/enterprise/privacyMaintenanceStep';
import { attributionRig } from '../support/attributionRig.mts';

const nonce = (n: number) => n.toString(16).padStart(32, '0');
const T = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString();
const strictMedium = { ...PRODUCT_DEFAULT_POLICY, humanRequiredPriorities: ['CRITICAL', 'HIGH', 'MEDIUM'], independentPriorities: ['CRITICAL', 'HIGH', 'MEDIUM'] };
const strictLow = { ...PRODUCT_DEFAULT_POLICY, humanRequiredPriorities: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'], independentPriorities: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] };

function eraseDeps(h: ReturnType<typeof harness>, kv: any, links: any) {
  return { store: h.store, kv: { async list(p: string, c: string | null, n: number) { const ks = [...h.store.keys(), ...kv.m.keys()].filter((k: string) => k.startsWith(p)).sort(); const f = c ? Number(c) : 0; return { keys: ks.slice(f, f + n), nextCursor: f + n < ks.length ? String(f + n) : null }; }, get: kv.get.bind(kv), set: kv.set.bind(kv) }, links, nowMs: Date.parse('2026-12-07T00:00:00Z') };
}

describe('sealing wording: present-day protection, never historical proof', () => {
  it('the basis constants never claim authenticity of the original link; every pass report carries the basis', async () => {
    expect(SEALING_BASIS).toBe('PRESENT_DAY_SEALING_NOT_HISTORICAL_PROOF');
    const ar = attributionRig(); const h = harness();
    const rep = await runRecordLinkMigration({ store: h.store, kv: ar.kv, links: createActorLinkStore(ar.kv), slots: ar.links, keys: ar.keys, scopeDigest: ar.scopeDigest, allowed: async () => true }, 'POLICY_EVAL');
    expect(rep.sealing).toBe(SEALING_BASIS);
  });
});

describe('POLICY_EVAL family (policy-upgrade decision records, KvStore resident)', () => {
  async function world() {
    const h = harness(); const ar = attributionRig(); const kv = ar.kv; const links = createActorLinkStore(kv);
    const mk = (i: number, actor: any) => { const ik = deriveIdempotencyKey('POLICY_EVAL', ['attr-test', String(i)]); const r = createGovernanceRecord({ kind: 'POLICY_EVAL', idempotencyKey: ik, createdAtUtc: T(i), actor, payload: { event: 'POLICY_UPGRADE_DECISION', n: i } as never }); if (!r.ok) throw new Error(JSON.stringify(r.errors)); return r.value; };
    const recs = [mk(1, ACTOR_A), mk(2, ACTOR_A), mk(3, ACTOR_B)];
    for (const [i, r] of recs.entries()) { await kv.set(recordKey('POLICY_EVAL', r.recordId), r, { failIfExists: true }); await links.put(buildActorLink(r.recordId, r.actor, nonce(i + 1))!); }
    const ports = (o: Partial<DecisionMigrationPorts> = {}): DecisionMigrationPorts => ({ store: h.store, kv, links, slots: ar.links, keys: ar.keys, scopeDigest: ar.scopeDigest, allowed: async () => true, ...o });
    const run = (o: Partial<DecisionMigrationPorts> = {}) => runRecordLinkMigration(ports(o), 'POLICY_EVAL');
    const verdict = async (r: typeof recs[0]) => { const b = await ar.links.get(r.recordId, ACT_SLOT); const key = r.actor.kind === 'PSEUDONYM' ? await ar.keys.get(r.actor.ref as string) : null; return verifyBoundRecordActor(actCtx(ar.scopeDigest, r.recordId), r.contentHash, b === 'UNREADABLE' ? null : b, key).state; };
    return { h, ar, kv, links, recs, run, verdict, ports };
  }
  it('POLICY_EVAL is a registered family; migration seals every v1 link, keeps the record hash, disposes v1, is idempotent (duplicate run)', async () => {
    expect(MIGRATABLE_FAMILIES).toContain('POLICY_EVAL');
    const w = await world();
    expect(await w.run()).toMatchObject({ status: 'COMPLETE', migrated: 3, nextAction: null, sealing: SEALING_BASIS });
    for (const r of w.recs) { expect(await w.verdict(r)).toBe('ATTRIBUTED'); expect(await w.links.get(r.recordId)).toBeNull(); }
    expect(await w.run()).toMatchObject({ status: 'COMPLETE', migrated: 0 }); expect(await w.run()).toMatchObject({ status: 'COMPLETE', migrated: 0 });
  });
  it('budget exhaustion: maxLinks 1 reports MIGRATION_PENDING (never success), resumes from the cursor, converges', async () => {
    const w = await world(); const first = await w.run({ maxLinks: 1 }); expect(first.status).toBe('MIGRATION_PENDING'); expect(first.nextAction).toBe('RESUME_MIGRATION'); expect(first.migrated).toBeLessThan(3);
    let last = first; for (let i = 0; i < 8 && last.status !== 'COMPLETE'; i++) last = await w.run({ maxLinks: 1 });
    expect(last.status).toBe('COMPLETE'); for (const r of w.recs) expect(await w.verdict(r)).toBe('ATTRIBUTED');
  });
  for (const step of ['BOUND_WRITTEN', 'BOUND_SEALED', 'V1_DISPOSED'] as const) it(`interrupted run (kill after ${step}) converges on re-run`, async () => {
    const w = await world(); await expect(w.run({ afterStep: (s) => { if (s === step) throw new Error('TEST_KILL_' + step); } })).rejects.toThrow('TEST_KILL');
    expect(await w.run()).toMatchObject({ status: 'COMPLETE' }); for (const r of w.recs) expect(await w.verdict(r)).toBe('ATTRIBUTED');
  });
  it('erase-then-migrate: the person is unattributed (KvStore record rewritten, hash unchanged), the tombstone stands, a re-created v1 link is disposed and never re-sealed', async () => {
    const w = await world(); const target = w.recs[0]; const hash = target.contentHash;
    await w.run(); const rep = await eraseActorEverywhere(eraseDeps(w.h, w.kv, w.links) as never, { actorRef: ACTOR_A.ref as string });
    expect(rep.recordsUnattributed).toBeGreaterThanOrEqual(2);
    const cell = await w.kv.get(recordKey('POLICY_EVAL', target.recordId)); const parsed = validateGovernanceRecord(typeof cell === 'string' ? JSON.parse(cell) : cell);
    expect(parsed.ok && parsed.value.actor.kind).not.toBe('PSEUDONYM'); expect(parsed.ok && parsed.value.contentHash).toBe(hash);
    await w.links.put(buildActorLink(target.recordId, ACTOR_A, nonce(1))!).catch(() => undefined);   // hostile: v1 link re-created after erasure
    await w.run(); expect(await w.ar.links.get(target.recordId, ACT_SLOT)).toMatchObject({ erased: true }); expect(await w.links.get(target.recordId)).toBeNull();
    expect(JSON.stringify([...w.kv.m.entries()])).not.toContain(ACTOR_A.ref as string);
  });
  it('erase BEFORE any migration (legacy v1 only): the record is unattributed, the v1 link removed; a later migration finds nothing to seal and never resurrects', async () => {
    const w = await world(); await eraseActorEverywhere(eraseDeps(w.h, w.kv, w.links) as never, { actorRef: ACTOR_A.ref as string });
    const rep = await w.run(); expect(rep.migrated).toBe(1);   // only the other person's link
    for (const r of w.recs.slice(0, 2)) expect(await w.ar.links.get(r.recordId, ACT_SLOT)).not.toMatchObject({ actorRef: ACTOR_A.ref });
    expect(JSON.stringify([...w.kv.m.entries()])).not.toContain(ACTOR_A.ref as string);
  });
  it('migrate-resume-after-erase: erasure between the bound write and the seal wins; resuming never seals or re-links', async () => {
    const w = await world(); let fired = false;
    await w.run({ afterStep: async (s) => { if (s === 'BOUND_WRITTEN' && !fired) { fired = true; await eraseActorEverywhere(eraseDeps(w.h, w.kv, w.links) as never, { actorRef: ACTOR_A.ref as string }); } } });
    await w.run(); await w.run();
    expect(JSON.stringify([...w.kv.m.entries()])).not.toContain(ACTOR_A.ref as string); expect(await w.links.get(w.recs[0].recordId)).toBeNull();
    expect(await w.verdict(w.recs[2])).toBe('ATTRIBUTED');   // the other person is unaffected
  });
  it('an open erasure job defers the whole pass (nothing read as migrated)', async () => {
    const w = await world(); expect(await w.run({ allowed: async () => false })).toMatchObject({ status: 'MIGRATION_PENDING', blocked: 'ERASURE_OPEN', migrated: 0 });
    for (const r of w.recs) expect(await w.links.get(r.recordId)).not.toBeNull();
  });
});

describe('verification-policy change links (`vpc_`)', () => {
  async function world(n = 2) {
    const h = harness(); const ar = attributionRig(); const kv = ar.kv; const links = createActorLinkStore(kv);
    const ps = [strictMedium, strictLow]; const ids: string[] = []; const hashes: string[] = [];
    for (let i = 0; i < n; i++) { const r = await proposeVerificationPolicy(kv, { params: ps[i], expectedVersion: i, actor: (i === 0 ? ACTOR_A : ACTOR_B) as never, nowIso: T(i + 1), linkNonce: nonce(i + 1) }); if (r.status !== 'APPLIED') throw new Error(JSON.stringify(r)); ids.push(changeRecordId(r.contentHash)); hashes.push(r.contentHash); }
    const ports = (o: Partial<PolicyChangeMigrationPorts> = {}): PolicyChangeMigrationPorts => ({ kv, links, slots: ar.links, keys: ar.keys, scopeDigest: ar.scopeDigest, allowed: async () => true, ...o });
    const run = (o: Partial<PolicyChangeMigrationPorts> = {}) => runPolicyChangeLinkMigration(ports(o));
    const verdict = async (i: number) => { const b = await ar.links.get(ids[i], ACT_SLOT); const who = (i === 0 ? ACTOR_A : ACTOR_B).ref as string; return verifyBoundRecordActor(actCtx(ar.scopeDigest, ids[i]), hashes[i], b === 'UNREADABLE' ? null : b, await ar.keys.get(who)).state; };
    return { h, ar, kv, links, ids, hashes, run, verdict };
  }
  it('migrates every change link: sealed to the policy version hash, v1 disposed, idempotent on a duplicate run; the report carries the sealing basis', async () => {
    const w = await world(); expect(await w.run()).toMatchObject({ status: 'COMPLETE', migrated: 2, sealing: SEALING_BASIS });
    expect(await w.verdict(0)).toBe('ATTRIBUTED'); expect(await w.verdict(1)).toBe('ATTRIBUTED'); for (const id of w.ids) expect(await w.links.get(id)).toBeNull();
    expect(await w.run()).toMatchObject({ status: 'COMPLETE', migrated: 0 });
  });
  it('reader discloses the protection honestly: LEGACY_UNSEALED before, SEALED_AT_MIGRATION after (presence only, identity never returned); an erased link is ERASED', async () => {
    const w = await world(2); const e = await resolveVerificationPolicy(w.kv);
    expect(await changeAttributionSealingOf(w.kv, e)).toBe('LEGACY_UNSEALED'); expect(await changeAttributionOf(w.kv, e)).toBe('RECORDED');
    await w.run(); expect(await changeAttributionSealingOf(w.kv, e)).toBe('SEALED_AT_MIGRATION'); expect(await changeAttributionOf(w.kv, e)).toBe('RECORDED');
    await eraseActorEverywhere(eraseDeps(w.h, w.kv, w.links) as never, { actorRef: ACTOR_B.ref as string });
    expect(await changeAttributionSealingOf(w.kv, e)).toBe('ERASED'); expect(await changeAttributionOf(w.kv, e)).toBe('ERASED_OR_MISSING');
  });
  it('budget exhaustion is pending (never success) and resumes to completion', async () => {
    const w = await world(2); const a = await w.run({ maxLinks: 1 }); expect(a.status).toBe('MIGRATION_PENDING'); let last = a; for (let i = 0; i < 6 && last.status !== 'COMPLETE'; i++) last = await w.run({ maxLinks: 1 });
    expect(last.status).toBe('COMPLETE'); expect(await w.verdict(0)).toBe('ATTRIBUTED'); expect(await w.verdict(1)).toBe('ATTRIBUTED');
  });
  for (const step of ['BOUND_WRITTEN', 'BOUND_SEALED', 'V1_DISPOSED'] as const) it(`interrupted run (kill after ${step}) converges`, async () => {
    const w = await world(1); await expect(w.run({ afterStep: (s) => { if (s === step) throw new Error('TEST_KILL_' + step); } })).rejects.toThrow('TEST_KILL');
    expect(await w.run()).toMatchObject({ status: 'COMPLETE' }); expect(await w.verdict(0)).toBe('ATTRIBUTED');
  });
  it('erase-then-migrate: erasure removes the v1 link and tombstones the slot; a re-created v1 link is disposed, never re-linked or re-sealed', async () => {
    const w = await world(1); await eraseActorEverywhere(eraseDeps(w.h, w.kv, w.links) as never, { actorRef: ACTOR_A.ref as string });
    expect(await w.links.get(w.ids[0])).toBeNull(); expect(await w.ar.links.get(w.ids[0], ACT_SLOT)).toMatchObject({ erased: true });
    await w.links.put(buildActorLink(w.ids[0], ACTOR_A, nonce(1))!);   // hostile re-creation
    expect(await w.run()).toMatchObject({ status: 'COMPLETE', migrated: 0 }); expect(await w.links.get(w.ids[0])).toBeNull(); expect(await w.ar.links.get(w.ids[0], ACT_SLOT)).toMatchObject({ erased: true });
    expect(JSON.stringify([...w.kv.m.entries()])).not.toContain(ACTOR_A.ref as string);
  });
  it('erasure of a MIGRATED change link tombstones it and destroys nothing else (other person unaffected)', async () => {
    const w = await world(2); await w.run(); await eraseActorEverywhere(eraseDeps(w.h, w.kv, w.links) as never, { actorRef: ACTOR_A.ref as string });
    expect(await w.ar.links.get(w.ids[0], ACT_SLOT)).toMatchObject({ erased: true }); expect(await w.verdict(1)).toBe('ATTRIBUTED'); expect(JSON.stringify([...w.kv.m.entries()])).not.toContain(ACTOR_A.ref as string);
  });
  it('migrate-resume-after-erase: erasure between the bound write and the seal wins; resuming never seals', async () => {
    const w = await world(1); let fired = false;
    await w.run({ afterStep: async (s) => { if (s === 'BOUND_WRITTEN' && !fired) { fired = true; await eraseActorEverywhere(eraseDeps(w.h, w.kv, w.links) as never, { actorRef: ACTOR_A.ref as string }); } } });
    await w.run(); expect(await w.ar.links.get(w.ids[0], ACT_SLOT)).toMatchObject({ erased: true }); expect(await w.links.get(w.ids[0])).toBeNull(); expect(JSON.stringify([...w.kv.m.entries()])).not.toContain(ACTOR_A.ref as string);
  });
  it('hostile: an orphan link (no stored version) is skipped, never bound; a link for another id is skipped; a forged bound cell is never overwritten or trusted; an open erasure job defers', async () => {
    const w = await world(1); const orphan = 'vpc_' + 'c'.repeat(32); await w.links.put(buildActorLink(orphan, ACTOR_B, nonce(9))!);
    const rep = await w.run(); expect(rep).toMatchObject({ status: 'MIGRATION_PENDING', nextAction: 'RESOLVE_SKIPPED_LINKS' }); expect(rep.skipped).toMatchObject({ VERSION_ABSENT: 1 }); expect(await w.ar.links.get(orphan, ACT_SLOT)).toBeNull(); expect(await w.links.get(orphan)).not.toBeNull();
    const f = await world(1); const key = await f.ar.keys.getOrCreate(ACTOR_A.ref as string);
    await f.ar.links.put({ ...buildLink(key, actCtx(f.ar.scopeDigest, f.ids[0]), ACTOR_A.ref as string).link, nonce: nonce(1), mac: 'f'.repeat(64) } as never);
    expect((await f.run()).skipped).toMatchObject({ BOUND_LINK_INVALID: 1 }); expect(await f.verdict(0)).not.toBe('ATTRIBUTED');
    const g = await world(1); expect(await g.run({ allowed: async () => false })).toMatchObject({ status: 'MIGRATION_PENDING', blocked: 'ERASURE_OPEN', migrated: 0 }); expect(await g.links.get(g.ids[0])).not.toBeNull();
  });
  it('replay on another version hash is refused (the seal binds the version content hash)', async () => {
    const w = await world(2); await w.run(); const b = await w.ar.links.get(w.ids[0], ACT_SLOT); const key = (await w.ar.keys.get(ACTOR_A.ref as string))!;
    expect(verifyBoundRecordActor(actCtx(w.ar.scopeDigest, w.ids[0]), w.hashes[1], b as never, key).state).toBe('ATTRIBUTION_UNVERIFIED');
  });
});

describe('maintenance step: default OFF; ON runs the new families under the same flag, budget and reporting', () => {
  it('OFF writes and reads nothing for either family; ON migrates and reports POLICY_CHANGE; pending is never success', async () => {
    const h = harness(); const ar = attributionRig(); const kv = ar.kv; const links = createActorLinkStore(kv);
    const r = await proposeVerificationPolicy(kv, { params: strictMedium, expectedVersion: 0, actor: ACTOR_A as never, nowIso: T(1), linkNonce: nonce(1) }); expect(r.status).toBe('APPLIED');
    const erasure = { store: h.store, kv, links, clock: { nowMs: () => 1 }, random: (n: number) => new Uint8Array(n), bindingKeys: ar.keys, scopeDigest: ar.scopeDigest } as never;
    const before = JSON.stringify([...kv.m.entries()]);
    expect(await privacyMaintenanceStep({ erasure })).toBeNull(); expect(await privacyMaintenanceStep({ erasure, recordMigration: { enabled: false } })).toBeNull(); expect(JSON.stringify([...kv.m.entries()])).toBe(before);
    const first = await privacyMaintenanceStep({ erasure, recordMigration: { enabled: true, maxLinks: 20 } }); expect(first).toContain('recordLinkMigration.POLICY_CHANGE=COMPLETE migrated=1');
    expect(await links.get(changeRecordId((r as { contentHash: string }).contentHash))).toBeNull();
  });
  it('the flag is not enabled in any manifest or scheduled default', async () => {
    const { readFileSync, readdirSync } = await import('node:fs'); const root = new URL('../../', import.meta.url).pathname;
    for (const f of readdirSync(root).filter((x) => /^manifest.*\.ya?ml$/.test(x))) expect(readFileSync(root + f, 'utf8')).not.toContain('ENTERPRISE_ATTRIBUTION_MIGRATION');
    expect(KEY_FAMILIES.ACTOR_LINK.prefix.length).toBeGreaterThan(0);
  });
});
void deriveRecordId;
