// Silent-failure P1 (R77): actor erasure counts formal record cells it could not parse instead of skipping them silently.
import { describe, it, expect } from 'vitest';
import { harness, ACTOR_A } from '../__mocks__/decisions-fixtures';
import { attributionRig } from '../support/attributionRig.mts';
import { createActorLinkStore } from '../../src/infra/enterprise/actorLinkStore';
import { eraseActorEverywhere } from '../../src/infra/enterprise/remediationActorErasure';
import { KEY_FAMILIES } from '../../src/domain/enterprise/storageKeys';

describe('actor erasure: unparseable record cell (SF-P1)', () => {
  it('is counted in recordsUnreadable; a clean store has no such field', async () => {
    const h = harness(); const ar = attributionRig(); const kv: any = ar.kv; const links = createActorLinkStore(kv);
    const deps = { store: h.store, kv: { async list(p: string, c: string | null, n: number) { const ks = [...h.store.keys(), ...kv.m.keys()].filter((k: string) => k.startsWith(p)).sort(); const f = c ? Number(c) : 0; return { keys: ks.slice(f, f + n), nextCursor: f + n < ks.length ? String(f + n) : null }; }, get: kv.get.bind(kv), set: kv.set.bind(kv) }, links, nowMs: Date.parse('2026-12-07T00:00:00Z') } as never;
    const clean: any = await eraseActorEverywhere(deps, { actorRef: ACTOR_A.ref as string });
    expect(clean.recordsUnreadable).toBeUndefined();
    const recKey = `${KEY_FAMILIES.DECISION.prefix}dec_bad0000000000001`;
    (h.store as unknown as { cells: Map<string, unknown> }).cells.set(recKey, { value: '{not json', version: 1 });
    const rep: any = await eraseActorEverywhere(deps, { actorRef: ACTOR_A.ref as string });
    expect(rep.recordsUnreadable).toBe(1);
  });
});
