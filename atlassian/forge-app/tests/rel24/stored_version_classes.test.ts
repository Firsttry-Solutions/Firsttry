// REL-24: the stored schema number is sorted into four classes by ONE helper (supported older / current / newer / invalid) for the settings, control and job records. Newer = "update the app"; invalid = contact support, never "update the app". A failed storage read is temporary and retryable and is never reported as a damaged record; a record that was read and does not validate is never temporary.
import { beforeAll, describe, expect, it } from 'vitest';
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { classifyStoredVersion, OLDER_READERS } from '../../src/domain/enterprise/collection/storedVersion';
import { validateControl } from '../../src/domain/enterprise/collection/installationControl';
import { validateFlagsRecord, isStoredSchemaIncompatible, isSingleRecordUnreadable, isInvalidVersion } from '../../src/infra/enterprise/jobEntityStore';
import { unreadableCodeOf } from '../../src/domain/enterprise/collection/jobStore';
import { validateJobRecord } from '../../src/domain/enterprise/collection/jobModel';

const NEWER: unknown[] = [2, 3, 99, Number.MAX_SAFE_INTEGER];
const INVALID: unknown[] = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '1', 'one', '2', true, {}, [], null];   // a number is present but not usable
describe('the helper: each class and each boundary, from the stored value', () => {
  it('current = 1; newer = whole numbers above it; present-but-unusable values are invalid; no number is NONE; no older class exists today', () => {
    expect(classifyStoredVersion(1)).toBe('CURRENT');
    for (const v of NEWER) expect(classifyStoredVersion(v), String(v)).toBe('NEWER');
    for (const v of INVALID) expect(classifyStoredVersion(v), String(v)).toBe('INVALID');
    expect(classifyStoredVersion(undefined)).toBe('NONE');
    expect(Object.keys(OLDER_READERS), 'the list of supported older numbers is empty: the first release is the first shape').toEqual([]);
  });
  it('an older number is supported only with a documented reader (boundary of the older class)', () => {
    const readers = { 0: (r: unknown) => r };
    expect(classifyStoredVersion(0, { readers })).toBe('OLDER_SUPPORTED'); expect(classifyStoredVersion(-1, { readers })).toBe('INVALID'); expect(classifyStoredVersion(0.5, { readers })).toBe('INVALID'); expect(classifyStoredVersion(2, { readers })).toBe('NEWER');
    expect(classifyStoredVersion(0), 'without a reader the same number is invalid').toBe('INVALID');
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
  for (const v of [...INVALID, undefined]) it(`${v === undefined ? 'no number' : 'invalid ' + String(v)}: ${v === undefined ? 'a damaged record' : 'its own code, never called newer'}`, () => {
    const none = v === undefined;
    const f = validateFlagsRecord(withV(FL, v)); expect(f.ok).toBe(false); const fe = msg('FLAGS', (f as { errors: string[] }).errors);
    const c = validateControl(withV(CT, v)); expect(c.ok).toBe(false); const ce = msg('CONTROL', c.errors);
    const j = validateJobRecord(withV(JB, v)); expect(j.ok).toBe(false);
    if (none) { for (const e of [fe, ce]) { expect(isStoredSchemaIncompatible(e)).toBe(false); expect(isInvalidVersion(e)).toBe(false); expect(isSingleRecordUnreadable(e)).toBe(true); } expect(unreadableCodeOf(c.errors ?? [])).toBe('DAMAGED'); expect(unreadableCodeOf(j.errors ?? [])).toBe('DAMAGED'); }
    else { for (const e of [fe, ce]) { expect(isStoredSchemaIncompatible(e)).toBe(true); expect(isInvalidVersion(e), 'invalid has its own answer').toBe(true); } expect(unreadableCodeOf(c.errors ?? [])).toBe('INVALID_VERSION'); expect(unreadableCodeOf(j.errors ?? [])).toBe('INVALID_VERSION'); }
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
      const d = JSON.stringify(await a.call('ft_getGovernanceDashboard_v1', {})); expect(d).toMatch(/HIGHER_VERSION/); expect(d).toMatch(/update the app/i); expect(d).not.toMatch(/temporarily unavailable/i);
    }, 120_000);
    for (const v of [0, -1, 1.5, 'one', '2', true, null]) it(`${kind} number ${JSON.stringify(v)} (invalid): one answer, not called newer as a fact, update the app then contact support; page code INVALID_VERSION`, async () => {
      const a = await world(); stampRow(a, kind, v);
      const r = await a.call('ft_getCollectionStatus_v1', {}); expect(r).toMatchObject({ ok: false, code: 'STORED_SCHEMA_INCOMPATIBLE', debugCode: 'STORED_SCHEMA_INCOMPATIBLE', retryable: false });
      expect(r.reason).toMatch(/version number that is not valid/); expect(r.reason).toMatch(/newer version of this app may have written it, or the record is damaged/); expect(r.reason).not.toMatch(/were written by a newer version/); expect(r.nextStep).toMatch(/update the app/i); expect(r.nextStep).toMatch(/contact support/i); expect(r.nextStep).toMatch(/Do not delete data/); expect(JSON.stringify(r)).not.toMatch(/schemaVersion|STORED_.*_CORRUPT/);
      const d = JSON.stringify(await a.call('ft_getGovernanceDashboard_v1', {})); expect(d).toMatch(/INVALID_VERSION/); expect(d).toMatch(/update the app/i); expect(d).not.toMatch(/temporarily unavailable/i);
    }, 120_000);
    it(`${kind} with no number at all: a damaged record, contact support, never "update the app"; page code DAMAGED`, async () => {
      const a = await world(); stampRow(a, kind, undefined);
      const r = await a.call('ft_getCollectionStatus_v1', {}); expect(r).toMatchObject({ ok: false, debugCode: 'STORED_RECORD_UNREADABLE', retryable: false }); expect(words(r)).toMatch(/contact support/i); expect(words(r)).not.toMatch(/update the app/i);
      const d = JSON.stringify(await a.call('ft_getGovernanceDashboard_v1', {})); expect(d).toMatch(/DAMAGED/); expect(d).toMatch(/contact support/i); expect(d).not.toMatch(/update the app/i);
    }, 120_000);
  }
  for (const nth of [1, 2]) it(`a failed storage read (timeout) on the ${nth === 1 ? 'first' : 'second'} record read (settings and control are each read by the status handler) is temporary and retryable, not a damaged or invalid record, and nothing is changed`, async () => {
    const a = await world(); const snap = () => JSON.stringify([...((a.rt.world.kvs as any).entities.get('ftjob') as Map<string, unknown>)]); const before = snap();
    a.rt.world.faults.failReadKindsFrom(['entityGet'], nth, { times: 1000, error: new Error('KVS_TIMEOUT'), name: 'storage-read-timeout' });
    const r: any = await a.call('ft_getCollectionStatus_v1', {}).catch((e: unknown) => ({ ok: false, thrown: String(e) }));
    expect(r.ok).toBe(false); expect(r.reason, 'worded as temporary: try again').toMatch(/temporarily unavailable.*try again/i); expect(r.retryable, 'never marked not-retryable').not.toBe(false); expect(r.debugCode).toMatch(/_ERR$/); expect(JSON.stringify(r)).not.toMatch(/STORED_SCHEMA_INCOMPATIBLE|STORED_RECORD_UNREADABLE|newer version|contact support|update the app|not valid/i);
    expect(snap()).toBe(before);
    (a.rt.world.faults.kvs as any[]).length = 0;
    expect((await a.call('ft_getCollectionStatus_v1', {})).ok, 'and it works again afterwards').toBe(true);
  }, 120_000);
  for (const kind of ['FLAGS', 'CONTROL'] as const) for (const v of [2, 0, null, undefined]) it(`the hourly run with ${kind} number ${JSON.stringify(v) ?? 'none'}: does not throw, starts nothing, writes nothing to the record`, async () => {
    const a = await world(); stampRow(a, kind, v); const m = (a.rt.world.kvs as any).entities.get('ftjob') as Map<string, { json: string }>; const pick = () => [...m].filter(([k]) => (kind === 'FLAGS' ? /ectl:flags$/ : /ectl:installation$/).test(k)).map(([, r]) => r.json).join('|'); const rec = pick(); const jobs = a.rt.jobKeys().length;
    await a.rt.world.advance(26 * 3_600_000); let threw: unknown = null; try { await a.rt.pump(); await a.rt.drain(); } catch (e) { threw = e; }
    expect(threw).toBeNull(); expect(pick(), 'the record is left as found').toBe(rec); expect(a.rt.jobKeys().length, 'nothing started').toBe(jobs);
  }, 120_000);
});
