import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { generateBriefing, memoryBriefingStore, roleSlotAuthorizer, inProductSurface, buildPortableBriefing, briefingDue, defaultBriefingRule, verifyBriefing, type BriefingReaders, type Authorizer } from '../../src/domain/enterprise/briefing';
import { findProhibitedClaims } from '../../src/domain/enterprise/reporting/claimsGuard';
import { unavailable } from '../../src/domain/enterprise/reporting/readerPorts';

const h = (s: string) => createHash('sha256').update(s).digest('hex');
const NOW = '2026-12-08T09:00:00.000Z';
const ev = (id: string) => ({ snapshotId: id, contentHash: h(id) });

function readers(over: Partial<BriefingReaders> = {}, calls: string[] = []): BriefingReaders {
  const rec = <T>(n: string, v: T) => async () => { calls.push(n); return v; };
  return {
    evidence: { recentSnapshots: rec('snap', { snapshots: [], historyTruncated: false }), retentionOfLatestRun: async () => null, latestExportableRun: async () => null },
    campaigns: { campaigns: rec('camp', { available: true as const, value: { rows: [{ campaignId: 'c1', title: 'x', state: 'ACTIVE' as const, startsAtUtc: '2026-11-01T00:00:00.000Z', dueAtUtc: '2026-12-01T00:00:00.000Z', itemsTotal: 4, itemsDecided: 1, itemsApproved: 1, scopeProjectCount: 1, evidence: ev('c1') }], activeTotal: 1, overdueTotal: 1 } }) },
    decisions: {
      decisions: rec('dec', { available: true as const, value: [
        { recordId: 'd-open', campaignId: 'c1', findingId: 'F1', projectId: '10001', decision: 'ACCEPT_RISK' as const, decidedAtUtc: '2026-12-05T00:00:00.000Z', approvalState: 'PENDING' as const, actorLabel: null, evidence: ev('d-open') },
        { recordId: 'd-secret', campaignId: 'c1', findingId: 'F2', projectId: '99999', decision: 'DEFER' as const, decidedAtUtc: '2026-12-05T00:00:00.000Z', approvalState: 'APPROVED' as const, actorLabel: null, evidence: ev('d-secret') }] }),
      exceptions: rec('exc', { available: true as const, value: { rows: [{ exceptionId: 'e1', findingId: 'F1', projectId: '10001', acceptedAtUtc: '2026-10-01T00:00:00.000Z', expiresAtUtc: '2026-12-01T00:00:00.000Z', evidence: ev('e1') }], expiryWarningDays: 14 } }),
      remediation: rec('rem', { available: true as const, value: { rows: [], verifiedMaxAgeMs: 1 } }), audit: rec('aud', unavailable()),
    },
    automatic: { actions: rec('auto', { available: true as const, value: [{ recordId: 'a1', contentHash: h('a1'), occurredAtUtc: '2026-12-07T00:00:00.000Z', kind: 'EXCEPTION_EXPIRED', outcome: 'ALLOWED' as const }] }) },
    verifier: { verify: async (r) => r.contentHash === h(r.recordId) },
    ...over,
  };
}
const admin: Authorizer = (c) => ({ allow: true, capability: c });
const none: Authorizer = (c) => ({ allow: false, capability: c, reason: 'NOT_ADMINISTRATOR' });
const gen = (o: Partial<Parameters<typeof generateBriefing>[0]> = {}) => generateBriefing({ audience: { kind: 'ADMIN', roleSlot: null }, authorize: admin, readers: readers(), store: memoryBriefingStore(), periodIndex: 0, nowUtc: NOW, ...o });

describe('management briefing', () => {
  it('builds six sections, each statement with evidence and each section with a not-covered list; exceptions come first', async () => {
    const r = await gen(); expect(r.status).toBe('GENERATED'); if (r.status !== 'GENERATED') return;
    const b = r.briefing;
    expect(b.sections.map(s => s.id)).toHaveLength(6);   // R76: the sixth is AWAITING_INDEPENDENT_VERIFICATION
    for (const s of b.sections) { expect(s.notCovered.length).toBeGreaterThan(0); for (const t of s.statements) expect(t.evidence.length).toBeGreaterThan(0); }
    expect(b.sections[1].statements[0].text).toMatch(/exception e1 has expired/);
    expect(b.sections[4].statements.some(t => t.roleSlot === 'APPROVER')).toBe(true);
    expect(b.sections[0].status).toBe('NOT_AVAILABLE');               // no previous briefing
    expect(b.sections[2].status).toBe('OK');
    expect(verifyBriefing(b)).toBe(true);
  });
  it('HOSTILE: a role without permission gets nothing and no reader is called', async () => {
    const calls: string[] = [];
    expect(await gen({ authorize: none, readers: readers({}, calls) })).toEqual({ status: 'DENIED' });
    expect(await gen({ audience: { kind: 'ROLE_SLOT', roleSlot: 'READ_ONLY' }, authorize: roleSlotAuthorizer('READ_ONLY'), readers: readers({}, calls) })).toEqual({ status: 'DENIED' });
    expect(calls).toEqual([]);
  });
  it('HOSTILE: a role briefing contains only what the role may see; restricted project data is absent without a visibility grant', async () => {
    const calls: string[] = [];
    const r = await gen({ audience: { kind: 'ROLE_SLOT', roleSlot: 'AUDITOR' }, authorize: roleSlotAuthorizer('AUDITOR'), readers: readers({}, calls) });
    if (r.status !== 'GENERATED') throw new Error('x');
    expect(calls).not.toContain('snap');                                // evidence needs VIEW_EVIDENCE, an administrator capability
    expect(r.briefing.audience.capabilities).toEqual(['VIEW_CAMPAIGNS', 'VIEW_AUDIT_HISTORY']);
    const text = JSON.stringify(r.briefing);
    expect(text).not.toMatch(/d-secret|d-open|e1"|10001|99999/);        // project-bearing rows excluded without ProjectVisibility
    const r2 = await gen({ audience: { kind: 'ROLE_SLOT', roleSlot: 'AUDITOR' }, authorize: roleSlotAuthorizer('AUDITOR'), readers: readers({ projects: { visible: async (p) => p === '10001' } }) });
    if (r2.status !== 'GENERATED') throw new Error('x');
    const t2 = JSON.stringify(r2.briefing); expect(t2).toContain('d-open'); expect(t2).not.toContain('d-secret');
  });
  it('HOSTILE: an unavailable or throwing reader is NOT_AVAILABLE, never zero or all clear', async () => {
    const r = await gen({ readers: readers({ automatic: { actions: async () => { throw new Error('boom'); } } }) });
    if (r.status !== 'GENERATED') throw new Error('x');
    const s = r.briefing.sections[2]; expect(s.status).toBe('NOT_AVAILABLE'); expect(s.statements).toEqual([]); expect(s.notAvailableText).toMatch(/NOT AVAILABLE/);
  });
  it('HOSTILE: a record whose hash does not verify is dropped and the omission is stated', async () => {
    const r = await gen({ readers: readers({ verifier: { verify: async (x) => x.recordId !== 'e1' && x.contentHash === h(x.recordId) } }) });
    if (r.status !== 'GENERATED') throw new Error('x');
    expect(JSON.stringify(r.briefing.sections[1].statements)).not.toContain('e1');
    expect(r.briefing.sections[1].notCovered.join(' ')).toMatch(/hash could not be verified/);
  });
  it('HOSTILE: tampered stored briefing is detected on open; broader-audience briefing is not opened by a narrower role', async () => {
    const store = memoryBriefingStore();
    const r = await gen({ store }); if (r.status !== 'GENERATED') throw new Error('x');
    const surface = inProductSurface(store);
    expect((await surface.open(r.briefing.briefingId, admin)).status).toBe('OK');
    expect((await surface.open(r.briefing.briefingId, roleSlotAuthorizer('AUDITOR'))).status).toBe('DENIED');
    expect((await surface.open(r.briefing.briefingId, none)).status).toBe('DENIED');
    store.records.get(r.briefing.briefingId)!.sections[1].statements[0] = { ...r.briefing.sections[1].statements[0], text: 'All is well' };
    expect((await surface.open(r.briefing.briefingId, admin)).status).toBe('INTEGRITY_FAILURE');
    expect(buildPortableBriefing(store.records.get(r.briefing.briefingId)!)).toBeNull();
  });
  it('create-only: same input is EXISTS, changed content under the same id is CONFLICT', async () => {
    const store = memoryBriefingStore();
    expect((await gen({ store }) as any).created).toBe('CREATED');
    expect((await gen({ store }) as any).created).toBe('EXISTS');
    const first = store.records.values().next().value!;
    expect(await store.create({ ...first, generatedAtUtc: '2026-12-08T10:00:00.000Z', contentHash: h('other') })).toBe('CONFLICT');
    expect(store.records.size).toBe(1);
  });
  it('determinism: identical inputs give identical briefing and identical zip bytes', async () => {
    const a = await gen(), b = await gen(); if (a.status !== 'GENERATED' || b.status !== 'GENERATED') throw new Error('x');
    expect(JSON.stringify(a.briefing)).toBe(JSON.stringify(b.briefing));
    const za = buildPortableBriefing(a.briefing)!, zb = buildPortableBriefing(b.briefing)!;
    expect(Buffer.from(za.zip).equals(Buffer.from(zb.zip))).toBe(true);
  });
  it('second briefing reports changes since the previous one and chains to it', async () => {
    const store = memoryBriefingStore(); await gen({ store });
    const r = await gen({ store, periodIndex: 1, nowUtc: '2026-12-15T09:00:00.000Z', readers: readers({ decisions: { ...readers().decisions, decisions: async () => ({ available: true as const, value: [{ recordId: 'd-new', campaignId: 'c1', findingId: 'F1', projectId: '10001', decision: 'DEFER' as const, decidedAtUtc: '2026-12-10T00:00:00.000Z', approvalState: 'APPROVED' as const, actorLabel: null, evidence: ev('d-new') }] }) } }) });
    if (r.status !== 'GENERATED') throw new Error('x');
    expect(r.briefing.version).toBe(2); expect(r.briefing.previous).not.toBeNull();
    expect(r.briefing.sections[0].status).toBe('OK'); expect(JSON.stringify(r.briefing.sections[0])).toContain('d-new');
  });
  it('no briefing or report claims compliance or certification', async () => {
    const r = await gen(); if (r.status !== 'GENERATED') throw new Error('x');
    const p = buildPortableBriefing(r.briefing)!;
    for (const t of [JSON.stringify(r.briefing.sections), p.files['briefing.txt']]) expect(findProhibitedClaims(t)).toEqual([]);
    const bad = await gen({ readers: readers({ automatic: { actions: async () => ({ available: true as const, value: [{ recordId: 'a1', contentHash: h('a1'), occurredAtUtc: NOW, kind: 'certified compliant', outcome: 'ALLOWED' as const }] }) } }) });
    if (bad.status !== 'GENERATED') throw new Error('x');
    expect(bad.briefing.sections[2].statements).toEqual([]);
  });
  it('missed periods produce one current briefing, never a burst', () => {
    const rule = defaultBriefingRule('2026-10-01T00:00:00.000Z');
    const d = briefingDue(rule, '2026-12-08T00:00:00.000Z', { index: 0, createdAtUtc: '2026-10-01T00:00:00.000Z' });
    expect(d.status).toBe('DUE'); if (d.status === 'DUE') { expect(d.instance.index).toBe(9); expect(d.skippedCount).toBe(8); }
    expect(briefingDue(rule, '2026-12-08T00:00:00.000Z', { index: 9, createdAtUtc: '2026-12-08T00:00:00.000Z' }).status).toBe('UP_TO_DATE');
  });
});
