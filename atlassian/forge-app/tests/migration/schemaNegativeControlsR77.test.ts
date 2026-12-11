/**
 * MIGRATION NEGATIVE CONTROLS (R77, D14 transition preparation). The existing migration tests prove that 3.0.x records READ BACK unchanged (existing_data_compat, upgrade/v300_*). These controls prove the other
 * direction: what the shipped readers do with data they must NOT interpret. Evidence class LOCAL_PROVEN (pure validators + the simulated platform).
 *   1. UNKNOWN SCHEMA VERSION   a record stamped with a version the reader does not know is refused (never coerced, never "best effort" read), for every versioned family below.
 *   2. PARTIAL LEGACY DATA      a record with a field removed, an extra field, a wrong type, a truncated or hash-tampered body is refused, and positive controls prove the intact record IS accepted.
 *   3. DOWNGRADE REFUSAL        the previous bundle meeting data written by a NEWER bundle is modelled as a record stamped schemaVersion 2 in a REAL stored position: the shipped resolvers answer a bounded refusal and the
 *                               stored record is left byte-for-byte as found (the older code never "repairs" it by overwriting). There is NO downgrade path in the product: the platform deploys forward only.
 * Not claimed: that a hosted Forge rollback behaves this way (UNVERIFIED; needs the owner-run non-production validation).
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../support/scale/index.mts')).forgeKvsMock(() => H.world));
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { storeBytes, diffBytes } from '../upgrade/fixtures/seed.mts';
import { controlRecordKey } from '../../src/domain/enterprise/storageKeys';
import { validateFlagsRecord } from '../../src/infra/enterprise/jobEntityStore';
import { createBaselineEntry, validateBaselineEntry, createAckEntry, validateAckEntry } from '../../src/domain/enterprise/changes/changesSinceReview';
import { createViewsEntry, validateViewsEntry } from '../../src/domain/enterprise/inventory/views';
import { parseJobRecord } from '../../src/domain/enterprise/jobRecord';

const HEX = 'a'.repeat(64); const T = '2026-12-01T10:00:00.000Z';
const baseline = () => createBaselineEntry({ seq: 1, runId: 'run-1', runContentHash: HEX, collectedAtUtc: T, designatedAtUtc: T }, null);
const ack = () => createAckEntry({ seq: 1, baselineSeq: 1, baselineRunId: 'run-1', toRunId: 'run-2', driftHash: HEX, itemCount: 3, reasonCode: 'EXPECTED_CHANGE' as never, note: null, acknowledgedAtUtc: T }, null);
const views = () => createViewsEntry({ seq: 1, views: [{ name: 'Quarterly review', reviews: ['health', 'access'] }], savedAtUtc: T }, null);
const flags = () => ({ schemaVersion: 1, version: 1, collectionEnabled: true, scheduleEnabled: false, maxPointsPerHour: null });
const jobRec = () => ({ schemaVersion: 1, runId: 'run-1', snapshotId: 'snap-1', job: { state: 'COMMITTED', jobId: 'run-1', expectedDatasets: [] } });

interface Family { /** true: the reader ignores unknown extra fields by design (forward-compatible read; the field is not part of the record hash and is never interpreted) */ tolerantToExtra?: boolean; name: string; make: () => Record<string, any>; accepts: (v: unknown) => boolean; versionField: string; requiredKeys: string[] }
const FAMILIES: Family[] = [
  { name: 'review baseline (changes since review)', make: baseline, accepts: (v) => validateBaselineEntry(v) !== null, versionField: 'schemaVersion', requiredKeys: ['kind', 'seq', 'runId', 'runContentHash', 'collectedAtUtc', 'designatedAtUtc', 'previous', 'contentHash'] },
  { name: 'drift acknowledgement', make: ack, accepts: (v) => validateAckEntry(v) !== null, versionField: 'schemaVersion', requiredKeys: ['kind', 'seq', 'baselineSeq', 'toRunId', 'driftHash', 'itemCount', 'reasonCode', 'acknowledgedAtUtc', 'previous', 'contentHash', 'note', 'noteRedactedAtUtc'] },
  { tolerantToExtra: true, name: 'saved review views', make: views as never, accepts: (v) => validateViewsEntry(v) !== null, versionField: 'schemaVersion', requiredKeys: ['seq', 'views', 'savedAtUtc', 'previous', 'contentHash'] },
  { name: 'collection flags (control record)', make: flags, accepts: (v) => validateFlagsRecord(v).ok === true, versionField: 'schemaVersion', requiredKeys: ['version', 'collectionEnabled', 'scheduleEnabled', 'maxPointsPerHour'] },
  { tolerantToExtra: true, name: 'publication job record', make: jobRec, accepts: (v) => parseJobRecord(v, 'run-1') !== null, versionField: 'schemaVersion', requiredKeys: ['runId', 'snapshotId', 'job'] },
];
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

describe.each(FAMILIES)('$name', (f) => {
  it('POSITIVE CONTROL: the intact record is accepted (so every refusal below is the schema guard, not a broken fixture)', () => { expect(f.accepts(f.make())).toBe(true); });
  it.each([[2], [3], [0], [-1], [1.5], ['1'], [null], [true], [Number.MAX_SAFE_INTEGER], [undefined]])('1. unknown schema version %j is refused', (v) => {
    const r = clone(f.make()); if (v === undefined) delete r[f.versionField]; else r[f.versionField] = v as never;
    expect(f.accepts(r)).toBe(false);
  });
  it('2. partial legacy data: removing ANY single required field is refused', () => {
    const bad: string[] = [];
    for (const k of f.requiredKeys) { const r = clone(f.make()); delete r[k]; if (f.accepts(r)) bad.push(k); }
    expect(bad).toEqual([]);
  });
  it('2. an unknown extra field (refused, or ignored by the two tolerant readers), an empty object, null, an array and a string are refused', () => {
    expect(f.accepts({ ...clone(f.make()), futureField: 1 }), 'extra field').toBe(f.tolerantToExtra === true);   // pinned: the two tolerant readers ignore it, every other reader refuses it
    for (const junk of [{}, null, undefined, [], 'x', 7, true, [f.make()]]) expect(f.accepts(junk), JSON.stringify(junk)).toBe(false);
  });
});

describe('2. tampering and truncation of hashed records', () => {
  it.each([['review baseline', baseline, validateBaselineEntry], ['drift acknowledgement', ack, validateAckEntry], ['saved views', views, validateViewsEntry]] as const)('%s: a changed content byte, a hash from another record and a truncated hash are refused', (_n, make, validate) => {
    const e: any = clone((make as () => unknown)()); expect(validate(e)).not.toBeNull();
    const flip = clone(e); flip.contentHash = (flip.contentHash[0] === 'a' ? 'b' : 'a') + flip.contentHash.slice(1); expect(validate(flip)).toBeNull();
    const cut = clone(e); cut.contentHash = cut.contentHash.slice(0, 40); expect(validate(cut)).toBeNull();
    const body = clone(e); body.seq = body.seq + 1; expect(validate(body)).toBeNull();
  });
});

describe('3. downgrade refusal: a record written by a NEWER bundle meets the shipped resolvers', () => {
  const world = () => { const a = makeAcceptance({ identity: 'OFF', tenant: customSpec('small', { name: 'downgrade', users: 10, projects: 2, hiddenFromApp: 0, schemes: 1, shortPageRate: 0 }) as never }); H.world = a.rt.world; return a; };
  const who = { accountId: 'SYN_admin' };
  const stamp = (a: any, version: unknown) => { const w: any = a.rt.world; const key = controlRecordKey('flags'); const raw = w.kvs.entityRaw('ftjob', key); w.kvs.kvs.entity('ftjob').set(key, { ...raw, record: { ...raw.record, schemaVersion: version } }); return { key, w }; };

  it.each([[2], [99], ['2'], [null]])('flags stamped schemaVersion %j: reads and writes are refused with a bounded envelope, nothing is overwritten, and the record is byte-identical afterwards', async (v) => {
    const a = world(); expect((await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who)).ok).toBe(true);
    const { key, w } = stamp(a, v); const rawBefore = JSON.stringify(w.kvs.entityRaw('ftjob', key)); const before = storeBytes(w);
    for (const k of ['ft_getCollectionStatus_v1', 'ft_getCollectionPreflight_v1', 'ft_getFirstRunGuide_v1']) {
      const r = await a.call(k, {}, who); expect(r, k).toMatchObject({ ok: false, status: 'ERROR' }); expect(String(r.debugCode ?? ''), k).toMatch(/^[A-Za-z0-9_]{3,64}$/);   // bounded; no stack, no record content
      expect(JSON.stringify(r), k).not.toMatch(/schemaVersion|FLAGS_SCHEMA_VERSION|STORED_FLAGS_CORRUPT/);   // the internal reason is not leaked to the client
      // R77-L4: a record from a NEWER schema is a PERSISTENT condition: typed, not retryable, never worded as a temporary outage, with recovery guidance (update the app; do not delete data)
      expect(r, k).toMatchObject({ code: 'STORED_SCHEMA_INCOMPATIBLE', debugCode: 'STORED_SCHEMA_INCOMPATIBLE', retryable: false });
      expect(`${r.reason} ${r.nextStep}`, k).not.toMatch(/temporarily unavailable|try again shortly|Please try again/i); expect(r.reason, k).toMatch(/newer version/); expect(r.nextStep, k).toMatch(/update the app/i); expect(r.nextStep, k).toMatch(/Do not delete data/);
    }
    for (const change of [{ expectedVersion: 1, scheduleEnabled: false }, { expectedVersion: 1, collectionEnabled: false }, { expectedVersion: 0, scheduleEnabled: true }]) {
      expect(await a.call('ft_setCollectionFlags_v1', change, who), JSON.stringify(change)).toMatchObject({ ok: false, code: 'STORED_SCHEMA_INCOMPATIBLE', retryable: false });   // R77-L4
    }
    expect(JSON.stringify(w.kvs.entityRaw('ftjob', key)), 'the newer record is left exactly as found').toBe(rawBefore);
    expect(diffBytes(before, storeBytes(w)).changed).toEqual([]);
  });
  it('NEGATIVE CONTROL: the same record at schemaVersion 1 is read and written normally (the refusal is caused by the version, nothing else)', async () => {
    const a = world(); expect((await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who)).ok).toBe(true);
    stamp(a, 1); expect((await a.call('ft_getCollectionStatus_v1', {}, who)).ok).toBe(true);
    expect((await a.call('ft_setCollectionFlags_v1', { expectedVersion: 1, scheduleEnabled: false }, who)).ok).toBe(true);
  });
  it('a partial legacy flags record (missing field, extra field, wrong type) is refused the same way, never completed with defaults', async () => {
    for (const mutate of [(r: any) => { delete r.scheduleEnabled; }, (r: any) => { r.extra = 1; }, (r: any) => { r.collectionEnabled = 'yes'; }, (r: any) => { r.version = -1; }]) {
      const a = world(); await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who);
      const w: any = a.rt.world; const key = controlRecordKey('flags'); const raw = w.kvs.entityRaw('ftjob', key); const rec = clone(raw.record); mutate(rec);
      w.kvs.kvs.entity('ftjob').set(key, { ...raw, record: rec }); const before = JSON.stringify(w.kvs.entityRaw('ftjob', key));
      const r = await a.call('ft_getCollectionStatus_v1', {}, who); expect(r).toMatchObject({ ok: false, status: 'ERROR' });
      // NEGATIVE CONTROL for R77-L4: only an unknown SCHEMA VERSION is typed STORED_SCHEMA_INCOMPATIBLE; a damaged record keeps the generic envelope (it is not the "newer bundle" condition, and the advice to update the app would be wrong)
      expect(r.debugCode).not.toBe('STORED_SCHEMA_INCOMPATIBLE'); expect(r.code).toBeUndefined();
      expect(JSON.stringify(w.kvs.entityRaw('ftjob', key))).toBe(before);
    }
  });
});
