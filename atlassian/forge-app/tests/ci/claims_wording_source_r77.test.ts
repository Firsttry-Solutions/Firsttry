/** R77 claims wording at source: customer-visible UI strings must not claim immutability, a guarantee, a sealed/attested package or sections that are not in the release. The standing rule: no immutability / tamper-proof wording. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
const read = (p: string) => readFileSync(p, 'utf8');
const UI = ['src/gadget-ui/src/main.ts', 'src/gadget-ui/src/l0_snapshot_mapper.ts', 'src/gadget-ui/src/components/EnterpriseGovernancePanel.ts', 'src/gadget-ui/src/snapshot_ui/renderKpiTiles.ts', 'src/gadget-ui/src/governance/policyPanel.ts'];
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('source wording', () => {
  it('none of the removed claims is in a customer-visible string', () => {
    for (const f of UI) {
      const t = noComments(read(f));
      expect(t, f).not.toMatch(/IMMUTABLE - No mutations|review is mutable|now immutable|Read-Only Guarantee|Attested export|sealed, verified package|new immutable version|Approved by:/);
      expect(t, f).not.toMatch(/tamper-proof|tamper-evident|cannot be modified/i);
    }
  });
  it('the ECL diagnostic table does not name sections that are not in the release', () => {
    const t = noComments(read('src/gadget-ui/src/components/EnterpriseGovernancePanel.ts')); const block = t.slice(t.indexOf('eclLabels'), t.indexOf('eclLabels') + 700);
    expect(block).not.toMatch(/Review & Seal|Audit & Control Mapping|Executive Metrics|Evidence Vault|Governance Actions/); expect(block).toMatch(/Interface check 8/);
  });
  it('replacements are pinned: accurate and qualified', () => {
    const panel = read('src/gadget-ui/src/components/EnterpriseGovernancePanel.ts');
    expect(panel).toContain('Evidence pack export (integrity checks; signed only when a signing key is configured)'); expect(panel).toContain('it shows integrity, not who produced it, unless its signature is verified');
    expect(read('src/gadget-ui/src/snapshot_ui/renderKpiTiles.ts')).toContain('title: "Read-only access"');
    const main = read('src/gadget-ui/src/main.ts'); expect(main).toContain('Sealed record (the seal is an application record, not a guarantee against change)'); expect(main).toContain('Seal recorded. The seal is an application record, not a guarantee against change.'); expect(main).toContain('"Not sealed"');
    expect(read('src/gadget-ui/src/l0_snapshot_mapper.ts')).toContain('Acknowledged by role:'); expect(read('src/gadget-ui/src/governance/policyPanel.ts')).toContain('A new version is stored (earlier versions are kept)');
  });
  it('behaviour is unchanged: the seal button stays disabled "not available in this release" and the negative statement is kept', () => {
    const m = read('src/gadget-ui/src/l0_snapshot_mapper.ts'); expect(m).toContain('Seal Review (not available in this release)'); expect(m).toContain('No review or evidence is locked or made immutable');
  });
});
