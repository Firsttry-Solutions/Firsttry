/**
 * configSnapshotsModule (R77, owner decision 3: verified snapshot collection, durable storage, trusted restoration signatures, explicit environment binding). Administrator-only, DEFAULT OFF behind the existing
 * flag ENTERPRISE_SNAPSHOT_COLLECTOR (exact 'true'): with the flag off no key is read, no Jira call is made and nothing is written. Three keys over the existing domain (snapshotCollector.ts, snapshotProvenance.ts):
 *
 *  ft_collectConfigSnapshot_v1 ADMIN COLLECT       {clientRequestId, datasets?}  one bounded collection: payloads first, the (signed when a signer is injected) header last, create-only, tenant-scoped.
 *  ft_listConfigSnapshots_v1   ADMIN VIEW_EVIDENCE {}                            the stored snapshots' listing entries (id, time, digest, claimed provenance). NOT a verification.
 *  ft_verifyConfigSnapshot_v1  ADMIN VIEW_EVIDENCE {snapshotId}                  loads the stored header and every payload of its COMPLETE datasets and runs the restore's own provenance checks
 *                                                                                (tenant, application, environment, digest, signature of a TRUSTED key, key standing, age, coverage, payload digests).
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
import { fetchSnapshotHeader, loadAndVerifySnapshot, parseRecord, type SnapshotPolicy, type SnapshotRequirement } from '../../../domain/enterprise/writes/snapshotProvenance';
import { RESTORE_DATASET_OF } from '../../../domain/enterprise/writes/configRestore';
import { createKvConfigSnapshotStore, createSavedExtendedDatasetsSource } from '../../../infra/enterprise/configSnapshotStore';
import { composeSources, createJiraSnapshotSource, type SnapshotReadPort } from '../../../infra/enterprise/snapshotJiraSource';
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';

type Json = Record<string, unknown>;
const plain = (v: unknown): Json | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null);
const payloadOf = (r: unknown): Json => plain(plain(r)?.payload) ?? {};
const at = (c: EnterpriseCall) => new Date(c.deps.clock.nowMs()).toISOString();
const ok = (c: EnterpriseCall, data: unknown) => ({ ok: true as const, generatedAtUtc: at(c), data });
const bad = (c: EnterpriseCall, code: string, reasons: string[] = []) => ({ ok: false as const, code, message: code, reasons, generatedAtUtc: at(c) });

/** What an injected trust configuration provides. Production provides NONE of it. */
export interface SnapshotTrust { readonly policy: SnapshotPolicy | null; readonly signer?: { readonly seedHex: string; readonly generation: number } }
export interface ConfigSnapshotDeps { readonly readPort: () => SnapshotReadPort; readonly trust: (call: EnterpriseCall) => SnapshotTrust }
export const RESTORE_DATASETS: readonly string[] = Object.freeze([...new Set(Object.values(RESTORE_DATASET_OF))]);
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/; const SNAP_ID = /^snap_[0-9a-f]{8,64}$/;
const BUDGET_MS = 20_000;
const STATEMENT = 'A snapshot is configuration evidence for comparison and (only when signed by a trusted key) for restore planning. FirstTry is not a backup product. Configuration restore remains BLOCKED_BY_PERMISSION_DECISION: no write scope is held.';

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
    const environment = parseSigningEnvironment(g.env[SIGNING_ENVIRONMENT_VAR]); if (environment === null) return bad(call, 'SIGNING_ENVIRONMENT_UNSET');
    const scope = scopeDigestOf(g.tenantId); const h = sha256Hex(`ft-snapshot-id:v1\n${scope}\n${p.clientRequestId}`);
    const nowMs = call.deps.clock.nowMs(); const store = createKvConfigSnapshotStore(call.deps.kv, true);
    const source: SnapshotSourcePort = composeSources(createJiraSnapshotSource({ port: deps.readPort, kv: call.deps.kv, nowMs: () => call.deps.clock.nowMs(), deadlineMs: nowMs + BUDGET_MS }), createSavedExtendedDatasetsSource(call.deps.kv));
    const r = await collectSnapshot({ enabled: true, isAdministrator: true, tenantId: g.tenantId, environment, runId: `run_${h.slice(32, 48)}`, snapshotId: `snap_${h.slice(0, 32)}`, datasets, source, sink: store, signer: deps.trust(call).signer });
    if ('code' in r) return bad(call, r.code, r.detail === undefined ? [] : [String(r.detail).slice(0, 80)]);
    return ok(call, { status: 'DONE', snapshotId: r.snapshotId, digest: r.digest, collectedAtUtc: r.collectedAtUtc, environment, provenance: r.provenance, coverage: r.coverage, objectsStored: r.objectsStored, quarantinedForPersonData: r.quarantinedForPersonData, personEntriesExcluded: r.personEntriesExcluded, listed: store.unlistedSnapshots() === 0, restoreStatus: 'BLOCKED_BY_PERMISSION_DECISION', verified: false, statement: STATEMENT });
  };

  const list: EnterpriseHandler = async (request, call) => {
    if (Object.keys(payloadOf(request)).length > 0) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const g = gate(call); if (g === 'OFF') return off(call); if ('code' in g) return bad(call, g.code);
    const l = await createKvConfigSnapshotStore(call.deps.kv, true).list(scopeDigestOf(g.tenantId));
    if (l.status !== 'OK') return bad(call, 'SNAPSHOT_STORE_UNAVAILABLE');
    return ok(call, { status: 'LISTED', snapshots: l.entries, invalidEntries: l.invalid, truncated: l.truncated, verified: false, note: 'Provenance is the label recorded when the snapshot was written. It is not a verification: run ft_verifyConfigSnapshot_v1.', statement: STATEMENT });
  };

  const verify: EnterpriseHandler = async (request, call) => {
    const p = payloadOf(request);
    if (Object.keys(p).some((k) => k !== 'snapshotId')) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const g = gate(call); if (g === 'OFF') return off(call); if ('code' in g) return bad(call, g.code);
    if (typeof p.snapshotId !== 'string' || !SNAP_ID.test(p.snapshotId)) return bad(call, 'REQUEST_INVALID', ['SNAPSHOT_ID_INVALID']);
    const environment = parseSigningEnvironment(g.env[SIGNING_ENVIRONMENT_VAR]); if (environment === null) return bad(call, 'SIGNING_ENVIRONMENT_UNSET');
    const store = createKvConfigSnapshotStore(call.deps.kv, true);
    const h = await fetchSnapshotHeader(store, g.tenantId, p.snapshotId); if ('code' in h) return bad(call, h.code);
    const parsed = parseRecord(h.header); if ('code' in parsed) return ok(call, { status: 'REFUSED', code: parsed.code, detail: parsed.detail ?? null, verified: false });
    const rec = parsed.rec;
    const claims = { collectedAtUtc: rec.collectedAtUtc, environment: rec.environment, signaturePresent: rec.signature !== undefined, coverage: Object.fromEntries(rec.datasets.map((d) => [d.datasetId, d.coverage])), objectCounts: Object.fromEntries(rec.datasets.map((d) => [d.datasetId, d.objectCount])), note: 'Claims read from the stored header; unverified until status is VERIFIED.' };
    const trust = deps.trust(call);
    if (trust.policy === null) return ok(call, { status: 'NOT_VERIFIED', code: 'TRUST_SOURCE_NOT_CONFIGURED', verified: false, claims, statement: STATEMENT });
    const requirements: SnapshotRequirement[] = rec.datasets.filter((d) => d.coverage === 'COMPLETE').map((d) => ({ datasetId: d.datasetId, objects: d.objects.map((o) => ({ ref: o.ref, descriptorDigest: o.descriptorDigest })) }));
    const v = await loadAndVerifySnapshot(store, { tenantId: g.tenantId, snapshotId: p.snapshotId, snapshotDigest: rec.digest, nowMs: call.deps.clock.nowMs(), policy: { ...trust.policy, environment }, requirements });
    if ('code' in v) return ok(call, { status: 'REFUSED', code: v.code, detail: v.detail ?? null, verified: false, claims, statement: STATEMENT });
    const e = v.evidence;
    return ok(call, { status: 'VERIFIED', verified: true, evidence: { snapshotId: e.snapshotId, digest: e.digest, collectedAtUtc: e.collectedAtUtc, environment: e.environment, application: e.application, signerKeyId: e.signerKeyId, keyStanding: e.keyStanding, coverage: e.coverage, objectsVerified: e.objectsMatched }, restoreStatus: 'BLOCKED_BY_PERMISSION_DECISION', statement: STATEMENT });
  };

  return {
    name: 'config-snapshots',
    resolvers: { ft_collectConfigSnapshot_v1: collect, ft_listConfigSnapshots_v1: list, ft_verifyConfigSnapshot_v1: verify },
    classification: { ft_collectConfigSnapshot_v1: { class: 'ADMIN', capability: 'COLLECT' }, ft_listConfigSnapshots_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_verifyConfigSnapshot_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' } },
  };
}

/** Production module: the Forge read adapter is loaded lazily (only an administrator-context call with the flag ON reaches it); NO trust configuration and NO signing key are injected (OWNER_DECISION_REQUIRED). */
export const configSnapshotsModule: EnterpriseResolverModule = createConfigSnapshotsModule({
  readPort: () => ({ get: async (path: string) => (await import('../../../infra/enterprise/extendedForgePort')).forgeExtendedReadPort().get(path) }),
  trust: () => ({ policy: null }),
});
