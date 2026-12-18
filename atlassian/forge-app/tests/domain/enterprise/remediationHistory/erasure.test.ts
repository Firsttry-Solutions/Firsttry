/** R76: complete identity erasure across the operational remediation ledger and formal records; no restoration; chains valid; unattributed-action classification. Synthetic actors only. */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { loadHistory, readHistory, reconcileHistory, verifyAttribution } from '../../../../src/domain/enterprise/remediationHistory';
import { ledgerKey, type LinkLedger } from '../../../../src/domain/enterprise/remediationDiscovery';
import { recordKey } from '../../../../src/domain/enterprise/storageKeys';
import { canonicalJson } from '../../../../src/domain/enterprise/canonical';
import { createGovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { PAYLOAD_VALIDATORS, verificationFingerprint } from '../../../../src/domain/enterprise/decisions/payloads';
import { buildActorLink } from '../../../../src/domain/enterprise/actorLink';
import { ACTION_CLASSES, ACTION_RISK, attributionRefusal, requiresIndividualAttribution } from '../../../../src/domain/enterprise/actionAttribution';
import { createActorLinkStore } from '../../../../src/infra/enterprise/actorLinkStore';
import { eraseActorEverywhere } from '../../../../src/infra/enterprise/remediationActorErasure';
import { reconcileHistoryStep } from '../../../../src/infra/enterprise/historyPumpStep';
import { ctx, ACTOR_A, ACTOR_B, T0, ITEM_1, ITEM_2, POLICY } from '../../../__mocks__/decisions-fixtures';
import { FaultStore, FINDING, rig, scopeId, scopeKeyOf } from '../../../support/remediationHistoryRig.mts';

const A = ACTOR_A.ref as string, B = ACTOR_B.ref as string;
const SUBJ = scopeId('res');
type Rig = ReturnType<typeof rig>;
const confirm = (r: Rig, item: string, issueId: string, key: string, who = ACTOR_A) => r.svc().confirmLink(r.who(who), { reviewItemId: item, issueId, idempotencyKey: key });
const reject = (r: Rig, item: string, key: string, who = ACTOR_A) => r.svc().rejectLink(r.who(who), { reviewItemId: item, idempotencyKey: key });
const store = (r: Rig) => r.store as InMemoryGovernanceStore | FaultStore;
const inner = (r: Rig) => (r.store instanceof FaultStore ? r.store.inner : (r.store as InMemoryGovernanceStore));
/** Lists every key of the fake store AND the link kv (production lists both through the one kv adapter). */
const lister = (r: Rig) => ({ async list(p: string, c: string | null, n: number) { const ks = [...inner(r).keys(), ...r.kv.map.keys()].filter(k => k.startsWith(p)).sort(); const f = c ? Number(c) : 0; return { keys: ks.slice(f, f + n), nextCursor: f + n < ks.length ? String(f + n) : null }; } });
const deps = (r: Rig) => ({ store: r.store, kv: lister(r), links: createActorLinkStore(r.kv), nowMs: T0 });
/** Everything stored anywhere (all governance cells and all kv cells), as text. */
const everything = async (r: Rig) => (await Promise.all(inner(r).keys().map(async k => (await inner(r).get(k))!.value))).join('\n') + '\n' + JSON.stringify([...r.kv.map.entries()]);

/** Seeds every location that carries an actor ref: shared cell, per-item seed cell, history events, links (incl. orphan), a formal VERIFICATION record, a legacy pending ledger. */
async function seeded(o: { fault?: FaultStore } = {}) {
  const r = rig({ ...(o.fault ? { store: o.fault } : {}), scopeOf: id => (id === ITEM_1 ? 'res' : 'res2') });
  expect((await confirm(r, ITEM_1, '11', 'confirm-key-0001', ACTOR_A)).status).toBe('OK');                       // shared cell (confirmedByRef=A), history event bound to A
  const seedLedger: LinkLedger = { v: 1, reviewItemId: ITEM_2, findingId: FINDING, projectId: '10001', observations: [], events: [], evidenceRef: { snapshotId: '100', contentHash: 'a'.repeat(64) }, links: [{ issueId: '12', source: 'HUMAN_CONFIRMED', confidenceAtLink: 'PROBABLE', linkedAtMs: T0, confirmedByRef: A, idempotencyKey: 'seed-key-0001', retired: false, retiredReason: null }] };
  await store(r).transact([{ key: ledgerKey(ITEM_2), expectVersion: null, value: canonicalJson(seedLedger) }]);   // per-item cell that would SEED the shared cell of ITEM_2's scope
  const legacy: LinkLedger = { ...seedLedger, reviewItemId: scopeId('legacy'), links: [{ ...seedLedger.links[0], issueId: '13', idempotencyKey: 'legacy-key-0001' }], evidenceRef: { snapshotId: '100', contentHash: 'a'.repeat(64) } };
  await store(r).transact([{ key: scopeKeyOf('legacy'), expectVersion: null, value: canonicalJson(legacy) }]);   // un-anchored (pending) human event
  const ver = createGovernanceRecord({ kind: 'VERIFICATION', idempotencyKey: 'ver-key-erase-1', createdAtUtc: '2026-12-06T10:00:00.000Z', actor: ACTOR_A, payload: { payloadVersion: 1, reviewItemId: ITEM_1, findingId: 'F', projectId: '1', candidateSnapshotId: 'snap-2', outcome: 'NOT_VERIFIABLE', reasonCodes: ['EVIDENCE_STALE'], lifecycleState: null, observedIn: { snapshotId: 'snap-1', contentHash: 'a'.repeat(64), collectedAtUtc: '2026-12-01T10:00:00.000Z' }, evidence: null, policyVersion: POLICY, priorVerification: null, remediation: null, requestFingerprint: verificationFingerprint({ reviewItemId: ITEM_1, candidateSnapshotId: 'snap-2' }), verificationMode: 'HUMAN_ATTESTED' } as never }, { payloadValidators: PAYLOAD_VALIDATORS });
  if (!ver.ok) throw new Error(ver.errors.join());
  await store(r).transact([{ key: recordKey('VERIFICATION', ver.value.recordId), expectVersion: null, value: JSON.stringify(ver.value) }]);
  await createActorLinkStore(r.kv).put(buildActorLink(ver.value.recordId, ACTOR_A, 'c'.repeat(32))!);
  await createActorLinkStore(r.kv).put(buildActorLink(`rem_${'9'.repeat(32)}`, ACTOR_A, 'd'.repeat(32))!);   // orphan link (interrupted bind: no record)
  return { r, ver: ver.value };
}

describe('erasure reaches every location', () => {
  it('after erasing A no cell of the store or the link kv contains A (ledger cells, seed cell, pending ledger, history, formal record, links); B is untouched; hashes and chains stay valid', async () => {
    const { r, ver } = await seeded();
    expect((await reject(r, ITEM_1, 'reject-key-0001', ACTOR_B)).status).toBe('OK');                            // B rejects: B's attributed event
    const before = await loadHistory(r.store, SUBJ); if (before.status !== 'OK') throw new Error();
    expect(await everything(r)).toContain(A); expect(await everything(r)).toContain(B);
    const rep = await eraseActorEverywhere(deps(r), { actorRef: A });
    expect(rep).toMatchObject({ ledgerCellsScrubbed: 3, ledgerResidual: 0, conflicts: 0, ledgerCellsUnreadable: 0 });
    expect(rep.recordsUnattributed).toBeGreaterThanOrEqual(2);
    const text = await everything(r);
    expect(text).not.toContain(A);                                                                                // scan of the ENTIRE fake store and kv
    expect(text).toContain(B); expect(JSON.stringify(rep.audit)).not.toMatch(/ap1_/);
    const after = await loadHistory(r.store, SUBJ); if (after.status !== 'OK') throw new Error(after.code);
    expect(after.history.records.map(x => x.contentHash)).toEqual(before.history.records.map(x => x.contentHash)); expect(after.history.head!.headHash).toBe(before.history.head!.headHash);
    const h = await readHistory(r.store, SUBJ, createActorLinkStore(r.kv)); if (h.status !== 'OK') throw new Error();
    expect(h.events.map(e => e.attribution).sort()).toEqual(['ATTRIBUTED', 'ATTRIBUTION_ERASED']);
    expect(JSON.parse((await r.store.get(recordKey('VERIFICATION', ver.recordId)))!.value).actor).toEqual({ kind: 'NONE', ref: null });
    const again = await eraseActorEverywhere(deps(r), { actorRef: A });                                           // replay: nothing left to do
    expect(again).toMatchObject({ ledgerCellsScrubbed: 0, recordsUnattributed: 0, linksRemoved: 0, ledgerResidual: 0 });
  });
  it('actorRef null erases every pseudonym; an invalid ref is refused', async () => {
    const { r } = await seeded(); await reject(r, ITEM_1, 'reject-key-0001', ACTOR_B);
    await eraseActorEverywhere(deps(r), { actorRef: null }); expect(await everything(r)).not.toMatch(/ap1_[0-9a-f]{16}/);
    await expect(eraseActorEverywhere(deps(r), { actorRef: 'alice@example.com' })).rejects.toThrow('ACTOR_REF_INVALID');
  });
});

describe('erased identity is never restored', () => {
  it('reconcile (standalone and the system pump) after erasure re-introduces nothing, including a pending event of a legacy ledger', async () => {
    const { r } = await seeded();
    await eraseActorEverywhere(deps(r), { actorRef: A });
    expect((await reconcileHistory(r.store, { subjectId: SUBJ, reviewItemId: ITEM_1, findingId: FINDING, projectId: '10001', observedIn: { snapshotId: '1', contentHash: 'a'.repeat(64) } }, await r.state(), T0, { attest: undefined })).status).toBe('UNCHANGED');
    const step = await reconcileHistoryStep({ kv: lister(r) as never, governance: r.store, clock: r.clock });   // anchors the legacy pending event: recorded without any actor
    expect(String(step)).toMatch(/anchored=\d+/);
    const legacy = await loadHistory(r.store, scopeId('legacy')); if (legacy.status !== 'OK') throw new Error(legacy.code);
    expect(legacy.history.records.length).toBeGreaterThan(0); expect(legacy.history.records.every(x => x.actor.kind !== 'PSEUDONYM')).toBe(true);
    expect(await everything(r)).not.toContain(A);
  });
  it('scope seeding: the shared cell seeded from the per-item cell AFTER erasure carries no erased ref, and a later save by another person does not bring it back', async () => {
    const { r } = await seeded();
    await eraseActorEverywhere(deps(r), { actorRef: A });
    expect((await reject(r, ITEM_2, 'reject-key-0002', ACTOR_B)).status).toBe('OK');                             // loads the seed, writes the NEW shared cell
    const shared: LinkLedger = JSON.parse((await r.store.get(scopeKeyOf('res2')))!.value);
    expect(shared.links.map(l => l.confirmedByRef)).toEqual([null]);
    expect((await everything(r)).includes(A)).toBe(false);
  });
  it('a stale writer holding a pre-erasure version cannot write the ref back (conditional write refuses it)', async () => {
    const { r } = await seeded();
    const key = scopeKeyOf('res'); const old = (await r.store.get(key))!;
    await eraseActorEverywhere(deps(r), { actorRef: A });
    expect((await r.store.transact([{ key, expectVersion: old.version, value: old.value }])).status).toBe('CONFLICT');
    expect(await everything(r)).not.toContain(A);
  });
});

describe('concurrency, interruption, isolation', () => {
  it('a concurrent write moving a ledger cell between the eraser\'s read and write makes it retry, not lose or restore anything', async () => {
    const { r } = await seeded(); const key = scopeKeyOf('res'); const real = inner(r).get.bind(inner(r)); let raced = 0;
    (inner(r) as any).get = async (k: string) => { const c = await real(k); if (k === key && raced++ === 0) await inner(r).transact([{ key, expectVersion: c!.version, value: c!.value }]); return c; };
    const rep = await eraseActorEverywhere(deps(r), { actorRef: A });
    expect(rep.conflicts).toBe(0); expect(rep.ledgerResidual).toBe(0); expect(await everything(r)).not.toContain(A);
  });
  it('killed after each write: a re-run completes the erasure and no ref remains', async () => {
    for (let n = 1; n <= 6; n++) {
      const f = new FaultStore(); const { r } = await seeded({ fault: f }); f.failAfter = n;
      await eraseActorEverywhere(deps(r), { actorRef: A }).catch(e => expect(String(e)).toMatch(/KILLED_AFTER_COMMIT/));
      f.failAfter = 0; await eraseActorEverywhere(deps(r), { actorRef: A });
      expect(await everything(r), `kill after write ${n}`).not.toContain(A);
      const h = await loadHistory(r.store, SUBJ); expect(h.status).toBe('OK');
    }
  });
  it('two installations are isolated: erasing in one leaves the same pseudonym in the other', async () => {
    const one = (await seeded()).r, two = (await seeded()).r;
    await eraseActorEverywhere(deps(one), { actorRef: A });
    expect(await everything(one)).not.toContain(A); expect(await everything(two)).toContain(A);
  });
});

describe('attribution still protected where bound; request actors ignored', () => {
  it('an actor swapped onto a retained (B) event is detected by the binding after A was erased; a forged actor in the request is ignored', async () => {
    const { r } = await seeded(); await reject(r, ITEM_1, 'reject-key-0001', ACTOR_B);
    await eraseActorEverywhere(deps(r), { actorRef: A });
    const links = createActorLinkStore(r.kv); const l = await loadHistory(r.store, SUBJ); if (l.status !== 'OK') throw new Error();
    const rec = l.history.records.find(x => x.actor.ref === B)!; expect(verifyAttribution(rec, await links.get(rec.recordId))).toBe('ATTRIBUTED');
    expect(verifyAttribution({ ...rec, actor: ACTOR_A } as never, await links.get(rec.recordId))).toBe('ATTRIBUTION_MISMATCH');
    const r2 = rig(); const out = await r2.svc().confirmLink(r2.who(ACTOR_B), { reviewItemId: ITEM_1, issueId: '11', idempotencyKey: 'confirm-key-0009', actor: ACTOR_A, confirmedByRef: A } as never);
    expect(out.status).toBe('OK'); expect((await r2.state()).links[0].confirmedByRef).toBe(B); expect(await everything(r2)).not.toContain(A);
  });
});

describe('unattributed actions (identity persistence OFF)', () => {
  it('classification table: low-risk actions proceed, every material class is refused, an unknown class fails closed; persistence ON allows all (authorisation is separate)', () => {
    const low = ['READ', 'NAVIGATE', 'EVIDENCE_COLLECTION', 'EXPORT_PERMITTED', 'SUGGESTION_NON_BINDING'], material = ['CONFIRM_LINK', 'REJECT_LINK', 'APPROVAL', 'ACCEPTED_RISK_DECISION', 'EXCEPTION_GRANT', 'INDEPENDENT_ATTESTATION', 'POLICY_CHANGE'];
    expect([...ACTION_CLASSES].sort()).toEqual([...low, ...material].sort());
    for (const a of low) { expect(ACTION_RISK[a as keyof typeof ACTION_RISK]).toBe('LOW_RISK'); expect(requiresIndividualAttribution(a as never)).toBe(false); expect(attributionRefusal(a as never, false)).toBeNull(); expect(attributionRefusal(a as never, true)).toBeNull(); }
    for (const a of material) { expect(requiresIndividualAttribution(a as never)).toBe(true); expect(attributionRefusal(a as never, false)).toBe('IDENTITY_PERSISTENCE_NOT_APPROVED'); expect(attributionRefusal(a as never, true)).toBeNull(); }
    expect(attributionRefusal('NOT_A_CLASS' as never, true)).toBe('IDENTITY_PERSISTENCE_NOT_APPROVED');
  });
  it('OFF: confirm and reject are refused with the bounded code and write nothing; reads and suggestions work; authorisation still runs first', async () => {
    const r = rig({ identityPersisted: () => false });
    for (const out of [await confirm(r, ITEM_1, '11', 'confirm-key-0001'), await reject(r, ITEM_1, 'reject-key-0001')]) expect(out).toMatchObject({ status: 'REFUSED', code: 'IDENTITY_PERSISTENCE_NOT_APPROVED' });
    expect(inner(r).keys()).toEqual([]); expect(r.kv.map.size).toBe(0);
    expect((await r.svc().discover(r.who(), { reviewItemId: ITEM_1 })).status).toBe('OK');                       // suggestions / navigation
    expect((await r.svc().refresh(r.who(), { reviewItemId: ITEM_1, baselineSnapshotId: '100', candidateSnapshotId: '101' })).status).toBe('OK');
    const nobody = ctx(ACTOR_A, [], { capabilities: [] });
    const denied = await r.svc().confirmLink(nobody, { reviewItemId: ITEM_1, issueId: '11', idempotencyKey: 'confirm-key-0002' });
    expect(denied.status).toBe('REFUSED'); expect((denied as { code: string }).code).not.toBe('IDENTITY_PERSISTENCE_NOT_APPROVED');
    const on = rig({ identityPersisted: () => true }); expect((await confirm(on, ITEM_1, '11', 'confirm-key-0001')).status).toBe('OK');
  });
});
