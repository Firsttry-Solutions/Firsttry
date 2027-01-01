import { describe, it, expect, vi, afterEach } from 'vitest';
import { emitEnterpriseAuditLine, subjectRef } from '../../src/shared/safeLog';

const capture = (f: () => void): Record<string, unknown> => { const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined); try { f(); return JSON.parse(String(spy.mock.calls[0][0])); } finally { spy.mockRestore(); } };
afterEach(() => vi.restoreAllMocks());

describe('the one enterprise audit log line', () => {
  const issued = subjectRef('person', 'an-account-number');   // a keyed ref the product issued passes as it is
  it('keeps safe codes as they are, keeps null as null, leaves a missing field out', () => {
    const o = capture(() => emitEnterpriseAuditLine({ eventId: 'aud_0123456789abcdef0123456789abcdef', kind: 'POLICY.UPDATED', outcome: 'ALLOWED', capability: null, subjectRef: issued }, 'pseudonym:abc123'));
    expect(o).toEqual({ marker: '[FT_ENTERPRISE_AUDIT]', eventId: 'aud_0123456789abcdef0123456789abcdef', kind: 'POLICY.UPDATED', outcome: 'ALLOWED', capability: null, subjectRef: issued, actor: 'pseudonym:abc123' });
    expect('reasonCode' in o).toBe(false);
  });
  it('a value that is free text, an address, a name or too long is replaced by INVALID and never echoed (every field)', () => {
    const text = 'jane.doe@example.org wrote "secret project"';
    const o = capture(() => emitEnterpriseAuditLine({ eventId: text, kind: text, outcome: text, capability: text, reasonCode: text, subjectRef: 'x'.repeat(65) }, text));
    for (const k of ['eventId', 'kind', 'outcome', 'capability', 'reasonCode', 'actor']) expect(o[k], k).toBe('INVALID');
    expect(o.subjectRef, 'a free-standing value is keyed, never echoed').toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(o)).not.toMatch(/jane|secret|example/);
  });
  it('a non-string value (an object with a message) is never written', () => {
    const o = capture(() => emitEnterpriseAuditLine({ kind: { message: 'tenant data' }, subjectRef: 42 }));
    expect(o.kind).toBe('INVALID'); expect(o.subjectRef).toBe('none'); expect(JSON.stringify(o)).not.toContain('tenant data');
  });
});
