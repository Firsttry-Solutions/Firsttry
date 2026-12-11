/**
 * FirstTry has no ISO 27001 / SOC 2 / FedRAMP / GDPR certification or attestation of its own.
 * Runtime source must not assert one. Statements about the Atlassian platform belong in reviewed documentation, with the
 * attribution "Atlassian platform", never as application data.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

const SRC = path.resolve(__dirname, '..', '..', 'src');
// Claim phrasing only. Framework labels used to map findings to controls (e.g. 'ISO27001', 'ISO 27001' in controlMapping) are not claims.
const CLAIM = /ISO ?27001:20\d\d|(ISO ?27001|SOC ?2( Type (I|II))?)[ -](certified|audited|compliant|attested)|SOC ?2 Type (I|II)\b|FedRAMP|GDPR[ -](compliant|certified)|\bC5:2020|binding and enforced by contract/i;

function walk(d: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|js|mjs|json|html)$/.test(e.name) && !/\.(test|spec)\./.test(e.name) && !p.includes('__tests__')) out.push(p);
  }
  return out;
}

describe('no unsupported compliance claims in runtime source', () => {
  it('finds none in src/', () => {
    const hits = walk(SRC).filter((f) => CLAIM.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(SRC, f));
    expect(hits).toEqual([]);
  });
  it('the detector itself matches the claims it exists to block (negative control)', () => {
    for (const s of ['ISO 27001:2022 certified', 'ISO 27001 certified', 'SOC 2 Type II audited', 'FedRAMP Moderate', 'GDPR Compliant', 'This statement is binding and enforced by contract']) {
      expect(CLAIM.test(s)).toBe(true);
    }
  });
  it('does not flag a plain control-framework label (negative control for false positives)', () => {
    expect(CLAIM.test("framework: 'ISO 27001'")).toBe(false);
    expect(CLAIM.test("REVIEWFAIL_TO_ISO27001")).toBe(false);
  });
  it('the reviewer FAQ does not answer "GDPR compliant?" with Yes, and no src contact impersonates an Atlassian address', () => {
    const repo = path.resolve(__dirname, '..', '..', '..', '..');
    for (const f of ['docs/marketplace/MARKETPLACE_REVIEWER_FAQ.md', 'FirstTry---Audit-Evidence-for-Jira/docs/marketplace/MARKETPLACE_REVIEWER_FAQ.md']) {
      const t = fs.readFileSync(path.join(repo, f), 'utf8');
      expect(/GDPR compliant\?\s*\*\*A:\*\*\s*Yes/i.test(t), f).toBe(false);
      expect(/Consent:\*\*\s*Implicit/i.test(t), f).toBe(false);
    }
    const hits = walk(SRC).filter((f) => /@atlassian\.com/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(SRC, f));
    expect(hits).toEqual([]);
  });
  it('SOC 2 / ISO 27001 control mappings stay clearly labelled as mappings, never as certification or compliance determinations', async () => {
    const { ComplianceEvidenceGenerator } = await import('../../src/compliance/controlMapping');
    const ev = ComplianceEvidenceGenerator.generateEvidence({ reviewId: 'r1', sealed: true }, '2026-12-02T00:00:00.000Z');
    expect(ev.disclaimers.join(' ')).toMatch(/NOT a certification or attestation/);
    const report = ComplianceEvidenceGenerator.generateEvidenceReport(ev);
    expect(report).toMatch(/NOT a certification/);
    expect(CLAIM.test(report)).toBe(false);
    expect(CLAIM.test(JSON.stringify(ev))).toBe(false);
    // The in-product mapping table labels each row "Mapped"/"Unmapped" (a mapping), never "Compliant" or "Certified".
    const ui = fs.readFileSync(path.join(SRC, 'gadget-ui/src/l0_snapshot_mapper.ts'), 'utf8');
    expect(/status: mapped \? 'Mapped' : 'Unmapped'/.test(ui)).toBe(true);
    expect(/status: [^\n]*'(Compliant|Certified|Attested)'/.test(ui)).toBe(false);
  });
});
