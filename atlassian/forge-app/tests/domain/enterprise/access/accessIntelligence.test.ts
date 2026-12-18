/** R77 AI-1..AI-5 pure domain: grant paths, lenses, deterministic paging, as-of verdicts, attribution slot, utilisation. Hostile inputs included. */
import { describe, it, expect } from 'vitest';
import { lensRows, rowsOfProject, pageOf, parseCursor, cursorBinding, validateGroupNames, factsHashOf, PAGE_SIZE, NOT_EVALUATED, sortRows, type AccessRow } from '../../../../src/domain/enterprise/access/accessIntelligence';
import { decideAsOf, dayOf, DAY_MS, type Obs } from '../../../../src/domain/enterprise/access/pointInTime';
import { attributedByAuditRecord, isValidAttribution, UNKNOWN_ATTRIBUTION } from '../../../../src/domain/enterprise/access/attribution';
import { reconcile, seriesOf, trendOf, MAX_SERIES, type RunPoint, type AccountCounts } from '../../../../src/domain/enterprise/access/utilisation';
import { accessMatrixDisplay, accessAsOfDisplay, accessChangeDisplay, utilisationDisplay } from '../../../../src/domain/enterprise/access/display';

const perm = (o: Record<string, unknown> = {}) => ({ anyone: false, anyLoggedIn: false, applicationRoles: [], customerPortalOnly: false, groups: [], roles: [], directUserGrants: 0, roleUserActors: 0, dynamicHolders: [], ...o }) as any;
const proj = (key: string, browse: any = perm(), administer: any = perm()) => ({ key, name: `Name ${key}`, style: 'classic', schemeId: '1', schemeName: 'Scheme A', browse, administer }) as any;
const P = [
  proj('AAA', perm({ anyone: true, groups: [{ name: 'Devs', via: 'direct' }, { name: 'Ops', via: 'role:Developers' }], roles: ['Developers'], directUserGrants: 2, roleUserActors: 3, dynamicHolders: ['reporter'], applicationRoles: ['jira-software'] }), perm({ groups: [{ name: 'Admins', via: 'direct' }] })),
  proj('BBB', perm({ anyLoggedIn: true, customerPortalOnly: true, groups: [{ name: 'devs', via: 'direct' }] })),
];

describe('grant paths', () => {
  it('every holder kind appears with its path, in a fixed order; counts are counts, never names', () => {
    const rows = rowsOfProject(P[0]);
    expect(rows.map((r) => r.holderKind)).toEqual(['ANYONE', 'APPLICATION_ROLE', 'GROUP_DIRECT', 'GROUP_VIA_ROLE', 'PROJECT_ROLE', 'USER_GRANTS_COUNT', 'ROLE_USERS_COUNT', 'DYNAMIC_HOLDER', 'GROUP_DIRECT']);
    expect(rows.find((r) => r.holderKind === 'GROUP_VIA_ROLE')!.path).toMatch(/project role "Developers"; group "Ops" is an actor of that role in project AAA/);
    expect(rows.find((r) => r.holderKind === 'USER_GRANTS_COUNT')).toMatchObject({ count: 2, applies: 'UNDETERMINED', holder: null });
    expect(rows.find((r) => r.holderKind === 'ANYONE')!.applies).toBe('YES');
    expect(rows[rows.length - 1]).toMatchObject({ permission: 'ADMINISTER_PROJECTS', holder: 'Admins' });
  });
  it('is deterministic and independent of input order; the facts hash changes with any grant change', () => {
    const a = JSON.stringify(rowsOfProject(P[0])); const shuffled = { ...P[0], browse: { ...P[0].browse, groups: [...P[0].browse.groups].reverse() } };
    expect(JSON.stringify(rowsOfProject(shuffled))).toBe(a); expect(factsHashOf(shuffled)).toBe(factsHashOf(P[0]));
    expect(factsHashOf({ ...P[0], browse: { ...P[0].browse, anyone: false } })).not.toBe(factsHashOf(P[0]));
  });
});

describe('lenses', () => {
  it('PROJECT lens: unknown project is projectFound=false and no rows (never an all-clear claim by itself)', () => {
    expect(lensRows(P, { lens: 'PROJECT', key: 'ZZZ' })).toMatchObject({ rows: [], projectFound: false });
    expect(lensRows(P, { lens: 'PROJECT', key: 'BBB' }).rows.length).toBeGreaterThan(0);
  });
  it('GROUP lens: only grants naming the group (case-insensitive), with unmatched names reported; GROUPS lens adds every-person and undetermined classes', () => {
    const g = lensRows(P, { lens: 'GROUP', names: ['DEVS'] });
    expect(g.rows.map((r) => `${r.projectKey}:${r.holder}`).sort()).toEqual(['AAA:Devs', 'BBB:devs']); expect(g.matchedGroups).toEqual(['devs']); expect(g.unmatchedGroups).toEqual([]);
    const miss = lensRows(P, { lens: 'GROUP', names: ['nobody'] }); expect(miss.rows).toEqual([]); expect(miss.unmatchedGroups).toEqual(['nobody']);
    const set = lensRows(P, { lens: 'GROUPS', names: ['Ops'] });
    expect(set.rows.some((r) => r.holderKind === 'ANYONE')).toBe(true); expect(set.rows.some((r) => r.holderKind === 'ANY_LOGGED_IN')).toBe(true); expect(set.rows.some((r) => r.holderKind === 'USER_GRANTS_COUNT' && r.applies === 'UNDETERMINED')).toBe(true);
    expect(set.rows.some((r) => r.holder === 'Ops' && r.applies === 'YES')).toBe(true); expect(set.rows.some((r) => r.holder === 'Admins')).toBe(false);
  });
  it('group names are validated: count, type, length, control characters', () => {
    for (const bad of [undefined, [], 'x', [1], [''], ['  '], ['a\u0000b'], Array.from({ length: 21 }, (_, i) => `g${i}`), ['x'.repeat(256)]]) expect(validateGroupNames(bad), JSON.stringify(bad)).toMatchObject({ ok: false });
    expect(validateGroupNames([' b ', 'a', 'a'])).toEqual({ ok: true, names: ['a', 'b'] });
  });
  it('the fixed not-evaluated list names membership, nesting, issue security and app permissions', () => {
    const t = NOT_EVALUATED.map((x) => x.layer).join('|'); for (const w of ['Group membership', 'Nested groups', 'Issue-level security', 'App-based permissions']) expect(t).toContain(w);
  });
});

describe('paging', () => {
  const rows: AccessRow[] = Array.from({ length: 250 }, (_, i) => ({ projectKey: `K${String(i).padStart(3, '0')}`, projectName: 'n', schemeName: 's', permission: 'BROWSE_PROJECTS', holderKind: 'ANYONE', holder: null, count: null, applies: 'YES', path: 'p' }));
  const bind = cursorBinding({ lens: 'PROJECT', key: 'AAA' }, 'h'.repeat(64));
  it('pages are contiguous, complete and duplicate-free; the last page has no cursor', () => {
    const seen: string[] = []; let cur: string | null = null; let pages = 0;
    do { const o = parseCursor(cur, bind, rows.length); if ('code' in o) throw new Error(o.code); const pg = pageOf(rows, o.offset, bind); seen.push(...pg.items.map((r) => r.projectKey)); cur = pg.nextCursor; pages++; } while (cur);
    expect(pages).toBe(3); expect(seen).toEqual(rows.map((r) => r.projectKey)); expect(new Set(seen).size).toBe(250);
  });
  it('a cursor bound to another query or other evidence, a forged or misaligned one is refused', () => {
    const good = pageOf(rows, 0, bind).nextCursor!;
    expect(parseCursor(good, cursorBinding({ lens: 'PROJECT', key: 'BBB' }, 'h'.repeat(64)), 250)).toMatchObject({ ok: false, code: 'CURSOR_STALE_OR_FOREIGN' });
    expect(parseCursor(good, cursorBinding({ lens: 'PROJECT', key: 'AAA' }, 'g'.repeat(64)), 250)).toMatchObject({ ok: false, code: 'CURSOR_STALE_OR_FOREIGN' });
    for (const bad of ['x', 'ac1.zz.0', `ac1.${bind}.-1`, `ac1.${bind}.7`, `ac1.${bind}.9999`, 5, {}]) expect(parseCursor(bad, bind, 250), String(bad)).toMatchObject({ ok: false });
    expect(PAGE_SIZE).toBe(100);
  });
  it('sortRows is total: ties on every key still give one order', () => { const a = sortRows([...rows].reverse()); expect(a.map((r) => r.projectKey)).toEqual(rows.map((r) => r.projectKey)); });
});

describe('as-of verdicts', () => {
  const D = dayOf('2026-12-10')!; const o = (id: string, offsetMs: number, h: string | null): Obs => ({ runId: id, collectedAtMs: D.startMs + offsetMs, collectedAtUtc: new Date(D.startMs + offsetMs).toISOString(), factsHash: h });
  const run = (p: Partial<Parameters<typeof decideAsOf>[0]>) => decideAsOf({ dayStartMs: D.startMs, onDay: [], before: null, after: null, retentionDays: 90, historyTruncated: false, ...p });
  it('date parsing accepts only real calendar days', () => { for (const bad of ['2026-02-30', '2026-13-01', '10/12/2026', '2026-12-10T00:00:00Z', '', null, 5]) expect(dayOf(bad), String(bad)).toBeNull(); expect(dayOf('2024-02-29')).not.toBeNull(); expect(dayOf('2026-12-10')!.endMs - D.startMs).toBe(DAY_MS); });
  it('observed on the date, identical across the day', () => { const r = run({ onDay: [o('r1', 3600_000, 'a'), o('r2', 7200_000, 'a')] }); expect(r).toMatchObject({ verdict: 'OBSERVED_ON_DATE', certainty: 'OBSERVED' }); });
  it('observed on the date with a change between two collections that day', () => { expect(run({ onDay: [o('r1', 1, 'a'), o('r2', 2, 'b')] })).toMatchObject({ verdict: 'OBSERVED_ON_DATE_WITH_CHANGE' }); });
  it('project not evaluated in the observation: UNKNOWN, never no-access', () => { expect(run({ onDay: [o('r1', 1, null)] })).toMatchObject({ verdict: 'NOT_EVALUATED_IN_SNAPSHOT', certainty: 'NONE' }); expect(run({ before: o('r0', -DAY_MS, null) })).toMatchObject({ verdict: 'NOT_EVALUATED_IN_SNAPSHOT' }); });
  it('bracketed unchanged / changed / incomparable with the gap in days', () => {
    const b = o('rb', -2 * DAY_MS, 'a'), a = o('ra', 3 * DAY_MS, 'a');
    expect(run({ before: b, after: a })).toMatchObject({ verdict: 'BRACKETED_UNCHANGED', certainty: 'BRACKETED', gapBeforeDays: 2, gapAfterDays: 2 });
    expect(run({ before: b, after: { ...a, factsHash: 'c' } })).toMatchObject({ verdict: 'BRACKETED_CHANGED' });
    expect(run({ before: b, after: { ...a, factsHash: null } })).toMatchObject({ verdict: 'BRACKETED_INCOMPARABLE', certainty: 'NONE' });
    expect(run({ before: b, after: a }).statement).toMatch(/reversed between them cannot be seen/);
  });
  it('last observed before / first observed after never claim the date; nothing retained says so', () => {
    expect(run({ before: o('rb', -DAY_MS * 5, 'a') })).toMatchObject({ verdict: 'LAST_OBSERVED_BEFORE', certainty: 'LAST_KNOWN', gapBeforeDays: 5 });
    expect(run({ after: o('ra', 3 * DAY_MS, 'a') })).toMatchObject({ verdict: 'FIRST_OBSERVED_AFTER', certainty: 'NONE' });
    expect(run({})).toMatchObject({ verdict: 'NO_SNAPSHOT_IN_RETENTION', certainty: 'NONE', basis: [] });
    expect(run({ after: o('ra', 3 * DAY_MS, 'a') }).statement).toMatch(/not evidence for it/);
  });
  it('a truncated history is disclosed on every verdict', () => { for (const r of [run({ historyTruncated: true }), run({ historyTruncated: true, before: o('rb', -1, 'a') })]) expect(r.statement).toMatch(/older collections could not be read/); });
  it('only an observation ON the date yields certainty OBSERVED (property over all combinations)', () => {
    const sides = [null, o('x', -DAY_MS, 'a'), o('x', -DAY_MS, null)], afters = [null, o('y', 2 * DAY_MS, 'a'), o('y', 2 * DAY_MS, 'b')];
    for (const b of sides) for (const a of afters) expect(run({ before: b, after: a }).certainty).not.toBe('OBSERVED');
  });
});

describe('attribution slot', () => {
  const win = { fromUtc: '2026-12-01T00:00:00.000Z', toUtc: '2026-12-02T00:00:00.000Z' };
  const ref = { recordId: 'audit-123', recordHash: 'a'.repeat(64), observedAtUtc: '2026-12-01T12:00:00.000Z', actorRef: `actor_${'b'.repeat(32)}` };
  it('the unknown slot is the default and valid; it never names an actor', () => { expect(UNKNOWN_ATTRIBUTION).toMatchObject({ status: 'UNKNOWN_NO_AUDIT_SOURCE', actorRef: null, auditRecord: null }); expect(isValidAttribution(UNKNOWN_ATTRIBUTION)).toBe(true); expect(UNKNOWN_ATTRIBUTION.note).toMatch(/cannot say who/); });
  it('attributed only from a complete audit reference inside the window', () => {
    const r = attributedByAuditRecord(ref, win); expect(r.ok).toBe(true); if ('value' in r) { expect(r.value.status).toBe('ATTRIBUTED_BY_AUDIT_RECORD'); expect(isValidAttribution(r.value)).toBe(true); }
    const bad: Array<[unknown, string]> = [[null, 'AUDIT_REF_MISSING'], [{ ...ref, recordId: '' }, 'AUDIT_RECORD_ID_INVALID'], [{ ...ref, recordHash: 'zz' }, 'AUDIT_RECORD_HASH_INVALID'], [{ ...ref, actorRef: 'alice@example.com' }, 'AUDIT_ACTOR_NOT_PSEUDONYMOUS'], [{ ...ref, actorRef: '557058:abcd' }, 'AUDIT_ACTOR_NOT_PSEUDONYMOUS'], [{ ...ref, observedAtUtc: '2026-12-03T00:00:00.000Z' }, 'AUDIT_RECORD_OUTSIDE_WINDOW'], [{ ...ref, observedAtUtc: 'yesterday' }, 'AUDIT_TIME_INVALID']];
    for (const [r2, code] of bad) expect(attributedByAuditRecord(r2 as never, win), code).toEqual({ ok: false, code });
    expect(attributedByAuditRecord(ref, { fromUtc: win.toUtc, toUtc: win.fromUtc })).toEqual({ ok: false, code: 'AUDIT_TIME_INVALID' });
  });
  it('a forged DTO claiming attribution without a reference is invalid', () => {
    expect(isValidAttribution({ status: 'ATTRIBUTED_BY_AUDIT_RECORD', source: 'NONE', actorRef: 'x', auditRecord: null, note: '' })).toBe(false);
    expect(isValidAttribution({ ...UNKNOWN_ATTRIBUTION, actorRef: `actor_${'b'.repeat(32)}` })).toBe(false); expect(isValidAttribution({ status: 'WHATEVER' })).toBe(false); expect(isValidAttribution(null)).toBe(false);
  });
});

describe('utilisation', () => {
  const c = (total: number, active: number, byType = { atlassian: total, customer: 0, app: 0, other: 0 }, activeByType = { atlassian: active, customer: 0, app: 0, other: 0 }): AccountCounts => ({ total, active, inactive: total - active, byType, activeByType });
  const pt = (id: string, at: string, counts: AccountCounts, state: RunPoint['state'] = 'COMPLETE'): RunPoint => ({ runId: id, collectedAtUtc: at, state, counts });
  it('reconciliation holds for consistent counts and fails visibly for inconsistent ones', () => { expect(reconcile(c(10, 7)).ok).toBe(true); expect(reconcile({ ...c(10, 7), inactive: 2 }).ok).toBe(false); expect(reconcile(c(10, 7, { atlassian: 9, customer: 0, app: 0, other: 0 })).ok).toBe(false); });
  it('series are oldest first and bounded; a trend needs complete coverage at both ends', () => {
    const many = Array.from({ length: 20 }, (_, i) => pt(`r${i}`, `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`, c(10 + i, 5))).reverse();
    const s = seriesOf(many); expect(s).toHaveLength(MAX_SERIES); expect(s[0].collectedAtUtc < s[s.length - 1].collectedAtUtc).toBe(true);
    expect(trendOf(s)).toMatchObject({ totalChange: 11, inactiveChange: 11 });
    expect(trendOf([pt('a', '2026-11-01T00:00:00Z', c(1, 1)), pt('b', '2026-11-02T00:00:00Z', c(2, 1), 'PARTIAL')])).toMatchObject({ totalChange: null, inactiveChange: null });
    expect(trendOf([pt('a', '2026-11-01T00:00:00Z', c(1, 1))]).inactiveChange).toBeNull();
  });
  it('the display states inactive = account state, last-active UNKNOWN, no savings, no currency, no identifier; PARTIAL is labelled', () => {
    const d = utilisationDisplay({ series: [pt('a', '2026-11-01T00:00:00Z', c(10, 7), 'PARTIAL')], unreadableRuns: 1, historyTruncated: false }); const t = JSON.stringify(d);
    expect(t).toMatch(/account state reported by Jira/); expect(t).toMatch(/Last active \/ last login/); expect(t).toMatch(/Coverage PARTIAL/); expect(t).toMatch(/could not be read/);
    expect(t).not.toMatch(/saving[s]? of|[$€£]|USD|EUR|\bper seat\b|accountId|@/i);
    expect(utilisationDisplay({ series: [], unreadableRuns: 0, historyTruncated: false }).sections[0].rows[0].state).toBe('NOT_AVAILABLE');
  });
});

describe('displays are data; hostile names stay text; empty is never an all-clear', () => {
  const hostile = '<img src=x onerror=alert(1)>';
  const base = { status: 'EVALUATED', lens: 'GROUP', query: { lens: 'GROUP', names: [hostile] }, projectState: null, evidence: { runId: 'r', runContentHash: 'h', collectedAtUtc: 't' }, coverage: { projectsEvaluated: 1, projectsNotEvaluated: 2, notEvaluatedByReason: { PROJECT_ROLES_NOT_READ: 2 }, datasets: {} }, rows: [], rowsTotal: 0, nextCursor: null, matchedGroups: [], unmatchedGroups: [hostile], notEvaluated: NOT_EVALUATED, limitations: [] };
  it('an empty result carries the coverage, the not-evaluated list and an explicit not-an-all-clear row', () => {
    const d = accessMatrixDisplay(base); const t = JSON.stringify(d);
    expect(t).toMatch(/not an all-clear/); expect(t).toMatch(/NOT evaluated 2/); expect(t).toMatch(/Group membership/); expect(t).toContain(hostile); expect(d.sections.length).toBe(3);
  });
  it('a project that was not evaluated is UNKNOWN and says so; not-available and refused cursors render a status only', () => {
    expect(JSON.stringify(accessMatrixDisplay({ ...base, lens: 'PROJECT', query: { lens: 'PROJECT', key: 'ZZZ' }, projectState: 'NOT_EVALUATED_IN_THIS_RUN' }))).toMatch(/NOT a statement that nobody has access/);
    expect(accessMatrixDisplay({ status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN', notEvaluated: NOT_EVALUATED }).sections[0].rows[0].state).toBe('NOT_AVAILABLE');
    expect(accessMatrixDisplay({ status: 'CURSOR_REFUSED', reason: 'CURSOR_INVALID' }).sections).toHaveLength(1);
  });
  it('change display names the window and says who is unknown; as-of display shows the verdict, gap and attribution only for changes', () => {
    const cd = accessChangeDisplay({ status: 'COMPARED', from: { collectedAtUtc: 'A' }, to: { collectedAtUtc: 'B' }, itemsTotal: 1, summary: { added: 0, removed: 0, changed: 1, widened: 1, narrowed: 0 }, items: [{ change: 'CHANGED', entity: 'ANYONE_GRANT', direction: 'WIDENED', projectKey: 'AAA', projectId: '1', permission: 'BROWSE_PROJECTS', subject: null }], notices: [], runs: [] });
    expect(cd.statement).toMatch(/Between collections A and B/); expect(cd.statement).toMatch(/Who made a change: UNKNOWN/); expect(JSON.stringify(cd)).toMatch(/Who: unknown/);
    const ad = accessAsOfDisplay({ date: '2026-12-10', projectKey: 'AAA', verdict: 'BRACKETED_CHANGED', certainty: 'BRACKETED', statement: 's', gapBeforeDays: 2, gapAfterDays: 3, basis: [{}], sides: { before: null, after: null }, retention: { defaultDays: 90, deepRunsRetained: 2, oldestRetainedDeepRunUtc: 'x', historyTruncated: false, unreadableRuns: 0 }, attribution: UNKNOWN_ATTRIBUTION, notEvaluated: NOT_EVALUATED, limitations: ['l'] });
    expect(JSON.stringify(ad)).toMatch(/Gap before the date: 2 day/); expect(JSON.stringify(ad)).toMatch(/Attribution: unknown/);
    expect(JSON.stringify(accessAsOfDisplay({ date: '2026-12-10', projectKey: 'AAA', verdict: 'OBSERVED_ON_DATE', certainty: 'OBSERVED', statement: 's', gapBeforeDays: null, gapAfterDays: null, basis: [{}], sides: { before: null, after: null }, retention: { defaultDays: 90, deepRunsRetained: 1, oldestRetainedDeepRunUtc: 'x', historyTruncated: false, unreadableRuns: 0 }, attribution: null, notEvaluated: NOT_EVALUATED, limitations: [] }))).not.toMatch(/Who changed it/);
  });
});
