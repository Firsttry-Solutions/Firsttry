/** R72: marker-less correlation (context signals), thresholds, auto-link rules, permission race, hostile cases. Pure and service level, fake Jira with per-viewer visibility. */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { RemediationDiscoveryService, correlateContext, CONTEXT_POLICY, usableTerms, buildRemediationDisplay, ledgerKey, type FindingContext, type IssueDiscoveryPort, type IssueRead, type IssueView, type SearchSource } from '../../../../src/domain/enterprise/remediationDiscovery';
import { ctx, item, resolvedObs, ACTOR_A, ACTOR_B, VERIFIER, ITEM_1, T0, DAY } from '../../../__mocks__/decisions-fixtures';

const F = { findingId: 'ANYONE_BROWSE', projectId: '10001', title: 'anyone browse', evidenceHash: 'a'.repeat(64) };
const OBS = Date.parse('2026-11-01T10:00:00.000Z');
const CTX: FindingContext = { projectKey: 'PAYROLL', resourceTerms: ['PAYROLL', 'contractors-eu'], observedAtMs: OBS };
const mk = (id: string, summary: string, over: Partial<IssueView> = {}): IssueView => ({
  authority: 'VIEWER', issueId: id, key: `SEC-${id}`, projectId: '10001', summary, statusCategory: 'TODO', resolved: false, markers: [],
  issueType: 'Task', components: [], labels: [], createdAtMs: OBS + DAY, linkedIssueIds: [], ...over,
});

describe('context correlator (pure, deterministic)', () => {
  it('a resource name plus the project key plus same project, type and time clear STRONG_AUTHORISED; the class carries its signals', () => {
    const r = correlateContext(F, CTX, [mk('1', 'Remove contractors-eu group from PAYROLL browse grant'), mk('2', 'Rotate the printer firmware')]);
    expect(r.confidence).toBe('STRONG_AUTHORISED'); expect(r.candidates[0].issue.issueId).toBe('1');
    expect(r.candidates[0].reasons).toEqual(expect.arrayContaining(['RESOURCE_TERM', 'PROJECT_KEY_MENTION', 'SAME_PROJECT', 'ACTIONABLE_TYPE', 'CREATED_AFTER_OBSERVATION']));
  });
  it('context-only signals (same project, Task type, recent) never match; a single resource term alone is weak, never strong', () => {
    expect(correlateContext(F, CTX, [mk('1', 'Update the quarterly report template')]).confidence).toBe('NONE');
    const r = correlateContext(F, CTX, [mk('1', 'Review contractors-eu')]);
    expect(r.confidence).not.toBe('STRONG_AUTHORISED'); expect(['AMBIGUOUS', 'PROBABLE']).toContain(r.confidence);
  });
  it('a candidate created BEFORE the finding was observed, or with an unknown observation time, is never strong (temporal plausibility is unprovable)', () => {
    const issue = mk('1', 'Remove contractors-eu group from PAYROLL browse grant');
    expect(correlateContext(F, CTX, [{ ...issue, createdAtMs: OBS - DAY }]).confidence).toBe('PROBABLE');
    expect(correlateContext(F, { ...CTX, observedAtMs: null }, [issue]).confidence).toBe('PROBABLE');
    expect(correlateContext(F, CTX, [{ ...issue, createdAtMs: null }]).confidence).toBe('PROBABLE');
  });
  it('a second plausible ticket makes the match AMBIGUOUS: the best one is not chosen for the user', () => {
    const r = correlateContext(F, CTX, [mk('1', 'Remove contractors-eu group from PAYROLL browse grant'), mk('2', 'Also drop contractors-eu from PAYROLL')]);
    expect(r.confidence).toBe('AMBIGUOUS'); expect(r.reasons).toContain('MULTIPLE_PLAUSIBLE_MATCHES'); expect(r.candidates.every(c => c.confidence === 'AMBIGUOUS')).toBe(true);
  });
  it('a lookalike in another project does not make the real match ambiguous when it is only weak; a strong lookalike does', () => {
    const real = mk('1', 'Remove contractors-eu group from PAYROLL browse grant');
    const weak = mk('2', 'contractors-eu onboarding', { projectId: '20002', issueType: 'Epic', createdAtMs: OBS - DAY });
    expect(correlateContext(F, CTX, [real, weak]).confidence).toBe('STRONG_AUTHORISED');
    const strong = mk('3', 'Remove contractors-eu from PAYROLL access', { projectId: '20002' });
    expect(correlateContext(F, CTX, [real, strong]).confidence).toBe('AMBIGUOUS');
  });
  it('generic and short terms are ignored and counted, never matched', () => {
    expect(usableTerms(['admin', 'Users', 'dev', 'contractors-eu', 'CONTRACTORS-EU', ' ']).used).toEqual(['contractors-eu']);
    expect(usableTerms(['admin', 'dev']).ignored).toBe(2);
    expect(correlateContext(F, { ...CTX, resourceTerms: ['admin', 'jira-administrators'] }, [mk('1', 'admin cleanup for jira administrators team')]).confidence).not.toBe('STRONG_AUTHORISED');
  });
  it('terms match as whole phrases only (no substring hit)', () => {
    expect(correlateContext(F, { ...CTX, resourceTerms: ['contractors'] }, [mk('1', 'Remove contractorsXL grant')]).confidence).toBe('NONE');
  });
  it('a link to an anchor adds a RELATIONSHIP signal; the relation alone is weak', () => {
    const anchor = mk('1', 'Remove contractors-eu group from PAYROLL', { linkedIssueIds: ['2'] });
    const child = mk('2', 'Verify access after change', { linkedIssueIds: ['1'] });
    const r = correlateContext(F, CTX, [anchor, child]);
    expect(r.candidates.find(c => c.issue.issueId === '2')!.reasons).toContain('LINKED_TO_RELATED');
  });
  it('deterministic: input order does not change class, order or scores', () => {
    const xs = [mk('3', 'PAYROLL contractors-eu cleanup'), mk('1', 'contractors-eu removal PAYROLL'), mk('2', 'Rotate printer firmware')];
    const a = correlateContext(F, CTX, xs), b = correlateContext(F, CTX, [...xs].reverse());
    expect(b.confidence).toBe(a.confidence); expect(b.candidates.map(c => [c.issue.issueId, c.score])).toEqual(a.candidates.map(c => [c.issue.issueId, c.score]));
  });
  it('wording that grants or adds access vetoes STRONG (intent unclear); a removal that says "grant" as a noun does not', () => {
    expect(correlateContext(F, CTX, [mk('1', 'Add contractors-eu group to PAYROLL browse')]).confidence).toBe('PROBABLE');
    expect(correlateContext(F, CTX, [mk('1', 'Grant contractors-eu access on PAYROLL')]).confidence).toBe('PROBABLE');
    expect(correlateContext(F, CTX, [mk('1', 'Remove contractors-eu browse grant from PAYROLL')]).confidence).toBe('STRONG_AUTHORISED');
  });
  it('the project key alone, or a weak lexical echo alone, is never independent evidence', () => {
    expect(correlateContext(F, CTX, [mk('1', 'Quarterly review PAYROLL')]).confidence).toBe('NONE');
    expect(correlateContext(F, { ...CTX, resourceTerms: [] }, [mk('1', 'Who can browse PAYROLL stuff')]).confidence).not.toBe('STRONG_AUTHORISED');
  });
  it('policy constants are the documented ones', () => { expect(CONTEXT_POLICY).toMatchObject({ strongMinScore: 8, probableMinScore: 5, weakMinScore: 3, minEvidenceFamiliesForStrong: 2 }); });
});

/** Fake Jira honouring sources and per-viewer visibility; a stale index can show an issue the direct read refuses (the permission race). */
function jira(all: IssueView[], visible: (viewer: string, id: string) => boolean = () => true) {
  const st = { issues: all, staleIndex: new Set<string>(), searches: [] as Array<{ source: SearchSource | 'DEFAULT'; viewer: string }>, gets: [] as string[], pageSize: 100 };
  const hay = (i: IssueView) => [i.summary, ...(i.labels ?? []), ...(i.components ?? [])].join(' ').toLowerCase();
  const port = (viewer: string): IssueDiscoveryPort => ({
    async search(q) {
      st.searches.push({ source: q.source ?? 'DEFAULT', viewer });
      const src = q.source ?? 'EXPLICIT';
      const seeSearch = (i: IssueView) => visible(viewer, i.issueId) || (st.staleIndex.has(i.issueId) && viewer === 'STALE');
      let hits = st.issues.filter(seeSearch);
      if (src === 'EXPLICIT') hits = hits.filter(i => hay(i).includes(q.findingId.toLowerCase()) || (i.labels ?? []).includes(`ft-finding-${q.findingId}`) || i.markers.length > 0);
      else if (src === 'CONTEXT') hits = hits.filter(i => q.terms.some(t => hay(i).includes(t.toLowerCase())));
      else hits = hits.filter(i => (q.ids ?? []).includes(i.issueId));
      const start = q.cursor ? Number(q.cursor) : 0; const next = start + st.pageSize;
      return { outcome: 'OK', issues: hits.slice(start, next).map(i => ({ ...i })), nextCursor: next < hits.length ? String(next) : null };
    },
    async getIssue(id): Promise<IssueRead> {
      st.gets.push(id);
      const i = st.issues.find(x => x.issueId === id);
      return i && visible(viewer, id) ? { outcome: 'VISIBLE', issue: { ...i } } : { outcome: 'NOT_VISIBLE_OR_GONE' };
    },
  });
  return { st, port };
}
function rig(issues: IssueView[], visible?: (v: string, id: string) => boolean, c: FindingContext | null = CTX) {
  const store = new InMemoryGovernanceStore(); const j = jira(issues, visible);
  const clock = { now: T0, nowMs() { return this.now; } };
  const svc = (viewer = 'A') => new RemediationDiscoveryService({
    store, clock, auth: VERIFIER, reviewItems: { getReviewItem: async () => item() }, evidence: { observe: async () => resolvedObs() },
    issues: j.port(viewer), findingTitle: () => F.title, verificationMaxAgeMs: 14 * DAY, ...(c ? { findingContext: async () => c } : {}),
  });
  const who = (a = ACTOR_A) => ctx(a, ['AUDITOR', 'REMEDIATION_MANAGER'], { capabilities: ['VIEW_CAMPAIGNS', 'MANAGE_REMEDIATION'] });
  const ledger = async () => { const cell = await store.get(ledgerKey(ITEM_1)); return cell ? JSON.parse(cell.value) : null; };
  return { store, j, svc, who, ledger };
}
const REAL = () => mk('1', 'Remove contractors-eu group from PAYROLL browse grant');

describe('discovery without any marker', () => {
  it('a unique strong match is auto-linked, labelled AUTO_STRONG with its signals; the ledger holds the id only', async () => {
    const r = rig([REAL(), mk('2', 'Rotate printer firmware')]);
    const d = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(d.status).toBe('OK'); expect(d.reevaluationTriggers).toEqual(['REMEDIATION_TASK_LINKED_AUTO']);
    expect(d.data).toMatchObject({ confidence: 'STRONG_AUTHORISED', linkSource: 'AUTO_STRONG', requiresHumanConfirmation: false, task: { issueKey: 'SEC-1' } });
    expect(d.data!.linkSignals).toEqual(expect.arrayContaining(['RESOURCE_TERM', 'PROJECT_KEY_MENTION']));
    const raw = JSON.stringify(await r.ledger());
    expect(raw).not.toMatch(/SEC-1|contractors|PAYROLL|Remove/); expect(JSON.parse(raw).links[0]).toMatchObject({ issueId: '1', source: 'AUTO_STRONG' });
  });
  it('an ambiguous multi-match stays unresolved: nothing is linked, both are suggestions needing a human', async () => {
    const r = rig([REAL(), mk('2', 'Also drop contractors-eu from PAYROLL')]);
    const d = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(d.reevaluationTriggers).toEqual([]); expect(await r.ledger()).toBeNull();
    expect(d.data).toMatchObject({ confidence: 'AMBIGUOUS', requiresHumanConfirmation: true, task: null, state: 'NO_LINK' }); expect(d.data!.candidates).toHaveLength(2);
  });
  it('a probable single candidate is only a suggestion; a human confirmation links it through the existing pipeline', async () => {
    const r = rig([mk('1', 'Review contractors-eu access', { createdAtMs: OBS - DAY })]);
    const d = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(d.data).toMatchObject({ confidence: 'PROBABLE', requiresHumanConfirmation: true, task: null }); expect(await r.ledger()).toBeNull();
    const c = await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: 'confirm-1-abc' });
    expect(c).toMatchObject({ status: 'OK', data: { issueKey: 'SEC-1' } });
    expect((await r.ledger()).links[0]).toMatchObject({ issueId: '1', source: 'HUMAN_CONFIRMED' });
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: 'confirm-2-abc' })).code).toBe('DUPLICATE_LINK_REFUSED');
  });
  it('an incomplete search never auto-links a strong match (a competing ticket may be on the missing page)', async () => {
    const r = rig([REAL()]); r.j.st.pageSize = 1;
    const many = Array.from({ length: 9 }, (_, n) => mk(String(100 + n), `contractors-eu note ${n}`, { issueType: 'Epic', createdAtMs: OBS - DAY }));
    r.j.st.issues = [REAL(), ...many];
    const d = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(d.data!.searchComplete).toBe(false); expect(d.data!.reasons).toContain('SEARCH_INCOMPLETE'); expect(await r.ledger()).toBeNull();
  });
  it('without server-side context nothing new happens (R71 behaviour): no context search is issued', async () => {
    const r = rig([REAL()], undefined, null);
    const d = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(d.data!.confidence).toBe('NONE'); expect(r.j.st.searches.every(s => s.source === 'DEFAULT')).toBe(true);
  });
  it('the three sources are queried as the viewer, bounded: explicit, context, related', async () => {
    const anchor = mk('1', 'contractors-eu PAYROLL cleanup', { linkedIssueIds: ['7'] }); const rel = mk('7', 'Follow-up verification', { linkedIssueIds: ['1'] });
    const r = rig([anchor, rel, mk('2', 'unrelated')]);
    const d = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(r.j.st.searches.map(s => s.source)).toEqual(['DEFAULT', 'CONTEXT', 'RELATED']); expect(r.j.st.searches.every(s => s.viewer === 'A')).toBe(true);
    expect(d.status).toBe('OK');
  });
  it('a Done ticket is never proof: an auto-linked Done task is DONE_AWAITING_EVIDENCE, and the finding is never marked corrected by it', async () => {
    const r = rig([{ ...REAL(), statusCategory: 'DONE', resolved: true }]);
    const d = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(d.data!.state).toBe('DONE_AWAITING_EVIDENCE'); expect(d.data!.reasons).toContain('DONE_IS_NOT_PROOF');
    const text = JSON.stringify(buildRemediationDisplay(d.data!)); expect(text).toMatch(/Done ticket is not proof/); expect(text).not.toMatch(/resolved because|Fixed/);
  });
});

describe('permission race and privacy', () => {
  it('a restricted issue is never shown to a lower viewer; they learn only that a task may exist', async () => {
    const r = rig([REAL()], (v, id) => v === 'A' || id !== '1');
    await r.svc('A').discover(r.who(), { reviewItemId: ITEM_1 });   // privileged viewer links it
    const low = await r.svc('LOW').discover(r.who(ACTOR_B), { reviewItemId: ITEM_1 });
    expect(low.data).toMatchObject({ hiddenTaskMayExist: true, task: null, candidates: [], confidence: 'NONE', linkSource: null, linkSignals: [] });
    const shown = JSON.stringify([low.data, buildRemediationDisplay(low.data!)]);
    expect(shown).not.toMatch(/SEC-1|Remove|PAYROLL|contractors|AUTO_STRONG|strong match/); expect(shown).toMatch(/may exist that you cannot see/);
  });
  it('visibility revoked between calls: the same viewer sees the content first, then only the hidden marker (stored data is never shown)', async () => {
    let revoked = false; const r = rig([REAL()], (_v, id) => !(revoked && id === '1'));
    const a = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 }); expect(a.data!.task).toMatchObject({ issueKey: 'SEC-1' });
    revoked = true;
    const b = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(b.data).toMatchObject({ task: null, hiddenTaskMayExist: true, candidates: [] }); expect(JSON.stringify(b.data)).not.toMatch(/SEC-1|Remove contractors/);
  });
  it('a stale search index that still lists a just-hidden issue never displays or auto-links it: the direct re-read drops it', async () => {
    const r = rig([REAL()], (v) => v !== 'STALE'); r.j.st.staleIndex.add('1');
    const d = await r.svc('STALE').discover(r.who(), { reviewItemId: ITEM_1 });
    expect(d.data).toMatchObject({ task: null, candidates: [], confidence: 'NONE' }); expect(await r.ledger()).toBeNull(); expect(JSON.stringify(d)).not.toMatch(/SEC-1/);
  });
  it('after the race drops a decoy, the recomputed result is over what the viewer can read now', async () => {
    const decoy = mk('2', 'Also drop contractors-eu from PAYROLL'); const r = rig([REAL(), decoy], (v, id) => !(v === 'STALE' && id === '2')); r.j.st.staleIndex.add('2');
    const d = await r.svc('STALE').discover(r.who(), { reviewItemId: ITEM_1 });
    expect(d.data!.candidates.map(c => c.issueId)).not.toContain('2'); expect(d.data!.task).toMatchObject({ issueKey: 'SEC-1' });
  });
  it('a viewer who cannot see the task records no observation of it, and an unresolved task stays a viewer-independent fact', async () => {
    let hide = false; const r = rig([REAL()], (_v, id) => !(hide && id === '1'));
    await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    await r.svc().refresh(r.who(), { reviewItemId: ITEM_1, baselineSnapshotId: '100', candidateSnapshotId: '200' });
    const before = (await r.ledger()).observations.length; hide = true;
    const v = await r.svc('LOW').refresh(r.who(ACTOR_B), { reviewItemId: ITEM_1, baselineSnapshotId: '100', candidateSnapshotId: '200' });
    expect(v.data).toMatchObject({ hiddenTaskMayExist: true, task: null, confidence: 'NONE', linkSource: null });
    expect((await r.ledger()).observations.some((o: any) => o.task === 'NOT_VISIBLE_OR_GONE')).toBe(false); expect((await r.ledger()).observations).toHaveLength(before);
  });
  it('deleted and hidden are indistinguishable', async () => {
    const hidden = rig([REAL()], (v) => v === 'A'); await hidden.svc('A').discover(hidden.who(), { reviewItemId: ITEM_1 });
    const deleted = rig([REAL()]); await deleted.svc().discover(deleted.who(), { reviewItemId: ITEM_1 }); deleted.j.st.issues = [];
    const h = await hidden.svc('B').discover(hidden.who(ACTOR_B), { reviewItemId: ITEM_1 }); const g = await deleted.svc().discover(deleted.who(), { reviewItemId: ITEM_1 });
    expect(JSON.stringify(h.data!.reasons)).toBe(JSON.stringify(g.data!.reasons)); expect([h.data!.hiddenTaskMayExist, h.data!.task]).toEqual([g.data!.hiddenTaskMayExist, g.data!.task]);
  });
  it('the display of a hidden task and of a revoked viewer carries no restricted identity (key, summary, signals)', () => {
    const d = buildRemediationDisplay({ reviewItemId: ITEM_1, findingId: 'X', state: 'TASK_NOT_VISIBLE', confidence: 'NONE', requiresHumanConfirmation: false, task: null, candidates: [], hiddenTaskMayExist: true, reopenSignal: false, recurrenceOfIssueKey: null, reasons: [], searchComplete: true, version: 3, linkSource: null, linkSignals: [] });
    expect(JSON.stringify(d)).toMatch(/may exist that you cannot see/); expect(JSON.stringify(d)).not.toMatch(/SEC-|summary/);
  });
});

describe('human control of automatic links', () => {
  it('a rejected automatic link is retired, never auto-linked again, and a human may then confirm another task', async () => {
    const r = rig([REAL(), mk('9', 'Other work', { issueType: 'Epic' })]);
    await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    const rej = await r.svc().rejectLink(r.who(), { reviewItemId: ITEM_1, idempotencyKey: 'reject-key-1' }); expect(rej.status).toBe('OK'); expect(rej.audit[0]).toMatchObject({ kind: 'REMEDIATION_LINK_REJECT', outcome: 'ALLOWED' });
    expect((await r.svc().rejectLink(r.who(), { reviewItemId: ITEM_1, idempotencyKey: 'reject-key-1' })).status).toBe('REPLAY');
    const again = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(again.data).toMatchObject({ task: null, state: 'NO_LINK' }); expect(again.reevaluationTriggers).toEqual([]);
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: 'confirm-after' })).code).toBe('TASK_PREVIOUSLY_REJECTED');
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '9', idempotencyKey: 'confirm-other' })).status).toBe('OK');
  });
  it('rejecting needs MANAGE_REMEDIATION and a human actor; a viewer-only context is refused', async () => {
    const r = rig([REAL()]); await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    const viewerOnly = ctx(ACTOR_A, ['AUDITOR'], { capabilities: ['VIEW_CAMPAIGNS'] });
    expect((await r.svc().rejectLink(viewerOnly, { reviewItemId: ITEM_1, idempotencyKey: 'reject-key-2' })).status).toBe('REFUSED');
    expect((await r.svc().confirmLink(viewerOnly, { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: 'confirm-key-9' })).status).toBe('REFUSED');
  });
  it('an issue the viewer cannot read cannot be confirmed (404 is the same answer for hidden and deleted)', async () => {
    const r = rig([REAL()], (v) => v === 'A');
    expect((await r.svc('LOW').confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: 'confirm-low-1' })).code).toBe('TASK_NOT_VISIBLE_TO_CONFIRMER');
  });
  it('an app-authority (non-VIEWER) issue anywhere in a result voids the whole discovery (fail closed)', async () => {
    const r = rig([REAL()]);
    const svc = new RemediationDiscoveryService({ store: r.store, clock: { nowMs: () => T0 }, auth: VERIFIER, reviewItems: { getReviewItem: async () => item() }, evidence: { observe: async () => resolvedObs() }, findingTitle: () => 'x', verificationMaxAgeMs: DAY,
      findingContext: async () => CTX, issues: { search: async () => ({ outcome: 'OK', issues: [{ ...REAL(), authority: 'APP' as never }], nextCursor: null }), getIssue: async () => ({ outcome: 'NOT_VISIBLE_OR_GONE' }) } });
    await expect(svc.discover(r.who(), { reviewItemId: ITEM_1 })).rejects.toThrow('DISCOVERY_AUTHORITY_NOT_PROVEN');
  });
  it('the item-id, issue-id and idempotency-key inputs are validated (hostile shapes refused before any read)', async () => {
    const r = rig([REAL()]);
    for (const bad of [{ reviewItemId: "rvw_x'; DROP" }, { reviewItemId: ITEM_1, issueId: '1 OR 1=1', idempotencyKey: 'confirm-key-9' }]) {
      const o = await r.svc().confirmLink(r.who(), bad as never); expect(o.status).toBe('REFUSED');
    }
    expect(r.j.st.gets).toEqual([]);
  });
  it('large result sets: the candidate list is bounded and the walk reports incompleteness', async () => {
    const r = rig(Array.from({ length: 400 }, (_, n) => mk(String(1000 + n), `contractors-eu PAYROLL change ${n}`))); r.j.st.pageSize = 50;
    const d = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(d.data!.candidates.length).toBeLessThanOrEqual(5); expect(d.data!.confidence).toBe('AMBIGUOUS'); expect(await r.ledger()).toBeNull();
  });
});
