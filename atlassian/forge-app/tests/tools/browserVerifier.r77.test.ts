/**
 * Browser-runnable offline verifier (R77): tools/browser_verifier/offline-verifier.html, GENERATED from tools/verify_evidence_pack.mjs plus a pure-JS shim of the four Node primitives it uses.
 * The page script runs here inside a node vm (no DOM beyond a stub, no Node globals handed over except the platform text codecs), against packs of formats 2, 3, 4, 5, 6 (signed and unsigned):
 *  - the result equals the shipped Node verifier's result field for field; every pack passes; a flipped byte fails in every format (several positions); an unknown format is reported as NOT CHECKED with a distinct message.
 *  - the shim primitives equal the Node ones (SHA-256, inflate, Ed25519 incl. rejection of a changed message, signature, key or an out-of-range S).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash, generateKeyPairSync, sign as edSign, randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { buildBrowserVerifier } from '../../tools/gen_browser_verifier.mjs';
import { buildPack } from '../../src/export/evidencePack';
import { buildPackV5 } from '../../src/domain/enterprise/reporting/packFormat5';
import { generateTenant } from '../support/scale/index.mts';
import { PACK_CTX, coverageObject, packInput, syntheticSnapshot } from '../support/reporting/fixtures.mts';
import { seedExportWorld, exportBytes } from '../support/runtime/signedExportRig.mts';
import { createInMemoryKeyHistoryStore } from '../../src/infra/enterprise/keyHistoryStore';

process.env.FT_VERIFY_NO_MAIN = '1';
const FIX = join(process.cwd(), 'tests/fixtures/legacy_compat');
const HTML_PATH = join(process.cwd(), 'tools/browser_verifier/offline-verifier.html');
const secrets = () => { const m = new Map<string, unknown>(); return { async get(k: string) { return m.get(k); }, async createOnly(k: string, v: string) { if (m.has(k)) return false; m.set(k, v); return true; }, async delete(k: string) { m.delete(k); } }; };

/** A stub DOM that records what the page would show (no layout, no events). */
function loadPage() {
  const html = readFileSync(HTML_PATH, 'utf8'); const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1];
  const shown: Array<{ tag: string; textContent: string; className: string }> = [];
  const mk = (tag: string) => { const e: any = { tag, textContent: '', className: '', children: [], hidden: true, classList: { add() {}, remove() {} }, addEventListener() {}, click() {}, get firstChild() { return this.children[0] ?? null; }, appendChild(c: any) { this.children.push(c); shown.push(c); return c; }, removeChild(c: any) { this.children.splice(this.children.indexOf(c), 1); return c; } }; return e; };
  const els: Record<string, any> = {}; const win: any = {};
  const ctx = { window: win, document: { getElementById: (id: string) => (els[id] ??= mk('div')), createElement: mk }, TextEncoder, TextDecoder };   // no fetch, no process, no require, no Buffer
  vm.createContext(ctx); vm.runInContext(script, ctx, { filename: 'offline-verifier.html' });
  return { win, shown, result: els['result'] };
}
let page: ReturnType<typeof loadPage>; const packs: Record<string, Buffer> = {};
const asPage = (b: Buffer) => page.win.__ftVerifyPack(page.win.__ftBuffer.from(new Uint8Array(b)));
const plain = (r: any) => JSON.parse(JSON.stringify(r));
let node: any;
const flip = (b: Buffer, at: number) => { const c = Buffer.from(b); c[at] ^= 1; return c; };

beforeAll(async () => {
  node = await import('../../tools/verify_evidence_pack.mjs'); page = loadPage();
  const t = generateTenant('small');
  packs['format 2'] = readFileSync(join(FIX, 'legacy_pack_v2_e6136424.zip')); packs['format 3'] = readFileSync(join(FIX, 'legacy_pack_v3_4628a279.zip'));
  packs['format 4'] = Buffer.from(buildPack(syntheticSnapshot(t, coverageObject({ accounts: 'PARTIAL' })), PACK_CTX).zip);
  const s = packInput(t); const r = buildPackV5(s.input, s.run.reader); if (!r.ok) throw new Error(r.errors.join()); packs['format 5'] = Buffer.from(r.value.zip);
  const on = await seedExportWorld('bvs', 'browser-verifier-signed', { signedExport: 'ON', signing: { secrets: secrets(), keyHistory: createInMemoryKeyHistoryStore() } });
  const off = await seedExportWorld('bvu', 'browser-verifier-unsigned', { signedExport: 'ON', signing: { secrets: secrets(), keyHistory: createInMemoryKeyHistoryStore() }, extra: { signingEnvironment: null } as any });
  packs['format 6 signed'] = (await exportBytes(on)).zip!; packs['format 6 unsigned'] = (await exportBytes(off)).zip!;
}, 600_000);

describe('the page is generated, self-contained and offline', () => {
  it('the committed file is exactly what the generator builds from the shipped verifier (not stale, not hand edited)', () => { expect(readFileSync(HTML_PATH, 'utf8')).toBe(buildBrowserVerifier()); });
  it('no network or dynamic-code API, no external reference; a CSP that blocks all network; no dependencies', () => {
    const html = readFileSync(HTML_PATH, 'utf8'); const code = html.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(code).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts|\beval\s*\(|new Function|\bimport\s*\(|<link\b|<img\b|<iframe\b|src\s*=\s*["']?https?:|href\s*=\s*["']?https?:/);
    expect(html).toContain("connect-src 'none'"); expect(html).toContain("default-src 'none'"); expect(html).toContain("form-action 'none'"); expect(html).not.toMatch(/\brequire\(|node:|\bprocess\./);
  });
  it('wording: "matches the digests in its manifest"; no immutability, tamper-proof, guarantee or "not been modified" claim in the page text', () => {
    const own = readFileSync(join(process.cwd(), 'tools/browser_verifier/template.html'), 'utf8') + readFileSync(join(process.cwd(), 'tools/browser_verifier/ui.part'), 'utf8');
    expect(own).toContain('matches the digests in its manifest'); expect(own).not.toMatch(/not been modified|unmodified|immutab|tamper-proof|tamper-evident|guarantee|certif/i);
    expect(own).toMatch(/does not show who created the pack/);
  });
});

describe('existing public-file gates apply to the page (none weakened, no allowlist added)', () => {
  it('the claims denylist passes on the page, and the page contains no personal-data, tracking or contact string', () => {
    // the customer-facing PAGE TEXT (template + page logic) is scanned; the copied verifier code carries the shipped verifier's own statements (covered by its tests). Publishing the generated file anywhere needs an owner decision and, per the gate's design, exact allowedSentences entries.
    const dir = mkdtempSync(join(tmpdir(), 'ft-bv-')); copyFileSync(join(process.cwd(), 'tools/browser_verifier/template.html'), join(dir, 'page.html')); copyFileSync(join(process.cwd(), 'tools/browser_verifier/ui.part'), join(dir, 'page_logic.txt'));
    const r = spawnSync('node', [join(process.cwd(), 'tools/verify_claims_denylist.mjs'), '--artifact', dir, '--repo-root', join(process.cwd(), '..', '..')], { encoding: 'utf8' }); expect(r.status, r.stdout + r.stderr).toBe(0);
    const html = readFileSync(HTML_PATH, 'utf8'); expect(html).not.toMatch(/[\w.+-]+@[\w-]+\.[a-z]{2,}|analytics|gtag|googletagmanager|cookie|localStorage|sessionStorage|navigator\.sendBeacon|https?:\/\//i);
  });
});

describe('page verifier equals the shipped Node verifier on every format', () => {
  for (const name of ['format 2', 'format 3', 'format 4', 'format 5', 'format 6 signed', 'format 6 unsigned']) {
    it(`${name}: passes, with the same result as the Node verifier; one flipped byte fails at several positions (and the Node verifier fails too)`, () => {
      const b = packs[name]; const p = asPage(b), n = node.verifyPack(b);
      expect(p.ok, p.failures.join()).toBe(true); expect(plain(p)).toEqual(plain(n));
      if (name.startsWith('format 6')) expect(p.formatVersion).toBe(6);
      for (const at of [0, 40, Math.floor(b.length / 4), Math.floor(b.length / 2), Math.floor((3 * b.length) / 4), b.length - 30, b.length - 1]) {
        const bad = flip(b, at); const pp = asPage(bad), nn = node.verifyPack(bad);
        expect(pp.ok, `${name} @${at}`).toBe(false); expect(nn.ok).toBe(false); expect(pp.failures).toEqual(nn.failures);
      }
    });
  }
  it('the signed format 6 pack is signature-checked by the page: the AUTHENTICITY dimension equals the Node result, and a changed manifest byte makes it fail', () => {
    const p = asPage(packs['format 6 signed']); const n = node.verifyPack(packs['format 6 signed']); expect(p.dimensions.AUTHENTICITY).toEqual(n.dimensions.AUTHENTICITY); expect(p.dimensions.AUTHENTICITY.status).not.toBe('NOT_SIGNED');
    expect(asPage(packs['format 6 unsigned']).dimensions.AUTHENTICITY.status).toBe('NOT_SIGNED');
  });
  it('a truncated pack, an empty file and a non-ZIP fail (never pass) and equal the Node result', () => {
    for (const b of [packs['format 5'].subarray(0, packs['format 5'].length - 60), Buffer.alloc(0), Buffer.from('not a zip at all')]) { const p = asPage(Buffer.from(b)), n = node.verifyPack(Buffer.from(b)); expect(p.ok).toBe(false); expect(p.failures).toEqual(n.failures); }
  });
});

/** a minimal stored (uncompressed) ZIP with one file */
function storedZip(name: string, data: Buffer): Buffer {
  const crc = (() => { let c = 0xffffffff; for (const x of data) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; } return (c ^ 0xffffffff) >>> 0; })();
  const n = Buffer.from(name); const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
  const cd = Buffer.alloc(46); cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(n.length, 28); cd.writeUInt32LE(0, 42);
  const off = lh.length + n.length + data.length; const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(cd.length + n.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([lh, n, data, cd, n, end]);
}
describe('an unknown format is NOT CHECKED, with its own message', () => {
  for (const [label, m] of [['format 7', { format: 'firsttry-evidence-pack', formatVersion: 7 }], ['format 1', { format: 'firsttry-evidence-pack', formatVersion: 1 }], ['another product', { format: 'something-else', formatVersion: 3 }]] as const) {
    it(label, () => {
      const zip = storedZip('manifest.json', Buffer.from(JSON.stringify(m))); const r = asPage(zip); expect(r.ok).toBe(false); expect(r.failures.some((f: string) => f.startsWith('UNSUPPORTED_FORMAT'))).toBe(true);
      page.shown.length = 0; page.win.__ftRender('x.zip', plain(r)); const texts = page.shown.map((s) => `${s.className}|${s.textContent}`).join('\n');
      expect(texts).toMatch(/NOT CHECKED: unsupported pack format/); expect(texts).toMatch(/formats 2, 3, 4, 5 and 6 only/); expect(texts).toMatch(/not reported as passed or as failed/); expect(texts).not.toMatch(/VERIFICATION FAILED|INTEGRITY CHECKS PASSED/);
    });
  }
  it('a failed supported-format pack shows VERIFICATION FAILED, a good one INTEGRITY CHECKS PASSED (distinct from the unknown-format message)', () => {
    page.shown.length = 0; page.win.__ftRender('bad.zip', plain(asPage(flip(packs['format 5'], 700)))); expect(page.shown.map((s) => s.textContent).join('\n')).toMatch(/VERIFICATION FAILED/);
    page.shown.length = 0; page.win.__ftRender('good.zip', plain(asPage(packs['format 5']))); const g = page.shown.map((s) => s.textContent).join('\n'); expect(g).toMatch(/INTEGRITY CHECKS PASSED/); expect(g).toMatch(/matches the digests in its manifest/); expect(g).not.toMatch(/unmodified|immutab|tamper-proof/i);
  });
});

describe('shim primitives equal the Node ones', () => {
  it('SHA-256 over many lengths, including block boundaries', () => {
    const { sha256Bytes } = page.win.__ftShim; for (const n of [0, 1, 3, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000, 70000]) { const d = randomBytes(n); expect(Buffer.from(sha256Bytes(new Uint8Array(d))).toString('hex'), String(n)).toBe(createHash('sha256').update(d).digest('hex')); }
  });
  it('inflate equals zlib for stored, fixed and dynamic blocks; the output limit is enforced with the Node error code', () => {
    const { inflateRawSync: inf } = page.win.__ftShim; const text = Buffer.from(JSON.stringify(Array.from({ length: 4000 }, (_, i) => ({ id: i, name: `field ${i % 37}`, v: [i, i * 2] }))));
    for (const [d, lvl] of [[text, 6], [text, 9], [text, 1], [text, 0], [randomBytes(5000), 6], [Buffer.alloc(0), 6], [Buffer.alloc(100000, 7), 9]] as Array<[Buffer, number]>) { const z = deflateRawSync(d, { level: lvl }); expect(Buffer.from(inf(new Uint8Array(z))).equals(d), `level ${lvl} len ${d.length}`).toBe(true); }
    const z = deflateRawSync(text); let code = ''; try { inf(new Uint8Array(z), { maxOutputLength: 100 }); } catch (e: any) { code = e.code; } expect(code).toBe('ERR_BUFFER_TOO_LARGE');
    expect(() => inf(new Uint8Array([0xff, 0xff, 0xff]))).toThrow();
  });
  it('Ed25519: valid signatures verify; a changed message, signature, key or an out-of-range S are rejected', () => {
    const { ed25519Verify } = page.win.__ftShim;
    for (let i = 0; i < 6; i++) {
      const { publicKey, privateKey } = generateKeyPairSync('ed25519'); const pk = new Uint8Array(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)); const msg = randomBytes(1 + i * 37); const sig = new Uint8Array(edSign(null, msg, privateKey));
      expect(ed25519Verify(new Uint8Array(msg), sig, pk)).toBe(true);
      const m2 = new Uint8Array(msg); m2[0] ^= 1; expect(ed25519Verify(m2, sig, pk)).toBe(false);
      const s2 = new Uint8Array(sig); s2[5] ^= 1; expect(ed25519Verify(new Uint8Array(msg), s2, pk)).toBe(false);
      const k2 = new Uint8Array(pk); k2[3] ^= 1; expect(ed25519Verify(new Uint8Array(msg), sig, k2)).toBe(false);
      const s3 = new Uint8Array(sig); for (let k = 32; k < 64; k++) s3[k] = 0xff; expect(ed25519Verify(new Uint8Array(msg), s3, pk)).toBe(false);
    }
  });
});
