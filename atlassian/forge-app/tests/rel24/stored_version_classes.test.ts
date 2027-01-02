// REL-24: the stored schema number is sorted into four classes by ONE helper (supported older / current / newer / invalid) for the settings, control and job records. Newer = "update the app"; invalid = contact support, never "update the app". A failed storage read is temporary and retryable and is never reported as a damaged record; a record that was read and does not validate is never temporary.
import { beforeAll, describe, expect, it } from 'vitest';
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { classifyStoredVersion, OLDER_READERS } from '../../src/domain/enterprise/collection/storedVersion';
import { validateControl } from '../../src/domain/enterprise/collection/installationControl';
import { validateFlagsRecord, isStoredSchemaIncompatible, isSingleRecordUnreadable } from '../../src/infra/enterprise/jobEntityStore';
import { unreadableCodeOf } from '../../src/domain/enterprise/collection/jobStore';
import { validateJobRecord } from '../../src/domain/enterprise/collection/jobModel';

const NEWER: unknown[] = [2, 3, 99, Number.MAX_SAFE_INTEGER];
const INVALID: unknown[] = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '1', 'one', true, {}, [], undefined];   // undefined = no number at all
describe('the helper: each class and each boundary', () => {
  it('current = 1; newer = whole numbers above it; every other value is invalid; no older class exists today', () => {
    expect(classifyStoredVersion(1)).toBe('CURRENT');
    for (const v of NEWER) expect(classifyStoredVersion(v), String(v)).toBe('NEWER');
    for (const v of INVALID) expect(classifyStoredVersion(v), String(v)).toBe('INVALID');
    expect(classifyStoredVersion(null)).toBe('INVALID'); expect(classifyStoredVersion('2')).toBe('INVALID');
    expect(Object.keys(OLDER_READERS), 'the list of supported older numbers is empty: the first release is the first shape').toEqual([]);
  });
  it('an older number is supported only with a documented reader (boundary of the older class)', () => {
    const readers = { 0: (r: unknown) => r };
    expect(classifyStoredVersion(0, { readers })).toBe('OLDER_SUPPORTED'); expect(classifyStoredVersion(-1, { readers })).toBe('INVALID'); expect(classifyStoredVersion(0.5, { readers })).toBe('INVALID'); expect(classifyStoredVersion(2, { readers })).toBe('NEWER');
    expect(classifyStoredVersion(0), 'without a reader the same number is invalid').toBe('INVALID');
  });
  it('the settings record keeps the pinned legacy reading of "2" and null as newer; no other record does', () => {
    expect(classifyStoredVersion('2', { legacyNewerLooking: true })).toBe('NEWER'); expect(classifyStoredVersion(null, { legacyNewerLooking: true })).toBe('NEWER');
    expect(classifyStoredVersion('1', { legacyNewerLooking: true })).toBe('INVALID'); expect(classifyStoredVersion('x', { legacyNewerLooking: true })).toBe('INVALID');
  });
});
const SPEC = customSpec('small', { name: 'rel24-classes', users: 60, projects: 10, hiddenFromApp: 1, schemes: 2, shortPageRate: 0 });
const world = async () => { const a: any = makeAcceptance({ identity: 'ON', tenant: SPEC as never }); await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }); await a.call('ft_startCollectionJob_v1', { clientRequestId: 'rel24-classes-0001' }); return a; };
const stored = (a: any, re: RegExp) => { const m: Map<string, { json: string }> = (a.rt.world.kvs as any).entities.get('ftjob'); for (const [k, r] of m) if (re.test(k)) return JSON.parse(r.json).record; throw new Error('no such record'); };
const storedJob = (a: any) => { const m: Map<string, { json: string }> = (a.rt.world.kvs as any).entities.get('ftjob'); for (const [, r] of m) { const row = JSON.parse(r.json); if (row.role === 'JOB') return row.record; } throw new Error('no job'); };
const withV = (rec: any, v: unknown) => { const o = { ...rec, schemaVersion: v }; if (v === undefined) delete o.schemaVersion; return o; };
const msg = (kind: 'FLAGS' | 'CONTROL', errors: string[] | undefined) => new Error(`STORED_${kind}_CORRUPT:${(errors ?? [])[0]}`);
describe('the three validators follow the classes', () => {
  let FL: any, CT: any, JB: any;
  beforeAll(async () => { const a = await world(); FL = stored(a, /ectl:flags$/); CT = stored(a, /ectl:installation$/); JB = storedJob(a); }, 120_000);
  it('the real stored records are valid at the current number', () => { expect(validateFlagsRecord(FL).ok).toBe(true); expect(validateControl(CT).ok).toBe(true); expect(validateJobRecord(JB).ok).toBe(true); });
  for (const v of NEWER) it(`newer ${String(v)}: settings, control and job are "newer version"`, () => {
    const f = validateFlagsRecord(withV(FL, v)); expect(f.ok).toBe(false); expect(isStoredSchemaIncompatible(msg('FLAGS', (f as { errors: string[] }).errors))).toBe(true);
    const c = validateControl(withV(CT, v)); expect(c.ok).toBe(false); expect(isStoredSchemaIncompatible(msg('CONTROL', c.errors))).toBe(true);
    const j = validateJobRecord(withV(JB, v)); expect(j.ok).toBe(false); expect(unreadableCodeOf(j.errors ?? [])).toBe('HIGHER_VERSION');
  });
  for (const v of [...INVALID, null]) it(`invalid ${String(v)}: unreadable for good, never "newer"`, () => {
    const f = validateFlagsRecord(withV(FL, v)); expect(f.ok).toBe(false);
    if (v !== null) { const e = msg('FLAGS', (f as { errors: string[] }).errors); expect(isStoredSchemaIncompatible(e), 'settings').toBe(false); expect(isSingleRecordUnreadable(e)).toBe(true); }
    const c = validateControl(withV(CT, v)); expect(c.ok).toBe(false);
    expect(isStoredSchemaIncompatible(msg('CONTROL', c.errors)), 'control').toBe(false); expect(isSingleRecordUnreadable(msg('CONTROL', c.errors))).toBe(true); expect(unreadableCodeOf(c.errors ?? []), 'control code').toBe('DAMAGED');
    const j = validateJobRecord(withV(JB, v)); expect(j.ok).toBe(false); expect(unreadableCodeOf(j.errors ?? []), 'job code').toBe('DAMAGED');
  });
  it('current: an unknown field at the current number is still a partial or damaged record, not a newer one (the 74 cases)', () => {
    const f = validateFlagsRecord({ ...FL, extra: 1 }); expect(f.ok).toBe(false); expect(isStoredSchemaIncompatible(msg('FLAGS', (f as { errors: string[] }).errors))).toBe(false);
  });
});

const stampRow = (a: any, kind: 'FLAGS' | 'CONTROL', sv: unknown) => { const m: Map<string, { json: string }> = (a.rt.world.kvs as any).entities.get('ftjob'); let n = 0; for (const [k, r] of m) { const hit = (kind === 'CONTROL' && /ectl:installation$/.test(k)) || (kind === 'FLAGS' && /ectl:flags$/.test(k)); if (!hit) continue; const row = JSON.parse(r.json); if (sv === undefined) delete row.record.schemaVersion; else row.record.schemaVersion = sv; r.json = JSON.stringify(row); n++; } expect(n).toBeGreaterThan(0); };
const words = (r: any) => `${r.reason ?? ''} ${r.nextStep ?? ''}`;
describe('at the handler AND on the page', () => {
  for (const kind of ['FLAGS', 'CONTROL'] as const) {
    for (const v of [2, 99]) it(`${kind} number ${v} (newer): typed, not retryable, update the app; the page says update the app`, async () => {
      const a = await world(); stampRow(a, kind, v);
      const r = await a.call('ft_getCollectionStatus_v1', {}); expect(r).toMatchObject({ ok: false, code: 'STORED_SCHEMA_INCOMPATIBLE', retryable: false }); expect(words(r)).toMatch(/update the app/i);
      const d = JSON.stringify(await a.call('ft_getGovernanceDashboard_v1', {})); expect(d).toMatch(/update the app/i); expect(d).not.toMatch(/temporarily unavailable/i);
    }, 120_000);
    for (const v of [0, -1, 1.5, 'one', undefined]) it(`${kind} number ${String(v)} (invalid): typed, not retryable, contact support and never "update the app"; the page says contact support`, async () => {
      const a = await world(); stampRow(a, kind, v);
      const r = await a.call('ft_getCollectionStatus_v1', {}); expect(r).toMatchObject({ ok: false, debugCode: 'STORED_RECORD_UNREADABLE', retryable: false }); expect(words(r)).toMatch(/contact support/i); expect(words(r)).not.toMatch(/update the app/i);
      const d = JSON.stringify(await a.call('ft_getGovernanceDashboard_v1', {})); expect(d).toMatch(/contact support/i); expect(d).not.toMatch(/update the app/i); expect(d).not.toMatch(/temporarily unavailable/i);
    }, 120_000);
  }
  it('a failed storage read (timeout) is temporary and retryable, is not reported as a damaged or newer record, and nothing is changed', async () => {
    const a = await world(); const snap = () => JSON.stringify([...((a.rt.world.kvs as any).entities.get('ftjob') as Map<string, unknown>)]); const before = snap();
    a.rt.world.faults.failReadKindsFrom(['entityGet'], 1, { times: 1000, error: new Error('KVS_TIMEOUT'), name: 'storage-read-timeout' });
    const r: any = await a.call('ft_getCollectionStatus_v1', {}).catch((e: unknown) => ({ ok: false, retryable: true, thrown: String(e) }));
    expect(r.ok).toBe(false); expect(r.reason, 'worded as temporary: try again').toMatch(/temporarily unavailable.*try again/i); expect(r.retryable, 'never marked not-retryable').not.toBe(false); expect(r.debugCode).toMatch(/_ERR$/); expect(snap()).toBe(before);
    (a.rt.world.faults.kvs as any[]).length = 0;
    expect((await a.call('ft_getCollectionStatus_v1', {})).ok, 'and it works again afterwards').toBe(true);
  }, 120_000);
});
