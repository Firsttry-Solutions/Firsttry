import { describe, it, expect } from 'vitest';
import { assessInventory, impactOf, monitorRecurrence, readBackHash, MAX_INVENTORY_FIELDS } from '../../../../src/domain/enterprise/opintel/journey';
import type { FieldInventoryEntry } from '../../../../src/domain/enterprise/writes/bulkCleanup';

const e = (n: number, name: string, used = false, over: Partial<FieldInventoryEntry> = {}): FieldInventoryEntry => ({ fieldId: `customfield_${n}`, name, fieldType: 'text', state: 'ACTIVE', associations: used ? { contextIds: ['1'], projectIds: ['2'], screenIds: ['3'] } : { contextIds: [], projectIds: [], screenIds: [] }, ...over });
describe('journey domain glue', () => {
  it('assessInventory: candidates carry an explanation; limitations always listed; deterministic hash; identification only', () => {
    const a = assessInventory([e(1, 'Budget'), e(2, 'Team', true)], false), b = assessInventory([e(2, 'Team', true), e(1, 'Budget')], false);
    expect(a.candidates).toHaveLength(1); expect(a.candidates[0].explanation).toMatch(/No context/); expect(a.coverageLimitations.length).toBeGreaterThan(2); expect(a.inventoryHash).toBe(b.inventoryHash); expect(a.identification).toBe('IDENTIFICATION_ONLY_NOT_REMEDIATION');
  });
  it('negative controls: truncated inventory yields no candidate; unknown usage and person-data names are excluded with a reason', () => {
    expect(assessInventory([e(1, 'Budget')], true).candidates).toEqual([]); expect(MAX_INVENTORY_FIELDS).toBeLessThanOrEqual(200);
    const f = assessInventory([e(1, 'Budget', false, { associations: { contextIds: null, projectIds: [], screenIds: [] } }), e(2, 'Owner jane.doe@example.com')], false);
    expect(f.candidates).toEqual([]); expect(f.excludedByReason).toMatchObject({ ASSOCIATIONS_UNKNOWN: 1, PERSON_DATA_IN_NAME: 1 }); expect(f.coverageLimitations.join(' ')).toMatch(/could not be read/);
  });
  it('impactOf never says safe: unknown usage is INSUFFICIENT_DATA, observed usage is a dependency', () => {
    expect(impactOf('customfield_1', { contextIds: [], projectIds: [], screenIds: [] }, 0).verdict).toBe('NO_OBSERVED_DEPENDENCY'); expect(impactOf('customfield_1', { contextIds: [], projectIds: [], screenIds: [] }).verdict).toBe('INSUFFICIENT_DATA'); expect(impactOf('customfield_1', { contextIds: [], projectIds: [], screenIds: [] }, 2).verdict).toBe('OBSERVED_DEPENDENCY'); expect(impactOf('customfield_1', { contextIds: null, projectIds: [], screenIds: [] }).verdict).toBe('INSUFFICIENT_DATA');
    expect(impactOf('customfield_1', { contextIds: [], projectIds: ['1'], screenIds: [] }, 0).verdict).toBe('OBSERVED_DEPENDENCY'); expect(impactOf('customfield_1', { contextIds: [], projectIds: [], screenIds: [] }, 0).statement).toMatch(/NOT proof/);
  });
  it('monitorRecurrence: ACTIVE regresses; look-alike candidates are flagged; read-back hash is stable and state-sensitive', () => {
    const f = assessInventory([e(9, 'Budget')], false);
    expect(monitorRecurrence('customfield_1', { name: 'Budget', fieldType: 'text' }, 'TRASHED', f)).toMatchObject({ status: 'HOLDS_BUT_NEW_LOOKALIKE_CANDIDATES', conditionStillHolds: true });
    expect(monitorRecurrence('customfield_1', { name: 'Budget', fieldType: 'text' }, 'ACTIVE', f)).toMatchObject({ status: 'REGRESSED_FIELD_ACTIVE_AGAIN', conditionStillHolds: false });
    expect(monitorRecurrence('customfield_1', { name: 'Other', fieldType: 'text' }, 'ABSENT', f).status).toBe('HOLDS'); expect(readBackHash('a', 'TRASHED', 'n')).toBe(readBackHash('a', 'TRASHED', 'n')); expect(readBackHash('a', 'TRASHED', 'n')).not.toBe(readBackHash('a', 'ACTIVE', 'n'));
  });
});
