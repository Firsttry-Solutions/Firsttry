/**
 * configSnapshotsModule (R77, owner decision 3: verified snapshot collection, durable storage, trusted restoration signatures, explicit environment binding). Administrator-only, DEFAULT OFF behind the existing
 * flag ENTERPRISE_SNAPSHOT_COLLECTOR (exact 'true'): with the flag off no key is read, no Jira call is made and nothing is written. Three keys over the existing domain (snapshotCollector.ts, snapshotProvenance.ts):
 *
 *  ft_collectConfigSnapshot_v1 ADMIN COLLECT       {clientRequestId, datasets?}  one bounded collection: payloads first, the (signed when a signer is injected) header last, create-only, tenant-scoped.
 *  ft_listConfigSnapshots_v1   ADMIN VIEW_EVIDENCE {}                            the stored snapshots' listing entries (id, time, digest, claimed provenance). NOT a verification.
 *  ft_verifyConfigSnapshot_v1  ADMIN VIEW_EVIDENCE {snapshotId}                  READS BACK the whole stored payload set (manifest, every chunk: byte length, sha256, dataset hash, per-object digests against the sealed header) and runs the restore's own
 *                                                                                provenance checks (tenant, application, environment, digest, signature of a TRUSTED key, key standing, age, coverage, payload digests). A payload failure is a typed refusal.
 *  ft_previewConfigSnapshotRestore_v1 ADMIN VIEW_EVIDENCE {snapshotId}           a DRY-RUN restore preview (snapshotRestorePreview.ts): the verified payload against a read-only read of the live configuration, through the existing comparison engine.
 *                                                                                NOT_COMPARABLE is never "no change". It answers the recovery state (ELIGIBLE / SIGNATURE_MISSING / KEY_REVOKED / EXPIRED / ENVIRONMENT_MISMATCH / ...) and ALWAYS executable:false, BLOCKED_BY_PERMISSION_DECISION.
 *
 * SOURCE: the existing inventory collector's saved fields and the saved extended datasets, plus bounded read-only GETs of permission schemes and project roles through the existing extended read port (snapshotJiraSource.ts).
 * No Jira WRITE, no manifest or scope change: the restore capability stays BLOCKED_BY_PERMISSION_DECISION. Person data is quarantined or counted-and-dropped before storage; group membership is never read.
 * ENVIRONMENT BINDING is explicit: the label ENTERPRISE_SIGNING_ENVIRONMENT (staging | production) is bound into every snapshot and compared on verify; an unlabelled deployment collects and verifies nothing (SIGNING_ENVIRONMENT_UNSET).
 * TRUST: the trusted fingerprint set and the key history are INJECTED (`trust`). The production module injects NONE (trust source = OWNER_DECISION_REQUIRED, docs/enterprise/WRITE_CAPABILITY_CONFIG_RESTORE_R77.md), so
 * verification in production answers TRUST_SOURCE_NOT_CONFIGURED and collection stores UNSIGNED_COMPARISON_ONLY snapshots (no signing key exists or is configured anywhere in this repository); only tests inject a synthetic key.
 */
import { scopeDigestOf } from '../../../domain/enterprise/auditEvent';
import { sha256Hex } from '../../../domain/enterprise/canonical';
import { SIGNING_ENVIRONMENT_VAR, parseSigningEnvironment } from '../../../domain/enterprise/signingEnvironment';
import { COLLECTABLE_DATASETS, SNAPSHOT_COLLECTOR_FLAG, collectSnapshot, snapshotCollectorEnabled, type SnapshotSourcePort } from '../../../domain/enterprise/writes/snapshotCollector';
import { parseRecord, loadAndVerifySnapshot, type SnapshotPolicy, type SnapshotRequirement } from '../../../domain/enterprise/writes/snapshotProvenance';
import { RESTORE_STATE_ROWS, liveDatasetReadOf, previewRestore, restoreStateOfCode } from '../../../domain/enterprise/writes/snapshotRestorePreview';
import { RESTORE_DATASET_OF } from '../../../domain/enterprise/writes/configRestore';
import { MAX_STORED_SNAPSHOTS, createKvConfigSnapshotStore, createSavedExtendedDatasetsSource } from '../../../infra/enterprise/configSnapshotStore';
import { composeSources, createJiraSnapshotSource, type SnapshotReadPort } from '../../../infra/enterprise/snapshotJiraSource';
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';

type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });

/** What an injected trust configuration provides. Production provides NONE of it. */
/** The signer of one collection: an injected fixed signer, else the provider's decision, else none (unsigned). */
export const signerOf = async (t: SnapshotTrust): Promise<SnapshotTrust['signer']> => t.signer ?? (t.signerProvider ? (await t.signerProvider()).signer : undefined);
export interface SnapshotTrust { readonly policy: SnapshotPolicy | null; readonly signer?: { readonly seedHex: string; readonly generation: number }; /** Runtime-compatible signer source (default-deny; infra/snapshotSignerProvider). Consulted only when no fixed signer is injected. */ readonly signerProvider?: () => Promise<{ readonly signer: { readonly seedHex: string; readonly generation: number } | undefined }> }
export interface ConfigSnapshotDeps {
  readonly readPort: () => SnapshotReadPort; readonly trust: (call: EnterpriseCall) => SnapshotTrust;
  /** Optional sources consulted BEFORE the saved-inventory and extended sources (R77 OPS-BACKUP: a fresh read of the fields dataset). The production module passes none. */
  readonly liveSources?: (call: EnterpriseCall, deadlineMs: number) => readonly SnapshotSourcePort[];
}
export const RESTORE_DATASETS: readonly string[] = Object.freeze([...new Set(Object.values(RESTORE_DATASET_OF))]);
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/; const SNAP_ID = /^snap_[0-9a-f]{8,64}$/;
const BUDGET_MS = 20_000;
/** Forge UI/resolver invocations stop at 25 s (developer.atlassian.com/platform/forge/limits-invocation, page dated Sep 1 2026): all writes of a collection must be done by 23 s from its start, 2 s short of the stop. */
export const WRITE_DEADLINE_MS = 23_000;
/** A verification or preview read-back that cannot finish within 20 s of its start is refused (SNAPSHOT_PAYLOAD_READ_DEADLINE) instead of being killed at 25 s. */
export const READ_DEADLINE_MS = 20_000;
const STATEMENT = 'A snapshot is configuration evidence for comparison and (only when signed by a trusted key) for restore planning. FirstTry is not a backup product. Configuration restore remains BLOCKED_BY_PERMISSION_DECISION: no write scope is held.';

export interface CollectCoreArgs {
  readonly kv: EnterpriseCall['deps']['kv']; readonly nowMs: () => number; readonly tenantId: string; readonly env: Readonly<Record<string, string | undefined>>; readonly requestId: string; readonly datasets: readonly string[];
  readonly readPort: () => SnapshotReadPort; readonly signer?: SnapshotTrust['signer']; readonly liveSources: (deadlineMs: number) => readonly SnapshotSourcePort[];
  /** ROTATION for repeated scheduled collections (never used by the interactive collector): keep at most `keep` snapshots, never the newest signed one, never one younger than `minAgeMs`. */
  readonly rotation?: { readonly keep: number; readonly minAgeMs: number };
}
export type CollectCoreResult = { readonly ok: true; readonly data: Json } | { readonly ok: false; readonly code: string; readonly detail: string[] };
/** The ONE collection routine: the administrator key and the scheduled backup tick both run it (the caller decides WHO may ask; this never checks an administrator). */
export async function collectSnapshotCore(a: CollectCoreArgs): Promise<CollectCoreResult> {
  const bad = (code: string, detail: string[] = []): CollectCoreResult => ({ ok: false, code, detail });
  const environment = parseSigningEnvironment(a.env[SIGNING_ENVIRONMENT_VAR]); if (environment === null) return bad('SIGNING_ENVIRONMENT_UNSET');
  const scope = scopeDigestOf(a.tenantId); const h = sha256Hex(`ft-snapshot-id:v1\n${scope}\n${a.requestId}`);
  const nowMs = a.nowMs(); const store = createKvConfigSnapshotStore(a.kv, true, a.nowMs);
  const purged = await store.purgeExpired(scope, nowMs);   // retention is enforced here, not only left to the platform TTL
  if (purged.status !== 'OK') return bad('SNAPSHOT_STORE_UNAVAILABLE', ['RETENTION_PURGE']);
  let rotated = 0;
  if (a.rotation) {
    const l0 = await store.list(scope); if (l0.status !== 'OK') return bad('SNAPSHOT_STORE_UNAVAILABLE', ['ROTATION_LIST']);
    // the newest SIGNED snapshot whose restore datasets are ALL complete is the recovery point that must survive rotation (an incomplete newer one never displaces it)
    const protectIds = new Set<string>();
    for (const e of l0.entries) { if (e.provenance !== 'SIGNED') continue; const h = await store.get(scope, e.snapshotId); const pr = h.status === 'OK' ? parseRecord(h.value) : null; const cov = pr && pr.ok ? Object.fromEntries(pr.rec.datasets.map((d) => [d.datasetId, d.coverage])) : null; if (cov && RESTORE_DATASETS.every((d) => cov[d] === 'COMPLETE')) { protectIds.add(e.snapshotId); break; } }
    const rot = await store.rotate(scope, { keep: a.rotation.keep, minAgeMs: a.rotation.minAgeMs, protectIds }, nowMs); if (rot.status !== 'OK') return bad('SNAPSHOT_STORE_UNAVAILABLE', ['ROTATION']); rotated = rot.rotated;
  }
  const stored = await store.list(scope); if (stored.status !== 'OK') return bad('SNAPSHOT_STORE_UNAVAILABLE');
  if (stored.entries.length + stored.invalid >= MAX_STORED_SNAPSHOTS) return bad('SNAPSHOT_STORE_QUOTA_REACHED', [`MAX_${MAX_STORED_SNAPSHOTS}`]);   // snapshots stored before slots existed are counted by their listing entries
  const snapshotId = `snap_${h.slice(0, 32)}`;
  const claim = await store.reserveSlot(scope, snapshotId, nowMs);   // ATOMIC quota: a slot is claimed (create-only) BEFORE any payload is written, so concurrent collections cannot both take the last one
  if (claim.status === 'QUOTA_REACHED') return bad('SNAPSHOT_STORE_QUOTA_REACHED', [`MAX_${MAX_STORED_SNAPSHOTS}`]);
  if (claim.status === 'ID_IN_USE') return bad('SNAPSHOT_ID_IN_USE', ['SLOT']);
  if (claim.status !== 'CLAIMED') return bad('SNAPSHOT_STORE_UNAVAILABLE', ['QUOTA_SLOT']);
  const source: SnapshotSourcePort = composeSources(...a.liveSources(nowMs + BUDGET_MS), createJiraSnapshotSource({ port: a.readPort, kv: a.kv, nowMs: a.nowMs, deadlineMs: nowMs + BUDGET_MS }), createSavedExtendedDatasetsSource(a.kv));
  let r: Awaited<ReturnType<typeof collectSnapshot>>;
  try { r = await collectSnapshot({ enabled: true, isAdministrator: true, tenantId: a.tenantId, environment, runId: `run_${h.slice(32, 48)}`, snapshotId, datasets: [...a.datasets], source, sink: store, signer: a.signer, writeBudget: { nowMs: a.nowMs, deadlineMs: nowMs + WRITE_DEADLINE_MS } }); }
  catch { r = { ok: false, code: 'SNAPSHOT_COLLECTION_FAILED', detail: 'EXCEPTION' }; }   // a throw after the slot was claimed (an unusable signing key, a source fault) is a refusal AND a rollback: the claim is never leaked until the orphan grace period
  if ('code' in r) { await store.discard(scope, snapshotId); return bad(r.code, r.detail === undefined ? [] : [String(r.detail).slice(0, 80)]); }   // an unpublished collection is rolled back (chunks, manifest, slot); if the rollback itself fails the slot stays and the next purge reaps it
  return { ok: true, data: { status: 'DONE', snapshotId: r.snapshotId, digest: r.digest, collectedAtUtc: r.collectedAtUtc, environment, provenance: r.provenance, coverage: r.coverage, objectsStored: r.objectsStored, payload: r.payload, retention: { rotatedSnapshots: rotated, purgedExpiredSnapshots: purged.deletedSnapshots, reapedOrphanSnapshots: purged.orphanSnapshots, ceilingDays: 90 }, quarantinedForPersonData: r.quarantinedForPersonData, personEntriesExcluded: r.personEntriesExcluded, listed: store.unlistedSnapshots() === 0, restoreStatus: 'BLOCKED_BY_PERMISSION_DECISION', verified: false, statement: STATEMENT } };
}

export function createConfigSnapshotsModule(deps: ConfigSnapshotDeps): EnterpriseResolverModule {
  const gate = (call: EnterpriseCall): { code: string } | { tenantId: string; env: Readonly<Record<string, string | undefined>> } | 'OFF' => {
    const env = call.deps.flagEnv?.() ?? {};
    if (!snapshotCollectorEnabled(env)) return 'OFF';
    if (call.authz?.adminCheck !== 'VERIFIED_ADMIN') return { code: 'ADMINISTRATOR_REQUIRED' };   // defence in depth: the central guard has already decided the class
    const tenantId = call.auth?.tenantId; if (!tenantId) return { code: 'TENANT_UNKNOWN' };
    return { tenantId, env };
  };
  const off = (c: EnterpriseCall) => ok(c, { status: 'DISABLED', reason: 'FLAG_OFF', flag: SNAPSHOT_COLLECTOR_FLAG });

  const collect: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'clientRequestId' && k !== 'datasets')) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const g = gate(call); if (g === 'OFF') return off(call); if ('code' in g) return bad(call, g.code);
    if (typeof p.clientRequestId !== 'string' || !REQUEST_ID.test(p.clientRequestId)) return bad(call, 'REQUEST_INVALID', ['CLIENT_REQUEST_ID_INVALID']);
    let datasets: string[] = [...RESTORE_DATASETS];
    if (p.datasets !== undefined) {
      if (!Array.isArray(p.datasets) || p.datasets.length === 0 || p.datasets.length > COLLECTABLE_DATASETS.length || !p.datasets.every((d) => typeof d === 'string' && COLLECTABLE_DATASETS.includes(d))) return bad(call, 'REQUEST_INVALID', ['DATASETS_INVALID']);
      datasets = [...new Set(p.datasets as string[])];
    }
    const out = await collectSnapshotCore({ kv: call.deps.kv, nowMs: () => call.deps.clock.nowMs(), tenantId: g.tenantId, env: g.env, requestId: p.clientRequestId, datasets, readPort: deps.readPort, signer: await signerOf(deps.trust(call)), liveSources: (d) => deps.liveSources?.(call, d) ?? [] });
    return 'code' in out ? bad(call, out.code, out.detail) : ok(call, out.data);
  };

  const list: EnterpriseHandler = async (request, call) => {
    if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const g = gate(call); if (g === 'OFF') return off(call); if ('code' in g) return bad(call, g.code);
    const l = await createKvConfigSnapshotStore(call.deps.kv, true, () => call.deps.clock.nowMs()).list(scopeDigestOf(g.tenantId));
    if (l.status !== 'OK') return bad(call, 'SNAPSHOT_STORE_UNAVAILABLE');
    return ok(call, { status: 'LISTED', snapshots: l.entries, invalidEntries: l.invalid, truncated: l.truncated, verified: false, note: 'Provenance is the label recorded when the snapshot was written. It is not a verification: run ft_verifyConfigSnapshot_v1.', statement: STATEMENT });
  };

  const verify: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'snapshotId')) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const g = gate(call); if (g === 'OFF') return off(call); if ('code' in g) return bad(call, g.code);
    if (typeof p.snapshotId !== 'string' || !SNAP_ID.test(p.snapshotId)) return bad(call, 'REQUEST_INVALID', ['SNAPSHOT_ID_INVALID']);
    const environment = parseSigningEnvironment(g.env[SIGNING_ENVIRONMENT_VAR]); if (environment === null) return bad(call, 'SIGNING_ENVIRONMENT_UNSET');
    const store = createKvConfigSnapshotStore(call.deps.kv, true, () => call.deps.clock.nowMs());
    const rb = await store.readBack(scopeDigestOf(g.tenantId), p.snapshotId, call.deps.clock.nowMs(), call.deps.clock.nowMs() + READ_DEADLINE_MS);   // the WHOLE payload set, verified, before anything else is said about it
    if ('code' in rb) {
      if (rb.code === 'SNAPSHOT_NOT_FOUND' || rb.code === 'SNAPSHOT_STORE_UNAVAILABLE') return bad(call, rb.code);
      const st = restoreStateOfCode(rb.code); const row = RESTORE_STATE_ROWS.get(st)!;
      return ok(call, { status: 'REFUSED', code: rb.code, detail: rb.detail ?? null, restoreState: st, nextStep: row.nextStep, sentence: row.sentence, verified: false, payloadVerified: false, statement: STATEMENT });
    }
    const rec = rb.header;
    const claims = { collectedAtUtc: rec.collectedAtUtc, environment: rec.environment, signaturePresent: rec.signature !== undefined, coverage: Object.fromEntries(rec.datasets.map((d) => [d.datasetId, d.coverage])), objectCounts: Object.fromEntries(rec.datasets.map((d) => [d.datasetId, d.objectCount])), note: 'Claims read from the stored header; unverified until status is VERIFIED.' };
    const payload = { objectsVerified: rb.payloads.objectCount, chunks: rb.payloads.chunkCount, bytes: rb.payloads.totalBytes, manifestDigest: rec.payloadManifest?.digest ?? null };
    const trust = deps.trust(call);
    if (trust.policy === null) return ok(call, { status: 'NOT_VERIFIED', code: 'TRUST_SOURCE_NOT_CONFIGURED', restoreState: 'TRUST_SOURCE_NOT_CONFIGURED', nextStep: RESTORE_STATE_ROWS.get('TRUST_SOURCE_NOT_CONFIGURED')!.nextStep, sentence: RESTORE_STATE_ROWS.get('TRUST_SOURCE_NOT_CONFIGURED')!.sentence, verified: false, payloadVerified: true, payload, claims, statement: STATEMENT });
    const requirements: SnapshotRequirement[] = rec.datasets.filter((d) => d.coverage === 'COMPLETE').map((d) => ({ datasetId: d.datasetId, objects: d.objects.map((o) => ({ ref: o.ref, descriptorDigest: o.descriptorDigest })) }));
    const v = await loadAndVerifySnapshot(store, { tenantId: g.tenantId, snapshotId: p.snapshotId, snapshotDigest: rec.digest, nowMs: call.deps.clock.nowMs(), policy: { ...trust.policy, environment }, requirements });
    if ('code' in v) return ok(call, { status: 'REFUSED', code: v.code, detail: v.detail ?? null, restoreState: restoreStateOfCode(v.code), nextStep: RESTORE_STATE_ROWS.get(restoreStateOfCode(v.code))!.nextStep, sentence: RESTORE_STATE_ROWS.get(restoreStateOfCode(v.code))!.sentence, verified: false, payloadVerified: true, payload, claims, statement: STATEMENT });
    const e = v.evidence;
    return ok(call, { status: 'VERIFIED', verified: true, payloadVerified: true, payload, restoreState: 'ELIGIBLE', nextStep: RESTORE_STATE_ROWS.get('ELIGIBLE')!.nextStep, sentence: RESTORE_STATE_ROWS.get('ELIGIBLE')!.sentence, evidence: { snapshotId: e.snapshotId, digest: e.digest, collectedAtUtc: e.collectedAtUtc, environment: e.environment, application: e.application, signerKeyId: e.signerKeyId, keyStanding: e.keyStanding, coverage: e.coverage, objectsVerified: e.objectsMatched }, restoreStatus: 'BLOCKED_BY_PERMISSION_DECISION', statement: STATEMENT });
  };

  const preview: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'snapshotId')) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const g = gate(call); if (g === 'OFF') return off(call); if ('code' in g) return bad(call, g.code);
    if (typeof p.snapshotId !== 'string' || !SNAP_ID.test(p.snapshotId)) return bad(call, 'REQUEST_INVALID', ['SNAPSHOT_ID_INVALID']);
    const environment = parseSigningEnvironment(g.env[SIGNING_ENVIRONMENT_VAR]); if (environment === null) return bad(call, 'SIGNING_ENVIRONMENT_UNSET');
    const nowMs = call.deps.clock.nowMs(); const store = createKvConfigSnapshotStore(call.deps.kv, true, () => call.deps.clock.nowMs());
    const rb = await store.readBack(scopeDigestOf(g.tenantId), p.snapshotId, nowMs, nowMs + READ_DEADLINE_MS);
    if ('code' in rb) {
      if (rb.code === 'SNAPSHOT_NOT_FOUND' || rb.code === 'SNAPSHOT_STORE_UNAVAILABLE') return bad(call, rb.code);
      const st = restoreStateOfCode(rb.code); const row = RESTORE_STATE_ROWS.get(st)!;
      return ok(call, { status: 'REFUSED', code: rb.code, detail: rb.detail ?? null, restoreState: st, nextStep: row.nextStep, sentence: row.sentence, executable: false, executionStatus: 'BLOCKED_BY_PERMISSION_DECISION', verified: false, statement: STATEMENT });
    }
    const policy = deps.trust(call).policy;
    const pre = previewRestore({ record: rb.header, payloads: rb.payloads, tenantId: g.tenantId, environment, nowMs, policy, live: [] });   // refuses (environment, tenant, signature shape, retention) BEFORE any read of Jira
    if ('code' in pre) return ok(call, { status: 'REFUSED', code: pre.code, detail: pre.detail ?? null, restoreState: pre.restoreState, nextStep: pre.nextStep, sentence: pre.sentence, executable: false, executionStatus: 'BLOCKED_BY_PERMISSION_DECISION', verified: false, statement: STATEMENT });
    // READ-ONLY reads of the live configuration, one per dataset the snapshot recorded (the same bounded source the collector uses); nothing is written to Jira or to storage
    const source: SnapshotSourcePort = composeSources(...(deps.liveSources?.(call, nowMs + BUDGET_MS) ?? []), createJiraSnapshotSource({ port: deps.readPort, kv: call.deps.kv, nowMs: () => call.deps.clock.nowMs(), deadlineMs: nowMs + BUDGET_MS }), createSavedExtendedDatasetsSource(call.deps.kv));
    const live = [];
    for (const d of rb.header.datasets) { let out; try { out = await source.readDataset(d.datasetId); } catch { out = { status: 'ERROR' as const, transient: true }; } live.push(liveDatasetReadOf(g.tenantId, d.datasetId, out)); }
    const r = previewRestore({ record: rb.header, payloads: rb.payloads, tenantId: g.tenantId, environment, nowMs, policy, live });
    if ('code' in r) return ok(call, { status: 'REFUSED', code: r.code, detail: r.detail ?? null, restoreState: r.restoreState, nextStep: r.nextStep, sentence: r.sentence, executable: false, executionStatus: 'BLOCKED_BY_PERMISSION_DECISION', verified: false, statement: STATEMENT });
    return ok(call, { status: 'PREVIEW', verified: r.restoreState === 'ELIGIBLE', ...r, statement: STATEMENT });
  };

  return {
    name: 'config-snapshots',
    resolvers: { ft_collectConfigSnapshot_v1: collect, ft_listConfigSnapshots_v1: list, ft_verifyConfigSnapshot_v1: verify, ft_previewConfigSnapshotRestore_v1: preview },
    classification: { ft_collectConfigSnapshot_v1: { class: 'ADMIN', capability: 'COLLECT' }, ft_listConfigSnapshots_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_verifyConfigSnapshot_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_previewConfigSnapshotRestore_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' } },
  };
}

/** Production module: the Forge read adapter is loaded lazily (only an administrator-context call with the flag ON reaches it); NO trust configuration and NO signing key are injected (OWNER_DECISION_REQUIRED). */
export const configSnapshotsModule: EnterpriseResolverModule = createConfigSnapshotsModule({
  readPort: () => ({ get: async (path: string) => (await import('../../../infra/enterprise/extendedForgePort')).forgeExtendedReadPort().get(path) }),
  trust: () => ({ policy: null }),
});
