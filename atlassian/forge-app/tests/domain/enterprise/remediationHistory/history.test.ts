/** R74 remediation history: chain integrity, atomicity/recovery (fault injection), idempotency, zero writes on routine polls, hostile cases, isolation, key routing, retention, deletion. */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore, type GovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { RemediationDiscoveryService, ledgerKey, type IssueView, type LinkLedger, type TaskLink } from '../../../../src/domain/enterprise/remediationDiscovery';
import { deriveEvents, eventKey, historyHeadKey, loadHistory, reconcileHistory as reconcileRaw, validateLinkEventPayload, type Attestor, type AppendDeps } from '../../../../src/domain/enterprise/remediationHistory';
import { createGovernanceRecord, deriveRecordId, validateGovernanceRecord } from '../../../../src/domain/enterprise/governanceRecord';
import { PAYLOAD_VALIDATORS } from '../../../../src/domain/enterprise/decisions/payloads';
import { DELETION_COVERAGE, GOVERNANCE_ENTITY_PREFIXES, KEY_FAMILIES, familyForKey, isGovernanceCellKey, recordKey, ttlFor } from '../../../../src/domain/enterprise/storageKeys';
import { canonicalJson } from '../../../../src/domain/enterprise/canonical';
import { ctx, item, resolvedObs, ACTOR_A, VERIFIER, ITEM_1, ITEM_2, T0, DAY } from '../../../__mocks__/decisions-fixtures';

/** In-memory attestor (the production one writes the erasable actor link): same nonce for the same record, as a retry after a crash would get. */
export const ATT: Attestor = { async bind(recordId) { return recordId.slice(4, 36); } };
const reconcileHistory = (s: GovernanceStore, it: ReturnType<typeof HIST_ITEM>, l: LinkLedger, n: number, d: AppendDeps = { attest: ATT }) => reconcileRaw(s, it, l, n, d);
const HIST_ITEM = (id = ITEM_1) => ({ subjectId: id, reviewItemId: id, findingId: 'ANYONE_BROWSE', projectId: '10001', observedIn: { snapshotId: '100', contentHash: 'a'.repeat(64) } });
const link = (issueId: string, over: Partial<TaskLink> = {}): TaskLink => ({ issueId, source: 'EXPLICIT', confidenceAtLink: 'LINKED_EXPLICIT', linkedAtMs: T0, confirmedByRef: null, idempotencyKey: null, retired: false, retiredReason: null, ...over });
const ledger = (links: TaskLink[], events: LinkLedger['events'] = [], id = ITEM_1): LinkLedger => ({ v: 1, reviewItemId: id, findingId: 'ANYONE_BROWSE', projectId: '10001', links, observations: [], events });
const FULL = ledger([
  link('11'),
  link('12', { source: 'AUTO_STRONG', confidenceAtLink: 'STRONG_AUTHORISED', signals: ['SAME_PROJECT', 'RESOURCE_TERM'], linkedAtMs: T0 + 1000 }),
  link('13', { source: 'HUMAN_CONFIRMED', confidenceAtLink: 'PROBABLE', confirmedByRef: ACTOR_A.ref as string, idempotencyKey: 'confirm-key-0001', linkedAtMs: T0 + 2000, retired: true, retiredReason: 'REJECTED:reject-key-0001', retiredAtMs: T0 + 2500 }),
], [{ atMs: T0 + 3000, kind: 'RECURRED', issueId: '12', evidenceHash: 'c'.repeat(64) }]);

/** Fault injection around the store: fail (throw) before applying, or after applying (the acknowledgement is lost). */
class FaultStore implements GovernanceStore {
  failBefore = 0; failAfter = 0; writes = 0;
  constructor(readonly inner = new InMemoryGovernanceStore()) {}
  get(k: string) { return this.inner.get(k); }
  async transact(w: Parameters<GovernanceStore['transact']>[0]) {
    if (this.failBefore > 0) { this.failBefore--; throw new Error('KILLED_BEFORE_COMMIT'); }
    const r = await this.inner.transact(w); if (r.status === 'COMMITTED') this.writes++;
    if (this.failAfter > 0) { this.failAfter--; throw new Error('KILLED_AFTER_COMMIT'); }
    return r;
  }
}

describe('chain integrity and content', () => {
  it('anchors link (explicit, automatic, human), rejection and recurrence as one verified chain; stores ids and codes only', async () => {
    const s = new InMemoryGovernanceStore();
    expect(deriveEvents(FULL).map(e => e.event)).toEqual(['LINKED', 'LINKED', 'LINKED', 'LINK_REJECTED', 'RECURRED']);
    expect(await reconcileHistory(s, HIST_ITEM(), FULL, T0 + 9000)).toEqual({ status: 'APPENDED', appended: 5, remaining: 0 });
    const l = await loadHistory(s, ITEM_1); if (l.status !== 'OK') throw new Error(l.code);
    expect(l.history.records.map(r => (r.payload as any).sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(l.history.records.every((r, i) => i === 0 ? r.supersedes === null : r.supersedes!.contentHash === l.history.records[i - 1].contentHash)).toBe(true);
    const all = JSON.stringify(s.snapshot());
    expect(all).not.toMatch(/SEC-|summary|statusCategory/);          // no issue key, summary or status text
    const p = l.history.records.map(r => r.payload as any);
    expect(p[1]).toMatchObject({ source: 'AUTO_STRONG', signals: ['RESOURCE_TERM', 'SAME_PROJECT'], humanAction: false });
    expect(p[2]).toMatchObject({ source: 'HUMAN_CONFIRMED', humanAction: true });
    expect(p[3]).toMatchObject({ event: 'LINK_REJECTED', issueId: '13', humanAction: true });
    expect(p[4]).toMatchObject({ event: 'RECURRED', observationHash: 'c'.repeat(64) });
    expect(p.every(x => x.evidence.snapshotId === '100' && x.evidence.contentHash === 'a'.repeat(64))).toBe(true);
    expect(l.history.records[2].actor).toEqual(ACTOR_A); expect(l.history.records[0].actor.kind).toBe('SYSTEM_JOB');
  });
  it('the content hash does NOT cover the actor: swapping or erasing it keeps every hash and the chain valid (attribution is not hash-protected)', async () => {
    const s = new InMemoryGovernanceStore(); await reconcileHistory(s, HIST_ITEM(), FULL, T0);
    const l1 = await loadHistory(s, ITEM_1); if (l1.status !== 'OK') throw new Error();
    const rec = l1.history.records[2]; const key = recordKey('REMEDIATION', rec.recordId); const cell = (await s.get(key))!;
    const swapped = { ...JSON.parse(cell.value), actor: { kind: 'NONE', ref: null } };
    expect((await s.transact([{ key, expectVersion: cell.version, value: JSON.stringify(swapped) }])).status).toBe('COMMITTED');
    const l2 = await loadHistory(s, ITEM_1); expect(l2.status).toBe('OK');
    if (l2.status === 'OK') expect(l2.history.records[2].contentHash).toBe(rec.contentHash);
  });
});

describe('routine polling writes nothing; idempotency', () => {
  it('repeated identical reconciles (and an empty ledger) perform zero writes', async () => {
    const s = new InMemoryGovernanceStore();
    expect(await reconcileHistory(s, HIST_ITEM(), ledger([]), T0)).toEqual({ status: 'UNCHANGED', appended: 0, remaining: 0 }); expect(s.stats.transactions).toBe(0);
    await reconcileHistory(s, HIST_ITEM(), FULL, T0); const before = s.snapshot(); const tx = s.stats.transactions;
    for (let i = 0; i < 25; i++) expect(await reconcileHistory(s, HIST_ITEM(), FULL, T0 + (i + 1) * DAY)).toEqual({ status: 'UNCHANGED', appended: 0, remaining: 0 });
    expect(s.stats.transactions).toBe(tx); expect(s.snapshot()).toEqual(before);
  });
  it('the same event twice is one record; a later new event appends exactly one; concurrent reconcilers write each event once', async () => {
    const s = new InMemoryGovernanceStore();
    await reconcileHistory(s, HIST_ITEM(), ledger([link('11')]), T0); await reconcileHistory(s, HIST_ITEM(), ledger([link('11')]), T0 + 5);
    expect(s.keys().filter(k => k.startsWith(KEY_FAMILIES.REMEDIATION.prefix))).toHaveLength(1);
    expect(await reconcileHistory(s, HIST_ITEM(), ledger([link('11'), link('12', { linkedAtMs: T0 + 9 })]), T0 + 10)).toEqual({ status: 'APPENDED', appended: 1, remaining: 0 });
    const c = new InMemoryGovernanceStore(); const r = await Promise.all([1, 2, 3].map(() => reconcileHistory(c, HIST_ITEM(), FULL, T0)));
    expect(r.filter(x => x.status === 'APPENDED')).toHaveLength(1);
    await reconcileHistory(c, HIST_ITEM(), FULL, T0);
    const l = await loadHistory(c, ITEM_1); expect(l.status === 'OK' && l.history.records.length).toBe(5);
  });
});

describe('interruption recovery (fault injection)', () => {
  it('killed before the commit: nothing written, the next call heals; killed after the commit (ack lost): the retry is UNCHANGED, never a duplicate', async () => {
    const f = new FaultStore(); f.failBefore = 1;
    await expect(reconcileHistory(f, HIST_ITEM(), FULL, T0)).rejects.toThrow('KILLED_BEFORE_COMMIT');
    expect(f.inner.keys()).toEqual([]);
    f.failAfter = 1; await expect(reconcileHistory(f, HIST_ITEM(), FULL, T0)).rejects.toThrow('KILLED_AFTER_COMMIT');
    expect(await reconcileHistory(f, HIST_ITEM(), FULL, T0 + 1)).toEqual({ status: 'UNCHANGED', appended: 0, remaining: 0 });
    const l = await loadHistory(f, ITEM_1); expect(l.status === 'OK' && l.history.records.length).toBe(5); expect(f.writes).toBe(1);
  });
  it('records and head are one transaction: every committed state loads; a crash cannot leave a head without its records', async () => {
    const f = new FaultStore(); await reconcileHistory(f, HIST_ITEM(), ledger([link('11')]), T0);
    f.failBefore = 1; await expect(reconcileHistory(f, HIST_ITEM(), FULL, T0 + 5)).rejects.toThrow();
    const l = await loadHistory(f, ITEM_1); expect(l.status === 'OK' && l.history.records.length).toBe(1);
  });
  it('through the real service: state and history commit in ONE transaction; killed before = nothing, killed after (ack lost) = both, the replay adds nothing', async () => {
    const f = new FaultStore();
    const issue: IssueView = { authority: 'VIEWER', issueId: '501', key: 'SEC-501', projectId: '10001', summary: 'Restricted: remove contractors', statusCategory: 'TODO', resolved: false, markers: [{ source: 'PROPERTY', findingId: 'ANYONE_BROWSE', evidenceHash: null }] };
    const svc = new RemediationDiscoveryService({
      store: f, clock: { nowMs: () => T0 }, auth: VERIFIER, reviewItems: { getReviewItem: async () => item() }, evidence: { observe: async () => resolvedObs() },
      issues: { async search() { return { outcome: 'OK', issues: [issue], nextCursor: null }; }, async getIssue() { return { outcome: 'VISIBLE', issue }; } },
      findingTitle: () => 'x', verificationMaxAgeMs: 14 * DAY, attest: ATT,
    });
    const who = ctx(ACTOR_A, ['AUDITOR', 'REMEDIATION_MANAGER'], { capabilities: ['VIEW_CAMPAIGNS', 'MANAGE_REMEDIATION'] });
    f.failBefore = 1; await expect(svc.discover(who, { reviewItemId: ITEM_1 })).rejects.toThrow('KILLED_BEFORE_COMMIT'); expect(f.inner.keys()).toEqual([]);
    f.failAfter = 1; await expect(svc.discover(who, { reviewItemId: ITEM_1 })).rejects.toThrow('KILLED_AFTER_COMMIT');
    expect(f.inner.keys().some(k => k === ledgerKey(ITEM_1))).toBe(true); expect(f.inner.keys().some(k => k === historyHeadKey(ITEM_1))).toBe(true);   // both or neither
    const w = f.writes; for (let i = 0; i < 3; i++) await svc.discover(who, { reviewItemId: ITEM_1 });
    expect(f.writes).toBe(w);   // the replay writes nothing
    const l = await loadHistory(f, ITEM_1); expect(l.status === 'OK' && l.history.records.map(r => (r.payload as any).event)).toEqual(['LINKED']);
    expect(JSON.stringify(f.inner.snapshot())).not.toMatch(/SEC-501|Restricted/);
  });
  it('an unauthorised actor cannot cause an anchor: confirmLink without MANAGE_REMEDIATION is refused and no history exists', async () => {
    const store = new InMemoryGovernanceStore(); let hook = 0;
    const svc = new RemediationDiscoveryService({ store, clock: { nowMs: () => T0 }, auth: VERIFIER, reviewItems: { getReviewItem: async () => item() }, evidence: { observe: async () => resolvedObs() }, issues: { search: async () => ({ outcome: 'OK', issues: [], nextCursor: null }), getIssue: async () => ({ outcome: 'NOT_VISIBLE_OR_GONE' }) }, findingTitle: () => 'x', verificationMaxAgeMs: DAY });
    const viewer = ctx(ACTOR_A, ['AUDITOR'], { capabilities: ['VIEW_CAMPAIGNS'] });
    const r = await svc.confirmLink(viewer, { reviewItemId: ITEM_1, issueId: '501', idempotencyKey: 'confirm-key-0001' });
    expect(r.status).toBe('REFUSED'); expect(hook).toBe(0); expect(store.keys()).toEqual([]);
  });
});

describe('hostile cases', () => {
  const planted = async () => { const s = new InMemoryGovernanceStore(); await reconcileHistory(s, HIST_ITEM(), FULL, T0); return s; };
  const edit = async (s: InMemoryGovernanceStore, key: string, f: (o: any) => void) => { const c = (await s.get(key))!; const o = JSON.parse(c.value); f(o); await s.transact([{ key, expectVersion: c.version, value: JSON.stringify(o) }]); };
  it('tamper with a stored record (payload changed, hash kept) is detected and fails closed; reconcile refuses to append to it', async () => {
    const s = await planted(); const l = await loadHistory(s, ITEM_1); if (l.status !== 'OK') throw new Error();
    await edit(s, recordKey('REMEDIATION', l.history.records[1].recordId), o => { o.payload.issueId = '999'; });
    expect(await loadHistory(s, ITEM_1)).toEqual({ status: 'INVALID', code: 'HISTORY_RECORD_INVALID' });   // a mid-chain edit is caught by the full verification (read and pump); an append checks head + tail only
    await edit(s, recordKey('REMEDIATION', l.history.records[4].recordId), o => { o.payload.issueId = '999'; });
    expect((await reconcileHistory(s, HIST_ITEM(), ledger([...FULL.links, link('14', { linkedAtMs: T0 + 5000 })], FULL.events), T0 + 6000)).status).toBe('INVALID');
  });
  it('tamper with the head (entry removed / hash edited) and a missing record are detected', async () => {
    let s = await planted(); await edit(s, historyHeadKey(ITEM_1), o => { o.entries.pop(); });
    expect(await loadHistory(s, ITEM_1)).toEqual({ status: 'INVALID', code: 'HISTORY_HEAD_INVALID' });
    s = await planted(); const l = await loadHistory(s, ITEM_1); if (l.status !== 'OK') throw new Error();
    await edit(s, recordKey('REMEDIATION', l.history.records[0].recordId), o => { o.contentHash = 'f'.repeat(64); });
    expect((await loadHistory(s, ITEM_1)).status).toBe('INVALID');
  });
  it('a lineage fork (two records superseding the same predecessor) is detected', async () => {
    const s = new InMemoryGovernanceStore(); await reconcileHistory(s, HIST_ITEM(), ledger([link('11')]), T0);
    const l = await loadHistory(s, ITEM_1); if (l.status !== 'OK') throw new Error(); const r1 = l.history.records[0]; const base = r1.payload as any;
    const mk = (n: number, id: string) => createGovernanceRecord({ kind: 'REMEDIATION', idempotencyKey: `fork-test-${n}`, createdAtUtc: '2026-12-06T10:00:01.000Z', actor: r1.actor, payload: { ...base, sequence: n, issueId: id, eventId: deriveRecordId('REMEDIATION', `fork-test-${n}`) }, supersedes: { recordId: r1.recordId, contentHash: r1.contentHash } }, { payloadValidators: PAYLOAD_VALIDATORS });
    const a = mk(2, '21'), b = mk(3, '22'); if (!a.ok || !b.ok) throw new Error('fixture');
    const entries = [r1, a.value, b.value].map(r => ({ recordId: r.recordId, contentHash: r.contentHash }));
    await s.transact([a.value, b.value].map(r => ({ key: recordKey('REMEDIATION', r.recordId), expectVersion: null, value: canonicalJson(r) })));
    const { contentHashOf } = await import('../../../../src/domain/enterprise/canonical');
    const hb = { schemaVersion: 1, subjectId: ITEM_1, segment: 1, prior: null, version: 9, lastAtUtc: '2026-12-06T10:00:01.000Z', entries };
    await edit(s, historyHeadKey(ITEM_1), o => { Object.assign(o, hb, { headHash: contentHashOf(hb) }); });
    expect(await loadHistory(s, ITEM_1)).toEqual({ status: 'INVALID', code: 'HISTORY_LINEAGE_INVALID' });
  });
  it('forged events are refused by the payload contract: issue key, summary field, inconsistent human flag, human-less rejection, missing evidence reference, unknown field', () => {
    const ok = { payloadType: 'TASK_LINK_EVENT', payloadVersion: 2, sequence: 1, subjectId: ITEM_1, reviewItemId: ITEM_1, eventId: `rem_${'a'.repeat(32)}`, eventAtUtc: '2026-12-06T10:00:00.000Z', authority: 'EXPLICIT_MARKER', policy: null, attribution: 'SYSTEM', attributionCommitment: null, findingId: 'F', projectId: '1', event: 'LINKED', issueId: '5', source: 'EXPLICIT', confidence: 'LINKED_EXPLICIT', signals: [], humanAction: false, evidence: { snapshotId: '1', contentHash: 'a'.repeat(64) }, observationHash: null } as any;
    expect(validateLinkEventPayload(ok)).toEqual([]);
    expect(validateLinkEventPayload({ ...ok, issueId: 'SEC-5' }).length).toBeGreaterThan(0);
    expect(validateLinkEventPayload({ ...ok, summary: 'Remove contractors' }).length).toBeGreaterThan(0);
    expect(validateLinkEventPayload({ ...ok, source: 'HUMAN_CONFIRMED' })).toContain('LINK_EVENT_HUMAN_FLAG_INCONSISTENT');
    expect(validateLinkEventPayload({ ...ok, attribution: 'ATTRIBUTED' })).toContain('LINK_EVENT_COMMITMENT_INCONSISTENT');
    expect(validateLinkEventPayload({ ...ok, event: 'LINK_REJECTED', source: null, confidence: null })).toContain('LINK_EVENT_REJECTION_IS_HUMAN');
    const { evidence: _e, ...noEv } = ok; expect(validateLinkEventPayload(noEv).length).toBeGreaterThan(0);
    expect(validateLinkEventPayload({ ...ok, evidence: { snapshotId: '1', contentHash: 'zz' } }).length).toBeGreaterThan(0);
    expect(validateLinkEventPayload({ ...ok, actor: 'ap1_0123456789abcdef' }).length).toBeGreaterThan(0);
    expect(validateLinkEventPayload({ ...ok, event: 'RECURRED', source: null, confidence: null })).toContain('LINK_EVENT_RECURRENCE_REQUIRES_OBSERVATION');
    // the shared validator registry (also used by erasure and ledger loads) applies the same contract to a REMEDIATION record
    const r = createGovernanceRecord({ kind: 'REMEDIATION', idempotencyKey: 'forged-key-0001', createdAtUtc: '2026-12-06T10:00:00.000Z', actor: ACTOR_A, payload: { ...ok, issueId: 'SEC-5' }, supersedes: null }, { payloadValidators: PAYLOAD_VALIDATORS });
    expect(r.ok).toBe(false);
  });
  it('missing evidence reference and a ledger of another item are refused before any write', async () => {
    const s = new InMemoryGovernanceStore();
    expect((await reconcileHistory(s, { ...HIST_ITEM(), observedIn: undefined as any }, FULL, T0)).status).toBe('REFUSED');
    expect(await reconcileHistory(s, { ...HIST_ITEM(), projectId: '99999' }, FULL, T0)).toMatchObject({ status: 'REFUSED' });
    expect(s.stats.transactions).toBe(0);
  });
  it('a record stored under another item head is rejected (subject binding)', async () => {
    const s = await planted(); const h = (await s.get(historyHeadKey(ITEM_1)))!;
    await s.transact([{ key: historyHeadKey(ITEM_2), expectVersion: null, value: h.value }]);
    expect(await loadHistory(s, ITEM_2)).toEqual({ status: 'INVALID', code: 'HISTORY_HEAD_INVALID' });
  });
});

describe('installation isolation, key routing, retention, deletion', () => {
  it('two installations never see each other: separate stores, same item id and events', async () => {
    const a = new InMemoryGovernanceStore(), b = new InMemoryGovernanceStore();
    await reconcileHistory(a, HIST_ITEM(), FULL, T0);
    expect(await loadHistory(b, ITEM_1)).toEqual({ status: 'OK', history: { head: null, cellVersion: null, records: [], expired: 0, segments: 0 } });
    expect(b.keys()).toEqual([]);
    await reconcileHistory(b, HIST_ITEM(), ledger([link('77')]), T0);
    const la = await loadHistory(a, ITEM_1), lb = await loadHistory(b, ITEM_1);
    expect(la.status === 'OK' && la.history.records).toHaveLength(5); expect(lb.status === 'OK' && lb.history.records).toHaveLength(1);
  });
  it('record and head keys are governance-entity cells (one entity transaction), audit-period retention, covered by delete-all', async () => {
    const s = await (async () => { const x = new InMemoryGovernanceStore(); await reconcileHistory(x, HIST_ITEM(), FULL, T0); return x; })();
    for (const k of s.keys()) { expect(isGovernanceCellKey(k)).toBe(true); expect(['REMEDIATION', 'LINEAGE_HEAD']).toContain(familyForKey(k)); }
    expect(GOVERNANCE_ENTITY_PREFIXES.some(p => historyHeadKey(ITEM_1).startsWith(p))).toBe(true);
    expect(ttlFor('REMEDIATION')).toEqual({ unit: 'DAYS', value: 365 }); expect(ttlFor('LINEAGE_HEAD')).toEqual({ unit: 'DAYS', value: 365 });
    for (const f of ['REMEDIATION', 'LINEAGE_HEAD'] as const) expect(DELETION_COVERAGE.some(r => r.familyId === f && r.wiredInDeletionTool && r.coveredByPurePlanner)).toBe(true);
    expect(validateGovernanceRecord(JSON.parse((await s.get(s.keys().find(k => k.startsWith(KEY_FAMILIES.REMEDIATION.prefix))!))!.value), { payloadValidators: PAYLOAD_VALIDATORS }).ok).toBe(true);
    expect(eventKey(ITEM_1, 'LINKED', '1', 'x')).toBe(eventKey(ITEM_1, 'LINKED', '1', 'x'));
  });
});
