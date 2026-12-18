/** R76 briefing section "Decisions awaiting independent verification": counts and references only, permission-filtered at view time, incomplete enumeration disclosed, machine observation never an attestation. */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { generateBriefing, memoryBriefingStore, type BriefingReaders, type Authorizer } from '../../src/domain/enterprise/briefing';
import { viewBriefing } from '../../src/domain/enterprise/briefing/view';
import { unavailable } from '../../src/domain/enterprise/reporting/readerPorts';

const h = (s: string) => createHash('sha256').update(s).digest('hex');
const NOW = '2026-12-08T09:00:00.000Z';
const ITEM = (n: string) => `rvw_${n.repeat(32)}`;
const row = (n: string, projectId: string, state: 'AWAITING_ATTESTATION' | 'STALE_EVIDENCE' = 'AWAITING_ATTESTATION') => ({ reviewItemId: ITEM(n), projectId, state, evidence: { recordId: `snap-${n}`, contentHash: h(`snap-${n}`) }, collectedAtUtc: '2026-12-08T01:00:00.000Z' });
function readers(hv?: BriefingReaders['humanVerification']): BriefingReaders {
  return { evidence: { recentSnapshots: async () => ({ snapshots: [], historyTruncated: false }), retentionOfLatestRun: async () => null, latestExportableRun: async () => null } as never, campaigns: { campaigns: async () => unavailable() }, decisions: { decisions: async () => unavailable(), exceptions: async () => unavailable(), remediation: async () => unavailable(), audit: async () => unavailable() } as never,
    automatic: { actions: async () => unavailable() }, verifier: { verify: async (r) => r.contentHash === h(r.recordId) }, ...(hv ? { humanVerification: hv } : {}) };
}
const admin: Authorizer = (c) => ({ allow: true, capability: c });
const gen = (r: BriefingReaders) => generateBriefing({ audience: { kind: 'ADMIN', roleSlot: null }, authorize: admin, readers: r, store: memoryBriefingStore(), periodIndex: 0, nowUtc: NOW });
const sectionOf = async (r: BriefingReaders) => { const g = await gen(r); if (g.status !== 'GENERATED') throw new Error(g.status); return g.briefing.sections.find((s) => s.id === 'AWAITING_INDEPENDENT_VERIFICATION')!; };

describe('briefing section: Decisions awaiting independent verification', () => {
  it('lists item references with their prepared evidence, says a machine observation is not an attestation, and states a stale item cannot be attested', async () => {
    const s = await sectionOf(readers({ needed: async () => ({ available: true, value: { rows: [row('a', '10001'), row('b', '10002', 'STALE_EVIDENCE')], total: 2, incomplete: false, incompleteReasons: [] } }) }));
    expect(s.title).toBe('Decisions awaiting independent verification'); expect(s.status).toBe('OK'); expect(s.statements).toHaveLength(2);
    expect(s.statements[0].text).toContain(ITEM('a')); expect(s.statements[0].text).toMatch(/awaits independent human verification.*remaining decision is a person's attestation/);
    expect(s.statements[1].text).toMatch(/no longer fresh.*cannot be attested/); expect(s.statements.every((x) => x.evidence.length === 1 && x.scope.capability === 'VIEW_CAMPAIGNS')).toBe(true);
    expect(s.notCovered.join(' ')).toMatch(/not an independent human attestation/); expect(s.notCovered.join(' ')).toMatch(/2 item\(s\) await/);
  });
  it('unverifiable evidence references are dropped and counted (never asserted); a missing reader is NOT AVAILABLE, never zero; incomplete enumeration is disclosed', async () => {
    const bad = { ...row('c', '10001'), evidence: { recordId: 'snap-c', contentHash: h('other') } };
    const s = await sectionOf(readers({ needed: async () => ({ available: true, value: { rows: [bad, row('a', '10001')], total: 3, incomplete: true, incompleteReasons: ['MARKER_SCAN_CAP'] } }) }));
    expect(s.statements).toHaveLength(1); expect(s.notCovered.join(' ')).toMatch(/could not be verified/); expect(s.notCovered.join(' ')).toMatch(/incomplete \(MARKER_SCAN_CAP\); the count is a lower bound/);
    const none = await sectionOf(readers()); expect(none.status).toBe('NOT_AVAILABLE'); expect(none.statements).toEqual([]); expect(none.notAvailableText).toMatch(/NOT AVAILABLE/);
    const fails = await sectionOf(readers({ needed: async () => { throw new Error('x'); } })); expect(fails.status).toBe('NOT_AVAILABLE');
  });
  it('permission-filtered at VIEW time: a viewer who cannot see the project gets the statement omitted and counted; a viewer without the capability sees nothing of it', async () => {
    const store = memoryBriefingStore(); const g = await generateBriefing({ audience: { kind: 'ADMIN', roleSlot: null }, authorize: admin, readers: readers({ needed: async () => ({ available: true, value: { rows: [row('a', '10001'), row('b', '10002')], total: 2, incomplete: false, incompleteReasons: [] } }) }), store, periodIndex: 0, nowUtc: NOW });
    if (g.status !== 'GENERATED') throw new Error(g.status); const id = g.briefing.briefingId;
    const only1: Authorizer = (c) => ({ allow: c === 'VIEW_CAMPAIGNS', capability: c });
    const v = await viewBriefing(store, id, { authorize: only1, projects: { visible: async (p) => p === '10001' } });
    if (v.status !== 'OK') throw new Error(v.status); const sec = v.view.sections.find((x) => x.id === 'AWAITING_INDEPENDENT_VERIFICATION')!;
    expect(sec.statements.map((x) => x.text).join(' ')).toContain(ITEM('a')); expect(sec.statements.map((x) => x.text).join(' ')).not.toContain(ITEM('b')); expect(v.view.omittedForViewer).toBeGreaterThanOrEqual(1);
    const noCap = await viewBriefing(store, id, { authorize: (c) => ({ allow: c === 'VIEW_AUDIT_HISTORY', capability: c }) });
    if (noCap.status === 'OK') expect(noCap.view.sections.find((x) => x.id === 'AWAITING_INDEPENDENT_VERIFICATION')!.statements).toEqual([]);
  });
});
