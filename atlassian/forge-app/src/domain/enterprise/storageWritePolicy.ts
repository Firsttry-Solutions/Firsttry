/**
 * R77 storage WRITE policy. Pure, platform-free. Decides whether a persistent write (plain KVS key, secret key, Custom Entity record) is DECLARED, i.e. classified by the storage registry
 * (deletionCoverage.ts STORAGE_REGISTRY, which delete-all, verification and the inventories are built from). It is evaluated at the moment of the write by the guard in
 * infra/storageWriteGuard.ts, so a key that a developer forgot to register is caught even though no inventory scan, source scan or test ever listed it.
 */
import { registryRowsOfKey, registryRowsOfSecretKey } from './deletionCoverage';
import { GOVERNANCE_ENTITY_PREFIXES, isLogicalJobEntityKey } from './storageKeys';

/** The Custom Entities of manifest.yml (app.storage.entities; pinned by a test). */
export const DECLARED_ENTITY_NAMES: readonly string[] = Object.freeze(['ftgov', 'ftjob', 'ftlock']);
/** ftlock record ids (infra/kvlock.ts SCAN_LOCK_ID, infra/enterprise/licenceCoordination.ts LICENCE_LEASE_ID). */
export const FTLOCK_RECORD_IDS: readonly string[] = Object.freeze(['scan', 'licrefresh']);
/** ftjob control record ids (infra/enterprise/entityStore.ts CONTROL_ENTITY_KEY values; pinned by a test). */
export const FTJOB_CONTROL_IDS: readonly string[] = Object.freeze(['control', 'flags', 'roles', 'identity', 'auditors', 'sigkeys', 'auditret', 'evidret']);

export type WriteKind = 'KVS' | 'SECRET' | 'ENTITY';
export interface WriteDescriptor { readonly kind: WriteKind; readonly key: unknown; readonly entityName?: unknown }

export function isDeclaredWrite(w: WriteDescriptor): boolean {
  const key = w.key;
  if (typeof key !== 'string' || key.length === 0) return false;
  if (w.kind === 'KVS') return registryRowsOfKey(key).length > 0;
  if (w.kind === 'SECRET') return registryRowsOfSecretKey(key).length > 0;
  const name = w.entityName;
  if (typeof name !== 'string' || !DECLARED_ENTITY_NAMES.includes(name)) return false;
  if (name === 'ftlock') return FTLOCK_RECORD_IDS.includes(key);
  if (name === 'ftjob') return key.startsWith('job:') && key.length > 4 || FTJOB_CONTROL_IDS.includes(key) || isLogicalJobEntityKey(key);
  return GOVERNANCE_ENTITY_PREFIXES.some((p) => key.startsWith(p) && key.length > p.length);
}

/**
 * A log-safe description of a write: the kind, and the key's first token (letters, digits, `_`, `-`, at most 24 characters; an identifier-looking token is masked). Never the whole key and never a value:
 * keys of an undeclared space can embed tenant or person identifiers.
 */
export function writeShape(w: WriteDescriptor): string {
  const kind = w.kind === 'ENTITY' ? `ENTITY:${typeof w.entityName === 'string' ? w.entityName.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 16) : '?'}` : w.kind;
  if (typeof w.key !== 'string' || w.key.length === 0) return `${kind}:<invalid-key>`;
  const head = (w.key.split(/[:/.\s#]/)[0] ?? '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 24);
  const masked = /^[0-9a-fA-F-]{16,}$/.test(head) || /\d{6,}/.test(head) ? '<id>' : head || '<empty>';
  return `${kind}:${masked}`;
}
