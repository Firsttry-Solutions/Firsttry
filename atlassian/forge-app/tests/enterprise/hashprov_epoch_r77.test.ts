import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { establishEpoch, parseEpoch, observeV2, effectiveView, legacyAllowed, epochKey, hmacMacOf, sealImportedLegacy, type EpochStorePort } from '../../src/shared/hashProvenance';
import { createChainedReviewState, createChainedReviewStateWithEpoch, verifyChainIntegrity, computeStateHash, computeChainHash, type ChainedReviewState } from '../../src/access-review/immutability';
import { legacySha256HexV1, sha256HexV2, checkVersionedHash, LEGACY_HASH_LABEL } from '../../src/shared/canonicalV2';

const FAM = 'access-review-chain';
const mem = (): EpochStorePort & { m: Map<string, string> } => { const m = new Map<string, string>(); return { m, read: async (k) => m.get(k), createOnly: async (k, t) => { if (m.has(k)) return false; m.set(k, t); return true; } }; };
const ID = (c: string) => c.repeat(32);
const st = (n: number) => ({ reviewId: `r${n}`, decisions: [{ item: 'a', decision: 'APPROVE', n }] });
/** a LEGACY chained state (untagged, v1 hash) at a given sequence */
const legacyLink = (seq: number, prev: string | null): ChainedReviewState => { const state = st(seq); const stateHash = legacySha256HexV1(state); return { reviewId: `r${seq}`, quarter: 'Q', state, stateHash, chainHash: computeChainHash(stateHash, prev, 1000 + seq), previousReviewHash: prev, chainDepth: prev ? 2 : 1, sequenceNumber: seq, timestamp: 1000 + seq } as any; };
const v2Link = (seq: number, prev: string | null) => createChainedReviewState(`r${seq}`, 'Q', st(seq), prev, seq);
const viewOf = async (port: EpochStorePort, chain: ChainedReviewState[], macOf?: any) => effectiveView(parseEpoch(await port.read(epochKey(FAM)), FAM, macOf), observeV2(chain.map((c) => ({ seq: c.sequenceNumber, timeMs: c.timestamp, tagged: (c.state as any).hashVersion === 'hv:2' }))));
const verifyAll = (chain: ChainedReviewState[], view: any) => chain.forEach((c, i) => verifyChainIntegrity(c, i ? chain[i - 1] : null, view));

describe('trusted v2-writer provenance', () => {
  it('pure legacy installation: legacy chain verifies as legacy (labelled), no boundary invented', async () => {
    const p = mem(); const a = legacyLink(1, null), b = legacyLink(2, a.stateHash);
    const view = await viewOf(p, [a, b]); expect(view.established).toBe(false);
    expect(() => verifyAll([a, b], view)).not.toThrow();
  });
  it('upgrade mid-chain: seq 1-2 legacy, epoch at 3, seq 3+ v2: whole chain verifies; legacy at/after the boundary is refused', async () => {
    const p = mem(); const a = legacyLink(1, null), b = legacyLink(2, a.stateHash);
    const c = await createChainedReviewStateWithEpoch(p, FAM, { nowUtc: '2026-12-10T00:00:00Z', epochId: ID('a') }, 'r3', 'Q', st(3), b.stateHash, 3);
    const d = v2Link(4, c.stateHash);
    const view = await viewOf(p, [a, b, c, d]);
    expect(view.boundarySeq).toBe(3); expect(() => verifyAll([a, b, c, d], view)).not.toThrow();
    const lateLegacy = legacyLink(5, d.stateHash);   // a legacy-format state APPENDED after the upgrade (import / downgrade attempt)
    expect(() => verifyChainIntegrity(lateLegacy, d, view)).toThrow(/State hash mismatch \(hv:1-legacy\)/);
  });
  it('legacy record imported into the v2 era is refused as legacy; re-sealed as IMPORTED_LEGACY it verifies as hv:2 with its provenance in the hashed content', async () => {
    const p = mem(); const a = await createChainedReviewStateWithEpoch(p, FAM, { nowUtc: '2026-12-10T00:00:00Z', epochId: ID('b') }, 'r1', 'Q', st(1), null, 1);
    const view = await viewOf(p, [a]);
    const imported = legacyLink(2, a.stateHash);
    expect(() => verifyChainIntegrity(imported, a, view)).toThrow(/State hash mismatch \(hv:1-legacy\)/);
    const sealed = sealImportedLegacy(imported.state as any, { hash: imported.stateHash, hashVersion: 'hv:1-legacy' });
    const link = { ...imported, timestamp: a.timestamp + 1, state: sealed, stateHash: computeStateHash(sealed) } as any;
    link.chainHash = computeChainHash(link.stateHash, a.stateHash, link.timestamp);
    expect(() => verifyChainIntegrity(link, a, view)).not.toThrow();
    expect(sealed.provenance.kind).toBe('IMPORTED_LEGACY'); expect(sealed.provenance.note).toMatch(/does not authenticate earlier content/);
  });
  it('epoch marker REMOVED: observed v2 records keep the boundary, so a stripped record cannot hide', async () => {
    const p = mem(); const a = legacyLink(1, null);
    const b = await createChainedReviewStateWithEpoch(p, FAM, { nowUtc: '2026-12-10T00:00:00Z', epochId: ID('c') }, 'r2', 'Q', st(2), a.stateHash, 2);
    p.m.delete(epochKey(FAM));
    const view = await viewOf(p, [a, b]); expect(view.boundarySeq).toBe(2); expect(view.basis).toBe('OBSERVED');
    const forged = legacyLink(3, b.stateHash); expect(() => verifyChainIntegrity(forged, b, view)).toThrow();
    expect(() => verifyChainIntegrity(a, null, view)).not.toThrow();   // genuinely pre-boundary legacy still verifies
  });
  it('epoch marker ROLLED BACK (startSeq raised / time moved later): the boundary cannot move past an existing v2 record', async () => {
    const p = mem(); const a = legacyLink(1, null);
    const b = await createChainedReviewStateWithEpoch(p, FAM, { nowUtc: '2026-12-10T00:00:00Z', epochId: ID('d') }, 'r2', 'Q', st(2), a.stateHash, 2);
    const rec = JSON.parse(p.m.get(epochKey(FAM))!); rec.startSeq = 50; rec.establishedAtUtc = '2030-01-01T00:00:00Z'; p.m.set(epochKey(FAM), JSON.stringify(rec));
    const view = await viewOf(p, [a, b]); expect(view.boundarySeq).toBe(2);
    expect(() => verifyChainIntegrity(legacyLink(3, b.stateHash), b, view)).toThrow();
  });
  it('epoch FORGED early (startSeq 0) only makes verification stricter (legacy refused), never weaker', async () => {
    const p = mem(); await establishEpoch(p, FAM, { nowUtc: '2026-12-10T00:00:00Z', startSeq: 0, epochId: ID('e') });
    const a = legacyLink(1, null); const view = await viewOf(p, [a]);
    expect(() => verifyChainIntegrity(a, null, view)).toThrow();
  });
  it('malformed marker with no v2 evidence fails closed; with v2 evidence the observed boundary is used', async () => {
    const p = mem(); p.m.set(epochKey(FAM), '{garbage'); const a = legacyLink(1, null);
    expect(legacyAllowed(await viewOf(p, [a]), { seq: 1 })).toMatchObject({ allowed: false, reason: 'BOUNDARY_UNKNOWN_FAIL_CLOSED' });
    const b = v2Link(2, a.stateHash); const v = await viewOf(p, [a, b]);
    expect(legacyAllowed(v, { seq: 1 }).allowed).toBe(true); expect(legacyAllowed(v, { seq: 2 }).allowed).toBe(false);
  });
  it('concurrent upgrade: exactly one epoch (create-only); the loser adopts the winner and its earlier v2 record lowers the boundary', async () => {
    const p = mem();
    const [r1, r2] = await Promise.all([establishEpoch(p, FAM, { nowUtc: '2026-12-10T00:00:00Z', startSeq: 5, epochId: ID('1') }), establishEpoch(p, FAM, { nowUtc: '2026-12-10T00:00:01Z', startSeq: 4, epochId: ID('2') })]);
    expect([r1.created, r2.created].filter(Boolean)).toHaveLength(1);
    expect(r1.record.epochId).toBe(r2.record.epochId);
    const e = JSON.parse(p.m.get(epochKey(FAM))!); expect(e.epochId).toBe(r1.record.epochId);
    const loserSeq = r1.created ? 4 : 5;   // the writer that lost wrote its v2 record at its own seq
    const view = effectiveView(parseEpoch(p.m.get(epochKey(FAM)), FAM), observeV2([{ seq: loserSeq, tagged: true }]));
    expect(view.boundarySeq).toBe(Math.min(e.startSeq, loserSeq));
  });
  it('a MAC-protected marker: tampering or removing the MAC makes it UNTRUSTED (fail closed), a valid MAC is trusted', async () => {
    const mac = hmacMacOf('11'.repeat(32), FAM); const p = mem();
    await establishEpoch(p, FAM, { nowUtc: '2026-12-10T00:00:00Z', startSeq: 3, epochId: ID('f'), macOf: mac });
    expect(parseEpoch(p.m.get(epochKey(FAM)), FAM, mac).status).toBe('TRUSTED');
    const t = JSON.parse(p.m.get(epochKey(FAM))!); t.startSeq = 99;
    expect(parseEpoch(JSON.stringify(t), FAM, mac).status).toBe('UNTRUSTED_MAC');
    delete t.mac; expect(parseEpoch(JSON.stringify(t), FAM, mac).status).toBe('UNTRUSTED_MAC');
    expect(parseEpoch(p.m.get(epochKey(FAM)), FAM, hmacMacOf('22'.repeat(32), FAM)).status).toBe('UNTRUSTED_MAC');
  });
  it('time-keyed families: a legacy record dated at/after the boundary is refused, before it is accepted and labelled; undated is refused once a boundary exists', () => {
    const view = effectiveView({ status: 'TRUSTED', record: { v: 1, family: 'f', epochId: ID('9'), establishedAtUtc: '2026-12-10T00:00:00.000Z', startSeq: null } }, { minSeq: null, minTimeMs: null });
    const o = { id: 1, n: { k: 1 } }; const h = legacySha256HexV1(o);
    const dec = (t?: number) => legacyAllowed(view, { timeMs: t });
    expect(checkVersionedHash(undefined, h, () => sha256HexV2(o), () => h, { provenance: dec(Date.parse('2026-12-09T23:59:59Z')) })).toMatchObject({ ok: true, label: LEGACY_HASH_LABEL });
    expect(checkVersionedHash(undefined, h, () => sha256HexV2(o), () => h, { provenance: dec(Date.parse('2026-12-10T00:00:00Z')) })).toMatchObject({ ok: false, reason: 'DOWNGRADE_REFUSED' });
    expect(dec(undefined).allowed).toBe(false);
  });
});
