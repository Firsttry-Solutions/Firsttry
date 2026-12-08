/**
 * Independent storage verification for the deletion receipt (R76). Re-enumerates the COMPLETE intended storage population through the real KvStore adapter port (the same
 * adapter the deletion used, but a fresh listing, not the deletion step's own bookkeeping): every registered plain KVS family by prefix, every `ftgov` entity cell family by
 * GOVERNANCE_ENTITY_PREFIXES (the adapter merges plain keys and cells of a prefix), the `ftjob` entity families, the legacy evidence keys (DELETION_COVERAGE) and the per-install
 * secret. Counts only. A family whose listing throws (or whose entity listing is unavailable) is reported as null = NOT ENUMERABLE, never as zero.
 * The `ftlock` entity is not enumerated: it holds only the coordination lease (no evidence) and is held by the operation itself while it runs (stated as a scope note).
 */
import { listAllKeys, type KvStore } from '../../domain/enterprise/kvPort';
import { DELETION_COVERAGE, GOVERNANCE_ENTITY_PREFIXES, KEY_FAMILIES, familyForKey, type KeyFamilyId } from '../../domain/enterprise/storageKeys';
import { enumerateRunKeys } from '../../domain/enterprise/runKeys';
import type { PopulationCounts } from '../../domain/enterprise/deletionReceipt';
import type { EnterpriseAuthorisation, EnterpriseRuntime } from './deletionWiring';

const ENTITY_FAMILIES: ReadonlySet<KeyFamilyId> = new Set(['JOB_ENTITY', 'CONTROL_RECORD']);
export const RECEIPT_SCOPE_NOTES: readonly string[] = Object.freeze([
  'ftlock (coordination lease entity) is not enumerated: it holds no evidence and is held by the deletion itself while it runs.',
  'Keys outside every registered family and legacy pattern cannot be discovered by prefix and are not covered.',
]);

/** Point-read at most this many listed keys per family in the AFTER pass: a listing is eventually consistent and may report a key that no longer exists (a ghost); a key whose strict read is absent is not counted. Above the bound the raw listing count is used. */
const GHOST_CHECK_MAX = 200;
async function count(kv: KvStore, prefix: string, max: number, verifyListed: boolean): Promise<number | null> {
  try {
    const keys = await listAllKeys(kv, prefix, max);
    if (!verifyListed || keys.length === 0 || keys.length > GHOST_CHECK_MAX) return keys.length;
    let present = 0; for (const k of keys) { try { if ((await kv.get(k)) !== undefined) present++; } catch { present++; } }
    return present;
  } catch { return null; }
}

export async function enumeratePopulation(rt: Pick<EnterpriseRuntime, 'kv' | 'entityListing' | 'secrets'>, opts: { max?: number; verifyListed?: boolean } = {}): Promise<PopulationCounts> {
  const max = opts.max ?? 50_000; const vl = opts.verifyListed === true; const families: Record<string, number | null> = {};
  for (const f of Object.keys(KEY_FAMILIES) as KeyFamilyId[]) families[f] = ENTITY_FAMILIES.has(f) && !rt.entityListing ? null : await count(rt.kv, KEY_FAMILIES[f].prefix, max, vl);
  const used = new Map<string, number>();
  for (const p of GOVERNANCE_ENTITY_PREFIXES) {
    const base = `FTGOV_CELLS:${familyForKey(`${p}x`) ?? 'UNREGISTERED'}`; const n = (used.get(base) ?? 0) + 1; used.set(base, n);
    families[n === 1 ? base : `${base}#${n}`] = rt.entityListing ? await count(rt.kv, p, max, vl) : null;
  }
  for (const row of DELETION_COVERAGE) {
    if (row.source !== 'EXISTING_EVIDENCE') continue;
    const label = `LEGACY:${row.pattern}`;
    if (row.match === 'PREFIX') families[label] = await count(rt.kv, row.pattern, max, vl);
    else { try { families[label] = (await rt.kv.get(row.pattern)) === undefined ? 0 : 1; } catch { families[label] = null; } }
  }
  if (rt.secrets) { const p = rt.secrets.installSecretPresent; families.INSTALL_SECRET = typeof p === 'function' ? await p().then((b) => (b ? 1 : 0), () => null) : null; }
  return { families };
}

/** Number of keys still present for the runs a selective deletion authorised (null = not enumerable). */
export async function countAuthorisedRunKeys(rt: Pick<EnterpriseRuntime, 'kv'>, auth: Pick<EnterpriseAuthorisation, 'runIds'>): Promise<number | null> {
  try { let n = 0; for (const id of auth.runIds) n += (await enumerateRunKeys(id, rt.kv)).keys.length; return n; } catch { return null; }
}
