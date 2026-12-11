/**
 * Snapshot lifecycle, domain layer (R77 owner decisions 1-3), SYNTHETIC data and keys only, fake ports only: BRANCH_PROVEN, no Jira call, no hosted proof.
 *  1. read-only comparison of unsigned snapshots (UNSIGNED_COMPARISON_ONLY, never restorable)
 *  2. the separate HISTORICAL-RECOVERY workflow (not reachable by raising the max age)
 *  3. the snapshot collector (flag OFF by default, admin only, payload-first / header-last, honest coverage, person-data quarantine, signed) end to end into the verifier and the C9 engine
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ctxOf } from '../../../support/r77/writeFakes.mts';
import { FIXTURES, C9_POLICY, C9_SEED, C9_OTHER_SEED, C9_KEY, C9_OTHER_KEY, c9HistoryEntry, FakeSnapshotStore, buildC9Parts, buildC9Snapshot, C9_SNAPSHOT, C9_SNAPSHOT_ID, C9_TENANT } from '../../../support/r77/governedFixtures.mts';
import { makeRig } from '../../../support/r77/governedHarness.mts';
import { scopeDigestOf } from '../../../../src/domain/enterprise/auditEvent';
import { derivePseudonym } from '../../../../src/domain/enterprise/actorRef';
import { configRestoreEngine, configRestoreSpec, RESTORE_DATASET_OF } from '../../../../src/domain/enterprise/writes/configRestore';
import { SNAPSHOT_MAX_AGE_CEILING_MS, descriptorDigestOf, loadAndVerifySnapshot, type SnapshotRecord, type SnapshotRequirement } from '../../../../src/domain/enterprise/writes/snapshotProvenance';
import { compareSnapshotToLive } from '../../../../src/domain/enterprise/writes/snapshotComparison';
import {
  HISTORICAL_CHECKS, HISTORICAL_RECOVERY_FLAG, assessAgainstLive, evaluateHistoricalRecovery, verifyHistoricalRecoveryOutcome, type HistoricalApproval, type HistoricalInput,
} from '../../../../src/domain/enterprise/writes/historicalRecovery';
import { COLLECTABLE_DATASETS, SNAPSHOT_COLLECTOR_FLAG, collectSnapshot, snapshotCollectorEnabled, type SnapshotSinkPort, type SnapshotSourcePort, type SourceDataset } from '../../../../src/domain/enterprise/writes/snapshotCollector';
import type { PortOutcome } from '../../../../src/domain/enterprise/writes/writePort';

const DAY = 86_400_000; const HOUR = 3_600_000; const NOW = Date.parse('2026-12-10T10:00:00Z');
const SCOPE_A = scopeDigestOf(C9_TENANT); const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const actor = (n: string) => derivePseudonym(`person-${n}`, { hmacSha256Hex: (m: string) => [...m].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).padStart(16, '0').repeat(4) });

describe('1. READ-ONLY comparison: unsigned snapshots are labelled and never restorable', () => {
  const parts = buildC9Parts({ sign: null }); const rec = parts.record; const refs = rec.datasets.flatMap((d) => d.objects);
  const liveOf = (f: (o: { ref: string; descriptorDigest: string }, k: number) => string | null | 'UNREADABLE') => Object.fromEntries(refs.map((o, k) => [o.ref, f(o, k)]));
  it('an unsigned snapshot compares as UNSIGNED_COMPARISON_ONLY with restorable false; MATCH, CONFLICT, ABSENT_LIVE, NOT_RECORDED and UNREADABLE are told apart', () => {
    const r = compareSnapshotToLive({ record: rec, tenantId: C9_TENANT, nowMs: NOW, live: { ...liveOf((o, k) => (k === 0 ? o.descriptorDigest : k === 1 ? 'f'.repeat(64) : k === 2 ? null : 'UNREADABLE')), 'C5_PERMISSION:scheme:99999': 'a'.repeat(64) } });
    expect(r).toMatchObject({ ok: true, restorable: false, provenance: 'UNSIGNED_COMPARISON_ONLY', summary: { MATCH: 1, CONFLICT: 1, ABSENT_LIVE: 1, NOT_RECORDED: 1, UNREADABLE: 0 } });
    expect(r.ok && r.note).toMatch(/can never be used to restore/); expect(JSON.stringify(r)).not.toMatch(/"restorable":true/);
    expect(compareSnapshotToLive({ record: rec, tenantId: C9_TENANT, nowMs: NOW, live: liveOf(() => 'UNREADABLE') })).toMatchObject({ summary: { UNREADABLE: 3 } });
  });
  it('the verifier used for restore still refuses the same unsigned snapshot: comparison never opens restoration', () => {
    const fx = FIXTURES[4]; const r = makeRig(fx); r.world.snapshots!.putParts(SCOPE_A, parts);
    return configRestoreEngine.propose(r.deps, ctxOf(1), { items: fx.items, context: { snapshotId: rec.snapshotId, snapshotDigest: rec.digest }, acknowledgeEffects: configRestoreEngine.effectsHash }).then((p) => expect(p).toMatchObject({ ok: false, code: 'SNAPSHOT_SIGNATURE_REQUIRED' }));
  });
  it('a signed snapshot is labelled by trust: SIGNED_TRUSTED_COMPARISON with a trusted fingerprint, SIGNED_UNTRUSTED_COMPARISON_ONLY without; an INVALID signature is refused, never downgraded to unsigned', () => {
    const live0 = liveOf((o) => o.descriptorDigest);
    expect(compareSnapshotToLive({ record: C9_SNAPSHOT, tenantId: C9_TENANT, nowMs: NOW, live: live0, trustedFingerprints: [C9_KEY.fingerprint] })).toMatchObject({ ok: true, provenance: 'SIGNED_TRUSTED_COMPARISON', restorable: false });
    expect(compareSnapshotToLive({ record: C9_SNAPSHOT, tenantId: C9_TENANT, nowMs: NOW, live: live0 })).toMatchObject({ ok: true, provenance: 'SIGNED_UNTRUSTED_COMPARISON_ONLY' });
    expect(compareSnapshotToLive({ record: C9_SNAPSHOT, tenantId: C9_TENANT, nowMs: NOW, live: live0, trustedFingerprints: [C9_OTHER_KEY.fingerprint] })).toMatchObject({ ok: true, provenance: 'SIGNED_UNTRUSTED_COMPARISON_ONLY' });
    const broken = { ...JSON.parse(JSON.stringify(C9_SNAPSHOT)), signature: { ...C9_SNAPSHOT.signature!, value: (C9_SNAPSHOT.signature!.value[0] === '0' ? '1' : '0') + C9_SNAPSHOT.signature!.value.slice(1) } };
    expect(compareSnapshotToLive({ record: broken, tenantId: C9_TENANT, nowMs: NOW, live: live0 })).toMatchObject({ ok: false, restorable: false, code: 'SNAPSHOT_SIGNATURE_INVALID' });
  });
  it('comparison refuses person data, another tenant, edited content, a future date and a snapshot beyond the 90-day retention ceiling; within the ceiling an old snapshot may be COMPARED (age is for restore, not comparison)', () => {
    const L = liveOf((o) => o.descriptorDigest); const cmp = (record: unknown, over: object = {}) => compareSnapshotToLive({ record, tenantId: C9_TENANT, nowMs: NOW, live: L, ...over });
    expect(cmp({ ...JSON.parse(JSON.stringify(rec)), accountId: 'x' })).toMatchObject({ ok: false, code: 'SNAPSHOT_CONTAINS_PERSON_DATA' });
    expect(cmp(buildC9Snapshot({ tenantId: 'tenant-B', sign: null }))).toMatchObject({ code: 'SNAPSHOT_CROSS_TENANT' });
    expect(cmp({ ...JSON.parse(JSON.stringify(rec)), collectedAtUtc: '2026-12-10T09:00:00Z' })).toMatchObject({ code: 'SNAPSHOT_DIGEST_MISMATCH' });
    expect(cmp(buildC9Snapshot({ sign: null, collectedAtUtc: iso(NOW + HOUR) }))).toMatchObject({ code: 'SNAPSHOT_FROM_FUTURE' });
    expect(cmp(buildC9Snapshot({ sign: null, collectedAtUtc: iso(NOW - SNAPSHOT_MAX_AGE_CEILING_MS - 1000) }))).toMatchObject({ code: 'SNAPSHOT_BEYOND_RETENTION_CEILING' });
    expect(cmp(buildC9Snapshot({ sign: null, collectedAtUtc: iso(NOW - 30 * DAY) }))).toMatchObject({ ok: true, restorable: false });
    expect(cmp(null)).toMatchObject({ code: 'SNAPSHOT_NOT_FOUND' }); expect(cmp({ nope: 1 })).toMatchObject({ code: 'SNAPSHOT_MALFORMED' });
  });
});

describe('2. HISTORICAL RECOVERY: a separate, flagged, independently approved, conflict-assessed workflow', () => {
  const OLD = iso(NOW - 30 * DAY); const parts = buildC9Parts({ collectedAtUtc: OLD, snapshotId: 'snap_00000000000000aa' }); const rec = parts.record;
  const reqs: SnapshotRequirement[] = rec.datasets.map((d) => ({ datasetId: d.datasetId, objects: d.objects.map((o) => ({ ref: o.ref, descriptorDigest: o.descriptorDigest })) }));
  const REQ = actor('requester'), APP = actor('approver');
  const allAbsent = Object.fromEntries(reqs.flatMap((q) => q.objects.map((o) => [o.ref, null])));
  const input = (o: Partial<HistoricalInput> = {}): HistoricalInput => ({ enabled: true, record: rec, tenantId: C9_TENANT, nowMs: NOW, policy: C9_POLICY, requirements: reqs, live: allAbsent, request: { requestedBy: REQ, requestedAtUtc: iso(NOW - 10 * 60_000), snapshotId: rec.snapshotId, snapshotDigest: rec.digest }, approval: null, ...o });
  const approvalFor = (over: Partial<HistoricalApproval> = {}): HistoricalApproval => { const a = evaluateHistoricalRecovery(input()); if (!a.ok || a.decision !== 'AWAITING_APPROVAL') throw new Error('assessment'); return { purpose: 'HISTORICAL_RECOVERY', approvedBy: APP, approvedAtUtc: iso(NOW - 5 * 60_000), snapshotId: rec.snapshotId, snapshotDigest: rec.digest, assessmentDigest: a.assessmentDigest, ...over }; };
  it('first the conflict assessment is produced (AWAITING_APPROVAL); only an approval bound to that assessment, snapshot and a different administrator authorises the plan, which is never executable here', () => {
    const w = evaluateHistoricalRecovery(input()); expect(w).toMatchObject({ ok: true, decision: 'AWAITING_APPROVAL', executable: false }); expect(w.ok && w.decision === 'AWAITING_APPROVAL' && w.assessment.every((l) => l.status === 'ABSENT_LIVE')).toBe(true);
    const ok = evaluateHistoricalRecovery(input({ approval: approvalFor() })); expect(ok).toMatchObject({ ok: true, decision: 'AUTHORISED_PLAN', executable: false, verification: expect.arrayContaining(['READ_BACK_EVERY_RESTORED_OBJECT', 'READ_BACK_DIGEST_EQUALS_SEALED_DIGEST']) });
    expect(ok.ok && ok.decision === 'AUTHORISED_PLAN' && ok.toRecreate.length).toBe(3); expect(ok.ok && ok.decision === 'AUTHORISED_PLAN' && ok.note).toMatch(/no executor exists/);
    const present = evaluateHistoricalRecovery(input({ live: { ...allAbsent, [reqs[0].objects[0].ref]: reqs[0].objects[0].descriptorDigest } })); expect(present).toMatchObject({ ok: true, decision: 'AWAITING_APPROVAL' });
  });
  it('REFUSED: flag off, invalid policy, unattributed requester, any CONFLICT, any UNREADABLE or unread live state, no approval from another administrator, wrong purpose, another snapshot, a stale assessment, an expired, future or pre-request approval, a bad TTL', () => {
    const r = (o: Partial<HistoricalInput>) => evaluateHistoricalRecovery(input(o)); const code = (o: Partial<HistoricalInput>) => { const v = r(o); return v.ok ? v.decision : v.code; };
    expect(code({ enabled: false })).toBe('HISTORICAL_RECOVERY_DISABLED'); expect(code({ policy: {} as any })).toBe('SNAPSHOT_POLICY_INVALID'); expect(code({ request: { ...input().request, requestedBy: { kind: 'NONE', ref: null } as any } })).toBe('HISTORICAL_REQUESTER_UNATTRIBUTED');
    const first = reqs[0].objects[0].ref; expect(code({ live: { ...allAbsent, [first]: 'f'.repeat(64) } })).toBe('HISTORICAL_CONFLICT'); expect(code({ live: { ...allAbsent, [first]: 'UNREADABLE' } })).toBe('HISTORICAL_LIVE_STATE_UNKNOWN');
    const partial = { ...allAbsent }; delete (partial as any)[first]; expect(code({ live: partial })).toBe('HISTORICAL_LIVE_STATE_UNKNOWN');
    const good = approvalFor(); expect(code({ approval: good })).toBe('AUTHORISED_PLAN');
    expect(code({ approval: { ...good, approvedBy: REQ } })).toBe('HISTORICAL_APPROVAL_NOT_INDEPENDENT'); expect(code({ approval: { ...good, approvedBy: { kind: 'SYSTEM_JOB', ref: null } as any } })).toBe('HISTORICAL_APPROVAL_NOT_INDEPENDENT');
    expect(code({ approval: { ...good, purpose: 'CONFIG_RESTORE' as any } })).toBe('HISTORICAL_APPROVAL_WRONG_PURPOSE'); expect(code({ approval: { ...good, snapshotId: 'snap_00000000000000bb' } })).toBe('HISTORICAL_APPROVAL_NOT_FOR_THIS_SNAPSHOT'); expect(code({ approval: { ...good, snapshotDigest: 'b'.repeat(64) } })).toBe('HISTORICAL_APPROVAL_NOT_FOR_THIS_SNAPSHOT');
    expect(code({ approval: { ...good, assessmentDigest: 'c'.repeat(64) } })).toBe('HISTORICAL_APPROVAL_STALE_ASSESSMENT');
    const early = { request: { ...input().request, requestedAtUtc: iso(NOW - 4 * HOUR) } }; expect(code({ ...early, approval: { ...good, approvedAtUtc: iso(NOW - 2 * HOUR) } })).toBe('HISTORICAL_APPROVAL_EXPIRED'); expect(code({ approval: { ...good, approvedAtUtc: iso(NOW + 60_000) } })).toBe('HISTORICAL_APPROVAL_TIME_INVALID'); expect(code({ approval: { ...good, approvedAtUtc: iso(NOW - 20 * 60_000) } })).toBe('HISTORICAL_APPROVAL_TIME_INVALID');
    expect(code({ approval: { ...good, approvedAtUtc: 'x' } })).toBe('HISTORICAL_APPROVAL_TIME_INVALID'); for (const t of [0, 1000, 25 * HOUR, 1.5]) expect(code({ approval: good, approvalTtlMs: t })).toBe('HISTORICAL_APPROVAL_TTL_INVALID'); expect(code({ ...early, approval: { ...good, approvedAtUtc: iso(NOW - 2 * HOUR) }, approvalTtlMs: 3 * HOUR })).toBe('AUTHORISED_PLAN');
  });
  it('the SAME provenance is required as for a normal restore: unsigned, wrong signer, revoked key, other tenant/environment, partial coverage, beyond the 90-day ceiling and an unrecorded object are all refused', () => {
    const code = (record: unknown, o: Partial<HistoricalInput> = {}) => { const v = evaluateHistoricalRecovery(input({ record, ...o })); return v.ok ? v.decision : v.code; };
    const old = (over: object) => buildC9Parts({ collectedAtUtc: OLD, snapshotId: rec.snapshotId, ...over }).record; const req = (r: SnapshotRecord) => ({ request: { ...input().request, snapshotDigest: r.digest } });
    for (const [over, want] of [[{ sign: null }, 'SNAPSHOT_SIGNATURE_REQUIRED'], [{ sign: { seedHex: C9_OTHER_SEED, generation: 1 } }, 'SNAPSHOT_SIGNER_UNTRUSTED'], [{ environment: 'production' }, 'SNAPSHOT_ENVIRONMENT_MISMATCH'], [{ tenantId: 'tenant-B' }, 'SNAPSHOT_CROSS_TENANT'], [{ coverage: { fields: 'PARTIAL' } }, 'SNAPSHOT_COVERAGE_INCOMPLETE'], [{ collectedAtUtc: iso(NOW - 91 * DAY) }, 'SNAPSHOT_BEYOND_RETENTION_CEILING']] as const) { const r = old(over); expect(code(r, req(r)), JSON.stringify(over)).toBe(want); }
    expect(code(rec, { policy: { ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_KEY, { revokedAtUtc: iso(NOW - 40 * DAY), revocationReason: 'compromise' })] } })).toBe('SNAPSHOT_KEY_REVOKED');
    const later = { policy: { ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_KEY, { revokedAtUtc: iso(NOW - 20 * DAY), revocationReason: 'rotation' })] } }; expect(code(rec, later)).toBe('AWAITING_APPROVAL');   // later-revoked key: refused by C9, allowed here (fresh approval still required)
    const strict = { policy: { ...C9_POLICY, keyHistory: [c9HistoryEntry(C9_KEY, { revokedAtUtc: iso(NOW - 20 * DAY), revocationReason: 'compromise', revocationStrict: true })] } }; expect(code(rec, strict)).toBe('SNAPSHOT_KEY_REVOKED');
    const dropped = old({ dropRef: reqs[0].objects[0].ref }); expect(code(dropped, req(dropped))).toBe('SNAPSHOT_OBJECT_NOT_RECORDED'); expect(code(null)).toBe('SNAPSHOT_NOT_FOUND');
  });
  it('NOT REACHABLE by raising the maximum age: C9 refuses a 30-day snapshot even under the 90-day ceiling policy, and configRestore never imports the historical workflow; the historical path is exactly the production check list with only the age check replaced', async () => {
    const fx = FIXTURES[4]; const r = makeRig(fx); r.world.port.snapshotPolicy = { ...C9_POLICY, maxAgeMs: SNAPSHOT_MAX_AGE_CEILING_MS }; r.world.snapshots!.putParts(SCOPE_A, buildC9Parts({ collectedAtUtc: OLD }));
    const old = buildC9Parts({ collectedAtUtc: OLD }).record; r.world.snapshots!.rows.clear(); r.world.snapshots!.putParts(SCOPE_A, buildC9Parts({ collectedAtUtc: OLD }));
    expect(await configRestoreEngine.propose(r.deps, ctxOf(1), { items: fx.items, context: { snapshotId: old.snapshotId, snapshotDigest: old.digest }, acknowledgeEffects: configRestoreEngine.effectsHash })).toMatchObject({ ok: false, code: 'SNAPSHOT_REQUIRES_HISTORICAL_RECOVERY' });
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/configRestore.ts'), 'utf8'); expect(src).not.toMatch(/historicalRecovery|evaluateHistoricalRecovery/);
    expect(HISTORICAL_CHECKS.map((c) => c.id)).toEqual(['PERSON_DATA', 'TENANT_BINDING', 'ENVIRONMENT_BINDING', 'DIGEST_CONTENT', 'DIGEST_AS_PLANNED', 'SNAPSHOT_ID', 'SIGNATURE', 'KEY_STANDING', 'MAX_AGE', 'NOT_FUTURE', 'COVERAGE_COMPLETE', 'OBJECT_RECORDED', 'DESCRIPTOR_MATCH', 'DEPENDENCIES_RECORDED']);
    expect(HISTORICAL_RECOVERY_FLAG).toBe('ENTERPRISE_HISTORICAL_RECOVERY'); expect(HISTORICAL_RECOVERY_FLAG).not.toBe(configRestoreSpec.flag);
    expect(src).not.toMatch(/requireSignature/);
  });
  it('outcome verification: only a read-back of every object with exactly the sealed digest counts as recovered; assessment is stable and order-independent', () => {
    const want = reqs.flatMap((q) => q.objects); const ok = Object.fromEntries(want.map((o) => [o.ref, o.descriptorDigest]));
    expect(verifyHistoricalRecoveryOutcome(want, ok)).toEqual({ verified: true, failures: [] });
    expect(verifyHistoricalRecoveryOutcome(want, { ...ok, [want[0].ref]: null }).failures).toEqual([{ ref: want[0].ref, reason: 'STILL_ABSENT' }]);
    expect(verifyHistoricalRecoveryOutcome(want, { ...ok, [want[1].ref]: 'f'.repeat(64) }).failures).toEqual([{ ref: want[1].ref, reason: 'DIGEST_DIFFERS' }]);
    expect(verifyHistoricalRecoveryOutcome(want, { ...ok, [want[2].ref]: 'UNREADABLE' }).failures[0].reason).toBe('NOT_READ_BACK'); expect(verifyHistoricalRecoveryOutcome(want, {}).verified).toBe(false); expect(verifyHistoricalRecoveryOutcome([], {}).verified).toBe(false);
    expect(assessAgainstLive([...reqs].reverse(), allAbsent)).toEqual(assessAgainstLive(reqs, allAbsent));
  });
});

describe('3. COLLECTOR: default OFF, administrator only, payload-first / header-last, honest coverage, person-data quarantine, signed', () => {
  const n = configRestoreSpec.normalise({ items: FIXTURES[4].items, context: { snapshotId: C9_SNAPSHOT_ID, snapshotDigest: 'a'.repeat(64) } }); if ('code' in n) throw new Error(n.code);
  const byDs = new Map<string, { ref: string; descriptor: unknown }[]>(); for (const it of n.items) { const c = it.change as unknown as { component: keyof typeof RESTORE_DATASET_OF; inner: unknown }; const ds = RESTORE_DATASET_OF[c.component]; byDs.set(ds, [...(byDs.get(ds) ?? []), { ref: it.ref, descriptor: c.inner }]); }
  const AT = '2026-12-10T08:00:00Z';
  class Src implements SnapshotSourcePort {
    reads: string[] = []; over: Record<string, PortOutcome<SourceDataset> | 'THROW'> = {}; extra: Record<string, { ref: string; descriptor: unknown }[]> = {}; complete = true; at: Record<string, string> = {};
    async readDataset(id: string): Promise<PortOutcome<SourceDataset>> { this.reads.push(id); const o = this.over[id]; if (o === 'THROW') throw new Error('x'); if (o) return o; if (!byDs.has(id)) return { status: 'NOT_FOUND' }; return { status: 'OK', value: { complete: this.complete, collectedAtUtc: this.at[id] ?? AT, objects: [...byDs.get(id)!, ...(this.extra[id] ?? [])] } }; }
  }
  class Sink implements SnapshotSinkPort { order: string[] = []; payloads = new Map<string, unknown>(); chunks = new Map<number, string>(); manifest: unknown = null; header: SnapshotRecord | null = null; failAt: 'payload' | 'manifest' | 'header' | null = null; exists: 'payload' | 'manifest' | 'header' | null = null;
    async putChunk(_s: string, _i: string, index: number, text: string) { if (this.exists === 'payload') return 'EXISTS' as const; if (this.failAt === 'payload') return 'ERROR' as const; this.order.push('c'); this.chunks.set(index, text); for (const it of JSON.parse(text).items) this.payloads.set(it.ref, { ref: it.ref, descriptor: it.descriptor }); return 'CREATED' as const; }
    async putManifest(_s: string, _i: string, m: unknown) { if (this.exists === 'manifest') return 'EXISTS' as const; if (this.failAt === 'manifest') return 'ERROR' as const; this.order.push('m'); this.manifest = m; return 'CREATED' as const; }
    async putHeader(_s: string, _i: string, r: SnapshotRecord) { if (this.exists === 'header') return 'EXISTS' as const; if (this.failAt === 'header') return 'ERROR' as const; this.order.push('h'); this.header = r; return 'CREATED' as const; } }
  const DS = ['fields', 'permissionSchemes', 'projectRoleActors'];
  const go = (o: Partial<Parameters<typeof collectSnapshot>[0]> = {}, src = new Src(), sink = new Sink()) => collectSnapshot({ enabled: true, isAdministrator: true, tenantId: C9_TENANT, environment: 'staging', runId: 'run_collect_1', snapshotId: C9_SNAPSHOT_ID, datasets: DS, source: src, sink, signer: { seedHex: C9_SEED, generation: 1 }, ...o });
  it('flag default OFF (exact "true" only), administrator required, dataset allow-list closed (no membership, no counts of people, no licence)', async () => {
    expect(snapshotCollectorEnabled({})).toBe(false); expect(snapshotCollectorEnabled({ [SNAPSHOT_COLLECTOR_FLAG]: 'TRUE' })).toBe(false); expect(snapshotCollectorEnabled({ [SNAPSHOT_COLLECTOR_FLAG]: 'true' })).toBe(true);
    const src = new Src(), sink = new Sink(); expect(await go({ enabled: false }, src, sink)).toMatchObject({ ok: false, code: 'SNAPSHOT_COLLECTOR_DISABLED' }); expect(await go({ isAdministrator: false }, src, sink)).toMatchObject({ code: 'ADMINISTRATOR_REQUIRED' });
    for (const d of [[], ['fields', 'fields'], ['groupMemberCounts'], ['auditLogSummary'], ['licence'], ['members'], ['projectRoleMembers'], ['nope']]) expect(await go({ datasets: d }, src, sink)).toMatchObject({ code: 'DATASET_NOT_COLLECTABLE' });
    expect(src.reads).toEqual([]); expect(sink.order).toEqual([]); expect(COLLECTABLE_DATASETS).toEqual(expect.arrayContaining(DS)); expect(COLLECTABLE_DATASETS).not.toContain('groupMemberCounts');
  });
  it('a complete collection writes every payload CHUNK first, then the manifest, and the signed header LAST; the result verifies against the production verifier, restorable true', async () => {
    const src = new Src(), sink = new Sink(); const r = await go({}, src, sink); expect(r).toMatchObject({ ok: true, provenance: 'SIGNED', restorable: true, objectsStored: 3, quarantinedForPersonData: 0, coverage: { fields: 'COMPLETE', permissionSchemes: 'COMPLETE', projectRoleActors: 'COMPLETE' }, collectedAtUtc: AT });
    expect(sink.order).toEqual(['c', 'm', 'h']); expect(sink.header!.payloadManifest).toMatchObject({ digest: (sink.manifest as any).digest, objectCount: 3, chunkCount: 1 }); expect(r.ok && r.payload).toMatchObject({ chunkCount: 1, manifestDigest: (sink.manifest as any).digest }); expect(sink.header!.signature).toBeDefined(); expect(sink.header!.environment).toBe('staging'); expect(sink.header!.tenantScope).toBe(SCOPE_A);
    const store = new FakeSnapshotStore(); store.put(SCOPE_A, C9_SNAPSHOT_ID, sink.header, sink.payloads as Map<string, unknown>);
    const reqs = sink.header!.datasets.map((d) => ({ datasetId: d.datasetId, objects: d.objects.map((o) => ({ ref: o.ref, descriptorDigest: o.descriptorDigest })) }));
    expect(await loadAndVerifySnapshot(store, { tenantId: C9_TENANT, snapshotId: C9_SNAPSHOT_ID, snapshotDigest: sink.header!.digest, nowMs: NOW, policy: C9_POLICY, requirements: reqs })).toMatchObject({ ok: true, evidence: { provenance: 'SIGNED_TRUSTED' } });
    expect(JSON.stringify([...sink.payloads.values()])).not.toMatch(/@|accountId/);
  });
  it('end to end through C9: collected snapshot -> C9 proposal succeeds; the same collection UNSIGNED is comparison-only and C9 refuses it', async () => {
    const fx = FIXTURES[4];
    for (const [signer, want] of [[{ seedHex: C9_SEED, generation: 1 }, true], [undefined, false]] as const) {
      const sink = new Sink(); const r = await go({ signer }, new Src(), sink); expect(r.ok && r.restorable).toBe(want); const rr = makeRig(fx); rr.world.snapshots!.rows.clear(); rr.world.snapshots!.put(SCOPE_A, C9_SNAPSHOT_ID, sink.header, sink.payloads as Map<string, unknown>);
      const p = await configRestoreEngine.propose(rr.deps, ctxOf(1), { items: fx.items, context: { snapshotId: C9_SNAPSHOT_ID, snapshotDigest: sink.header!.digest }, acknowledgeEffects: configRestoreEngine.effectsHash });
      expect(p.ok).toBe(want); if (!p.ok) expect(p.code).toBe('SNAPSHOT_SIGNATURE_REQUIRED');
    }
  });
  it('honest coverage: forbidden read -> NOT_PERMITTED, failed/missing/throwing read -> UNKNOWN, incomplete source -> PARTIAL; a snapshot with no readable dataset is not created; the snapshot is dated by the OLDEST dataset', async () => {
    const src = new Src(); src.over = { fields: { status: 'FORBIDDEN' }, permissionSchemes: 'THROW' }; const sink = new Sink(); const r = await go({}, src, sink);
    expect(r).toMatchObject({ ok: true, coverage: { fields: 'NOT_PERMITTED', permissionSchemes: 'UNKNOWN', projectRoleActors: 'COMPLETE' }, objectsStored: 1 });
    const s2 = new Src(); s2.over = { fields: { status: 'ERROR', transient: true }, permissionSchemes: { status: 'NOT_FOUND' }, projectRoleActors: { status: 'RATE_LIMITED', retryAfterSec: 5 } }; const k2 = new Sink(); expect(await go({}, s2, k2)).toMatchObject({ ok: false, code: 'NO_DATASET_READABLE' }); expect(k2.order).toEqual([]);
    const s3 = new Src(); s3.complete = false; expect(await go({}, s3)).toMatchObject({ ok: true, coverage: { fields: 'PARTIAL', permissionSchemes: 'PARTIAL', projectRoleActors: 'PARTIAL' } });
    const s4 = new Src(); s4.at = { permissionSchemes: '2026-12-10T03:00:00Z' }; expect(await go({}, s4)).toMatchObject({ ok: true, collectedAtUtc: '2026-12-10T03:00:00Z' });
    const s5 = new Src(); s5.at = { fields: 'yesterday' }; expect(await go({}, s5)).toMatchObject({ ok: false, code: 'SOURCE_TIME_INVALID' });
  });
  it('PERSON DATA: an object whose descriptor holds an account id, an e-mail address or a person-named key is QUARANTINED (never stored), its dataset becomes PARTIAL and cannot be restored from; membership is not collectable', async () => {
    const src = new Src(); src.extra = { fields: [{ ref: 'C2_FIELD:field:customfield_10009', descriptor: { fieldId: 'customfield_10009', note: 'someone@example.com' } }, { ref: 'C2_FIELD:field:customfield_10010', descriptor: { fieldId: 'customfield_10010', accountId: 'x' } }, { ref: 'C2_FIELD:field:557058:6f1e7a9c-1b2d-4c3e-8f4a-5b6c7d8e9f01', descriptor: { fieldId: 'customfield_10011' } }] };
    const sink = new Sink(); const r = await go({}, src, sink); expect(r).toMatchObject({ ok: true, quarantinedForPersonData: 3, coverage: { fields: 'PARTIAL', permissionSchemes: 'COMPLETE' }, objectsStored: 3 });
    expect(JSON.stringify([...sink.payloads.keys(), ...sink.payloads.values(), sink.header])).not.toMatch(/someone@example|accountId|557058/);
    const store = new FakeSnapshotStore(); store.put(SCOPE_A, C9_SNAPSHOT_ID, sink.header, sink.payloads as Map<string, unknown>);
    const reqs = sink.header!.datasets.map((d) => ({ datasetId: d.datasetId, objects: d.objects.map((o) => ({ ref: o.ref, descriptorDigest: o.descriptorDigest })) }));
    expect(await loadAndVerifySnapshot(store, { tenantId: C9_TENANT, snapshotId: C9_SNAPSHOT_ID, snapshotDigest: sink.header!.digest, nowMs: NOW, policy: C9_POLICY, requirements: reqs })).toMatchObject({ ok: false, code: 'SNAPSHOT_COVERAGE_INCOMPLETE', detail: 'fields:PARTIAL' });
    const bad = new Src(); bad.extra = { fields: [{ ref: 'bad ref!', descriptor: {} }, { ref: 'C2_FIELD:ok', descriptor: undefined as any }, { ref: 'C2_FIELD:ok2', descriptor: () => 1 as any }] }; expect(await go({}, bad)).toMatchObject({ ok: true, coverage: { fields: 'PARTIAL' }, objectsStored: 3 });
  });
  it('store failures fail closed: a payload or header write error, or an id already in use, aborts with no header ever written after a failure; an interrupted run never leaves a header', async () => {
    for (const failAt of ['payload', 'manifest', 'header'] as const) { const sink = new Sink(); sink.failAt = failAt; expect(await go({}, new Src(), sink)).toMatchObject({ ok: false, code: 'SNAPSHOT_STORE_UNAVAILABLE', detail: failAt === 'payload' ? 'PAYLOAD' : failAt === 'manifest' ? 'MANIFEST' : 'HEADER' }); if (failAt !== 'header') expect(sink.header).toBeNull(); }
    for (const e of ['payload', 'manifest', 'header'] as const) { const sink = new Sink(); sink.exists = e; expect(await go({}, new Src(), sink)).toMatchObject({ ok: false, code: 'SNAPSHOT_ID_IN_USE' }); }
    const bad = await go({ snapshotId: 'bad id' }); expect(bad).toMatchObject({ ok: false }); const t = await go({ environment: 'dev' as any }); expect(t).toMatchObject({ ok: false });
  });
  it('the collector reads only; it imports no Forge module, no clock, no restore engine and holds no key material', () => {
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/writes/snapshotCollector.ts'), 'utf8');
    expect(src).not.toMatch(/from '@forge|Date\.now|new Date\(\)|createSign|privateKey|process\.env|governedWriteEngine/); expect(descriptorDigestOf(SCOPE_A, 'r', {})).toMatch(/^[0-9a-f]{64}$/);
  });
});
