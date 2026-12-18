/**
 * Existing-data compatibility for the legacy-storage -> @forge/kvs migration.
 *
 * The REAL @forge/kvs SDK is driven against a wire-level stand-in for the KVS HTTP API (tests/__mocks__/kvs-wire-emulator.ts). Records are
 * seeded exactly as the legacy storage API left them (a value is stored as sent: strings that callers JSON.stringify stay strings, objects
 * and arrays stay structured, nothing expires because the legacy API ignored any ttl), then read back through the migrated modules.
 * Writes are checked at the wire: same keys, same value shape (no wrapping or unwrapping), ttl only where the code states one.
 * Query-by-prefix sites are exercised across more pages than one page of results, so the cursor path is the one under test.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { installKvsWire } from '../__mocks__/kvs-wire-emulator';

vi.mock('@forge/kvs', async () => await vi.importActual('@forge/kvs'));

import { kvs, MetadataField } from '@forge/kvs';
import { storageGetJson, storageSetJson } from '../../src/backbone/storage';
import { appendLedgerBlock_v1, verifyLedgerFull_v1 } from '../../src/backbone/ledger';
import { setJobStatus, getJobStatus, setJobMeta, getJobMeta, setJobFailureExport, getJobFailureExport } from '../../src/jobs/v565/jobStatus';
import { readBaseline, setBaseline, BASELINE_STORAGE_KEY } from '../../src/governance/baselineVersion';
import { inventoryLegacyMonitoringConfig } from '../../src/domain/enterprise/legacyMonitoringInventory';
import { getStatusSnapshot, putStatusSnapshot } from '../../src/status/statusStorage';
import { storeSnapshotRecord, getSnapshotRecord, getSnapshotIndex } from '../../src/core/audit_snapshot/storage';
import { getOrCreateInstallationId, readInstallationId } from '../../src/enterprise/installation';
import { logGovernanceAction, listGovernanceActions, getGovernanceActionStorageKeyPattern } from '../../src/governance/actionLog';
import { DistributedLock } from '../../src/phase6/distributed_lock';
import { SnapshotRunStorage, SnapshotStorage, RetentionPolicyStorage } from '../../src/phase6/snapshot_storage';
import { getSnapshotRunKey, getSnapshotKey, getSnapshotKeyPrefix, getRetentionPolicyKey, getSnapshotIndexKey, DEFAULT_RETENTION_POLICY, ErrorCode } from '../../src/phase6/constants';
import { JOB_STATUS_PREFIX } from '../../src/v565/constants';
import { readLive } from '../../src/infra/retention';
import { listByPrefix } from '../../src/infra/list_by_prefix';

let wire: ReturnType<typeof installKvsWire>;
beforeEach(() => { wire = installKvsWire(); });
afterEach(() => { wire.restore(); vi.restoreAllMocks(); });

const sets = () => wire.requests.filter((r) => r.path === '/api/v1/set').map((r) => r.body);
const queries = () => wire.requests.filter((r) => r.path === '/api/v1/query').map((r) => r.body);

describe('value formats: records written by the legacy API read back unchanged through kvs', () => {
  it('structured values (objects, arrays) and missing keys: backbone storage helper', async () => {
    wire.seedLegacy('ft:ledger:v1', { schemaVersion: 'x', n: 3, nested: { a: [1, 2] } });
    expect(await storageGetJson('ft:ledger:v1')).toEqual({ state: 'PRESENT', value: { schemaVersion: 'x', n: 3, nested: { a: [1, 2] } } });
    expect(await storageGetJson('ft:absent')).toEqual({ state: 'MISSING', value: null });
    await storageSetJson('ft:new', { k: [1] });
    expect(wire.store.get('ft:new')?.value).toEqual({ k: [1] }); // not wrapped, not stringified
    expect(sets().at(-1).options).toBeUndefined();               // no ttl, same as legacy
  });

  it('structured values: job status / meta / failure export, baseline, status snapshot, audit snapshot record + index array', async () => {
    wire.seedLegacy(`${JOB_STATUS_PREFIX}j1`, { schemaVersion: 's', status: 'RUNNING', updatedAtUtc: '2026-01-01T00:00:00.000Z' });
    expect(await getJobStatus('j1')).toBe('RUNNING');
    expect(await getJobStatus('nope')).toBe('MISSING');
    await setJobStatus('j2', 'DONE' as any);
    const statusKey = `${JOB_STATUS_PREFIX}j2`;
    expect(typeof wire.store.get(statusKey)?.value).toBe('object');
    await setJobMeta({ schemaVersion: 's', jobId: 'j3', executionContext: 'APP', trigger: 'MANUAL_UI', createdAtUtc: '2026-01-01T00:00:00.000Z' });
    expect((await getJobMeta('j3'))?.jobId).toBe('j3');
    await setJobFailureExport('j3', { reason: 'r' });
    expect(await getJobFailureExport('j3')).toEqual({ reason: 'r' });
    expect(await getJobFailureExport('none')).toBeNull();

    const baseline = { baselineVersion: 4, snapshotHash: 'h', sealHash: 's', sealedUtc: '2026-01-01T00:00:00.000Z', setUtc: '2026-01-01T00:00:00.000Z', schemaVersion: '1', ruleSetVersion: '1' };
    wire.seedLegacy(BASELINE_STORAGE_KEY, baseline);
    expect(await readBaseline()).toEqual(baseline);
    const next = await setBaseline({ snapshotHash: 'h2', sealHash: 's2', sealedUtc: '2026-02-01T00:00:00.000Z', setUtc: '2026-02-01T00:00:00.000Z', schemaVersion: '1', ruleSetVersion: '1', isSealed: true });
    expect(next.baselineVersion).toBe(5);
    expect((wire.store.get(BASELINE_STORAGE_KEY)?.value as any).baselineVersion).toBe(5);

    const snap: any = { tenantKey: 'tenant-a', marker: 'legacy-shape' };
    wire.seedLegacy('statusSnapshot:tenant-a', snap);
    expect(await getStatusSnapshot('tenant-a')).toEqual(snap);
    expect(await getStatusSnapshot('tenant-zzz')).toBeUndefined(); // kvs.get on a missing key is undefined (legacy: undefined)
    await putStatusSnapshot({ ...snap, tenantKey: 'tenant-b' });
    expect((wire.store.get('statusSnapshot:tenant-b')?.value as any).marker).toBe('legacy-shape');

    wire.seedLegacy('audit_snapshot:index:cloud1', ['b', 'a']);
    wire.seedLegacy('audit_snapshot:record:cloud1:a', { snapshotId: 'a', v: 1 });
    expect(await getSnapshotIndex('cloud1')).toEqual(['b', 'a']);
    expect(await getSnapshotRecord('cloud1', 'a')).toEqual({ snapshotId: 'a', v: 1 });
    expect(await getSnapshotRecord('cloud1', 'missing')).toBeUndefined();
    expect(await storeSnapshotRecord('cloud1', { snapshotId: 'c' } as any)).toBe('c');
    expect(wire.store.get('audit_snapshot:index:cloud1')?.value).toEqual(['c', 'b', 'a']);
    expect(await storeSnapshotRecord('cloud1', { snapshotId: 'a', v: 99 } as any)).toBe('a'); // immutability: existing record untouched
    expect(wire.store.get('audit_snapshot:record:cloud1:a')?.value).toEqual({ snapshotId: 'a', v: 1 });
  });

  it('string values that callers JSON.stringify themselves stay strings: monitoring config, installation id, retention policy', async () => {
    const cfg = { allowedDomains: ['example.com'], webhooks: { slackWebhookUrl: '', genericWebhookUrl: '' } };
    wire.seedLegacy('phase2.config.webhooks', JSON.stringify(cfg));
    // LMR-01: the legacy resolver is removed; the record written by an earlier version is read back (never returned) by the read-only inventory.
    const inv = await inventoryLegacyMonitoringConfig({ get: (k) => kvs.get(k) });
    expect(inv.rows.find((r) => r.key === 'phase2.config.webhooks')).toMatchObject({ present: true, readable: true, shape: 'WEBHOOK_CONFIG', domainCount: 1, hasSlackWebhook: false, hasGenericWebhook: false });
    wire.store.delete('phase2.config.webhooks');
    expect((await inventoryLegacyMonitoringConfig({ get: (k) => kvs.get(k) })).recordsFound).toBe(0);

    expect(await readInstallationId('tenant-i')).toBeNull();
    const id = await getOrCreateInstallationId('tenant-i');
    expect(await getOrCreateInstallationId('tenant-i')).toBe(id);
    expect(await readInstallationId('tenant-i')).toBe(id);
    const idKeys = [...wire.store.entries()].filter(([, v]) => v.value === id);
    expect(idKeys).toHaveLength(1);
    expect(typeof idKeys[0][1].value).toBe('string');

    const ps = new RetentionPolicyStorage('t1');
    const stored = { tenant_id: 't1', max_days: 60, max_records_daily: 60, max_records_weekly: 52, deletion_strategy: 'FIFO', uninstall_behavior: 'retain_for_days', uninstall_retain_days: 90, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' };
    wire.seedLegacy(getRetentionPolicyKey('t1'), JSON.stringify(stored));
    expect(await ps.getPolicy()).toEqual(stored);
    const def = await new RetentionPolicyStorage('t2').getPolicy();
    expect(def.max_days).toBe(DEFAULT_RETENTION_POLICY.max_days);
    await ps.setPolicy({ ...stored, max_days: 90, tenant_id: 't1' } as any);
    const written = wire.store.get(getRetentionPolicyKey('t1'))?.value;
    expect(typeof written).toBe('string');
    expect(JSON.parse(written as string).max_days).toBe(90);
  });

  it('delete of a missing key is a no-op (KEY_NOT_FOUND is swallowed), as with the legacy delete', async () => {
    await expect(kvs.delete('ft:never:existed')).resolves.toBeUndefined();
    await expect(new DistributedLock('t', 'daily', '2026-01-01').release()).resolves.toEqual({ released: false });   // no throw; the outcome now says nothing was held
    await expect(new SnapshotStorage('t', 'c').deleteSnapshot('absent')).resolves.toBe(false);
  });
});

describe('TTL behaviour', () => {
  it('distributed lock: ttl is now REAL (90 s, the value it always declared); the lock value stays a plain string; release deletes only its own lock', async () => {
    const a = new DistributedLock('t1', 'daily', '2026-01-01');
    expect(await a.acquire()).toBe(true);
    const lockSet = sets().find((s) => String(s.key).startsWith('snapshot_lock:t1:daily:2026-01-01'));
    expect(lockSet.options.ttl).toEqual({ unit: 'SECONDS', value: 90 });
    expect(typeof lockSet.value).toBe('string');
    const rec = wire.store.get(lockSet.key);
    expect(Date.parse(rec!.expireTime as string) - Date.now()).toBeGreaterThan(80_000);
    expect(Date.parse(rec!.expireTime as string) - Date.now()).toBeLessThanOrEqual(90_000);
    const b = new DistributedLock('t1', 'daily', '2026-01-01');
    expect(await b.acquire()).toBe(false); // held
    await b.release();                      // not b's lock: must not delete
    expect(wire.store.has(lockSet.key)).toBe(true);
    await a.release();
    expect(wire.store.has(lockSet.key)).toBe(false);
  });

  it('ledger lock: 330 s ttl on the lock record, JSON-string head/meta/block values, lock released, head read back as a string', async () => {
    const snapshot = { meta: { siteId: 'site-1' }, diff: { totalChanges: 2 }, metrics: { riskScore: 1, shadowAdmins: 0, unresolvedDrifts: 0 } };
    const clock = { nowISO: () => '2026-03-01T00:00:00.000Z', nowMs: () => Date.parse('2026-03-01T00:00:00.000Z') } as any;
    const r1 = await appendLedgerBlock_v1({ snapshot, snapshotHash: 'hash-1', blockType: 'SNAPSHOT' }, clock);
    expect(r1.head.sequenceId).toBe(1);
    const lockSet = sets().find((s) => String(s.key).startsWith('ft:lock:ledger:v1:'));
    expect(lockSet.options.ttl).toEqual({ unit: 'SECONDS', value: 330 });
    expect(typeof lockSet.value).toBe('string');
    expect([...wire.store.keys()].some((k) => k.startsWith('ft:lock:ledger:v1:'))).toBe(false); // released
    const ledgerKeys = [...wire.store.keys()].filter((k) => k.startsWith('ft:ledger:v1:'));
    expect(ledgerKeys.length).toBeGreaterThanOrEqual(3);
    for (const k of ledgerKeys) { expect(typeof wire.store.get(k)?.value).toBe('string'); expect(wire.store.get(k)?.expireTime).toBeUndefined(); }
    // a legacy-written (JSON string) single-block chain is read and verified through kvs
    const payload = { schemaVersion: 'ft-ledger-snapshot@1', snapshotHash: 'legacy', totalChanges: 0, riskScore: 0, shadowAdmins: 0, unresolvedDrifts: 0 };
    const payloadHash = createHash('sha256').update(JSON.stringify(payload, Object.keys(payload).sort())).digest('hex');
    wire.seedLegacy('ft:ledger:v1:site-2:head', JSON.stringify({ blockType: 'SNAPSHOT', sequenceId: 1, payloadHash, payload, previousBlockKey: null }));
    expect((await verifyLedgerFull_v1('site-2')).status).toBe('OK_VERIFIED');
    wire.seedLegacy('ft:ledger:v1:site-3:head', JSON.stringify({ blockType: 'SNAPSHOT', sequenceId: 1, payloadHash: 'tampered', payload, previousBlockKey: null }));
    expect((await verifyLedgerFull_v1('site-3')).status).toBe('FAIL_MISMATCH');
    // a second append reads the string head/meta that the legacy API would have left and continues the sequence
    const r2 = await appendLedgerBlock_v1({ snapshot, snapshotHash: 'hash-2', blockType: 'SNAPSHOT' }, clock);
    expect(r2.head.sequenceId).toBe(2);
    expect(r2.meta.lastSnapshotHash).toBe('hash-2');
  });

  it('records the code writes without a ttl carry no expiry; legacy records have none either, and readLive returns both', async () => {
    wire.seedLegacy('ft:snapshot:governance:1700000000000', { v: 'legacy' });
    expect(await readLive('ft:snapshot:governance:9999999999999')).toBeUndefined();
    const legacy = await kvs.get<any>('ft:snapshot:governance:1700000000000', { metadataFields: [MetadataField.EXPIRE_TIME] });
    expect(legacy?.expireTime).toBeUndefined();
    expect(legacy?.value).toEqual({ v: 'legacy' });
    wire.seedLegacy('ft:live:key', { v: 'live' });
    expect(await readLive('ft:live:key')).toEqual({ v: 'live' });
  });

  it('phase6 run and snapshot records are written WITHOUT a ttl (the legacy API ignored the former one) as JSON strings under the same keys', async () => {
    const run: any = { tenant_id: 't1', cloud_id: 'c1', run_id: 'r-1', scheduled_for: '2026-01-01T00:00:00Z', snapshot_type: 'daily', started_at: '2026-01-01T00:00:01Z', finished_at: '2026-01-01T00:00:05Z', status: 'success', error_code: ErrorCode.NONE, api_calls_made: 1, rate_limit_hits_count: 0, duration_ms: 1, schema_version: '1.0.0', hash_algorithm: 'sha256', clock_source: 'system' };
    await new SnapshotRunStorage('t1', 'c1').createRun(run);
    const runSet = sets().find((s) => s.key === getSnapshotRunKey('t1', 'r-1'));
    expect(runSet.options).toBeUndefined();
    expect(JSON.parse(runSet.value)).toEqual(run);
    expect(await new SnapshotRunStorage('t1', 'c1').getRunById('r-1')).toEqual(run);
    expect(await new SnapshotRunStorage('t1', 'c1').getRunById('absent')).toBeNull();
    const snap: any = { tenant_id: 't1', cloud_id: 'c1', snapshot_id: 's-1', captured_at: '2026-01-01T00:00:00Z', snapshot_type: 'daily', schema_version: '1.0.0', canonical_hash: 'h', hash_algorithm: 'sha256', clock_source: 'system', scope: { projects_included: ['ALL'], projects_excluded: [] }, input_provenance: { endpoints_queried: [], available_scopes: [], filters_applied: [] }, missing_data: [], payload: {} };
    const ss = new SnapshotStorage('t1', 'c1');
    await ss.createSnapshot(snap);
    expect(sets().find((s) => s.key === getSnapshotKey('t1', 's-1')).options).toBeUndefined();
    await expect(ss.createSnapshot(snap)).rejects.toThrow(/mmutab|exist|Immutab/i);
    expect(await ss.getSnapshotById('s-1')).toEqual(snap);
  });
});

describe('query by prefix: every migrated query site follows the cursor', () => {
  const runFor = (i: number): any => ({ tenant_id: 't1', cloud_id: 'c1', run_id: `r-${String(i).padStart(4, '0')}`, scheduled_for: '2026-01-01T00:00:00Z', snapshot_type: 'daily', started_at: '2026-01-01T00:00:01Z', finished_at: '2026-01-01T00:00:05Z', status: 'success', error_code: ErrorCode.NONE, api_calls_made: 0, rate_limit_hits_count: 0, duration_ms: 1, schema_version: '1.0.0', hash_algorithm: 'sha256', clock_source: 'system' });
  const snapFor = (i: number): any => ({ tenant_id: 't1', cloud_id: 'c1', snapshot_id: `s-${String(i).padStart(4, '0')}`, captured_at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(), snapshot_type: 'daily', schema_version: '1.0.0', canonical_hash: `h${i}`, hash_algorithm: 'sha256', clock_source: 'system', scope: { projects_included: ['ALL'], projects_excluded: [] }, input_provenance: { endpoints_queried: [], available_scopes: [], filters_applied: [] }, missing_data: [], payload: { i } });

  it('infra/list_by_prefix: 250 legacy records across three pages, prefix honoured, nothing duplicated or dropped', async () => {
    for (let i = 0; i < 250; i++) wire.seedLegacy(`pfx:${String(i).padStart(3, '0')}`, i % 2 ? `{"i":${i}}` : { i });
    wire.seedLegacy('pfy:other', 'no');
    const out = await listByPrefix('pfx:');
    expect(out.map((r) => r.key)).toEqual(Array.from({ length: 250 }, (_, i) => `pfx:${String(i).padStart(3, '0')}`));
    expect(out[1].value).toBe('{"i":1}');
    expect(out[2].value).toEqual({ i: 2 });
    expect(queries().map((q) => q.after)).toEqual([undefined, 'pfx:099', 'pfx:199']);
  });

  it('phase6 SnapshotStorage.listSnapshots / listAllSnapshotsStrict read every legacy snapshot behind the cursor', async () => {
    const ss = new SnapshotStorage('t1', 'c1');
    for (let i = 0; i < 205; i++) wire.seedLegacy(getSnapshotKey('t1', `s-${String(i).padStart(4, '0')}`), JSON.stringify(snapFor(i)));
    const all = await ss.listAllSnapshotsStrict();
    expect(all).toHaveLength(205);
    expect(new Set(all.map((s) => s.snapshot_id)).size).toBe(205);
    expect(wire.requests.filter((r) => r.path === '/api/v1/query' && r.body.where[0].values[0] === getSnapshotKeyPrefix('t1')).length).toBeGreaterThanOrEqual(3);
    const listed = await ss.listSnapshots({}, 0, 1000);
    expect(listed.items).toHaveLength(205);
  });

  it('governance action log: logs under ecl.audit.actions.<ts>.<sha> as a JSON string and lists legacy string AND object records across pages', async () => {
    const written = await logGovernanceAction('ECL_TEST' as any, 'ADMIN' as any, { n: 1 });
    const key = `${getGovernanceActionStorageKeyPattern()}${written.timestampUtc}.${written.recordSha256}`;
    expect(typeof wire.store.get(key)?.value).toBe('string');
    expect(wire.store.get(key)?.expireTime).toBeUndefined();
    for (let i = 0; i < 130; i++) {
      const rec = await logGovernanceAction('ECL_TEST' as any, 'ADMIN' as any, { n: i + 2 }, { nowISO: () => new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(), nowMs: () => Date.UTC(2026, 0, 1) + i * 1000 } as any);
      if (i % 2) { // rewrite half of them in the object form (a value the legacy API stored as a structured record)
        const k = `${getGovernanceActionStorageKeyPattern()}${rec.timestampUtc}.${rec.recordSha256}`;
        wire.store.set(k, { value: JSON.parse(wire.store.get(k)!.value as string) });
      }
    }
    wire.requests.length = 0;
    const listed = await listGovernanceActions(500);
    expect(listed).toHaveLength(131);
    expect(queries().length).toBe(2); // 131 > one page of 100
    expect(queries()[1].after).toBeDefined();
  });

  it('a failing page propagates (fail closed) rather than returning a partial list', async () => {
    for (let i = 0; i < 150; i++) wire.seedLegacy(`ecl.audit.actions.${i}.x`, 'not-a-record');
    await expect(listGovernanceActions(10)).rejects.toThrow(/FT_ECL_AUDIT_LOG_TAMPER_DETECTED|FT_ECL_AUDIT_LOG_READ_FAILED/);
  });
});
