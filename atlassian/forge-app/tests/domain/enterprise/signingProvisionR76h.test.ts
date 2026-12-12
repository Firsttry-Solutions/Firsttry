/** R76H: provisioned signing seed (encrypted variable), signing environment parsing and the chain segment reader, including hostile inputs. */
import { describe, it, expect } from 'vitest';
import { withProvisionedSigningSeed, provisionedSeedPresent } from '../../../src/infra/enterprise/provisionedSigningSeed';
import { createReceiptKeyStore } from '../../../src/infra/enterprise/receiptSigningKey';
import { chainSegmentReader, createPackCoverageDeps, CHAIN_SEGMENT_MAX } from '../../../src/infra/enterprise/packCoverageWiring';
import { parseSigningEnvironment } from '../../../src/domain/enterprise/signingEnvironment';
import { recordActivation, validateKeyHistory, EMPTY_KEY_HISTORY } from '../../../src/domain/enterprise/keyHistory';
import { signingKeyInfo } from '../../../src/domain/enterprise/receiptSignature';
import { entryHashOf, GENESIS_PREVIOUS_HASH } from '../../../src/domain/enterprise/reporting/packCoverage';
import type { SecretPort } from '../../../src/infra/enterprise/installSecret';

const mem = () => { const m = new Map<string, unknown>(); const port: SecretPort = { async get(k) { return m.get(k); }, async createOnly(k, v) { if (m.has(k)) return false; m.set(k, v); return true; }, async delete(k) { m.delete(k); } }; return { m, port }; };
const rnd = { bytes: (n: number) => new Uint8Array(n).fill(7) };
const SEED = 'ab'.repeat(32);

describe('provisioned signing seed', () => {
  it('absent variable: the base port is returned unchanged; present: the key store signs with the provisioned seed and writes nothing', async () => {
    const b = mem(); expect(withProvisionedSigningSeed(b.port, {})).toBe(b.port); expect(provisionedSeedPresent({})).toBe(false);
    const store = createReceiptKeyStore(withProvisionedSigningSeed(b.port, { ENTERPRISE_SIGNING_SEED_HEX: SEED }), rnd);
    const info = await store.prepare(); expect(info.fingerprint).toBe(signingKeyInfo(SEED, 1).fingerprint); expect((await store.load())!.seedHex).toBe(SEED); expect(b.m.size).toBe(0);
  });
  it('generation 2 supersedes an app-generated generation 1; rotation of an owner-provisioned key is an owner action (the key store cannot create generation 3 over it)', async () => {
    const b = mem(); await createReceiptKeyStore(b.port, rnd).prepare();
    const p = withProvisionedSigningSeed(b.port, { ENTERPRISE_SIGNING_SEED_HEX: SEED, ENTERPRISE_SIGNING_SEED_GENERATION: '2' });
    const s = createReceiptKeyStore(p, rnd); const i = (await s.info())!; expect(i.generation).toBe(2); expect(i.fingerprint).toBe(signingKeyInfo(SEED, 2).fingerprint);
    const r = await s.rotate(); expect(r.generation).toBe(3);   // a new generation is created create-only in the base store; the provisioned one is never deleted by the app
    expect(await p.get('ft:gov:v1:rcpsec:2')).toBe(SEED);
  });
  it('malformed seed, invalid generation and an overwrite attempt: unavailable / refused, never a silent generated key, the seed never appears in an error', async () => {
    for (const env of [{ ENTERPRISE_SIGNING_SEED_HEX: 'zz'.repeat(32) }, { ENTERPRISE_SIGNING_SEED_HEX: SEED, ENTERPRISE_SIGNING_SEED_GENERATION: '0' }, { ENTERPRISE_SIGNING_SEED_HEX: SEED, ENTERPRISE_SIGNING_SEED_GENERATION: '17' }, { ENTERPRISE_SIGNING_SEED_HEX: SEED, ENTERPRISE_SIGNING_SEED_GENERATION: 'x' }]) {
      const b = mem(); const s = createReceiptKeyStore(withProvisionedSigningSeed(b.port, env), rnd);
      expect(await s.load()).toBeNull(); expect(s.readError()).toBe('RECEIPT_KEY_UNREADABLE');
      const e = await s.prepare().then(() => null, (x: Error) => x); expect(e?.message).toBe('RECEIPT_KEY_UNAVAILABLE'); expect(String(e?.message)).not.toContain(SEED); expect(b.m.size).toBe(0);
    }
    const p = withProvisionedSigningSeed(mem().port, { ENTERPRISE_SIGNING_SEED_HEX: SEED }); expect(await p.createOnly('ft:gov:v1:rcpsec:1', 'cd'.repeat(32))).toBe(false); await p.delete('ft:gov:v1:rcpsec:1'); expect(await p.get('ft:gov:v1:rcpsec:1')).toBe(SEED);
  });
});

describe('signing environment', () => {
  it('only staging and production are valid; anything else is null', () => { expect(parseSigningEnvironment('staging')).toBe('staging'); expect(parseSigningEnvironment('production')).toBe('production'); for (const v of ['prod', 'Staging', '', undefined, null, 1, 'development']) expect(parseSigningEnvironment(v)).toBeNull(); });
  it('the key history records the environment and rejects an invalid label', () => {
    const info = signingKeyInfo(SEED, 1); const h = recordActivation(EMPTY_KEY_HISTORY, info, '2026-12-09T00:00:00.000Z', 'staging'); expect(h.keys[0].environment).toBe('staging'); expect(validateKeyHistory(h).ok).toBe(true);
    expect(validateKeyHistory({ ...h, keys: [{ ...h.keys[0], environment: 'dev' }] }).ok).toBe(false); expect(validateKeyHistory(recordActivation(EMPTY_KEY_HISTORY, info, '2026-12-09T00:00:00.000Z')).ok).toBe(true);
  });
  it('flag ON without an environment label: the deps are UNSIGNED SIGNING_ENVIRONMENT_UNSET and the key store is never touched', async () => {
    let touched = 0; const secrets: SecretPort = { get: async () => { touched++; return undefined; }, createOnly: async () => { touched++; return true; }, delete: async () => { touched++; } };
    const deps = createPackCoverageDeps({ enabled: () => true, secrets, random: rnd, kv: { async get() { return undefined; }, async list() { return { keys: [], nextCursor: null }; } } as any, nowMs: () => 0, signingEnvironment: () => null }, 'inst-1', { classes: [], projectIds: 'ALL', campaignIds: 'ALL', viewerRestricted: false, delegationRef: null })!;
    expect(deps.unsignedReason).toBe('SIGNING_ENVIRONMENT_UNSET'); expect(deps.signingEnvironment).toBeUndefined(); expect(await deps.signingMaterial!()).toBeNull(); expect(touched).toBe(0);
  });
});

describe('chain segment reader', () => {
  const chain = (n: number, from = 0, prevOfFirst = GENESIS_PREVIOUS_HASH) => { const out: any[] = []; let prev = prevOfFirst; for (let i = 0; i < n; i++) { const payload = { kind: 'RUN_MANIFEST', runId: 'run' + (from + i), runManifestHash: String(i).padStart(64, '0') }; const h = entryHashOf(prev, payload); out.push({ chainIndex: from + i, previousHash: prev, snapshotHash: String(from + i).padStart(64, 'a'), chainHash: h }); prev = h; } return out; };
  const reader = (entries: any[] | (() => Promise<any[]>)) => chainSegmentReader({ chainEntries: typeof entries === 'function' ? entries : async () => entries, nowMs: () => 0 })!;
  it('a contiguous chain from genesis up to the linked entry; later entries are not part of the segment (the linked entry is the declared head)', async () => {
    const c = chain(6); const seg = (await reader(c)({ chainIndex: 3, entryHash: c[3].chainHash }))!;
    expect(seg.entries.map((e) => e.chainIndex)).toEqual([0, 1, 2, 3]); expect(seg).toMatchObject({ declaredHeadIndex: 3, declaredHeadHash: c[3].chainHash, declaredCount: 4, startsAtGenesis: true });
  });
  it('expired old entries: the segment starts at the first live entry and says it does not start at genesis', async () => {
    const live = chain(5, 10, 'f'.repeat(64)); const seg = (await reader(live)({ chainIndex: 12, entryHash: live[2].chainHash }))!; expect(seg.startsAtGenesis).toBe(false); expect(seg.entries[0].chainIndex).toBe(10);
  });
  it('hostile or broken input is declared absent (null), never fabricated: link not live, hash mismatch, a gap, a broken predecessor link, a throwing reader', async () => {
    const c = chain(5); const link = { chainIndex: 3, entryHash: c[3].chainHash };
    expect(await reader(c)({ chainIndex: 9, entryHash: c[3].chainHash })).toBeNull(); expect(await reader(c)({ chainIndex: 3, entryHash: 'e'.repeat(64) })).toBeNull();
    expect(await reader(c.filter((e) => e.chainIndex !== 1))(link)).toBeNull();
    expect(await reader(c.map((e, i) => (i === 2 ? { ...e, previousHash: 'd'.repeat(64) } : e)))(link)).toBeNull();
    expect(await reader(async () => { throw new Error('storage'); })(link)).toEqual({ unavailable: 'CHAIN_SEGMENT_READ_FAILED' });   // SF-P1: a chain that cannot be read is named, not null
    expect(chainSegmentReader({ nowMs: () => 0 })).toBeUndefined();
  });
  it('a chain longer than the limit is cut at its OLD end and disclosed as not starting at genesis', async () => {
    const c = chain(CHAIN_SEGMENT_MAX + 25); const seg = (await reader(c)({ chainIndex: c.length - 1, entryHash: c[c.length - 1].chainHash }))!;
    expect(seg.entries).toHaveLength(CHAIN_SEGMENT_MAX); expect(seg.startsAtGenesis).toBe(false); expect(seg.entries[0].chainIndex).toBe(25);
  });
});
