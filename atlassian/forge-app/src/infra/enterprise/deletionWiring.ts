/**
 * Wiring of the enterprise key families into the shipped deletion tool (src/resolvers/ft_deleteSnapshots_v1.ts). The tool keeps its PREVIEW / CONFIRM / CONTINUE protocol and
 * its response contract for the legacy path; this module adds ONE extra stage that runs after the legacy keys are gone and before the job is closed:
 *
 *  PREVIEW   `previewEnterprise` finds every run id (job, run-manifest and entity job keys) and every installation-level key of every registered family. It is part of the
 *            dataset fingerprint, so a change between PREVIEW and CONFIRM invalidates the confirmation. More than MAX_RUNS_PER_AUTHORISATION runs -> TRANCHE: the oldest runs
 *            only (no installation-level deletion until the final round), the same idea as the legacy tranche, so there is NO 1,500-key cap for enterprise families.
 *  CONFIRM   the authorisation stored in the job record is {runIds, mode, fingerprint}: run ids, never a key list (a run of 100 datasets has thousands of keys).
 *  CONTINUE  `deleteEnterpriseStep` re-derives the keys of the authorised runs from storage on every invocation (enumerateRunKeys: job record last, so an interrupted deletion is
 *            resumed), deletes at most `maxKeys` per invocation, and in FULL mode then removes every remaining key of every registered family (installation scope). The result is
 *            PROVEN only when a per-family listing finds nothing left. Collection and publication are refused while the job record exists (the shared lock + publishRun guard),
 *            so nothing new can appear between the confirmation and the proof.
 * Entity families (ftjob job and control records) are reached through the entity store; if the runtime cannot list entities (`entityListing` false: only an old test double),
 * the preview says so and the final status can never be PROVEN. Legacy single-value snapshots and chain entries stay with the legacy path of the tool, untouched.
 */
import { INSTALL_SECRET_KEY } from './installSecret';
import { createForgeKvStore, type KvStoreWithMeta } from './forgeKvs';
import { EntityStore } from './entityStore';
import { enumerateRunKeys, planDeletion, MAX_TRANCHE_KEYS } from '../../domain/enterprise/runKeys';
import { listAllKeys, LIST_PAGE_SIZE, type KvStore } from '../../domain/enterprise/kvPort';
import { sha256Hex } from '../../domain/enterprise/canonical';
import { KEY_FAMILIES, DELETION_TOOL_WIRED_FAMILIES, type KeyFamilyId } from '../../domain/enterprise/storageKeys';
import { ALL_SECRET_KEYS, SECRET_KEY_PREFIXES } from '../../domain/enterprise/deletionCoverage';

export const MAX_RUNS_PER_AUTHORISATION = 200;
const RUN_ID = /^[A-Za-z0-9._-]{8,64}$/;
const ENTITY_FAMILIES: ReadonlySet<KeyFamilyId> = new Set(['JOB_ENTITY', 'CONTROL_RECORD']);
/** Families the tool deletes through this stage (every registered family; each one is exercised by tests/domain/enterprise/runtimeA/deletionTool.test.ts). */
export const WIRED_FAMILIES: readonly KeyFamilyId[] = DELETION_TOOL_WIRED_FAMILIES;

export interface ForgeDeletionPorts { kvs: any; WhereConditions: { beginsWith(p: string): unknown }; MetadataField: { EXPIRE_TIME: unknown }; Filter: new () => { and(p: string, c: unknown): unknown }; FilterConditions: { equalTo(v: unknown): unknown } }
/** R68 (ID-1): the per-install actor secret is deleted by the FULL deletion (Forge secret storage is not a listable key space). */
export interface SecretEraser {
  eraseInstallSecret(): Promise<void>; installSecretPresent?(): Promise<boolean>;
  /** R76: deletes EVERY secret key of the registry (actor secret, keyed-reference generations, receipt-signing key generations). Idempotent. */
  eraseAllSecrets?(): Promise<void>;
  /** R76: direct reads of every secret key of the registry: how many were checked and how many are still present. */
  secretsPresent?(o?: { excludeSigningKey?: boolean }): Promise<{ checked: number; present: number }>;
}
export interface EnterpriseRuntime { kv: KvStoreWithMeta; entityListing: boolean; secrets?: SecretEraser }
export function buildEnterpriseRuntime(p: ForgeDeletionPorts): EnterpriseRuntime {
  const probe = p.kvs.entity('ftjob');
  const entityListing = !!probe && typeof probe.query === 'function';
  const entities = new EntityStore({ kvs: p.kvs, Filter: p.Filter, FilterConditions: p.FilterConditions });
  const gov = new EntityStore({ kvs: p.kvs, Filter: p.Filter, FilterConditions: p.FilterConditions }, 'ftgov', () => []);
  const governanceCells = entityListing ? {
    get: (k: string) => gov.get(k) as Promise<unknown>, delete: (k: string) => gov.delete(k),
    async listPage(cursor: string | null, n: number, family?: string) { const pg = await gov.queryByIndex('by-family', { limit: Math.min(n, 100), cursor, ...(family && typeof (p.WhereConditions as any).equalTo === 'function' ? { where: (p.WhereConditions as any).equalTo(family) } : {}) }); return { keys: pg.records.map((r) => r.key), nextCursor: pg.nextCursor }; },
  } : undefined;
  const inChunks = async <T>(keys: readonly string[], f: (k: string) => Promise<T>): Promise<T[]> => { const out: T[] = []; for (let i = 0; i < keys.length; i += 16) out.push(...(await Promise.all(keys.slice(i, i + 16).map(f)))); return out; };
  const secrets: SecretEraser | undefined = typeof p.kvs.deleteSecret === 'function' ? {
    eraseInstallSecret: async () => { await p.kvs.deleteSecret(INSTALL_SECRET_KEY); },
    // every key is attempted even when one fails (a failure in an early chunk must not leave the later keys, such as the signing key, undeleted); the failure is rethrown afterwards
    eraseAllSecrets: async () => { let failed = 0; for (let i = 0; i < ALL_SECRET_KEYS.length; i += 16) { const r = await Promise.allSettled(ALL_SECRET_KEYS.slice(i, i + 16).map((k) => p.kvs.deleteSecret(k))); failed += r.filter((x) => x.status === 'rejected').length; } if (failed > 0) throw new Error(`SECRET_DELETE_FAILED:${failed}`); },
    ...(typeof p.kvs.getSecret === 'function' ? {
      installSecretPresent: async () => (await p.kvs.getSecret(INSTALL_SECRET_KEY)) !== undefined,
      secretsPresent: async (o) => { const keys = o?.excludeSigningKey ? ALL_SECRET_KEYS.filter((k) => !k.startsWith(SECRET_KEY_PREFIXES.RECEIPT_SIGNING)) : ALL_SECRET_KEYS; const r = await inChunks(keys, async (k) => (await p.kvs.getSecret(k)) !== undefined); return { checked: r.length, present: r.filter(Boolean).length }; },
    } : {}),
  } : undefined;
  return { kv: createForgeKvStore(p.kvs, p.WhereConditions.beginsWith, { entities: entityListing ? entities : undefined, governanceCells, metadataExpire: p.MetadataField.EXPIRE_TIME }), entityListing, ...(secrets ? { secrets } : {}) };
}

export interface EnterpriseAuthorisation { runIds: string[]; mode: 'FULL' | 'TRANCHE'; fingerprint: string; entityListing: boolean; moreRuns: number }
export interface EnterprisePreview { auth: EnterpriseAuthorisation; runCount: number; keyCount: number; moreRuns: number; complete: boolean }

const plainFamilies = (entityListing: boolean) => (Object.keys(KEY_FAMILIES) as KeyFamilyId[]).filter((f) => entityListing || !ENTITY_FAMILIES.has(f));
const idsFrom = (keys: string[], prefix: string) => keys.map((k) => k.slice(prefix.length)).filter((id) => RUN_ID.test(id));

async function listFamily(kv: KvStore, f: KeyFamilyId, max: number): Promise<string[]> { return listAllKeys(kv, KEY_FAMILIES[f].prefix, max); }

/** Every key of every registered family (installation scope). */
export async function installationKeys(kv: KvStore, entityListing: boolean, max = 50_000): Promise<string[]> {
  const out: string[] = [];
  for (const f of plainFamilies(entityListing)) out.push(...(await listFamily(kv, f, max)));
  return out;
}

export async function previewEnterprise(rt: EnterpriseRuntime, opts: { maxScanKeys?: number } = {}): Promise<EnterprisePreview | null> {
  const max = opts.maxScanKeys ?? 50_000;
  const kv = rt.kv;
  const ids = new Set<string>();
  idsFrom(await listFamily(kv, 'JOB_STATE', max), KEY_FAMILIES.JOB_STATE.prefix).forEach((i) => ids.add(i));
  idsFrom(await listFamily(kv, 'RUN_MANIFEST', max), KEY_FAMILIES.RUN_MANIFEST.prefix).forEach((i) => ids.add(i));
  if (rt.entityListing) idsFrom(await listFamily(kv, 'JOB_ENTITY', max), KEY_FAMILIES.JOB_ENTITY.prefix).forEach((i) => ids.add(i));
  const all = await installationKeys(kv, rt.entityListing, max);
  if (ids.size === 0 && all.length === 0) return null;
  const sorted = [...ids].sort();
  const mode: 'FULL' | 'TRANCHE' = sorted.length > MAX_RUNS_PER_AUTHORISATION ? 'TRANCHE' : 'FULL';
  const runIds = sorted.slice(0, MAX_RUNS_PER_AUTHORISATION);
  const digest = sha256Hex([...all].sort().join('\n'));
  const fingerprint = sha256Hex(JSON.stringify(['ENT', mode, runIds, mode === 'FULL' ? digest : sha256Hex(runIds.join('\n')), rt.entityListing]));
  const moreRuns = Math.max(0, sorted.length - runIds.length);
  return { auth: { runIds, mode, fingerprint, entityListing: rt.entityListing, moreRuns }, runCount: runIds.length, keyCount: all.length, moreRuns, complete: true };
}

export interface EnterpriseStep { deleted: number; done: boolean; proven: boolean; remaining: string[] }

/** One bounded unit of enterprise deletion (the tool holds the shared lock for the whole invocation; every call re-derives what is left from storage). */
export interface KeyManifestPort { append(keys: readonly string[]): Promise<boolean> }
export async function deleteEnterpriseStep(rt: EnterpriseRuntime, auth: EnterpriseAuthorisation, opts: { maxKeys?: number; /** Write-ahead record of every key about to be deleted (direct verification later). */ manifest?: KeyManifestPort; /** false: the caller erases the secrets itself after the final verification (the deletion tool). Default true (the earlier contract). */ eraseSecrets?: boolean } = {}): Promise<EnterpriseStep> {
  const maxKeys = Math.min(opts.maxKeys ?? 100, MAX_TRANCHE_KEYS);
  if (!auth || !Array.isArray(auth.runIds) || !auth.runIds.every((i) => RUN_ID.test(i)) || (auth.mode !== 'FULL' && auth.mode !== 'TRANCHE')) throw new Error('ENTERPRISE_AUTHORISATION_INVALID');
  const kv = rt.kv; let deleted = 0;
  if (auth.runIds.length > 0) {
    const plan = await planDeletion(auth.runIds, kv, { maxKeys });
    if (plan.status !== 'OK') throw new Error(`ENTERPRISE_PLAN_REFUSED:${plan.code}`);
    if (opts.manifest) await opts.manifest.append(plan.tranche.map((t) => t.key));
    for (const t of plan.tranche) { await kv.delete(t.key); deleted++; }
    if (plan.hasMore || plan.tranche.length >= maxKeys) return { deleted, done: false, proven: false, remaining: plan.tranche.length > 0 ? ['MORE_RUN_KEYS'] : [] };
  }
  if (auth.mode === 'FULL') {
    const left = (await installationKeys(kv, auth.entityListing)).slice(0, Math.max(0, maxKeys - deleted));
    if (opts.manifest) await opts.manifest.append(left);
    for (const k of left) { await kv.delete(k); deleted++; }
    const after = await installationKeys(kv, auth.entityListing);
    if (after.length === 0 && rt.secrets && opts.eraseSecrets !== false) await (rt.secrets.eraseAllSecrets ?? rt.secrets.eraseInstallSecret).call(rt.secrets);   // idempotent: the derived secrets go with the data they could re-identify
    return { deleted, done: after.length === 0, proven: after.length === 0 && auth.entityListing, remaining: after.slice(0, 20) };
  }
  let remaining: string[] = [];
  for (const id of auth.runIds) { remaining = remaining.concat((await enumerateRunKeys(id, kv)).keys.map((k) => k.key)); if (remaining.length > 20) break; }
  return { deleted, done: remaining.length === 0, proven: remaining.length === 0 && auth.entityListing, remaining: remaining.slice(0, 20) };
}
void LIST_PAGE_SIZE;
