/**
 * CORRECTIVE (hosted defect "ftjob undeclared write"): the production collection plane writes the `ftjob` entity under LOGICAL keys (ft:gov:v1:ejob:<id>, ft:gov:v1:ectl:installation,
 * ft:gov:v1:ectl:flags). The write policy used to accept only `job:` and the legacy control ids, so every job write was reported (DETECT) or would have been refused (STRICT).
 * These tests drive the REAL job store, runtime and resolver wiring through the REAL storage guard in STRICT mode (no fake keys).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { guardStorageClient, setGuardMode, setGuardLogSink, guardStats, resetGuardStats } from '../../src/infra/storageWriteGuard';
import { isDeclaredWrite } from '../../src/domain/enterprise/storageWritePolicy';
import { controlRecordKey, jobEntityKey, isLogicalJobEntityKey, CONTROL_RECORD_NAMES } from '../../src/domain/enterprise/storageKeys';
import { makeRuntime } from '../domain/enterprise/runtime/support/runtimeRig.mts';

beforeEach(() => { setGuardMode('STRICT'); resetGuardStats(); setGuardLogSink(() => undefined); });
afterEach(() => { setGuardMode(null); setGuardLogSink(null); });

describe('canonical job-store keys are declared; nothing else is', () => {
  it('jobEntityKey and the two logical control keys are declared for ftjob', () => {
    for (const k of [jobEntityKey('job_abcdef0123456789'), controlRecordKey('installation'), controlRecordKey('flags')]) expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftjob', key: k }), k).toBe(true);
  });
  it('no blanket prefix: malformed ids, other control names, other families and other entities are refused', () => {
    const bad = ['ft:gov:v1:ejob:', 'ft:gov:v1:ejob:short', 'ft:gov:v1:ejob:has space123', `ft:gov:v1:ejob:${'a'.repeat(65)}`, 'ft:gov:v1:ectl:roles', 'ft:gov:v1:ectl:installation2', 'ft:gov:v1:ectl:', 'ft:gov:v1:newfamily:abcdefgh', 'ft:x', 'ft'];
    for (const k of bad) expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftjob', key: k }), k).toBe(false);
    expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftlock', key: jobEntityKey('job_abcdef0123456789') })).toBe(false);
    expect(isDeclaredWrite({ kind: 'ENTITY', entityName: 'ftgov', key: controlRecordKey('flags') })).toBe(false);
    expect(isLogicalJobEntityKey(undefined)).toBe(false);
    expect(CONTROL_RECORD_NAMES.filter((n) => isLogicalJobEntityKey(controlRecordKey(n)))).toEqual(['installation', 'flags']);
  });
});

describe('REAL job store + runtime + resolver through the REAL guard in STRICT mode', () => {
  it('an administrator FULL collection runs to completion with zero undeclared writes (the hosted candidate logged UNDECLARED_WRITE ENTITY:ftjob:ft at the first job write)', async () => {
    const rt = makeRuntime();
    expect(guardStorageClient(rt.world.kvs as any, () => 'STRICT')).toBe(true);
    let r: any; let n = 0;
    do { r = await rt.call('ft_startCollectionJob_v1', { clientRequestId: 'corr-req-0001', collectionKind: 'FULL' }); n++; } while (r.data?.continuation && n < 60);
    expect(r.ok).toBe(true);
    expect(guardStats().undeclared).toBe(0);
    expect(guardStats().checked).toBeGreaterThan(0);
    expect(rt.jobKeys().length).toBe(1);
  }, 120000);
  it('negative control: a rogue ftjob key written through the same guarded client is refused BEFORE persistence', async () => {
    const rt = makeRuntime();
    guardStorageClient(rt.world.kvs as any, () => 'STRICT');
    const ent = (rt.world.kvs as any).entity('ftjob');
    await expect(ent.set('ft:gov:v1:ejob:short', { seq: 0 })).rejects.toThrow(/UNDECLARED/);
    expect(rt.jobKeys().length).toBe(0);
  });
});
