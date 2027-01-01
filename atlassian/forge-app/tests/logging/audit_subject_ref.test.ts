import { describe, it, expect, vi, afterEach } from 'vitest';
import { emitEnterpriseAuditLine, auditSubjectRef } from '../../src/shared/safeLog';

// An audit line says "the same subject" without naming it: an account number, a group name or a project key that passes the character check must not reach the log.
describe('enterprise audit line: subjectRef is keyed', () => {
  afterEach(() => vi.restoreAllMocks());
  const planted = ['5b10ac8d82e05b22cc7d4ef5', '712020:0a1b2c3d-1111-2222-3333-444455556666', 'ACME', 'jira-administrators', 'PROJ-123', 'campaign:abc123'];
  it('a planted account number, group name, project key is never in the line; the same value gives the same ref, another value another', () => {
    const lines: string[] = []; vi.spyOn(console, 'log').mockImplementation((l: unknown) => { lines.push(String(l)); });
    for (const v of planted) emitEnterpriseAuditLine({ eventId: 'evt_1', kind: 'K', outcome: 'OK', capability: 'C', reasonCode: null, subjectRef: v });
    expect(lines).toHaveLength(planted.length);
    for (let i = 0; i < planted.length; i++) { expect(lines[i]).not.toContain(planted[i]); expect(JSON.parse(lines[i]).subjectRef).toMatch(/^[0-9a-f]{12}$/); }
    expect(new Set(lines.map((l) => JSON.parse(l).subjectRef)).size).toBe(planted.length);
    expect(auditSubjectRef('ACME')).toBe(auditSubjectRef('ACME'));
  });
  it('the fixed words stay readable; null stays null', () => {
    expect(auditSubjectRef('schedule')).toBe('schedule'); expect(auditSubjectRef('collection-flags')).toBe('collection-flags');
    const lines: string[] = []; vi.spyOn(console, 'log').mockImplementation((l: unknown) => { lines.push(String(l)); });
    emitEnterpriseAuditLine({ kind: 'K', subjectRef: null }); expect(JSON.parse(lines[0]).subjectRef).toBeNull();
  });
  it('MUTANT: the old behaviour (charset check only) lets the planted values through, so the test above would be red', () => {
    const oldWay = (v: string) => (/^[A-Za-z0-9_.:-]{0,64}$/.test(v) ? v : 'INVALID');
    expect(planted.filter((v) => oldWay(v) === v).length).toBeGreaterThanOrEqual(4);
  });
});
