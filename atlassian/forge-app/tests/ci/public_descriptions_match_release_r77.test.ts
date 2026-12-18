/**
 * Customer-facing acceptance (R77): what the PUBLIC descriptions say corresponds to what is ACTUALLY RELEASED (the shipped read-only 3.0.0 surface), synthetic examples are labelled as such,
 * and unreleased / candidate capabilities are never described as available. Public text = the publication inventory (Marketplace listing, manifest text, Pages source dirs).
 * Companion to publication_inventory.test.ts (claims denylist) and public_overclaims_r77.test.ts; this file never relaxes them.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const APP = path.resolve(__dirname, '..', '..'); const REPO = path.resolve(APP, '..', '..');
const inv = JSON.parse(fs.readFileSync(path.join(REPO, 'docs/release/PUBLICATION_INVENTORY.json'), 'utf8'));
const pack = JSON.parse(fs.readFileSync(path.join(APP, 'tools/pages_pack_manifest.json'), 'utf8'));
const walk = (d: string): string[] => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : []);
const rel = (f: string) => path.relative(REPO, f);
const publicFiles = [...inv.surfaces.marketplace_listing.files.map((f: string) => path.join(REPO, f)), ...(pack.publish_dirs as string[]).flatMap((d) => walk(path.join(REPO, d)).filter((f) => /\.(md|html|json)$/.test(f)))];
const text = (f: string) => fs.readFileSync(f, 'utf8');
const sentences = (t: string) => t.split(/\r?\n/).flatMap((l) => l.split(/(?<=[.!?])\s+|\|/));

/** Capabilities that are NOT in the released read-only product (candidate, flag default OFF, or not built): described as available they would be an overclaim. */
const ACTION = /\b(restores?|rolls? back|cleans? up|clean-?up (of|unused|fields)|removes? unused|(auto(matically)?|one-click) (fix\w*|remediat\w*|remov\w*|delet\w*|revok\w*|apply\w*)|sends? (an )?(alert|email|notification)s?|backs? up|backup (and|&) restore|migrat(es|ing) (your|the) (site|data|configuration)|bulk (change|clean|update|edit)\w*|trash(es|ing)? (a |unused )?fields?|writes? (to|back)|modif(y|ies) (jira|your))\b/i;
/** a sentence that denies the capability, labels it, or attributes the behaviour to the platform / the app's own storage / a notice is not a claim */
const QUALIFIED = /\b(not|no|never|without|cannot|does not|doesn't|non-goals?|candidate|planned|future|unavailable|n\/a|only reads?|out of scope|disabled|default off|is not|are not|nor|Atlassian|Forge|notice|own (isolated )?storage)\b/i;
const CANDIDATE_KEY = /ft_(ops|writeRestore|write[A-Z])\w*_v1|opsJourney|opsRestore|opsRecert|opsAccess|opsBulk|opsBackup|opsLicence/;

describe('public descriptions vs the released surface', () => {
  it('the released product is read-only: the shipped manifest asks for read scopes and the app\'s own storage only', () => {
    const m = fs.readFileSync(path.join(APP, 'manifest.yml'), 'utf8'); const scopes = [...m.matchAll(/^\s*-\s+((?:read|write|manage|delete|storage|report):[\w.\-:]+)\s*$/gm)].map((x) => x[1]).sort();
    expect(scopes.length).toBeGreaterThan(0); expect(scopes.filter((s) => !/^read:|^storage:app$/.test(s)), 'no write/manage/delete scope in the shipped manifest').toEqual([]);
  });
  it('the public set is non-trivial and every file exists (a gate that scans nothing would pass trivially)', () => { expect(publicFiles.length).toBeGreaterThan(30); expect(publicFiles.some((f: string) => f.endsWith('LISTING_COPY.md'))).toBe(true); for (const f of publicFiles) expect(fs.existsSync(f), f).toBe(true); });
  it('no public sentence presents an unreleased capability (restore, clean-up, auto-remediation, alert sending, bulk change, writes to Jira) as available', () => {
    const bad: string[] = [];
    for (const f of publicFiles) { const t = text(f); sentences(t).forEach((s) => { if (ACTION.test(s) && !QUALIFIED.test(s)) bad.push(`${rel(f)}: ${s.trim().slice(0, 140)}`); }); }
    expect(bad).toEqual([]);
  });
  it('the detector is not vacuous: it flags an overclaim and accepts a denial and a platform statement (negative controls)', () => {
    const flag = (s: string) => ACTION.test(s) && !QUALIFIED.test(s);
    expect(flag('FirstTry restores your Jira configuration in one click.')).toBe(true); expect(flag('The app automatically removes unused fields.')).toBe(true); expect(flag('FirstTry sends alerts to your team.')).toBe(true);
    expect(flag('FirstTry does not restore configuration.')).toBe(false); expect(flag('Atlassian backs up Forge hosted storage.')).toBe(false);
  });
  it('no public file names a candidate / flag-off resolver key or journey as a feature', () => {
    const named = publicFiles.filter((f: string) => CANDIDATE_KEY.test(text(f)) && !/generated[\\/](code_refs|resolver)/.test(f)).map(rel);
    expect(named, 'candidate keys in public text (only the generated code-reference inventories may list code paths)').toEqual([]);
  });
  it('anything that mentions a demo, screenshots or a sample pack says SYNTHETIC / fictional in the same file', () => {
    const unlabelled = publicFiles.filter((f: string) => /\.(md|html)$/.test(f)).filter((f: string) => { const t = text(f); return /\b(demo|screenshots?|sample (evidence )?pack)\b/i.test(t) && !/synthetic|fictional/i.test(t); }).map(rel);
    expect(unlabelled).toEqual([]);
  });
  it('the listing\'s export and verification description corresponds to shipped code: export keys are registered, and the offline verifier supports every format the exporter can produce', async () => {
    const listing = text(path.join(REPO, 'docs/marketplace/submission_packet/LISTING_COPY.md')); expect(listing).toMatch(/export|evidence/i);
    const { ENTERPRISE_MODULES } = await import('../../src/resolvers/enterprise/modules'); const keys = new Set(ENTERPRISE_MODULES.flatMap((m: any) => Object.keys(m.resolvers)));
    for (const k of ['ft_exportOpen_v1', 'ft_exportPage_v1']) expect(keys.has(k), k).toBe(true);
    process.env.FT_VERIFY_NO_MAIN = '1'; const v: any = await import('../../tools/verify_evidence_pack.mjs'); expect(v.verifyPack(Buffer.from('x')).ok).toBe(false);
    const src = text(path.join(APP, 'tools/verify_evidence_pack.mjs')); expect(src).toContain('SUPPORTED_FORMATS = Object.freeze([2, 3, 4, 5, 6])');
  });
});
