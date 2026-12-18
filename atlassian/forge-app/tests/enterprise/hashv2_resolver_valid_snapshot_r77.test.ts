/**
 * R77-CONV-10 (relation: CONV-02 / R77 HASHV2): the dashboard resolver (ft_getDashboardState_v1) must tag the integrity value it emits for a
 * VALID stored snapshot with hashVersion hv:2. The value is computed by the v2 recursive canonicalisation; an untagged value is read by
 * verifySnapshotIntegrity as the legacy version (hv:1-legacy), so the lineage's own hv:2 hashes would fail verification as a downgrade.
 * Drives the REAL resolver with two stored snapshots that differ ONLY in a nested data field.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const store = new Map<string, unknown>();
vi.mock('@forge/kvs', async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, kvs: { ...actual.kvs,
    get: async (k: string) => { for (const [s, v] of store) if (k === s || k.endsWith(s)) return { value: v }; return undefined; },
    set: async (k: string, v: unknown) => { store.set(k, v); },
    delete: async (k: string) => { store.delete(k); } } };
});
vi.mock('../../src/infra/list_by_prefix', () => ({ listByPrefix: async () => [] }));

import { ft_getDashboardState_v1 } from '../../src/gadget-resolver';
import { verifySnapshotIntegrity } from '../../src/shared/snapshotIntegrity';

const snap = (n: number) => ({
  snapshotId: 'conv10-0001', createdAtUtc: '2026-12-01T00:00:00.000Z', schemaVersion: 'L0',
  data: { permissionSchemes: [{ name: 'x', grants: n, holders: { group: 'jira-admins', level: n } }] },
});
const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' };

function integrities(res: any): any[] {
  const found: any[] = [];
  const walk = (o: any): void => { if (o && typeof o === 'object') { if (o.integrity && typeof o.integrity === 'object' && 'value' in o.integrity) found.push(o.integrity); Object.values(o).forEach(walk); } };
  walk(res);
  return found;
}
async function emit(n: number) {
  store.clear(); store.set('ft:snapshot:last:v1', snap(n));
  const res: any = await ft_getDashboardState_v1({ payload: {}, context: CTX });
  return { res, found: integrities(res) };
}

describe('valid-snapshot site of the dashboard resolver emits a versioned integrity value', () => {
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'error').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

  it('the real resolver emits an integrity object for the stored snapshot', async () => {
    const { res, found } = await emit(1);
    expect(found.length, JSON.stringify(res).slice(0, 300)).toBeGreaterThan(0);
  });
  it('nested-field-differing snapshots give different values, every emitted integrity carries hashVersion hv:2', async () => {
    const a = await emit(1); const b = await emit(999);
    expect(a.found[0].value).toMatch(/^[0-9a-f]{64}$/);
    expect(b.found[0].value).not.toBe(a.found[0].value);
    for (const i of [...a.found, ...b.found]) expect(i.hashVersion).toBe('hv:2');
  });
  it('the emitted integrity verifies against the stored snapshot (no downgrade) and fails for an altered nested field', async () => {
    const a = await emit(1);
    expect(verifySnapshotIntegrity(snap(1), a.found[0])).toMatchObject({ ok: true, version: 'hv:2' });
    expect(verifySnapshotIntegrity(snap(999), a.found[0]).ok).toBe(false);
  });
});
