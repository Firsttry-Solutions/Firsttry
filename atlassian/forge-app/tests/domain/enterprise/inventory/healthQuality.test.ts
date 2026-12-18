/** Quality of the health queue and the licence candidates (R68): every item says whether it is OBSERVED or UNKNOWN and what to do next; missing or partial data is stated, never turned into a count that looks complete; financial views carry only verified counts and no saving, price or "unused" claim. */
import { describe, it, expect } from 'vitest';
import { healthQueue, type HealthInput } from '../../../../src/domain/enterprise/inventory/health';
import { licenceCandidates } from '../../../../src/domain/enterprise/inventory/changePlan';
import { licenceDisplay } from '../../../../src/domain/enterprise/inventory/display';

const NOW = Date.UTC(2026, 11, 7);
const base: HealthInput = { nowMs: NOW, run: { collectedAtMs: NOW - 86_400_000, datasetStates: { accounts: 'COMPLETE', projects: 'COMPLETE' } }, findingsBySeverity: { HIGH: 1, MEDIUM: 2, LOW: 3 }, projectsNotEvaluated: 0, sharedSchemes: [{ name: 'S', projectCount: 12 }], accounts: { total: 100, inactive: 7, state: 'COMPLETE' }, inventory: { duplicates: 2, noScreen: 3, fieldsState: 'COMPLETE', seq: 4, groupsNotInGrants: 5, duplicateIssueTypes: 1 } };
const inputs: HealthInput[] = [base, { ...base, run: null, findingsBySeverity: null, sharedSchemes: [], accounts: null, inventory: null },
  { ...base, run: { collectedAtMs: NOW - 20 * 86_400_000, datasetStates: { accounts: 'PARTIAL', projects: 'UNKNOWN' } }, projectsNotEvaluated: 3, accounts: { total: 50, inactive: 4, state: 'PARTIAL' }, inventory: { ...base.inventory!, fieldsState: 'PARTIAL' } }];

describe('health queue quality', () => {
  it('every item has a basis, a title, a reason and a concrete next step; items are ordered by priority; no saving, price or "unused" claim', () => {
    for (const i of inputs) {
      const q = healthQueue(i); expect(q.length).toBeGreaterThan(0);
      for (const x of q) { expect(['OBSERVED', 'UNKNOWN']).toContain(x.basis); expect(x.title.length).toBeGreaterThan(8); expect(x.why.length).toBeGreaterThan(8); expect(x.nextStep.length, x.title).toBeGreaterThan(10); expect(`${x.title} ${x.why} ${x.nextStep}`).not.toMatch(/\$|\bsav(e|ing)s? of\b|\bunused\b(?! [a-z]* is UNKNOWN)/i); }
      const pr = q.map((x) => x.priority); expect([...pr].sort()).toEqual(pr);
    }
  });
  it('no collection means UNKNOWN items that say what to run; nothing is shown as zero', () => {
    const q = healthQueue(inputs[1]); expect(q.every((x) => x.basis === 'UNKNOWN')).toBe(true); expect(q.map((x) => x.title).join(' ')).toMatch(/No committed collection/);
  });
  it('a partial account list is called partial in the queue and in the licence view, and a complete one is not', () => {
    expect(healthQueue(inputs[2]).map((x) => x.title).join(' ')).toMatch(/partial list/); expect(healthQueue(base).map((x) => x.title).join(' ')).not.toMatch(/partial list/);
    const part = licenceCandidates({ total: 50, active: 46, inactive: 4, byType: { atlassian: 50 }, state: 'PARTIAL' }), full = licenceCandidates({ total: 100, active: 93, inactive: 7, byType: { atlassian: 100 }, state: 'COMPLETE' });
    expect(part.unknown.map((u) => u.label)).toContain('Account list coverage'); expect(full.unknown.map((u) => u.label)).not.toContain('Account list coverage');
  });
  it('the licence view holds counts only: savings UNKNOWN, no price, no list of people, no activity claim', () => {
    const v = licenceCandidates({ total: 100, active: 93, inactive: 7, byType: { atlassian: 90, customer: 10 }, state: 'COMPLETE' }); const text = JSON.stringify(licenceDisplay(v)) + JSON.stringify(v);
    expect(v.estimatedSavings).toBe('UNKNOWN'); expect(text).not.toMatch(/\$|€|£|USD|per seat|accountId|@/); expect(JSON.stringify(licenceDisplay(v))).toMatch(/Not a finding and not proof of non-use/);
  });
});
