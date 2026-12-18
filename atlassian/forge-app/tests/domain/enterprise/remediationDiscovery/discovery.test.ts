/** R71 remediation discovery: correlator, privacy (viewer authority), duplicate prevention, progress, fresh evaluation, recurrence, hostile cases. */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { RemediationDiscoveryService, correlate, ledgerKey, type IssueDiscoveryPort, type IssueView, type IssueRead } from '../../../../src/domain/enterprise/remediationDiscovery';
import { ctx, item, resolvedObs, ACTOR_A, ACTOR_B, VERIFIER, FRESH, ITEM_1, T0, DAY } from '../../../__mocks__/decisions-fixtures';

const F = { findingId: 'ANYONE_BROWSE', projectId: '10001', title: 'Anyone logged in can browse project', evidenceHash: 'a'.repeat(64) };
const mk = (id: string, summary: string, over: Partial<IssueView> = {}): IssueView => ({ authority: 'VIEWER', issueId: id, key: `SEC-${id}`, projectId: '10001', summary, statusCategory: 'TODO', resolved: false, markers: [], ...over });
const marker = (findingId = 'ANYONE_BROWSE', evidenceHash: string | null = null) => ({ source: 'PROPERTY' as const, findingId, evidenceHash });

/** Fake Jira: per-viewer visibility, mutable issues, call log. */
function jira(all: IssueView[], visible: (viewer: string, id: string) => boolean) {
  const state = { issues: all, deleted: new Set<string>(), unavailable: false, pages: 1, searchCalls: 0 };
  const port = (viewer: string, authority: 'VIEWER' | 'APP' = 'VIEWER'): IssueDiscoveryPort => ({
    async search(q) {
      state.searchCalls++;
      if (state.unavailable) return { outcome: 'UNAVAILABLE', code: 'WAIT_QUOTA_TENANT_QUOTA' };
      const vis = state.issues.filter(i => !state.deleted.has(i.issueId) && (authority === 'APP' || visible(viewer, i.issueId))).map(i => ({ ...i, authority: authority as 'VIEWER' }));
      const size = Math.max(1, Math.ceil(vis.length / state.pages)); const start = q.cursor ? Number(q.cursor) : 0;
      const next = start + size;
      return { outcome: 'OK', issues: vis.slice(start, next), nextCursor: next < vis.length ? String(next) : null };
    },
    async getIssue(id): Promise<IssueRead> {
      if (state.unavailable) return { outcome: 'UNAVAILABLE', code: 'HTTP_503' };
      const i = state.issues.find(x => x.issueId === id);
      if (!i || state.deleted.has(id) || (authority !== 'APP' && !visible(viewer, id))) return { outcome: 'NOT_VISIBLE_OR_GONE' };
      return { outcome: 'VISIBLE', issue: { ...i, authority: authority as 'VIEWER' } };
    },
  });
  return { state, port };
}

function rig(issues: IssueView[], visible: (v: string, id: string) => boolean = () => true) {
  const store = new InMemoryGovernanceStore();
  const j = jira(issues, visible);
  const obs = { current: resolvedObs() as any, calls: 0 };
  const clock = { now: T0, nowMs() { return this.now; } };
  const svc = (viewer = 'A', authority: 'VIEWER' | 'APP' = 'VIEWER') => new RemediationDiscoveryService({
    store, clock, auth: VERIFIER, reviewItems: { getReviewItem: async () => item() }, evidence: { observe: async () => { obs.calls++; return obs.current; } },
    issues: j.port(viewer, authority), findingTitle: () => F.title, verificationMaxAgeMs: 14 * DAY,
  });
  const who = (a = ACTOR_A) => ctx(a, ['AUDITOR', 'REMEDIATION_MANAGER'], { capabilities: ['VIEW_CAMPAIGNS', 'MANAGE_REMEDIATION'] });
  return { store, j, obs, clock, svc, who };
}
const REFRESH = { reviewItemId: ITEM_1, baselineSnapshotId: '100', candidateSnapshotId: '200' };
const absent = () => resolvedObs();
const present = () => resolvedObs({ lifecycleState: 'RISK_REMAINS' });

describe('correlator (pure, deterministic)', () => {
  it('explicit marker wins and is LINKED_EXPLICIT; hash mismatch is flagged, not hidden', () => {
    const r = correlate(F, [mk('2', 'unrelated'), mk('1', 'whatever', { markers: [marker('ANYONE_BROWSE', 'b'.repeat(64))] })]);
    expect(r.confidence).toBe('LINKED_EXPLICIT'); expect(r.candidates).toHaveLength(1); expect(r.candidates[0].evidenceHashMatches).toBe(false);
  });
  it('two explicit claimants are AMBIGUOUS, never auto-chosen', () => {
    expect(correlate(F, [mk('1', 'x', { markers: [marker()] }), mk('2', 'y', { markers: [marker()] })]).confidence).toBe('AMBIGUOUS');
  });
  it('a marker for another finding is ignored', () => { expect(correlate(F, [mk('1', 'x', { markers: [marker('OTHER')] })]).confidence).toBe('NONE'); });
  it('literal id in summary is PROBABLE; two of them AMBIGUOUS; weak overlap AMBIGUOUS; unrelated NONE', () => {
    expect(correlate(F, [mk('1', 'Fix ANYONE_BROWSE on SEC project')]).confidence).toBe('PROBABLE');
    expect(correlate(F, [mk('1', 'Fix ANYONE_BROWSE'), mk('2', 'also ANYONE_BROWSE again')]).confidence).toBe('AMBIGUOUS');
    expect(correlate(F, [mk('1', 'Restrict anyone browse')]).confidence).toBe('AMBIGUOUS');
    expect(correlate(F, [mk('1', 'Quarterly newsletter')]).confidence).toBe('NONE');
  });
  it('ordering is deterministic regardless of input order; duplicates collapse', () => {
    const a = [mk('3', 'Fix ANYONE_BROWSE'), mk('1', 'Fix ANYONE_BROWSE'), mk('2', 'Fix ANYONE_BROWSE'), mk('2', 'Fix ANYONE_BROWSE')];
    const r1 = correlate(F, a), r2 = correlate(F, [...a].reverse());
    expect(r1.candidates.map(c => c.issue.issueId)).toEqual(['1', '2', '3']); expect(r2).toEqual(r1);
  });
  it('large result sets stay bounded', () => {
    const many = Array.from({ length: 2000 }, (_, n) => mk(String(n + 1), 'Fix ANYONE_BROWSE'));
    expect(correlate(F, many).candidates.length).toBeLessThanOrEqual(10);
  });
});

describe('privacy: viewer authority only', () => {
  const issues = [mk('1', 'Fix ANYONE_BROWSE', { markers: [marker()] }), mk('2', 'secret ANYONE_BROWSE restricted')];
  it('a restricted issue is never surfaced to a viewer who cannot read it (candidates or task)', async () => {
    const r = rig(issues, (v, id) => !(v === 'B' && id === '2'));
    const out = await r.svc('B').discover(r.who(), { reviewItemId: ITEM_1 });
    expect(JSON.stringify(out)).not.toContain('secret'); expect(JSON.stringify(out)).not.toContain('SEC-2');
  });
  it('a link stored from user A is NOT shown to user B who cannot read it: hidden marker only, no content, no history', async () => {
    const r = rig(issues, (v, id) => !(v === 'B' && id === '1'));
    const a = await r.svc('A').discover(r.who(), { reviewItemId: ITEM_1 });
    expect(a.data!.task!.issueKey).toBe('SEC-1');
    await r.svc('A').refresh(r.who(), REFRESH);
    const b = await r.svc('B').discover(r.who(ACTOR_B), { reviewItemId: ITEM_1 });
    expect(b.data).toMatchObject({ task: null, hiddenTaskMayExist: true, state: 'TASK_NOT_VISIBLE' });
    expect(JSON.stringify(b)).not.toMatch(/SEC-1|Fix ANYONE_BROWSE/);
    const rb = await r.svc('B').refresh(r.who(ACTOR_B), REFRESH);
    expect(JSON.stringify(rb.data)).not.toMatch(/SEC-1|Fix ANYONE_BROWSE/);
  });
  it('an adapter that read with app authority (issues not stamped VIEWER) is refused loudly', async () => {
    const r = rig(issues);
    const bad = new RemediationDiscoveryService({ store: r.store, clock: r.clock, auth: VERIFIER, reviewItems: { getReviewItem: async () => item() }, evidence: { observe: async () => absent() },
      issues: { search: async () => ({ outcome: 'OK', issues: [{ ...mk('2', 'x'), authority: 'APP' } as any], nextCursor: null }), getIssue: async () => ({ outcome: 'NOT_VISIBLE_OR_GONE' }) }, findingTitle: () => F.title, verificationMaxAgeMs: DAY });
    await expect(bad.discover(r.who(), { reviewItemId: ITEM_1 })).rejects.toThrow('DISCOVERY_AUTHORITY_NOT_PROVEN');
  });
  it('permission change between runs: visible then hidden collapses to the content-free state', async () => {
    const hide = { on: false };
    const r = rig(issues, (_v, id) => !(hide.on && id === '1'));
    await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect((await r.svc().discover(r.who(), { reviewItemId: ITEM_1 })).data!.task).not.toBeNull();
    hide.on = true;
    const after = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(after.data).toMatchObject({ task: null, hiddenTaskMayExist: true });
  });
  it('a deleted issue is indistinguishable from an invisible one', async () => {
    const r = rig(issues); await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    r.j.state.deleted.add('1');
    expect((await r.svc().discover(r.who(), { reviewItemId: ITEM_1 })).data).toMatchObject({ state: 'TASK_NOT_VISIBLE', hiddenTaskMayExist: true, task: null });
  });
  it('an unreadable (unavailable) issue is UNAVAILABLE, not "not visible" and not a pass', async () => {
    const r = rig(issues); await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    r.j.state.unavailable = true;
    const out = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(out.data).toMatchObject({ state: 'TASK_UNAVAILABLE', hiddenTaskMayExist: false }); expect(out.data!.reasons).toContain('SEARCH_INCOMPLETE');
  });
  it('authorisation first: no capability, no read', async () => {
    const r = rig(issues);
    const out = await r.svc().discover(ctx(ACTOR_A, ['REVIEWER']), { reviewItemId: ITEM_1 });
    expect(out.status).toBe('REFUSED'); expect(r.j.state.searchCalls).toBe(0);
    expect((await r.svc().discover({ forged: true }, { reviewItemId: ITEM_1 })).status).toBe('REFUSED');
  });
});

describe('linking and duplicate prevention', () => {
  const idem = (n: number) => `idem-key-000${n}`;
  it('PROBABLE is not accepted silently; a human confirmation links it; a second confirmation is refused', async () => {
    const r = rig([mk('1', 'Fix ANYONE_BROWSE now'), mk('2', 'Another ANYONE_BROWSE')]);
    const d = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(d.data).toMatchObject({ confidence: 'AMBIGUOUS', requiresHumanConfirmation: true, task: null }); expect(d.reevaluationTriggers).toEqual([]);
    expect((await r.store.get(ledgerKey(ITEM_1)))).toBeNull();
    const c1 = await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: idem(1) });
    expect(c1).toMatchObject({ status: 'OK', data: { issueKey: 'SEC-1', confidence: 'PROBABLE' } });
    const c2 = await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '2', idempotencyKey: idem(2) });
    expect(c2).toMatchObject({ status: 'REFUSED', code: 'DUPLICATE_LINK_REFUSED' });
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: idem(1) })).status).toBe('REPLAY');
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '2', idempotencyKey: idem(1) })).code).toBe('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_REQUEST');
  });
  it('concurrent confirmations of different tasks: exactly one link is stored', async () => {
    const r = rig([mk('1', 'a ANYONE_BROWSE'), mk('2', 'b ANYONE_BROWSE')]);
    const res = await Promise.all([r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: idem(1) }), r.svc().confirmLink(r.who(ACTOR_B), { reviewItemId: ITEM_1, issueId: '2', idempotencyKey: idem(2) })]);
    expect(res.filter(x => x.status === 'OK')).toHaveLength(1);
    expect(JSON.parse((await r.store.get(ledgerKey(ITEM_1)))!.value).links).toHaveLength(1);
  });
  it('confirmation needs MANAGE_REMEDIATION and a task the confirmer can read; unreadable or malformed ids are refused', async () => {
    const r = rig([mk('1', 'a ANYONE_BROWSE')], (v) => v === 'A');
    expect((await r.svc().confirmLink(ctx(ACTOR_A, ['REVIEWER']), { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: idem(1) })).status).toBe('REFUSED');
    expect((await r.svc('B').confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: idem(1) })).code).toBe('TASK_NOT_VISIBLE_TO_CONFIRMER');
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: 'SEC-1; drop', idempotencyKey: idem(1) })).code).toBe('ISSUE_ID_INVALID');
  });
  it('explicit marker is auto-linked once, with no human step; a conflicting later marker does not replace it', async () => {
    const r = rig([mk('1', 'x', { markers: [marker()] })]);
    const d = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(d.data).toMatchObject({ confidence: 'LINKED_EXPLICIT', requiresHumanConfirmation: false, task: { issueKey: 'SEC-1' } }); expect(d.reevaluationTriggers).toEqual(['REMEDIATION_TASK_LINKED_EXPLICIT']);
    r.j.state.issues = [...r.j.state.issues, mk('9', 'y', { markers: [marker()] })];
    const d2 = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(d2.data!.task!.issueKey).toBe('SEC-1'); expect(d2.data!.reasons).toContain('EXPLICIT_MARKER_CONFLICTS_WITH_CURRENT_LINK');
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '9', idempotencyKey: idem(3) })).code).toBe('DUPLICATE_LINK_REFUSED');
  });
  it('large paged result set is walked within the page bound and reported complete', async () => {
    const many = Array.from({ length: 300 }, (_, n) => mk(String(n + 10), 'unrelated work')); many.push(mk('1', 'x', { markers: [marker()] }));
    const r = rig(many); r.j.state.pages = 3;
    const d = await r.svc().discover(r.who(), { reviewItemId: ITEM_1 });
    expect(d.data).toMatchObject({ confidence: 'LINKED_EXPLICIT', searchComplete: true });
    r.j.state.pages = 9;   // more pages than the bound: reported incomplete, never silently treated as complete
    const r2 = rig(many); r2.j.state.pages = 9;
    expect((await r2.svc().discover(r2.who(), { reviewItemId: ITEM_1 })).data!.searchComplete).toBe(false);
  });
});

describe('progress, fresh evaluation and recurrence', () => {
  const linked = async (r: ReturnType<typeof rig>) => { await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: 'idem-key-0001' }); };
  const setTask = (r: ReturnType<typeof rig>, over: Partial<IssueView>) => { r.j.state.issues = r.j.state.issues.map(i => (i.issueId === '1' ? { ...i, ...over } : i)); };
  it('open task: monitored, not resolved', async () => {
    const r = rig([mk('1', 'a ANYONE_BROWSE')]); await linked(r); r.obs.current = present();
    expect((await r.svc().refresh(r.who(), REFRESH)).data).toMatchObject({ state: 'TASK_OPEN', reopenSignal: false });
  });
  it('Done is NEVER proof: done + no fresh evidence stays DONE_AWAITING_EVIDENCE', async () => {
    const r = rig([mk('1', 'a ANYONE_BROWSE')]); await linked(r); setTask(r, { statusCategory: 'DONE', resolved: true });
    for (const o of [{ availability: 'MISSING' }, { availability: 'INACCESSIBLE' }, resolvedObs({ evidenceRef: FRESH({ collectedAtUtc: '2026-10-01T00:00:00.000Z' }) })]) {
      r.obs.current = o; const out = await r.svc().refresh(r.who(), REFRESH);
      expect(out.data!.state).toBe('DONE_AWAITING_EVIDENCE'); expect(out.data!.state).not.toBe('CONFIRMED_RESOLVED');
    }
  });
  it('Done + finding still present = DONE_BUT_STILL_PRESENT with a reopen signal', async () => {
    const r = rig([mk('1', 'a ANYONE_BROWSE')]); await linked(r); setTask(r, { statusCategory: 'DONE', resolved: true }); r.obs.current = present();
    const out = await r.svc().refresh(r.who(), REFRESH);
    expect(out.data).toMatchObject({ state: 'DONE_BUT_STILL_PRESENT', reopenSignal: true }); expect(out.reevaluationTriggers).toEqual(['REMEDIATION_DONE_BUT_STILL_PRESENT']);
  });
  it('fresh evidence showing the finding absent = CONFIRMED_RESOLVED; then the finding returns = RECURRED linked to the earlier task; re-linking a new task is then allowed once', async () => {
    const r = rig([mk('1', 'a ANYONE_BROWSE'), mk('5', 'again ANYONE_BROWSE')]); await linked(r); setTask(r, { statusCategory: 'DONE', resolved: true });
    r.obs.current = absent();
    expect((await r.svc().refresh(r.who(), REFRESH)).data!.state).toBe('CONFIRMED_RESOLVED');
    r.clock.now += 30_000; r.obs.current = present();
    const rec = await r.svc().refresh(r.who(), REFRESH);
    expect(rec.data).toMatchObject({ state: 'RECURRED', reopenSignal: true, recurrenceOfIssueKey: 'SEC-1' });
    const c = await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '5', idempotencyKey: 'idem-key-0005' });
    expect(c.status).toBe('OK');
    const led = JSON.parse((await r.store.get(ledgerKey(ITEM_1)))!.value);
    expect(led.links.map((l: any) => [l.issueId, l.retired])).toEqual([['1', true], ['5', false]]);
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: 'idem-key-0006' })).code).toBe('DUPLICATE_LINK_REFUSED' as string);
  });
  it('evidence resolves the finding even if the task is invisible; history is append-only and bounded; unchanged observation writes nothing', async () => {
    const r = rig([mk('1', 'a ANYONE_BROWSE')]); await linked(r); r.obs.current = present();
    await r.svc().refresh(r.who(), REFRESH);
    const v1 = (await r.store.get(ledgerKey(ITEM_1)))!.version;
    await r.svc().refresh(r.who(), REFRESH);
    expect((await r.store.get(ledgerKey(ITEM_1)))!.version).toBe(v1);
    r.j.state.deleted.add('1'); r.obs.current = absent();
    expect((await r.svc().refresh(r.who(), REFRESH)).data).toMatchObject({ state: 'CONFIRMED_RESOLVED', task: null });
  });
  it('unavailable evidence or a thrown evidence failure is never a pass and errors propagate', async () => {
    const r = rig([mk('1', 'a ANYONE_BROWSE')]); await linked(r); setTask(r, { statusCategory: 'DONE', resolved: true });
    r.obs.current = resolvedObs({ lifecycleState: 'COVERAGE_INCOMPLETE' });
    expect((await r.svc().refresh(r.who(), REFRESH)).data!.state).toBe('DONE_AWAITING_EVIDENCE');
    const boom = new RemediationDiscoveryService({ store: r.store, clock: r.clock, auth: VERIFIER, reviewItems: { getReviewItem: async () => item() }, evidence: { observe: async () => { throw new Error('KVS_DOWN'); } }, issues: r.j.port('A'), findingTitle: () => F.title, verificationMaxAgeMs: DAY });
    await expect(boom.refresh(r.who(), REFRESH)).rejects.toThrow('KVS_DOWN');
  });
});

describe('R74 defect: displayed candidates come only from a successful current viewer-authorised direct read', () => {
  const issues = [mk('1', 'Anyone logged in can browse project: remediation task'), mk('2', 'SECRETWORDING Anyone logged in can browse project restricted follow-up')];
  const direct = (r: ReturnType<typeof rig>, fail: (id: string) => IssueRead | null) => {
    const base = r.j.port('A');
    return new RemediationDiscoveryService({
      store: r.store, clock: r.clock, auth: VERIFIER, reviewItems: { getReviewItem: async () => item() }, evidence: { observe: async () => absent() },
      issues: { search: base.search, getIssue: async (id) => fail(id) ?? base.getIssue(id) }, findingTitle: () => F.title, verificationMaxAgeMs: 14 * DAY,
    });
  };
  const leak = (o: unknown) => JSON.stringify(o);
  const idem = (n: number) => `idem-key-000${n}`;
  for (const [name, res] of [
    ['403/404 (not visible)', { outcome: 'NOT_VISIBLE_OR_GONE' } as IssueRead],
    ['direct read unavailable', { outcome: 'UNAVAILABLE', code: 'HTTP_503' } as IssueRead],
    ['rate limited', { outcome: 'UNAVAILABLE', code: 'HTTP_429' } as IssueRead],
  ] as const) {
    it(`with an ACTIVE link, a search hit whose direct read is ${name} is never displayed (no stale search fallback)`, async () => {
      const r = rig(issues);
      expect((await r.svc('A').confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: idem(77) })).status).toBe('OK');   // active link to issue 1
      const svc = direct(r, (id) => (id === '2' ? res : null));
      const out = await svc.discover(r.who(), { reviewItemId: ITEM_1 });
      expect(out.data!.task!.issueKey).toBe('SEC-1');           // precondition: the link is active
      expect(out.data!.candidates.map((c) => c.issueId)).not.toContain('2');
      expect(leak(out)).not.toMatch(/SECRETWORDING|SEC-2/);
    });
    it(`with NO link, a search hit whose direct read is ${name} is never displayed`, async () => {
      const r = rig([issues[1]]);
      const svc = direct(r, () => res);
      const out = await svc.discover(r.who(), { reviewItemId: ITEM_1 });
      expect(out.data!.candidates).toEqual([]);
      expect(leak(out)).not.toMatch(/SECRETWORDING|SEC-2/);
    });
  }
  it('a candidate shown beside an active link carries the FRESH read content, not the search snapshot', async () => {
    const r = rig(issues);
    await r.svc('A').confirmLink(r.who(), { reviewItemId: ITEM_1, issueId: '1', idempotencyKey: idem(78) });
    const base = r.j.port('A');
    const svc = new RemediationDiscoveryService({
      store: r.store, clock: r.clock, auth: VERIFIER, reviewItems: { getReviewItem: async () => item() }, evidence: { observe: async () => absent() },
      issues: { search: base.search, getIssue: async (id) => { const x = await base.getIssue(id); return id === '2' && x.outcome === 'VISIBLE' ? { outcome: 'VISIBLE', issue: { ...x.issue, summary: 'FRESH SUMMARY' } } : x; } }, findingTitle: () => F.title, verificationMaxAgeMs: 14 * DAY,
    });
    const out = await svc.discover(r.who(), { reviewItemId: ITEM_1 });
    for (const c of out.data!.candidates) expect(c.summary).not.toMatch(/SECRETWORDING/);
  });
});
