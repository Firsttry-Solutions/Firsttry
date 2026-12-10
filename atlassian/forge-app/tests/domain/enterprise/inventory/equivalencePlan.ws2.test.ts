// @vitest-environment jsdom
/** R77 WS2 XP16: per-section equivalence plan. Ids never matched, same names are candidates only, nothing is ever "equivalent"; NOT_COMPARABLE is never "no difference"; unread datasets are all named. */
import { describe, it, expect } from 'vitest';
import { buildEquivalencePlan, equivalenceDisplay, planEquivalenceFromDocuments } from '../../../../src/domain/enterprise/inventory/equivalencePlan';
import { computeReadiness, DATASET_IDS, MAX_LIST_ITEMS, type Computed, type Side } from '../../../../src/domain/enterprise/inventory/migration';
import { renderReview } from '../../../../src/gadget-ui/src/components/ReviewPanel';

const sec = (state = 'COMPLETE') => ({ state, reason: null, readCount: 0, dataset: null });
const side = (h: string, lists: Partial<Record<'fields' | 'trashed' | 'groupCatalogue' | 'issueTypes', unknown[] | null>>, extended?: Record<string, unknown>, state = 'COMPLETE'): Side => ({
  documentHash: h, exportedAtUtc: '2026-12-09T00:00:00.000Z',
  payload: { seq: 1, fields: sec(state), trashedFields: sec(state), catalogs: { groupCatalogue: sec(state), issueTypes: sec(state), schemes: { state, reason: null, items: [] } } } as never,
  lists: { fields: lists.fields ?? [], trashed: lists.trashed ?? [], groupCatalogue: lists.groupCatalogue ?? [], issueTypes: lists.issueTypes ?? [], ...(extended ? { extended } : {}) } as never,
});
const f = (i: string, n: string, t = 'string', c = true) => ({ i, n, t, c });
const ok = (r: Computed | { refused: string }): Computed => { if ('refused' in r) throw new Error('refused'); return r; };
const plan = (a: Side, b: Side) => buildEquivalencePlan(ok(computeReadiness(a, b)));
const sect = (p: ReturnType<typeof plan>, id: string) => p.sections.find((s) => s.dataset === id)!;

describe('equivalence plan (pure)', () => {
  it('per section: same-named objects are CANDIDATES, ids are never matched, conflicts/ambiguity/only-in-source are counted, and nothing is ever called equivalent or ready', () => {
    const a = side('a', { fields: [f('customfield_1', 'Team'), f('customfield_2', 'Sprint'), f('customfield_3', 'Risk', 'number'), f('customfield_4', 'Dup'), f('customfield_5', 'dup')] });
    const b = side('b', { fields: [f('customfield_9', 'team'), f('customfield_1', 'Sprint2'), f('customfield_7', 'Risk', 'string'), f('customfield_8', 'Dup')] });
    const p = plan(a, b); const s = sect(p, 'fields');
    expect(s).toMatchObject({ state: 'PLANNED', equivalence: 'NOT_ESTABLISHED', counts: { candidates: 1, typeConflicts: 1, ambiguousNames: 1, onlyInSource: 1, onlyInTarget: 1 } });
    expect(s.candidates.items).toEqual([{ name: 'Team', sourceId: 'customfield_1', targetId: 'customfield_9', basis: 'NAME_NORMALISED', label: 'CANDIDATE_NOT_EQUIVALENT_UNTIL_MAPPED' }]);   // customfield_1 on both sides is NOT matched
    expect(p.sections.every((x) => x.equivalence === 'NOT_ESTABLISHED')).toBe(true);
    expect(p).toMatchObject({ mode: 'DRY_RUN', execution: 'NONE', status: 'PLANNED' }); expect(p.sections.length).toBe(DATASET_IDS.length);
    const claims = JSON.stringify({ ...p, statement: '', unreadDatasets: [] }) + JSON.stringify(equivalenceDisplay(p).sections.flatMap((x) => x.rows));   // the statements themselves state the negation
    expect(claims.replace(/NOT_EQUIVALENT_UNTIL_MAPPED|equivalence not established/gi, '')).not.toMatch(/\bequivalent\b|\bready\b|in sync|identical|no difference/i);
    expect(s.toEstablish).toMatch(/contexts, options/);
  });
  it('NEGATIVE: a section not COMPLETE on a side, missing from a file, or too large is NOT_COMPARABLE with the reason, and is named in unreadDatasets together with every optional and never-read dataset', () => {
    const a = side('a', { fields: [f('1', 'X')] }, { workflows: { state: 'PARTIAL', items: [{ i: 'w1', n: 'W' }] } }, 'COMPLETE');
    const b = side('b', { fields: [f('2', 'X')] }, { workflows: { state: 'COMPLETE', items: [{ i: 'w2', n: 'W' }] } });
    const p = plan(a, b);
    expect(sect(p, 'workflows')).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'SECTION_NOT_COMPLETE_ON_A_SIDE', counts: null, candidates: { total: 0, items: [] } });
    expect(sect(p, 'screens')).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'NOT_IN_DOCUMENT' });
    const names = p.unreadDatasets.map((u) => u.dataset);
    for (const s of p.sections.filter((x) => x.state === 'NOT_COMPARABLE')) expect(names, s.dataset).toContain(s.label);
    expect(names).toEqual(expect.arrayContaining(['Group membership'.replace('Group membership', 'Users and group membership'), 'Project keys and project configuration', 'Permission scheme contents (grants, roles)']));
    expect(sect(p, 'fields').state).toBe('PLANNED');
    const none = plan(side('a', {}, undefined, 'PARTIAL'), side('b', {}, undefined, 'PARTIAL'));
    expect(none.status).toBe('NOT_ASSESSABLE'); expect(none.totals).toMatchObject({ planned: 0 }); expect(none.sections.every((s) => s.state === 'NOT_COMPARABLE')).toBe(true);
    const big = Array.from({ length: MAX_LIST_ITEMS + 1 }, (_, i) => ({ i: String(i), n: `n${i}` }));
    expect(sect(plan(side('a', { groupCatalogue: big }), side('b', {})), 'groupCatalogue')).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'LIST_TOO_LARGE' });
  });
  it('HOSTILE id-less input: any item without a usable id or name makes the SECTION not comparable (never planned around), on either side; duplicate ids on a side likewise', () => {
    for (const bad of [{ n: 'no id' }, { i: '', n: 'empty id' }, { i: 'x' }, { i: 'x', n: '   ' }, null, 7, 'str', []]) {
      const p = plan(side('a', { groupCatalogue: [{ i: '1', n: 'Devs' }, bad] }), side('b', { groupCatalogue: [{ i: '9', n: 'Devs' }] }));
      expect(sect(p, 'groupCatalogue'), JSON.stringify(bad)).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'ITEMS_WITHOUT_USABLE_ID_OR_NAME', counts: null });
      const q = plan(side('a', { groupCatalogue: [{ i: '1', n: 'Devs' }] }), side('b', { groupCatalogue: [{ i: '9', n: 'Devs' }, bad] }));
      expect(sect(q, 'groupCatalogue').state, JSON.stringify(bad)).toBe('NOT_COMPARABLE');
    }
    const dup = plan(side('a', { groupCatalogue: [{ i: '1', n: 'A' }, { i: '1', n: 'B' }] }), side('b', { groupCatalogue: [{ i: '9', n: 'A' }] }));
    expect(sect(dup, 'groupCatalogue')).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'DUPLICATE_IDS_ON_A_SIDE' });
    const dupSame = plan(side('a', { groupCatalogue: [{ i: '1', n: 'A' }, { i: '1', n: 'A' }] }), side('b', { groupCatalogue: [{ i: '9', n: 'A' }] }));
    expect(sect(dupSame, 'groupCatalogue').reason).toBe('DUPLICATE_IDS_ON_A_SIDE');
    expect(sect(plan(side('a', { groupCatalogue: [{ i: '1', n: 'A' }] }), side('b', { groupCatalogue: [{ i: '9', n: 'A' }, { i: '9', n: 'Z' }] })), 'groupCatalogue').reason).toBe('DUPLICATE_IDS_ON_A_SIDE');
    expect(sect(dup, 'fields').state).toBe('PLANNED');   // other sections are unaffected
  });
  it('HOSTILE text and accounts never reach the plan; candidates are capped with the exact total; the hash is deterministic, direction-sensitive and content-bound', () => {
    const evil = { i: 'customfield_1', n: `Team\u0000\u0007${'x'.repeat(400)}`, t: 'string', c: true, accountId: '5b10ac8d82e05b22cc7d4ef5', emailAddress: 'a@b.example', displayName: 'Ada' };
    const many = Array.from({ length: 250 }, (_, i) => ({ i: `a${i}`, n: `Group ${i}` })), manyT = Array.from({ length: 250 }, (_, i) => ({ i: `b${i}`, n: `group-${i}` }));
    const a = side('a', { fields: [evil], groupCatalogue: many }), b = side('b', { fields: [f('customfield_3', 'Team' + 'x'.repeat(400))], groupCatalogue: manyT });
    const p = plan(a, b); const text = JSON.stringify(p) + JSON.stringify(equivalenceDisplay(p));
    expect(text).not.toMatch(/accountId|emailAddress|displayName|5b10ac8d|a@b\.example|Ada|\\u0000|\\u0007/);
    expect(sect(p, 'groupCatalogue').candidates).toMatchObject({ total: 250, truncated: true }); expect(sect(p, 'groupCatalogue').candidates.items.length).toBe(100);
    expect(plan(a, b).planHash).toBe(p.planHash); expect(plan(b, a).planHash).not.toBe(p.planHash);
    expect(plan(side('a', { groupCatalogue: many }), side('b', { groupCatalogue: manyT.slice(1) })).planHash).not.toBe(plan(side('a', { groupCatalogue: many }), side('b', { groupCatalogue: manyT })).planHash);
  });
  it('the display is renderable by the shared review panel (valid id), shows candidates as not equivalent and unknowns as UNKNOWN', () => {
    const p = plan(side('a', { groupCatalogue: [{ i: '1', n: 'Devs' }] }), side('b', { groupCatalogue: [{ i: '9', n: 'devs' }] }));
    const d = equivalenceDisplay(p); expect(d.id).toBe('equivalenceplan');
    document.body.innerHTML = ''; const node = renderReview(d); expect(node).not.toBeNull(); expect(node!.textContent).toMatch(/equivalence not established/); expect(node!.querySelectorAll('li[data-ft-state="UNKNOWN"]').length).toBeGreaterThan(3);
  });
  it('documents are verified before planning: a non-document, oversize payload and identical documents are refused with the side named', () => {
    expect(planEquivalenceFromDocuments({}, {})).toMatchObject({ ok: false, code: 'DOCUMENT_INVALID', side: 'SOURCE', detail: 'DOCUMENT_SHAPE_INVALID' });
    expect(planEquivalenceFromDocuments(null, [])).toMatchObject({ ok: false, side: 'SOURCE' });
    expect(planEquivalenceFromDocuments('x'.repeat(5 * 1024 * 1024), {})).toMatchObject({ ok: false, code: 'PAYLOAD_TOO_LARGE' });
    const cyc: any = {}; cyc.self = cyc; expect(planEquivalenceFromDocuments(cyc, {})).toMatchObject({ ok: false, code: 'PAYLOAD_TOO_LARGE' });   // not serialisable: refused before any work
  });
});
