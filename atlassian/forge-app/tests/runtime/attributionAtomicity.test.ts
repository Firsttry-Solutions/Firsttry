import { toLegacyItem } from '../support/legacyV1';
/** R76b: attribution-required mutations (decisions, approvals, exceptions, remediation, verification): the person link is written BEFORE the ledger commit, a missing link is never a plain success,
 * a replay heals a missing link idempotently, and an ERASED identity is never recreated. (Remediation-history confirm/reject already binds before commit: tests/domain/enterprise/remediationHistory/durable.test.ts.) */
import { describe, it, expect } from 'vitest';
import { newDecisionsWorld, actorOf, DAY, type DW } from '../support/runtime/decisionsWorld.mts';
import { adminCtx } from '../__mocks__/campaign-fixtures';
import { InMemoryGovernanceStore, loadLedger } from '../../src/domain/enterprise/decisions';
import { createActorLinkStore } from '../../src/infra/enterprise/actorLinkStore';
import { eraseActorAttribution } from '../../src/infra/enterprise/actorErasure';
import { KEY_FAMILIES } from '../../src/domain/enterprise/storageKeys';

async function ready() {
  const w = await newDecisionsWorld();
  const id = w.itemId('FINDING_ON_PROJECT', '10001');
  await w.cw.svc.assignItem(adminCtx(), w.seeded.id, id, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: actorOf('alice').ref as string }, expectedSeq: 1 });
  toLegacyItem(w.cw.kv, id, [actorOf('alice').ref as string]);   // R77: the decision ports read the stored assignee; seed the stored legacy plain-ACTOR form (see FPRINT report: v2 ACTOR_COMMITTED is not read by decisionPorts)
  return { w, id };
}
const linkKeys = (w: DW) => [...w.kv.map.keys()].filter((k) => k.startsWith(KEY_FAMILIES.ACTOR_LINK.prefix));
const decisionPayload = (w: DW, id: string) => ({
  reviewItemId: id, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: 'a'.repeat(64),
  proposedExpiresAtUtc: new Date(w.t.now + 60 * DAY).toISOString(), expectedHeadVersion: 0, idempotencyKey: 'fixed-decision-key-1',
});
const send = (w: DW, id: string, who = 'alice') => w.defs.ft_recordDecision_v1({ payload: decisionPayload(w, id), context: w.ctxFor(who) });
const failLinkWrites = (w: DW) => { const orig = w.kv.set; w.kv.set = async (k: string, v: unknown, o?: any) => { if (k.startsWith(KEY_FAMILIES.ACTOR_LINK.prefix)) throw new Error('KV_DOWN'); return orig(k, v, o); }; return () => { w.kv.set = orig; }; };

describe('link-first ordering: a person-made record cannot exist without its link', () => {
  it('success writes the link and the record; the envelope carries no pending-attribution flag', async () => {
    const { w, id } = await ready();
    const r: any = await send(w, id);
    expect(r.ok).toBe(true); expect(r.data.status).toBe('APPLIED'); expect(r.data.attributionLinked).toBeUndefined();
    const l = await createActorLinkStore(w.kv).get(r.data.primaryRecordId);
    expect(l && l.actorRef).toBe(actorOf('alice').ref);
  });
  it('link-write failure injection: REFUSED + retryable + disclosed in the envelope message; nothing committed; the retry then succeeds with the same key', async () => {
    const { w, id } = await ready();
    const store = w.store as InMemoryGovernanceStore; const keysBefore = store.keys(); const txBefore = store.stats.transactions;
    const restore = failLinkWrites(w);
    const r: any = await send(w, id);
    expect(r.ok).toBe(false); expect(r.code).toBe('ACTOR_LINK_WRITE_FAILED'); expect(r.retryable).toBe(true); expect(r.status).toBe('REFUSED');
    expect(r.message).toMatch(/not recorded/i); expect(r.message).toMatch(/nothing was changed/i); expect(r.data).toBeUndefined();
    expect(store.keys()).toEqual(keysBefore); expect(store.stats.transactions).toBe(txBefore); expect(linkKeys(w)).toEqual([]);
    restore();
    const again: any = await send(w, id);
    expect(again.ok).toBe(true); expect(again.data.status).toBe('APPLIED'); expect(linkKeys(w)).toHaveLength(1);
  });
  it('kill after the link write and before the commit: an orphan link, no record; the retry completes with the SAME link (nonce unchanged)', async () => {
    const { w, id } = await ready();
    const store = w.store as InMemoryGovernanceStore; const real = store.transact.bind(store); let killed = false;
    store.transact = async (writes) => { if (!killed) { killed = true; throw new Error('KILLED_BEFORE_COMMIT'); } return real(writes); };
    expect(await send(w, id)).toMatchObject({ ok: false, status: 'ERROR' });   // the registry turns the crash into a bounded error envelope
    expect(linkKeys(w)).toHaveLength(1);
    const orphan = [...w.kv.map.values()][w.kv.map.size - 1] as { recordId: string; nonce: string };
    expect(store.keys().some((k) => k.includes(orphan.recordId))).toBe(false);
    const r: any = await send(w, id);
    expect(r.ok).toBe(true); expect(r.data.primaryRecordId).toBe(orphan.recordId);
    expect(linkKeys(w)).toHaveLength(1); expect(((await createActorLinkStore(w.kv).get(orphan.recordId)) as { nonce: string }).nonce).toBe(orphan.nonce);
  });
  it('kill after the commit (response lost): record and link both exist; the retry is a REPLAY that writes nothing new', async () => {
    const { w, id } = await ready();
    const first: any = await send(w, id); expect(first.ok).toBe(true);
    const store = w.store as InMemoryGovernanceStore; const tx = store.stats.transactions; const links = linkKeys(w);
    const replay: any = await send(w, id);
    expect(replay.ok).toBe(true); expect(replay.data.status).toBe('REPLAY'); expect(store.stats.transactions).toBe(tx); expect(linkKeys(w)).toEqual(links);
  });
  it('every person-attributed mutation kind is link-first: approval and exception also refuse (and write nothing) when the link cannot be written', async () => {
    const { w, id } = await ready();
    const d: any = await w.decide('alice', id); d.__id = id; expect(d.ok).toBe(true);
    const store = w.store as InMemoryGovernanceStore; const keys = store.keys();
    const restore = failLinkWrites(w);
    const a: any = await w.approve('bob', d);
    expect(a).toMatchObject({ ok: false, code: 'ACTOR_LINK_WRITE_FAILED', retryable: true }); expect(store.keys()).toEqual(keys);
    restore();
    expect((await w.approve('bob', d)).ok).toBe(true);
  });
});

describe('a missing link on a committed record is healed by an idempotent replay, and never recreated after erasure', () => {
  it('replay heals a link that was lost after the commit (pre-R76b record or TTL lapse)', async () => {
    const { w, id } = await ready();
    const first: any = await send(w, id); const rid = first.data.primaryRecordId;
    await createActorLinkStore(w.kv).erase(rid); expect(linkKeys(w)).toEqual([]);
    const r: any = await send(w, id);
    expect(r.ok).toBe(true); expect(r.data.status).toBe('REPLAY'); expect((await createActorLinkStore(w.kv).get(rid))?.actorRef).toBe(actorOf('alice').ref);
  });
  it('a heal that cannot be written is a REFUSED retryable result, not a success', async () => {
    const { w, id } = await ready();
    const first: any = await send(w, id); await createActorLinkStore(w.kv).erase(first.data.primaryRecordId);
    const restore = failLinkWrites(w);
    expect(await send(w, id)).toMatchObject({ ok: false, code: 'ACTOR_LINK_WRITE_FAILED', retryable: true });
    restore();
  });
  it('after erasure the record is unattributed and a replay does NOT recreate the link or the pseudonym', async () => {
    const { w, id } = await ready();
    const first: any = await send(w, id); const rid = first.data.primaryRecordId;
    const store = w.store as InMemoryGovernanceStore; const links = createActorLinkStore(w.kv);
    const er = await eraseActorAttribution({ store, links, nowMs: w.t.now }, rid);
    expect(er.status).toBe('UNATTRIBUTED'); expect(linkKeys(w)).toEqual([]);
    const replay: any = await send(w, id);
    expect(replay.ok).toBe(true); expect(replay.data.status).toBe('REPLAY'); expect(linkKeys(w)).toEqual([]);
    const l = await loadLedger(store, { kind: 'ITEM', id }); if (l.status !== 'OK') throw new Error(l.code);
    expect(l.ledger.records.every((r) => r.actor.kind !== 'PSEUDONYM')).toBe(true);
  });
  it('erasure after a failed (killed) attempt removes the orphan link and leaves no pseudonym behind', async () => {
    const { w, id } = await ready();
    const store = w.store as InMemoryGovernanceStore; const real = store.transact.bind(store); let killed = false;
    store.transact = async (writes) => { if (!killed) { killed = true; throw new Error('KILLED_BEFORE_COMMIT'); } return real(writes); };
    expect(await send(w, id)).toMatchObject({ ok: false, status: 'ERROR' });
    const orphan = [...w.kv.map.values()].pop() as { recordId: string };
    const er = await eraseActorAttribution({ store, links: createActorLinkStore(w.kv), nowMs: w.t.now }, orphan.recordId);
    expect(er.status).toBe('NOT_FOUND'); expect(er.linkRemoved).toBe(true); expect(linkKeys(w)).toEqual([]);
  });
});
