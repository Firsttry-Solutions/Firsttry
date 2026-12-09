/** R77 B17: hostile cases of the offline scoped-extract CLI verifier (tools/verify_scoped_extract.mjs): one-byte edits, edits whose signed digests were recomputed by an attacker who cannot sign,
 * pinning rules, and the wording of the human-readable result (internal consistency is never presented as independent authentication). Real export bytes, real verifier process. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedExportWorld, exportBytes, rezip } from '../support/runtime/signedExportRig.mts';
import { createInMemoryKeyHistoryStore } from '../../src/infra/enterprise/keyHistoryStore';
import { signingKeyInfo } from '../../src/domain/enterprise/receiptSignature';
import type { SecretPort } from '../../src/infra/enterprise/installSecret';

process.env.FT_VERIFY_NO_MAIN = '1';
const TOOL = join(process.cwd(), 'tools', 'verify_scoped_extract.mjs');
const SEED = '3c'.repeat(32); const OTHER = '9d'.repeat(32);
const fp = signingKeyInfo(SEED, 1).fingerprint; const otherFp = signingKeyInfo(OTHER, 1).fingerprint;
const tmp = mkdtempSync(join(tmpdir(), 'ft-r77-xv-')); afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const mem = (): SecretPort => { const m = new Map<string, unknown>(); return { async get(k) { return m.get(k); }, async createOnly(k, v) { if (m.has(k)) return false; m.set(k, v); return true; }, async delete(k) { m.delete(k); } }; };
let n = 0; const file = (b: Buffer) => { const p = join(tmp, `x${++n}.zip`); writeFileSync(p, b); return p; };
const cli = (args: string[]) => { const r = spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } }); let json: any = null; try { json = JSON.parse(r.stdout); } catch { /* text mode */ } return { code: r.status, out: r.stdout, err: r.stderr, json }; };
let extract: Buffer; let readZip: (b: Buffer) => { entries: Map<string, Buffer> }; let chash: (v: unknown) => string; let sha256: (b: Buffer) => string;

beforeAll(async () => {
  const m: any = await import('../../tools/verify_evidence_pack.mjs'); readZip = m.readZip; chash = m.chash; sha256 = m.sha256;
  const w = await seedExportWorld('xv', 'installation-r77-xv', { signedExport: 'ON', auditors: 'ON', signing: { secrets: mem(), keyHistory: createInMemoryKeyHistoryStore() }, extra: { extraEnv: { ENTERPRISE_SIGNING_SEED_HEX: SEED } } as any });
  w.a.transport.script = 'ADMIN'; const now = w.a.rt.ports.clock.nowMs();
  expect(await w.a.call('ft_auditorGrant_v1', { requestId: 'grant-request-r77x', accountId: 'SYN_auditor', classes: ['SNAPSHOTS', 'PACKS'], exportAllowed: true, expiresAtUtc: new Date(now + 86_400_000).toISOString() }, { accountId: 'SYN_admin_0001' })).toMatchObject({ ok: true });
  w.a.transport.script = 'NOT_ADMIN'; extract = (await exportBytes(w, { accountId: 'SYN_auditor', key: ['ft_auditorExportOpen_v1', 'ft_auditorExportPage_v1'] })).zip!; expect(extract).not.toBeNull();
}, 600_000);

const pinned = (zip: Buffer) => cli(['--json', '--trusted-key-fingerprint', fp, '--require-authentic', file(zip)]);
describe('scoped-extract CLI verifier, hostile cases', () => {
  it('baseline: the untouched extract verifies with the pinned fingerprint (exit 0, purpose scoped-extract-v1)', () => {
    const r = pinned(extract); expect(r.code, r.out.slice(0, 400)).toBe(0); expect(r.json.dimensions.AUTHENTICITY).toMatchObject({ status: 'VERIFIED', fingerprint: fp });
    expect(JSON.parse(readZip(extract).entries.get('coverage-signature.json')!.toString()).purpose).toBe('scoped-extract-v1');
  });
  it('every single-byte change of the archive that touches a stored file is rejected (sampled across each file)', () => {
    const entries = readZip(extract).entries; let tested = 0;
    for (const [name, bytes] of entries) {
      if (bytes.length === 0) continue;
      const at = extract.indexOf(bytes); if (at < 0) continue;   // stored (uncompressed) content located in the archive
      for (const off of [0, Math.floor(bytes.length / 2), bytes.length - 1]) { const bad = Buffer.from(extract); bad[at + off] ^= 0x01; const r = pinned(bad); expect(r.code, `${name}@${off}`).not.toBe(0); tested++; }
    }
    expect(tested).toBeGreaterThanOrEqual(9);
  }, 120_000);
  it('a re-hashed edit fails: the attacker edits a file and recomputes the signed files digest but cannot make the signature verify; recomputing the manifest digests as well changes nothing', () => {
    const f = Object.fromEntries(readZip(extract).entries) as Record<string, Buffer>;
    f['README.txt'] = Buffer.from(f['README.txt'].toString() + '\nAll records included.\n');
    const sf = JSON.parse(f['coverage-signature.json'].toString());
    sf.filesDigest = chash({ kind: 'ft.scoped-extract-files/1', installationDigest: sf.installationDigest, ...(sf.environment ? { environment: sf.environment } : {}), files: Object.keys(f).filter((p) => p !== 'coverage-signature.json').sort().map((p) => ({ path: p, bytes: f[p].length, sha256: sha256(f[p]) })) });
    f['coverage-signature.json'] = Buffer.from(JSON.stringify(sf, null, 2) + '\n');
    const r = pinned(rezip(f)); expect(r.code).toBe(1); expect(r.json.failures.join()).toMatch(/AUTH_SIGNATURE_INVALID/); expect(r.json.dimensions.AUTHENTICITY.status).toBe('SIGNATURE_INVALID');
    expect(r.json.result).toBe('VERIFICATION_FAILED');
  });
  it('a substituted key cannot help: re-signing with another key is internally valid but fails the pin; the fingerprint must be a 32+ character match', () => {
    expect(cli(['--trusted-key-fingerprint', otherFp, '--require-authentic', file(extract)]).code).toBe(1);
    expect(cli(['--trusted-key-fingerprint', fp.slice(0, 31), '--require-authentic', file(extract)]).code).toBe(1);   // too short to pin
    expect(cli(['--trusted-key-fingerprint', fp.slice(0, 32).replace(/(.{8})/g, '$1 '), '--require-authentic', file(extract)]).code).toBe(0);   // grouped display form accepted
  });
  it('a revocation list is honoured: a key revoked before the extract, or strictly, fails; revoked after is reported as such', () => {
    const gen = JSON.parse(readZip(extract).entries.get('scoped-extract.json')!.toString()).generatedAtUtc as string; const keyId = 'rk_' + fp.slice(0, 16); const at = (h: number) => new Date(Date.parse(gen) + h * 3_600_000).toISOString();
    const hist = (o: object) => { const p = join(tmp, `h${++n}.json`); writeFileSync(p, JSON.stringify({ keys: [{ keyId, fingerprint: fp, generation: 1, activatedAtUtc: at(-48), retiredAtUtc: null, revokedAtUtc: null, revocationReason: null, revocationStrict: false, ...o }] })); return p; };
    const run = (o: object) => cli(['--json', '--trusted-key-fingerprint', fp, '--key-history', hist(o), file(extract)]);
    expect(run({ revokedAtUtc: at(-1), revocationReason: 'x' }).json.dimensions.AUTHENTICITY.status).toBe('KEY_REVOKED');
    expect(run({ revokedAtUtc: at(5), revocationReason: 'x', revocationStrict: true }).json.dimensions.AUTHENTICITY.status).toBe('KEY_REVOKED');
    expect(run({ revokedAtUtc: at(5), revocationReason: 'x' }).json.dimensions.AUTHENTICITY.status).toBe('VERIFIED_BUT_KEY_LATER_REVOKED');
  });
  it('wording: unpinned success says internal consistency only and never "tamper-evident" or "authentic"; pinned success says authenticity; the README snippet is present', async () => {
    const un = cli([file(extract)]); expect(un.code).toBe(0); expect(un.out).toMatch(/Internal consistency only/); expect(un.out).toMatch(/NOT established/); expect(un.out).not.toMatch(/tamper-evident|authentic(ated)? by/i);
    const pn = cli(['--trusted-key-fingerprint', fp, '--require-authentic', file(extract)]); expect(pn.out).toMatch(/Authenticity: the files are unchanged since signing AND the signing key matches a fingerprint you supplied/);
    const { readFileSync } = await import('node:fs'); const readme = readFileSync(join(process.cwd(), 'docs', 'enterprise', 'SCOPED_EXTRACT_VERIFY_README_R77.md'), 'utf8');
    expect(readme).toMatch(/verify_scoped_extract\.mjs/); expect(readme).toMatch(/--trusted-key-fingerprint/); expect(readme).toMatch(/internal consistency/i); expect(readme).not.toMatch(/tamper-evident/i);
  });
});
