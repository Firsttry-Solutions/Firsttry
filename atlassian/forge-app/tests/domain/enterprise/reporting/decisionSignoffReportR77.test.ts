import { describe, it, expect } from 'vitest';
import { decisionSignoffLines, REPORT_LISTED_RECORDS_MAX } from '../../../../src/domain/enterprise/reporting/packFormat5';

const rec = (n: number, extra: object = {}) => ({ recordId: `dec_${String(n).padStart(32, '0')}`, createdAtUtc: '2026-12-01T10:00:00.000Z', actorLabel: 'Actor 1', contentHash: 'ab'.repeat(32), supersedes: null, payload: { free: 'text must not appear' }, ...extra });
const text = (l: Array<{ text: string }>) => l.map((x) => x.text).join('\n');
describe('P12 decisions and sign-offs in the report', () => {
  it('lists ids, times, pack-local actor labels and a hash prefix; never payload text; states it is not a certification', () => {
    const t = text(decisionSignoffLines({ decisions: [rec(1), rec(2, { supersedes: { recordId: 'x' } })], approvals: [rec(3)] }));
    expect(t).toMatch(/Decisions: 2 in this pack/); expect(t).toMatch(/Sign-offs \(approvals\): 1 in this pack/); expect(t).toMatch(/by Actor 1, content hash abababababab/); expect(t).toMatch(/supersedes an earlier record/);
    expect(t).not.toMatch(/free|text must not appear/); expect(t).toMatch(/not a regulatory or compliance certification/);
  });
  it('empty lists say none IN THIS PACK and that absence does not show none exist', () => { const t = text(decisionSignoffLines({ decisions: [], approvals: [] })); expect(t.match(/none in this pack/g)).toHaveLength(2); expect(t).toMatch(/not verified as complete/); });
  it('listing is capped and says where the rest is', () => { const many = Array.from({ length: REPORT_LISTED_RECORDS_MAX + 5 }, (_, i) => rec(i)); const l = decisionSignoffLines({ decisions: many, approvals: [] }); expect(text(l)).toMatch(new RegExp(`first ${REPORT_LISTED_RECORDS_MAX} listed; all are in enterprise.json`)); expect(l.filter((x) => x.text.startsWith('- dec_'))).toHaveLength(REPORT_LISTED_RECORDS_MAX); });
});
