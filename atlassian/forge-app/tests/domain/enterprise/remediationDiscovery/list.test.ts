/** R74: per-finding list (no review item id), bounded Jira use, incomplete-search safety, cross-campaign continuity. Synthetic fixtures only: no precision/recall or customer claim. */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { RemediationDiscoveryService, ledgerKey, type IssueDiscoveryPort, type IssueView, type ListedFinding } from '../../../../src/domain/enterprise/remediationDiscovery';
import { sha256Hex } from '../../../../src/domain/enterprise/canonical';
import { remediationLinkKey } from '../../../../src/domain/enterprise/storageKeys';
import { ctx, item, resolvedObs, ACTOR_A, ACTOR_B, VERIFIER, T0, DAY } from '../../../__mocks__/decisions-fixtures';

const rid = (n: number): string => `rvw_${n.toString(16).padStart(32, '0')}`;
const mk = (id: string, summary: string, over: Partial<IssueView> = {}): IssueView => ({ authority: 'VIEWER', issueId: id, key: `SEC-${id}`, projectId: '10001', summary, statusCategory: 'TODO', resolved: false, markers: [], ...over });
const lab = (findingId: string) => ({ source: 'LABEL' as const, findingId, evidenceHash: null });
const fid = (n: number): string => `FND_${n}`;
const lf = (n: number, over: Partial<ListedFinding> & { scope?: string } = {}, campaign = 'cmp_1'): ListedFinding => ({ item: item({ reviewItemId: rid(n), findingId: fid(n), campaignId: campaign } as never), severity: 'MEDIUM', exposure: 1, decided: false, ...over });

interface Fake { issues: IssueView[]; counts: { search: number; get: number; batched: number }; hidden: Set<string>; getMode: Map<string, 'UNAVAILABLE' | 'THROW'>; incomplete: boolean; authority: 'VIEWER' | 'APP' }
function fake(issues: IssueView[]): { st: Fake; port: IssueDiscoveryPort } {
  const st: Fake = { issues, counts: { search: 0, get: 0, batched: 0 }, hidden: new Set(), getMode: new Map(), incomplete: false, authority: 'VIEWER' };
  const port: IssueDiscoveryPort = {
    async search(q) {
      st.counts.search++; if (q.findingIds) st.counts.batched++;
      const ids = q.findingIds ?? [q.findingId];
      const hits = st.issues.filter(i => !st.hidden.has(i.issueId) && (q.source === 'CONTEXT' || q.source === 'RELATED' ? false : i.markers.some(m => ids.includes(m.findingId)))).map(i => ({ ...i, authority: st.authority }));
      return { outcome: 'OK', issues: hits, nextCursor: st.incomplete ? String((q.cursor ? Number(q.cursor) : 0) + 1) : null };
    },
    async getIssue(id) {
      st.counts.get++;
      const m = st.getMode.get(id); if (m === 'UNAVAILABLE') return { outcome: 'UNAVAILABLE', code: 'WAIT_QUOTA_TENANT_QUOTA' }; if (m === 'THROW') throw new Error('ISSUE_HTTP_400 secret-detail');
      const i = st.issues.find(x => x.issueId === id); return i && !st.hidden.has(id) ? { outcome: 'VISIBLE', issue: { ...i, authority: st.authority } } : { outcome: 'NOT_VISIBLE_OR_GONE' };
    },
  };
  return { st, port };
}
function rig(findings: () => ListedFinding[], issues: IssueView[], o: { scope?: (id: string) => string | null } = {}) {
  const store = new InMemoryGovernanceStore(); const j = fake(issues);
  const clock = { now: T0, nowMs() { return this.now; } };
  const obs = { current: resolvedObs() as never };
  const svc = (port: IssueDiscoveryPort = j.port) => new RemediationDiscoveryService({
    store, clock, auth: VERIFIER, reviewItems: { getReviewItem: async (id) => findings().find(f => f.item.reviewItemId === id)?.item ?? null }, evidence: { observe: async () => obs.current },
    issues: port, findingTitle: (id) => id.toLowerCase(), verificationMaxAgeMs: 14 * DAY,
    findingScope: async (it) => (o.scope ? o.scope(it.reviewItemId) : 'res'),
    findingList: { findings: async () => ({ campaignId: 'cmp_1', findings: findings(), truncated: false }) },
  });
  const who = (a = ACTOR_A) => ctx(a, ['AUDITOR', 'REMEDIATION_MANAGER'], { capabilities: ['VIEW_CAMPAIGNS', 'MANAGE_REMEDIATION'] });
  return { store, j, svc, who, obs, obsSet: (v: unknown) => { obs.current = v as never; } };
}
const many = (n: number) => Array.from({ length: n }, (_, i) => lf(i + 1));

describe('list: no review item id, priority, pagination, bounded', () => {
  it('lists the current campaign with no review item id; severity, then exposure, then id (R75: no global linked-demotion); stable ties', async () => {
    const fs = [lf(1, { severity: 'LOW', exposure: 9 }), lf(2, { severity: 'HIGH', exposure: 1 }), lf(3, { severity: 'HIGH', exposure: 4 }), lf(4, { severity: 'CRITICAL', exposure: 0 }), lf(5, { severity: 'CRITICAL', exposure: 0 })];
    const r = rig(() => fs, [mk('77', 'fix', { markers: [lab(fid(4))] })]);
    // finding 4 gets a confirmed link: R75 orders by severity from the cheap index (no ledger read for the whole campaign), so it stays in severity position and is shown as LINKED
    await r.svc().confirmLink(r.who(), { reviewItemId: rid(4), issueId: '77', idempotencyKey: 'confirm-key-0001' });
    const out = await r.svc().list(r.who(), {});
    expect(out.status).toBe('OK');
    expect(out.data!.rows.map(x => x.findingId)).toEqual([fid(4), fid(5), fid(3), fid(2), fid(1)]);
    expect(out.data!.rows.find(x => x.findingId === fid(4))).toMatchObject({ checked: 'LINKED', task: { issueKey: 'SEC-77' } });
    expect(out.data!.rows[0].evidenceRef).toMatchObject({ snapshotId: expect.any(String), contentHash: expect.any(String) });
  });
  it('paginates with a cursor: pages are bounded, disjoint and complete; a bad cursor is refused', async () => {
    const r = rig(() => many(20), []); const seen: string[] = []; let cur: string | null = null; let pages = 0;
    do { const o = await r.svc().list(r.who(), { cursor: cur }); expect(o.status).toBe('OK'); expect(o.data!.rows.length).toBeLessThanOrEqual(8); seen.push(...o.data!.rows.map(x => x.findingId)); cur = o.data!.nextCursor; pages++; } while (cur && pages < 10);
    expect(pages).toBe(3); expect(new Set(seen).size).toBe(20); expect(seen).toHaveLength(20);
    for (const bad of ['abc', '-1', '9999999', '1;x']) expect((await r.svc().list(r.who(), { cursor: bad })).status).toBe('REFUSED');
    expect((await r.svc().list(r.who(), { cursor: '99' })).status).toBe('REFUSED');
  });
  it('request-count budget: Jira is NOT called per finding. 8 unlinked rows on a page = 2 deep discoveries + ONE batched search; 8 linked rows = 8 direct reads and 0 searches', async () => {
    const mkAll = (n: number) => many(n).map(f => mk(String(100 + Number(f.item.findingId.slice(4))), 'task', { markers: [lab(f.item.findingId)] }));
    const big = rig(() => many(20), mkAll(20)); const o = await big.svc().list(big.who(), {}); const c = { ...big.j.st.counts };
    console.log('MEASURED unlinked page of 8 (20 findings in campaign):', JSON.stringify(c));
    expect(o.data!.rows).toHaveLength(8); expect(o.data!.requestBudget.deepItems).toBe(2); expect(c.batched).toBe(1);
    expect(c.search).toBeLessThanOrEqual(1 + 2); expect(c.search + c.get).toBeLessThanOrEqual(1 + 2 * (1 + 5));
    expect(o.data!.rows.filter(x => x.checked === 'FULL')).toHaveLength(2); expect(o.data!.rows.filter(x => x.checked === 'SUGGESTIONS')).toHaveLength(6);
    // suggestion-only rows carry a COUNT, never issue content, and are never auto-linked
    for (const x of o.data!.rows.filter(y => y.checked === 'SUGGESTIONS')) { expect(x.task).toBeNull(); expect(x.candidates).toEqual([]); expect(x.suggestionCount).toBe(1); expect(await big.store.get(ledgerKey(x.reviewItemId))).toBeNull(); }
    // a campaign of 8: after every finding is linked, the next view costs exactly 8 direct reads and no search
    const r = rig(() => many(8), mkAll(8)); const first = await r.svc().list(r.who(), {});
    for (const x of first.data!.rows.filter(y => y.checked === 'SUGGESTIONS')) await r.svc().discover(r.who(), { reviewItemId: x.reviewItemId });
    r.j.st.counts = { search: 0, get: 0, batched: 0 };
    const o2 = await r.svc().list(r.who(), {});
    console.log('MEASURED linked page of 8:', JSON.stringify(r.j.st.counts));
    expect(r.j.st.counts).toEqual({ search: 0, get: 8, batched: 0 }); expect(o2.data!.rows.every(x => x.checked === 'LINKED' && x.task !== null)).toBe(true);
  });
  it('authorisation first: no capability, no Jira read; a list port that is not wired is refused', async () => {
    const r = rig(() => many(3), []);
    const none = await r.svc().list(ctx(ACTOR_A, [], { capabilities: [] }), {}); expect(none.status).toBe('REFUSED'); expect(r.j.st.counts).toEqual({ search: 0, get: 0, batched: 0 });
    const bare = new RemediationDiscoveryService({ store: r.store, clock: { nowMs: () => T0 }, auth: VERIFIER, reviewItems: { getReviewItem: async () => null }, evidence: { observe: async () => resolvedObs() as never }, issues: r.j.port, findingTitle: () => 'x', verificationMaxAgeMs: DAY });
    expect(await bare.list(r.who(), {})).toMatchObject({ status: 'REFUSED', code: 'LIST_NOT_AVAILABLE' });
  });
});

describe('list: hostile direct reads and permission', () => {
  const linkedRig = async () => {
    const r = rig(() => many(3), [mk('7', 'SECRET restricted task', { markers: [lab(fid(1))] })]);
    await r.svc().discover(r.who(), { reviewItemId: rid(1) }); return r;
  };
  it('revoked access / 403 / 404: the linked row is content-free ("may exist"), nothing about the task leaks', async () => {
    const r = await linkedRig(); r.j.st.hidden.add('7');
    const o = await r.svc().list(r.who(ACTOR_B), {}); const row = o.data!.rows.find(x => x.findingId === fid(1))!;
    expect(row).toMatchObject({ task: null, hiddenTaskMayExist: true, state: 'TASK_NOT_VISIBLE', confidence: 'NONE' }); expect(JSON.stringify(o)).not.toMatch(/SECRET|SEC-7/);
  });
  it('429 / quota / 5xx: TASK_UNAVAILABLE, not "hidden", not a pass; a thrown read (unexpected 4xx) degrades that row to NOT_CHECKED without leaking the error text', async () => {
    const r = await linkedRig(); r.j.st.getMode.set('7', 'UNAVAILABLE');
    const a = (await r.svc().list(r.who(), {})).data!.rows.find(x => x.findingId === fid(1))!; expect(a).toMatchObject({ state: 'TASK_UNAVAILABLE', hiddenTaskMayExist: false, task: null });
    r.j.st.getMode.set('7', 'THROW'); const o = await r.svc().list(r.who(), {}); const b = o.data!.rows.find(x => x.findingId === fid(1))!;
    expect(o.status).toBe('OK'); expect(b.checked).toBe('NOT_CHECKED'); expect(JSON.stringify(o)).not.toMatch(/secret-detail|ISSUE_HTTP/);
  });
  it('permission race: the search still returns an issue the viewer just lost; the direct read drops it, so a deep row never shows or links it', async () => {
    const r = rig(() => many(1), [mk('9', 'SECRET lost access', { markers: [lab(fid(1))] })]);
    const racy: IssueDiscoveryPort = { search: r.j.port.search, getIssue: async () => ({ outcome: 'NOT_VISIBLE_OR_GONE' }) };
    const o = await r.svc(racy).list(r.who(), {}); expect(o.data!.rows[0]).toMatchObject({ task: null, candidates: [] }); expect(JSON.stringify(o)).not.toMatch(/SECRET|SEC-9/);
    expect(await r.store.get(ledgerKey(rid(1)))).toBeNull();
  });
  it('an adapter that did not read as the viewer voids the whole list loudly', async () => {
    const r = rig(() => many(3), [mk('7', 'x', { markers: [lab(fid(1))] })]); r.j.st.authority = 'APP';
    await expect(r.svc().list(r.who(), {})).rejects.toThrow('DISCOVERY_AUTHORITY_NOT_PROVEN');
  });
  it('batched search unavailable (429): rows stay NOT_CHECKED with no suggestion, the view still answers', async () => {
    const r = rig(() => many(5), []); const port: IssueDiscoveryPort = { ...r.j.port, search: async (q) => (q.findingIds ? { outcome: 'UNAVAILABLE', code: 'WAIT_QUOTA_TENANT_QUOTA' } : r.j.port.search(q)) };
    const o = await r.svc(port).list(r.who(), {}); expect(o.status).toBe('OK'); expect(o.data!.rows.filter(x => x.checked === 'NOT_CHECKED')).toHaveLength(3);
  });
});

describe('automatic linking: incomplete search never creates an exclusive automatic link', () => {
  const marked = [mk('1', 'x', { markers: [lab(fid(1))] })];
  it('complete search + unique marker: linked automatically (unchanged)', async () => {
    const r = rig(() => many(1), marked); const o = await r.svc().discover(r.who(), { reviewItemId: rid(1) });
    expect(o.data).toMatchObject({ linkSource: 'EXPLICIT', task: { issueKey: 'SEC-1' } }); expect(o.reevaluationTriggers).toContain('REMEDIATION_TASK_LINKED_EXPLICIT');
  });
  it('incomplete search + marker: a SUGGESTION needing confirmation, nothing stored, no auto-link', async () => {
    const r = rig(() => many(1), marked); r.j.st.incomplete = true;
    const o = await r.svc().discover(r.who(), { reviewItemId: rid(1) });
    expect(o.data).toMatchObject({ task: null, requiresHumanConfirmation: true, confidence: 'PROBABLE', searchComplete: false }); expect(o.data!.candidates.map(c => c.issueId)).toEqual(['1']);
    expect(o.data!.reasons).toContain('SEARCH_INCOMPLETE'); expect(o.reevaluationTriggers).toEqual([]); expect(await r.store.get(ledgerKey(rid(1)))).toBeNull();
    // a human can still confirm it (the suggestion is real, just not exclusive)
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: rid(1), issueId: '1', idempotencyKey: 'confirm-key-0002' })).status).toBe('OK');
  });
  it('a later COMPLETE search auto-links the same marker', async () => {
    const r = rig(() => many(1), marked); r.j.st.incomplete = true; await r.svc().discover(r.who(), { reviewItemId: rid(1) });
    r.j.st.incomplete = false; expect((await r.svc().discover(r.who(), { reviewItemId: rid(1) })).data).toMatchObject({ linkSource: 'EXPLICIT' });
  });
  it('R75: the direct-anchor exception is REMOVED: an earlier task of THIS finding carrying a label/property marker is only a SUGGESTION under an incomplete search; a stranger likewise', async () => {
    const withCtx = (st: ReturnType<typeof rig>) => new RemediationDiscoveryService({ store: st.store, clock: { nowMs: () => T0 }, auth: VERIFIER, reviewItems: { getReviewItem: async () => many(1)[0].item }, evidence: { observe: async () => resolvedObs() as never }, issues: st.j.port, findingTitle: () => 'x', verificationMaxAgeMs: DAY, findingContext: async () => ({ projectKey: 'SEC', resourceTerms: ['group-a'], observedAtMs: 0 }) , findingScope: async () => 'res' });
    const r = rig(() => many(1), [mk('1', 'old', { markers: [lab(fid(1))] })]);
    await r.svc().confirmLink(r.who(), { reviewItemId: rid(1), issueId: '1', idempotencyKey: 'confirm-key-0003' });
    const sKey = remediationLinkKey(`fsc_${sha256Hex(`${fid(1)}|10001|res`).slice(0, 32)}`);   // R75: authoritative state is the scope cell
    const cell = (await r.store.get(sKey))!; const led = JSON.parse(cell.value); led.links[0].retired = true; led.links[0].retiredReason = 'RECURRED';
    await r.store.transact([{ key: sKey, expectVersion: cell.version, value: JSON.stringify(led) }]);
    r.j.st.incomplete = true;
    const o = await withCtx(r).discover(r.who(), { reviewItemId: rid(1) });
    expect(o.data).toMatchObject({ task: null, linkSource: null, requiresHumanConfirmation: true, searchComplete: false }); expect(o.reevaluationTriggers).toEqual([]);
    expect(JSON.parse((await r.store.get(sKey))!.value).links.filter((l: { retired: boolean }) => !l.retired)).toHaveLength(0);
    const r2 = rig(() => many(1), [mk('2', 'stranger', { markers: [lab(fid(1))] })]); r2.j.st.incomplete = true;
    expect((await withCtx(r2).discover(r2.who(), { reviewItemId: rid(1) })).data).toMatchObject({ task: null, requiresHumanConfirmation: true });
  });
});

describe('continuity across campaigns (stable finding identity + resource scope)', () => {
  // campaign 1 item and campaign 2 item: different review item ids, same finding id / project / scope
  const c1 = () => [lf(1, {}, 'cmp_1')]; const c2 = () => [{ ...lf(1, {}, 'cmp_2'), item: item({ reviewItemId: rid(501), findingId: fid(1), campaignId: 'cmp_2' } as never) }];
  let which = 1;
  const camp = () => (which === 1 ? c1() : c2());
  it('a confirmed link carries to the new campaign: no re-confirmation, no duplicate task entry', async () => {
    which = 1; const r = rig(camp, [mk('5', 'Remove group', { markers: [] })]);
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: rid(1), issueId: '5', idempotencyKey: 'confirm-key-0004' })).status).toBe('OK');
    which = 2;
    const o = await r.svc().list(r.who(), {}); expect(o.data!.rows[0]).toMatchObject({ reviewItemId: rid(501), checked: 'LINKED', task: { issueKey: 'SEC-5' }, linkSource: 'HUMAN_CONFIRMED' });
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: rid(501), issueId: '5', idempotencyKey: 'confirm-key-0005' })).code).toBe('DUPLICATE_LINK_REFUSED');
  });
  it('a REJECTED association stays rejected in the new campaign: not auto-linked, not suggested, confirm refused', async () => {
    which = 1; const r = rig(camp, [mk('5', 'x', { markers: [lab(fid(1))] })]);
    await r.svc().discover(r.who(), { reviewItemId: rid(1) });   // explicit auto-link
    expect((await r.svc().rejectLink(r.who(), { reviewItemId: rid(1), idempotencyKey: 'reject-key-0001' })).status).toBe('OK');
    which = 2; const o = await r.svc().discover(r.who(), { reviewItemId: rid(501) });
    expect(o.data).toMatchObject({ task: null, candidates: [], linkSource: null }); expect(o.reevaluationTriggers).toEqual([]);
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: rid(501), issueId: '5', idempotencyKey: 'confirm-key-0006' })).code).toBe('TASK_PREVIOUSLY_REJECTED');
    const l = await r.svc().list(r.who(), {}); expect(l.data!.rows[0]).toMatchObject({ task: null, suggestionCount: 0 });
  });
  it('an explicit marker link carries and the explicit source is preserved', async () => {
    which = 1; const r = rig(camp, [mk('5', 'x', { markers: [lab(fid(1))] })]); await r.svc().discover(r.who(), { reviewItemId: rid(1) });
    which = 2; expect((await r.svc().list(r.who(), {})).data!.rows[0]).toMatchObject({ checked: 'LINKED', linkSource: 'EXPLICIT', confidence: 'LINKED_EXPLICIT' });
  });
  it('a different resource scope or project is NOT carried (the same finding id on another resource is a different finding)', async () => {
    which = 1; let scope = 'group-a'; const r = rig(camp, [mk('5', 'x')], { scope: () => scope });
    await r.svc().confirmLink(r.who(), { reviewItemId: rid(1), issueId: '5', idempotencyKey: 'confirm-key-0007' });
    which = 2; scope = 'group-b'; expect((await r.svc().list(r.who(), {})).data!.rows[0]).toMatchObject({ task: null, state: 'NO_LINK' });
    scope = 'group-a'; const p2 = () => [{ ...c2()[0], item: item({ reviewItemId: rid(502), findingId: fid(1), projectId: '20002', campaignId: 'cmp_2' } as never) }];
    const r2 = rig(p2, [mk('5', 'x')]); expect((await r2.svc().list(r2.who(), {})).data!.rows[0].task).toBeNull();
  });
  it('recurrence re-opens: resolved in campaign 1, present again in campaign 2 -> RECURRED; a replacement can be linked', async () => {
    which = 1; const r = rig(camp, [mk('5', 'Remove group', { statusCategory: 'DONE', resolved: true }), mk('6', 'Remove group again')]);
    await r.svc().confirmLink(r.who(), { reviewItemId: rid(1), issueId: '5', idempotencyKey: 'confirm-key-0008' });
    r.obsSet(resolvedObs({ findingId: fid(1) })); const R1 = { reviewItemId: rid(1), baselineSnapshotId: '100', candidateSnapshotId: '200' };
    expect((await r.svc().refresh(r.who(), R1)).data!.state).toBe('CONFIRMED_RESOLVED');
    which = 2; r.obsSet(resolvedObs({ lifecycleState: 'RISK_REMAINS', findingId: fid(1) }));
    const o = await r.svc().refresh(r.who(), { reviewItemId: rid(501), baselineSnapshotId: '100', candidateSnapshotId: '300' });
    expect(o.data).toMatchObject({ state: 'RECURRED', reopenSignal: true });
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: rid(501), issueId: '6', idempotencyKey: 'confirm-key-0009' })).status).toBe('OK');
  });
  it('privacy holds across campaigns: a link made by A on a task B cannot read shows B only "may exist"', async () => {
    which = 1; const r = rig(camp, [mk('5', 'SECRET restricted')]);
    await r.svc().confirmLink(r.who(), { reviewItemId: rid(1), issueId: '5', idempotencyKey: 'confirm-key-0010' });
    which = 2; r.j.st.hidden.add('5'); const o = await r.svc().list(r.who(ACTOR_B), {});
    expect(o.data!.rows[0]).toMatchObject({ task: null, hiddenTaskMayExist: true }); expect(JSON.stringify(o)).not.toMatch(/SECRET|SEC-5/);
  });
  it('without a scope provider nothing is carried (R72 behaviour unchanged) and a corrupt scope cell fails closed', async () => {
    which = 1; const r = rig(camp, [mk('5', 'x')], { scope: () => null });
    await r.svc().confirmLink(r.who(), { reviewItemId: rid(1), issueId: '5', idempotencyKey: 'confirm-key-0011' });
    which = 2; expect((await r.svc().list(r.who(), {})).data!.rows[0].task).toBeNull();
    // a scope cell that names another finding is corruption: fail closed, never silently reset or trusted
    const r3 = rig(camp, [mk('5', 'x')]); which = 1; await r3.svc().confirmLink(r3.who(), { reviewItemId: rid(1), issueId: '5', idempotencyKey: 'confirm-key-0012' });
    const sk = remediationLinkKey(`fsc_${sha256Hex(`${fid(1)}|10001|res`).slice(0, 32)}`); const cell = (await r3.store.get(sk))!; expect(cell).not.toBeNull();
    await r3.store.transact([{ key: sk, expectVersion: cell.version, value: JSON.stringify({ ...JSON.parse(cell.value), findingId: 'OTHER' }) }]);
    which = 2; await expect(r3.svc().list(r3.who(), {})).rejects.toThrow('DISCOVERY_LEDGER_INVALID');
  });
});
