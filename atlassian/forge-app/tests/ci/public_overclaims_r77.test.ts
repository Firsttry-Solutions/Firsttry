/**
 * R77 claims truth: an overclaim re-introduced into the public repository documents, the claims register, the denylist or the shipped gadget text fails here.
 *
 * What is pinned (owner claim register CS2 / F1 / F2):
 *  - the snapshot chain and the evidence packs of 3.0.0 are app-computed SHA-256 integrity records in the same Forge storage as the data, unsigned: never "tamper-evident", never "independently verifiable";
 *  - signing exists in development builds only, is switched off, and no production key is published: no released version issues a signature;
 *  - the 3.0.0 deletion tool omitted 13 legacy plain-KVS families: nobody says an administrator can delete it all;
 *  - the app is read-only and reports findings to check: no "access governance".
 * Scans (sentence level; a sentence passes only when it negates or scopes the phrase): public trust and enterprise documents, procurement and marketplace documents, the Jekyll privacy and security pages,
 * the root README files and the static procurement block of the gadget. The few sentences that must name a banned phrase (a requirement title, a UI label, a list of what must not be said) are pinned below with the reason.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

const APP = join(__dirname, '../..');
const REPO = join(APP, '../..');

export const OVERCLAIMS: ReadonlyArray<{ id: string; re: RegExp }> = [
  { id: 'TAMPER_EVIDENT', re: /tamper[- ]?(?:evident|evidence|proof|resistan\w*)/i },
  { id: 'INDEPENDENTLY_VERIFIABLE', re: /independently[- ](?:verifiable|verified|authenticated|checkable)/i },
  { id: 'ACCESS_GOVERNANCE', re: /access[- ]governance/i },
  { id: 'DELETE_ALL', re: /\bdeletes? all\b|\bdeleted all\b|\badministrators? can delete\b|\bcan delete (?:it|all|your|everything)\b/i },
  { id: 'IMMUTABLE_TRAIL', re: /immutable (?:audit|ledger|record|evidence|log|trail)|append-only (?:audit|ledger|hash|event|log)/i },
  { id: 'AUDIT_READY', re: /audit[- ]ready/i },
];
const NEGATION = /\b(not|no|never|cannot|can't|without|neither|nor|isn't|doesn't|don't|must not|nothing|unsupported|withdrawn|banned|forbidden)\b/i;
export function overclaimsIn(text: string): string[] {
  const out: string[] = [];
  for (const s of text.split(/(?<=[.!?])\s+|\n+/)) for (const o of OVERCLAIMS) if (o.re.test(s) && !NEGATION.test(s)) out.push(`${o.id}: ${s.trim().slice(0, 140)}`);
  return out;
}

const walk = (d: string, skip: string[] = ['node_modules', 'stubs', 'evidence', 'generated']): string[] => readdirSync(d).flatMap((n) => {
  const p = join(d, n); return statSync(p).isDirectory() ? (skip.includes(n) ? [] : walk(p, skip)) : /\.md$/.test(n) ? [p] : [];
});
const rel = (p: string): string => relative(REPO, p).split('\\').join('/');

/** Generated requirement and competitor catalogues are excluded: their titles are requirement text (see the reading rule in TRACEABILITY_139_ROWS.md). */
const EXCLUDED = /(TRACEABILITY_MATRIX_R76|COMPETITOR_COVERAGE_R76|MUTATION_CONTROLS_R76|MUTATION_TRIAGE_R77)\.md$/;
/** Sentences that must name a banned phrase, pinned with the reason. A new entry needs a reviewed reason. */
const PINNED: ReadonlyArray<{ file: string; contains: string; reason: string }> = [
  { file: 'atlassian/forge-app/docs/enterprise/ACCESSIBILITY_CHECKLIST.md', contains: 'delete all stored evidence', reason: 'names the UI action label, not a capability claim' },
  { file: 'atlassian/forge-app/docs/enterprise/DELETION_STATES_AND_SIGNED_RECEIPTS.md', contains: 'deletes ALL secret-storage keys', reason: 'what a COMPLETE_VERIFIED_DELETION state includes, scoped to the secret registry, not hosted-proven (header)' },
  { file: 'atlassian/forge-app/docs/enterprise/REQUIREMENTS_EXTENSION_X01_X23.md', contains: 'independently verified outcomes', reason: 'requirement title (status PARTIAL), not a claim' },
  { file: 'atlassian/forge-app/docs/enterprise/THREAT_MODEL.md', contains: 'deletes all evidence and later denies it', reason: 'repudiation threat scenario' },
  { file: 'docs/MARKETPLACE_LISTING.md', contains: 'immutable audit ledger', reason: 'describes the removed earlier text' },
];
const pinned = (file: string, sentence: string): boolean => PINNED.some((p) => p.file === file && sentence.includes(p.contains));

const SCAN: string[] = [
  ...walk(join(APP, 'docs/trust')), ...walk(join(APP, 'docs/enterprise')), ...walk(join(APP, 'docs/procurement')), ...walk(join(APP, 'docs/enterprise-pack')), ...walk(join(APP, 'docs/operations')),
  ...walk(join(APP, 'marketplace')),
  ...['docs/MARKETPLACE_LISTING.md', 'docs/marketplace/submission_packet/LISTING_COPY.md', 'docs/privacy.md', 'docs/security.md', 'docs/index.md', 'README.md', 'atlassian/forge-app/README.md'].map((f) => join(REPO, f)),
].filter((p) => existsSync(p) && !EXCLUDED.test(p));

describe('public documents carry no re-introduced overclaim (sentence level)', () => {
  it('negative controls: the detector blocks the sentences that were corrected and lets scoped statements through', () => {
    for (const s of [
      'The ledger is a tamper-evident hash chain.', 'Evidence is independently verifiable.', 'Jira access governance for administrators.', 'An administrator can delete it earlier.',
      'The app deletes all stored evidence.', 'Immutable audit records protect you.', 'Generates audit-ready reports.',
    ]) expect(overclaimsIn(s), s).not.toEqual([]);
    for (const s of ['The pack is not tamper-evident.', 'Nothing here is independently verifiable.', 'The app does not provide access governance.', 'The 3.0.0 tool did not delete all stored evidence.', 'No audit-ready claim is made.'])
      expect(overclaimsIn(s), s).toEqual([]);
  });
  it('the scan covers the trust, enterprise, procurement, marketplace and README documents', () => {
    expect(SCAN.length).toBeGreaterThan(100);
    for (const f of ['atlassian/forge-app/docs/trust/EXPORT_SPEC.md', 'atlassian/forge-app/docs/enterprise/PRIVACY_ASSESSMENT_ENTERPRISE.md', 'docs/MARKETPLACE_LISTING.md', 'docs/marketplace/submission_packet/LISTING_COPY.md', 'docs/privacy.md']) expect(SCAN.map(rel)).toContain(f);
  });
  it('no scanned document makes an unscoped overclaim', () => {
    const hits: string[] = [];
    for (const p of SCAN) for (const h of overclaimsIn(readFileSync(p, 'utf8'))) if (!pinned(rel(p), h)) hits.push(`${rel(p)}: ${h}`);
    expect(hits).toEqual([]);
  });
  it('every pinned exception still exists (a stale pin is removed, not kept)', () => {
    for (const p of PINNED) expect(readFileSync(join(REPO, p.file), 'utf8').includes(p.contains), `${p.file}: ${p.contains}`).toBe(true);
  });
});

describe('claims register and denylist cover the corrected wording', () => {
  const register = readFileSync(join(APP, 'docs/trust/CLAIMS_REGISTER.md'), 'utf8');
  const row = (id: string): string => register.split('\n').find((l) => l.startsWith(`| ${id} |`)) ?? '';
  it('C007-C010 are registered with the scoped wording and an existing proof file', () => {
    expect(row('C007')).toMatch(/same Forge storage[^|]*no external anchor[^|]*no signature/);
    expect(row('C008')).toMatch(/No released version issues evidence packs with a signature/);
    expect(row('C009')).toMatch(/3\.0\.0 did not remove some legacy storage families[^|]*development builds only/);
    expect(row('C010')).toMatch(/does not enforce, approve or change access/);
    for (const id of ['C007', 'C008', 'C009', 'C010']) { const proof = row(id).split('|')[5].trim(); expect(existsSync(join(APP, proof)), `${id} proof ${proof}`).toBe(true); }
  });
  it('the register itself does not state the withdrawn claims', () => { expect(overclaimsIn(register)).toEqual([]); });
  it('the published trust pages state the version-scoped facts', () => {
    const exp = readFileSync(join(APP, 'docs/trust/EXPORT_SPEC.md'), 'utf8');
    expect(exp).toMatch(/Version 3\.0\.0 exports an evidence pack[^\n]*carries no signature/); expect(exp).toMatch(/switched off, no production key has been generated or published/);
    expect(readFileSync(join(APP, 'docs/trust/UNINSTALL_DELETION.md'), 'utf8')).toMatch(/treat deletion as partial/);
    expect(readFileSync(join(APP, 'docs/trust/PRIVACY_POLICY.md'), 'utf8')).not.toMatch(/does not provide a customer-facing function to delete/);
    expect(readFileSync(join(APP, 'docs/trust/CUSTOMER_RESPONSIBILITIES.md'), 'utf8')).not.toMatch(/does not provide a customer-facing function to delete/);
  });
  it('the denylist keeps the new pattern families and the gate rejects each re-introduced phrase', () => {
    const ids = (JSON.parse(readFileSync(join(APP, 'tools/claims_denylist.json'), 'utf8')).patterns as Array<{ id: string }>).map((p) => p.id);
    for (const id of ['TAMPER', 'SIGNING', 'IMMUTABILITY', 'INDEPENDENT_VERIFIABILITY', 'ACCESS_GOVERNANCE', 'DELETION_OVERCLAIM']) expect(ids).toContain(id);
    for (const phrase of ['Evidence is independently verifiable.', 'Jira access governance for admins.', 'An administrator can delete it earlier.', 'The tool deletes all stored evidence.', 'A tamper-evident hash chain.']) {
      const dir = mkdtempSync(join(tmpdir(), 'ft-claims-')); writeFileSync(join(dir, 'p.md'), `# Page\n\n${phrase}\n`);
      const r = spawnSync('node', [join(APP, 'tools/verify_claims_denylist.mjs'), '--artifact', dir, '--repo-root', REPO], { encoding: 'utf8' });
      expect(r.status, phrase).toBe(1);
    }
  });
});

describe('shipped gadget text', () => {
  it('the static procurement block states neither an append-only hash chain nor a governance architecture, and says what the chain is not', () => {
    const src = readFileSync(join(APP, 'src/gadget-ui/src/components/ProcurementAssurance.ts'), 'utf8');
    expect(src).not.toMatch(/append-only hash chain|Enterprise Governance Architecture|Evidence is reproducible|fail-closed: incomplete input/i);
    expect(src).toMatch(/same Forge storage as the data[\s\S]{0,200}carry no signature[\s\S]{0,100}no external anchor/);
    expect(src).toMatch(/does not enforce or change access in Jira/);
  });
});
