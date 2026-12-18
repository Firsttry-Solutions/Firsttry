/**
 * R75: list prioritised BEFORE truncation (a CRITICAL finding past position 300 is on page 1), keyset pagination safe under concurrent change, cost bounded to the page, accurate truncation,
 * one section per finding with coverage never hidden, and the removed direct-anchor exception. Synthetic fixtures only: no precision/recall or customer claim.
 */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { RemediationDiscoveryService, ledgerKey, LIMITS, REMEDIATION_SECTIONS, type IssueDiscoveryPort, type IssueView, type ListedFinding } from '../../../../src/domain/enterprise/remediationDiscovery';
import { ctx, item, resolvedObs, ACTOR_A, VERIFIER, T0, DAY } from '../../../__mocks__/decisions-fixtures';
import { listWorld } from '../../../support/enterprise/remediationListWorld.mts';

const rid = (n: number): string => `rvw_${n.toString(16).padStart(32, '0')}`;
import { remediationLinkKey } from '../../../../src/domain/enterprise/storageKeys';
import { sha256Hex } from '../../../../src/domain/enterprise/canonical';
const sk1 = remediationLinkKey(`fsc_${sha256Hex('FND_1|10001|res').slice(0, 32)}`);   // R75: authoritative state = finding-scope cell
const fid = (n: number): string => `FND_${n}`;
const mk = (id: string, summary: string, over: Partial<IssueView> = {}): IssueView => ({ authority: 'VIEWER', issueId: id, key: `SEC-${id}`, projectId: '10001', summary, statusCategory: 'TODO', resolved: false, markers: [], ...over });
const lab = (findingId: string, evidenceHash: string | null = null) => ({ source: 'LABEL' as const, findingId, evidenceHash });
const lf = (n: number, over: Partial<ListedFinding> & { state?: 'REVIEWABLE' | 'NOT_REVIEWABLE'; reasons?: string[] } = {}, campaign = 'cmp_1'): ListedFinding => {
  const { state, reasons, ...rest } = over;
  return { item: item({ reviewItemId: rid(n), findingId: fid(n), campaignId: campaign, ...(state ? { state } : {}), ...(reasons ? { notReviewableReasons: reasons } : {}) } as never), severity: 'MEDIUM', exposure: 1, decided: false, ...rest };
};

interface Fake { issues: IssueView[]; counts: { search: number; get: number; batched: number }; hidden: Set<string>; failGet: Map<string, number>; incomplete: boolean; batchDown: boolean }
function fake(issues: IssueView[]): { st: Fake; port: IssueDiscoveryPort } {
  const st: Fake = { issues, counts: { search: 0, get: 0, batched: 0 }, hidden: new Set(), failGet: new Map(), incomplete: false, batchDown: false };
  const port: IssueDiscoveryPort = {
    async search(q) {
      st.counts.search++; if (q.findingIds) { st.counts.batched++; if (st.batchDown) return { outcome: 'UNAVAILABLE', code: 'WAIT_QUOTA_TENANT_QUOTA' }; }
      const ids = q.findingIds ?? [q.findingId];
      const hits = st.issues.filter(i => !st.hidden.has(i.issueId) && (q.source === 'CONTEXT' || q.source === 'RELATED' ? false : i.markers.some(m => ids.includes(m.findingId))));
      return { outcome: 'OK', issues: hits, nextCursor: st.incomplete ? String((q.cursor ? Number(q.cursor) : 0) + 1) : null };
    },
    async getIssue(id) {
      st.counts.get++; const left = st.failGet.get(id) ?? 0; if (left > 0) { st.failGet.set(id, left - 1); return { outcome: 'UNAVAILABLE', code: 'WAIT_QUOTA_TENANT_QUOTA' }; }
      const i = st.issues.find(x => x.issueId === id); return i && !st.hidden.has(id) ? { outcome: 'VISIBLE', issue: { ...i } } : { outcome: 'NOT_VISIBLE_OR_GONE' };
    },
  };
  return { st, port };
}
function rig(findings: () => ListedFinding[], issues: IssueView[], o: { campaign?: () => string } = {}) {
  const store = new InMemoryGovernanceStore(); const j = fake(issues); const clock = { nowMs: () => T0 }; const obs = { current: resolvedObs() as never };
  const svc = () => new RemediationDiscoveryService({
    store, clock, auth: VERIFIER, reviewItems: { getReviewItem: async (id) => findings().find(f => f.item.reviewItemId === id)?.item ?? null }, evidence: { observe: async () => obs.current },
    issues: j.port, findingTitle: (id) => id.toLowerCase(), verificationMaxAgeMs: 14 * DAY, findingScope: async () => 'res',
    findingList: { findings: async () => ({ campaignId: o.campaign ? o.campaign() : 'cmp_1', findings: findings(), truncated: false }) },
  });
  const who = (a = ACTOR_A) => ctx(a, ['AUDITOR', 'REMEDIATION_MANAGER'], { capabilities: ['VIEW_CAMPAIGNS', 'MANAGE_REMEDIATION'] });
  return { store, j, svc, who, obsSet: (v: unknown) => { obs.current = v as never; } };
}
const walk = async (r: ReturnType<typeof rig>, onPage?: (n: number) => void): Promise<string[][]> => {
  const pages: string[][] = []; let cur: string | null = null;
  do { const o = await r.svc().list(r.who(), { cursor: cur }); expect(o.status).toBe('OK'); pages.push(o.data!.rows.map(x => x.findingId)); cur = o.data!.nextCursor; onPage?.(pages.length); } while (cur && pages.length < 50);
  return pages;
};

describe('R75 prioritise BEFORE truncation (real campaign, real resolver module)', () => {
  it('a HIGH finding at position 700 of a 990-item campaign (all others MEDIUM) is the FIRST row of page 1; truncated is accurate; cost is bounded by the page, not the campaign', async () => {
    const probe = await listWorld(990); const target = probe.itemOrder[700].findingId;   // the finding whose item sits at campaign position 700 (past the old 300-item scan cap)
    const w = await listWorld(990, (id) => (id === target ? 'HIGH' : 'MEDIUM'));
    expect(w.itemOrder.findIndex((x) => x.findingId === target)).toBeGreaterThan(LIMITS.LIST_PAGE_SIZE * 37 - 1); expect(w.campaignItems).toBe(990);
    const r = await w.call(); expect(r.result.ok).toBe(true); const d = r.result.data;
    expect(d.rows[0]).toMatchObject({ findingId: target, severity: 'HIGH' });
    expect(d.rows.length).toBeLessThanOrEqual(LIMITS.LIST_PAGE_SIZE); expect(d.truncated).toBe(false); expect(d.coverage.complete).toBe(true); expect(d.total).toBe(990); expect(d.coverage.campaignItems).toBe(990);
    // ledgers (remediation link family) are read for the page's rows only; Jira is bounded by the per-view budget
    expect(r.counts.readsByFamily.REMEDIATION_LINK ?? 0).toBeLessThanOrEqual(LIMITS.LIST_PAGE_SIZE * 3);   // per row: ledger cell + scope cell, plus the deep rows re-read their own
    expect(r.counts.jiraSearch + r.counts.jiraGet).toBeLessThanOrEqual(LIMITS.LIST_VIEW_REQUESTS);
  });
  it('pages are disjoint and complete over a real campaign (keyset cursor): every item appears exactly once, in non-increasing severity', async () => {
    const w = await listWorld(60, (id) => (['HIGH', 'MEDIUM', 'LOW', 'INFO'][Number(id.slice(4)) % 4]));
    const seen: Array<{ id: string; sev: string }> = []; let cur: string | null = null; let pages = 0;
    do { const r = await w.call(cur); expect(r.result.ok).toBe(true); seen.push(...r.result.data.rows.map((x: { reviewItemId: string; severity: string }) => ({ id: x.reviewItemId, sev: x.severity }))); cur = r.result.data.nextCursor; pages++; } while (cur && pages < 20);
    expect(new Set(seen.map(x => x.id)).size).toBe(seen.length); expect(seen.length).toBe(60);
    const rank = (s: string) => ({ CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, INFO: 0 } as Record<string, number>)[s]; for (let i = 1; i < seen.length; i++) expect(rank(seen[i].sev)).toBeLessThanOrEqual(rank(seen[i - 1].sev));
  });
  it('the old numeric offset cursor and malformed cursors are refused (no storage or Jira work)', async () => {
    const w = await listWorld(5); w.reset();
    for (const bad of ['8', 'abc', '-1', '1;x', 'e30', Buffer.from('[1,"x"]').toString('base64url')]) { const r = await w.call(bad); expect(r.result, bad).toMatchObject({ ok: false, code: 'CURSOR_INVALID' }); }
    expect(w.counts.jiraSearch + w.counts.jiraGet).toBe(0);
  });
  it('legacy eager port: more findings than LIST_MAX_SCAN is reported as truncated (never silently), total is the scanned count', async () => {
    const n = LIMITS.LIST_MAX_SCAN + 5; const fs = Array.from({ length: n }, (_, i) => lf(i + 1));
    const r = rig(() => fs, []); const o = await r.svc().list(r.who(), {});
    expect(o.data).toMatchObject({ truncated: true, total: LIMITS.LIST_MAX_SCAN }); expect(o.data!.coverage.complete).toBe(false); expect(o.data!.coverage.campaignItems).toBe(n);
  });
});

describe('R75 keyset pagination under concurrent change (documented behaviour)', () => {
  const sevs = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
  const base = () => Array.from({ length: 24 }, (_, i) => lf(i + 1, { severity: sevs[i % 4], exposure: i % 3 }));
  it('stable data: pages concatenate to the full sorted order with no gap or repeat', async () => {
    const fs = base(); const r = rig(() => fs, []); const pages = await walk(r); const flat = pages.flat();
    expect(pages.map(p => p.length)).toEqual([8, 8, 8]); expect(new Set(flat).size).toBe(24);
    const full = (await r.svc().list(r.who(), {})).data!.rows.map(x => x.findingId); expect(flat.slice(0, 8)).toEqual(full);
  });
  it('an item REMOVED between pages just disappears: nothing else is skipped or repeated', async () => {
    let fs = base(); const r = rig(() => fs, []); const first = (await r.svc().list(r.who(), {})).data!; const seenP1 = first.rows.map(x => x.findingId);
    fs = fs.filter(f => f.item.findingId !== seenP1[3]);   // a row of page 1 is removed
    const rest = [] as string[]; let cur = first.nextCursor; while (cur) { const o = (await r.svc().list(r.who(), { cursor: cur })).data!; rest.push(...o.rows.map(x => x.findingId)); cur = o.nextCursor; }
    const expectedRest = fs.map(f => f.item.findingId).filter(id => !seenP1.includes(id)); expect(new Set(rest)).toEqual(new Set(expectedRest)); expect(rest.length).toBe(expectedRest.length);
  });
  it('an item INSERTED that sorts before the cursor is not injected into later pages (no repeat, no shift); a fresh first page shows it', async () => {
    let fs = base(); const r = rig(() => fs, []); const first = (await r.svc().list(r.who(), {})).data!;
    fs = [...fs, lf(99, { severity: 'CRITICAL', exposure: 9 })];
    const rest = [] as string[]; let cur = first.nextCursor; while (cur) { const o = (await r.svc().list(r.who(), { cursor: cur })).data!; rest.push(...o.rows.map(x => x.findingId)); cur = o.nextCursor; }
    expect(rest).not.toContain(fid(99)); expect(rest.filter(x => first.rows.some(y => y.findingId === x))).toEqual([]); expect(rest.length).toBe(16);
    expect((await r.svc().list(r.who(), {})).data!.rows[0].findingId).toBe(fid(99));
  });
  it('an item whose severity CHANGED is shown where its new key falls: an unseen item that escalates past the cursor is missed on this walk (and first on the next); a seen item that drops reappears once, later', async () => {
    let fs = base(); const r = rig(() => fs, []); const first = (await r.svc().list(r.who(), {})).data!; const seenP1 = first.rows.map(x => x.findingId);
    const unseen = fs.find(f => !seenP1.includes(f.item.findingId) && f.severity === 'LOW')!; const seenOne = fs.find(f => f.item.findingId === seenP1[0])!;
    fs = fs.map(f => (f === unseen ? { ...f, severity: 'CRITICAL', exposure: 9 } : f === seenOne ? { ...f, severity: 'LOW', exposure: 0 } : f));
    const rest = [] as string[]; let cur = first.nextCursor; while (cur) { const o = (await r.svc().list(r.who(), { cursor: cur })).data!; rest.push(...o.rows.map(x => x.findingId)); cur = o.nextCursor; }
    expect(rest).not.toContain(unseen.item.findingId); expect(rest.filter(x => x === seenOne.item.findingId)).toHaveLength(1); expect(new Set(rest).size).toBe(rest.length);
    expect((await r.svc().list(r.who(), {})).data!.rows[0].findingId).toBe(unseen.item.findingId);
  });
  it('a cursor from another campaign is refused as stale (restart from page 1); a tampered cursor is invalid', async () => {
    let camp = 'cmp_1'; const fs = base(); const r = rig(() => fs, [], { campaign: () => camp }); const first = (await r.svc().list(r.who(), {})).data!;
    camp = 'cmp_2'; expect(await r.svc().list(r.who(), { cursor: first.nextCursor })).toMatchObject({ status: 'REFUSED', code: 'CURSOR_STALE' });
    expect(await r.svc().list(r.who(), { cursor: first.nextCursor!.slice(0, -3) + '***' })).toMatchObject({ status: 'REFUSED', code: 'CURSOR_INVALID' });
  });
});

describe('R75 sections: exactly one per finding; not every non-reviewable finding needs a customer decision; coverage never hidden', () => {
  const room = () => {
    const issues = [mk('7', 'Linked open task', { markers: [lab(fid(3))] }), mk('8', 'Hidden task', { markers: [lab(fid(5))] }), mk('9', 'Possible', { markers: [lab(fid(9))] })];
    const fs = [
      lf(1, { severity: 'CRITICAL' }),                                                                       // actionable
      lf(2, { severity: 'CRITICAL', state: 'NOT_REVIEWABLE', reasons: ['ITEM_NOT_ASSIGNED'] }),                // procedural: still actionable, NOT an evidence limit
      lf(3, { severity: 'HIGH' }), lf(4, { severity: 'HIGH', state: 'NOT_REVIEWABLE', reasons: ['LEGACY_EVIDENCE', 'HISTORY_TRUNCATED'] }),
      lf(5, { severity: 'MEDIUM' }), lf(6, { severity: 'MEDIUM', state: 'NOT_REVIEWABLE', reasons: ['PROJECT_GRANTS_NOT_READ'] }),
      lf(9, { severity: 'LOW' }), lf(10, { severity: 'LOW' }),
    ];
    return { fs, issues };
  };
  it('classifies each finding into one section with the right recovery and a per-finding coverage limitation; the list carries a coverage summary', async () => {
    const { fs, issues } = room(); const r = rig(() => fs, issues);
    await r.svc().discover(r.who(), { reviewItemId: rid(3) });                                           // auto-link the unique marker (complete search)
    await r.svc().discover(r.who(), { reviewItemId: rid(5) }); r.j.st.hidden.add('8');                   // linked, then hidden from the viewer
    const o = (await r.svc().list(r.who(), {})).data!; const by = (n: number) => o.rows.find(x => x.findingId === fid(n))!;
    expect(by(1).section).toBe('ACTIONABLE_DEFICIENCY'); expect(by(1).humanDecisionRequired).toBe(false);
    expect(by(2).section).toBe('ACTIONABLE_DEFICIENCY'); expect(by(2).coverage.limits.filter(l => l.startsWith('EVIDENCE_'))).toEqual([]); expect(by(2).decisionNeeded).toBe('DECISION_REQUIRED');
    expect(by(3).section).toBe('CORRECTIVE_WORK_UNDERWAY');
    expect(by(4)).toMatchObject({ section: 'INSUFFICIENT_EVIDENCE', humanDecisionRequired: false, recovery: 'RECOLLECT_EVIDENCE', decisionNeeded: null }); expect(by(4).coverage).toMatchObject({ level: 'LIMITED', limits: expect.arrayContaining(['EVIDENCE_LEGACY_EVIDENCE', 'EVIDENCE_HISTORY_TRUNCATED']) });
    expect(by(5)).toMatchObject({ section: 'INACCESSIBLE_EVIDENCE', recovery: 'ACCESS_REQUIRED' }); expect(by(5).coverage.limits).toContain('TASK_NOT_VISIBLE_TO_YOU');
    expect(by(6)).toMatchObject({ section: 'INACCESSIBLE_EVIDENCE', recovery: 'ACCESS_REQUIRED' });
    for (const x of o.rows) expect(REMEDIATION_SECTIONS).toContain(x.section);
    expect(Object.values(o.sectionCounts).reduce((a, b) => a + b, 0)).toBe(o.rows.length);
    expect(o.coverage).toMatchObject({ campaignItems: fs.length, listed: fs.length, unreadable: 0, nonReviewable: 2, complete: true, rowsOnPage: 8 });
    expect(JSON.stringify(o)).not.toMatch(/Hidden task|SEC-8/);
  });
  it('a suggestion needing confirmation is HUMAN_DECISION_NEEDED; a recurrence or Done-but-present is a reopen decision; a confirmed-resolved finding is INFORMATIONAL', async () => {
    const fs = [lf(1), lf(2)]; const r = rig(() => fs, [mk('7', 'Possible', { markers: [lab(fid(1))] }), mk('8', 'Done fix', { markers: [], statusCategory: 'DONE', resolved: true })]); r.j.st.incomplete = true;
    const a = (await r.svc().list(r.who(), {})).data!.rows.find(x => x.findingId === fid(1))!; expect(a).toMatchObject({ section: 'HUMAN_DECISION_NEEDED', humanDecisionRequired: true, decisionNeeded: 'CONFIRM_TASK' }); expect(a.coverage.limits).toContain('JIRA_SEARCH_INCOMPLETE');
    r.j.st.incomplete = false; await r.svc().confirmLink(r.who(), { reviewItemId: rid(2), issueId: '8', idempotencyKey: 'confirm-key-r75-1' });
    r.obsSet(resolvedObs({ findingId: fid(2) })); expect((await r.svc().refresh(r.who(), { reviewItemId: rid(2), baselineSnapshotId: '100', candidateSnapshotId: '200' })).data!.state).toBe('CONFIRMED_RESOLVED');
    expect((await r.svc().list(r.who(), {})).data!.rows.find(x => x.findingId === fid(2))).toMatchObject({ section: 'INFORMATIONAL', humanDecisionRequired: false });
    r.obsSet(resolvedObs({ lifecycleState: 'RISK_REMAINS', findingId: fid(2) })); await r.svc().refresh(r.who(), { reviewItemId: rid(2), baselineSnapshotId: '100', candidateSnapshotId: '300' });
    expect((await r.svc().list(r.who(), {})).data!.rows.find(x => x.findingId === fid(2))).toMatchObject({ section: 'HUMAN_DECISION_NEEDED', decisionNeeded: 'REOPEN_REVIEW' });
  });
  it('transient failures: one bounded automatic retry recovers a linked row; a persistent failure is TEMPORARY_FAILURE (no human action, retried on the next list); a down batched search never reads as "no task"', async () => {
    const fs = [lf(1), lf(2), lf(3), lf(4)]; const r = rig(() => fs, [mk('7', 'Linked', { markers: [lab(fid(1))] })]);
    await r.svc().discover(r.who(), { reviewItemId: rid(1) });
    r.j.st.failGet.set('7', 1); r.j.st.counts.get = 0;
    expect((await r.svc().list(r.who(), {})).data!.rows.find(x => x.findingId === fid(1))).toMatchObject({ section: 'CORRECTIVE_WORK_UNDERWAY', task: { issueKey: 'SEC-7' } }); expect(r.j.st.counts.get).toBe(2);
    r.j.st.failGet.set('7', 99); const bad = (await r.svc().list(r.who(), {})).data!.rows.find(x => x.findingId === fid(1))!;
    expect(bad).toMatchObject({ section: 'TEMPORARY_FAILURE', humanDecisionRequired: false, recovery: 'AUTOMATIC_RETRY', task: null, hiddenTaskMayExist: false }); expect(bad.coverage.level).toBe('LIMITED');
    r.j.st.failGet.set('7', 0); expect((await r.svc().list(r.who(), {})).data!.rows.find(x => x.findingId === fid(1))!.section).toBe('CORRECTIVE_WORK_UNDERWAY');
    r.j.st.batchDown = true; const o = (await r.svc().list(r.who(), {})).data!;
    const pending = o.rows.filter(x => x.checked === 'NOT_CHECKED'); expect(pending.length).toBeGreaterThan(0); for (const x of pending) { expect(x.section).toBe('TEMPORARY_FAILURE'); expect(x.coverage.limits.some(l => l.startsWith('SEARCH_UNAVAILABLE_'))).toBe(true); }
  });
});

describe('R75 auto-link policy: no exclusive automatic relationship without sufficient evidence, scope and a complete search; no direct-anchor exception', () => {
  const HASH = 'f'.repeat(64);
  it('evidence-hash mismatch: a marker naming DIFFERENT evidence is a suggestion, never linked; a matching hash links', async () => {
    const r = rig(() => [lf(1)], [mk('1', 'x', { markers: [lab(fid(1), HASH)] })]);
    const o = await r.svc().discover(r.who(), { reviewItemId: rid(1) });
    expect(o.data).toMatchObject({ task: null, requiresHumanConfirmation: true, linkSource: null }); expect(o.data!.reasons).toContain('MARKER_EVIDENCE_HASH_MISMATCH'); expect(o.reevaluationTriggers).toEqual([]); expect(await r.store.get(sk1)).toBeNull();
    const ok = rig(() => [lf(1)], [mk('1', 'x', { markers: [lab(fid(1), 'a'.repeat(64))] })]);
    expect((await ok.svc().discover(ok.who(), { reviewItemId: rid(1) })).data).toMatchObject({ linkSource: 'EXPLICIT', task: { issueKey: 'SEC-1' } });
  });
  it('rejected links: a task a human rejected is never auto-linked again, even with a complete search and a matching marker', async () => {
    const r = rig(() => [lf(1)], [mk('1', 'x', { markers: [lab(fid(1))] })]); await r.svc().discover(r.who(), { reviewItemId: rid(1) });
    expect((await r.svc().rejectLink(r.who(), { reviewItemId: rid(1), idempotencyKey: 'reject-key-r75-1' })).status).toBe('OK');
    const o = await r.svc().discover(r.who(), { reviewItemId: rid(1) }); expect(o.data).toMatchObject({ task: null, candidates: [], linkSource: null }); expect(o.reevaluationTriggers).toEqual([]);
  });
  it('superseded tasks: a retired earlier task that still carries the marker does not displace or duplicate the active replacement, and nothing new is linked', async () => {
    const r = rig(() => [lf(1)], [mk('1', 'old', { markers: [lab(fid(1))] }), mk('2', 'new', { markers: [] })]);
    await r.svc().confirmLink(r.who(), { reviewItemId: rid(1), issueId: '1', idempotencyKey: 'confirm-key-r75-2' });
    const o1 = await r.svc().refresh(r.who(), { reviewItemId: rid(1), baselineSnapshotId: '100', candidateSnapshotId: '200' }); void o1;
    r.obsSet(resolvedObs({ findingId: fid(1) })); await r.svc().refresh(r.who(), { reviewItemId: rid(1), baselineSnapshotId: '100', candidateSnapshotId: '200' });
    r.obsSet(resolvedObs({ lifecycleState: 'RISK_REMAINS', findingId: fid(1) })); await r.svc().refresh(r.who(), { reviewItemId: rid(1), baselineSnapshotId: '100', candidateSnapshotId: '300' });
    expect((await r.svc().confirmLink(r.who(), { reviewItemId: rid(1), issueId: '2', idempotencyKey: 'confirm-key-r75-3' })).status).toBe('OK');
    const before = (await r.store.get(sk1))!.value; r.j.st.incomplete = true;
    const o = await r.svc().discover(r.who(), { reviewItemId: rid(1) });
    expect(o.data).toMatchObject({ task: { issueKey: 'SEC-2' }, linkSource: 'HUMAN_CONFIRMED' }); expect(o.reevaluationTriggers).toEqual([]); expect((await r.store.get(sk1))!.value).toBe(before);
  });
  it('inaccessible tasks: a marker task the viewer cannot read is neither shown nor linked (complete or incomplete search)', async () => {
    for (const incomplete of [false, true]) {
      const r = rig(() => [lf(1)], [mk('1', 'SECRET', { markers: [lab(fid(1))] })]); r.j.st.incomplete = incomplete;
      const racy: IssueDiscoveryPort = { search: r.j.port.search, getIssue: async () => ({ outcome: 'NOT_VISIBLE_OR_GONE' }) };
      const svc = new RemediationDiscoveryService({ store: r.store, clock: { nowMs: () => T0 }, auth: VERIFIER, reviewItems: { getReviewItem: async () => lf(1).item }, evidence: { observe: async () => resolvedObs() as never }, issues: racy, findingTitle: () => 'x', verificationMaxAgeMs: DAY });
      const o = await svc.discover(r.who(), { reviewItemId: rid(1) }); expect(o.data).toMatchObject({ task: null, candidates: [] }); expect(JSON.stringify(o)).not.toMatch(/SECRET|SEC-1/); expect(await r.store.get(sk1)).toBeNull();
    }
  });
  it('multiple markers: two tasks naming the same finding are AMBIGUOUS suggestions, never auto-linked', async () => {
    const r = rig(() => [lf(1)], [mk('1', 'a', { markers: [lab(fid(1))] }), mk('2', 'b', { markers: [lab(fid(1))] })]);
    const o = await r.svc().discover(r.who(), { reviewItemId: rid(1) }); expect(o.data).toMatchObject({ task: null, confidence: 'AMBIGUOUS', requiresHumanConfirmation: true }); expect(o.data!.reasons).toContain('MULTIPLE_EXPLICIT_MARKERS'); expect(await r.store.get(sk1)).toBeNull();
  });
  it('recurring deficiency / existing links: an independently validated EXISTING active link is kept without re-confirmation under an incomplete search and is re-read as the viewer; no new write', async () => {
    const r = rig(() => [lf(1)], [mk('1', 'x', { markers: [lab(fid(1))] })]); await r.svc().discover(r.who(), { reviewItemId: rid(1) });
    const before = (await r.store.get(sk1))!.value; r.j.st.incomplete = true; r.j.st.counts.get = 0;
    const o = await r.svc().discover(r.who(), { reviewItemId: rid(1) }); expect(o.data).toMatchObject({ task: { issueKey: 'SEC-1' }, linkSource: 'EXPLICIT', requiresHumanConfirmation: false });
    expect(r.j.st.counts.get).toBeGreaterThan(0); expect(o.reevaluationTriggers).toEqual([]); expect((await r.store.get(sk1))!.value).toBe(before);
  });
  it('incomplete search + a prior task of this finding carrying a label: provisional SUGGESTION only (the removed anchor exception); a later complete search links it', async () => {
    const r = rig(() => [lf(1)], [mk('1', 'old', { markers: [lab(fid(1))] })]);
    await r.svc().confirmLink(r.who(), { reviewItemId: rid(1), issueId: '1', idempotencyKey: 'confirm-key-r75-4' });
    const cell = (await r.store.get(sk1))!; const led = JSON.parse(cell.value); led.links[0].retired = true; led.links[0].retiredReason = 'RECURRED';
    await r.store.transact([{ key: sk1, expectVersion: cell.version, value: JSON.stringify(led) }]);
    r.j.st.incomplete = true; expect((await r.svc().discover(r.who(), { reviewItemId: rid(1) })).data).toMatchObject({ task: null, requiresHumanConfirmation: true, searchComplete: false });
    r.j.st.incomplete = false; expect((await r.svc().discover(r.who(), { reviewItemId: rid(1) })).data).toMatchObject({ linkSource: 'EXPLICIT' });
  });
});
