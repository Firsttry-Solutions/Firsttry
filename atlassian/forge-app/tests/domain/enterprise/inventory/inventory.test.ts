// @vitest-environment jsdom
/** R68 objective 4000 slices 2-5: pure inventory rules (normalisation, candidates, budget, diff) and the render-only review panel. Hostile inputs included. */
import { describe, it, expect } from 'vitest';
import { normaliseField, normaliseTrashed, fieldCandidates, buildInventoryPayload, diffInventory, validateInventoryPayload, SNAPSHOT_PAYLOAD_BUDGET_BYTES } from '../../../../src/domain/enterprise/inventory/inventory';
import { accessDisplay, hygieneDisplay } from '../../../../src/domain/enterprise/inventory/display';
import { renderReview } from '../../../../src/gadget-ui/src/components/ReviewPanel';
import { canonicalJson, byteLength } from '../../../../src/domain/enterprise/canonical';

const f = (id: string, over: Record<string, unknown> = {}) => normaliseField({ id, name: id, schema: { type: 'string', custom: 'c' }, screensCount: 1, ...over })!;
describe('normalisation', () => {
  it('rejects hostile ids and shapes, never invents a value, bounds strings', () => {
    for (const bad of [null, 1, 'x', {}, { id: '' }, { id: 'a b' }, { id: '../x' }, { id: 'x'.repeat(101) }, { id: ['a'] }]) expect(normaliseField(bad)).toBeNull();
    const n = normaliseField({ id: 'customfield_1', name: 'n'.repeat(500), screensCount: -1, contextsCount: 1.5, lastUsed: { type: 'TRACKED', value: 'not a date' } })!;
    expect(n.n.length).toBe(120); expect(n).toMatchObject({ s: null, x: null, u: 'TRACKED', d: null, c: true });
    expect(normaliseTrashed({ id: 'customfield_9', name: 'x', trashedDate: 'garbage' })).toEqual({ i: 'customfield_9', n: 'x', d: null }); expect(normaliseTrashed({ name: 'x' })).toBeNull();
  });
});
describe('candidates', () => {
  const now = Date.parse('2026-12-07T00:00:00Z');
  it('only custom unlocked fields observed on no screen without recent tracked use; unknown screen counts are never candidates; same name and type only', () => {
    const c = fieldCandidates([f('customfield_1', { screensCount: 0 }), f('customfield_2', { screensCount: 0, isLocked: true }), f('customfield_3', { screensCount: null }), f('customfield_4', { screensCount: 0, lastUsed: { type: 'TRACKED', value: '2026-12-01T00:00:00Z' } }),
      f('customfield_5', { name: 'Same', schema: { type: 'string', custom: 'c' } }), f('customfield_6', { name: ' same!', schema: { type: 'string', custom: 'c' } }), f('customfield_7', { name: 'same', schema: { type: 'number', custom: 'c' } }), f('summary', { schema: { type: 'string' }, screensCount: 0 })], now);
    expect(c.noScreenCandidates.map((x) => x.id)).toEqual(['customfield_1']); expect(c.usageUnknown).toBe(1);
    expect(c.duplicateNameCandidates).toEqual([{ name: 'Same', fieldIds: ['customfield_5', 'customfield_6'], label: 'OBSERVED_SAME_NAME_AND_TYPE' }]);
  });
});
describe('payload budget and diff', () => {
  const base = { seq: 1, runId: null, runContentHash: null, accounts: null, groupNames: null, trashed: null };
  it('cuts only to the budget and says so; the payload validates; unknown sections stay UNKNOWN', () => {
    const entries = Array.from({ length: 3000 }, (_, k) => f(`customfield_${100000 + k}`, { name: `Field number ${k}` }));
    const p = buildInventoryPayload({ ...base, fields: { entries, complete: true, reason: null, unreadable: 0 } });
    expect(byteLength(canonicalJson(p))).toBeLessThanOrEqual(SNAPSHOT_PAYLOAD_BUDGET_BYTES); expect(p.fields).toMatchObject({ state: 'PARTIAL', reason: 'RECORD_BUDGET', readCount: 3000 }); expect(p.fields.storedCount).toBeLessThan(3000);
    expect(validateInventoryPayload(p)).toBe(true); expect(p.accounts.state).toBe('UNKNOWN'); expect(p.trashedFields.state).toBe('UNKNOWN'); expect(validateInventoryPayload({ ...p, schema: 'x' })).toBe(false); expect(validateInventoryPayload(null)).toBe(false);
  });
  it('unreadable entries make the section PARTIAL; a diff of a PARTIAL or UNKNOWN side is NOT_COMPARABLE and never an empty list', () => {
    const ok = buildInventoryPayload({ ...base, accounts: { state: 'COMPLETE', total: 3, active: 2, inactive: 1, byType: {} }, fields: { entries: [f('customfield_1')], complete: true, reason: null, unreadable: 0 }, trashed: { entries: [], complete: true, reason: null } });
    const part = buildInventoryPayload({ ...base, seq: 2, fields: { entries: [f('customfield_1')], complete: true, reason: null, unreadable: 2 }, trashed: null });
    expect(part.fields.state).toBe('PARTIAL');
    const d = diffInventory(ok, part);
    expect(d.fields).toEqual({ status: 'NOT_COMPARABLE', reason: 'FIELDS_NOT_COMPLETE_ON_TO_SIDE' }); expect(d.trashedFields.status).toBe('NOT_COMPARABLE'); expect(d.accounts.status).toBe('NOT_COMPARABLE');
    expect(diffInventory(ok, ok).diffHash).toBe(diffInventory(ok, ok).diffHash);
  });
});
describe('review panel (render only)', () => {
  it('renders sections as lists with a state word and symbol, shows UNKNOWN and NOT_AVAILABLE plainly, treats data as text, and renders nothing for a malformed display', () => {
    const d = hygieneDisplay({ status: 'OK', accounts: { total: 3, active: 2, inactive: 1, state: 'COMPLETE', byType: { atlassian: 3 }, statement: 'S' }, groups: { observedInGrants: 2, statement: 'G' } });
    const n = renderReview({ ...d, title: '<img src=x onerror=alert(1)>' })!; document.body.appendChild(n);
    expect(n.querySelector('img')).toBeNull(); expect(n.getAttribute('aria-labelledby')).toBe('ft-rv-hygiene-title'); expect(n.querySelectorAll('h4').length).toBe(2);
    for (const li of n.querySelectorAll('li')) expect(li.querySelector('strong')!.textContent).toMatch(/^(✓ Observed|! Check|\? Unknown|– Not available): /);
    expect(n.textContent).toContain('Unknown: Last activity');
    expect(renderReview(accessDisplay({ status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN', limitations: ['x'] }))!.textContent).toContain('Not available: No deep evidence');
    for (const bad of [null, {}, { id: 'A', title: 't', statement: '', sections: [{ heading: 'h', rows: [] }] }, { id: 'a', title: 't', statement: '', sections: [] }, { id: 'a', title: 't', statement: '', sections: [{ heading: 'h', rows: [{ state: 'GREEN', label: 'l', detail: 'd' }] }] }]) expect(renderReview(bad)).toBeNull();
  });
});
