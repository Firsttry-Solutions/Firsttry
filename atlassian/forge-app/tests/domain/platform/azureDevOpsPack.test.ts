/**
 * R77: an Azure DevOps (FAKE fixtures) collection flows through the neutral contracts and the bridge into the EXISTING format 5 pack builder, and the EXISTING
 * dependency-free offline verifier (tools/verify_evidence_pack.mjs, unchanged) verifies it. Tampering is rejected. Integrity only; see the bridge's limitations.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { AzureDevOpsAdapter } from '../../../src/domain/platform/adapters/azureDevOps';
import { ORG, fakeAzdo } from '../../support/platform/azdoFixtures.mts';
import { packFromResult } from '../../support/platform/packFromBridge.mts';

process.env.FT_VERIFY_NO_MAIN = '1';
const hmac = { hmacSha256Hex: (m: string) => createHmac('sha256', 'azdo-test-secret').update(m).digest('hex') };
let verify: (b: Buffer) => { ok: boolean; failures: string[] };
let zip: Buffer; let res: any; let built: ReturnType<typeof packFromResult>;

beforeAll(async () => {
  verify = ((await import('../../../tools/verify_evidence_pack.mjs')) as any).verifyPack;
  res = await new AzureDevOpsAdapter().collect({ transport: fakeAzdo(), hmac, scope: ORG, nowUtc: '2026-12-09T12:00:00.000Z' });
  built = packFromResult(res); if (!built.pack.ok) throw new Error(built.pack.errors.join());
  zip = built.pack.value.zip;
});

describe('Azure-derived pack and the unchanged offline verifier', () => {
  it('the in-process verifier reports ok with no failures', () => { expect(verify(zip)).toMatchObject({ ok: true, failures: [] }); });
  it('the standalone verify.mjs shipped INSIDE the pack (no repo code, node built-ins only) exits 0 with INTEGRITY_VERIFIED', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xplat-')); writeFileSync(join(dir, 'p.zip'), zip);
    writeFileSync(join(dir, 'verify.mjs'), built.pack.value.files['verify.mjs']);
    const r = spawnSync('node', [join(dir, 'verify.mjs'), join(dir, 'p.zip')], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } });
    expect(r.status, r.stdout + r.stderr).toBe(0); expect(r.stdout).toMatch(/INTEGRITY_VERIFIED/);
  });
  it('the shipped verifier is byte-identical to the repository tool (unchanged)', () => {
    const tool = readFileSync(join(__dirname, '../../../tools/verify_evidence_pack.mjs'));
    expect(built.pack.value.files['verify.mjs'].equals(tool)).toBe(true);
  });
  it('carries the bridge limitation and no personal data', () => {
    expect(built.bridge.limitations[0]).toMatch(/PROTOTYPE/);
    const evidenceJson = built.pack.value.files['evidence.json'].toString('utf8');
    expect(evidenceJson).toMatch(/AZURE_DEVOPS/);
    for (const s of ['fake.user.one@example.invalid', 'Fake User One', 'Alpha Admin Person']) expect(zip.includes(Buffer.from(s))).toBe(false);
  });
  it('degraded collection stays honest: a PARTIAL source dataset yields a PARTIAL coverage and a coverage notice, still verifiable', async () => {
    const r2 = await new AzureDevOpsAdapter().collect({ transport: fakeAzdo(q => (q.dataset.startsWith('identities:') ? { status: 403, body: {} } : undefined)), hmac, scope: ORG, nowUtc: '2026-12-09T12:00:00.000Z' });
    const b2 = packFromResult(r2, 'job_xplat_0002'); if (!b2.pack.ok) throw new Error(b2.pack.errors.join());
    expect(verify(b2.pack.value.zip).ok).toBe(true);
    expect(b2.bridge.coverage.permissionSchemes).toBe('PARTIAL');
    expect(b2.pack.value.files['findings.csv'].toString('utf8')).toMatch(/COVERAGE_NOT_COMPLETE/);
  });
  it('a one-byte change in the archive is detected (sampled across the file; non-integrity zip header fields excepted as in the existing suite)', () => {
    let detected = 0; const stride = Math.max(1, Math.ceil(zip.length / 400));
    for (let i = 300; i < zip.length; i += stride) { const z = Buffer.from(zip); z[i] ^= 1; if (!verify(z).ok) detected++; }
    expect(detected).toBeGreaterThan(300);
  });
  it('a re-hashed edit of evidence.json is rejected (manifest hash mismatch)', async () => {
    const files: Record<string, Buffer> = {}; const { readZip } = (await import('../../../tools/verify_evidence_pack.mjs')) as any;
    readZip(zip).entries.forEach((v: Buffer, k: string) => { files[k] = v; });
    const { makeDeterministicZip } = await import('../../../src/zip/deterministicZip');
    files['evidence.json'] = Buffer.from(files['evidence.json'].toString('utf8').replace('AZURE_DEVOPS', 'AZURE_DEVOPX'));
    const z = Buffer.from(makeDeterministicZip(Object.keys(files).map(path => ({ path, bytes: files[path] }))));
    expect(verify(z).ok).toBe(false);
  });
});
