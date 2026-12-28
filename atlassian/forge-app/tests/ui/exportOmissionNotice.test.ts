import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { omissionsOf, omissionNotice } from '../../src/gadget-ui/src/components/ExportAction';

const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o));
describe('an export that leaves a section out says so on the screen', () => {
  it('lists every ABSENT or UNKNOWN section with its reason and says the pack is NOT complete; a complete pack gets no warning', () => {
    const cm = { sections: [{ id: 'evidence', status: 'PRESENT', reason: '' }, { id: 'driftEvidence', status: 'ABSENT', reason: 'EXPORT_READ_TOO_LARGE' }, { id: 'periodCoverage', status: 'UNKNOWN', reason: 'PERIOD_RUN_LISTING_TRUNCATED' }] };
    const om = omissionsOf(enc(cm));
    expect(om.map((x) => x.id)).toEqual(['driftEvidence', 'periodCoverage']);
    const n = omissionNotice(om);
    expect(n).toMatch(/NOT complete/); expect(n).toMatch(/driftEvidence \(EXPORT_READ_TOO_LARGE\)/); expect(n).toMatch(/periodCoverage \(PERIOD_RUN_LISTING_TRUNCATED\)/);
    expect(omissionNotice(omissionsOf(enc({ sections: [{ id: 'evidence', status: 'PRESENT', reason: '' }] })))).toBe('');
  });
  it('an unreadable or missing manifest is reported as UNKNOWN, never as complete', () => {
    for (const bytes of [null, new TextEncoder().encode('not json'), enc({})]) { const om = omissionsOf(bytes as any); expect(om.length).toBe(1); expect(omissionNotice(om)).toMatch(/NOT complete/); }
  });
  it('both screens (administrator and delegated auditor) show the notice after a download', () => {
    for (const f of ['src/gadget-ui/src/main.ts', 'src/gadget-ui/src/governance/auditorAccess.ts']) expect(readFileSync(f, 'utf8'), f).toMatch(/omissionNotice\(/);
  });
});
