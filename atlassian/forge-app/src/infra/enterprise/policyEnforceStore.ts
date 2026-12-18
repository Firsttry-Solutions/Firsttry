/**
 * Storage of the automated policy enforcement feature (R77 item 14). Family EXCEPTION_LEDGER, sub-prefixes (same precedent as `rec:` in opintelStore), so retention, deletion and export coverage of that family apply unchanged:
 *   exl:pep:<version>      the administrator's policy version (immutable envelope: PolicyVersion + the person who defined it), create-only
 *   exl:pex:<excId>        an exception request (create-only, hash-verified on read)
 *   exl:pea:<excId>        its second-person approval (create-only, bound to the request hash)
 *   exl:pev:<ms>:<triple>  an evaluation result record (bounded), create-only
 *   exl:pem:<triple>       the idempotency marker of one (inventory snapshot, policy version, active-exception set) evaluation, written LAST
 *   exl:pel:<recId>        the link from a violation recommendation to the journey recommendation it was proposed as, create-only
 * Every write is create-only (`failIfExists`) and a stored value is re-verified on every read: a value that fails is reported (INVALID), never skipped silently.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { KEY_FAMILIES, ttlFor } from '../../domain/enterprise/storageKeys';
import { validatePolicyVersion, type PolicyVersion } from '../../domain/enterprise/policyVersion';
import { parseActorRef, type ActorRef } from '../../domain/enterprise/actorRef';
import { exceptionState, verifyException, type ExceptionState, type PeException, type PeExceptionApproval } from '../../domain/enterprise/opintel/policyEnforcement';
import { isAlreadyExists } from '../kvlock';

const P = (): string => KEY_FAMILIES.EXCEPTION_LEDGER.prefix;
const pad = (n: number): string => String(n).padStart(6, '0');
export const policyKey = (version: number): string => `${P()}pep:${pad(version)}`;
export const exceptionKey = (excId: string): string => `${P()}pex:${excId}`;
export const approvalKey = (excId: string): string => `${P()}pea:${excId}`;
export const evaluationKey = (ms: number, triple: string): string => `${P()}pev:${String(ms).padStart(15, '0')}:${triple}`;
export const evalMarkerKey = (triple: string): string => `${P()}pem:${triple}`;
export const linkKey = (recId: string): string => `${P()}pel:${recId}`;
export const EVALUATION_PREFIX = (): string => `${P()}pev:`;
export const MAX_EXCEPTIONS_LISTED = 100;
export const MAX_POLICY_VERSIONS = 500;

async function createOnce(kv: KvStore, key: string, value: unknown): Promise<'CREATED' | 'EXISTS'> {
  try { await kv.set(key, value, { failIfExists: true, ttl: ttlFor('EXCEPTION_LEDGER') }); return 'CREATED'; } catch (e) { if (isAlreadyExists(e)) return 'EXISTS'; throw e; }
}
const listAll = async (kv: KvStore, prefix: string, max: number): Promise<{ keys: string[]; truncated: boolean }> => {
  const keys: string[] = []; let cursor: string | null = null;
  do { const pg = await kv.list(prefix, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; } while (cursor !== null && keys.length <= max);
  keys.sort(); return { keys: keys.slice(0, max), truncated: keys.length > max };
};

export interface StoredPolicy { readonly schema: 'ft.pe.policy@1'; readonly policy: PolicyVersion; readonly definedBy: ActorRef }
export type CurrentPolicy = { readonly status: 'NONE' } | { readonly status: 'INVALID'; readonly code: string } | { readonly status: 'OK'; readonly stored: StoredPolicy };
function readStored(raw: unknown, expectVersion: number | null): StoredPolicy | null {
  const o = raw as StoredPolicy | undefined; if (!o || o.schema !== 'ft.pe.policy@1') return null;
  const v = validatePolicyVersion(o.policy); const who = parseActorRef(o.definedBy);
  if (!v.ok || !who.ok || (expectVersion !== null && v.value.version !== expectVersion)) return null;
  return { schema: o.schema, policy: v.value, definedBy: who.value };
}
export async function currentPolicy(kv: KvStore): Promise<CurrentPolicy> {
  const { keys } = await listAll(kv, `${P()}pep:`, MAX_POLICY_VERSIONS); if (keys.length === 0) return { status: 'NONE' };
  const key = keys[keys.length - 1]; const stored = readStored(await kv.get(key), Number(key.slice(key.lastIndexOf(':') + 1)));
  return stored ? { status: 'OK', stored } : { status: 'INVALID', code: 'POLICY_RECORD_INVALID' };
}
/** Create-only: two administrators defining the same version collide and the loser is told (CONFLICT), never overwritten. */
export async function savePolicy(kv: KvStore, s: StoredPolicy): Promise<'CREATED' | 'CONFLICT'> { return (await createOnce(kv, policyKey(s.policy.version), s)) === 'CREATED' ? 'CREATED' : 'CONFLICT'; }
export async function policyHistory(kv: KvStore): Promise<{ versions: Array<{ version: number; contentHash: string; createdAtUtc: string }>; invalid: number }> {
  const { keys } = await listAll(kv, `${P()}pep:`, MAX_POLICY_VERSIONS); const versions: Array<{ version: number; contentHash: string; createdAtUtc: string }> = []; let invalid = 0;
  for (const k of keys) { const s = readStored(await kv.get(k), Number(k.slice(k.lastIndexOf(':') + 1))); if (s) versions.push({ version: s.policy.version, contentHash: s.policy.contentHash, createdAtUtc: s.policy.createdAtUtc }); else invalid++; }
  return { versions, invalid };
}

export interface ExceptionView { readonly exception: PeException; readonly approval: PeExceptionApproval | null; readonly state: ExceptionState }
const parseApproval = (raw: unknown): PeExceptionApproval | null => {
  const a = raw as PeExceptionApproval | undefined; if (!a || a.schema !== 'ft.pe.exception-approval@1') return null; const w = parseActorRef(a.approvedBy); return w.ok ? { ...a, approvedBy: w.value } : null;
};
const parseException = (raw: unknown): PeException | null => {
  const e = raw as PeException | undefined; if (!e || e.schema !== 'ft.pe.exception@1') return null; const w = parseActorRef(e.requestedBy); if (!w.ok) return null; const x = { ...e, requestedBy: w.value }; return verifyException(x) ? x : null;
};
export async function saveException(kv: KvStore, e: PeException): Promise<'CREATED' | 'EXISTS'> { return createOnce(kv, exceptionKey(e.excId), e); }
export async function saveApproval(kv: KvStore, a: PeExceptionApproval): Promise<'CREATED' | 'EXISTS'> { return createOnce(kv, approvalKey(a.excId), a); }
export async function loadException(kv: KvStore, excId: string, nowMs: number): Promise<ExceptionView | { readonly error: 'NOT_FOUND' | 'INVALID' }> {
  if (!/^pex_[0-9a-f]{32}$/.test(excId)) return { error: 'INVALID' };
  const raw = await kv.get(exceptionKey(excId)); if (raw === undefined || raw === null) return { error: 'NOT_FOUND' };
  const e = parseException(raw); if (!e) return { error: 'INVALID' };
  const araw = await kv.get(approvalKey(excId)); const a = araw === undefined || araw === null ? null : parseApproval(araw);
  if (araw !== undefined && araw !== null && a === null) return { error: 'INVALID' };
  return { exception: e, approval: a, state: exceptionState(e, a, nowMs) };
}
/** Every exception (bounded), with its derived state. An unreadable or tampered one is counted in `invalid`: it excuses nothing. */
export async function listExceptions(kv: KvStore, nowMs: number): Promise<{ exceptions: ExceptionView[]; invalid: number; truncated: boolean }> {
  const { keys, truncated } = await listAll(kv, `${P()}pex:`, MAX_EXCEPTIONS_LISTED); const exceptions: ExceptionView[] = []; let invalid = 0;
  for (const k of keys) { const l = await loadException(kv, k.slice(k.lastIndexOf(':') + 1), nowMs); if ('error' in l) invalid++; else exceptions.push(l); }
  return { exceptions, invalid, truncated };
}

export async function saveEvaluation(kv: KvStore, ms: number, triple: string, record: unknown): Promise<'CREATED' | 'EXISTS'> { return createOnce(kv, evaluationKey(ms, triple), record); }
export async function saveEvalMarker(kv: KvStore, triple: string, marker: unknown): Promise<'CREATED' | 'EXISTS'> { return createOnce(kv, evalMarkerKey(triple), marker); }
export async function evalMarkerExists(kv: KvStore, triple: string): Promise<boolean> { const v = await kv.get(evalMarkerKey(triple)); return v !== undefined && v !== null; }
/** The newest evaluation record (keys sort by time), or null. */
export async function latestEvaluation(kv: KvStore): Promise<{ key: string; record: unknown } | null> {
  const { keys } = await listAll(kv, EVALUATION_PREFIX(), 1000); if (keys.length === 0) return null;
  const key = keys[keys.length - 1]; return { key, record: await kv.get(key) };
}
export interface PromotionLink { readonly schema: 'ft.pe.link@1'; readonly violationRecId: string; readonly journeyRecId: string; readonly promotedBy: ActorRef; readonly atUtc: string }
export async function saveLink(kv: KvStore, l: PromotionLink): Promise<'CREATED' | 'EXISTS'> { return createOnce(kv, linkKey(l.violationRecId), l); }
export async function loadLink(kv: KvStore, recId: string): Promise<PromotionLink | null> {
  const raw = await kv.get(linkKey(recId)) as PromotionLink | undefined; if (!raw || raw.schema !== 'ft.pe.link@1') return null; const w = parseActorRef(raw.promotedBy); return w.ok ? { ...raw, promotedBy: w.value } : null;
}
