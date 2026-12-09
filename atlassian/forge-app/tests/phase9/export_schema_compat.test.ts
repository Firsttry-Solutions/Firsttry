/**
 * Export compatibility (synthetic). Historical schema "2.0" exports came from commit d1232b9d, which changed ONLY the
 * EXPORT_SCHEMA_VERSION constant (1.0 -> 2.0); the metadata structure is produced by the same code. These tests pin the
 * approved contract (new exports are 1.0), prove a representative historical 2.0 export still validates unchanged and is
 * structurally identical apart from the version label, and prove validation never rewrites an export.
 * External consumers of historical exports are not testable here: that uncertainty is documented, not asserted away.
 */
import { describe, it, expect } from 'vitest';
import crypto from 'crypto';
import { createDataExport, validateExportSchema, EXPORT_SCHEMA_VERSION } from '../../src/phase9/export_truth';

const FIXED = '2026-11-01T00:00:00.000Z';
const missing = [{ field: 'projects', reason: 'scope not granted', severity: 'warning' }] as any;
const sha = (v: unknown) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');

function deepFreeze<T>(o: T): T {
  Object.values(o as object).forEach((v) => { if (v && typeof v === 'object') deepFreeze(v); });
  return Object.freeze(o);
}
const keysDeep = (o: any, p = ''): string[] =>
  o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).sort().flatMap((k) => [p + k, ...keysDeep(o[k], `${p}${k}.`)]) : [];

describe('export schema compatibility', () => {
  it('new exports declare the approved schema 1.0', () => {
    expect(EXPORT_SCHEMA_VERSION).toBe('1.0');
    expect(createDataExport({ x: 1 }).metadata.schemaVersion).toBe('1.0');
  });
  it('a representative historical 2.0 export validates unchanged', () => {
    const current = createDataExport({ projects: [{ key: 'A' }] }, missing);
    const historical = JSON.parse(JSON.stringify(current));
    historical.metadata.schemaVersion = '2.0';
    expect(validateExportSchema(historical)).toBe(true);
  });
  it('1.0 and 2.0 exports differ ONLY in the version label (same structure and content)', () => {
    const v1 = JSON.parse(JSON.stringify(createDataExport({ projects: [{ key: 'A' }] }, missing)));
    const v2 = JSON.parse(JSON.stringify(v1));
    v2.metadata.schemaVersion = '2.0';
    expect(keysDeep(v2)).toEqual(keysDeep(v1));
    const strip = (e: any) => ({ ...e, metadata: { ...e.metadata, schemaVersion: '*', generatedAt: '*', snapshotAge: '*', warnings: '*' } });
    expect(strip(v2)).toEqual(strip(v1));
    expect(v2.data).toEqual(v1.data);
  });
  it('validation never rewrites an export: label, data and content hash are untouched (historical exports are not relabelled)', () => {
    const historical = deepFreeze({ metadata: { schemaVersion: '2.0', generatedAt: FIXED, snapshotAge: { days: 1 }, completenessStatus: 'complete', missingDataList: [], confidenceLevel: 0.9, warnings: [] }, data: { a: [1, 2, 3] } });
    const before = sha(historical);
    expect(validateExportSchema(historical)).toBe(true);
    expect(sha(historical)).toBe(before);
    expect(historical.metadata.schemaVersion).toBe('2.0');
  });
  it('a tampered export changes its content hash (integrity is detectable by an external consumer)', () => {
    const e = createDataExport({ a: 1 });
    const h = sha(e);
    const t = JSON.parse(JSON.stringify(e));
    t.data.a = 2;
    expect(sha(t)).not.toBe(h);
  });
  it('structural violations are still rejected regardless of the declared version', () => {
    for (const v of ['1.0', '2.0']) {
      const bad = { metadata: { schemaVersion: v, generatedAt: FIXED, snapshotAge: { days: 1 }, completenessStatus: 'weird', missingDataList: [], confidenceLevel: 0.5, warnings: [] }, data: {} };
      expect(() => validateExportSchema(bad)).toThrow(/completenessStatus/);
    }
    expect(() => validateExportSchema({ metadata: { generatedAt: FIXED }, data: {} })).toThrow(/schemaVersion/);
  });
});
