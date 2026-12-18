/** R77 WS2 XP05/XP06: deterministic configuration health rules. Incomplete data is UNKNOWN / NOT_COMPARABLE and every unread dataset is named; a clean result is never "healthy" or "unused". */
import { describe, it, expect } from 'vitest';
import { evaluateConfigHealthRules, healthRulesDisplay, MAX_ITEMS, MAX_RULE_INPUT_ITEMS, NEVER_READ, type StoredCapture } from '../../../../src/domain/enterprise/inventory/configHealthRules';
import { compareExtendedCaptures, comparisonFreshness, comparisonDisplay, type Capture } from '../../../../src/domain/enterprise/inventory/extendedComparison';
import { EXTENDED_DATASET_IDS, EXTENDED_DATASET_PLAN, type CoverageState } from '../../../../src/domain/enterprise/inventory/extendedDatasets';

const cap = (items: unknown[], state: CoverageState = 'COMPLETE', at = '2026-12-09T00:00:00.000Z'): StoredCapture => ({ collectedAtUtc: at, state, reason: state === 'COMPLETE' ? null : 'X', items });
const e = (i: string, n: string, a: number | null = null, b: number | null = null, c: string | null = null) => ({ i, n, a, b, c });
const rule = (r: ReturnType<typeof evaluateConfigHealthRules>, id: string) => r.rules.find((x) => x.ruleId === id)!;
const all = (over: Partial<Record<(typeof EXTENDED_DATASET_IDS)[number], StoredCapture | null>> = {}) => ({
  workflows: cap([e('w1', 'Bug flow', 3, 4, 'GLOBAL'), e('w2', 'bug-flow', 2, 0), e('w3', 'Task flow', 2, 2)]),
  workflowSchemes: cap([e('s1', 'Scheme A', 0, null, 'Task flow')]), issueTypeSchemes: cap([e('t1', 'ITS')]), screens: cap([e('c1', 'Screen'), e('c2', 'screen')]),
  screenSchemes: cap([e('ss1', 'SS One', 1, 0), e('ss2', 'SS Two', 1, 3)]), notificationSchemes: cap([e('n1', 'Default', 0), e('n2', 'Other', 4)]),
  fieldContexts: cap([]), licence: cap([]), groupMemberCounts: cap([]), auditLogSummary: cap([]), ...over,
});

describe('configuration health rules (pure)', () => {
  it('complete data: findings are leads with exact ids, deterministic order and a stable hash; no score and no "healthy" or "unused" wording', () => {
    const r = evaluateConfigHealthRules({ current: all(), comparison: null });
    expect(rule(r, 'HR-DUP-WORKFLOW-NAME')).toMatchObject({ state: 'FINDING', total: 2, items: [{ id: 'w1' }, { id: 'w2' }] });
    expect(rule(r, 'HR-DUP-SCREEN-NAME')).toMatchObject({ state: 'FINDING', total: 2 });
    expect(rule(r, 'HR-WORKFLOW-NO-TRANSITIONS').items).toEqual([{ id: 'w2', name: 'bug-flow' }]);
    expect(rule(r, 'HR-SCREEN-SCHEME-NO-ISSUETYPE-SCREEN-SCHEME').items).toEqual([{ id: 'ss1', name: 'SS One' }]);
    expect(rule(r, 'HR-NOTIFICATION-SCHEME-NO-EVENTS').items).toEqual([{ id: 'n1', name: 'Default' }]);
    expect(rule(r, 'HR-WORKFLOW-SCHEME-NO-MAPPINGS').items).toEqual([{ id: 's1', name: 'Scheme A' }]);
    expect(rule(r, 'HR-WORKFLOW-NOT-A-SCHEME-DEFAULT').items.map((x) => x.id)).toEqual(['w1', 'w2']);   // all schemes have 0 mappings so the default is the whole story
    expect(rule(r, 'HR-DUP-WORKFLOW-SCHEME-NAME')).toMatchObject({ state: 'NO_FINDING_IN_READ_DATA', total: 0 });
    expect(evaluateConfigHealthRules({ current: all(), comparison: null }).rulesHash).toBe(r.rulesHash);
    expect(evaluateConfigHealthRules({ current: all({ workflows: cap([...all().workflows!.items, e('w9', 'Z')]) }), comparison: null }).rulesHash).not.toBe(r.rulesHash);
    const text = JSON.stringify(r) + JSON.stringify(healthRulesDisplay(r));
    expect(text.replace(/proof that (the scheme|an object) is unused/g, '')).not.toMatch(/\bhealthy\b|\bscore\W+\d|saving of|\bis unused\b|\bare unused\b|\bsafe to delete\b/i);
    expect(r.statement).toMatch(/never proof that an object is unused/);
  });
  it('NEGATIVE: a rule whose needed dataset is not COMPLETE is UNKNOWN (never clean), names the dataset, state and reason; a clean rule elsewhere is unaffected', () => {
    for (const bad of ['PARTIAL', 'NOT_PERMITTED', 'UNKNOWN', 'DISABLED'] as const) {
      const r = evaluateConfigHealthRules({ current: all({ workflows: cap([e('w1', 'A')], bad) }), comparison: null });
      for (const id of ['HR-DUP-WORKFLOW-NAME', 'HR-WORKFLOW-NO-TRANSITIONS', 'HR-WORKFLOW-NOT-A-SCHEME-DEFAULT']) expect(rule(r, id), `${bad} ${id}`).toMatchObject({ state: 'UNKNOWN', total: null, items: [], unread: [{ dataset: 'workflows', state: bad }] });
      expect(rule(r, 'HR-DUP-SCREEN-NAME').state).toBe('FINDING');
      expect(r.unreadDatasets.map((u) => u.dataset)).toContain('Workflows');
    }
    const missing = evaluateConfigHealthRules({ current: all({ workflows: null, screens: undefined }), comparison: null });
    expect(rule(missing, 'HR-DUP-WORKFLOW-NAME')).toMatchObject({ state: 'UNKNOWN', unread: [{ dataset: 'workflows', state: 'MISSING', reason: 'NOT_COLLECTED' }] });
    expect(rule(missing, 'HR-DUP-SCREEN-NAME').state).toBe('UNKNOWN');
  });
  it('a rule over two datasets names BOTH unread datasets; with nothing collected every rule is UNKNOWN or NOT_COMPARABLE and every dataset is named', () => {
    const none = evaluateConfigHealthRules({ current: {}, comparison: null });
    expect(none.rules.every((x) => x.state === 'UNKNOWN' || x.state === 'NOT_COMPARABLE')).toBe(true); expect(none.counts).toMatchObject({ findings: 0, clean: 0 });
    expect(rule(none, 'HR-WORKFLOW-NOT-A-SCHEME-DEFAULT').unread.map((u) => u.dataset)).toEqual(['workflows', 'workflowSchemes']);
    for (const p of EXTENDED_DATASET_PLAN) expect(none.unreadDatasets.map((u) => u.dataset), p.id).toContain(p.label);
    for (const n of NEVER_READ) expect(none.unreadDatasets.map((u) => u.dataset)).toContain(n.dataset);
    expect(JSON.stringify(none.unreadDatasets.filter((u) => u.state === 'NEVER_READ').length)).toBe(String(NEVER_READ.length));
  });
  it('even when every dataset is COMPLETE the surfaces nobody reads are still named, and a clean rule says what it rests on', () => {
    const r = evaluateConfigHealthRules({ current: all(), comparison: null });
    expect(r.unreadDatasets.map((u) => u.dataset)).toEqual(NEVER_READ.map((n) => n.dataset));
    const d = healthRulesDisplay(r); expect(d.sections[1].rows.length).toBe(NEVER_READ.length);
    const clean = d.sections[0].rows.find((x) => /Workflow schemes sharing a name/.test(x.label))!; expect(clean.state).toBe('OBSERVED'); expect(clean.detail).toMatch(/not a statement about anything that was not read/);
  });
  it('mapping count unknown or above 0 makes the scheme-default rule UNKNOWN: an unreferenced workflow is never inferred from a default name alone', () => {
    for (const a of [3, null]) { const r = evaluateConfigHealthRules({ current: all({ workflowSchemes: cap([e('s1', 'A', a, null, 'Task flow')]) }), comparison: null }); expect(rule(r, 'HR-WORKFLOW-NOT-A-SCHEME-DEFAULT')).toMatchObject({ state: 'UNKNOWN', reason: 'ISSUE_TYPE_MAPPINGS_NOT_STORED' }); }
  });
  it('HOSTILE: malformed items, duplicate ids, id-less items, non-arrays and oversize input make the dataset unusable (UNKNOWN), never a partial answer', () => {
    const bads: unknown[][] = [[e('w1', 'A'), null], [e('w1', 'A'), e('w1', 'B')], [{ n: 'no id' }], [{ i: 'bad id with spaces', n: 'x' }], [{ i: 'w1' }], [e('w1', 'A'), 7], [e('w1', 'A'), []]];
    for (const items of bads) expect(rule(evaluateConfigHealthRules({ current: all({ workflows: cap(items) }), comparison: null }), 'HR-DUP-WORKFLOW-NAME'), JSON.stringify(items)).toMatchObject({ state: 'UNKNOWN', unread: [{ reason: 'ITEMS_MALFORMED' }] });
    expect(rule(evaluateConfigHealthRules({ current: all({ workflows: { collectedAtUtc: null, state: 'COMPLETE', reason: null, items: 'x' as never } }), comparison: null }), 'HR-DUP-WORKFLOW-NAME').unread[0].reason).toBe('ITEMS_MALFORMED');
    const big = Array.from({ length: MAX_RULE_INPUT_ITEMS + 1 }, (_, i) => e(`w${i}`, `n${i}`));
    expect(rule(evaluateConfigHealthRules({ current: all({ workflows: cap(big) }), comparison: null }), 'HR-DUP-WORKFLOW-NAME')).toMatchObject({ state: 'UNKNOWN', unread: [{ reason: 'SIDE_TOO_LARGE' }] });
  });
  it('HOSTILE: person-like or control text in names stays text, is control-stripped and cut; item lists are capped with the exact total', () => {
    const many = Array.from({ length: 60 }, (_, i) => e(`w${String(i).padStart(2, '0')}`, 'Same'));
    const r = rule(evaluateConfigHealthRules({ current: all({ workflows: cap([...many, e('x', `A\u0000\u0007${'y'.repeat(300)}`)]) }), comparison: null }), 'HR-DUP-WORKFLOW-NAME');
    expect(r).toMatchObject({ total: 60, omitted: 60 - MAX_ITEMS }); expect(r.items.length).toBe(MAX_ITEMS);
    const long = rule(evaluateConfigHealthRules({ current: all({ workflows: cap([e('x', `A\u0000${'y'.repeat(300)}`), e('y', `A${'y'.repeat(300)}`)]) }), comparison: null }), 'HR-DUP-WORKFLOW-NAME');
    expect(long.items.every((i) => i.name.length <= 120 && !/\u0000/.test(i.name))).toBe(true);
  });
  it('drift rule: NOT_COMPARABLE without a comparison or when nothing was compared; a dataset that was not compared is named, never "no drift"; counts only from compared datasets', () => {
    expect(rule(evaluateConfigHealthRules({ current: all(), comparison: null }), 'HR-CONFIG-DRIFT-VOLUME')).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'COMPARISON_NOT_AVAILABLE', total: null });
    const c = (b: Capture | null, a: Capture | null, id: 'workflows' | 'screens' = 'workflows') => ({ [id]: { before: b, after: a } });
    const none = compareExtendedCaptures(c(null, cap([e('1', 'A')]) as Capture), ['workflows']);
    expect(rule(evaluateConfigHealthRules({ current: all(), comparison: none }), 'HR-CONFIG-DRIFT-VOLUME')).toMatchObject({ state: 'NOT_COMPARABLE', reason: 'NO_DATASET_COMPARED', total: null, unread: [{ dataset: 'workflows', reason: 'NO_PREVIOUS_CAPTURE' }] });
    const many = Array.from({ length: 25 }, (_, i) => e(`w${i}`, `n${i}`));
    const two = compareExtendedCaptures({ workflows: { before: cap([]) as Capture, after: cap(many) as Capture }, screens: { before: cap([e('1', 'A')]) as Capture, after: cap([e('1', 'A')], 'PARTIAL') as Capture } }, ['workflows', 'screens']);
    const d = rule(evaluateConfigHealthRules({ current: all(), comparison: two }), 'HR-CONFIG-DRIFT-VOLUME');
    expect(d).toMatchObject({ state: 'FINDING', total: 25, reason: 'PARTLY_COMPARED:1_DATASET(S)_NOT_COMPARED', unread: [{ dataset: 'screens', state: 'PARTIAL' }] });
    const quiet = compareExtendedCaptures(c(cap([e('1', 'A')]) as Capture, cap([e('1', 'A')]) as Capture), ['workflows']);
    expect(rule(evaluateConfigHealthRules({ current: all(), comparison: quiet }), 'HR-CONFIG-DRIFT-VOLUME')).toMatchObject({ state: 'NO_FINDING_IN_READ_DATA', total: 0 });
  });
});

describe('comparison freshness (pure)', () => {
  const NOW = Date.parse('2026-12-10T00:00:00.000Z');
  const cmp = (afterAt: string | null) => compareExtendedCaptures({ workflows: { before: cap([e('1', 'A')]) as Capture, after: { ...cap([e('1', 'A')]), collectedAtUtc: afterAt } as Capture } }, ['workflows']);
  it('FRESH within 7 days, STALE beyond it, UNKNOWN for an unreadable time or nothing compared; stale and unknown are stated per dataset and shown in the display', () => {
    expect(comparisonFreshness(cmp('2026-12-09T00:00:00.000Z'), NOW)).toMatchObject({ state: 'FRESH', stale: [], unknown: [] });
    const s = comparisonFreshness(cmp('2026-11-20T00:00:00.000Z'), NOW); expect(s).toMatchObject({ state: 'STALE', stale: [{ id: 'workflows', ageDays: 20 }] });
    expect(comparisonDisplay(cmp('2026-11-20T00:00:00.000Z'), s).sections.at(-1)!.rows[0]).toMatchObject({ state: 'ATTENTION' });
    for (const bad of [null, 'not a date']) expect(comparisonFreshness(cmp(bad), NOW)).toMatchObject({ state: 'UNKNOWN', unknown: ['workflows'] });
    expect(comparisonFreshness(compareExtendedCaptures({}, ['workflows']), NOW).state).toBe('UNKNOWN');
    expect(comparisonFreshness(cmp('2026-12-09T00:00:00.000Z'), Number.NaN).state).toBe('UNKNOWN');
  });
  it('a dataset that was not compared never makes the comparison look fresh or stale on its own', () => {
    const c = compareExtendedCaptures({ workflows: { before: cap([]) as Capture, after: cap([], 'NOT_PERMITTED', '2020-01-01T00:00:00.000Z') as Capture } }, ['workflows']);
    expect(comparisonFreshness(c, NOW)).toMatchObject({ state: 'UNKNOWN', stale: [], unknown: [] });
  });
});
