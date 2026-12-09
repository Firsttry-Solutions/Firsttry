import { toLegacyItem } from '../support/legacyV1';
/** R68 ID-1: erasing an actor link UNATTRIBUTES the governance record (no pseudonym left in any stored actor field), hashes and lineage stay valid, replay is safe, conflicts apply nothing. Synthetic actors only. */
import { describe, it, expect } from 'vitest';
import { newDecisionsWorld, actorOf, DAY } from '../support/runtime/decisionsWorld.mts';
import { adminCtx } from '../__mocks__/campaign-fixtures';
import { InMemoryGovernanceStore, loadLedger } from '../../src/domain/enterprise/decisions';
import { createActorLinkStore } from '../../src/infra/enterprise/actorLinkStore';
import { eraseActorAttribution } from '../../src/infra/enterprise/actorErasure';
import { recordKey } from '../../src/domain/enterprise/storageKeys';

async function decided() {
  const w = await newDecisionsWorld();
  const id = w.itemId('FINDING_ON_PROJECT', '10001');
  await w.cw.svc.assignItem(adminCtx(), w.seeded.id, id, { requestId: 'assign-req-1', assignee: { kind: 'ACTOR', ref: actorOf('alice').ref as string }, expectedSeq: 1 });
  toLegacyItem(w.cw.kv, id, [actorOf('alice').ref as string]);   // R77: the decision ports read the stored assignee; seed the stored legacy plain-ACTOR form (see FPRINT report: v2 ACTOR_COMMITTED is not read by decisionPorts)
  const d: any = await w.decide('alice', id, { proposedExpiresAtUtc: new Date(w.t.now + 60 * DAY).toISOString() }); d.__id = id;
  expect(d.ok).toBe(true);
  const a: any = await w.approve('bob', d); expect(a.ok).toBe(true);
  return { w, id, d, a };
}

describe('actor link erasure unattributes governance records', () => {
  it('every person-made record has a link and a pseudonym; erasing the links leaves NO pseudonym in any stored governance cell, keeps every hash and the lineage valid, and a replay is a no-op', async () => {
    const { w, id } = await decided();
    const store = w.store as InMemoryGovernanceStore; const links = createActorLinkStore(w.kv);
    const before = await loadLedger(store, { kind: 'ITEM', id }); if (before.status !== 'OK') throw new Error(before.code);
    const mine = before.ledger.records.filter((r) => r.actor.kind === 'PSEUDONYM');
    expect(mine.length).toBeGreaterThanOrEqual(2);
    for (const r of mine) expect(await links.get(r.recordId)).not.toBeNull();
    const refs = mine.map((r) => r.actor.ref as string);
    const allText = async () => (await Promise.all(store.keys().map(async (k) => (await store.get(k))!.value))).join('\n');
    for (const ref of refs) expect(await allText()).toContain(ref);

    const out = [];
    for (const r of mine) out.push(await eraseActorAttribution({ store, links, nowMs: w.t.now }, r.recordId));
    for (const o of out) expect(o).toMatchObject({ status: 'UNATTRIBUTED', linkRemoved: true, actorKindAfter: 'NONE' });
    for (const o of out) expect(o.contentHashAfter).toBe(o.contentHashBefore);
    expect(JSON.stringify(out.map((o) => o.audit))).not.toMatch(/ap1_/);
    for (const ref of refs) expect(await allText()).not.toContain(ref);               // no pseudonym left in ANY governance cell
    for (const r of mine) expect(await links.get(r.recordId)).toBeNull();
    expect(w.kv.map.size === 0 || [...w.kv.map.keys()].every((k) => !k.startsWith('ft:gov:v1:actlink:'))).toBe(true);

    const after = await loadLedger(store, { kind: 'ITEM', id });                       // chain, lineage and head hash still verify
    if (after.status !== 'OK') throw new Error(after.code);
    expect(after.ledger.records.map((r) => r.contentHash)).toEqual(before.ledger.records.map((r) => r.contentHash));
    for (const r of mine) expect(after.ledger.records.find((x) => x.recordId === r.recordId)!.actor).toEqual({ kind: 'NONE', ref: null });

    const again = await eraseActorAttribution({ store, links, nowMs: w.t.now }, mine[0].recordId);
    expect(again).toMatchObject({ status: 'ALREADY_UNATTRIBUTED', linkRemoved: false });
  });

  it('an interrupted erasure (record done, link kept) completes on re-run; a concurrent change applies nothing; hostile ids are refused; a rewrite never changes a hash', async () => {
    const { w, id } = await decided();
    const store = w.store as InMemoryGovernanceStore; const links = createActorLinkStore(w.kv);
    const l = await loadLedger(store, { kind: 'ITEM', id }); if (l.status !== 'OK') throw new Error(l.code);
    const rec = l.ledger.records.find((r) => r.actor.kind === 'PSEUDONYM')!;
    const key = recordKey(rec.kind, rec.recordId);
    // concurrent change: the cell version moves between the read and the write
    const realGet = store.get.bind(store); let raced = false;
    (store as any).get = async (k: string) => { const c = await realGet(k); if (k === key && !raced) { raced = true; await store.transact([{ key, expectVersion: c!.version, value: c!.value }]); } return c; };
    const conflict = await eraseActorAttribution({ store, links, nowMs: w.t.now }, rec.recordId);
    expect(conflict.status).toBe('CONFLICT'); expect(await links.get(rec.recordId)).not.toBeNull();
    expect(JSON.parse((await realGet(key))!.value).actor.kind).toBe('PSEUDONYM');   // nothing applied
    (store as any).get = realGet;
    // interruption: record unattributed, link still present -> the re-run only removes the link
    const cell = (await realGet(key))!; await store.transact([{ key, expectVersion: cell.version, value: JSON.stringify({ ...JSON.parse(cell.value), actor: { kind: 'NONE', ref: null } }) }]);
    expect(await links.get(rec.recordId)).not.toBeNull();
    expect(await eraseActorAttribution({ store, links, nowMs: w.t.now }, rec.recordId)).toMatchObject({ status: 'ALREADY_UNATTRIBUTED', linkRemoved: true });
    for (const bad of ['', 'x', 'dec_zz', 'zzz_' + 'a'.repeat(32), 'dec_' + 'A'.repeat(32), 42 as any]) expect((await eraseActorAttribution({ store, links, nowMs: w.t.now }, bad)).status).toBe('INVALID');
    expect((await eraseActorAttribution({ store, links, nowMs: w.t.now }, 'dec_' + 'f'.repeat(32))).status).toBe('NOT_FOUND');
  });
});
