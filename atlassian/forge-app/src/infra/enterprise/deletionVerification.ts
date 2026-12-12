/**
 * Independent storage verification for the deletion receipt (R76). Re-enumerates the COMPLETE intended storage population through the real KvStore adapter port (the same
 * adapter the deletion used, but a fresh listing, not the deletion step's own bookkeeping): every registered plain KVS family by prefix, every `ftgov` entity cell family by
 * GOVERNANCE_ENTITY_PREFIXES (the adapter merges plain keys and cells of a prefix), the `ftjob` entity families, the legacy evidence keys (DELETION_COVERAGE) and the per-install
 * secret. Counts only. A family whose listing throws (or whose entity listing is unavailable) is reported as null = NOT ENUMERABLE, never as zero.
 * The `ftlock` entity is not enumerated: it holds only the coordination lease (no evidence) and is held by the operation itself while it runs (stated as a scope note).
 */
import { LIST_PAGE_SIZE, type KvStore } from '../../domain/enterprise/kvPort';
import { DELETION_COVERAGE, GOVERNANCE_ENTITY_PREFIXES, KEY_FAMILIES, familyForKey, controlRecordKey, CONTROL_RECORD_NAMES, entitlementObservationKey, exlHeadKey, exlProgressKey, type KeyFamilyId } from '../../domain/enterprise/storageKeys';
import { enumerateRunKeys } from '../../domain/enterprise/runKeys';
import { errorFields } from '../../shared/safeLog';
import type { PopulationCounts } from '../../domain/enterprise/deletionReceipt';
import { ALL_SECRET_KEYS, type EnumerationCoverage } from '../../domain/enterprise/deletionCoverage';
import type { EnterpriseAuthorisation, EnterpriseRuntime } from './deletionWiring';

const ENTITY_FAMILIES: ReadonlySet<KeyFamilyId> = new Set(['JOB_ENTITY', 'CONTROL_RECORD']);
export const RECEIPT_SCOPE_NOTES: readonly string[] = Object.freeze([
  'ftlock (coordination lease entity) is not enumerated: it holds no evidence and is held by the deletion itself while it runs.',
  'Keys outside every registered family and legacy pattern cannot be discovered by prefix and are not covered.',
  'First-run and installation-marker keys are outside the deletion tool by an earlier decision (see the storage registry); the backbone sentinel and scheduler-lock keys hold no evidence and are likewise outside it.',
  'The pre-R77 collection prefix t/ cannot hold a record (the platform refuses its keys) and is listed best-effort. A record written to an undeclared key (observed by the storage write guard) caps the deletion at IDENTIFIED: it cannot be enumerated.',
  'Legacy status, ledger, audit-snapshot, installation-id, verify-audit, governance-action, drift-acknowledgement, baseline, attestation, job, phase 4 timeline, phase 6 snapshot and status-snapshot keys are deleted with the evidence (R77 storage registry rows). Tenant-first phase 6 keys are discovered only under this installation\'s own tenant tokens (cloud id, installation id); records an earlier app version stored under another token cannot be discovered by prefix and are not covered.',
]);

/** Point-read at most this many listed keys per family in the AFTER pass: a listing is eventually consistent and may report a key that no longer exists (a ghost); a key whose strict read is absent is not counted. Above the bound the raw listing count is used. */
const GHOST_CHECK_MAX = 200;
export interface Counted { n: number | null; coverage: EnumerationCoverage; /** Error code when the family could not be enumerated. */ code?: string }
/** Lists `prefix` to exhaustion (every cursor followed). Stops at `max` keys and reports ENUMERATED_PAGE_LIMIT (a LOWER bound, never an empty family); a throwing listing is NOT_ENUMERABLE. */
async function count(kv: KvStore, prefix: string, max: number, verifyListed: boolean): Promise<Counted> {
  try {
    const keys: string[] = []; let cursor: string | null = null; let limited = false;
    do { const p = await kv.list(prefix, cursor, LIST_PAGE_SIZE); keys.push(...p.keys); cursor = p.nextCursor; if (keys.length >= max && cursor) { limited = true; break; } } while (cursor);
    if (limited) return { n: keys.length, coverage: 'ENUMERATED_PAGE_LIMIT' };
    if (!verifyListed || keys.length === 0 || keys.length > GHOST_CHECK_MAX) return { n: keys.length, coverage: 'ENUMERATED_COMPLETE' };
    let present = 0; for (const k of keys) { try { if ((await kv.get(k)) !== undefined) present++; } catch { present++; } }
    return { n: present, coverage: 'ENUMERATED_COMPLETE' };
  } catch (listError) { return { n: null, coverage: 'NOT_ENUMERABLE', code: errorFields(listError).errorCode || 'LIST_FAILED' }; }
}

export type SecretsPresentOutcome = { ok: true; checked: number; present: number } | { ok: false; code: string };
/** Number of secret keys (of every secret family) that still read back as present (direct point reads; secret storage is not listable). `{ ok: false, code }` = not verifiable (never zero present). */
export async function countSecretsPresentOutcome(rt: Pick<EnterpriseRuntime, 'secrets'>, o: { excludeSigningKey?: boolean } = {}): Promise<SecretsPresentOutcome> {
  const f = rt.secrets?.secretsPresent; if (typeof f !== 'function') return { ok: false, code: 'SECRETS_PORT_ABSENT' };
  try { const r = await f.call(rt.secrets, o); return { ok: true, checked: r.checked, present: r.present }; } catch (secretsReadError) {
    return { ok: false, code: errorFields(secretsReadError).errorCode || 'SECRETS_READ_FAILED' };
  }
}
/** null is NOT 'zero present': the caller reports the secrets as not verifiable (SECRETS_NOT_VERIFIED). */
export async function countSecretsPresent(rt: Pick<EnterpriseRuntime, 'secrets'>, o: { excludeSigningKey?: boolean } = {}): Promise<{ checked: number; present: number } | null> {
  const r = await countSecretsPresentOutcome(rt, o);
  return r.ok ? { checked: r.checked, present: r.present } : null;
}

export async function enumeratePopulation(rt: Pick<EnterpriseRuntime, 'kv' | 'entityListing' | 'secrets'>, opts: { max?: number; verifyListed?: boolean } = {}): Promise<PopulationCounts> {
  const max = opts.max ?? 50_000; const vl = opts.verifyListed === true; const families: Record<string, number | null> = {}; const coverage: Record<string, EnumerationCoverage> = {};
  const codes: Record<string, string> = {};
  const put = (label: string, c: Counted) => { families[label] = c.n; coverage[label] = c.coverage; if (c.code) codes[label] = c.code; };
  for (const f of Object.keys(KEY_FAMILIES) as KeyFamilyId[]) put(f, ENTITY_FAMILIES.has(f) && !rt.entityListing ? { n: null, coverage: 'NOT_ENUMERABLE' } : await count(rt.kv, KEY_FAMILIES[f].prefix, max, vl));
  const used = new Map<string, number>();
  for (const p of GOVERNANCE_ENTITY_PREFIXES) {
    const base = `FTGOV_CELLS:${familyForKey(`${p}x`) ?? 'UNREGISTERED'}`; const n = (used.get(base) ?? 0) + 1; used.set(base, n);
    put(n === 1 ? base : `${base}#${n}`, rt.entityListing ? await count(rt.kv, p, max, vl) : { n: null, coverage: 'NOT_ENUMERABLE' });
  }
  for (const row of DELETION_COVERAGE) {
    if (row.source !== 'EXISTING_EVIDENCE') continue;
    const label = `LEGACY:${row.pattern}`;
    if (row.match === 'PREFIX') put(label, await count(rt.kv, row.pattern, max, vl));
    else { try { families[label] = (await rt.kv.get(row.pattern)) === undefined ? 0 : 1; coverage[label] = 'DIRECT_KEY_VERIFIED'; } catch (readError) { families[label] = null; coverage[label] = 'NOT_ENUMERABLE'; codes[label] = errorFields(readError).errorCode || 'READ_FAILED'; } }
  }
  if (rt.secrets) {
    const p = rt.secrets.installSecretPresent;
    families.INSTALL_SECRET = typeof p === 'function' ? await p().then((b) => (b ? 1 : 0), (installSecretError) => { codes.INSTALL_SECRET = errorFields(installSecretError).errorCode || 'READ_FAILED'; return null; }) : null; coverage.INSTALL_SECRET = typeof p === 'function' && families.INSTALL_SECRET !== null ? 'DIRECT_KEY_VERIFIED' : 'NOT_ENUMERABLE';
    // Derived secrets only (actor secret, keyed-reference generations): the receipt signing key is created BY the operation, so counting it would read as growth; it is verified separately (VerificationBlock).
    const sp = await countSecretsPresentOutcome({ secrets: rt.secrets }, { excludeSigningKey: true });
    families.SECRETS_DERIVED = 'present' in sp ? sp.present : null; coverage.SECRETS_DERIVED = 'present' in sp ? 'DIRECT_KEY_VERIFIED' : 'NOT_ENUMERABLE'; if ('code' in sp) codes.SECRETS_DERIVED = sp.code;
  }
  return Object.keys(codes).length > 0 ? { families, coverage, codes } : { families, coverage };
}

export type AuthorisedRunKeysOutcome = { ok: true; n: number } | { ok: false; code: string };
/** Number of keys still present for the runs a selective deletion authorised; `{ ok: false, code }` = not enumerable (never read as zero). */
export async function countAuthorisedRunKeysOutcome(rt: Pick<EnterpriseRuntime, 'kv'>, auth: Pick<EnterpriseAuthorisation, 'runIds'>): Promise<AuthorisedRunKeysOutcome> {
  try { let n = 0; for (const id of auth.runIds) n += (await enumerateRunKeys(id, rt.kv)).keys.length; return { ok: true, n }; } catch (enumerationError) {
    return { ok: false, code: errorFields(enumerationError).errorCode || 'ENUMERATION_FAILED' };
  }
}
/** null = not enumerable (never read as zero); the receipt lists it as a limitation. */
export async function countAuthorisedRunKeys(rt: Pick<EnterpriseRuntime, 'kv'>, auth: Pick<EnterpriseAuthorisation, 'runIds'>): Promise<number | null> {
  const r = await countAuthorisedRunKeysOutcome(rt, auth);
  return r.ok ? r.n : null;
}

/** Deterministic singleton keys of the registered families (derived, never listed): the control records, the exception-ledger head and progress, the entitlement observation. Read directly; absent after deletion. */
export const fixedKnownKeys = (): string[] => [...CONTROL_RECORD_NAMES.map((n) => controlRecordKey(n)), exlHeadKey(), exlProgressKey(), entitlementObservationKey()];

/**
 * DIRECT VERIFICATION: point-reads (strongly consistent) every key in `keys` from `from`, within the deadline, in parallel chunks. A listing may omit a key or lag; a `get` cannot. Returns the keys
 * that are STILL PRESENT, how many were checked and the next index (== keys.length when finished). A read that throws counts as present (never as absent).
 */
export async function directVerifyKeys(kv: Pick<KvStore, 'get'>, keys: readonly string[], opts: { from?: number; deadlineMs?: number; chunk?: number; /** At most this many reads in this call (the platform limits requests per second; the caller resumes from `next`). */ maxKeys?: number } = {}): Promise<{ checked: number; present: string[]; next: number; unreadable: number }> {
  const chunk = opts.chunk ?? 50; const deadline = opts.deadlineMs ?? Number.POSITIVE_INFINITY; let i = opts.from ?? 0; const present: string[] = []; let checked = 0; let unreadable = 0;
  const stop = opts.maxKeys === undefined ? keys.length : Math.min(keys.length, i + opts.maxKeys);
  while (i < stop && Date.now() <= deadline) {
    const slice = keys.slice(i, Math.min(i + chunk, stop));
    const vals = await Promise.all(slice.map(async (k) => { try { return (await kv.get(k)) !== undefined; } catch { unreadable++; return true; } }));
    slice.forEach((k, j) => { if (vals[j]) present.push(k); }); checked += slice.length; i += slice.length;
  }
  return { checked, present, next: i, unreadable };
}
void ALL_SECRET_KEYS;
