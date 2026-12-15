/**
 * CONV-02 (main restoration): the dashboard resolver's snapshot integrity value must cover NESTED snapshot data.
 *
 * Root cause: `JSON.stringify(canonicalInput, Object.keys(canonicalInput).sort())` passes an ARRAY replacer, which is a property
 * allow-list applied at EVERY depth: nested properties whose names are not also top-level keys (snapshotId, createdAtUtc,
 * schemaVersion, data) are dropped, so they can change without the hash changing.
 *
 * This test drives the real resolver (ft_getDashboardState_v1) with two stored snapshots that differ ONLY in a nested data field.
 * Before the fix the two emitted integrity values are equal (hash does not cover the field). After the fix they differ, the value is
 * tagged hv:2, and legacy (untagged, hv:1) values still verify under the legacy version (historical evidence compatibility).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHash } from 'crypto';

const mockStorage = new Map<string, any>();
vi.mock('@forge/api', () => ({
  storage: {
    get: async (key: string) => (mockStorage.has(key) ? mockStorage.get(key) : null),
    set: async (key: string, value: any) => { mockStorage.set(key, value); },
    delete: async (key: string) => { mockStorage.delete(key); },
    query: () => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) }),
  },
  default: { asUser: () => ({ requestJira: async () => ({ ok: false, status: 503, json: async () => ({}) }) }) },
  route: (s: TemplateStringsArray) => s.join(''),
}));

import { ft_getDashboardState_v1 } from '../../src/gadget-resolver';
import { verifySnapshotIntegrity } from '../../src/shared/snapshotIntegrity';
import { legacyCanonicalJsonV1, LEGACY_HASH_LABEL } from '../../src/shared/canonicalV2';

const snap = (n: number) => ({
  snapshotId: 'conv02-0001',
  createdAtUtc: '2026-01-01T00:00:00Z',
  schemaVersion: 'L0',
  data: { permissionSchemes: [{ name: 'x', grants: n, holders: { group: 'jira-admins', level: n } }] },
});

function integrityOf(res: any): { value?: string; hashVersion?: string } | undefined {
  const text = JSON.stringify(res);
  expect(text).toContain('"integrity"');
  const found: any[] = [];
  const walk = (o: any): void => { if (o && typeof o === 'object') { if (o.integrity && typeof o.integrity === 'object' && 'value' in o.integrity) found.push(o.integrity); Object.values(o).forEach(walk); } };
  walk(res);
  return found[0];
}

async function emit(n: number) {
  mockStorage.clear();
  mockStorage.set('ft:snapshot:last:v1', snap(n));
  return integrityOf(await ft_getDashboardState_v1({ payload: {}, context: { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1', requestId: 'r' } }));
}

describe('CONV-02 resolver integrity value covers nested snapshot data', () => {
  beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'error').mockImplementation(() => undefined); });

  it('changing ONLY a nested data field changes the emitted integrity value', async () => {
    const a = await emit(1);
    const b = await emit(999);
    expect(a?.value).toMatch(/^[0-9a-f]{64}$/);
    expect(b?.value).toMatch(/^[0-9a-f]{64}$/);
    expect(b?.value).not.toBe(a?.value);
  });

  it('the emitted value carries hashVersion hv:2 and is not the legacy (nested-blind) value', async () => {
    const a = await emit(1);
    const s = snap(1);
    const legacy = createHash('sha256').update(JSON.stringify({ snapshotId: s.snapshotId, createdAtUtc: s.createdAtUtc, schemaVersion: s.schemaVersion, data: s.data }, ['createdAtUtc', 'data', 'schemaVersion', 'snapshotId']), 'utf8').digest('hex');
    expect(a?.hashVersion).toBe('hv:2');
    expect(a?.value).not.toBe(legacy);
  });

  it('the emitted hv:2 value verifies against the stored snapshot and fails when a nested field is altered', async () => {
    const a = await emit(1);
    expect(verifySnapshotIntegrity(snap(1), a)).toMatchObject({ ok: true, version: 'hv:2' });
    expect(verifySnapshotIntegrity(snap(999), a).ok).toBe(false);
  });

  it('historical evidence: a legacy value (untagged, computed by the original replacer-list expression) still verifies under the legacy version, labelled', () => {
    const s = snap(1);
    const core = { snapshotId: s.snapshotId, createdAtUtc: s.createdAtUtc, schemaVersion: s.schemaVersion, data: s.data };
    const legacy = createHash('sha256').update(JSON.stringify(core, Object.keys(core).sort()), 'utf8').digest('hex');
    expect(legacyCanonicalJsonV1(core)).toBe(JSON.stringify(core, Object.keys(core).sort()));
    expect(verifySnapshotIntegrity(s, { value: legacy })).toMatchObject({ ok: true, version: 'hv:1-legacy', label: LEGACY_HASH_LABEL });
  });
});
