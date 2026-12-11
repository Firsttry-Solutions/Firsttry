/**
 * R76H staging-signing readiness. The PRODUCTION export path (registered export keys -> real pages -> real ZIP bytes) with a DEDICATED STAGING key that was generated OFFLINE by tools/gen_signing_key.mjs and
 * provisioned the way the owner would provision it (encrypted variable -> withProvisionedSigningSeed), verified by the real command-line verifiers against a trusted key list in the keys.json format.
 * Evidence class: IMPLEMENTED + CI_PROVEN locally (simulated stores, real protocol, real ZIP bytes, real verifier processes). Not HOSTED, not PRODUCTION, not CUSTOMER.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, statSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedExportWorld, exportBytes, rezip, type RigWorld } from '../support/runtime/signedExportRig.mts';
import { createReceiptKeyStore } from '../../src/infra/enterprise/receiptSigningKey';
import { createInMemoryKeyHistoryStore, type KeyHistoryStore } from '../../src/infra/enterprise/keyHistoryStore';
import { withProvisionedSigningSeed } from '../../src/infra/enterprise/provisionedSigningSeed';
import { signingKeyInfo } from '../../src/domain/enterprise/receiptSignature';
import type { SecretPort } from '../../src/infra/enterprise/installSecret';

process.env.FT_VERIFY_NO_MAIN = '1';
const TOOLS = join(process.cwd(), 'tools');
let verify: (b: Buffer, o?: any) => any; let readZip: (b: Buffer) => { entries: Map<string, Buffer> }; let parseList: (j: unknown) => any; let listOpts: (p: any) => any;
let verifyExtract: (b: Buffer, o?: any) => any;
const tmp = mkdtempSync(join(tmpdir(), 'ft-sign-r76h-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const memPort = (): { m: Map<string, unknown>; port: SecretPort } => { const m = new Map<string, unknown>(); return { m, port: { async get(k) { return m.get(k); }, async createOnly(k, v) { if (m.has(k)) return false; m.set(k, v); return true; }, async delete(k) { m.delete(k); } } }; };
const entriesOf = (zip: Buffer): Record<string, Buffer> => Object.fromEntries([...readZip(zip).entries.entries()]);
interface Generated { keyId: string; fingerprint: string; publicKey: string; seed: string; entry: any; json: any }
/** Runs the REAL generator offline (private key to a 0600 file outside any git work tree), returns its stdout JSON and the seed read from the file. */
function generate(environment: 'staging' | 'production', name: string): Generated {
  const priv = join(tmp, name + '.key');
  const out = execFileSync(process.execPath, [join(TOOLS, 'gen_signing_key.mjs'), '--environment', environment, '--private-out', priv], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const json = JSON.parse(out); const seed = readFileSync(priv, 'utf8').trim();
  return { keyId: json.keyId, fingerprint: json.fingerprint, publicKey: json.publicKey, seed, entry: json.keyListEntry, json };
}
const listOf = (entries: any[], version = 1) => ({ schema: 'ft.signing-key-list/1', version, publicationState: 'TEST', publishedAtUtc: null, keys: entries, listSignature: null });
const entryOf = (g: Generated, o: Record<string, unknown> = {}) => ({ ...g.entry, ...o });
const hours = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3_600_000).toISOString();
const keyFile = (name: string, list: unknown): string => { const p = join(tmp, name); writeFileSync(p, JSON.stringify(list, null, 2)); return p; };
const zipFile = (name: string, b: Buffer): string => { const p = join(tmp, name); writeFileSync(p, b); return p; };
const cli = (script: string, args: string[]) => { const r = spawnSync(process.execPath, [join(TOOLS, script), ...args], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } }); return { code: r.status, out: r.stdout, err: r.stderr, json: (() => { try { return JSON.parse(r.stdout); } catch { return null; } })() }; };
const genAt = (zip: Buffer): string => JSON.parse(readZip(zip).entries.get('coverage-manifest.json')!.toString()).generatedAtUtc;

let A: Generated; let B: Generated; let P: Generated;
beforeAll(async () => {
  const m: any = await import('../../tools/verify_evidence_pack.mjs'); verify = m.verifyPack; readZip = m.readZip; parseList = m.parseTrustedKeyList; listOpts = m.optionsFromKeyList;
  verifyExtract = ((await import('../../tools/verify_scoped_extract.mjs')) as any).verifyScopedExtract;
  A = generate('staging', 'A'); B = generate('staging', 'B'); P = generate('production', 'P');
}, 120_000);

describe('offline key generator (tools/gen_signing_key.mjs)', () => {
  it('prints only public data, writes the private seed to a 0600 file, and the fingerprint is sha256 of the public key and equals the key store derivation', () => {
    const priv = join(tmp, 'A.key');
    expect((statSync(priv).mode & 0o777)).toBe(0o600);
    const printed = JSON.stringify(A.json);
    expect(printed.includes(A.seed)).toBe(false); expect(A.json.privateKeyPrinted).toBe(false);
    expect(Object.keys(A.json).sort()).toEqual(['algorithm', 'createdAtUtc', 'environment', 'fingerprint', 'generation', 'keyId', 'keyLabel', 'keyListEntry', 'privateKeyFile', 'privateKeyPrinted', 'publicKey', 'schema']);
    const info = signingKeyInfo(A.seed, 1); expect(info.fingerprint).toBe(A.fingerprint); expect(info.keyId).toBe(A.keyId); expect(info.publicKey).toBe(A.publicKey);
    expect(A.json.keyLabel).toBe(`ft-staging-${A.keyId}`); expect(P.json.keyLabel).toBe(`ft-production-${P.keyId}`);
    expect(A.fingerprint).not.toBe(B.fingerprint);   // each run is a fresh key
  });
  it('stderr and stdout never contain the seed; the key is never overwritten; refused inside a git work tree and without an environment', () => {
    const r = spawnSync(process.execPath, [join(TOOLS, 'gen_signing_key.mjs'), '--environment', 'staging', '--private-out', join(tmp, 'A.key')], { encoding: 'utf8' });
    expect(r.status).toBe(2); expect(r.stderr).toMatch(/REFUSED: the private key file already exists/); expect((r.stdout + r.stderr).includes(A.seed)).toBe(false);
    const inRepo = spawnSync(process.execPath, [join(TOOLS, 'gen_signing_key.mjs'), '--environment', 'staging', '--private-out', join(process.cwd(), 'leak.key')], { encoding: 'utf8' });
    expect(inRepo.status).toBe(2); expect(inRepo.stderr).toMatch(/inside a git work tree/); expect(existsSync(join(process.cwd(), 'leak.key'))).toBe(false);
    expect(spawnSync(process.execPath, [join(TOOLS, 'gen_signing_key.mjs'), '--private-out', join(tmp, 'n.key')], { encoding: 'utf8' }).status).toBe(2);
    expect(spawnSync(process.execPath, [join(TOOLS, 'gen_signing_key.mjs'), '--environment', 'test', '--private-out', join(tmp, 'n.key')], { encoding: 'utf8' }).status).toBe(2);
    expect(existsSync(join(tmp, 'n.key'))).toBe(false);
  });
  it('--check confirms a stored private key against a published fingerprint without printing it', () => {
    const ok = spawnSync(process.execPath, [join(TOOLS, 'gen_signing_key.mjs'), '--check', join(tmp, 'A.key'), '--expect-fingerprint', A.fingerprint], { encoding: 'utf8' });
    expect(ok.status).toBe(0); expect(JSON.parse(ok.stdout)).toEqual({ match: true, keyId: A.keyId, fingerprint: A.fingerprint }); expect(ok.stdout.includes(A.seed)).toBe(false);
    expect(spawnSync(process.execPath, [join(TOOLS, 'gen_signing_key.mjs'), '--check', join(tmp, 'A.key'), '--expect-fingerprint', B.fingerprint], { encoding: 'utf8' }).status).toBe(1);
  });
});

// ---- owner pack, end to end with the offline staging key A -------------------------------------------------------------------------------------------------------------
describe('owner pack: real archive, staging key provisioned as an encrypted variable, verified by the command-line verifier against keys.json', () => {
  let w: RigWorld; let zip: Buffer; let file: string; let list: string; let gen: string; const base = memPort(); const history: KeyHistoryStore = createInMemoryKeyHistoryStore();
  beforeAll(async () => {
    w = await seedExportWorld('stg', 'installation-staging-pack', { signedExport: 'ON', signing: { secrets: base.port, keyHistory: history }, extra: { extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: A.seed } } as any });
    const r = await exportBytes(w); expect(r.zip, JSON.stringify(r.open).slice(0, 300)).not.toBeNull(); zip = r.zip!; gen = genAt(zip);
    file = zipFile('pack-A.zip', zip); list = keyFile('list-A.json', listOf([entryOf(A, { validFromUtc: hours(gen, -24) }), P.entry && { ...P.entry, status: 'not_yet_published', keyId: null, fingerprint: null, validFromUtc: null }]));
  }, 600_000);

  it('customer download: the CLI verifier with the published key list and --environment staging reports VERIFIED authenticity, chain segment links VERIFIED (not ABSENT), declared coverage VERIFIED; the pinned fingerprint is the offline key', () => {
    const r = cli('verify_evidence_pack.mjs', ['--json', '--trusted-keys', list, '--environment', 'staging', '--require-authentic', file]);
    expect(r.code, r.out.slice(0, 600) + r.err).toBe(0);
    const d = r.json.dimensions;
    expect(d.AUTHENTICITY).toMatchObject({ status: 'VERIFIED', fingerprint: A.fingerprint, keyId: A.keyId, environment: 'staging', keyStanding: 'KEY_NOT_REVOKED' });
    expect(d.CHAIN_INTEGRITY.status).toBe('SEGMENT_LINKS_VERIFIED'); expect(d.CHAIN_INTEGRITY.segment.entries).toBeGreaterThanOrEqual(1);
    expect(d.DECLARED_COVERAGE.status).toBe('VERIFIED'); expect(d.FILE_INTEGRITY.status).toBe('VERIFIED');
    expect(d.SOURCE_COMPLETENESS.status).toBe('NOT_ESTABLISHED_BY_SIGNATURE');
    expect(d.DECLARED_COVERAGE.scope.signingEnvironment).toBe('staging');
  });
  it('the signed coverage manifest declares the chain segment PRESENT, pins the CHAIN head, and names the staging environment; no private material is in the archive', () => {
    const cm = JSON.parse(readZip(zip).entries.get('coverage-manifest.json')!.toString());
    const seg = cm.sections.find((s: any) => s.id === 'chainSegment'); expect(seg).toMatchObject({ status: 'PRESENT', reason: 'PRESENT' }); expect(seg.count).toBeGreaterThanOrEqual(1);
    expect(cm.pinnedHeads.some((h: any) => h.ledger === 'CHAIN' && h.count >= 1)).toBe(true);
    expect(cm.scope.declaration.signingEnvironment).toBe('staging');
    for (const [, b] of readZip(zip).entries) expect(b.includes(Buffer.from(A.seed))).toBe(false);
    const sf = JSON.parse(readZip(zip).entries.get('coverage-signature.json')!.toString()); expect(sf.signature.fingerprint).toBe(A.fingerprint);
  });
  it('a pinned single fingerprint also verifies; an unpinned verification is UNVERIFIED_KEY_PROVENANCE and --require-authentic exits 1', () => {
    expect(cli('verify_evidence_pack.mjs', ['--trusted-key-fingerprint', A.fingerprint, '--require-authentic', file]).code).toBe(0);
    const u = cli('verify_evidence_pack.mjs', ['--json', '--require-authentic', file]); expect(u.code).toBe(1); expect(u.json.dimensions.AUTHENTICITY.status).toBe('UNVERIFIED_KEY_PROVENANCE');
    expect(cli('verify_evidence_pack.mjs', ['--trusted-key-fingerprint', B.fingerprint, '--require-authentic', file]).code).toBe(1);
  });
  it('the key use is recorded in the key history with the environment label and no secret; the generated key never entered the base secret store (the owner-provisioned seed is used)', async () => {
    const h = await history.read(); expect(h.keys).toHaveLength(1); expect(h.keys[0]).toMatchObject({ keyId: A.keyId, fingerprint: A.fingerprint, environment: 'staging', revokedAtUtc: null });
    expect(JSON.stringify(h).includes(A.seed)).toBe(false); expect([...base.m.keys()]).toEqual([]);
  });
  it('environment separation: --environment production is refused for a staging pack; a key published as production cannot authenticate a staging-declared pack and a staging key cannot authenticate a production-declared pack', async () => {
    const wrongExpect = cli('verify_evidence_pack.mjs', ['--json', '--trusted-keys', list, '--environment', 'production', file]);
    expect(wrongExpect.code).toBe(1); expect(wrongExpect.json.failures.join('\n')).toMatch(/AUTH_ENVIRONMENT_MISMATCH/); expect(wrongExpect.json.dimensions.AUTHENTICITY.status).not.toMatch(/^VERIFIED/);
    // the list publishes the key under the other environment (a relabelled key list)
    const relabelled = keyFile('list-A-prod.json', listOf([entryOf(A, { environment: 'production', validFromUtc: hours(gen, -24) })]));
    const r1 = cli('verify_evidence_pack.mjs', ['--json', '--trusted-keys', relabelled, file]); expect(r1.code).toBe(1); expect(r1.json.failures.join('\n')).toMatch(/AUTH_KEY_ENVIRONMENT_MISMATCH/);
    // a production-declared pack signed by the staging key (a misconfigured deployment): rejected against the list that publishes this key as staging, and with --environment production
    const wp = await seedExportWorld('stp', 'installation-misconfigured', { signedExport: 'ON', signing: { secrets: memPort().port, keyHistory: createInMemoryKeyHistoryStore() }, extra: { signingEnvironment: 'production', extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: A.seed } } as any });
    // R77: a production label with the staging key is no longer signable at all: the guard (production flag, fingerprint approval, staging blocklist) refuses it at the source and the pack is the explicit UNSIGNED format 6
    const pz = (await exportBytes(wp)).zip!; expect(JSON.parse(readZip(pz).entries.get('coverage-signature.json')!.toString())).toMatchObject({ status: 'UNSIGNED', reason: 'SIGNING_ENVIRONMENT_UNSET' });
    const pf = zipFile('pack-prod-label-staging-key.zip', pz);
    expect(cli('verify_evidence_pack.mjs', ['--json', '--trusted-keys', list, '--environment', 'production', '--require-signed', pf]).code).toBe(1);
    // the reverse: a production-published key list entry for the production key, but the pack declares staging: mismatch
    const prodList = keyFile('list-prod-key.json', listOf([entryOf(P, { validFromUtc: hours(gen, -24) })]));
    const wq = await seedExportWorld('stq', 'installation-prodkey-stagelabel', { signedExport: 'ON', signing: { secrets: memPort().port, keyHistory: createInMemoryKeyHistoryStore() }, extra: { signingEnvironment: 'staging', extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: P.seed } } as any });
    const qf = zipFile('pack-stage-label-prod-key.zip', (await exportBytes(wq)).zip!);
    const r3 = cli('verify_evidence_pack.mjs', ['--json', '--trusted-keys', prodList, qf]); expect(r3.code).toBe(1); expect(r3.json.failures.join('\n')).toMatch(/AUTH_KEY_ENVIRONMENT_MISMATCH/);
    expect(cli('verify_evidence_pack.mjs', ['--json', '--trusted-keys', prodList, '--environment', 'staging', qf]).code).toBe(1);
  }, 600_000);
  it('relabelling the environment inside the archive breaks the signature (the label is signed)', () => {
    const f = entriesOf(zip); const cm = JSON.parse(f['coverage-manifest.json'].toString()); cm.scope.declaration.signingEnvironment = 'production'; f['coverage-manifest.json'] = Buffer.from(JSON.stringify(cm, null, 2) + '\n');
    const v = verify(rezip(f), { trustedFingerprints: [A.fingerprint] }); expect(v.ok).toBe(false); expect(v.dimensions.AUTHENTICITY.status).not.toBe('VERIFIED');
  });
  it('key validity: a pack generated before the key was valid, or after the key was retired, is rejected', () => {
    const early = parseList(listOf([entryOf(A, { validFromUtc: hours(gen, 1) })])); const e1 = verify(zip, { ...listOpts(early) }); expect(e1.ok).toBe(false); expect(e1.failures.join()).toMatch(/AUTH_KEY_NOT_YET_VALID/);
    const retired = parseList(listOf([entryOf(A, { validFromUtc: hours(gen, -48), status: 'retired', retiredAtUtc: hours(gen, -1) })])); const e2 = verify(zip, { ...listOpts(retired) }); expect(e2.ok).toBe(false); expect(e2.failures.join()).toMatch(/AUTH_KEY_RETIRED/);
  });
  it('downgrade is rejected: coverage files removed with the version lowered, an UNSIGNED substitute, and the signature file removed; flag-off packs fail --require-signed', async () => {
    const f = entriesOf(zip); delete f['coverage-manifest.json']; delete f['coverage-signature.json']; const m = JSON.parse(f['manifest.json'].toString()); m.formatVersion = 5; m.files = m.files.filter((x: any) => !x.path.startsWith('coverage-')); f['manifest.json'] = Buffer.from(JSON.stringify(m, null, 2) + '\n');
    const down = zipFile('downgraded.zip', rezip(f)); const r = cli('verify_evidence_pack.mjs', ['--json', '--trusted-keys', list, '--require-authentic', down]); expect(r.code).toBe(1);
    const g = entriesOf(zip); const sf = JSON.parse(g['coverage-signature.json'].toString()); g['coverage-signature.json'] = Buffer.from(JSON.stringify({ schema: sf.schema, status: 'UNSIGNED', reason: 'SIGNING_KEY_UNAVAILABLE', formatVersion: 6, scopeDigest: sf.scopeDigest, manifestDigest: sf.manifestDigest }, null, 2) + '\n');
    const sub = verify(rezip(g), { trustedFingerprints: [A.fingerprint], requireSigned: true }); expect(sub.ok).toBe(false);
    const off = await seedExportWorld('off', 'installation-flag-off-r76h'); const offZip = (await exportBytes(off)).zip!; expect(JSON.parse(readZip(offZip).entries.get('manifest.json')!.toString()).formatVersion).toBe(6);
    expect(cli('verify_evidence_pack.mjs', ['--trusted-keys', list, '--require-authentic', zipFile('off.zip', offZip)]).code).toBe(1);
  }, 600_000);
  it('the verifier rejects a malformed key list (exit 2), and a not_yet_published production entry trusts nothing', () => {
    const bad = keyFile('bad-list.json', { schema: 'ft.signing-key-list/1', version: 1, keys: [{ ...A.entry, fingerprint: 'zz' }] });
    expect(cli('verify_evidence_pack.mjs', ['--trusted-keys', bad, file]).code).toBe(2);
    const onlyUnpublished = keyFile('unpub.json', listOf([{ environment: 'production', status: 'not_yet_published', keyId: null, fingerprint: null, algorithm: 'Ed25519' }]));
    const r = cli('verify_evidence_pack.mjs', ['--json', '--trusted-keys', onlyUnpublished, '--require-authentic', file]); expect(r.code).toBe(1);
    const withFp = parseList(listOf([{ environment: 'production', status: 'not_yet_published', keyId: null, fingerprint: A.fingerprint, algorithm: 'Ed25519' }])); expect(withFp.ok).toBe(false);
  });
});

// ---- rotation, revocation, historical verification, failure recovery -------------------------------------------------------------------------------------------------
import { randomBytes } from 'node:crypto';
const rnd = { bytes: (n: number) => Uint8Array.from(randomBytes(n)) };
describe('rotation, historical verification and revocation over real archives', () => {
  const base = memPort(); const history = createInMemoryKeyHistoryStore();
  let w: RigWorld; let pack1: Buffer; let pack2: Buffer; let fp1: string; let fp2: string; let gen: string; let key1: string; let key2: string;
  beforeAll(async () => {
    w = await seedExportWorld('rot', 'installation-rotation', { signedExport: 'ON', signing: { secrets: base.port, keyHistory: history } });
    pack1 = (await exportBytes(w)).zip!; const store = createReceiptKeyStore(base.port, rnd); const i1 = (await store.info())!; fp1 = i1.fingerprint; key1 = i1.keyId;
    const i2 = await store.rotate(); fp2 = i2.fingerprint; key2 = i2.keyId; expect(fp2).not.toBe(fp1);
    pack2 = (await exportBytes(w)).zip!; gen = genAt(pack1);
  }, 600_000);
  const files = (name: string, ...zs: Buffer[]) => zs.map((z, i) => zipFile(`${name}-${i}.zip`, z));

  it('the new key signs new packs and the old public key stays in the key history as retired; history holds public data only', async () => {
    const h = await history.read(); expect(h.keys.map((k) => k.keyId)).toEqual([key1, key2]);
    expect(h.keys[0].retiredAtUtc).not.toBeNull(); expect(h.keys[1].retiredAtUtc).toBeNull(); expect(h.keys.every((k) => k.environment === 'staging')).toBe(true);
    expect(JSON.stringify(h)).not.toMatch(/seed|private/i);
    expect(JSON.parse(readZip(pack1).entries.get('coverage-signature.json')!.toString()).signature.keyId).toBe(key1);
    expect(JSON.parse(readZip(pack2).entries.get('coverage-signature.json')!.toString()).signature.keyId).toBe(key2);
  });
  it('rotation: BOTH packs verify with a key list that carries the retired and the active key; the old pack alone verifies with the retired key pinned (historical verification)', () => {
    const list = keyFile('rot-list.json', listOf([{ keyId: key1, algorithm: 'Ed25519', fingerprint: fp1, environment: 'staging', status: 'retired', validFromUtc: hours(gen, -48), retiredAtUtc: hours(gen, 1), revokedAtUtc: null, revocationReason: null, revocationStrict: false }, { keyId: key2, algorithm: 'Ed25519', fingerprint: fp2, environment: 'staging', status: 'active', validFromUtc: hours(gen, -48), retiredAtUtc: null, revokedAtUtc: null, revocationReason: null, revocationStrict: false }], 2));
    const [f1, f2] = files('rot', pack1, pack2);
    expect(cli('verify_evidence_pack.mjs', ['--trusted-keys', list, '--environment', 'staging', '--require-authentic', f1]).code).toBe(0);
    expect(cli('verify_evidence_pack.mjs', ['--trusted-keys', list, '--environment', 'staging', '--require-authentic', f2]).code).toBe(0);
    expect(cli('verify_evidence_pack.mjs', ['--trusted-key-fingerprint', fp1, '--require-authentic', f1]).code).toBe(0);
    const onlyNew = cli('verify_evidence_pack.mjs', ['--json', '--trusted-key-fingerprint', fp2, '--require-authentic', f1]); expect(onlyNew.code).toBe(1); expect(onlyNew.json.failures.join()).toMatch(/AUTH_KEY_NOT_TRUSTED/);
    expect(cli('verify_evidence_pack.mjs', ['--trusted-key-fingerprint', fp2, '--require-authentic', f2]).code).toBe(0);
  });
  it('revocation after the pack: VERIFIED_BUT_KEY_LATER_REVOKED with the instant; at or before the pack, or strict: KEY_REVOKED; the key list status drives it', () => {
    const entry = (o: Record<string, unknown>) => ({ keyId: key1, algorithm: 'Ed25519', fingerprint: fp1, environment: 'staging', status: 'revoked', validFromUtc: hours(gen, -48), retiredAtUtc: null, revokedAtUtc: hours(gen, 1), revocationReason: 'hygiene rotation', revocationStrict: false, ...o });
    const [f1] = files('rev', pack1);
    const later = cli('verify_evidence_pack.mjs', ['--json', '--trusted-keys', keyFile('rev-later.json', listOf([entry({})])), '--require-authentic', f1]);
    expect(later.code, later.out.slice(0, 500)).toBe(0); expect(later.json.dimensions.AUTHENTICITY).toMatchObject({ status: 'VERIFIED_BUT_KEY_LATER_REVOKED', revokedAtUtc: hours(gen, 1), keyStanding: 'VERIFIED_BUT_KEY_LATER_REVOKED' });
    const before = cli('verify_evidence_pack.mjs', ['--json', '--trusted-keys', keyFile('rev-before.json', listOf([entry({ revokedAtUtc: hours(gen, -1) })])), f1]); expect(before.code).toBe(1); expect(before.json.dimensions.AUTHENTICITY.status).toBe('KEY_REVOKED');
    const strict = cli('verify_evidence_pack.mjs', ['--json', '--trusted-keys', keyFile('rev-strict.json', listOf([entry({ revocationStrict: true, revocationReason: 'compromise' })])), f1]); expect(strict.code).toBe(1); expect(strict.json.dimensions.AUTHENTICITY.status).toBe('KEY_REVOKED');
    const noReason = parseList(listOf([entry({ revocationReason: null })])); expect(noReason.ok).toBe(false);
  });
  it('the key history exported by the app (revocation record) drives the same verdicts as the published list: the revocation is append-only and keeps the earliest instant', async () => {
    const { recordRevocation, exportKeyHistory } = await import('../../src/domain/enterprise/keyHistory');
    let h = await history.read(); h = recordRevocation(h, key1, hours(gen, 1), 'hygiene rotation', false); h = recordRevocation(h, key1, hours(gen, 5), 'later duplicate', false);
    expect(h.keys[0].revokedAtUtc).toBe(hours(gen, 1)); expect(h.keys[0].revocationReason).toBe('hygiene rotation');
    const hf = keyFile('hist.json', exportKeyHistory(h)); const [f1, f2] = files('hist', pack1, pack2);
    const r = cli('verify_evidence_pack.mjs', ['--json', '--trusted-key-fingerprint', fp1, '--trusted-key-fingerprint', fp2, '--key-history', hf, f1]); expect(r.json.dimensions.AUTHENTICITY.status).toBe('VERIFIED_BUT_KEY_LATER_REVOKED');
    expect(cli('verify_evidence_pack.mjs', ['--trusted-key-fingerprint', fp2, '--key-history', hf, '--require-authentic', f2]).code).toBe(0);
  });
});

describe('failure recovery: no partial state, explicit UNSIGNED, interrupted export', () => {
  it('signing environment not set: explicit UNSIGNED format 6 (SIGNING_ENVIRONMENT_UNSET); no key is loaded or created; --require-signed rejects', async () => {
    const b = memPort(); const h = createInMemoryKeyHistoryStore();
    const w = await seedExportWorld('noenv', 'installation-noenv', { signedExport: 'ON', signing: { secrets: b.port, keyHistory: h }, extra: { signingEnvironment: null } as any });
    const z = (await exportBytes(w)).zip!; const sf = JSON.parse(readZip(z).entries.get('coverage-signature.json')!.toString());
    expect(sf).toMatchObject({ status: 'UNSIGNED', reason: 'SIGNING_ENVIRONMENT_UNSET' }); expect([...b.m.keys()]).toEqual([]); expect((await h.read()).keys).toEqual([]);
    expect(verify(z).dimensions.AUTHENTICITY).toMatchObject({ status: 'NOT_SIGNED', reason: 'SIGNING_ENVIRONMENT_UNSET' }); expect(verify(z, { requireSigned: true }).ok).toBe(false);
    const bogus = await seedExportWorld('bogus', 'installation-bogus-env', { signedExport: 'ON', signing: { secrets: memPort().port, keyHistory: createInMemoryKeyHistoryStore() }, extra: { extraEnv: { ENTERPRISE_SIGNING_ENVIRONMENT: 'prod' }, signingEnvironment: null } as any });
    expect(JSON.parse(readZip((await exportBytes(bogus)).zip!).entries.get('coverage-signature.json')!.toString())).toMatchObject({ status: 'UNSIGNED', reason: 'SIGNING_ENVIRONMENT_UNSET' });
  }, 600_000);
  it('signing key missing or unreadable, or a malformed provisioned seed: explicit UNSIGNED SIGNING_KEY_READ_FAILED, never a silent generated key and never format 5', async () => {
    for (const [tag, extra] of [['badseed', { extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: 'not-a-seed' } }], ['badgen', { extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: A.seed, ENTERPRISE_SIGNING_SEED_GENERATION: '99' } }]] as const) {
      const b = memPort(); const w = await seedExportWorld(tag, `installation-${tag}`, { signedExport: 'ON', signing: { secrets: b.port, keyHistory: createInMemoryKeyHistoryStore() }, extra: extra as any });
      const z = (await exportBytes(w)).zip!; expect(JSON.parse(readZip(z).entries.get('manifest.json')!.toString()).formatVersion).toBe(6);
      expect(JSON.parse(readZip(z).entries.get('coverage-signature.json')!.toString())).toMatchObject({ status: 'UNSIGNED', reason: 'SIGNING_KEY_READ_FAILED' }); expect([...b.m.keys()]).toEqual([]);
    }
  }, 600_000);
  it('mid-rotation storage failure: creating the next generation fails => rotation rejected, the current key unchanged and still signs, history unchanged (no partial state); a failed cleanup of the older generation leaves one consistent highest key', async () => {
    const b = memPort(); const h = createInMemoryKeyHistoryStore();
    const w = await seedExportWorld('mid', 'installation-midrotation', { signedExport: 'ON', signing: { secrets: b.port, keyHistory: h } });
    const z1 = (await exportBytes(w)).zip!; const k1 = [...b.m.entries()]; const hv = (await h.read()).version; expect(k1).toHaveLength(1);
    const failingCreate: SecretPort = { get: (k) => b.port.get(k), createOnly: async () => { throw new Error('storage down'); }, delete: (k) => b.port.delete(k) };
    await expect(createReceiptKeyStore(failingCreate, rnd).rotate()).rejects.toThrow('RECEIPT_KEY_UNAVAILABLE');
    expect([...b.m.entries()]).toEqual(k1); expect((await h.read()).version).toBe(hv);
    const z1b = (await exportBytes(w)).zip!; expect(JSON.parse(readZip(z1b).entries.get('coverage-signature.json')!.toString()).signature.keyId).toBe(JSON.parse(readZip(z1).entries.get('coverage-signature.json')!.toString()).signature.keyId);
    const failingDelete: SecretPort = { get: (k) => b.port.get(k), createOnly: (k, v) => b.port.createOnly(k, v), delete: async () => { throw new Error('storage down'); } };
    await expect(createReceiptKeyStore(failingDelete, rnd).rotate()).rejects.toThrow('RECEIPT_KEY_UNAVAILABLE');   // reported as a failure; the new generation exists, the old one remains
    expect(b.m.size).toBe(2);
    const z2 = (await exportBytes(w)).zip!; const sig2 = JSON.parse(readZip(z2).entries.get('coverage-signature.json')!.toString()).signature; expect(sig2.generation).toBe(2);
    expect(verify(z2, { trustedFingerprints: [sig2.fingerprint] }).dimensions.AUTHENTICITY.status).toBe('VERIFIED');
  }, 600_000);
  it('key-history write failure: the export is still signed (the signature is valid), the history shows no partial entry, and the next export records the key', async () => {
    const real = createInMemoryKeyHistoryStore(); let failing = true;
    const store: KeyHistoryStore = { read: () => real.read(), compareAndSet: async (e, n) => { if (failing) throw new Error('history store down'); return real.compareAndSet(e, n); } };
    const w = await seedExportWorld('hist', 'installation-histfail', { signedExport: 'ON', signing: { secrets: memPort().port, keyHistory: store } });
    const z = (await exportBytes(w)).zip!; const sig = JSON.parse(readZip(z).entries.get('coverage-signature.json')!.toString());
    expect(sig.status).toBe('SIGNED'); expect(verify(z, { trustedFingerprints: [sig.signature.fingerprint] }).dimensions.AUTHENTICITY.status).toBe('VERIFIED');
    expect((await real.read()).keys).toEqual([]); expect((await real.read()).version).toBe(0);
    failing = false; await exportBytes(w); const h = await real.read(); expect(h.keys.map((k) => k.fingerprint)).toEqual([sig.signature.fingerprint]);
  }, 600_000);
  it('an interrupted export (page fetch aborted) leaves nothing behind: no archive and no key-store write; the retry yields the complete signed archive and the same bytes as an uninterrupted export', async () => {
    const b = memPort(); const h = createInMemoryKeyHistoryStore();
    const w = await seedExportWorld('int', 'installation-interrupted', { signedExport: 'ON', signing: { secrets: b.port, keyHistory: h }, extra: { extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: A.seed } } as any });
    const cut = await exportBytes(w, { onPage: async () => { throw new Error('connection reset'); } });
    expect(cut.zip).toBeNull(); expect(cut.out).toMatchObject({ status: 'INCOMPLETE', retryable: true });   // no archive is produced from an interrupted download
    expect([...b.m.keys()]).toEqual([]); expect((await h.read()).keys.length).toBeLessThanOrEqual(1);
    const ok1 = (await exportBytes(w)).zip!; const ok2 = (await exportBytes(w)).zip!;
    expect(ok1.equals(ok2)).toBe(true); expect(verify(ok1, { trustedFingerprints: [A.fingerprint], expectEnvironment: 'staging' }).dimensions.AUTHENTICITY.status).toBe('VERIFIED');
  }, 600_000);
});

// ---- delegated scoped extract, command-line verifier ---------------------------------------------------------------------------------------------------------------------
describe('delegated scoped extract: signed by the staging key, verified by tools/verify_scoped_extract.mjs', () => {
  const CLASSES = ['SNAPSHOTS', 'PACKS'];
  let w: RigWorld; let extract: Buffer; let ef: string; let list: string; let gen: string;
  const asAdmin = (k: string, p: Record<string, unknown> = {}) => { w.a.transport.script = 'ADMIN'; return w.a.call(k, p, { accountId: 'SYN_admin_0001' }); };
  beforeAll(async () => {
    w = await seedExportWorld('sx', 'installation-staging-extract', { signedExport: 'ON', auditors: 'ON', signing: { secrets: memPort().port, keyHistory: createInMemoryKeyHistoryStore() }, extra: { extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: A.seed } } as any });
    const now = w.a.rt.ports.clock.nowMs();
    expect(await asAdmin('ft_auditorGrant_v1', { requestId: 'grant-request-80001', accountId: 'SYN_auditor', classes: CLASSES, exportAllowed: true, expiresAtUtc: new Date(now + 10 * 86_400_000).toISOString() })).toMatchObject({ ok: true });
    w.a.transport.script = 'NOT_ADMIN';
    const r = await exportBytes(w, { accountId: 'SYN_auditor', key: ['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'] }); w.a.transport.script = 'ADMIN';
    expect(r.zip, JSON.stringify(r.open).slice(0, 300)).not.toBeNull(); extract = r.zip!; ef = zipFile('extract.zip', extract);
    gen = JSON.parse(readZip(extract).entries.get('scoped-extract.json')!.toString()).generatedAtUtc;
    list = keyFile('extract-list.json', listOf([entryOf(A, { validFromUtc: hours(gen, -24) })]));
  }, 600_000);
  const files = () => entriesOf(extract);

  it('the CLI verifies the extract with the published key list: VERIFIED authenticity with the staging environment, file integrity VERIFIED, source completeness never claimed', () => {
    const r = cli('verify_scoped_extract.mjs', ['--json', '--trusted-keys', list, '--environment', 'staging', '--require-authentic', ef]);
    expect(r.code, r.out.slice(0, 500) + r.err).toBe(0);
    expect(r.json.dimensions.AUTHENTICITY).toMatchObject({ status: 'VERIFIED', fingerprint: A.fingerprint, environment: 'staging' }); expect(r.json.dimensions.FILE_INTEGRITY.status).toBe('VERIFIED');
    expect(r.json.dimensions.SOURCE_COMPLETENESS.status).toBe('NOT_ESTABLISHED_BY_SIGNATURE'); expect(r.json.dimensions.CHAIN_INTEGRITY.status).toBe('NOT_IN_SCOPED_EXTRACT');
    expect(cli('verify_scoped_extract.mjs', ['--trusted-key-fingerprint', A.fingerprint, '--require-authentic', ef]).code).toBe(0);
    const unpinned = cli('verify_scoped_extract.mjs', ['--json', '--require-authentic', ef]); expect(unpinned.code).toBe(1); expect(unpinned.json.dimensions.AUTHENTICITY.status).toBe('UNVERIFIED_KEY_PROVENANCE');
    expect(cli('verify_scoped_extract.mjs', ['--trusted-key-fingerprint', B.fingerprint, '--require-authentic', ef]).code).toBe(1);
    expect(cli('verify_scoped_extract.mjs', [ef, '--bogus']).code).toBe(2);
  });
  it('the CLI agrees with the library verifier (src/domain/.../scopedExtractSigning) on the same bytes, including a tampered copy', async () => {
    const { verifyScopedExtract: lib } = await import('../../src/domain/enterprise/reporting/scopedExtractSigning');
    expect(lib(files(), { trustedFingerprints: [A.fingerprint] }).ok).toBe(true); expect(verifyExtract(extract, { trustedFingerprints: [A.fingerprint] }).ok).toBe(true);
    const t = files(); t['scoped-extract.json'] = Buffer.from(t['scoped-extract.json'].toString().replace('"sections"', '"sectionz"'));
    expect(lib(t, { trustedFingerprints: [A.fingerprint] }).ok).toBe(false); expect(verifyExtract(rezip(t), { trustedFingerprints: [A.fingerprint] }).ok).toBe(false);
  });
  it('environment separation: wrong expected environment, a key published as production, a relabelled environment in the signature file, and a production-labelled extract signed by the staging key are all rejected', async () => {
    expect(cli('verify_scoped_extract.mjs', ['--json', '--trusted-keys', list, '--environment', 'production', ef]).json.failures.join()).toMatch(/AUTH_ENVIRONMENT_MISMATCH/);
    expect(cli('verify_scoped_extract.mjs', ['--json', '--trusted-keys', keyFile('xl-prod.json', listOf([entryOf(A, { environment: 'production', validFromUtc: hours(gen, -24) })])), ef]).json.failures.join()).toMatch(/AUTH_KEY_ENVIRONMENT_MISMATCH/);
    const f = files(); const sf = JSON.parse(f['coverage-signature.json'].toString()); sf.environment = 'production'; f['coverage-signature.json'] = Buffer.from(JSON.stringify(sf, null, 2) + '\n');
    const rel = verifyExtract(rezip(f), { trustedFingerprints: [A.fingerprint] }); expect(rel.ok).toBe(false); expect(rel.failures.join()).toMatch(/FILES_DIFFER_FROM_SIGNED_SET/);
    const wp = await seedExportWorld('sxp', 'installation-extract-prodlabel', { signedExport: 'ON', auditors: 'ON', signing: { secrets: memPort().port, keyHistory: createInMemoryKeyHistoryStore() }, extra: { signingEnvironment: 'production', extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: A.seed } } as any });
    wp.a.transport.script = 'ADMIN'; const now = wp.a.rt.ports.clock.nowMs();
    expect(await wp.a.call('ft_auditorGrant_v1', { requestId: 'grant-request-80002', accountId: 'SYN_auditor', classes: CLASSES, exportAllowed: true, expiresAtUtc: new Date(now + 86_400_000).toISOString() }, { accountId: 'SYN_admin_0001' })).toMatchObject({ ok: true });
    wp.a.transport.script = 'NOT_ADMIN'; const pz = (await exportBytes(wp, { accountId: 'SYN_auditor', key: ['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'] })).zip!;
    expect(JSON.parse(readZip(pz).entries.get('coverage-signature.json')!.toString())).toMatchObject({ status: 'UNSIGNED', reason: 'SIGNING_ENVIRONMENT_UNSET' });   // R77: guard refuses production label with a staging key
    const r = cli('verify_scoped_extract.mjs', ['--json', '--trusted-keys', list, '--environment', 'production', '--require-signed', zipFile('xl-prodlabel.zip', pz)]); expect(r.code).toBe(1);
  }, 600_000);
  it('rotation/revocation/validity on the extract: retired key verifies an older extract; revoked after => VERIFIED_BUT_KEY_LATER_REVOKED; revoked before or strict => KEY_REVOKED; a pack signature replayed as an extract signature fails', async () => {
    const e = (o: Record<string, unknown>) => entryOf(A, { validFromUtc: hours(gen, -24), ...o });
    expect(cli('verify_scoped_extract.mjs', ['--trusted-keys', keyFile('xr1.json', listOf([e({ status: 'retired', retiredAtUtc: hours(gen, 1) })])), '--require-authentic', ef]).code).toBe(0);
    expect(cli('verify_scoped_extract.mjs', ['--trusted-keys', keyFile('xr2.json', listOf([e({ status: 'retired', retiredAtUtc: hours(gen, -1) })])), ef]).code).toBe(1);
    const later = cli('verify_scoped_extract.mjs', ['--json', '--trusted-keys', keyFile('xr3.json', listOf([e({ status: 'revoked', revokedAtUtc: hours(gen, 1), revocationReason: 'hygiene' })])), '--require-authentic', ef]); expect(later.code).toBe(0); expect(later.json.dimensions.AUTHENTICITY).toMatchObject({ status: 'VERIFIED_BUT_KEY_LATER_REVOKED', revokedAtUtc: hours(gen, 1) });
    expect(cli('verify_scoped_extract.mjs', ['--json', '--trusted-keys', keyFile('xr4.json', listOf([e({ status: 'revoked', revokedAtUtc: hours(gen, -1), revocationReason: 'hygiene' })])), ef]).json.dimensions.AUTHENTICITY.status).toBe('KEY_REVOKED');
    expect(cli('verify_scoped_extract.mjs', ['--json', '--trusted-keys', keyFile('xr5.json', listOf([e({ status: 'revoked', revokedAtUtc: hours(gen, 1), revocationReason: 'compromise', revocationStrict: true })])), ef]).json.dimensions.AUTHENTICITY.status).toBe('KEY_REVOKED');
    expect(cli('verify_scoped_extract.mjs', ['--trusted-keys', keyFile('xr6.json', listOf([e({ validFromUtc: hours(gen, 1) })])), ef]).code).toBe(1);
    const { signPackCoverage } = await import('../../src/domain/enterprise/signingPurpose'); const f = files(); const sf = JSON.parse(f['coverage-signature.json'].toString());
    sf.signature = signPackCoverage(sf.filesDigest, sf.scopeDigest, A.seed, 1); f['coverage-signature.json'] = Buffer.from(JSON.stringify(sf, null, 2) + '\n');
    expect(verifyExtract(rezip(f), { trustedFingerprints: [A.fingerprint] }).ok).toBe(false);
  });
  it('tamper and downgrade are rejected: edit, section removal, signature removal, UNSIGNED substitute, another installation', () => {
    const pin = { trustedFingerprints: [A.fingerprint], requireSigned: true };
    const edit = files(); edit['README.txt'] = Buffer.from(edit['README.txt'].toString() + 'x'); expect(verifyExtract(rezip(edit), pin).ok).toBe(false);
    const nosig = files(); delete nosig['coverage-signature.json']; expect(verifyExtract(rezip(nosig), pin).ok).toBe(false);
    const uns = files(); const sf = JSON.parse(uns['coverage-signature.json'].toString()); uns['coverage-signature.json'] = Buffer.from(JSON.stringify({ schema: sf.schema, status: 'UNSIGNED', reason: 'SIGNING_KEY_UNAVAILABLE', formatVersion: 1, installationDigest: sf.installationDigest, scopeDigest: sf.scopeDigest, filesDigest: sf.filesDigest }));
    expect(verifyExtract(rezip(uns), pin).ok).toBe(false);
    expect(verifyExtract(extract, { ...pin, expectInstallation: 'b'.repeat(64) }).failures.join()).toMatch(/WRONG_INSTALLATION/);
    expect(verifyExtract(extract.subarray(0, extract.length - 30), pin).ok).toBe(false);
  });
});

// ---- the published key list and its page --------------------------------------------------------------------------------------------------------------------------------
describe('docs/trust/signing-keys: keys.json and the static page', () => {
  const dir = join(process.cwd(), 'docs', 'trust', 'signing-keys');
  const json = JSON.parse(readFileSync(join(dir, 'keys.json'), 'utf8'));
  it('keys.json is a valid ft.signing-key-list/1 with a clearly labelled STAGING test entry and the production entry marked not yet published; no private material', () => {
    const p = parseList(json); expect(p.ok, JSON.stringify(p.errors)).toBe(true); expect(p.entries).toHaveLength(1); expect(p.entries[0].environment).toBe('staging');
    expect(json.keys.find((k: any) => k.environment === 'production')).toMatchObject({ status: 'not_yet_published', fingerprint: null, keyId: null });
    expect(json.keys.find((k: any) => k.environment === 'staging').label).toMatch(/^STAGING TEST ENTRY/); expect(json.notice).toMatch(/STAGING TEST ENTRY ONLY/); expect(json.publishedAtUtc).toBeNull();
    const text = readFileSync(join(dir, 'keys.json'), 'utf8');
    expect(text).not.toMatch(/seed|private(?!\s+half)|secret|BEGIN [A-Z ]*KEY/i);
    const hex = [...text.matchAll(/[0-9a-f]{64}/g)].map((m) => m[0]); const st = json.keys.find((k: any) => k.environment === 'staging');
    expect(new Set(hex)).toEqual(new Set([st.fingerprint, st.publicKey]));   // the only 64-hex values are the fingerprint and the PUBLIC key
    expect(require('node:crypto').createHash('sha256').update(Buffer.from(st.publicKey, 'hex')).digest('hex')).toBe(st.fingerprint); expect(st.keyId).toBe('rk_' + st.fingerprint.slice(0, 16));
  });
  it('the static page equals the page generated from keys.json, has no script or external resource, and states what it is not', async () => {
    const { renderPage } = await import('../../tools/gen_signing_keys_page.mjs' as string) as any;
    const html = readFileSync(join(dir, 'index.html'), 'utf8'); expect(html).toBe(renderPage(json));
    expect(html).not.toMatch(/<script|https?:\/\/|src=|<link/i); expect(html).toMatch(/STAGING TEST ENTRY ONLY/); expect(html).toMatch(/not yet published/); expect(html).toMatch(/does not prove that every source record was collected/);
    expect(cli('gen_signing_keys_page.mjs', ['--check']).code).toBe(0);
  });
  it('a published list entry cannot be silently altered: any change to the list is a different document (a counter-only discipline is documented; a duplicate key id or a bad instant is rejected)', () => {
    const dup = JSON.parse(JSON.stringify(json)); dup.keys.push({ ...dup.keys[0] }); expect(parseList(dup).errors).toContain('KEY_LIST_DUPLICATE');
    const badTime = JSON.parse(JSON.stringify(json)); badTime.keys[0].validFromUtc = 'yesterday'; expect(parseList(badTime).ok).toBe(false);
    expect(parseList({ ...json, version: 0 }).ok).toBe(false); expect(parseList({ ...json, schema: 'other' }).ok).toBe(false); expect(parseList(null).ok).toBe(false);
  });
});
