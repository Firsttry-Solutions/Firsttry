/**
 * R77-CONV-12: backbone block ledger (src/backbone/ledger.ts), driven through the REAL append and verify operations against a JSON-faithful in-memory kvs
 * (stored values are JSON text, as in Forge; the suite-wide fake is replaced here).
 *
 * Defect (before): verifyLedgerFull_v1 could not succeed on a real ledger: the head was stored without payload, previousBlockKey pointed at the head key
 * instead of the previous block, and chainHash was never re-verified. Fix: versioned block format (blockSchemaVersion 2: real previous link, payload kept,
 * chainHash bound to every field) with explicit read-compatibility for stored v1 blocks (verified read-only as LEGACY with the weaker-guarantee label; never rewritten).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createHash } from 'crypto';

const store = new Map<string, string>();
let failReadKey: string | null = null;
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (k: string) => { if (failReadKey && k === failReadKey) throw new Error('simulated storage failure'); return store.get(k); },
    set: async (k: string, v: string) => { if (typeof v !== 'string') throw new Error('kvs fake: value must be JSON text'); store.set(k, v); },
    delete: async (k: string) => { store.delete(k); },
  },
}));

import {
  appendLedgerBlock_v1, verifyLedgerFull_v1, verifyLedgerWindow_v1, ledgerBlockKey, chainHashV2,
} from '../../src/backbone/ledger';
import { canonicalJsonV2 } from '../../src/shared/canonicalV2';

const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const snap = (siteId: string, n: number) => ({ meta: { siteId }, diff: { totalChanges: n }, metrics: { riskScore: n % 7, shadowAdmins: 0, unresolvedDrifts: 0 } });
const clockAt = (iso: string) => ({ nowISO: () => iso });
const T = 'tenant-a';
const head = (t = T) => JSON.parse(store.get(`ft:ledger:v1:${t}:head`)!);
const blockKeys = (t = T) => [...store.keys()].filter((k) => k.startsWith(`ft:ledger:v1:${t}:s:`)).sort();
const getBlock = (seg: string, seq: number, t = T) => JSON.parse(store.get(ledgerBlockKey(t, seg, seq))!);
const putBlock = (seg: string, seq: number, b: unknown, t = T) => store.set(ledgerBlockKey(t, seg, seq), JSON.stringify(b));

/** Real append operations: N snapshots, each in the given quarter (ISO time). */
async function appendN(n: number, opts: { site?: string; iso?: string; from?: number; isoFor?: (i: number) => string } = {}) {
  const site = opts.site ?? T; const from = opts.from ?? 1;
  for (let i = from; i < from + n; i++) {
    await appendLedgerBlock_v1({ snapshot: snap(site, i), snapshotHash: `${site}-h${i}`, blockType: 'SNAPSHOT' }, clockAt(opts.isoFor ? opts.isoFor(i) : (opts.iso ?? `2026-01-${String(1 + (i % 27)).padStart(2, '0')}T00:00:00.000Z`)));
  }
}

/**
 * Faithful replica of the PRE-FIX append (what existing deployments stored): block with previousBlockKey = head KEY, head = block copy WITHOUT payload
 * (JSON drops the undefined), chainHash = sha256(payloadHash + "\n" + prevChainHash). Used to create real stored v1 data; the fixed code never writes this.
 */
function legacyAppend(site: string, n: number, snapshotHash: string, iso: string) {
  const headKey = `ft:ledger:v1:${site}:head`; const metaKey = `ft:ledger:v1:${site}:meta`;
  const h = store.get(headKey) ? JSON.parse(store.get(headKey)!) : null;
  const meta = store.get(metaKey) ? JSON.parse(store.get(metaKey)!) : null;
  const payload = { schemaVersion: 'ft-ledger-snapshot@1', snapshotHash, totalChanges: n, riskScore: n % 7, shadowAdmins: 0, unresolvedDrifts: 0 };
  const payloadHash = sha(canonicalJsonV2(payload));
  const sequenceId = (h?.sequenceId || 0) + 1;
  const m = /^(\d{4})-(\d{2})/.exec(iso)!; const segmentId = `${m[1]}Q${Math.ceil(parseInt(m[2], 10) / 3)}`;
  const chainHash = sha(payloadHash + '\n' + (h?.chainHash || ''));
  const block = { blockType: 'SNAPSHOT', sequenceId, segmentId, observedAtUtc: iso, payloadHash, chainHash, payload, previousBlockKey: h ? headKey : null };
  store.set(`ft:ledger:v1:${site}:s:${segmentId}:b:${sequenceId}`, JSON.stringify(block));
  store.set(headKey, JSON.stringify({ ...block, payload: undefined }));
  store.set(metaKey, JSON.stringify({ tenantKey: site, createdAtUtc: meta?.createdAtUtc || iso, lastSnapshotHash: snapshotHash, lastSegmentId: segmentId, lastSequenceId: sequenceId, segments: [...new Set([...(meta?.segments || []), segmentId])].sort().reverse().slice(0, 8) }));
}

beforeEach(() => { store.clear(); failReadKey = null; });

describe('CONV-12 real append + verify (v2 format, JSON-faithful storage)', () => {
  it('an empty ledger verifies', async () => {
    expect(await verifyLedgerFull_v1(T)).toMatchObject({ status: 'OK_VERIFIED', detail: 'Empty ledger' });
  });

  it.each([1, 2, 5, 12])('append %i blocks then verifyLedgerFull_v1 => OK_VERIFIED, FULL_V2, whole chain to genesis', async (n) => {
    await appendN(n);
    const r = await verifyLedgerFull_v1(T);
    expect(r.status).toBe('OK_VERIFIED');
    expect(r.detail).toMatchObject({ guarantee: 'FULL_V2', blocksVerified: n, v2Blocks: n, legacyBlocks: 0, headSequenceId: n, chainComplete: true });
    expect(blockKeys()).toHaveLength(n);
  });

  it('stored shapes: real previous links, payload kept in the head, genesis has no link, chainHash is the bound v2 hash', async () => {
    await appendN(3, { iso: '2026-02-10T00:00:00.000Z' });
    const keys = blockKeys();
    expect(keys).toEqual([ledgerBlockKey(T, '2026Q1', 1), ledgerBlockKey(T, '2026Q1', 2), ledgerBlockKey(T, '2026Q1', 3)]);
    const [b1, b2, b3] = keys.map((k) => JSON.parse(store.get(k)!));
    expect(b1.previousBlockKey).toBeNull();
    expect(b2.previousBlockKey).toBe(keys[0]);
    expect(b3.previousBlockKey).toBe(keys[1]);   // NOT the head key
    expect(b1.blockSchemaVersion).toBe(2);
    const h = head();
    expect(h).toEqual(b3);                        // head is a full copy, payload included
    expect(h.payload).toEqual(b3.payload);
    expect(b2.chainHash).toBe(chainHashV2({ tenantKey: T, blockType: 'SNAPSHOT', sequenceId: 2, segmentId: '2026Q1', observedAtUtc: b2.observedAtUtc, payloadHash: b2.payloadHash, previousBlockKey: keys[0], prevChainHash: b1.chainHash }));
  });

  it('a chain that crosses quarter boundaries verifies and links across segments', async () => {
    const isos = ['2026-02-01', '2026-03-31', '2026-04-01', '2026-07-15', '2026-10-01', '2027-01-02'];
    await appendN(isos.length, { isoFor: (i) => `${isos[i - 1]}T00:00:00.000Z` });
    expect(getBlock('2026Q2', 3).previousBlockKey).toBe(ledgerBlockKey(T, '2026Q1', 2));
    const r = await verifyLedgerFull_v1(T);
    expect(r).toMatchObject({ status: 'OK_VERIFIED', detail: { guarantee: 'FULL_V2', blocksVerified: 6, chainComplete: true } });
  });

  it('window verification covers only the newest blocks and reports it', async () => {
    await appendN(8);
    const r = await verifyLedgerWindow_v1(T, 3);
    expect(r).toMatchObject({ status: 'OK_VERIFIED', detail: { blocksVerified: 3, chainComplete: false, headSequenceId: 8 } });
  });

  it('append is idempotent for the same snapshot hash (no second block)', async () => {
    await appendLedgerBlock_v1({ snapshot: snap(T, 1), snapshotHash: 'same', blockType: 'SNAPSHOT' }, clockAt('2026-01-05T00:00:00.000Z'));
    await appendLedgerBlock_v1({ snapshot: snap(T, 1), snapshotHash: 'same', blockType: 'SNAPSHOT' }, clockAt('2026-01-06T00:00:00.000Z'));
    expect(blockKeys()).toHaveLength(1);
    expect((await verifyLedgerFull_v1(T)).status).toBe('OK_VERIFIED');
  });

  it('tenants are independent', async () => {
    await appendN(3, { site: 'tenant-a' }); await appendN(2, { site: 'tenant-b' });
    expect((await verifyLedgerFull_v1('tenant-a')).detail).toMatchObject({ blocksVerified: 3 });
    expect((await verifyLedgerFull_v1('tenant-b')).detail).toMatchObject({ blocksVerified: 2 });
  });

  it('append refuses to extend a malformed head (fail closed)', async () => {
    await appendN(1);
    store.set(`ft:ledger:v1:${T}:head`, JSON.stringify({ blockType: 'SNAPSHOT' }));
    await expect(appendLedgerBlock_v1({ snapshot: snap(T, 9), snapshotHash: 'x', blockType: 'SNAPSHOT' }, clockAt('2026-01-09T00:00:00.000Z'))).rejects.toThrow();
  });
});

describe('CONV-12 tamper detection (v2 chain, 5 blocks)', () => {
  beforeEach(async () => { await appendN(5, { iso: '2026-02-10T00:00:00.000Z' }); expect((await verifyLedgerFull_v1(T)).status).toBe('OK_VERIFIED'); });
  const S = '2026Q1';

  it('payload edit in an interior block is detected', async () => {
    const b = getBlock(S, 3); b.payload.shadowAdmins = 5; putBlock(S, 3, b);
    expect(await verifyLedgerFull_v1(T)).toMatchObject({ status: 'FAIL_MISMATCH', detail: { block: 3, reason: 'Payload hash mismatch' } });
  });
  it('payload edit in the head (and its block) is detected', async () => {
    const b = getBlock(S, 5); b.payload.totalChanges = 999; putBlock(S, 5, b); store.set(`ft:ledger:v1:${T}:head`, JSON.stringify(b));
    expect((await verifyLedgerFull_v1(T)).status).toBe('FAIL_MISMATCH');
  });
  it('a head record that differs from its stored block is detected', async () => {
    const h = head(); h.observedAtUtc = '2030-01-01T00:00:00.000Z'; store.set(`ft:ledger:v1:${T}:head`, JSON.stringify(h));
    expect(await verifyLedgerFull_v1(T)).toMatchObject({ status: 'FAIL_MISMATCH', detail: { reason: 'Head record differs from its stored block' } });
  });
  it('chainHash edit is detected (own block and the successor that binds it)', async () => {
    const b = getBlock(S, 3); b.chainHash = sha('forged'); putBlock(S, 3, b);
    expect(await verifyLedgerFull_v1(T)).toMatchObject({ status: 'FAIL_MISMATCH', detail: { block: 4, reason: 'Chain hash mismatch' } });
    const r = await verifyLedgerWindow_v1(T, 2);   // window excludes block 3 itself but block 4 binds its stored chainHash
    expect(r.status).toBe('FAIL_MISMATCH');
  });
  it('a re-pointed previous link (to another real block of the same tenant) is detected', async () => {
    const b = getBlock(S, 4); b.previousBlockKey = ledgerBlockKey(T, S, 2); putBlock(S, 4, b);
    expect((await verifyLedgerFull_v1(T)).status).toBe('FAIL_MISMATCH');
  });
  it('a previous link pointing at the head key (the legacy defect shape) in a v2 block is refused', async () => {
    const b = getBlock(S, 4); b.previousBlockKey = `ft:ledger:v1:${T}:head`; putBlock(S, 4, b);
    expect(await verifyLedgerFull_v1(T)).toMatchObject({ status: 'FAIL_MISMATCH', detail: { reason: 'Previous link is not the previous block key' } });
  });
  it('a previous link into another tenant is refused', async () => {
    await appendN(5, { site: 'tenant-b', iso: '2026-02-10T00:00:00.000Z' });
    const b = getBlock(S, 2); b.previousBlockKey = ledgerBlockKey('tenant-b', S, 1); putBlock(S, 2, b);
    expect((await verifyLedgerFull_v1(T)).status).toBe('FAIL_MISMATCH');
  });
  it.each(['sequenceId', 'segmentId', 'observedAtUtc', 'blockType'])('editing the bound field %s of an interior block is detected', async (f) => {
    const b = getBlock(S, 3);
    b[f] = f === 'sequenceId' ? 9 : f === 'segmentId' ? '2025Q4' : f === 'blockType' ? 'CERTIFICATION' : '2031-01-01T00:00:00.000Z';
    putBlock(S, 3, b);
    expect((await verifyLedgerFull_v1(T)).status).toBe('FAIL_MISMATCH');
  });
  it('a removed interior block is detected', async () => {
    store.delete(ledgerBlockKey(T, S, 3));
    expect(await verifyLedgerFull_v1(T)).toMatchObject({ status: 'FAIL_MISMATCH', detail: { reason: 'Previous block missing' } });
  });
  it('an unknown block schema version is refused', async () => {
    const b = getBlock(S, 3); b.blockSchemaVersion = 3; putBlock(S, 3, b);
    expect((await verifyLedgerFull_v1(T)).status).toBe('FAIL_MISMATCH');
  });
  it('a corrupted (non-JSON) block record is a mismatch, not a pass', async () => {
    store.set(ledgerBlockKey(T, S, 3), '{not json');
    expect((await verifyLedgerFull_v1(T)).status).toBe('FAIL_MISMATCH');
  });
  it('a storage read failure is DEGRADED_STORAGE_READ, never OK', async () => {
    failReadKey = ledgerBlockKey(T, S, 2);
    expect((await verifyLedgerFull_v1(T)).status).toBe('DEGRADED_STORAGE_READ');
  });
});

describe('CONV-12 stored legacy v1 data (read-compat; verified read-only with the weaker-guarantee label)', () => {
  const L = (n: number, site = T) => { for (let i = 1; i <= n; i++) legacyAppend(site, i, `${site}-L${i}`, `2026-01-${String(1 + i).padStart(2, '0')}T00:00:00.000Z`); };

  it('reproduces the stored v1 shape: head without payload, link = head key', () => {
    L(3);
    const h = head();
    expect('payload' in h).toBe(false);
    expect(getBlock('2026Q1', 3).previousBlockKey).toBe(`ft:ledger:v1:${T}:head`);
    expect(getBlock('2026Q1', 1).previousBlockKey).toBeNull();
  });

  it.each([1, 2, 6])('a stored v1 ledger of %i blocks verifies as LEGACY_V1 (not FAIL_MISMATCH), with the weaker-guarantee label', async (n) => {
    L(n);
    const before = blockKeys().map((k) => store.get(k));
    const r = await verifyLedgerFull_v1(T);
    expect(r.status).toBe('OK_VERIFIED');
    expect(r.detail).toMatchObject({ guarantee: 'LEGACY_V1', blocksVerified: n, v2Blocks: 0, legacyBlocks: n, chainComplete: true });
    expect(r.detail.guaranteeNote).toMatch(/WEAKER GUARANTEE/);
    expect(blockKeys().map((k) => store.get(k))).toEqual(before);   // verification never rewrites stored blocks
  });

  it('legacy payload, chainHash and interior-block removal are still detected', async () => {
    L(5);
    const b = getBlock('2026Q1', 3); const orig = JSON.stringify(b);
    b.payload.riskScore = 99; putBlock('2026Q1', 3, b);
    expect(await verifyLedgerFull_v1(T)).toMatchObject({ status: 'FAIL_MISMATCH', detail: { block: 3, reason: 'Payload hash mismatch' } });
    store.set(ledgerBlockKey(T, '2026Q1', 3), orig);
    const c = getBlock('2026Q1', 3); c.chainHash = sha('forged'); putBlock('2026Q1', 3, c);
    expect((await verifyLedgerFull_v1(T)).status).toBe('FAIL_MISMATCH');
    store.set(ledgerBlockKey(T, '2026Q1', 3), orig);
    expect((await verifyLedgerFull_v1(T)).status).toBe('OK_VERIFIED');
    store.delete(ledgerBlockKey(T, '2026Q1', 2));
    expect(await verifyLedgerFull_v1(T)).toMatchObject({ status: 'FAIL_MISMATCH', detail: { reason: 'Previous block missing' } });
  });

  it('a legacy head that differs from its block record is detected', async () => {
    L(3);
    const h = head(); h.chainHash = sha('x'); store.set(`ft:ledger:v1:${T}:head`, JSON.stringify(h));
    expect((await verifyLedgerFull_v1(T)).status).toBe('FAIL_MISMATCH');
  });

  it('a legacy ledger spanning quarters verifies (predecessor located through the recorded segments)', async () => {
    const isos = ['2026-02-01', '2026-04-02', '2026-08-03'];
    isos.forEach((d, i) => legacyAppend(T, i + 1, `L${i}`, `${d}T00:00:00.000Z`));
    expect(await verifyLedgerFull_v1(T)).toMatchObject({ status: 'OK_VERIFIED', detail: { guarantee: 'LEGACY_V1', blocksVerified: 3, chainComplete: true } });
  });
});

describe('CONV-12 mixed chains: legacy v1 blocks followed by v2 blocks', () => {
  it('append on top of a stored v1 ledger links to the REAL legacy block; the whole chain verifies as MIXED; legacy blocks are byte-identical afterwards', async () => {
    for (let i = 1; i <= 3; i++) legacyAppend(T, i, `L${i}`, `2026-01-0${i + 1}T00:00:00.000Z`);
    const legacyBefore = new Map(blockKeys().map((k) => [k, store.get(k)!]));
    await appendN(4, { from: 10, iso: '2026-03-15T00:00:00.000Z' });
    const keys = blockKeys();
    expect(keys).toHaveLength(7);
    for (const [k, v] of legacyBefore) expect(store.get(k)).toBe(v);   // never rewritten
    const b4 = getBlock('2026Q1', 4);
    expect(b4.blockSchemaVersion).toBe(2);
    expect(b4.previousBlockKey).toBe(ledgerBlockKey(T, '2026Q1', 3));   // real key of the last legacy block
    expect(b4.chainHash).toBe(chainHashV2({ tenantKey: T, blockType: 'SNAPSHOT', sequenceId: 4, segmentId: '2026Q1', observedAtUtc: b4.observedAtUtc, payloadHash: b4.payloadHash, previousBlockKey: b4.previousBlockKey, prevChainHash: getBlock('2026Q1', 3).chainHash }));
    const r = await verifyLedgerFull_v1(T);
    expect(r.status).toBe('OK_VERIFIED');
    expect(r.detail).toMatchObject({ guarantee: 'MIXED_LEGACY_V1_AND_V2', blocksVerified: 7, v2Blocks: 4, legacyBlocks: 3, chainComplete: true });
    expect(r.detail.guaranteeNote).toMatch(/legacy v1 blocks below them carry only the weaker/);
  });

  it('a window that stays inside the v2 part reports FULL_V2', async () => {
    for (let i = 1; i <= 3; i++) legacyAppend(T, i, `L${i}`, `2026-01-0${i + 1}T00:00:00.000Z`);
    await appendN(4, { from: 10, iso: '2026-03-15T00:00:00.000Z' });
    expect(await verifyLedgerWindow_v1(T, 4)).toMatchObject({ status: 'OK_VERIFIED', detail: { guarantee: 'FULL_V2', blocksVerified: 4, chainComplete: false } });
  });

  it('tampering with a legacy block under v2 blocks is detected (payload and chainHash), and so is the v2 block that binds it', async () => {
    for (let i = 1; i <= 3; i++) legacyAppend(T, i, `L${i}`, `2026-01-0${i + 1}T00:00:00.000Z`);
    await appendN(3, { from: 10, iso: '2026-03-15T00:00:00.000Z' });
    const b = getBlock('2026Q1', 2); const orig = JSON.stringify(b);
    b.payload.totalChanges = 77; putBlock('2026Q1', 2, b);
    expect(await verifyLedgerFull_v1(T)).toMatchObject({ status: 'FAIL_MISMATCH', detail: { block: 2, reason: 'Payload hash mismatch' } });
    store.set(ledgerBlockKey(T, '2026Q1', 2), orig);
    const c = getBlock('2026Q1', 3); c.chainHash = sha('forged'); putBlock('2026Q1', 3, c);   // the last legacy block, bound by the first v2 block
    expect(await verifyLedgerFull_v1(T)).toMatchObject({ status: 'FAIL_MISMATCH', detail: { block: 4, reason: 'Chain hash mismatch' } });
  });

  it('downgrade is refused: a legacy-format block appended after v2 blocks fails the chain', async () => {
    await appendN(2, { iso: '2026-02-10T00:00:00.000Z' });
    legacyAppend(T, 3, 'forged-legacy', '2026-02-11T00:00:00.000Z');   // v1 formula on top of a v2 head
    expect(await verifyLedgerFull_v1(T)).toMatchObject({ status: 'FAIL_MISMATCH', detail: { reason: 'Version order violated: a v2 block sits below a legacy block (downgrade refused)' } });
  });

  it('append after a legacy ledger whose head lacks sequence data fails closed instead of restarting the chain', async () => {
    legacyAppend(T, 1, 'L1', '2026-01-02T00:00:00.000Z');
    const h = head(); delete h.sequenceId; store.set(`ft:ledger:v1:${T}:head`, JSON.stringify(h));
    await expect(appendLedgerBlock_v1({ snapshot: snap(T, 5), snapshotHash: 'z', blockType: 'SNAPSHOT' }, clockAt('2026-01-09T00:00:00.000Z'))).rejects.toThrow();
  });
});

describe('CONV-12 read-compat: legacy genesis stored without chainHash', () => {
  it('verifies on payload hash alone (weaker guarantee); a tampered payloadHash still fails; a non-genesis block without chainHash fails', async () => {
    const payload = { schemaVersion: 'ft-ledger-snapshot@1', snapshotHash: 'legacy', totalChanges: 0, riskScore: 0, shadowAdmins: 0, unresolvedDrifts: 0 };
    const payloadHash = sha(canonicalJsonV2(payload));
    store.set('ft:ledger:v1:g1:head', JSON.stringify({ blockType: 'SNAPSHOT', sequenceId: 1, payloadHash, payload, previousBlockKey: null }));
    expect(await verifyLedgerFull_v1('g1')).toMatchObject({ status: 'OK_VERIFIED', detail: { guarantee: 'LEGACY_V1' } });
    store.set('ft:ledger:v1:g2:head', JSON.stringify({ blockType: 'SNAPSHOT', sequenceId: 1, payloadHash: 'tampered', payload, previousBlockKey: null }));
    expect((await verifyLedgerFull_v1('g2')).status).toBe('FAIL_MISMATCH');
    store.set('ft:ledger:v1:g3:head', JSON.stringify({ blockType: 'SNAPSHOT', sequenceId: 2, segmentId: '2026Q1', payloadHash, payload, previousBlockKey: 'ft:ledger:v1:g3:head' }));
    expect((await verifyLedgerFull_v1('g3')).status).toBe('FAIL_MISMATCH');
  });
});
