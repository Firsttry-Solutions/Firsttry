/** R77: every legacy plain-KVS family is in the storage registry, the delete-all coverage table and every inventory (erasure, retention, export, recovery, cost); the inventories are total; classification and erasure rows agree. */
import { describe, it, expect } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { LEGACY_FAMILIES, LEGACY_FAMILY_IDS, LEGACY_ERASURE_INVENTORY, LEGACY_RETENTION_INVENTORY, LEGACY_EXPORT_INVENTORY, LEGACY_RECOVERY_INVENTORY, LEGACY_COST_INVENTORY, LEGACY_PREFIXES, LEGACY_EXACT_KEYS, UNWRITABLE_KEY_SPACES, tenantPrefixes, legacyFamilyOfKey } from '../../../src/domain/enterprise/legacyStorageFamilies';
import { STORAGE_REGISTRY, unregisteredKeys, registryRowsOfKey } from '../../../src/domain/enterprise/deletionCoverage';
import { DELETION_COVERAGE } from '../../../src/domain/enterprise/storageKeys';
import { POINTER_KEYS } from '../../../src/resolvers/ft_deleteSnapshots_v1';
import { RECEIPT_SCOPE_NOTES } from '../../../src/infra/enterprise/deletionVerification';

const SRC = join(__dirname, '../../../src');
describe('legacy storage families are in every registry and inventory', () => {
  it.each([...LEGACY_FAMILY_IDS])('%s', (id) => {
    const f = LEGACY_FAMILIES.find((x) => x.id === id)!;
    expect(f, 'row').toBeDefined(); expect(f.patterns.length).toBeGreaterThan(0);
    for (const p of f.patterns) expect(STORAGE_REGISTRY.some((r) => r.pattern === p.value && r.disposition === 'DELETED_BY_COMPLETE_DELETION' && (p.kind === 'TENANT_PREFIX') === (r.tenantFirst === true)), `storage registry: ${p.value}`).toBe(true);
    for (const p of f.patterns.filter((x) => x.kind !== 'TENANT_PREFIX')) expect(DELETION_COVERAGE.some((r) => r.pattern === p.value && r.match === (p.kind === 'EXACT' ? 'EXACT' : 'PREFIX') && r.wiredInDeletionTool), `delete-all coverage table: ${p.value}`).toBe(true);
    expect(LEGACY_ERASURE_INVENTORY[id], 'identity-erasure inventory').toBeDefined(); expect(LEGACY_RETENTION_INVENTORY[id], 'retention inventory').toBeDefined(); expect(LEGACY_EXPORT_INVENTORY[id], 'export inventory').toBeDefined();
    expect(LEGACY_RECOVERY_INVENTORY[id], 'recovery inventory').toBeDefined(); expect(LEGACY_COST_INVENTORY[id].cellWritesPerMutation, 'cost inventory').toBeGreaterThan(0);
    expect(existsSync(join(SRC, f.writer.split(' ')[0].replace(/,$/, ''))), `writer file ${f.writer.split(' ')[0]}`).toBe(true);
    expect(f.deletion).toBe('DELETED_BY_COMPLETE_DELETION');
  });
  it('the inventories name no unknown family and the family list has no duplicates', () => {
    for (const inv of [LEGACY_ERASURE_INVENTORY, LEGACY_RETENTION_INVENTORY, LEGACY_EXPORT_INVENTORY, LEGACY_RECOVERY_INVENTORY, LEGACY_COST_INVENTORY]) expect(Object.keys(inv).sort()).toEqual([...LEGACY_FAMILY_IDS].sort());
    expect(new Set(LEGACY_FAMILY_IDS).size).toBe(LEGACY_FAMILY_IDS.length);
  });
  it('personal-data classification and the erasure inventory agree: any family that may hold personal data is NOT_REACHED by per-person erasure and says so (delete-all only)', () => {
    for (const f of LEGACY_FAMILIES) expect(LEGACY_ERASURE_INVENTORY[f.id] === 'NO_PERSON_DATA_BY_DESIGN', f.id).toBe(f.personalData === 'NONE_BY_CONSTRUCTION');
  });
  it('no pattern is claimed by two families, every fixed pattern is a delete-all pointer key or listing prefix, and none is a prefix of a protected governance key', () => {
    const seen = new Map<string, string>(); for (const f of LEGACY_FAMILIES) for (const p of f.patterns) { expect(seen.has(p.value), p.value).toBe(false); seen.set(p.value, f.id); }
    for (const k of LEGACY_EXACT_KEYS) expect((POINTER_KEYS as readonly string[]).includes(k), `pointer key ${k}`).toBe(true);
    for (const p of [...LEGACY_PREFIXES, ...LEGACY_EXACT_KEYS]) expect(p.startsWith('ft:gov:v1:') || p.startsWith('ft:delete:'), p).toBe(false);
  });
  it('an unwritable key space is documented and is NOT a delete-all prefix (listing an invalid key prefix could fail the whole enumeration)', () => {
    for (const u of UNWRITABLE_KEY_SPACES) { expect(LEGACY_PREFIXES).not.toContain(u.prefix); expect(registryRowsOfKey(`${u.prefix}x`), u.prefix).toEqual([]); expect(/[^a-zA-Z0-9:._\s#-]/.test(u.prefix), 'its key contains a character outside the Forge key pattern').toBe(true); }
  });
  it('the disclosed limit is in every deletion receipt', () => { expect(RECEIPT_SCOPE_NOTES.join(' ')).toMatch(/Tenant-first phase 6 keys are discovered only under this installation/); });
});

describe('tenant-first keys', () => {
  it('prefixes are built only for tokens that are valid key segments; classification matches `<tenant>:phase6_…` and nothing else', () => {
    expect(tenantPrefixes(['cloud-1', 'cloud-1', null, undefined, 'ari:cloud:jira::site/abc', 'cloudId:abc', ' ', 'x'.repeat(81)])).toEqual(['cloud-1:phase6_']);
    expect(legacyFamilyOfKey('cloud-1:phase6_snapshot:s1')).toBe('PHASE6_SNAPSHOTS'); expect(legacyFamilyOfKey('cloud-1:phase7_snapshot:s1')).toBeNull(); expect(legacyFamilyOfKey('a:b:phase6_x')).toBeNull();
    expect(unregisteredKeys(['cloud-1:phase6_snapshot:s1', 'cloud-1:phase7_x', 'ari:cloud:jira::site/abc:phase6_x'])).toEqual(['ari:cloud:jira::site/abc:phase6_x', 'cloud-1:phase7_x']);
  });
  it('the exact and prefix legacy patterns classify, near misses do not', () => {
    expect(unregisteredKeys(['ft:ledger:v1', 'ft:ledger:v1:s:head', 'FT_BASELINE_V1', 'FT_ATTESTATION_LEDGER_V1', 'statusSnapshot:t', 'audit_snapshot:index:c'])).toEqual([]);
    expect(unregisteredKeys(['ft:ledger:v2', 'FT_BASELINE_V10', 'statusSnapshots:t'])).toEqual(['FT_BASELINE_V10', 'ft:ledger:v2', 'statusSnapshots:t']);
  });
});
