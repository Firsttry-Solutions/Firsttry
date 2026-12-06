/**
 * Stable resource identities beyond projects. Rule for every kind: key and name are LABELS, the id is the IDENTITY, and an absent id means the identity is
 * UNVERIFIED (it is never promoted from a name). Projects keep their own helpers (projectIdentity.ts); this family adds groups, roles and permission schemes.
 * Accounts are never identities: only an opaque, NON-PERSISTENT token that lives in memory for one scope, cannot be serialised, and is unlinkable across scopes.
 */
import { createHash } from 'crypto';
import { containsDirectIdentifier } from './actorRef';

export const RESOURCE_KINDS = ['PROJECT', 'GROUP', 'ROLE', 'PERMISSION_SCHEME', 'ACCOUNT'] as const;
export type ResourceKind = typeof RESOURCE_KINDS[number];
export type RecordedResourceKind = Exclude<ResourceKind, 'ACCOUNT'>;
export interface ResourceIdentity { kind: RecordedResourceKind; id: string | null; label: string | null; verified: boolean }

const ID_FIELD: Record<RecordedResourceKind, string> = { PROJECT: 'id', GROUP: 'groupId', ROLE: 'id', PERMISSION_SCHEME: 'id' };
const LABEL_FIELD: Record<RecordedResourceKind, string> = { PROJECT: 'key', GROUP: 'name', ROLE: 'name', PERMISSION_SCHEME: 'name' };

/** Only a non-empty string or a finite number counts as an id; objects, arrays, booleans and empty values do not. */
const idOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);
/** A label is display text: a string that does not look like an e-mail address or account id, bounded to 200 characters. */
const labelOf = (v: unknown): string | null => (typeof v === 'string' && v !== '' && v.length <= 200 && !containsDirectIdentifier(v) ? v : null);

export function resourceIdentityOf(kind: RecordedResourceKind, record: unknown): ResourceIdentity {
  if (!(kind in ID_FIELD)) throw new Error('RESOURCE_KIND_INVALID');
  const r = (record && typeof record === 'object' ? record : {}) as Record<string, unknown>;
  const id = idOf(r[ID_FIELD[kind]]);
  return { kind, id, label: labelOf(r[LABEL_FIELD[kind]]), verified: id !== null };
}

export type ResourceRelation = 'SAME_RESOURCE_SAME_LABEL' | 'SAME_RESOURCE_RENAMED' | 'DIFFERENT_RESOURCE_SAME_LABEL' | 'DIFFERENT_RESOURCE' | 'IDENTITY_UNVERIFIED' | 'KIND_MISMATCH';

export function relateResources(a: ResourceIdentity, b: ResourceIdentity): ResourceRelation {
  if (a.kind !== b.kind) return 'KIND_MISMATCH';
  if (!a.verified || !b.verified) return 'IDENTITY_UNVERIFIED';
  const sameLabel = a.label !== null && a.label === b.label;
  if (a.id === b.id) return sameLabel || (a.label === null && b.label === null) ? 'SAME_RESOURCE_SAME_LABEL' : 'SAME_RESOURCE_RENAMED';
  return sameLabel ? 'DIFFERENT_RESOURCE_SAME_LABEL' : 'DIFFERENT_RESOURCE';
}

export interface ResourceDiff {
  renamed: Array<{ id: string; from: string; to: string }>;
  labelReused: Array<{ label: string; olderId: string; newerId: string }>;
  missingFromNewer: string[];
  newInNewer: string[];
  unverified: { older: number; newer: number };
  duplicateIds: { older: string[]; newer: string[] };
  identityComplete: boolean;
}

function indexOf(kind: RecordedResourceKind, list: unknown) {
  if (!Array.isArray(list)) throw new Error('INVENTORY_NOT_AN_ARRAY');
  const byId = new Map<string, ResourceIdentity>(); const dup = new Set<string>(); let unverified = 0;
  for (const rec of list) {
    const x = resourceIdentityOf(kind, rec);
    if (!x.verified) { unverified++; continue; }
    const id = x.id as string;
    if (byId.has(id) || dup.has(id)) { dup.add(id); byId.delete(id); continue; }
    byId.set(id, x);
  }
  return { byId, duplicates: [...dup].sort(), unverified };
}
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Compare two inventories of one kind by id. Deterministic; unverified and duplicate-id entries are counted, never matched by label. */
export function diffResourceInventories(kind: RecordedResourceKind, older: unknown, newer: unknown): ResourceDiff {
  const o = indexOf(kind, older), n = indexOf(kind, newer);
  const renamed: ResourceDiff['renamed'] = []; const labelReused: ResourceDiff['labelReused'] = [];
  const newerByLabel = new Map<string, string>(); for (const x of n.byId.values()) if (x.label) newerByLabel.set(x.label, x.id as string);
  for (const [id, a] of o.byId) {
    const b = n.byId.get(id);
    if (b && a.label && b.label && a.label !== b.label) renamed.push({ id, from: a.label, to: b.label });
    if (a.label) { const other = newerByLabel.get(a.label); if (other !== undefined && other !== id) labelReused.push({ label: a.label, olderId: id, newerId: other }); }
  }
  return {
    renamed: renamed.sort((x, y) => cmp(x.id, y.id)), labelReused: labelReused.sort((x, y) => cmp(x.label, y.label)),
    missingFromNewer: [...o.byId.keys()].filter(id => !n.byId.has(id)).sort(cmp), newInNewer: [...n.byId.keys()].filter(id => !o.byId.has(id)).sort(cmp),
    unverified: { older: o.unverified, newer: n.unverified }, duplicateIds: { older: o.duplicates, newer: n.duplicates },
    identityComplete: o.unverified === 0 && n.unverified === 0 && o.duplicates.length === 0 && n.duplicates.length === 0,
  };
}

// ---- accounts: opaque, non-persistent tokens ---------------------------------------------------------------------------------------------------------

const ACCOUNT_INPUT = /^[A-Za-z0-9:_.-]{1,128}$/;

/** In-memory only. Serialising it throws; it is a class instance, so governance payload validation rejects it; its value is private. */
export class AccountToken {
  readonly #value: string;
  constructor(value: string) { this.#value = value; Object.freeze(this); }
  equals(other: unknown): boolean { return other instanceof AccountToken && other.#value === this.#value; }
  toJSON(): never { throw new Error('ACCOUNT_TOKEN_NOT_PERSISTABLE'); }
  toString(): string { return '[ephemeral-account-token]'; }
}

/**
 * A scope (for example one request or one collection run) with its own salt. The same identifier yields the same token inside the scope; another scope (another
 * salt) yields an unlinkable token. The identifier is hashed immediately and not retained; the salt comes from an injected source, never from ambient randomness.
 */
export class AccountTokenScope {
  readonly #salt: string;
  constructor(saltSource: () => string) {
    const s = saltSource();
    if (typeof s !== 'string' || s.length < 1) throw new Error('ACCOUNT_TOKEN_SALT_INVALID');
    this.#salt = s;
  }
  tokenFor(identifier: string): AccountToken {
    if (typeof identifier !== 'string' || !ACCOUNT_INPUT.test(identifier)) throw new Error('ACCOUNT_TOKEN_INPUT_INVALID');
    return new AccountToken(createHash('sha256').update(`${this.#salt}\n${identifier}`, 'utf8').digest('hex').slice(0, 32));
  }
}

export const sameAccount = (a: unknown, b: unknown): boolean => a instanceof AccountToken && a.equals(b);
