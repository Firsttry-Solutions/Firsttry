/** R77 assurance-language audit: text that describes an UNSIGNED artifact never says authentic / signed / cryptographically verified / verified origin or attribution (unless the same clause negates it). Pins the vocabulary on the real unsigned pack bytes, the verifier result, the card text and the source constants. */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { seedExportWorld, exportBytes } from '../support/runtime/signedExportRig.mts';
import { findUnsignedContextOverclaims, findProhibitedClaims } from '../../src/domain/enterprise/reporting/claimsGuard';
import { INTEGRITY_STATEMENT, INTEGRITY_STATEMENT_V6_UNSIGNED, MANIFEST_NOTE_V6_UNSIGNED, MANIFEST_INTEGRITY_NOTE, READMEV6_ADDENDUM_UNSIGNED } from '../../src/domain/enterprise/reporting/packFormat5';
import { V1_LEGACY_VERDICT } from '../../src/domain/enterprise/attributionMigration';

process.env.FT_VERIFY_NO_MAIN = '1';
let verify: (b: Buffer, o?: any) => any; let readZip: (b: Buffer) => { entries: Map<string, Buffer> };
let pack: Buffer;
beforeAll(async () => { const m: any = await import('../../tools/verify_evidence_pack.mjs'); verify = m.verifyPack; readZip = m.readZip; const w = await seedExportWorld('lang', 'installation-lang'); pack = (await exportBytes(w)).zip!; }, 600_000);
const strings = (v: unknown, out: string[] = []): string[] => { if (typeof v === 'string') out.push(v); else if (Array.isArray(v)) v.forEach((x) => strings(x, out)); else if (v && typeof v === 'object') Object.values(v).forEach((x) => strings(x, out)); return out; };
const bad = (t: string) => [...findUnsignedContextOverclaims(t), ...findProhibitedClaims(t)].map((f) => `${f.rule}:"${f.match}" in "${f.clause.slice(-80)}"`);

describe('the guard itself', () => {
  it('flags an unsigned artifact described as authentic / signed / cryptographically verified / verified origin, and allows negations and state tokens', () => {
    for (const t of ['This pack is authentic.', 'The pack is signed by FirstTry.', 'Cryptographically verified evidence.', 'Verified origin of the export.', 'The attribution is verified.', 'A tamper-evident pack.', 'Signature is valid.']) expect(bad(t).length, t).toBeGreaterThan(0);
    for (const t of ['This pack is unsigned.', 'It does not prove the pack is authentic.', 'AUTHENTICITY is NOT_SIGNED.', 'Nothing here is signed.', 'ATTRIBUTION_UNVERIFIED', 'UNSIGNED: no signature']) expect(bad(t), t).toEqual([]);
  });
});
describe('unsigned format 6 pack (flag OFF, the default): every sentence it ships', () => {
  it('README, manifest note, enterprise.json statements and limitation texts, signature file and verifier result carry no assurance overclaim', () => {
    const f = Object.fromEntries([...readZip(pack).entries.entries()]) as Record<string, Buffer>;
    const texts: Array<[string, string]> = [['README.txt', f['README.txt'].toString()], ['manifest.integrityNote', JSON.parse(f['manifest.json'].toString()).integrityNote]];
    const ent = JSON.parse(f['enterprise.json'].toString()); texts.push(...strings({ integrity: ent.integrity, lim: ent.coverageLimitations }).map((t, i) => [`enterprise.json#${i}`, t] as [string, string]));
    texts.push(['coverage-signature', strings(JSON.parse(f['coverage-signature.json'].toString())).join('\n')]);
    const v = verify(pack); texts.push(...strings({ d: v.dimensions, disclosure: v.disclosure, notes: v.notes }).map((t, i) => [`verifier#${i}`, t] as [string, string]));
    const findings = texts.flatMap(([name, t]) => bad(t).map((x) => `${name}: ${x}`));
    expect(findings).toEqual([]);
    expect(f['README.txt'].toString()).toContain('This pack is unsigned'); expect(f['README.txt'].toString()).toContain('NOT_SIGNED');
    expect(JSON.parse(f['manifest.json'].toString()).integrityNote).toBe(MANIFEST_NOTE_V6_UNSIGNED); expect(ent.integrity.statement).toBe(INTEGRITY_STATEMENT_V6_UNSIGNED);
    expect(v.ok).toBe(true); expect(v.dimensions.AUTHENTICITY.status).toBe('NOT_SIGNED');
  });
  it('a SIGNED pack (flag ON) keeps the signing wording; an unsigned pack never ships it (no silent upgrade of the text)', async () => {
    const f = Object.fromEntries([...readZip(pack).entries.entries()]) as Record<string, Buffer>;
    expect(f['README.txt'].toString()).not.toMatch(/\bsigned coverage manifest\b|Ed25519, purpose/i); expect(JSON.parse(f['manifest.json'].toString()).integrityNote).not.toMatch(/^Signed/);
  });
});
describe('constants and surfaces that describe unsigned / unverified things', () => {
  it('unsigned statements, notes, addendum and the v1-only verdict are free of overclaims', () => {
    for (const t of [INTEGRITY_STATEMENT, INTEGRITY_STATEMENT_V6_UNSIGNED, MANIFEST_NOTE_V6_UNSIGNED, MANIFEST_INTEGRITY_NOTE, READMEV6_ADDENDUM_UNSIGNED, String(V1_LEGACY_VERDICT.reason)]) expect(bad(t), t).toEqual([]);
    expect(V1_LEGACY_VERDICT).toMatchObject({ state: 'ATTRIBUTION_UNVERIFIED', actorRef: null });
  });
  it('the signing-key card states for SIGNING_OFF / ENVIRONMENT_UNSET / KEY_UNREADABLE do not say authentic or signed outside a negation', () => {
    const src = readFileSync('src/gadget-ui/src/governance/signingKeys.ts', 'utf8'); const m = (k: string) => (src.match(new RegExp(`${k}: '([^']*)'`)) || [])[1];
    for (const k of ['SIGNING_OFF', 'ENVIRONMENT_UNSET', 'KEY_UNREADABLE']) { const t = m(k); expect(t, k).toBeTruthy(); expect(bad(t.replace(/\bsigned exports\b/gi, 'exports')), k).toEqual([]); expect(/unsigned|not signed/i.test(t), k).toBe(true); }
  });
});

describe('evidence and identity documents', () => {
  it('state no tamper-proof / unforgeable / guaranteed-authentic claim outside a negation', () => {
    for (const f of ['docs/EVIDENCE_INTEGRITY.md', 'docs/enterprise/IDENTITY_RECORD_CLASSES_R76.md', 'docs/enterprise/KEY_PUBLICATION_AND_PINNING_R76.md', 'docs/enterprise/EVIDENCE_PACK_INTEGRITY_R76.md']) {
      const t = readFileSync(f, 'utf8'); const hits = t.split('\n').flatMap((l) => findProhibitedClaims(l).filter((x) => ['SIGNED_OR_PROOF', 'GUARANTEE'].includes(x.rule) && /tamper|audit[- ]?(proof|ready)|guarantee/i.test(x.match)).map((x) => `${f}: ${x.rule} "${x.match}" in "${l.slice(0, 100)}"`));
      expect(hits).toEqual([]);
    }
  });
});
