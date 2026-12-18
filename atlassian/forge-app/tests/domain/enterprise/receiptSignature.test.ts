/** R76 continuation A: authenticated receipts. Ed25519 (Node crypto) over the canonical content hash; key store (create-only, rotation, erase), revocation, the deletion write fence, and the OFFLINE verifier CLI. */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { buildCompleteDeletionReceipt, signDeletionReceipt, verifyDeletionReceipt, verifyDeletionReceiptFull, type DeletionReceipt } from '../../../src/domain/enterprise/deletionReceipt';
import { signingKeyInfo, verifyReceiptSignature, checkRevocation, REVOCATION_SCHEMA, displayFingerprint } from '../../../src/domain/enterprise/receiptSignature';
import { createReceiptKeyStore } from '../../../src/infra/enterprise/receiptSigningKey';
import { createDeletionFence, fencedKvs, isDeletionInProgress } from '../../../src/infra/enterprise/deletionFence';
import type { SecretPort } from '../../../src/infra/enterprise/installSecret';

const rand = (n: number) => Uint8Array.from(randomBytes(n));
const memPort = (): SecretPort & { m: Map<string, string> } => { const m = new Map<string, string>(); return { m, get: async (k) => m.get(k), createOnly: async (k, v) => { if (m.has(k)) return false; m.set(k, v); return true; }, delete: async (k) => { m.delete(k); } }; };
const receipt = (nowMs = Date.UTC(2026, 11, 8)): DeletionReceipt => buildCompleteDeletionReceipt({ before: { families: { A: 3 } }, after: { families: { A: 0 }, coverage: { A: 'ENUMERATED_COMPLETE' } }, nowMs, verification: { listingPasses: 2, settleMs: 0, directKeysChecked: 3, directKeysPresent: 0, manifestKeys: 3, manifestComplete: true, secretsChecked: 81, secretsPresent: 0, signingKeyDeleted: true } });
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

describe('receipt signatures', () => {
  const seed = 'ab'.repeat(32); const other = 'cd'.repeat(32);
  it('a signed receipt verifies: hash, schema, signature; the body and hash are unchanged by signing', () => {
    const r = receipt(); const s = signDeletionReceipt(r, { seedHex: seed, generation: 1 });
    expect(s.contentHash).toBe(r.contentHash); expect(verifyDeletionReceipt(clone(s))).toEqual({ ok: true });
    expect(verifyDeletionReceiptFull(clone(s))).toMatchObject({ ok: true, integrity: 'HASH_VERIFIED', signature: 'VALID', keyId: signingKeyInfo(seed, 1).keyId });
    expect(verifyDeletionReceiptFull(clone(r))).toEqual({ ok: true, integrity: 'HASH_VERIFIED', signature: 'ABSENT' });                       // hash-only receipt: stated as such
    expect(verifyDeletionReceiptFull(clone(r), { requireSignature: true })).toEqual({ ok: false, code: 'SIGNATURE_REQUIRED' });
    expect(() => signDeletionReceipt(s, { seedHex: seed, generation: 1 })).toThrow('RECEIPT_ALREADY_SIGNED');
    expect(JSON.stringify(s)).not.toContain(seed);                                                                                              // the private seed is never in the receipt
    expect(displayFingerprint(s.signature!.fingerprint)).toMatch(/^([0-9a-f]{8} ){3}[0-9a-f]{8}$/);
  });
  it('TAMPERED body, TAMPERED signature, swapped key metadata and a signature of another receipt are all refused', () => {
    const s = signDeletionReceipt(receipt(), { seedHex: seed, generation: 1 }); const t1 = clone(s); t1.families[0].after = 5; expect(verifyDeletionReceiptFull(t1)).toMatchObject({ ok: false, code: 'RECEIPT_HASH_MISMATCH' });
    const t2 = clone(s); t2.signature!.value = (t2.signature!.value[0] === '0' ? '1' : '0') + t2.signature!.value.slice(1); expect(verifyDeletionReceiptFull(t2)).toEqual({ ok: false, code: 'SIGNATURE_INVALID' });
    const t3 = clone(s); t3.signature!.generation = 2; expect(verifyDeletionReceiptFull(t3)).toEqual({ ok: false, code: 'SIGNATURE_INVALID' });                      // generation is covered by the signature
    const o = signDeletionReceipt(receipt(Date.UTC(2026, 11, 9)), { seedHex: seed, generation: 1 }); const t4 = clone(s); t4.signature!.value = o.signature!.value; expect(verifyDeletionReceiptFull(t4)).toEqual({ ok: false, code: 'SIGNATURE_INVALID' });
    const k = signingKeyInfo(other, 1); const t5 = clone(s); t5.signature!.publicKey = k.publicKey; expect(verifyDeletionReceiptFull(t5)).toEqual({ ok: false, code: 'SIGNATURE_KEY_ID_MISMATCH' });
    const t6 = clone(s); t6.signature!.publicKey = k.publicKey; t6.signature!.keyId = k.keyId; t6.signature!.fingerprint = k.fingerprint; expect(verifyDeletionReceiptFull(t6)).toEqual({ ok: false, code: 'SIGNATURE_INVALID' });   // a whole substituted key block still fails: the signature was not made by it
    expect(verifyDeletionReceiptFull({ ...clone(s), signature: { alg: 'RSA' } })).toEqual({ ok: false, code: 'SIGNATURE_MALFORMED' });
    expect(verifyReceiptSignature('zz', s.signature)).toEqual({ ok: false, code: 'SIGNATURE_MALFORMED' });
  });
  it('WRONG KEY: a validly signed receipt from a different key fails the out-of-band fingerprint check; the right fingerprint (any case, spaces) passes', () => {
    const mine = signDeletionReceipt(receipt(), { seedHex: seed, generation: 1 }); const forged = signDeletionReceipt(receipt(), { seedHex: other, generation: 1 });
    const fp = signingKeyInfo(seed, 1).fingerprint; const shown = displayFingerprint(fp).toUpperCase();
    expect(verifyDeletionReceiptFull(clone(mine), { trustedFingerprint: shown })).toMatchObject({ ok: true, signature: 'VALID' });
    expect(verifyDeletionReceiptFull(clone(forged), { trustedFingerprint: shown })).toEqual({ ok: false, code: 'KEY_FINGERPRINT_NOT_TRUSTED' });   // the forger's receipt is internally valid; only the out-of-band value exposes it
    expect(verifyDeletionReceiptFull(clone(forged))).toMatchObject({ ok: true });                                                                         // WITHOUT the out-of-band value a self-embedded key authenticates nothing: stated limit
    expect(verifyDeletionReceiptFull(clone(mine), { trustedFingerprint: 'abcd' })).toEqual({ ok: false, code: 'KEY_FINGERPRINT_NOT_TRUSTED' });         // too short to be a fingerprint
    expect(verifyDeletionReceiptFull(clone(receipt()), { trustedFingerprint: shown })).toEqual({ ok: false, code: 'SIGNATURE_REQUIRED' });               // an unsigned receipt cannot satisfy a key check
  });
  it('ROTATION: generation 2 signs with a new fingerprint; receipts of generation 1 stay verifiable forever from their embedded public key', async () => {
    const port = memPort(); const store = createReceiptKeyStore(port, { bytes: rand });
    const i1 = await store.prepare(); const m1 = (await store.load())!; const r1 = signDeletionReceipt(receipt(), { seedHex: m1.seedHex, generation: m1.generation });
    const i2 = await store.rotate(); const m2 = (await store.load())!; const r2 = signDeletionReceipt(receipt(Date.UTC(2026, 11, 10)), { seedHex: m2.seedHex, generation: m2.generation });
    expect(i2.generation).toBe(2); expect(i2.fingerprint).not.toBe(i1.fingerprint); expect([...port.m.keys()]).toEqual(['ft:gov:v1:rcpsec:2']);   // the old PRIVATE key is gone
    expect(verifyDeletionReceiptFull(clone(r1))).toMatchObject({ ok: true, signature: 'VALID', fingerprint: i1.fingerprint }); expect(verifyDeletionReceiptFull(clone(r2))).toMatchObject({ ok: true, fingerprint: i2.fingerprint });
  });
  it('KEY STORE: create-only (a concurrent prepare yields ONE key), info never carries the seed, erase deletes every generation and reads them back absent, a malformed secret is unavailable (never regenerated)', async () => {
    const port = memPort(); const a = createReceiptKeyStore(port, { bytes: rand }); const b = createReceiptKeyStore(port, { bytes: rand });
    const [x, y] = await Promise.all([a.prepare(), b.prepare()]); expect(x.fingerprint).toBe(y.fingerprint); expect(port.m.size).toBe(1);
    const info = JSON.stringify(await a.info()); expect(info).not.toContain([...port.m.values()][0]);
    expect(await a.info()).toEqual(x); expect(await createReceiptKeyStore(memPort(), { bytes: rand }).load()).toBeNull();
    expect(await a.erase()).toEqual({ stillPresent: 0 }); expect(port.m.size).toBe(0);
    port.m.set('ft:gov:v1:rcpsec:1', 'not-hex'); await expect(a.prepare()).rejects.toThrow('RECEIPT_KEY_UNAVAILABLE'); expect(await a.load()).toBeNull(); expect(port.m.get('ft:gov:v1:rcpsec:1')).toBe('not-hex');   // not silently replaced
    const exhausted = memPort(); exhausted.m.set('ft:gov:v1:rcpsec:16', 'ab'.repeat(32)); await expect(createReceiptKeyStore(exhausted, { bytes: rand }).rotate()).rejects.toThrow('RECEIPT_KEY_ROTATION_EXHAUSTED');
    const bad = createReceiptKeyStore(memPort(), { bytes: () => new Uint8Array(3) }); await expect(bad.prepare()).rejects.toThrow('RECEIPT_KEY_UNAVAILABLE');
  });
  it('REVOCATION: a receipt issued at/after the revocation of its key fails; one issued before passes with a note; STRICT fails every receipt of the key; a bad list fails closed', () => {
    const k = signingKeyInfo(seed, 1); const before = signDeletionReceipt(receipt(Date.UTC(2026, 11, 1)), { seedHex: seed, generation: 1 }); const after = signDeletionReceipt(receipt(Date.UTC(2026, 11, 20)), { seedHex: seed, generation: 1 });
    const list = { schema: REVOCATION_SCHEMA, revoked: [{ keyId: k.keyId, revokedAtUtc: '2026-12-10T00:00:00.000Z', reason: 'rotated' }] };
    expect(verifyDeletionReceiptFull(clone(before), { revocations: list })).toMatchObject({ ok: true, revocation: 'SIGNED_BEFORE_REVOCATION' });
    expect(verifyDeletionReceiptFull(clone(after), { revocations: list })).toEqual({ ok: false, code: 'KEY_REVOKED' });
    expect(verifyDeletionReceiptFull(clone(before), { revocations: list, strictRevocation: true })).toEqual({ ok: false, code: 'KEY_REVOKED' });
    expect(verifyDeletionReceiptFull(clone(after), { revocations: { schema: REVOCATION_SCHEMA, revoked: [] } })).toMatchObject({ ok: true, revocation: 'NOT_LISTED' });
    expect(verifyDeletionReceiptFull(clone(after), { revocations: { schema: 'x' } })).toEqual({ ok: false, code: 'REVOCATION_LIST_INVALID' }); expect(checkRevocation(k.keyId, 'not-a-date', list)).toEqual({ ok: false, code: 'KEY_REVOKED' });
  });
});

describe('deletion write fence', () => {
  const mkKvs = (open: { v: boolean }) => { const log: string[] = []; const k: any = { get: async (key: string) => (key === 'ft:delete:job:v1' && open.v ? { jobId: 'x' } : undefined), set: async () => { log.push('set'); }, setSecret: async () => { log.push('setSecret'); }, delete: async () => { log.push('delete'); }, deleteSecret: async () => { log.push('deleteSecret'); }, query: () => ({}), entity: () => ({ get: async () => 1, set: async () => { log.push('entity.set'); }, delete: async () => { log.push('entity.delete'); } }), transact: () => { const b: any = { set: () => b, delete: () => b, execute: async () => { log.push('transact'); } }; return b; } }; return { k, log }; };
  it('while a deletion job exists EVERY write path is refused (set, setSecret, entity set, transaction) and nothing is written; reads and deletes pass; closing the job reopens writes', async () => {
    const open = { v: true }; const { k, log } = mkKvs(open); const f = fencedKvs(k, createDeletionFence(() => k.get('ft:delete:job:v1'), { cacheMs: 0 }));
    for (const w of [() => f.set('a', 1), () => f.setSecret('a', 'b'), () => f.entity('e').set('a', {}), () => f.transact().set('a', 1).execute()]) { await expect(w()).rejects.toSatisfy(isDeletionInProgress); }
    expect(log).toEqual([]); await f.delete('a'); await f.deleteSecret('a'); await f.entity('e').delete('a'); expect(await f.get('a')).toBeUndefined(); expect(log).toEqual(['delete', 'deleteSecret', 'entity.delete']);
    open.v = false; await f.set('a', 1); await f.setSecret('a', 'b'); await f.entity('e').set('a', {}); await f.transact().set('a', 1).execute(); expect(log.slice(3)).toEqual(['set', 'setSecret', 'entity.set', 'transact']);
  });
  it('an "open" answer is never cached; a "closed" answer is cached only for the window', async () => {
    let t = 0; let reads = 0; let open = false; const fence = createDeletionFence(async () => { reads++; return open ? { j: 1 } : undefined; }, { nowMs: () => t, cacheMs: 3000 });
    await fence(); await fence(); expect(reads).toBe(1); t = 3001; await fence(); expect(reads).toBe(2);
    open = true; t = 7000; await expect(fence()).rejects.toSatisfy(isDeletionInProgress); await expect(fence()).rejects.toSatisfy(isDeletionInProgress); expect(reads).toBe(4);
  });
});

describe('offline verifier CLI (tools/verify_deletion_receipt.mjs): no network, no repository import', () => {
  const tool = join(__dirname, '../../../tools/verify_deletion_receipt.mjs'); const dir = mkdtempSync(join(tmpdir(), 'ftrcpt-'));
  const run = (file: string, ...args: string[]) => spawnSync(process.execPath, [tool, file, ...args], { encoding: 'utf8' });
  const put = (name: string, v: unknown) => { const p = join(dir, name); writeFileSync(p, JSON.stringify(v)); return p; };
  const seed = '12'.repeat(32); const k = signingKeyInfo(seed, 1);
  it('exit codes: 0 verified, 1 failed (tampered, wrong fingerprint, revoked, unsigned-when-required), 2 usage; the output states the trust limits', async () => {
    const s = signDeletionReceipt(receipt(), { seedHex: seed, generation: 1 }); const f = put('ok.json', s);
    const ok = run(f); expect(ok.status).toBe(0); expect(ok.stdout).toMatch(/VERIFIED: hash HASH_VERIFIED; signature VALID/); expect(ok.stdout).toMatch(/does not prove physical destruction/);
    expect(run(f, '--trusted-fingerprint', displayFingerprint(k.fingerprint)).status).toBe(0);
    const bad = run(f, '--trusted-fingerprint', 'ff'.repeat(16)); expect(bad.status).toBe(1); expect(bad.stderr).toMatch(/KEY_FINGERPRINT_NOT_TRUSTED/);
    const t = clone(s); t.families[0].after = 9; const tf = put('tampered.json', t); const tr = run(tf); expect(tr.status).toBe(1); expect(tr.stderr).toMatch(/RECEIPT_HASH_MISMATCH/);
    const t2 = clone(s); t2.signature!.value = '0'.repeat(128); expect(run(put('badsig.json', t2)).stderr).toMatch(/SIGNATURE_INVALID/);
    const rev = put('rev.json', { schema: REVOCATION_SCHEMA, revoked: [{ keyId: k.keyId, revokedAtUtc: '2026-01-01T00:00:00.000Z', reason: 'test' }] }); const rv = run(f, '--revocations', rev); expect(rv.status).toBe(1); expect(rv.stderr).toMatch(/KEY_REVOKED/);
    const unsigned = put('unsigned.json', receipt()); expect(run(unsigned).status).toBe(0); expect(run(unsigned).stdout).toMatch(/signature ABSENT/); expect(run(unsigned, '--require-signature').status).toBe(1);
    expect(spawnSync(process.execPath, [tool], { encoding: 'utf8' }).status).toBe(2); expect(run(join(dir, 'missing.json')).status).toBe(2); expect(run(put('garbage.json', 'x')).status).toBe(1);
  });
  it('the standalone verifier and the in-repository verifier agree on a corpus (valid, tampered, wrong-key, malformed)', async () => {
    const m: any = await import('../../../tools/verify_deletion_receipt.mjs'); const s = signDeletionReceipt(receipt(), { seedHex: seed, generation: 1 });
    const t1 = clone(s); t1.result = 'SCOPE_VERIFIED'; const t2 = clone(s); t2.signature!.value = '1'.repeat(128); const t3 = clone(s); delete (t3 as any).statements; const t4 = clone(s); t4.deletionState = 'MADE_UP';
    for (const c of [s, receipt(), t1, t2, t3, t4, null, 5, {}]) { const a = m.verifyReceipt(clone(c)); const b = verifyDeletionReceiptFull(clone(c)); expect({ ok: a.ok, code: a.ok ? undefined : a.code }).toEqual({ ok: b.ok, code: b.ok ? undefined : b.code }); }
  });
});
