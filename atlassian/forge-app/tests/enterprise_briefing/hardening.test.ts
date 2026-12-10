import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import {
  generateBriefing, generateIfDue, memoryBriefingStore, memoryPeriodStore, roleSlotAuthorizer, staticSystemAuthority, viewBriefing, downloadBriefing, tierGatedViewer, fitToBudget,
  defaultBriefingRule, verifyBriefing, MAX_BRIEFING_BYTES, type BriefingReaders, type Authorizer, type Viewer, type BriefingSection,
} from '../../src/domain/enterprise/briefing';
import { canonicalJson } from '../../src/domain/enterprise/canonical';

const h = (s: string) => createHash('sha256').update(s).digest('hex');
const DAY = 86_400_000;
const NOW = '2026-12-08T09:00:00.000Z';
const ev = (id: string) => ({ snapshotId: id, contentHash: h(id) });
const rec = (id: string) => ({ recordId: id, contentHash: h(id) });
const snap = (collectedAtUtc: string) => ({ runId: 'run1', layout: 'LEGACY_SINGLE_VALUE' as const, ref: { snapshotId: 's1', contentHash: h('s1'), hashKind: 'CONTENT_HASH' as const, evidenceSchemaVersion: '1', collectionContext: 'MANUAL', collectedAtUtc, coverage: {} } as never, datasets: [], findings: [{ findingId: 'F9', projectId: '10001', severity: 'HIGH' as const }], findingsTruncated: false, findingsAvailable: true });

function readers(over: Partial<BriefingReaders> = {}, o: { exc?: number; calls?: string[]; snapAt?: string } = {}): BriefingReaders {
  const calls = o.calls ?? [];
  const exc = Array.from({ length: o.exc ?? 1 }, (_, k) => ({ exceptionId: `e${k}`, findingId: `F${k}`, projectId: k === 0 ? '10001' : '99999', acceptedAtUtc: '2026-10-01T00:00:00.000Z', expiresAtUtc: '2026-12-01T00:00:00.000Z', evidence: ev(`e${k}`) }));
  return {
    evidence: { recentSnapshots: async () => { calls.push('snap'); return { snapshots: o.snapAt ? [snap(o.snapAt)] : [], historyTruncated: false }; }, retentionOfLatestRun: async () => null, latestExportableRun: async () => null },
    campaigns: { campaigns: async () => { calls.push('camp'); return { available: true as const, value: { rows: [], activeTotal: 0, overdueTotal: 0 } }; } },
    decisions: {
      decisions: async () => { calls.push('dec'); return { available: true as const, value: [{ recordId: 'd-secret', campaignId: 'c1', findingId: 'F2', projectId: '99999', decision: 'ACCEPT_RISK' as const, decidedAtUtc: '2026-12-05T00:00:00.000Z', approvalState: 'PENDING' as const, actorLabel: null, evidence: ev('d-secret') }] }; },
      exceptions: async () => { calls.push('exc'); return { available: true as const, value: { rows: exc, expiryWarningDays: 14 } }; },
      remediation: async () => ({ available: true as const, value: { rows: [{ remediationId: 'r1', findingId: 'F1', projectId: '10001', plannedForUtc: '2026-12-10T00:00:00.000Z', status: 'IN_PROGRESS' as const, verification: null, evidence: ev('r1'), summary: 'SECRET-ISSUE-SUMMARY', issueKey: 'SEC-123' } as never], verifiedMaxAgeMs: 1 } }),
      audit: async () => ({ available: false as const, reason: 'READER_NOT_WIRED' as const }),
    },
    automatic: { actions: async () => ({ available: true as const, value: [{ recordId: 'a1', contentHash: h('a1'), occurredAtUtc: '2026-12-07T00:00:00.000Z', kind: 'EXCEPTION_EXPIRED', outcome: 'ALLOWED' as const }] }) },
    verifier: { verify: async (r) => r.contentHash === h(r.recordId) },
    ...over,
  };
}
const admin: Authorizer = (c) => ({ allow: true, capability: c });
const none: Authorizer = (c) => ({ allow: false, capability: c, reason: 'NOT_ADMINISTRATOR' });
const store0 = async (r = readers()) => { const store = memoryBriefingStore(); const g = await generateBriefing({ audience: { kind: 'ADMIN', roleSlot: null }, authorize: admin, readers: r, store, periodIndex: 0, nowUtc: NOW }); if (g.status !== 'GENERATED') throw new Error('gen'); return { store, id: g.briefing.briefingId, b: g.briefing }; };
const texts = (v: { sections: readonly BriefingSection[] }) => v.sections.flatMap(s => s.statements.map(t => t.text)).join('\n');

describe('briefing view and download authority', () => {
  it('every stored statement carries its scope', async () => {
    const { b } = await store0();
    for (const s of b.sections) for (const t of s.statements) expect(['VIEW_EVIDENCE', 'VIEW_CAMPAIGNS', 'VIEW_AUDIT_HISTORY']).toContain(t.scope.capability);
    expect(b.sections[1].statements.find(t => t.text.includes('e0'))!.scope).toEqual({ capability: 'VIEW_CAMPAIGNS', projectId: '10001' });
  });
  it('HOSTILE: a revoked viewer gets nothing; permission changes take effect on the next view and download', async () => {
    const { store, id } = await store0();
    let current: Authorizer = admin; const viewer: Viewer = { authorize: (c) => current(c) };
    expect((await viewBriefing(store, id, viewer)).status).toBe('OK');
    current = none;
    expect(await viewBriefing(store, id, viewer)).toEqual({ status: 'DENIED' });
    expect(await downloadBriefing(store, id, viewer)).toEqual({ status: 'DENIED' });
  });
  it('HOSTILE: a narrower viewer gets a filtered view with an omission count, never the stored text; project scope is rechecked', async () => {
    const { store, id } = await store0();
    const auditor: Viewer = { authorize: roleSlotAuthorizer('AUDITOR'), projects: { visible: async (p) => p === '10001' } };
    const r = await viewBriefing(store, id, auditor); if (r.status !== 'OK') throw new Error('x');
    const t = texts(r.view);
    expect(t).toMatch(/exception e0/); expect(t).not.toMatch(/d-secret/); expect(t).not.toMatch(/F9/);
    expect(r.view.omittedForViewer).toBeGreaterThan(0);
    expect(r.view.sections.flatMap(s => s.notCovered).join(' ')).toMatch(/not shown because your current access/);
    const noProjects = await viewBriefing(store, id, { authorize: roleSlotAuthorizer('AUDITOR') }); if (noProjects.status !== 'OK') throw new Error('x');
    expect(texts(noProjects.view)).not.toMatch(/exception e0/);
  });
  it('download is built from the re-authorised view, not the stored bytes; stored integrity is still verified', async () => {
    const { store, id, b } = await store0();
    const d = await downloadBriefing(store, id, { authorize: roleSlotAuthorizer('AUDITOR'), projects: { visible: async () => false } }); if (d.status !== 'OK') throw new Error('x');
    expect(d.files['briefing.json']).not.toMatch(/d-secret|exception e0/); expect(d.files['briefing.txt']).not.toMatch(/d-secret/);
    expect(JSON.parse(d.files['manifest.json']).storedBriefingContentHash).toBe(b.contentHash);
    const full = await downloadBriefing(store, id, { authorize: admin }); if (full.status !== 'OK') throw new Error('x');
    expect(full.files['briefing.json']).toMatch(/d-secret/);
    (store.records.get(id) as { sections: unknown }).sections = []; // tamper after generation
    expect(await viewBriefing(store, id, { authorize: admin })).toEqual({ status: 'INTEGRITY_FAILURE' });
  });
  it('licence lapse: FREE-scoped statements stay viewable, PAID-scoped are omitted and counted', async () => {
    const { store, id } = await store0(readers({}, { snapAt: '2026-12-07T00:00:00.000Z' }));
    const r = await viewBriefing(store, id, { authorize: tierGatedViewer(admin, false) }); if (r.status !== 'OK') throw new Error('x');
    expect(texts(r.view)).toMatch(/Finding F9/); expect(texts(r.view)).not.toMatch(/exception e0/); expect(r.view.omittedForViewer).toBeGreaterThan(0);
  });
  it('briefing rows carry finding ids and counts only: no remediation summary or issue identity', async () => {
    const { b } = await store0();
    const j = canonicalJson(b); expect(j).not.toMatch(/SECRET-ISSUE-SUMMARY|SEC-123/); expect(j).toMatch(/Remediation r1/);
  });
});

describe('generate-if-due', () => {
  const rule = defaultBriefingRule('2026-11-01T00:00:00.000Z');
  const mk = (over: Record<string, unknown> = {}, calls: string[] = []) => {
    const briefings = memoryBriefingStore(), periods = memoryPeriodStore(); let now = NOW; let allowed = true;
    const base = { audience: { kind: 'ADMIN' as const, roleSlot: null }, rule, clock: { nowUtc: () => now }, periods, briefings, readers: readers({}, { calls }), authority: staticSystemAuthority, entitlement: { generationAllowed: async () => allowed } };
    return { briefings, periods, run: () => generateIfDue({ ...base, ...over } as never), setNow: (n: string) => { now = n; }, setAllowed: (a: boolean) => { allowed = a; } };
  };
  it('is idempotent per period and one current briefing after missed periods', async () => {
    const m = mk(); const a = await m.run(); expect(a.status).toBe('GENERATED');
    expect((await m.run()).status).toBe('UP_TO_DATE'); expect(m.briefings.records.size).toBe(1);
    m.setNow(new Date(Date.parse(NOW) + 30 * DAY).toISOString()); const c = await m.run(); expect(c.status).toBe('GENERATED'); if (c.status === 'GENERATED') expect(c.skippedCount).toBeGreaterThan(0); expect(m.briefings.records.size).toBe(2);
  });
  it('recovers an interrupted run: stored briefing without marker is committed, not regenerated', async () => {
    const m = mk(); const real = m.periods.commit.bind(m.periods); let boom = true;
    m.periods.commit = async (k, x) => { if (boom) { boom = false; throw new Error('crash'); } return real(k, x); };
    expect((await m.run()).status).toBe('FAILED'); expect(m.briefings.records.size).toBe(1);
    const hash = [...m.briefings.records.values()][0].contentHash;
    const r = await m.run(); expect(r.status).toBe('RECOVERED'); expect(m.briefings.records.size).toBe(1); expect([...m.briefings.records.values()][0].contentHash).toBe(hash);
    expect((await m.run()).status).toBe('UP_TO_DATE');
  });
  it('licence expiry: nothing is read or created; an earlier briefing stays', async () => {
    const calls: string[] = []; const m = mk({}, calls); await m.run(); const n = calls.length; m.setAllowed(false); m.setNow(new Date(Date.parse(NOW) + 30 * DAY).toISOString());
    expect((await m.run()).status).toBe('SKIPPED_UNLICENSED'); expect(calls.length).toBe(n); expect(m.briefings.records.size).toBe(1);
  });
  it('no system authority for the sources: DENIED and nothing read', async () => {
    const calls: string[] = []; const m = mk({ authority: { authorize: async (_a: unknown, c: string) => ({ allow: false, capability: c, reason: 'NOT_ADMINISTRATOR' }) } }, calls);
    expect((await m.run()).status).toBe('DENIED'); expect(calls).toEqual([]);
  });
  it('stale evidence is stated as not current with its age; fresh evidence is stated with its age', async () => {
    const stale = await store0(readers({}, { snapAt: '2026-11-01T00:00:00.000Z' })); const t = stale.b.sections[1].statements[0].text;
    expect(t).toMatch(/Evidence age: .*37 day\(s\)/); expect(t).toMatch(/is not current/);
    const fresh = await store0(readers({}, { snapAt: '2026-12-07T00:00:00.000Z' })); expect(fresh.b.sections[1].statements[0].text).not.toMatch(/not current/);
  });
  it('failure isolation: a failing reader makes only its sections NOT_AVAILABLE', async () => {
    const r = readers(); const bad = { ...r, campaigns: { campaigns: async () => { throw new Error('x'); } }, decisions: { ...r.decisions, exceptions: async () => { throw new Error('x'); } } };
    const { b } = await store0(bad as BriefingReaders);
    expect(b.sections[2].status).toBe('OK'); expect(b.sections[1].status).toBe('OK');           // evidence still read; matters-now has another usable source
    const worse = { ...bad, evidence: { ...r.evidence, recentSnapshots: async () => { throw new Error('x'); } } };
    expect((await store0(worse as BriefingReaders)).b.sections[1].status).toBe('NOT_AVAILABLE');
    expect((await store0(worse as BriefingReaders)).b.sections[2].status).toBe('OK');
  });
  it('size bound at realistic scale: 5000 exceptions stay under 240 KiB with an explicit not-shown counter and paged export name', async () => {
    const { b } = await store0(readers({}, { exc: 5000 }));
    const bytes = new TextEncoder().encode(canonicalJson(b)).length; console.log('briefing bytes at 5000 exceptions:', bytes);
    expect(bytes).toBeLessThanOrEqual(MAX_BRIEFING_BYTES);
    const s = b.sections[1]; expect(s.notShown).toBeGreaterThan(4900); expect(s.pagedExports).toContain('EXCEPTIONS'); expect(s.notCovered.join(' ')).toMatch(/more item\(s\) are not shown/);
    expect(verifyBriefing(b)).toBe(true);
  });
  it('fitToBudget truncates explicitly when a section exceeds the bound', () => {
    const st = (k: number) => ({ id: `s${k}`, text: 'x'.repeat(2000), roleSlot: null, evidence: [], scope: { capability: 'VIEW_EVIDENCE' as const, projectId: null } });
    const sec: BriefingSection = { id: 'UNRESOLVED', title: 't', status: 'OK', notAvailableText: null, statements: Array.from({ length: 50 }, (_, k) => st(k)), notCovered: ['n'], notShown: 0, pagedExports: ['RISKS'] };
    const out = fitToBudget([sec], 20_000)[0]; expect(new TextEncoder().encode(canonicalJson([out])).length).toBeLessThanOrEqual(20_000);
    expect(out.statements.length + out.notShown).toBe(50); expect(out.notCovered.join(' ')).toMatch(/Size bound/);
  });
});

describe('exceptions ledger port', () => {
  const led = { items: [
    { findingId: 'F1', projectId: '10001', state: 'WORSENED', severity: 'HIGH', group: 1, escalation: false, changed: true, evidence: rec('L1') },
    { findingId: 'F2', projectId: '99999', state: 'EXCEPTION_EXPIRED_OPEN', severity: 'HIGH', group: 0, escalation: true, changed: false, evidence: rec('L2') }],
    quietTotal: 40, coverageState: 'PARTIAL', unknownScopeCount: 2, ledgerRef: rec('LR') };
  it('explains material risks, automatic handling, limitations and human decisions through the port only; scoped per project', async () => {
    const r = readers({ ledger: { exceptions: async () => ({ available: true as const, value: led }) } });
    const first = await store0(r);       // period 0 establishes the previous briefing for WHAT_CHANGED
    const g = await generateBriefing({ audience: { kind: 'ADMIN', roleSlot: null }, authorize: admin, readers: r, store: first.store, periodIndex: 1, nowUtc: '2026-12-15T09:00:00.000Z' }); if (g.status !== 'GENERATED') throw new Error('x');
    const all = g.briefing.sections; const t = (i: number) => all[i].statements.map(s => s.text).join('\n');
    expect(t(0)).toMatch(/Finding F1 changed to WORSENED/); expect(t(1)).toMatch(/Finding F2 .*needs escalation/); expect(t(2)).toMatch(/40 finding\(s\).*not raised/);
    expect(t(3)).toMatch(/coverage is PARTIAL; 2 scope/); expect(t(4)).toMatch(/Finding F2 requires escalation/);
    const v = await viewBriefing(first.store, g.briefing.briefingId, { authorize: admin, projects: { visible: async () => false } }); if (v.status !== 'OK') throw new Error('x');
    expect(texts(v.view)).toMatch(/F2/);           // admin sees all projects
  });
  it('a failing ledger reader is noted and does not block other sections', async () => {
    const { b } = await store0(readers({ ledger: { exceptions: async () => { throw new Error('x'); } } }));
    expect(b.sections[1].status).toBe('OK'); expect(b.sections[1].notCovered.join(' ')).toMatch(/NOT AVAILABLE/);
  });
});
