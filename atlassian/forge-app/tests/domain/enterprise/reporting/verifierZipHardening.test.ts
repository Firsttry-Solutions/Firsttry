/**
 * Runtime E2: ZIP hardening of the offline verifier for ALL formats (2, 3, 4, 5). Every adversarial archive is generated deterministically in this file
 * (tests/support/reporting/rawZip.mts); no binary blobs. Legitimate packs (real fixtures, a freshly built format 4 and format 5 pack, a deflate-compressed
 * repackaging) must keep verifying, and the older verifiers must keep rejecting format 5.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { deflateRawSync } from 'zlib';
import { buildPack } from '../../../../src/export/evidencePack';
import { buildPackV5 } from '../../../../src/domain/enterprise/reporting/packFormat5';
import { generateTenant } from '../../../support/scale/index.mts';
import { PACK_CTX, coverageObject, packInput, syntheticSnapshot } from '../../../support/reporting/fixtures.mts';
import { buildRawZip, textEntry, type RawEntry } from '../../../support/reporting/rawZip.mts';

process.env.FT_VERIFY_NO_MAIN = '1';
const FIX = join(__dirname, '../../../fixtures/legacy_compat');
const fx = (n: string) => readFileSync(join(FIX, n));
let verify: (b: Buffer) => { ok: boolean; failures: string[] };
let readZip: (b: Buffer) => { entries: Map<string, Buffer>; failures: string[] };
let LIMITS: { MAX_ENTRIES: number; MAX_ENTRY_BYTES: number; MAX_TOTAL_BYTES: number; MAX_NAME_BYTES: number };
const tenant = generateTenant('small');
const packs: Record<string, Buffer> = {};
const codeOf = (f: string) => f.split(':')[0];
const rawFrom = (zip: Buffer, extra: RawEntry[] = [], method = 0): RawEntry[] => [...[...readZip(zip).entries].map(([name, data]) => ({ name, data, method })), ...extra];

beforeAll(async () => {
  const mod: any = await import('../../../../tools/verify_evidence_pack.mjs');
  verify = mod.verifyPack; readZip = mod.readZip; LIMITS = mod.ZIP_LIMITS;
  packs.v2 = fx('legacy_pack_v2_e6136424.zip'); packs.v3 = fx('legacy_pack_v3_4628a279.zip');
  packs.v4 = buildPack(syntheticSnapshot(tenant, coverageObject()), PACK_CTX).zip;
  const s = packInput(tenant); const r = buildPackV5(s.input, s.run.reader); if (!r.ok) throw new Error(r.errors.join());
  packs.v5 = r.value.zip;
});

describe('documented constants', () => {
  it('exports the limits and they are sane for the largest legitimate pack (5 datasets x 1000 chunks + manifests + base files)', () => {
    expect(LIMITS.MAX_ENTRIES).toBeGreaterThanOrEqual(5 * 1001 + 10);
    expect(LIMITS.MAX_ENTRY_BYTES).toBe(256 * 1024 * 1024);
    expect(LIMITS.MAX_TOTAL_BYTES).toBeGreaterThanOrEqual(400 * 3_400_000);
    expect(LIMITS.MAX_NAME_BYTES).toBe(255);
  });
  it('the verifier header documents them', () => {
    const src = readFileSync(join(__dirname, '../../../../tools/verify_evidence_pack.mjs'), 'utf8');
    for (const k of ['MAX_ENTRIES', 'MAX_ENTRY_BYTES', 'MAX_TOTAL_BYTES', 'MAX_NAME_BYTES']) expect(src).toContain(k);
  });
});

describe('legitimate packs keep verifying (no regression for formats 2, 3, 4, 5)', () => {
  it.each(['v2', 'v3', 'v4', 'v5'])('%s verifies', k => { expect(verify(packs[k])).toMatchObject({ ok: true, failures: [] }); });
  it.each(['v2', 'v3', 'v4', 'v5'])('%s repackaged by another tool with deflate (method 8) verifies', k => {
    const z = buildRawZip(rawFrom(packs[k], [], 8));
    expect(verify(z)).toMatchObject({ ok: true, failures: [] });
  });
});

describe('unsafe entry names are refused for every format (UNSAFE_PATH), without extracting the entry', () => {
  const bad: Array<[string, string | Buffer]> = [
    ['absolute path', '/etc/passwd'], ['windows drive letter', 'C:/x.txt'], ['drive letter without slash', 'c:x.txt'], ['backslash', 'a\\b.txt'], ['UNC style', '\\\\server\\share'],
    ['parent segment', 'a/../b.txt'], ['leading parent', '../evil.txt'], ['current-directory prefix', './README.txt'], ['current-directory segment', 'a/./b.txt'], ['double dots in a name', 'a..b'],
    ['empty segment', 'a//b.txt'], ['directory entry', 'dir/'], ['empty name', ''], ['NUL character', 'a\u0000b.txt'], ['control character', 'a\u0001b.txt'], ['DEL character', 'a\u007fb.txt'], ['newline', 'a\nb.txt'],
    ['invalid UTF-8', Buffer.from([0x61, 0xff, 0xfe, 0x62])], ['over-long name', 'a'.repeat(256)],
  ];
  for (const [label, name] of bad) for (const k of ['v2', 'v3', 'v4', 'v5']) {
    it(`${label} (${k})`, () => {
      const z = buildRawZip(rawFrom(packs[k], [{ name, data: Buffer.from('x') }]));
      const r = readZip(z);
      expect(r.failures.map(codeOf)).toContain('UNSAFE_PATH');
      expect(r.entries.size).toBe(readZip(packs[k]).entries.size);
      const v = verify(z);
      expect(v.ok).toBe(false); expect(v.failures.map(codeOf)).toContain('UNSAFE_PATH');
    });
  }
  it('a name of exactly 255 bytes is not refused by the name rule', () => {
    expect(readZip(buildRawZip([textEntry('a'.repeat(255))])).failures).toEqual([]);
  });
  it('ordinary names with dots and underscores are accepted', () => {
    expect(readZip(buildRawZip([textEntry('datasets/projectSchemeMapping/chunks/0000.json'), textEntry('.hidden'), textEntry('a.b.c_d-e')])).failures).toEqual([]);
  });
});

describe('duplicate entry names', () => {
  for (const k of ['v2', 'v3', 'v4', 'v5']) {
    it(`exact duplicate (${k})`, () => {
      const base = rawFrom(packs[k]); const z = buildRawZip([...base, { name: base[0].name, data: Buffer.from('other') }]);
      expect(readZip(z).failures.map(codeOf)).toContain('DUPLICATE_ENTRY'); expect(verify(z).ok).toBe(false);
    });
    it(`case-insensitive duplicate (${k})`, () => {
      const base = rawFrom(packs[k]); const z = buildRawZip([...base, { name: String(base[0].name).toUpperCase() === base[0].name ? String(base[0].name).toLowerCase() : String(base[0].name).toUpperCase(), data: Buffer.from('other') }]);
      expect(readZip(z).failures.map(codeOf)).toContain('DUPLICATE_ENTRY_CASE_INSENSITIVE'); expect(verify(z).ok).toBe(false);
    });
  }
  it('the first entry wins nothing: a duplicate never replaces the entry that was read first', () => {
    const z = buildRawZip([textEntry('a.txt', 'first'), textEntry('a.txt', 'second')]);
    expect(readZip(z).entries.get('a.txt')?.toString()).toBe('first');
  });
});

describe('caps on entry count and size', () => {
  it('more than MAX_ENTRIES entries: TOO_MANY_ENTRIES before any entry is parsed', () => {
    const many = Array.from({ length: LIMITS.MAX_ENTRIES + 1 }, (_, i) => textEntry(`f${i}`, ''));
    const r = readZip(buildRawZip(many));
    expect(r.failures.map(codeOf)).toEqual(['TOO_MANY_ENTRIES']); expect(r.entries.size).toBe(0);
  });
  it('exactly MAX_ENTRIES entries is accepted by the container reader', () => {
    const many = Array.from({ length: LIMITS.MAX_ENTRIES }, (_, i) => textEntry(`f${i}`, ''));
    expect(readZip(buildRawZip(many)).failures).toEqual([]);
  });
  it('a declared uncompressed size above MAX_ENTRY_BYTES is refused without inflating (ENTRY_TOO_LARGE), also for a tiny deflate bomb', () => {
    const bomb = deflateRawSync(Buffer.alloc(4 * 1024 * 1024));
    const z = buildRawZip([{ name: 'bomb.bin', data: bomb, method: 0, usize: LIMITS.MAX_ENTRY_BYTES + 1, csize: bomb.length }]);
    const r = readZip(z); expect(r.failures.map(codeOf)).toEqual(['ENTRY_TOO_LARGE']);
    const z2 = buildRawZip([{ name: 'bomb.bin', data: Buffer.alloc(4 * 1024 * 1024), method: 8, usize: LIMITS.MAX_ENTRY_BYTES + 1 }]);
    expect(readZip(z2).failures.map(codeOf)).toEqual(['ENTRY_TOO_LARGE']);
  });
  it('a stream that expands beyond its declared size is cut off and refused (ENTRY_EXPANDS_BEYOND_DECLARED_SIZE), never fully inflated', () => {
    const z = buildRawZip([{ name: 'a.bin', data: Buffer.alloc(8 * 1024 * 1024), method: 8, usize: 10 }]);
    expect(readZip(z).failures.map(codeOf)).toEqual(['ENTRY_EXPANDS_BEYOND_DECLARED_SIZE']);
  });
  it('declared sizes whose sum exceeds MAX_TOTAL_BYTES are refused up front (ARCHIVE_TOO_LARGE) even when each entry is within the entry cap', () => {
    const per = LIMITS.MAX_ENTRY_BYTES; const n = Math.ceil(LIMITS.MAX_TOTAL_BYTES / per) + 1;
    const es = Array.from({ length: n }, (_, i) => ({ name: `f${i}`, data: Buffer.from('x'), usize: per, csize: 1 }));
    const r = readZip(buildRawZip(es)); expect(r.failures.map(codeOf)).toEqual(['ARCHIVE_TOO_LARGE']); expect(r.entries.size).toBe(0);
  });
  it('a declared compressed size above the cap is refused as well', () => {
    expect(readZip(buildRawZip([{ name: 'a', data: Buffer.from('x'), csize: LIMITS.MAX_ENTRY_BYTES + 1 }])).failures.map(codeOf)).toContain('ENTRY_TOO_LARGE');
  });
});

describe('overlapping and out-of-range entry data ranges', () => {
  it('an entry whose stored size reaches into the next entry is refused (ENTRY_OVERLAP) before its data is read', () => {
    const z = buildRawZip([{ name: 'a.txt', data: Buffer.from('aaaa'), csize: 200, usize: 4 }, textEntry('b.txt', 'bbbb')]);
    expect(readZip(z).failures.map(codeOf)).toContain('ENTRY_OVERLAP');
  });
  it('an entry embedded inside another entry data (quine-style overlap) is refused', () => {
    const inner = buildRawZip([textEntry('b.txt', 'bbbb')]); const localLen = 30 + 'b.txt'.length + 4;
    const aData = inner.subarray(0, localLen);
    const aStart = 30 + 'a.txt'.length;
    const z = buildRawZip([{ name: 'a.txt', data: Buffer.from(aData) }, { name: 'b.txt', data: Buffer.from('bbbb'), lho: aStart }]);
    expect(readZip(z).failures.map(codeOf)).toContain('ENTRY_OVERLAP');
  });
  it('two central entries pointing at the same local header are refused (DUPLICATE_ENTRY or ENTRY_OVERLAP, never read twice)', () => {
    const z = buildRawZip([textEntry('a.txt'), { ...textEntry('a2.txt'), lho: 0, localName: 'a.txt' }]);
    expect(readZip(z).entries.size).toBeLessThanOrEqual(1); expect(readZip(z).failures.length).toBeGreaterThan(0);
  });
  it('an entry whose data would run past the central directory is out of range (ENTRY_OUT_OF_RANGE)', () => {
    const z = buildRawZip([{ name: 'a.txt', data: Buffer.from('aaaa'), csize: 100000, usize: 4 }]);
    expect(readZip(z).failures.map(codeOf)).toContain('ENTRY_OUT_OF_RANGE');
  });
  it('a local header offset beyond the archive is out of range', () => {
    expect(readZip(buildRawZip([{ ...textEntry('a.txt'), lho: 5_000_000 }])).failures.map(codeOf)).toContain('ENTRY_OUT_OF_RANGE');
  });
  it('a local header offset inside the central directory is out of range', () => {
    const z = buildRawZip([textEntry('a.txt')]); const cdOff = z.readUInt32LE(z.length - 22 + 16);
    expect(readZip(buildRawZip([{ ...textEntry('a.txt'), lho: cdOff }])).failures.map(codeOf)).toContain('ENTRY_OUT_OF_RANGE');
  });
  it('ranges that merely touch are fine (legitimate archives are laid out back to back)', () => {
    for (const k of ['v2', 'v3', 'v4', 'v5']) expect(readZip(packs[k]).failures, k).toEqual([]);
  });
});

describe('encrypted, zip64, multi-disk and unsupported methods fail closed with named codes', () => {
  it('encrypted entry (bit 0) and strong encryption (bit 6)', () => {
    for (const flags of [0x0801, 0x0841, 0x0001]) expect(readZip(buildRawZip([{ ...textEntry('a.txt'), flags }])).failures.map(codeOf), String(flags)).toContain('ENCRYPTED_ENTRY');
  });
  it('encrypted entries are refused in every format', () => {
    for (const k of ['v2', 'v3', 'v4', 'v5']) { const es = rawFrom(packs[k]); es[0] = { ...es[0], flags: 0x0801 }; const v = verify(buildRawZip(es)); expect(v.ok, k).toBe(false); expect(v.failures.map(codeOf)).toContain('ENCRYPTED_ENTRY'); }
  });
  it('zip64: central directory sentinel sizes, offsets, extra field 0x0001, EOCD sentinels and the zip64 locator', () => {
    const cases: Array<[string, Buffer]> = [
      ['csize sentinel', buildRawZip([{ ...textEntry('a.txt'), csize: 0xFFFFFFFF }])],
      ['usize sentinel', buildRawZip([{ ...textEntry('a.txt'), usize: 0xFFFFFFFF }])],
      ['lho sentinel', buildRawZip([{ ...textEntry('a.txt'), lho: 0xFFFFFFFF }])],
      ['extra field 0x0001', buildRawZip([{ ...textEntry('a.txt'), centralExtra: Buffer.from([0x01, 0x00, 0x08, 0x00, 1, 0, 0, 0, 0, 0, 0, 0]) }])],
      ['EOCD count sentinel', buildRawZip([textEntry('a.txt')], { eocd: { count: 0xFFFF } })],
      ['EOCD offset sentinel', buildRawZip([textEntry('a.txt')], { eocd: { cdOffset: 0xFFFFFFFF } })],
      ['EOCD size sentinel', buildRawZip([textEntry('a.txt')], { eocd: { cdSize: 0xFFFFFFFF } })],
      ['zip64 locator', buildRawZip([textEntry('a.txt')], { zip64Locator: true })],
    ];
    for (const [label, z] of cases) { expect(readZip(z).failures.map(codeOf), label).toContain('ZIP64_UNSUPPORTED'); expect(verify(z).ok, label).toBe(false); }
  });
  it('multi-disk archives are refused', () => {
    expect(readZip(buildRawZip([textEntry('a.txt')], { eocd: { disk: 1 } })).failures.map(codeOf)).toContain('ZIP_MULTIDISK_UNSUPPORTED');
    expect(readZip(buildRawZip([textEntry('a.txt')], { eocd: { cdDisk: 1 } })).failures.map(codeOf)).toContain('ZIP_MULTIDISK_UNSUPPORTED');
  });
  it('compression methods other than stored (0) and deflate (8) are UNSUPPORTED_COMPRESSION_METHOD', () => {
    for (const method of [1, 6, 9, 12, 14, 93, 99]) expect(readZip(buildRawZip([{ ...textEntry('a.txt'), method }])).failures.map(codeOf), String(method)).toContain('UNSUPPORTED_COMPRESSION_METHOD');
  });
  it('a corrupt deflate stream is ZIP_UNREADABLE, a wrong CRC is ZIP_CRC_MISMATCH', () => {
    expect(readZip(buildRawZip([{ name: 'a.txt', data: Buffer.from('abcd'), stream: Buffer.from([0xff, 0xff, 0xff, 0xff]), method: 8 }])).failures.map(codeOf)).toContain('ZIP_UNREADABLE');
    expect(readZip(buildRawZip([{ ...textEntry('a.txt'), crc: 1 }])).failures.map(codeOf)).toContain('ZIP_CRC_MISMATCH');
  });
});

describe('central directory and end-of-central-directory consistency', () => {
  it('the local header name must equal the central directory name (kept)', () => {
    const z = buildRawZip([{ name: 'a.txt', data: Buffer.from('x'), localName: 'b.txt' }]);
    expect(readZip(z).failures.join('|')).toMatch(/local header name differs from central directory for a\.txt/);
    const longer = buildRawZip([{ name: 'a.txt', data: Buffer.from('x'), localName: 'a.txtX' }]);
    expect(readZip(longer).failures.join('|')).toMatch(/local header name differs/);
  });
  it('the local header must agree with the central directory on method, encryption, CRC and sizes (unless a data descriptor is declared)', () => {
    const base = buildRawZip([textEntry('a.txt', 'hello')]);
    const flip = (off: number, to: number | Buffer) => { const z = Buffer.from(base); if (typeof to === 'number') z[off] = to; else to.copy(z, off); return z; };
    expect(readZip(flip(8, 8)).failures.join('|')).toMatch(/local header method differs/);
    expect(readZip(flip(6, 0x01)).failures.map(codeOf)).toContain('ENCRYPTED_ENTRY');
    expect(readZip(flip(14, Buffer.from([1, 2, 3, 4]))).failures.join('|')).toMatch(/local header CRC or sizes differ/);
    expect(readZip(flip(18, Buffer.from([9, 0, 0, 0]))).failures.join('|')).toMatch(/local header CRC or sizes differ/);
    expect(readZip(flip(22, Buffer.from([9, 0, 0, 0]))).failures.join('|')).toMatch(/local header CRC or sizes differ/);
    // with a data descriptor declared (bit 3) the local sizes may be zero, as streaming writers produce
    expect(readZip(flip(6, 0x08)).failures.join('|')).not.toMatch(/local header CRC or sizes differ/);
    const stream = Buffer.from(base); stream[6] = 0x08; stream.fill(0, 14, 26); expect(readZip(stream).failures).toEqual([]);
  });
  it('an entry count that disagrees with the central directory, a wrong central directory size and a comment length mismatch are ZIP_CORRUPT', () => {
    expect(readZip(buildRawZip([textEntry('a'), textEntry('b')], { eocd: { count: 3 } })).failures.map(codeOf)).toContain('ZIP_CORRUPT');
    expect(readZip(buildRawZip([textEntry('a'), textEntry('b')], { eocd: { count: 1 } })).failures.map(codeOf)).toContain('ZIP_CORRUPT');
    expect(readZip(buildRawZip([textEntry('a')], { eocd: { cdSize: 3 } })).failures.map(codeOf)).toContain('ZIP_CORRUPT');
    const sig = Buffer.from([0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(readZip(buildRawZip([textEntry('a')], { eocd: { comment: sig } })).failures.map(codeOf)).toContain('ZIP_CORRUPT');
  });
  it('a truncated or empty archive and random bytes fail without throwing', () => {
    for (const k of ['v2', 'v3', 'v4', 'v5']) for (const cut of [0, 1, 21, 22, 100, Math.floor(packs[k].length / 2), packs[k].length - 1]) { const v = verify(packs[k].subarray(0, cut)); expect(v.ok, `${k}@${cut}`).toBe(false); }
    expect(verify(Buffer.alloc(0)).ok).toBe(false);
    expect(verify(Buffer.from('PK\u0005\u0006'.repeat(10))).ok).toBe(false);
  });
});

describe('command line: hardened refusals exit 1 and never print INTEGRITY_VERIFIED', () => {
  it('prints the named code for an unsafe name and for an encrypted entry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ftzip-'));
    const src = readFileSync(join(__dirname, '../../../../tools/verify_evidence_pack.mjs'), 'utf8'); writeFileSync(join(dir, 'verify.mjs'), src);
    const bad = buildRawZip([...rawFrom(packs.v5), { name: '../x', data: Buffer.from('x') }]); writeFileSync(join(dir, 'p.zip'), bad);
    const r = spawnSync('node', [join(dir, 'verify.mjs'), join(dir, 'p.zip')], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } });
    expect(r.status).toBe(1); expect(r.stdout).toMatch(/VERIFICATION_FAILED/); expect(r.stdout).toMatch(/UNSAFE_PATH/); expect(r.stdout).not.toMatch(/INTEGRITY_VERIFIED/);
  });
});
