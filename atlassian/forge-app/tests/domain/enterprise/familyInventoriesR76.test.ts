/** C6.8: ONE test enumerates every storage family from storageKeys and fails if any is missing from any inventory. Whoever adds a family adds its rows (the Records are total, so a missing row also fails tsc). */
import { describe, it, expect } from 'vitest';
import { KEY_FAMILIES, DELETION_COVERAGE, GOVERNANCE_ENTITY_PREFIXES, ttlOrNull, type KeyFamilyId } from '../../../src/domain/enterprise/storageKeys';
import { STORAGE_REGISTRY } from '../../../src/domain/enterprise/deletionCoverage';
import { PLANNER_COVERAGE } from '../../../src/domain/enterprise/runKeys';
import { RETENTION_CLASS_OF_FAMILY, RETENTION_POLICY } from '../../../src/domain/enterprise/retention';
import { ERASURE_INVENTORY, EXPORT_INVENTORY, OPERATING_COST_INVENTORY } from '../../../src/domain/enterprise/familyInventories';

const ids = Object.keys(KEY_FAMILIES) as KeyFamilyId[];
describe('every storage family is in every inventory', () => {
  it.each(ids)('%s', (id) => {
    expect(STORAGE_REGISTRY.some((r) => r.id === `FAMILY:${id}` && r.disposition === 'DELETED_BY_COMPLETE_DELETION'), 'delete-all registry').toBe(true);
    expect(DELETION_COVERAGE.some((r) => r.familyId === id && r.coveredByPurePlanner), 'per-installation planner row').toBe(true);
    expect(PLANNER_COVERAGE[id], 'planner scope').toBeDefined();
    const cls = RETENTION_CLASS_OF_FAMILY[id]; expect(cls, 'retention class').toBeDefined(); expect(RETENTION_POLICY[cls].keyFamilies, 'retention class lists the family').toContain(id);
    expect(ttlOrNull(id) === null ? KEY_FAMILIES[id].ttlClass : ttlOrNull(id), 'explicit TTL or declared no-expiry').toBeTruthy();
    expect(ERASURE_INVENTORY[id], 'identity-erasure inventory').toBeDefined(); expect(EXPORT_INVENTORY[id], 'export inventory').toBeDefined(); expect(OPERATING_COST_INVENTORY[id], 'operating-cost inventory').toBeDefined();
  });
  it('the inventories name no unknown family', () => { for (const inv of [ERASURE_INVENTORY, EXPORT_INVENTORY, OPERATING_COST_INVENTORY]) expect(Object.keys(inv).sort()).toEqual([...ids].sort()); });
  it('a family with no retention class listing it is impossible (the retention classes list exactly the families that map to them)', () => {
    for (const [cls, pol] of Object.entries(RETENTION_POLICY)) for (const f of pol.keyFamilies) expect(RETENTION_CLASS_OF_FAMILY[f], `${cls}:${f}`).toBe(cls);
  });
  it('the audit family is entity-routed (ftgov) and erasure/export/cost rows are the audit ones', () => {
    expect(GOVERNANCE_ENTITY_PREFIXES).toContain(KEY_FAMILIES.AUDIT_EVENT.prefix); expect(ERASURE_INVENTORY.AUDIT_EVENT).toBe('ATTRIBUTION_TOMBSTONED'); expect(EXPORT_INVENTORY.AUDIT_EVENT).toBe('EXPORTED');
  });
});
