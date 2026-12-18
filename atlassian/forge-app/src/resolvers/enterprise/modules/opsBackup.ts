/**
 * opsBackupModule (R77 OPS-BACKUP): the recovery entry over the EXISTING snapshot collector, verifier, preview and restore journey (no new engine). Five administrator keys, DEFAULT OFF behind the existing flag
 * ENTERPRISE_SNAPSHOT_COLLECTOR and NOT WIRED in production (`deps.opsBackup` is never set by the Forge shell, so every key answers ENTERPRISE_ADAPTER_NOT_WIRED and nothing is read, written or stored):
 *
 *  ft_opsBackupCoverage_v1    ADMIN VIEW_EVIDENCE   {}                           per dataset RESTORABLE / COMPARE_ONLY / NOT_COVERED with reasons, from the static capability table and the newest snapshot (coverage, signature, trust). Free floor.
 *  ft_opsBackupPoints_v1      ADMIN VIEW_EVIDENCE   {}                           RECOVERY-POINT SELECTION: stored snapshots (newest 10) with age, recorded provenance, completeness, the restore-age window, quota and retention, and the schedule. Evidence access.
 *  ft_opsBackupExport_v1      ADMIN EXPORT_EVIDENCE {snapshotId}                 the verified payload as a PORTABLE EVIDENCE EXPORT: restorable:false by construction, never presented as a backup. Free floor.
 *  ft_opsBackupDifferences_v1 ADMIN VIEW_EVIDENCE   {snapshotId}                 snapshot versus a FRESH read: restorable differences (object missing now AND its parent exists now, field still in the trash) versus compare-only ones.
 *  ft_opsBackupRecommend_v1   ADMIN MANAGE_REMEDIATION {snapshotId, refs?}       turns restorable differences into stored DRIFT_RESTORE recommendations that the existing restore journey (ft_opsRestorePropose_v1 {recId, snapshotId, snapshotDigest}) takes. Writes no configuration. Licence-gated.
 *  ft_opsBackupRun_v1         ADMIN COLLECT         {clientRequestId} | {intervalDays}  creates a snapshot through the existing collector with a FRESH read of the fields dataset; with intervalDays it is a no-op until the newest snapshot is older than that, and one period makes one snapshot
 *                                                                                (idempotent per period). Licence-gated. An UNATTENDED schedule needs a scheduled trigger in the manifest, which is NOT added (the shipped manifest is unchanged); today an administrator or a future trigger calls this key.
 *  ft_opsBackupSchedule_v1   ADMIN_LICENSED MANAGE_REMEDIATION {intervalDays, keep, expiresInDays}   grants (or replaces) the installation's STANDING AUTHORISATION for unattended snapshot collection; it carries no restoration authority. Licence-gated (new paid work).
 *  ft_opsBackupScheduleOff_v1 ADMIN VIEW_EVIDENCE {}                              revokes it at any time (free floor). The unattended tick itself is src/infra/enterprise/scheduledBackup.ts (NOT wired to a manifest: activation needs owner approval).
 * Signing: a snapshot is SIGNED only when the wiring injects a signer and a trust policy; production injects neither (no signing key exists in this repository; owner decision). Until then every snapshot is UNSIGNED_COMPARISON_ONLY, nothing is RESTORABLE, and this module says so.
 */
import { scopeDigestOf } from '../../../domain/enterprise/auditEvent';
import { canonicalJson, sha256Hex } from '../../../domain/enterprise/canonical';
import { SIGNING_ENVIRONMENT_VAR, parseSigningEnvironment } from '../../../domain/enterprise/signingEnvironment';
import { snapshotCollectorEnabled } from '../../../domain/enterprise/writes/snapshotCollector';
import { effectiveBackupCoverage, type LatestSnapshotFacts } from '../../../domain/enterprise/writes/backupCoverage';
import { DEFAULT_RESTORE_SNAPSHOT_MAX_AGE_MS, parseRecord } from '../../../domain/enterprise/writes/snapshotProvenance';
import { MAX_STORED_SNAPSHOTS } from '../../../infra/enterprise/configSnapshotStore';
import { RESTORE_DATASETS } from './configSnapshots';
import { buildRecommendation, isFail } from '../../../domain/enterprise/opintel/controlEngine';
import { itemOfRecommendation, itemOk, type PresencePort } from '../../../domain/enterprise/opintel/journeyItems';
import { createKvConfigSnapshotStore } from '../../../infra/enterprise/configSnapshotStore';
import { createLiveFieldsSource } from '../../../infra/enterprise/liveFieldsSource';
import type { SnapshotReadPort } from '../../../infra/enterprise/snapshotJiraSource';
import { listRecommendations, saveRecommendationVersion } from '../../../infra/enterprise/opintelStore';
import { grantSchedule, readSchedule, revokeSchedule } from '../../../infra/enterprise/scheduledBackup';
import { createConfigSnapshotsModule, READ_DEADLINE_MS, type SnapshotTrust } from './configSnapshots';
import { ADD_OPS } from '../../../domain/enterprise/opintel/journeyItems';
import { bad, contextOf, nowUtc, ok, payloadOf, str, type Json } from './journeyKit';
import type { EnterpriseCall, EnterpriseHandler, EnterpriseResolverModule } from '../registry';

export interface OpsBackupWiring { readonly readPort: () => SnapshotReadPort; readonly trust: (call: EnterpriseCall) => SnapshotTrust; readonly presence: () => PresencePort }
const SNAP_ID = /^snap_[0-9a-f]{8,64}$/; const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/; const DAY_MS = 86_400_000; const MAX_RECOMMEND = 25;
const STATEMENT = 'A snapshot is configuration evidence. FirstTry is not a backup product: only grants, group role actors and trashed custom fields can be put back, only from a COMPLETE snapshot signed by a trusted key, and only through the governed restore journey with two administrators. A portable export is never a backup.';
const wiringOf = (c: EnterpriseCall): OpsBackupWiring | undefined => (c.deps as unknown as { opsBackup?: OpsBackupWiring }).opsBackup;

export const opsBackupModule: EnterpriseResolverModule = (() => {
  const inner = (w: OpsBackupWiring, _call: EnterpriseCall) => createConfigSnapshotsModule({ readPort: w.readPort, trust: w.trust, liveSources: (c, deadlineMs) => [createLiveFieldsSource({ port: w.readPort, nowMs: () => c.deps.clock.nowMs(), deadlineMs })] }).resolvers;
  type Gate = { code: string } | { tenantId: string; env: Readonly<Record<string, string | undefined>> } | 'OFF';
  const gate = (call: EnterpriseCall): Gate => {
    const env = call.deps.flagEnv?.() ?? {}; if (!snapshotCollectorEnabled(env)) return 'OFF';
    if (call.authz?.adminCheck !== 'VERIFIED_ADMIN') return { code: 'ADMINISTRATOR_REQUIRED' };
    const tenantId = call.auth?.tenantId; return tenantId ? { tenantId, env } : { code: 'TENANT_UNKNOWN' };
  };
  const off = (c: EnterpriseCall) => ok(c, { status: 'DISABLED', reason: 'FLAG_OFF' });
  const run = (allowed: readonly string[], fn: (p: Json, w: OpsBackupWiring, g: { tenantId: string; env: Readonly<Record<string, string | undefined>> }, call: EnterpriseCall) => Promise<unknown>): EnterpriseHandler => async (request, call) => {
    const w = wiringOf(call); if (!w) return bad(call, 'ENTERPRISE_ADAPTER_NOT_WIRED');
    const p = payloadOf(request); if (Object.keys(p).some((k) => !allowed.includes(k))) return bad(call, 'REQUEST_INVALID', ['REQUEST_UNKNOWN_FIELD']);
    const g = gate(call); if (g === 'OFF') return off(call); if ('code' in g) return bad(call, g.code);
    try { return await fn(p, w, g, call); } catch (e) { void e; return bad(call, 'BACKUP_STEP_FAILED', ['UNEXPECTED_ERROR_NOTHING_ASSUMED']); }   // a value, never "done"
  };
  const storeOf = (call: EnterpriseCall) => createKvConfigSnapshotStore(call.deps.kv, true, () => call.deps.clock.nowMs());
  const asData = (r: unknown): { ok: true; data: Json } | { ok: false; out: unknown } => { const o = r as { ok?: boolean; data?: unknown }; return o && o.ok === true && o.data && typeof o.data === 'object' ? { ok: true, data: o.data as Json } : { ok: false, out: r }; };

  async function latestFacts(w: OpsBackupWiring, g: { tenantId: string; env: Readonly<Record<string, string | undefined>> }, call: EnterpriseCall): Promise<{ facts: LatestSnapshotFacts | null; state: string }> {
    const store = storeOf(call); const l = await store.list(scopeDigestOf(g.tenantId)); if (l.status !== 'OK') return { facts: null, state: 'SNAPSHOT_STORE_UNAVAILABLE' };
    const e = [...l.entries].sort((a, b) => (a.collectedAtUtc < b.collectedAtUtc ? 1 : a.collectedAtUtc > b.collectedAtUtc ? -1 : 0))[0]; if (!e) return { facts: null, state: 'NO_SNAPSHOT' };
    const now = call.deps.clock.nowMs(); const rb = await store.readBack(scopeDigestOf(g.tenantId), e.snapshotId, now, now + READ_DEADLINE_MS);
    if ('code' in rb) return { facts: null, state: `NEWEST_SNAPSHOT_${rb.code}` };
    const v = asData(await inner(w, call).ft_verifyConfigSnapshot_v1({ payload: { snapshotId: e.snapshotId } }, call)); const verified = v.ok && v.data.status === 'VERIFIED';
    return { facts: { snapshotId: e.snapshotId, collectedAtUtc: rb.header.collectedAtUtc, provenance: verified ? 'SIGNED' : 'UNSIGNED_COMPARISON_ONLY', coverage: Object.fromEntries(rb.header.datasets.map((d) => [d.datasetId, d.coverage])) }, state: verified ? 'NEWEST_SNAPSHOT_VERIFIED' : 'NEWEST_SNAPSHOT_NOT_VERIFIED' };
  }

  /** shared by Differences and Recommend: the existing preview plus, per restorable difference, whether the object's parent exists NOW (field in the trash, scheme, project role). */
  async function differences(snapshotId: string, w: OpsBackupWiring, g: { tenantId: string; env: Readonly<Record<string, string | undefined>> }, call: EnterpriseCall): Promise<{ out: unknown } | { data: Json; items: Array<{ ref: string; dataset: string; descriptor: Json; restorability: 'RESTORABLE' | 'NOT_RESTORABLE' | 'UNKNOWN'; reason: string }>; digest: string }> {
    const pv = asData(await inner(w, call).ft_previewConfigSnapshotRestore_v1({ payload: { snapshotId } }, call)); if ('out' in pv) return { out: pv.out };
    const d = pv.data; if (d.status !== 'PREVIEW') return { out: ok(call, { status: d.status ?? 'REFUSED', code: d.code ?? null, restoreState: d.restoreState ?? null, nextStep: d.nextStep ?? null, sentence: d.sentence ?? null, restorable: [], statement: STATEMENT }) };
    const now = call.deps.clock.nowMs(); const rb = await storeOf(call).readBack(scopeDigestOf(g.tenantId), snapshotId, now, now + READ_DEADLINE_MS); if ('code' in rb) return { out: bad(call, rb.code) };
    const items: Array<{ ref: string; dataset: string; descriptor: Json; restorability: 'RESTORABLE' | 'NOT_RESTORABLE' | 'UNKNOWN'; reason: string }> = [];
    const dsOf = new Map((d.lines as Array<{ ref: string; datasetId: string }>).map((l) => [l.ref, l.datasetId])); const pres = w.presence();
    for (const ref of (d.wouldRecreate as string[]).slice(0, 200)) {
      const desc = rb.payloads.byRef.get(ref) as Json | undefined; const dataset = dsOf.get(ref) ?? ''; if (!desc || typeof desc !== 'object') { items.push({ ref, dataset, descriptor: {}, restorability: 'UNKNOWN', reason: 'DESCRIPTOR_NOT_READ' }); continue; }
      let restorability: 'RESTORABLE' | 'NOT_RESTORABLE' | 'UNKNOWN' = 'UNKNOWN'; let reason = 'NOT_READ';
      if (ref.startsWith('C2_FIELD:') && pres.fields) { const r = await pres.fields.readField(str(desc.fieldId)); if (r.status === 'OK') { if (r.value.state === 'TRASHED') { restorability = 'RESTORABLE'; reason = 'FIELD_IS_IN_THE_TRASH'; } else { restorability = 'NOT_RESTORABLE'; reason = r.value.state === 'ACTIVE' ? 'FIELD_IS_ACTIVE_NOW' : 'FIELD_NOT_IN_THE_TRASH'; } } else reason = `READ_${r.status}`; }
      else if (ref.startsWith('C5_PERMISSION:')) { const gr = desc.grant as Json | undefined; const h = (gr?.holder ?? null) as Json | null; if (gr && h) { const r = await pres.permissions.readScheme(str(desc.schemeId), { permission: str(gr.permission), holder: { type: str(h.type) as never, parameter: str(h.parameter) } }); if (r.status === 'OK') { if (!r.value.exists) { restorability = 'NOT_RESTORABLE'; reason = 'SCHEME_NOT_FOUND'; } else if (r.value.grantPresent) { restorability = 'NOT_RESTORABLE'; reason = 'GRANT_PRESENT_NOW'; } else { restorability = 'RESTORABLE'; reason = 'SCHEME_EXISTS_GRANT_ABSENT'; } } else reason = `READ_${r.status}`; } }
      else if (ref.startsWith('C6_ROLE_ACTOR:')) { const r = await pres.roles.readRole(str(desc.projectKey), str(desc.roleId), str(desc.groupId)); if (r.status === 'OK') { if (!r.value.exists) { restorability = 'NOT_RESTORABLE'; reason = 'ROLE_NOT_FOUND'; } else if (r.value.groupActorPresent) { restorability = 'NOT_RESTORABLE'; reason = 'ACTOR_PRESENT_NOW'; } else { restorability = 'RESTORABLE'; reason = 'ROLE_EXISTS_ACTOR_ABSENT'; } } else reason = `READ_${r.status}`; }
      items.push({ ref, dataset, descriptor: desc, restorability, reason });
    }
    return { data: d, items, digest: String(d.digest) };
  }

  const resolvers: Record<string, EnterpriseHandler> = {
    ft_opsBackupCoverage_v1: run([], async (_p, w, g, call) => {
      const l = await latestFacts(w, g, call); const trust = w.trust(call).policy !== null;
      const rows = effectiveBackupCoverage(l.facts, trust);
      return ok(call, { status: 'COVERAGE', newestSnapshot: l.facts ? { snapshotId: l.facts.snapshotId, collectedAtUtc: l.facts.collectedAtUtc, provenance: l.facts.provenance } : null, newestSnapshotState: l.state, trustSourceConfigured: trust, rows,
        summary: { RESTORABLE: rows.filter((r) => r.effective === 'RESTORABLE').length, COMPARE_ONLY: rows.filter((r) => r.effective === 'COMPARE_ONLY').length, NOT_COVERED: rows.filter((r) => r.effective === 'NOT_COVERED').length }, statement: STATEMENT });
    }),
    ft_opsBackupPoints_v1: run([], async (_p, _w, g, call) => {
      // RECOVERY-POINT SELECTION: the stored snapshots, newest first, with what an administrator needs to choose one. The provenance shown is the label recorded at write time (not a verification); the restore journey verifies the signature, key standing, environment and completeness again.
      const store = storeOf(call); const scope = scopeDigestOf(g.tenantId); const now = call.deps.clock.nowMs(); const l = await store.list(scope); if (l.status !== 'OK') return bad(call, 'SNAPSHOT_STORE_UNAVAILABLE');
      const points: Json[] = [];
      for (const e of l.entries.slice(0, 10)) {
        const h = await store.get(scope, e.snapshotId); const pr = h.status === 'OK' ? parseRecord(h.value) : null; const rec = pr && pr.ok ? pr.rec : null;
        const cov = rec ? Object.fromEntries(rec.datasets.map((d) => [d.datasetId, d.coverage])) : null; const complete = cov !== null && RESTORE_DATASETS.every((d) => cov[d] === 'COMPLETE');
        const ageMs = now - Date.parse(e.collectedAtUtc); const withinWindow = Number.isFinite(ageMs) && ageMs <= DEFAULT_RESTORE_SNAPSHOT_MAX_AGE_MS;
        points.push({ snapshotId: e.snapshotId, collectedAtUtc: e.collectedAtUtc, ageHours: Number.isFinite(ageMs) ? Math.floor(ageMs / 3_600_000) : null, digest: e.digest, recordedProvenance: e.provenance, coverageComplete: complete, restoreWindow: !complete ? 'NOT_COMPLETE_NOT_RESTORABLE' : e.provenance !== 'SIGNED' ? 'UNSIGNED_COMPARISON_ONLY' : withinWindow ? 'WITHIN_RESTORE_AGE_LIMIT' : 'OLDER_THAN_RESTORE_AGE_LIMIT_CREATE_A_FRESH_SNAPSHOT_OR_USE_HISTORICAL_RECOVERY' });
      }
      const schedule = await readSchedule(call.deps.kv, g.tenantId, parseSigningEnvironment(g.env[SIGNING_ENVIRONMENT_VAR]) ?? 'staging', now);
      return ok(call, { status: 'POINTS', points: points as unknown as Json[], stored: l.entries.length + l.invalid, quota: MAX_STORED_SNAPSHOTS, retentionCeilingDays: 90, truncated: l.truncated || l.entries.length > 10, schedule: schedule as unknown as Json, statement: STATEMENT });
    }),
    ft_opsBackupExport_v1: run(['snapshotId'], async (p, _w, g, call) => {
      const id = str(p.snapshotId); if (!SNAP_ID.test(id)) return bad(call, 'REQUEST_INVALID', ['SNAPSHOT_ID_INVALID']);
      const now = call.deps.clock.nowMs(); const rb = await storeOf(call).readBack(scopeDigestOf(g.tenantId), id, now, now + READ_DEADLINE_MS); if ('code' in rb) return bad(call, rb.code);
      const datasets = rb.header.datasets.map((d) => ({ datasetId: d.datasetId, coverage: d.coverage, objects: d.objects.map((o) => ({ ref: o.ref, descriptor: rb.payloads.byRef.get(o.ref) ?? null })) }));
      const body = { snapshotId: id, digest: rb.header.digest, collectedAtUtc: rb.header.collectedAtUtc, environment: rb.header.environment, signaturePresent: rb.header.signature !== undefined, datasets };
      return ok(call, { status: 'EXPORTED', kind: 'PORTABLE_EVIDENCE_EXPORT', restorable: false, document: body, documentHash: sha256Hex(canonicalJson(body)), objectsVerified: rb.payloads.objectCount,
        statement: 'This is evidence in a portable format. It is NOT a backup: nothing restores from this document, and a restore needs the stored, signed snapshot and the governed restore journey. The hash proves internal consistency only.' });
    }),
    ft_opsBackupDifferences_v1: run(['snapshotId'], async (p, w, g, call) => {
      const id = str(p.snapshotId); if (!SNAP_ID.test(id)) return bad(call, 'REQUEST_INVALID', ['SNAPSHOT_ID_INVALID']);
      const d = await differences(id, w, g, call); if ('out' in d) return d.out;
      const restorable = d.items.filter((i) => i.restorability === 'RESTORABLE'); const other = d.items.filter((i) => i.restorability !== 'RESTORABLE');
      return ok(call, { status: 'DIFFERENCES', snapshotId: id, digest: d.digest, restoreState: d.data.restoreState, nextStep: d.data.nextStep, overall: d.data.overall, summary: d.data.summary, datasets: d.data.datasets,
        restorable: restorable.map((i) => ({ ref: i.ref, dataset: i.dataset, reason: i.reason })), notRestorable: other.map((i) => ({ ref: i.ref, dataset: i.dataset, restorability: i.restorability, reason: i.reason })),
        compareOnly: { note: 'Other differences (changed, new or not comparable) are shown for comparison only: nothing restores them.', counts: d.data.summary }, statement: STATEMENT });
    }),
    ft_opsBackupRecommend_v1: run(['snapshotId', 'refs'], async (p, w, g, call) => {
      const id = str(p.snapshotId); if (!SNAP_ID.test(id)) return bad(call, 'REQUEST_INVALID', ['SNAPSHOT_ID_INVALID']);
      const ctx = contextOf(call); if (!ctx) return bad(call, 'IDENTITY_PERSISTENCE_NOT_APPROVED');
      let only: Set<string> | null = null; if (p.refs !== undefined) { if (!Array.isArray(p.refs) || p.refs.length === 0 || p.refs.length > MAX_RECOMMEND || !p.refs.every((r) => typeof r === 'string')) return bad(call, 'REQUEST_INVALID', ['REFS_INVALID']); only = new Set(p.refs as string[]); }
      const d = await differences(id, w, g, call); if ('out' in d) return d.out;
      if (d.data.restoreState !== 'ELIGIBLE') return bad(call, 'SNAPSHOT_NOT_ELIGIBLE_FOR_RESTORE', [String(d.data.restoreState)], { nextStep: d.data.nextStep });   // unsigned or untrusted evidence never queues a restore
      const existing = await listRecommendations(call.deps.kv); const queued = new Set(existing.recommendations.filter((r) => r.proposal.kind === 'DRIFT_RESTORE' && r.lifecycle.state === 'PROPOSED').map((r) => r.proposal.subject.id));
      const created: Json[] = []; const skipped: Json[] = []; const now = nowUtc(call);
      for (const it of d.items) {
        if (only && !only.has(it.ref)) continue; if (created.length >= MAX_RECOMMEND) { skipped.push({ ref: it.ref, reason: 'LIMIT_REACHED' }); continue; }
        if (it.restorability !== 'RESTORABLE') { skipped.push({ ref: it.ref, reason: it.reason }); continue; }
        const gr = (it.descriptor.grant ?? null) as Json | null; const h = (gr?.holder ?? null) as Json | null;
        const change: Record<string, string> | null = it.ref.startsWith('C5_PERMISSION:') && gr && h ? { op: 'ADD_GRANT', schemeId: str(it.descriptor.schemeId), permission: str(gr.permission), holderType: str(h.type), holderParameter: str(h.parameter) }
          : it.ref.startsWith('C6_ROLE_ACTOR:') ? { op: 'ADD_GROUP_ACTOR', projectKey: str(it.descriptor.projectKey), roleId: str(it.descriptor.roleId), groupId: str(it.descriptor.groupId) } : null;
        const subjectId = it.ref.startsWith('C2_FIELD:') ? str(it.descriptor.fieldId) : `${it.ref.startsWith('C5_') ? 'pg' : 'ra'}_${sha256Hex(canonicalJson(change ?? {})).slice(0, 20)}`;
        if (queued.has(subjectId)) { skipped.push({ ref: it.ref, reason: 'ALREADY_QUEUED' }); continue; }
        const b = buildRecommendation({ kind: 'DRIFT_RESTORE', intent: 'RESTORE', subject: { section: it.ref.startsWith('C2_') ? 'field' : it.ref.startsWith('C5_') ? 'permissionGrant' : 'projectRoleActor', id: subjectId, name: null }, basis: { source: 'INVENTORY_DRIFT', evidenceHash: String(d.digest), fromRef: `snap:${id}`.slice(0, 80), toRef: null },
          rationale: 'The named signed snapshot recorded this object and the live configuration no longer has it, while its parent still exists.', evidence: [`snapshot ${id}`, it.ref.slice(0, 120), it.reason], limitations: ['A snapshot proves historical configuration, not that this access is acceptable now; the restore journey checks the current policy, holder and your current right again.', 'Effective access is not computed.'], ...(change ? { change } : {}), proposedBy: ctx.actor, nowUtc: now });
        if (isFail(b)) { skipped.push({ ref: it.ref, reason: b.code }); continue; }
        const o = itemOfRecommendation(b.rec, ADD_OPS); if (!itemOk(o)) { skipped.push({ ref: it.ref, reason: o.code }); continue; }
        const s = await saveRecommendationVersion(call.deps.kv, b.rec); if (s.status === 'REFUSED') { skipped.push({ ref: it.ref, reason: s.code ?? 'REC_STORE_REFUSED' }); continue; }
        created.push({ recId: b.rec.recId, ref: it.ref, itemRef: o.ref });
      }
      return ok(call, { status: 'QUEUED', created, skipped, nextStep: { key: 'ft_opsRestorePropose_v1', payload: { recId: '<recId>', snapshotId: id, snapshotDigest: d.digest }, note: 'The restore journey proposes, a different administrator approves, and the run needs a typed confirmation. Nothing has been changed.' }, statement: STATEMENT });
    }),
    ft_opsBackupSchedule_v1: run(['intervalDays', 'keep', 'expiresInDays'], async (p, _w, g, call) => {
      const environment = parseSigningEnvironment(g.env[SIGNING_ENVIRONMENT_VAR]); if (environment === null) return bad(call, 'SIGNING_ENVIRONMENT_UNSET');
      const by = call.attribution && call.attribution.persistable && call.attribution.storedActor.kind === 'PSEUDONYM' ? (call.attribution.storedActor.ref as string) : null;   // the granting administrator, pseudonymous; an unattributable caller grants nothing
      const r = await grantSchedule(call.deps.kv, { tenantId: g.tenantId, environment, intervalDays: p.intervalDays, keep: p.keep, expiresInDays: p.expiresInDays, grantedBy: by, nowMs: call.deps.clock.nowMs() });
      if ('code' in r) return bad(call, 'REQUEST_INVALID', [r.code]);
      return ok(call, { status: 'SCHEDULE_GRANTED', schedule: await readSchedule(call.deps.kv, g.tenantId, environment, call.deps.clock.nowMs()) as unknown as Json, note: 'Unattended collection runs as the app under this authorisation only; it never restores or changes Jira, and the restore journey still needs two administrators. Nothing runs until the owner activates the scheduled trigger.' });
    }),
    ft_opsBackupScheduleOff_v1: run([], async (_p, _w, g, call) => {
      const environment = parseSigningEnvironment(g.env[SIGNING_ENVIRONMENT_VAR]); if (environment === null) return bad(call, 'SIGNING_ENVIRONMENT_UNSET');
      if (!(await revokeSchedule(call.deps.kv, g.tenantId))) return bad(call, 'SCHEDULE_STORE_UNAVAILABLE');
      return ok(call, { status: 'SCHEDULE_REVOKED', schedule: await readSchedule(call.deps.kv, g.tenantId, environment, call.deps.clock.nowMs()) as unknown as Json });
    }),
    ft_opsBackupRun_v1: run(['clientRequestId', 'intervalDays'], async (p, w, g, call) => {
      const environment = parseSigningEnvironment(g.env[SIGNING_ENVIRONMENT_VAR]); if (environment === null) return bad(call, 'SIGNING_ENVIRONMENT_UNSET');
      let requestId = str(p.clientRequestId); const now = call.deps.clock.nowMs();
      if (p.intervalDays !== undefined) {
        if (p.clientRequestId !== undefined || !Number.isInteger(p.intervalDays) || (p.intervalDays as number) < 1 || (p.intervalDays as number) > 90) return bad(call, 'REQUEST_INVALID', ['INTERVAL_DAYS_INVALID']);
        const days = p.intervalDays as number; const l = await latestFacts(w, g, call);
        if (l.state === 'SNAPSHOT_STORE_UNAVAILABLE') return bad(call, 'SNAPSHOT_STORE_UNAVAILABLE');
        if (l.facts) { const at = Date.parse(l.facts.collectedAtUtc); if (Number.isFinite(at) && now - at < days * DAY_MS) return ok(call, { status: 'NOT_DUE', newestSnapshotId: l.facts.snapshotId, newestCollectedAtUtc: l.facts.collectedAtUtc, nextDueUtc: new Date(at + days * DAY_MS).toISOString() }); }
        requestId = `sched-${days}d-${Math.floor(now / (days * DAY_MS))}`;
      }
      if (!REQUEST_ID.test(requestId)) return bad(call, 'REQUEST_INVALID', ['CLIENT_REQUEST_ID_INVALID']);
      const c = asData(await inner(w, call).ft_collectConfigSnapshot_v1({ payload: { clientRequestId: requestId } }, call)); if ('out' in c) return c.out;
      return ok(call, { ...c.data, scheduledPeriod: p.intervalDays === undefined ? null : requestId, statement: STATEMENT });
    }),
  };
  return {
    name: 'ops-backup-journey', resolvers,
    classification: {
      ft_opsBackupCoverage_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_opsBackupPoints_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' }, ft_opsBackupExport_v1: { class: 'ADMIN', capability: 'EXPORT_EVIDENCE' }, ft_opsBackupDifferences_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
      ft_opsBackupRecommend_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' }, ft_opsBackupRun_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' },
      ft_opsBackupSchedule_v1: { class: 'ADMIN_LICENSED', capability: 'MANAGE_REMEDIATION' }, ft_opsBackupScheduleOff_v1: { class: 'ADMIN', capability: 'VIEW_EVIDENCE' },
    },
  };
})();
export const OPS_BACKUP_LAPSE_CLASS = Object.freeze({ ft_opsBackupCoverage_v1: 'FREE_FLOOR', ft_opsBackupPoints_v1: 'EVIDENCE_ACCESS', ft_opsBackupExport_v1: 'FREE_FLOOR', ft_opsBackupDifferences_v1: 'EVIDENCE_ACCESS', ft_opsBackupRecommend_v1: 'NEW_PAID_WORK', ft_opsBackupRun_v1: 'NEW_PAID_WORK', ft_opsBackupSchedule_v1: 'NEW_PAID_WORK', ft_opsBackupScheduleOff_v1: 'FREE_FLOOR' } as const);
