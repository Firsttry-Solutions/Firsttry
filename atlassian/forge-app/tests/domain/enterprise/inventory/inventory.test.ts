// @vitest-environment jsdom
/** R68 objective 4000 slices 2-5: pure inventory rules (normalisation, candidates, budget, diff) and the render-only review panel. Hostile inputs included. */
import { describe, it, expect } from 'vitest';
import { normaliseField, normaliseTrashed, fieldCandidates, buildInventoryPayload, diffInventory, validateInventoryPayload } from '../../../../src/domain/enterprise/inventory/inventory';
import { accessDisplay, hygieneDisplay } from '../../../../src/domain/enterprise/inventory/display';
import { renderReview } from '../../../../src/gadget-ui/src/components/ReviewPanel';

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
describe('payload and diff', () => {
  const base = { seq: 1, runId: null, runContentHash: null, accounts: null, groupNames: null, trashed: null };
  const loaded = (payload: any, fields: any, trashed: any = []): any => ({ payload, fields, trashed, listsState: 'LOADED' });
  it('builds a payload that references its lists; unknown sections stay UNKNOWN; it validates', () => {
    const p = buildInventoryPayload({ ...base, fields: { complete: true, reason: null, unreadable: 0, readCount: 3, dataset: null } });
    expect(validateInventoryPayload(p)).toBe(true); expect(p.accounts.state).toBe('UNKNOWN'); expect(p.trashedFields.state).toBe('UNKNOWN'); expect(p.fields.state).toBe('COMPLETE');
    expect(validateInventoryPayload({ ...p, schema: 'x' })).toBe(false); expect(validateInventoryPayload(null)).toBe(false);
    expect(buildInventoryPayload({ ...base, fields: { complete: true, reason: null, unreadable: 2, readCount: 3, dataset: null } }).fields).toMatchObject({ state: 'PARTIAL', reason: 'UNREADABLE_ENTRIES' });
  });
  it('a diff of a PARTIAL, UNKNOWN or expired side is NOT_COMPARABLE and never an empty change list', () => {
    const ok = buildInventoryPayload({ ...base, accounts: { state: 'COMPLETE', total: 3, active: 2, inactive: 1, byType: {} }, fields: { complete: true, reason: null, unreadable: 0, readCount: 1, dataset: null }, trashed: { complete: true, reason: null, readCount: 0, dataset: null } });
    const part = buildInventoryPayload({ ...base, seq: 2, fields: { complete: true, reason: null, unreadable: 2, readCount: 1, dataset: null }, trashed: null });
    const d = diffInventory(loaded(ok, [f('customfield_1')]), loaded(part, [f('customfield_1')]));
    expect(d.fields).toEqual({ status: 'NOT_COMPARABLE', reason: 'FIELDS_NOT_COMPLETE_ON_TO_SIDE' }); expect(d.trashedFields.status).toBe('NOT_COMPARABLE'); expect(d.accounts.status).toBe('NOT_COMPARABLE');
    expect(diffInventory(loaded(ok, null), loaded(ok, [])).fields).toEqual({ status: 'NOT_COMPARABLE', reason: 'FIELDS_NOT_COMPLETE_ON_FROM_SIDE' });
    expect(diffInventory(loaded(ok, [f('customfield_1')]), loaded(ok, [f('customfield_1')])).diffHash).toBe(diffInventory(loaded(ok, [f('customfield_1')]), loaded(ok, [f('customfield_1')])).diffHash);
  });
});
describe('review panel (render only)', () => {
  it('renders sections as lists with a state word and symbol, shows UNKNOWN and NOT_AVAILABLE plainly, treats data as text, and renders nothing for a malformed display', () => {
    const d = hygieneDisplay({ status: 'OK', accounts: { total: 3, active: 2, inactive: 1, state: 'COMPLETE', byType: { atlassian: 3 }, statement: 'S' }, groups: { observedInGrants: 2, statement: 'G' } });
    const n = renderReview({ ...d, title: '<img src=x onerror=alert(1)>' })!; document.body.appendChild(n);
    expect(n.querySelector('img')).toBeNull(); expect(n.getAttribute('aria-labelledby')).toBe('ft-rv-hygiene-title'); expect(n.querySelectorAll('h4').length).toBe(3);   // accounts, data availability, groups
    for (const li of n.querySelectorAll('li')) expect(li.querySelector('strong')!.textContent).toMatch(/^(✓ Available|! Unverified|\? Unverified|– Not collected): /);
    expect(n.textContent).toContain('Unverified: Last activity');
    expect(renderReview(accessDisplay({ status: 'NOT_AVAILABLE', reason: 'NO_COMMITTED_RUN', limitations: ['x'] }))!.textContent).toContain('Not collected: No deep evidence');
    for (const bad of [null, {}, { id: 'A', title: 't', statement: '', sections: [{ heading: 'h', rows: [] }] }, { id: 'a', title: 't', statement: '', sections: [] }, { id: 'a', title: 't', statement: '', sections: [{ heading: 'h', rows: [{ state: 'GREEN', label: 'l', detail: 'd' }] }] }]) expect(renderReview(bad)).toBeNull();
  });
});
