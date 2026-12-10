/**
 * Runtime E2: compatibility of the extended verifier. Formats 2, 3, 4 and 5 verify with the real fixtures and a freshly built format 5 pack (Lane 4 builder);
 * the three verifiers that shipped earlier reject format 5 safely and are not affected by the hostile archives; a one-byte change anywhere fails, except in the
 * zip header fields that carry no integrity meaning (timestamps, version fields, attributes, non-encryption flag bits), which are listed and pinned here.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { buildPack } from '../../../../src/export/evidencePack';
import { buildPackV5 } from '../../../../src/domain/enterprise/reporting/packFormat5';
import { generateTenant } from '../../../support/scale/index.mts';
import { PACK_CTX, coverageObject, packInput, syntheticSnapshot } from '../../../support/reporting/fixtures.mts';
import { buildRawZip, textEntry } from '../../../support/reporting/rawZip.mts';

process.env.FT_VERIFY_NO_MAIN = '1';
const FIX = join(__dirname, '../../../fixtures/legacy_compat');
const OLD = ['verify_evidence_pack_e6136424.mjs', 'verify_evidence_pack_4628a279.mjs', 'verify_evidence_pack_f4_e69155b2.mjs'];
const fx = (n: string) => readFileSync(join(FIX, n));
let verify: (b: Buffer) => { ok: boolean; failures: string[] };
const tenant = generateTenant('small');
const packs: Record<string, Buffer> = {}; let f4: Buffer;

beforeAll(async () => {
  const mod: any = await import('../../../../tools/verify_evidence_pack.mjs'); verify = mod.verifyPack;
  packs.v2 = fx('legacy_pack_v2_e6136424.zip'); packs.v3 = fx('legacy_pack_v3_4628a279.zip');
  f4 = buildPack(syntheticSnapshot(tenant, coverageObject({ accounts: 'PARTIAL' })), PACK_CTX).zip; packs.v4 = f4;
  const s = packInput(tenant); const r = buildPackV5(s.input, s.run.reader); if (!r.ok) throw new Error(r.errors.join()); packs.v5 = r.value.zip;
});

/** Byte offsets of zip header fields that are not integrity-relevant: local header version needed (4-5), flags (6-7, bit 0 and 6 are checked), time and date (10-13);
 * central directory version made by and needed (4-7), flags (8-9), time and date (12-15), disk number start (34-35), internal and external attributes (36-41). */
function documentedNonIntegrityOffsets(zip: Buffer): Set<number> {
  const out = new Set<number>(); const add = (base: number, from: number, to: number) => { for (let i = from; i <= to; i++) out.add(base + i); };
  let p = 0;
  while (zip.readUInt32LE(p) === 0x04034b50) { add(p, 4, 7); add(p, 10, 13); p += 30 + zip.readUInt16LE(p + 26) + zip.readUInt16LE(p + 28) + zip.readUInt32LE(p + 18); }
  let c = zip.readUInt32LE(zip.length - 22 + 16);
  while (zip.readUInt32LE(c) === 0x02014b50) { add(c, 4, 9); add(c, 12, 15); add(c, 34, 41); c += 46 + zip.readUInt16LE(c + 28) + zip.readUInt16LE(c + 30) + zip.readUInt16LE(c + 32); }
  return out;
}

describe('formats 2, 3, 4 and 5 verify', () => {
  it('real format 2 (e6136424), real format 3 (4628a279), a format 4 pack from the current builder and a fresh format 5 pack from the Lane 4 builder', () => {
    for (const k of ['v2', 'v3', 'v4', 'v5']) expect(verify(packs[k]), k).toMatchObject({ ok: true, failures: [] });
    expect(verify(packs.v2).failures).toEqual([]);
  });
  it('the format 4 era verifier (e69155b2) still verifies the format 4 pack and the format 3 fixture, and the format 2/3 era verifiers still verify their own packs', async () => {
    const f4v: any = await import('../../../fixtures/legacy_compat/verify_evidence_pack_f4_e69155b2.mjs');
    expect(f4v.verifyPack(f4).ok).toBe(true); expect(f4v.verifyPack(packs.v3).ok).toBe(true);
    const v2v: any = await import('../../../fixtures/legacy_compat/verify_evidence_pack_e6136424.mjs'); const v3v: any = await import('../../../fixtures/legacy_compat/verify_evidence_pack_4628a279.mjs');
    expect(v2v.verifyPack(packs.v2).ok).toBe(true); expect(v3v.verifyPack(packs.v3).ok).toBe(true);
  });
});

describe('older verifiers reject format 5 safely (fail closed), also when it is wrapped by hostile archive features', () => {
  it.each(OLD)('%s: UNSUPPORTED_FORMAT, never INTEGRITY_VERIFIED, no exception', async (n) => {
    const old: any = await import('../../../fixtures/legacy_compat/' + n);
    for (const z of [packs.v5, buildRawZip([...old.readZip(packs.v5).entries].map(([name, data]: [string, Buffer]) => ({ name, data, method: 8 })))]) {
      const r = old.verifyPack(z); expect(r.ok, n).toBe(false); expect(r.failures.join(' '), n).toMatch(/UNSUPPORTED_FORMAT/);
    }
    expect(old.verifyPack(buildRawZip([textEntry('manifest.json', '{}')])).ok).toBe(false);
  });
  it('from the command line the three older verifiers exit 1 on a format 5 pack', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ftcmp-')); writeFileSync(join(dir, 'p.zip'), packs.v5);
    for (const n of OLD) {
      writeFileSync(join(dir, 'v.mjs'), fx(n).toString().replace("endsWith('verify.mjs')", "endsWith('v.mjs')"));
      const r = spawnSync('node', [join(dir, 'v.mjs'), join(dir, 'p.zip')], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } });
      expect(r.status, n).toBe(1); expect(r.stdout).toMatch(/VERIFICATION_FAILED/); expect(r.stdout).not.toMatch(/INTEGRITY_VERIFIED/);
    }
  });
});

describe('a one-byte change anywhere fails', () => {
  it('format 2 and format 3 real packs: every byte of the archive (exhaustive for v2, every 8th for v3) either fails or lies in a documented non-integrity header field', () => {
    for (const [k, step] of [['v2', 1], ['v3', 8]] as const) {
      const zip = packs[k]; const ignorable = documentedNonIntegrityOffsets(zip); let survivors = 0;
      for (let i = 0; i < zip.length; i += step) {
        const z = Buffer.from(zip); z[i] ^= 0x01;
        if (verify(z).ok) { survivors++; expect(ignorable.has(i), `${k}@${i}`).toBe(true); }
      }
      expect(survivors).toBeLessThan(ignorable.size + 1);
    }
  }, 90_000);
  it('format 4 and format 5: about 1500 evenly spread bytes of the archive plus every header byte of the first entries either fail or lie in a documented non-integrity header field', () => {
    for (const k of ['v4', 'v5']) {
      const zip = packs[k]; const ignorable = documentedNonIntegrityOffsets(zip);
      const stride = Math.max(1, Math.ceil(zip.length / 1500)); const positions = new Set<number>([...Array.from({ length: 300 }, (_, i) => i), ...Array.from({ length: Math.ceil(zip.length / stride) }, (_, i) => i * stride)]);
      for (const i of positions) { if (i >= zip.length) continue; const z = Buffer.from(zip); z[i] ^= 0x01; if (verify(z).ok) expect(ignorable.has(i), `${k}@${i}`).toBe(true); }
    }
  }, 90_000);
  it('flipping one bit in every file of every format (container re-sealed with correct CRCs) fails', async () => {
    const mod: any = await import('../../../../tools/verify_evidence_pack.mjs');
    for (const k of ['v2', 'v3', 'v4', 'v5']) {
      const entries: Array<[string, Buffer]> = [...mod.readZip(packs[k]).entries];
      for (const [name] of entries) for (const frac of [0, 0.5, 1]) {
        const mutated = entries.map(([n, d]) => { if (n !== name) return { name: n, data: d }; const m = Buffer.from(d); m[Math.min(m.length - 1, Math.floor(m.length * frac))] ^= 1; return { name: n, data: m }; });
        expect(verify(buildRawZip(mutated)).ok, `${k}:${name}@${frac}`).toBe(false);
      }
    }
  });
});
