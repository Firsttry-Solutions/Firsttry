import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

const read = (p: string) => fs.readFileSync(p, 'utf8');
describe('customer-visible wording separates internal digest consistency from authenticated evidence', () => {
  it('no customer-visible string claims tamper-evidence, immutability of evidence, or detection of tampering', () => {
    const files = ['src/gadget-ui/src/components/ProcurementAssurance.ts', 'src/gadget-ui/src/components/EnterpriseContractRenderer.ts', 'src/gadget-resolver.ts', 'src/resolvers/ft_runAccessIntelligence_v1.ts', 'src/admin/phase6_admin_page.ts', 'src/admin/drift_history_tab.ts'];
    for (const f of files) {
      const t = read(f);
      expect(t, f).not.toMatch(/tamper-evident|PAYLOAD TAMPERING DETECTED|generate immutable audit evidence|are immutable evidence|Drift events are immutable|Immutable, deterministic|Integrity hash \(SHA-256\)|and cannot be modified\./);
    }
  });
  it('corrected strings are pinned', () => {
    expect(read('src/gadget-ui/src/components/ProcurementAssurance.ts')).toContain('not signatures and not\n    independently authenticated evidence, and digests recorded before hv:2 cover top-level fields only');
    expect(read('src/gadget-ui/src/components/EnterpriseContractRenderer.ts')).toContain('Content digest (SHA-256; internal consistency check, not a signature)');
    expect(read('src/gadget-ui/src/components/EnterpriseContractRenderer.ts')).toContain('Create a governance snapshot to record governance evidence.');
    expect(read('src/gadget-resolver.ts')).toContain('(application rule, not independently authenticated)');
    expect(read('src/admin/phase6_admin_page.ts')).toContain('PAYLOAD DIGEST MISMATCH (content differs from its recorded digest)');
    expect(read('src/admin/drift_history_tab.ts')).toContain("write-once in the app's storage logic");
    expect(read('src/phase9_5a/counterfactual_ledger.ts')).toContain('Content digest (internal consistency check, not a signature)');
    expect(read('docs/P5_PROCUREMENT_ACCELERATION.md')).not.toMatch(/Does system detect evidence tampering|Evidence is immutable\*\*/);
  });
  it('TAMPER_DETECTED error codes are kept (compatibility) and documented as digest-mismatch codes', () => {
    expect(read('src/governance/actionLog.ts')).toMatch(/R77 wording note: the code name is kept/);
    expect(read('src/governance/driftAck.ts')).toMatch(/R77 wording note: FT_ECL_DRIFT_ACK_TAMPER_DETECTED is kept/);
  });
});
