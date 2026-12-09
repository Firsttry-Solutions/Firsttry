import { describe, it, expect } from 'vitest';
import { buildMigrationPlan, buildRemap, computeReadiness, MAX_LIST_ITEMS, MAX_PLAN_ITEMS, PAGE, type Side } from '../../../../src/domain/enterprise/inventory/migration';

const sec = (state = 'COMPLETE') => ({ state, reason: null, readCount: 0, dataset: null });
const side = (h: string, lists: Partial<Record<'fields' | 'trashed' | 'groupCatalogue' | 'issueTypes', unknown[] | null>>, state = 'COMPLETE', schemes: unknown[] | null = []): Side => ({
  documentHash: h, exportedAtUtc: '2026-12-09T00:00:00.000Z',
  payload: { seq: 1, fields: sec(state), trashedFields: sec(state), catalogs: { groupCatalogue: sec(state), issueTypes: sec(state), schemes: { state: schemes === null ? 'UNKNOWN' : state, reason: null, items: schemes ?? [] } } } as never,
  lists: { fields: lists.fields ?? [], trashed: lists.trashed ?? [], groupCatalogue: lists.groupCatalogue ?? [], issueTypes: lists.issueTypes ?? [] },
});
const f = (i: string, n: string, t = 'string', c = true) => ({ i, n, t, c });
const ok = <T,>(r: T | { refused: string }): Exclude<T, { refused: string }> => { if ((r as { refused?: string }).refused) throw new Error('refused'); return r as never; };

describe('migration readiness (pure)', () => {
  it('matches by name only, never by id; flags conflicts, ambiguity, source-only and target-only; never says ready', () => {
    const a = side('a', { fields: [f('customfield_1', 'Team'), f('customfield_2', 'Sprint'), f('customfield_3', 'Risk', 'number'), f('customfield_4', 'Dup'), f('customfield_5', 'dup'), f('summary', 'Summary', 'string', false)] });
    const b = side('b', { fields: [f('customfield_9', 'team'), f('customfield_1', 'Sprint2'), f('customfield_7', 'Risk', 'string'), f('customfield_8', 'Dup'), f('summary', 'Summary', 'string', false)] });
    const c = ok(computeReadiness(a, b)); const d = c.readiness.datasets.find((x) => x.dataset === 'fields')!;
    expect(d.matches.items.map((m) => [m.name, m.sourceId, m.targetId, m.basis])).toEqual([['Summary', 'summary', 'summary', 'NAME_EXACT'], ['Team', 'customfield_1', 'customfield_9', 'NAME_NORMALISED']]);   // id customfield_1 on both sides is NOT matched to Sprint2
    expect(d.conflicts.items).toEqual([{ name: 'Risk', sourceId: 'customfield_3', targetId: 'customfield_7', differs: ['TYPE'] }]);
    expect(d.ambiguous.items[0]).toMatchObject({ sourceIds: ['customfield_4', 'customfield_5'], targetIds: ['customfield_8'] });
    expect(d.onlyInSource.items.map((x) => x.name)).toEqual(['Sprint']); expect(d.onlyInTarget.items.map((x) => x.name)).toEqual(['Sprint2']);
    expect(c.readiness.status).toBe('ATTENTION_NEEDED'); expect(c.readiness.unknown.length).toBeGreaterThan(5);
    expect(c.readiness.statement).toMatch(/not equivalent to the Jira Cloud Migration Assistant/); expect(JSON.stringify(c.readiness)).not.toMatch(/\bready\b/i);
    expect(d.matches.items.every((m) => m.label === 'NOT_EQUIVALENT_UNTIL_MAPPED')).toBe(true);
  });
  it('a dataset not COMPLETE or missing on a side is NOT_COMPARABLE (no inference); all-incomplete is NOT_ASSESSABLE; identical documents are refused; a clean pair still lists UNKNOWN', () => {
    const c = ok(computeReadiness(side('a', { fields: [f('1', 'X')] }, 'PARTIAL', null), side('b', { fields: [f('2', 'X')] })));
    expect(c.readiness.datasets.every((d) => d.state === 'NOT_COMPARABLE' && (d.reason === 'SECTION_NOT_COMPLETE_ON_A_SIDE' || d.reason === 'NOT_IN_DOCUMENT'))).toBe(true); expect(c.readiness.status).toBe('NOT_ASSESSABLE');
    expect(computeReadiness(side('same', {}), side('same', {}))).toEqual({ refused: 'SOURCE_AND_TARGET_IDENTICAL' });
    const clean = ok(computeReadiness(side('a', { groupCatalogue: [{ i: '1', n: 'devs' }] }), side('b', { groupCatalogue: [{ i: '9', n: 'Devs' }] })));
    expect(clean.readiness.status).toBe('NO_GAPS_IN_COMPARED_DATASETS'); expect(clean.readiness.unknown.map((u) => u.dataset)).toContain('Workflows');
    const miss = ok(computeReadiness({ ...side('a', {}), lists: { fields: null, trashed: [], groupCatalogue: [], issueTypes: [] } }, side('b', {})));
    expect(miss.readiness.datasets[0]).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'LIST_NOT_IN_DOCUMENT' });
  });
  it('hostile items: non-objects, missing names, control characters, long names, account fields never reach the output; oversize list is NOT_COMPARABLE', () => {
    const evil = { i: 'customfield_1', n: `Team\u0000\u0007${'x'.repeat(400)}`, t: 'string', c: true, accountId: '5b10ac8d82e05b22cc7d4ef5', emailAddress: 'a@b.example', displayName: 'Ada' };
    const a = side('a', { fields: [evil, null, 7, 'x', [], { i: 'z' }, { n: 'only name' }, { i: '', n: '   ' }, f('customfield_2', 'Ok')] });
    const c = ok(computeReadiness(a, side('b', { fields: [f('customfield_3', 'Ok')] })));
    const text = JSON.stringify(c.readiness) + JSON.stringify(buildMigrationPlan(c)) + JSON.stringify(buildRemap(c, null));
    expect(text).not.toMatch(/accountId|emailAddress|displayName|5b10ac8d|a@b\.example|Ada|\\u0000|\\u0007/);
    const d = c.readiness.datasets[0]; expect(d.source.malformedItems).toBe(7); expect(d.onlyInSource.items[0].name.length).toBeLessThanOrEqual(256);
    const big = Array.from({ length: MAX_LIST_ITEMS + 1 }, (_, i) => ({ i: String(i), n: `n${i}` }));
    expect(ok(computeReadiness(side('a', { groupCatalogue: big }), side('b', {}))).readiness.datasets.find((x) => x.dataset === 'groupCatalogue')).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'LIST_TOO_LARGE' });
  });
  it('plan: dry run, no execution, no write port; risk by kind; capped with the omitted count stated; hash is stable and changes with content', () => {
    const many = Array.from({ length: MAX_PLAN_ITEMS + 30 }, (_, i) => ({ i: `g${i}`, n: `group ${String(i).padStart(4, '0')}` }));
    const a = side('a', { fields: [f('customfield_1', 'Risk', 'number'), f('customfield_2', 'Mine'), f('description', 'Description', 'string', false)], groupCatalogue: many, issueTypes: [{ i: '1', n: 'Bug', s: false }] });
    const b = side('b', { fields: [f('customfield_9', 'Risk', 'string')], issueTypes: [{ i: '5', n: 'bug', s: true }] });
    const p = buildMigrationPlan(ok(computeReadiness(a, b)));
    expect(p).toMatchObject({ mode: 'DRY_RUN', execution: 'NONE', writePort: 'ABSENT', status: 'PLANNED', overallRisk: 'HIGH', blastRadius: { objects: MAX_PLAN_ITEMS + 30 + 4, shown: MAX_PLAN_ITEMS, cap: MAX_PLAN_ITEMS, omitted: 34 } });
    expect(p.items[0].risk).toBe('HIGH'); expect(p.items.filter((i) => i.risk === 'HIGH').map((i) => i.action).sort()).toEqual(['CREATE_OR_MAP_IN_TARGET', 'RESOLVE_CONFLICT', 'RESOLVE_CONFLICT']);
    expect(p.rollback).toMatch(/No rollback is provided or verified/); expect(p.statement).toMatch(/holds no write permission/); expect(p.unknown.length).toBeGreaterThan(3);
    expect(buildMigrationPlan(ok(computeReadiness(a, b))).planHash).toBe(p.planHash);
    expect(buildMigrationPlan(ok(computeReadiness(a, side('b2', { fields: [f('customfield_9', 'Risk', 'string')] })))).planHash).not.toBe(p.planHash);
    const none = buildMigrationPlan(ok(computeReadiness(side('a', { groupCatalogue: [{ i: '1', n: 'x' }] }), side('b', { groupCatalogue: [{ i: '2', n: 'x' }] }))));
    expect(none).toMatchObject({ status: 'NOTHING_TO_PLAN', overallRisk: 'NONE' });
  });
  it('remap: only one-to-one non-conflicting matches; ambiguous, conflict, unmapped and unknown ids are never guessed; table capped with exact counts', () => {
    const n = PAGE + 20; const src = Array.from({ length: n }, (_, i) => ({ i: `s${i}`, n: `grp ${i}` })); const tgt = Array.from({ length: n }, (_, i) => ({ i: `t${i}`, n: `GRP ${i}` }));
    const m = buildRemap(ok(computeReadiness(side('a', { groupCatalogue: [...src, { i: 'x1', n: 'dup' }, { i: 'x2', n: 'Dup' }, { i: 'only', n: 'solo' }] }), side('b', { groupCatalogue: [...tgt, { i: 'y1', n: 'dup' }] }))), { dataset: 'groupCatalogue', ids: ['s3', 'x1', 'only', 'nope', 's3'] });
    const g = m.datasets.find((d) => d.dataset === 'groupCatalogue')!; expect(g.mapped).toMatchObject({ total: n, truncated: true }); expect(g.mapped.items.length).toBe(PAGE); expect(g).toMatchObject({ unmapped: 1, ambiguous: 1, conflicts: 0 });
    expect(m.lookup!.map((l) => [l.id, l.verdict, l.targetIds])).toEqual([['s3', 'MAPPED', ['t3']], ['x1', 'AMBIGUOUS', ['y1']], ['only', 'UNMAPPED', []], ['nope', 'UNKNOWN_ID', []], ['s3', 'MAPPED', ['t3']]]);
    expect(m.statement).toMatch(/never matched across sites/); expect(m.remapHash).toMatch(/^[0-9a-f]{64}$/);
    const cf = buildRemap(ok(computeReadiness(side('a', { fields: [f('c1', 'R', 'number')] }), side('b', { fields: [f('c2', 'R', 'string')] }))), { dataset: 'fields', ids: ['c1'] });
    expect(cf.lookup![0]).toMatchObject({ verdict: 'CONFLICT' }); expect(cf.datasets[0].mapped.total).toBe(0);
    const nc = buildRemap(ok(computeReadiness(side('a', {}, 'PARTIAL'), side('b', {}))), { dataset: 'fields', ids: ['c1'] }); expect(nc.lookup![0].verdict).toBe('NOT_COMPARABLE');
  });
  it('optional sections (workflows, screens, contexts...): compared only when BOTH files carry them COMPLETE; absent is UNKNOWN and never blocks or fakes the core verdict; account counts only; always-UNKNOWN list is fixed', () => {
    const ext = (o: Record<string, unknown>) => ({ ...side('x', {}), lists: { fields: [], trashed: [], groupCatalogue: [], issueTypes: [], extended: o } as never });
    const withExt = (h: string, o: Record<string, unknown>): Side => ({ ...ext(o), documentHash: h });
    const none = ok(computeReadiness(side('a', {}), side('b', {})));
    expect(none.readiness.status).toBe('NO_GAPS_IN_COMPARED_DATASETS'); expect(none.readiness.totals.optionalNotComparable).toBe(7);
    expect(none.readiness.datasets.find((d) => d.dataset === 'workflows')).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'NOT_IN_DOCUMENT' });
    expect(none.readiness.unknown.map((u) => u.dataset)).toEqual(expect.arrayContaining(['Workflows', 'Screens and screen schemes', 'Project keys and project configuration', 'Permission scheme contents (grants, roles)', 'Users and group membership', 'Field options and the contents of field contexts']));
    const a = withExt('a', { workflows: { state: 'COMPLETE', items: [{ i: 'w1', n: 'Software workflow', accountId: 'X', a: 4 }, { i: 'w2', n: 'Legacy' }] }, screens: { state: 'PARTIAL', items: [{ i: 's1', n: 'Default' }] } });
    const b = withExt('b', { workflows: { state: 'COMPLETE', items: [{ i: '9', n: 'software workflow' }] }, screens: { state: 'COMPLETE', items: [] }, junk: 1 });
    const c = ok(computeReadiness(a, b)); const w = c.readiness.datasets.find((d) => d.dataset === 'workflows')!;
    expect(w).toMatchObject({ state: 'COMPARED' }); expect(w.matches.items[0]).toMatchObject({ sourceId: 'w1', targetId: '9' }); expect(w.onlyInSource.items.map((x) => x.name)).toEqual(['Legacy']);
    expect(c.readiness.datasets.find((d) => d.dataset === 'screens')).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'SECTION_NOT_COMPLETE_ON_A_SIDE' });
    expect(c.readiness.unknown.map((u) => u.dataset)).not.toContain('Workflows'); expect(c.readiness.unknown.map((u) => u.dataset)).toContain('Screens and screen schemes');
    expect(c.readiness.status).toBe('ATTENTION_NEEDED');
    expect(JSON.stringify(c.readiness)).not.toMatch(/accountId/);
    expect(buildMigrationPlan(c).items.find((i) => i.dataset === 'workflows')).toMatchObject({ action: 'CREATE_OR_MAP_IN_TARGET', risk: 'MEDIUM' });
    expect(c.readiness.accounts.note).toMatch(/COUNTS only/); expect(Object.keys(c.readiness.accounts.source).sort()).toEqual(['active', 'inactive', 'state', 'total']);
    for (const bad of [null, [], 'x', { workflows: null }, { workflows: { items: 'x' } }, { workflows: { state: 'COMPLETE' } }]) expect(ok(computeReadiness(withExt('a', {}), withExt('b', bad as never))).readiness.datasets.find((d) => d.dataset === 'workflows')!.state).toBe('NOT_COMPARABLE');
  });
});
