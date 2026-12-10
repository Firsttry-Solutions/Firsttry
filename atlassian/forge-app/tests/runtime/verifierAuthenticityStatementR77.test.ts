/**
 * R77 verifier authenticity statement: the offline verifier states authorship/origin from the SAME authenticity state it reports in dimensions.AUTHENTICITY.
 * Defect fixed here: AUTHORSHIP_AND_ORIGIN used to say "The pack is unsigned and nobody is attested." for every pack, including a format 6 pack whose authenticity was VERIFIED.
 * Invariant: "unsigned" / "nobody is attested" appears only for NOT_SIGNED. Every signed state states what the signature proves (the holder of the key signed this exact coverage
 * manifest) and keeps every limitation (source accuracy, source completeness, actor identity, compliance, real customer outcomes). Text and JSON outputs agree per state.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { seedExportWorld, exportBytes, rezip, type RigWorld } from '../support/runtime/signedExportRig.mts';
import { createReceiptKeyStore } from '../../src/infra/enterprise/receiptSigningKey';
import { createInMemoryKeyHistoryStore } from '../../src/infra/enterprise/keyHistoryStore';
import { buildPackV5 } from '../../src/domain/enterprise/reporting/packFormat5';
import { generateTenant } from '../support/scale/index.mts';
import { packInput } from '../support/reporting/fixtures.mts';
import { findProhibitedClaims } from '../../src/domain/enterprise/reporting/claimsGuard';

process.env.FT_VERIFY_NO_MAIN = '1';
const TOOLS = join(process.cwd(), 'tools');
const FIX = join(process.cwd(), 'tests/fixtures/legacy_compat');
const tmp = mkdtempSync(join(tmpdir(), 'ft-auth-stmt-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let mod: any; let readZip: (b: Buffer) => { entries: Map<string, Buffer> };
const entriesOf = (zip: Buffer): Record<string, Buffer> => Object.fromEntries([...readZip(zip).entries.entries()]);
const hours = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3_600_000).toISOString();
const secrets = () => { const m = new Map<string, unknown>(); return { async get(k: string) { return m.get(k); }, async createOnly(k: string, v: string) { if (m.has(k)) return false; m.set(k, v); return true; }, async delete(k: string) { m.delete(k); } }; };

interface Run { opts: Record<string, unknown>; args: string[] }
let n = 0;
/** Runs the library (JSON shape) and the CLI (--json and human-readable) on the same bytes and options, so the three outputs can be compared. */
function runAll(zip: Buffer, r: Run) {
  const file = join(tmp, `p${n++}.zip`); writeFileSync(file, zip);
  const lib = mod.verifyPack(zip, r.opts);
  const cli = (extra: string[]) => spawnSync(process.execPath, [join(TOOLS, 'verify_evidence_pack.mjs'), ...extra, ...r.args, file], { encoding: 'utf8', env: { ...process.env, FT_VERIFY_NO_MAIN: '' } });
  const j = cli(['--json']), t = cli([]);
  return { lib, json: JSON.parse(j.stdout), jsonCode: j.status, text: t.stdout, textCode: t.status };
}
const authNotVerified = (r: any) => (r.fields ? r.fields.notVerified.find((f: any) => f.id === 'AUTHORSHIP_AND_ORIGIN') : null);
const LIMITS = /source accuracy, source completeness, actor identity or entitlement, compliance status, or any real customer outcome/;
// Limitations that must survive in every successful run, whatever the authenticity state.
const KEPT = ['JIRA_STATE', 'REGULATORY_STATUS', 'ACTOR_IDENTITY_AND_ENTITLEMENT', 'DATASET_CONTENT_ACCURACY', 'RECORD_SET_COMPLETENESS'];

let signed: Buffer; let unsignedV6: Buffer; let v5: Buffer; let v2: Buffer; let fp: string; let keyId: string; let gen: string;
let on: RigWorld; let off: RigWorld;
beforeAll(async () => {
  mod = await import('../../tools/verify_evidence_pack.mjs'); readZip = mod.readZip;
  const port = secrets();
  on = await seedExportWorld('vas', 'installation-auth-statement', { signedExport: 'ON', signing: { secrets: port, keyHistory: createInMemoryKeyHistoryStore() } });
  off = await seedExportWorld('vau', 'installation-auth-statement-unsigned', { signedExport: 'ON', signing: { secrets: secrets(), keyHistory: createInMemoryKeyHistoryStore() }, extra: { signingEnvironment: null } as any });   // explicit UNSIGNED format 6 (no signing environment): the same on every lineage
  signed = (await exportBytes(on)).zip!; unsignedV6 = (await exportBytes(off)).zip!;
  expect(signed).not.toBeNull(); expect(unsignedV6).not.toBeNull();
  const info = (await createReceiptKeyStore(port, { bytes: (k: number) => new Uint8Array(k) }).info())!; fp = info.fingerprint; keyId = info.keyId;
  gen = JSON.parse(entriesOf(signed)['coverage-manifest.json'].toString()).generatedAtUtc;
  const s = packInput(generateTenant('small')); const r = buildPackV5(s.input, s.run.reader); if (!r.ok) throw new Error(r.errors.join());
  v5 = r.value.zip; v2 = readFileSync(join(FIX, 'legacy_pack_v2_e6136424.zip'));
}, 600_000);

const pin = (): Run => ({ opts: { trustedFingerprints: [fp] }, args: ['--trusted-key-fingerprint', fp] });

describe('unsigned states: the unsigned statement is correct and stays', () => {
  it.each([['historical format 2', () => v2], ['historical format 5', () => v5]] as const)('%s: NOT_SIGNED, "unsigned" and "nobody is attested", in JSON and text', (_n, pack) => {
    const o = runAll(pack(), { opts: {}, args: [] });
    for (const r of [o.lib, o.json]) {
      expect(r.ok).toBe(true); expect(r.dimensions.AUTHENTICITY.status).toBe('NOT_SIGNED');
      expect(authNotVerified(r).text).toMatch(/unsigned.*nobody is attested/); expect(r.dimensions.AUTHENTICITY.statement).toBe(authNotVerified(r).text.replace(/^Who created the pack, and that FirstTry produced it\. /, ''));
      expect(r.fields.verified.map((f: any) => f.id)).not.toContain('COVERAGE_SIGNATURE');
    }
    expect(o.text).toContain('INTEGRITY_VERIFIED'); expect(o.text).toMatch(/AUTHORSHIP_AND_ORIGIN: .*unsigned.*nobody is attested/); expect(o.text).toContain(o.json.dimensions.AUTHENTICITY.statement);
  });
  it('format 6 explicitly UNSIGNED: NOT_SIGNED carries the disclosed reason into the statement; --require-signed is still rejected', () => {
    const o = runAll(unsignedV6, { opts: {}, args: [] });
    expect(o.json.ok).toBe(true); expect(o.json.formatVersion).toBe(6); const reason = JSON.parse(entriesOf(unsignedV6)['coverage-signature.json'].toString()).reason as string; expect(reason).toMatch(/^[A-Z_]+$/);
    expect(o.json.dimensions.AUTHENTICITY).toMatchObject({ status: 'NOT_SIGNED', reason });
    expect(authNotVerified(o.json).text).toContain(`unsigned (reason: ${reason}) and nobody is attested`);
    expect(o.text).toContain(`unsigned (reason: ${reason})`);
    expect(runAll(unsignedV6, { opts: { requireSigned: true }, args: ['--require-signed'] }).json.ok).toBe(false);
  });
});

describe('signed states that pass: never "unsigned", always the proven statement and every limitation', () => {
  const cases: Array<[string, () => Run, string]> = [
    ['valid signature, no trusted key supplied (unprovenanced key)', () => ({ opts: {}, args: [] }), 'UNVERIFIED_KEY_PROVENANCE'],
    ['valid signature, trusted key pinned', pin, 'VERIFIED'],
    ['valid signature, trusted key revoked after signing', () => ({ opts: { trustedFingerprints: [fp], keyHistory: [{ keyId, fingerprint: fp, revokedAtUtc: hours(gen, 1), revocationStrict: false }] }, args: [] }), 'VERIFIED_BUT_KEY_LATER_REVOKED'],
  ];
  it.each(cases)('%s => %s (JSON, library and text agree)', (_n, mk, status) => {
    const run = mk(); if (status === 'VERIFIED_BUT_KEY_LATER_REVOKED') { const hf = join(tmp, 'hist.json'); writeFileSync(hf, JSON.stringify([(run.opts.keyHistory as any[])[0]])); run.args = ['--trusted-key-fingerprint', fp, '--key-history', hf]; }
    const o = runAll(signed, run);
    for (const r of [o.lib, o.json]) {
      expect(r.failures).toEqual([]); expect(r.ok).toBe(true); expect(r.dimensions.AUTHENTICITY.status).toBe(status);
      const st = r.dimensions.AUTHENTICITY.statement as string, a = authNotVerified(r).text as string;
      expect(a).toContain(st);
      for (const t of [st, a]) { expect(t).not.toMatch(/unsigned/i); expect(t).not.toMatch(/nobody is attested/i); expect(t).toMatch(LIMITS); expect(findProhibitedClaims(t).map((x: any) => x.rule), t).toEqual([]); }
      expect(JSON.stringify(r.fields)).not.toMatch(/unsigned/i);
      expect(r.fields.verified.map((f: any) => f.id)).toContain('COVERAGE_SIGNATURE');
      expect(r.fields.notVerified.map((f: any) => f.id)).toEqual(expect.arrayContaining(['AUTHORSHIP_AND_ORIGIN', ...KEPT]));
      expect(r.dimensions.SOURCE_COMPLETENESS.status).toBe('NOT_ESTABLISHED_BY_SIGNATURE'); expect(r.dimensions.ATTRIBUTION.status).toBe('NOT_ESTABLISHED');
    }
    expect(o.json.dimensions.AUTHENTICITY.statement).toBe(o.lib.dimensions.AUTHENTICITY.statement);
    expect(o.text).toContain('INTEGRITY_VERIFIED'); expect(o.text).not.toMatch(/unsigned|nobody is attested/i); expect(o.text).toContain(o.json.dimensions.AUTHENTICITY.statement);
    expect(o.text).toContain('AUTHENTICITY: ' + status);
    for (const id of KEPT) expect(o.text, id).toContain(id);
  });
  it('VERIFIED states what the signature proves (key holder signed this exact coverage manifest), not who the holder is', () => {
    const s = runAll(signed, pin()).json.dimensions.AUTHENTICITY.statement as string;
    expect(s).toMatch(/holder of that key signed this exact coverage manifest/); expect(s).toContain(keyId); expect(s).not.toMatch(/FirstTry produced it(?!\.)/);
  });
  it('UNVERIFIED_KEY_PROVENANCE does not claim a holder at all', () => {
    const s = runAll(signed, { opts: {}, args: [] }).json.dimensions.AUTHENTICITY.statement as string;
    expect(s).toMatch(/no trusted key fingerprint was supplied/); expect(s).not.toMatch(/holder of that key signed/);
  });
});

describe('signed states that fail: no fields, no "unsigned", the statement says authenticity is NOT established, text and JSON agree', () => {
  const sigInvalid = () => { const f = entriesOf(signed); const sf = JSON.parse(f['coverage-signature.json'].toString()); sf.signature.value = (sf.signature.value[0] === '0' ? '1' : '0') + sf.signature.value.slice(1); f['coverage-signature.json'] = Buffer.from(JSON.stringify(sf, null, 2) + '\n'); return rezip(f); };
  const cases: Array<[string, () => Buffer, () => Run, string, RegExp]> = [
    ['invalid signature', sigInvalid, pin, 'SIGNATURE_INVALID', /AUTH_SIGNATURE_INVALID|SIGNATURE_INVALID/],
    ['wrong environment expected (status is reported as FAILED with the AUTH_ code in the statement)', () => signed, () => ({ opts: { trustedFingerprints: [fp], expectEnvironment: 'production' }, args: ['--trusted-key-fingerprint', fp, '--environment', 'production'] }), 'FAILED', /AUTH_ENVIRONMENT_MISMATCH/],
    ['pinned key is a different key', () => signed, () => ({ opts: { trustedFingerprints: ['0'.repeat(64)] }, args: ['--trusted-key-fingerprint', '0'.repeat(64)] }), 'KEY_NOT_TRUSTED', /AUTH_KEY_NOT_TRUSTED/],
    ['key revoked before signing', () => signed, () => ({ opts: {}, args: [] }), 'KEY_REVOKED', /AUTH_KEY_REVOKED/],
  ];
  it.each(cases)('%s => %s', (_n, pack, mk, status, failRe) => {
    const run = mk();
    if (status === 'KEY_REVOKED') { const hf = join(tmp, 'revoked.json'); writeFileSync(hf, JSON.stringify([{ keyId, fingerprint: fp, revokedAtUtc: hours(gen, -1), revocationStrict: false }])); run.opts = { trustedFingerprints: [fp], keyHistory: JSON.parse(readFileSync(hf, 'utf8')) }; run.args = ['--trusted-key-fingerprint', fp, '--key-history', hf]; }
    const o = runAll(pack(), run);
    for (const r of [o.lib, o.json]) {
      expect(r.ok).toBe(false); expect(r.fields).toBeNull(); expect(r.failures.join('\n')).toMatch(failRe);
      expect(r.dimensions.AUTHENTICITY.status).toBe(status);
      const st = r.dimensions.AUTHENTICITY.statement as string; expect(st).toMatch(/NOT established/); expect(st).not.toMatch(/unsigned|nobody is attested/i); expect(st).toMatch(LIMITS);
    }
    if (status === 'FAILED') expect(o.json.dimensions.AUTHENTICITY.statement).toContain('AUTH_ENVIRONMENT_MISMATCH');
    expect(o.jsonCode).toBe(1); expect(o.textCode).toBe(1); expect(o.json.result).toBe('VERIFICATION_FAILED');
    expect(o.text).toContain('VERIFICATION_FAILED'); expect(o.text).toContain('AUTHENTICITY: ' + status); expect(o.text).toContain(o.json.dimensions.AUTHENTICITY.statement); expect(o.text).not.toMatch(/unsigned|nobody is attested/i);
  });
});

describe('invariant: authenticity VERIFIED* can never coexist with an "unsigned" statement anywhere in the result', () => {
  it('the constant list no longer carries a blanket "unsigned" text for AUTHORSHIP_AND_ORIGIN', () => {
    const t = mod.NOT_VERIFIED_FIELDS.find((f: any[]) => f[0] === 'AUTHORSHIP_AND_ORIGIN')[2] as string;
    expect(t).not.toMatch(/unsigned|nobody is attested/i);
  });
  it('authenticityStatement: "unsigned" is produced for NOT_SIGNED only', () => {
    for (const st of ['VERIFIED', 'VERIFIED_BUT_KEY_LATER_REVOKED', 'UNVERIFIED_KEY_PROVENANCE', 'SIGNATURE_INVALID', 'KEY_NOT_TRUSTED', 'KEY_REVOKED', 'ENVIRONMENT_MISMATCH', 'KEY_ENVIRONMENT_MISMATCH', 'KEY_NOT_YET_VALID', 'KEY_RETIRED', 'FAILED', 'NOT_ASSESSED']) expect(mod.authenticityStatement(6, { status: st, keyId: 'rk_0123456789abcdef', revokedAtUtc: '2030-01-01T00:00:00.000Z' }), st).not.toMatch(/unsigned|nobody is attested/i);
    for (const v of [2, 3, 4, 5]) expect(mod.authenticityStatement(v, { status: 'NOT_SIGNED' })).toMatch(/unsigned/);
    expect(mod.authenticityStatement(6, { status: 'NOT_SIGNED', reason: 'X' })).toMatch(/unsigned \(reason: X\)/);
  });
  it('whole-result sweep over every successful outcome: VERIFIED* / UNVERIFIED_KEY_PROVENANCE results contain no "unsigned" text in fields or dimensions', () => {
    for (const run of [pin(), { opts: {}, args: [] } as Run]) {
      const r = mod.verifyPack(signed, run.opts); expect(r.ok).toBe(true);
      expect(JSON.stringify({ fields: r.fields, dimensions: r.dimensions })).not.toMatch(/unsigned|nobody is attested/i);
    }
  });
});

describe('malformed input and unsupported / unassessed formats are never described as definitively unsigned', () => {
  const withManifest = (zip: Buffer, edit: (m: any) => void) => { const f = entriesOf(zip); const m = JSON.parse(f['manifest.json'].toString()); edit(m); f['manifest.json'] = Buffer.from(JSON.stringify(m, null, 2) + '\n'); return rezip(f); };
  const garbageManifest = () => { const f = entriesOf(v5); f['manifest.json'] = Buffer.from('{ not json'); return rezip(f); };
  const cases: Array<[string, () => Buffer]> = [
    ['random bytes (not a ZIP)', () => Buffer.from('this is not a zip archive at all')],
    ['empty input', () => Buffer.alloc(0)],
    ['truncated signed pack', () => signed.subarray(0, signed.length - 60)],
    ['manifest.json is not JSON', garbageManifest],
    ['unknown future format version 7', () => withManifest(signed, (m) => { m.formatVersion = 7; })],
    ['format version 1', () => withManifest(v5, (m) => { m.formatVersion = 1; })],
    ['format version is a string', () => withManifest(v5, (m) => { m.formatVersion = '6'; })],
  ];
  it.each(cases)('%s: AUTHENTICITY is NOT_ASSESSED (or FAILED with the assessed-nothing statement), never NOT_SIGNED, never "unsigned"', (_n, mk) => {
    for (const r of [{ opts: {}, args: [] } as Run, { opts: { requireSigned: true }, args: ['--require-signed'] } as Run]) {
      const o = runAll(mk(), r);
      for (const x of [o.lib, o.json]) {
        expect(x.ok).toBe(false); expect(x.fields).toBeNull();
        expect(x.dimensions.AUTHENTICITY.status).not.toBe('NOT_SIGNED');
        expect(x.dimensions.AUTHENTICITY.statement).toMatch(/NOT assessed/);
        expect(JSON.stringify(x.dimensions)).not.toMatch(/unsigned|nobody is attested/i);
      }
      expect(o.text).toContain('VERIFICATION_FAILED'); expect(o.text).toContain(o.json.dimensions.AUTHENTICITY.statement);
      expect(o.json.dimensions.AUTHENTICITY.statement).toBe(o.lib.dimensions.AUTHENTICITY.statement);
      if (!(r.opts as any).requireSigned) expect(o.json.dimensions.AUTHENTICITY.status).toBe('NOT_ASSESSED');
      expect(o.json.failures.filter((f: string) => /unsigned/i.test(f.replace(/^AUTH_REQUIRED_BUT_UNSIGNED/, ''))).join(), 'failure detail text').toBe('');
    }
  });
  it('authenticityStatement: unsupported or missing version is NOT_ASSESSED; supported historical formats stay NOT_SIGNED', () => {
    for (const v of [undefined, null, 0, 1, 7, '6', NaN]) expect(mod.authenticityStatement(v, { status: 'NOT_SIGNED' }), String(v)).toMatch(/NOT assessed/);
    for (const v of [2, 3, 4, 5]) expect(mod.authenticityStatement(v, undefined)).toMatch(/unsigned/);
    expect(mod.authenticityStatement(6, undefined)).toMatch(/NOT assessed/);
  });
});

describe('revoked-key wording does not claim signing-time evidence the model does not have', () => {
  it('VERIFIED_BUT_KEY_LATER_REVOKED says the signing time is the signer\'s own claim and cannot be shown to precede the revocation', () => {
    const hf = join(tmp, 'later.json'); writeFileSync(hf, JSON.stringify([{ keyId, fingerprint: fp, revokedAtUtc: hours(gen, 1), revocationStrict: false }]));
    const o = runAll(signed, { opts: {}, args: ['--trusted-key-fingerprint', fp, '--key-history', hf] });
    const st = o.json.dimensions.AUTHENTICITY.statement as string;
    expect(o.json.dimensions.AUTHENTICITY.status).toBe('VERIFIED_BUT_KEY_LATER_REVOKED');
    expect(st).toMatch(/signer's own claim/); expect(st).toMatch(/not independently timestamped/); expect(st).toMatch(/cannot show that the signing happened before the revocation/);
    expect(st).not.toMatch(/signed this exact coverage manifest before the revocation|after the pack was signed/);
  });
  it('VERIFIED and KEY_REVOKED details also call the time the signer\'s claim', () => {
    expect(runAll(signed, pin()).json.dimensions.AUTHENTICITY.statement).toMatch(/signer's own claim/);
    const hf = join(tmp, 'before.json'); writeFileSync(hf, JSON.stringify([{ keyId, fingerprint: fp, revokedAtUtc: hours(gen, -1), revocationStrict: false }]));
    const o = runAll(signed, { opts: {}, args: ['--trusted-key-fingerprint', fp, '--key-history', hf] });
    const f = o.json.failures.find((x: string) => x.startsWith('AUTH_KEY_REVOKED')) as string;
    expect(f).toMatch(/signer's own claim/); expect(f).not.toMatch(/the pack was signed at or after/);
  });
});

describe('AUTH_REQUIRED_BUT_UNSIGNED keeps its name; authenticityAssessed tells unassessed input from a genuinely unsigned pack', () => {
  it('supported unsigned packs: code present, authenticityAssessed true; signed pack: true; unreadable and unsupported: code kept for compatibility, authenticityAssessed false, detail says not assessed', () => {
    const code = (r: any) => r.failures.filter((f: string) => f.startsWith('AUTH_REQUIRED_BUT_UNSIGNED'));
    const un = mod.verifyPack(unsignedV6, { requireSigned: true }); expect(code(un).length).toBe(1); expect(un.authenticityAssessed).toBe(true); expect(code(un)[0]).toMatch(/carries no signature/);
    const h = mod.verifyPack(v5, { requireSigned: true }); expect(code(h).length).toBe(1); expect(h.authenticityAssessed).toBe(true);
    expect(mod.verifyPack(signed, pin().opts).authenticityAssessed).toBe(true);
    expect(mod.verifyPack(v2).authenticityAssessed).toBe(true);
    const f = entriesOf(v5); const m = JSON.parse(f['manifest.json'].toString()); m.formatVersion = 7; f['manifest.json'] = Buffer.from(JSON.stringify(m)); 
    for (const z of [Buffer.from('junk'), rezip(f)]) {
      const r = mod.verifyPack(z, { requireSigned: true }); expect(r.authenticityAssessed).toBe(false); expect(code(r).length).toBe(1);
      expect(code(r)[0]).toMatch(/could not be assessed/); expect(code(r)[0]).not.toMatch(/carries no signature|unsigned or historical/);
      expect(r.dimensions.AUTHENTICITY.status).not.toBe('NOT_SIGNED');
    }
    const j = runAll(Buffer.from('junk'), { opts: {}, args: [] }).json; expect(j.authenticityAssessed).toBe(false);
  });
});
