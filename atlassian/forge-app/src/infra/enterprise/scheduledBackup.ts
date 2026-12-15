/**
 * SCHEDULED BACKUP RUNTIME (R77, non-production; NOT wired into any manifest or shell). Pure assembly over injected ports; the policy is `domain/enterprise/writes/scheduledBackup.ts`.
 * One tick = one hourly trigger delivery (Forge may deliver more than once): the tick claims the period create-only, holds a time-bounded lease against concurrent ticks, runs the ONE collection routine under the standing
 * authorisation (never an administrator's identity), rotates within the quota, records a durable state and audits start/outcome as SYSTEM_JOB. Records live in the existing CONFIG_SNAPSHOT family (same retention, erasure, tenant scope).
 */
import { scopeDigestOf, type AuditPort } from '../../domain/enterprise/auditEvent';
import { SYSTEM_JOB_ACTOR } from '../../domain/enterprise/actorRef';
import type { KvStore } from '../../domain/enterprise/kvPort';
import type { LicenceEvidence } from '../../domain/enterprise/licenceFreshness';
import { configSnapshotScheduleKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { SIGNING_ENVIRONMENT_VAR, parseSigningEnvironment } from '../../domain/enterprise/signingEnvironment';
import { INITIAL_STATE, LEASE_MS, MIN_RETAIN_MS, afterFailure, afterSuccess, decideTick, grantStandingAuthorisation, verifyStandingAuthorisation, type ScheduleState, type StandingAuthorisation } from '../../domain/enterprise/writes/scheduledBackup';
import { snapshotCollectorEnabled } from '../../domain/enterprise/writes/snapshotCollector';
import { RESTORE_DATASETS, collectSnapshotCore } from '../../resolvers/enterprise/modules/configSnapshots';
import type { SnapshotSourcePort } from '../../domain/enterprise/writes/snapshotCollector';
import type { SnapshotReadPort } from './snapshotJiraSource';

const scope16 = (tenantId: string): string => scopeDigestOf(tenantId).slice(0, 16);
const key = (tenantId: string, part: string): string => configSnapshotScheduleKey(scope16(tenantId), part);
const ttl = (): ReturnType<typeof ttlFor> => ttlFor('CONFIG_SNAPSHOT');
const createOnly = async (kv: KvStore, k: string, v: unknown): Promise<'CREATED' | 'EXISTS' | 'ERROR'> => { try { await kv.set(k, v, { ttl: ttl(), failIfExists: true }); return 'CREATED'; } catch (e) { return (e as { code?: string })?.code === 'KEY_ALREADY_EXISTS' || /ALREADY_EXISTS/.test(String((e as Error)?.message)) ? 'EXISTS' : 'ERROR'; } };

export interface ScheduleView { readonly state: 'NOT_CONFIGURED' | 'ACTIVE' | 'EXPIRED' | 'INVALID'; readonly intervalDays: number | null; readonly keep: number | null; readonly expiresAtUtc: string | null; readonly grantedAtUtc: string | null; readonly runState: ScheduleState; readonly suspended: boolean; readonly statement: string }
const STATEMENT = 'A scheduled backup is an unattended collection of FirstTry\'s own configuration snapshot under a standing authorisation. It is not an administrator action, it never restores or changes Jira, and it does not authorise any restoration.';

export async function grantSchedule(kv: KvStore, i: { tenantId: string; environment: 'staging' | 'production'; intervalDays: unknown; keep: unknown; expiresInDays: unknown; grantedBy: string | null; nowMs: number; datasets?: readonly string[] }): Promise<{ ok: true; auth: StandingAuthorisation } | { ok: false; code: string }> {
  const g = grantStandingAuthorisation({ tenantScope: scopeDigestOf(i.tenantId), environment: i.environment, intervalDays: i.intervalDays, keep: i.keep, expiresInDays: i.expiresInDays, datasets: i.datasets ?? RESTORE_DATASETS, grantedBy: i.grantedBy, nowMs: i.nowMs });
  if ('code' in g) return { ok: false, code: g.code };
  try { await kv.set(key(i.tenantId, 'auth'), g.value, { ttl: ttl() }); await kv.set(key(i.tenantId, 'state'), INITIAL_STATE, { ttl: ttl() }); } catch { return { ok: false, code: 'SCHEDULE_STORE_UNAVAILABLE' }; }   // a (re-)grant also clears a suspension
  return { ok: true, auth: g.value };
}
export async function revokeSchedule(kv: KvStore, tenantId: string): Promise<boolean> { try { await kv.delete(key(tenantId, 'auth')); return true; } catch { return false; } }
export async function readSchedule(kv: KvStore, tenantId: string, environment: string, nowMs: number): Promise<ScheduleView> {
  const a = (await kv.get(key(tenantId, 'auth'))) as StandingAuthorisation | undefined | null; const st = ((await kv.get(key(tenantId, 'state'))) as ScheduleState | undefined | null) ?? INITIAL_STATE;
  if (!a) return { state: 'NOT_CONFIGURED', intervalDays: null, keep: null, expiresAtUtc: null, grantedAtUtc: null, runState: st, suspended: false, statement: STATEMENT };
  const bad = verifyStandingAuthorisation(a, scopeDigestOf(tenantId), environment, nowMs);
  return { state: bad === null ? 'ACTIVE' : bad === 'AUTHORISATION_EXPIRED' ? 'EXPIRED' : 'INVALID', intervalDays: a.intervalDays ?? null, keep: a.keep ?? null, expiresAtUtc: Number.isInteger(a.expiresAtMs) ? new Date(a.expiresAtMs).toISOString() : null, grantedAtUtc: Number.isInteger(a.grantedAtMs) ? new Date(a.grantedAtMs).toISOString() : null, runState: st, suspended: st.consecutiveFailures >= 5, statement: STATEMENT };
}

export interface TickDeps {
  readonly kv: KvStore; readonly nowMs: () => number; readonly tenantId: string; readonly env: Readonly<Record<string, string | undefined>>; readonly audit: AuditPort;
  /** FRESH evidence from a real source and the entitlement assessment made from it (the trigger's own licence read; never an administrator's session) */
  readonly licence: { readonly evidence: LicenceEvidence; readonly entitlement: { readonly state: string; readonly reason: string } };
  readonly readPort: () => SnapshotReadPort; readonly liveSources: (deadlineMs: number) => readonly SnapshotSourcePort[]; readonly signer?: { readonly seedHex: string; readonly generation: number };
}
export type TickResult = { readonly status: 'SKIPPED'; readonly reason: string } | { readonly status: 'DONE'; readonly snapshotId: string; readonly provenance: unknown; readonly rotated: number; readonly housekeeping: readonly string[] } | { readonly status: 'FAILED'; readonly code: string; readonly housekeeping: readonly string[] };

export async function runScheduledBackupTick(d: TickDeps): Promise<TickResult> {
  const now = d.nowMs(); const scope = scopeDigestOf(d.tenantId);
  const audit = async (kind: string, outcome: 'ALLOWED' | 'FAILED' | 'DENIED', op: string, reason: string | null): Promise<boolean> => { try { await d.audit.append({ tenantId: d.tenantId, class: 'MANDATORY', kind, outcome, subjectRef: null, operationId: op, attribution: SYSTEM_JOB_ACTOR, reasonCode: reason, occurredAtUtc: new Date(d.nowMs()).toISOString() }); return true; } catch { return false; } };
  if (!snapshotCollectorEnabled(d.env)) return { status: 'SKIPPED', reason: 'FLAG_OFF' };   // the same default-OFF flag as every snapshot key
  const environment = parseSigningEnvironment(d.env[SIGNING_ENVIRONMENT_VAR]); if (environment === null) return { status: 'SKIPPED', reason: 'SIGNING_ENVIRONMENT_UNSET' };
  let auth: unknown; let state: ScheduleState; try { auth = await d.kv.get(key(d.tenantId, 'auth')); state = ((await d.kv.get(key(d.tenantId, 'state'))) as ScheduleState | undefined | null) ?? INITIAL_STATE; } catch { return { status: 'SKIPPED', reason: 'SCHEDULE_STORE_UNAVAILABLE' }; }
  const dec = decideTick({ auth, tenantScope: scope, environment, nowMs: now, state, licence: d.licence }); if (dec.action === 'SKIP') return { status: 'SKIPPED', reason: dec.reason };
  const a = auth as StandingAuthorisation;
  // one attempt per period: the claim is create-only (a duplicate delivery finds it and stops); a failed attempt releases it so the bounded retry can run after the backoff
  const claim = await createOnly(d.kv, key(d.tenantId, `p${dec.period}`), { startedAtMs: now }); if (claim === 'EXISTS') return { status: 'SKIPPED', reason: 'PERIOD_ALREADY_CLAIMED' }; if (claim === 'ERROR') return { status: 'SKIPPED', reason: 'SCHEDULE_STORE_UNAVAILABLE' };
  // housekeeping failures are never discarded: they are listed in the result (the array is shared with the finally block, which may add the lease)
  const housekeeping: string[] = [];
  const release = async (): Promise<void> => { try { await d.kv.delete(key(d.tenantId, `p${dec.period}`)); } catch { housekeeping.push('PERIOD_KEY_NOT_RELEASED_EXPIRES_WITH_TTL'); } };
  // concurrency: a time-bounded lease; a stale one (older than the lease) is taken over, a live one stops this tick
  const lk = key(d.tenantId, 'lease'); const l = await createOnly(d.kv, lk, { atMs: now });
  if (l === 'EXISTS') { const cur = (await d.kv.get(lk)) as { atMs?: number } | undefined | null; if (cur && Number.isInteger(cur.atMs) && now - (cur.atMs as number) < LEASE_MS) { await release(); return { status: 'SKIPPED', reason: 'ANOTHER_TICK_RUNNING' }; } await d.kv.delete(lk); if ((await createOnly(d.kv, lk, { atMs: now })) !== 'CREATED') { await release(); return { status: 'SKIPPED', reason: 'ANOTHER_TICK_RUNNING' }; } }
  else if (l === 'ERROR') { await release(); return { status: 'SKIPPED', reason: 'SCHEDULE_STORE_UNAVAILABLE' }; }
  const op = `sbk_${dec.requestId}`;
  try {
    if (!(await audit('SCHEDULED_BACKUP_STARTED', 'ALLOWED', `${op}_s`, null))) { await release(); return { status: 'SKIPPED', reason: 'AUDIT_UNAVAILABLE' }; }   // mandatory: no audit, no unattended work
    let out; try { out = await collectSnapshotCore({ kv: d.kv, nowMs: d.nowMs, tenantId: d.tenantId, env: d.env, requestId: dec.requestId, datasets: a.datasets, readPort: d.readPort, signer: d.signer, liveSources: d.liveSources, rotation: { keep: a.keep - 1, minAgeMs: MIN_RETAIN_MS } }); } catch { out = { ok: false as const, code: 'SCHEDULED_COLLECTION_EXCEPTION', detail: [] as string[] }; }
    if ('code' in out) { const next = afterFailure(state, d.nowMs(), out.code); try { await d.kv.set(key(d.tenantId, 'state'), next, { ttl: ttl() }); } catch { housekeeping.push('FAILURE_STATE_NOT_WRITTEN'); } await release(); await audit('SCHEDULED_BACKUP_FINISHED', 'FAILED', `${op}_f${next.consecutiveFailures}`, out.code.slice(0, 60)); return { status: 'FAILED', code: out.code, housekeeping }; }
    const data = out.data as { snapshotId: string; provenance: unknown; coverage?: Record<string, string>; retention?: { rotatedSnapshots?: number } };
    // an incomplete or unsigned scheduled snapshot is kept as honest evidence but is NOT a successful backup: it counts as a failure (backoff, then retry), so a gap is never reported as protection
    const complete = RESTORE_DATASETS.every((x) => data.coverage?.[x] === 'COMPLETE') && data.provenance === 'SIGNED';
    if (!complete) { const next = afterFailure(state, d.nowMs(), 'SNAPSHOT_NOT_COMPLETE_AND_SIGNED'); await d.kv.set(key(d.tenantId, 'state'), next, { ttl: ttl() }); await release(); await audit('SCHEDULED_BACKUP_FINISHED', 'FAILED', `${op}_i${next.consecutiveFailures}`, 'SNAPSHOT_NOT_COMPLETE_AND_SIGNED'); return { status: 'FAILED', code: 'SNAPSHOT_NOT_COMPLETE_AND_SIGNED', housekeeping }; }
    await d.kv.set(key(d.tenantId, 'state'), afterSuccess(state, d.nowMs(), data.snapshotId), { ttl: ttl() });
    await audit('SCHEDULED_BACKUP_FINISHED', 'ALLOWED', `${op}_ok`, null);
    return { status: 'DONE', snapshotId: data.snapshotId, provenance: data.provenance, rotated: data.retention?.rotatedSnapshots ?? 0, housekeeping };
  } finally { try { await d.kv.delete(lk); } catch { housekeeping.push('LEASE_NOT_RELEASED_EXPIRES_AFTER_LEASE_MS'); } }
}

/**
 * The pump step body of one tick (K.scheduledBackup). DONE carries the snapshot id and rotation count; a tick that did nothing is a SKIP with its reason (never a success); a failed tick THROWS so the pump
 * reports FAILED with the code (a failed or unsigned backup is never shown as protection).
 */
export async function scheduledBackupStepBody(tick: () => Promise<TickResult>): Promise<string | { skip: string }> {
  const r = await tick();
  if (r.status === 'SKIPPED') return { skip: r.reason };
  if (r.status === 'FAILED') throw Object.assign(new Error(`SCHEDULED_BACKUP_FAILED:${r.code}`), { code: r.code });
  return `snapshot=${r.snapshotId} provenance=${String(r.provenance)} rotated=${r.rotated}`;
}
