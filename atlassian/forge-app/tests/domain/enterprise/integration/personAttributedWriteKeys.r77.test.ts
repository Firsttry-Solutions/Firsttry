/** R77: every write / approve / execute / switch key of the registered modules is declared PERSON_ATTRIBUTED_WRITE through declareWiring (the central persistence gate and separation ordering apply); reads and the free-floor collection are NONE. A new write key without the declaration fails here. */
import { describe, it, expect } from 'vitest';
import { ENTERPRISE_MODULES } from '../../../../src/resolvers/enterprise/modules';

const WRITEISH = /(Decide|Propose|Approve|Execute|Verify|Monitor|Enable|Disable|Cancel|Reject|Seal|Attest)/;
const READISH = /(Get|List|Export|Collect)/;
describe('person-attributed write keys', () => {
  const rows = ENTERPRISE_MODULES.flatMap((m) => Object.entries(m.classification).map(([k, c]) => ({ m: m.name, k, c })));
  it('every approve-capability key and every propose/approve/execute/verify/monitor/enable/disable/cancel/reject/seal/attest key is PERSON_ATTRIBUTED_WRITE', () => {
    const writes = rows.filter((r) => r.c.capability === 'APPROVE' || (WRITEISH.test(r.k) && !['VIEW_EVIDENCE', 'EXPORT_EVIDENCE', 'VERIFY_EVIDENCE'].includes(String(r.c.capability)) && !/^ft_(get|list)/.test(r.k.replace(/_v1$/, '')) && !/^ft_[a-z]+(Get|List)[A-Z_]/.test(r.k)));
    expect(writes.length).toBeGreaterThan(15);
    expect(writes.filter((r) => r.c.attribution !== 'PERSON_ATTRIBUTED_WRITE').map((r) => `${r.m}:${r.k}`)).toEqual([]);
  });
  it('the opexec restore keys, the journey, bulk and inbox keys are covered explicitly', () => {
    for (const p of ['ft_writeRestoreField', 'ft_opsJourney', 'ft_opsBulk', 'ft_opsInbox', 'ft_recert']) for (const r of rows.filter((x) => x.k.startsWith(p))) { const read = /(Get|List|Collect|Observe|Status)_v1$/.test(r.k); expect(r.c.attribution, r.k).toBe(read ? 'NONE' : 'PERSON_ATTRIBUTED_WRITE'); }
  });
  it('negative control: the read and collection keys are not mislabelled as writes', () => {
    for (const r of rows.filter((x) => READISH.test(x.k) && !WRITEISH.test(x.k))) expect(r.c.attribution, r.k).toBe('NONE');
  });
});
