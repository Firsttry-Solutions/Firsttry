/**
 * Custom Entity access (R66 Integration A): get, create-if-absent, compare-and-set on `seq`, delete, query by index. Used for the `ftjob` entity (job records, control
 * records) and shaped like infra/kvlock.ts (the `ftlock` pattern): conditional writes are ONE `kvs.transact()` with an entity condition; create-only is FAIL_IF_EXISTS.
 * Forge objects are injected (this file imports nothing from Forge). Control records are written WITHOUT a TTL (an expiry would silently re-enable a kill switch).
 *
 * Logical keys: the pure planners see the entity families as keys `ft:gov:v1:ejob:<id>` and `ft:gov:v1:ectl:<name>`; ENTITY_KEY_OF maps them to the entity key
 * (`job:<id>` and `control` / `flags`, the keys the Lane 2 store uses). Hosted index-query behaviour is UNVERIFIED (no Forge CLI / tenant here).
 */
import { KEY_FAMILIES } from '../../domain/enterprise/storageKeys';

export const FTJOB_ENTITY = 'ftjob';
export interface FtjobValue { role?: string; phase?: string; state?: string; contextKind?: string; seq: number; createdAt?: number; updatedAt?: number; leaseExpiresAt?: number; resumeAfter?: number; record?: unknown }
const STR = ['role', 'phase', 'state', 'contextKind'] as const; const NUM = ['createdAt', 'updatedAt', 'leaseExpiresAt', 'resumeAfter'] as const;
/** Strict shape check against the manifest attributes (a platform type error would otherwise surface only in a hosted run). Returns problems. */
export function validateFtjobValue(v: unknown): string[] {
  const p: string[] = [];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return ['NOT_AN_OBJECT'];
  const o = v as Record<string, unknown>;
  const allowed = new Set<string>([...STR, ...NUM, 'seq', 'record']);
  for (const k of Object.keys(o)) if (!allowed.has(k)) p.push(`UNKNOWN_ATTRIBUTE:${k}`);
  if (typeof o.seq !== 'number' || !Number.isInteger(o.seq) || o.seq < 0) p.push('SEQ_INVALID');
  for (const k of STR) if (o[k] !== undefined && typeof o[k] !== 'string') p.push(`NOT_A_STRING:${k}`);
  for (const k of NUM) if (o[k] !== undefined && (typeof o[k] !== 'number' || !Number.isFinite(o[k] as number))) p.push(`NOT_A_NUMBER:${k}`);
  return p;
}

export interface EntityPorts {
  readonly kvs: any;
  readonly Filter: new () => { and(p: string, c: unknown): unknown };
  readonly FilterConditions: { equalTo(v: unknown): unknown };
}
export type CreateOutcome<T> = { created: true } | { created: false; existing: T };
export type CasOutcome<T> = { ok: true } | { ok: false; reason: 'CONFLICT' | 'ABSENT'; current: T | null };

const isExists = (e: any): boolean => /already.?exist|key.?exist|conflict/i.test(`${e?.code ?? ''} ${e?.message ?? ''}`) || e?.responseDetails?.status === 409 || e?.status === 409 || e?.responseDetails?.status === 412;

export class EntityStore<T extends { seq: number } = FtjobValue> {
  constructor(private readonly ports: EntityPorts, readonly entityName: string = FTJOB_ENTITY, private readonly validate: (v: unknown) => string[] = validateFtjobValue, private readonly ttlOf: (key: string) => { unit: 'DAYS'; value: number } | null = () => null) {
    if (!ports || !ports.kvs || typeof ports.Filter !== 'function' || !ports.FilterConditions) throw new Error('ENTITY_PORTS_INVALID');
  }
  private ent() { return this.ports.kvs.entity(this.entityName); }
  private check(key: string, v: unknown): void {
    if (typeof key !== 'string' || key.length < 1 || key.length > 500) throw new Error('ENTITY_KEY_INVALID');
    const p = this.validate(v); if (p.length > 0) throw new Error(`ENTITY_VALUE_INVALID:${p.join(',')}`);
  }
  private opts(key: string, extra: Record<string, unknown> = {}) { const ttl = this.ttlOf(key); return { ...extra, ...(ttl ? { ttl } : {}) }; }
  async get(key: string): Promise<T | undefined> { return (await this.ent().get(key)) as T | undefined; }
  async createIfAbsent(key: string, value: T): Promise<CreateOutcome<T>> {
    this.check(key, value);
    try { await this.ent().set(key, value, this.opts(key, { keyPolicy: 'FAIL_IF_EXISTS' })); return { created: true }; } catch (e) {
      if (!isExists(e)) throw e;
      const existing = await this.get(key);
      if (existing === undefined) throw e;
      return { created: false, existing };
    }
  }
  /** next.seq must be expectedSeq + 1; the write applies only while the stored seq still equals expectedSeq (one conditional transaction). A lost response is resolved by reading back. */
  async compareAndSet(key: string, expectedSeq: number, next: T): Promise<CasOutcome<T>> {
    this.check(key, next);
    if (!Number.isInteger(expectedSeq) || expectedSeq < 0 || next.seq !== expectedSeq + 1) throw new Error('ENTITY_SEQ_NOT_NEXT');
    try {
      await this.ports.kvs.transact().set(key, next, { entityName: this.entityName, conditions: new this.ports.Filter().and('seq', this.ports.FilterConditions.equalTo(expectedSeq)) }, this.opts(key)).execute();
      return { ok: true };
    } catch (e) {
      const cur = (await this.get(key)) ?? null;
      if (cur && JSON.stringify(cur) === JSON.stringify(next)) return { ok: true };   // applied, response lost
      if (cur === null) return { ok: false, reason: 'ABSENT', current: null };
      if (cur.seq !== expectedSeq && /condition|transaction/i.test(`${(e as any)?.code ?? ''} ${(e as any)?.message ?? ''}`)) return { ok: false, reason: 'CONFLICT', current: cur };
      throw e;
    }
  }
  /** Deletes only while seq still equals expectedSeq. */
  async deleteIfSeq(key: string, expectedSeq: number): Promise<CasOutcome<T>> {
    try {
      await this.ports.kvs.transact().delete(key, { entityName: this.entityName, conditions: new this.ports.Filter().and('seq', this.ports.FilterConditions.equalTo(expectedSeq)) }).execute();
      return { ok: true };
    } catch (e) {
      const cur = (await this.get(key)) ?? null;
      if (cur === null) return { ok: true };
      if (cur.seq !== expectedSeq) return { ok: false, reason: 'CONFLICT', current: cur };
      throw e;
    }
  }
  /** Unconditional delete (deletion tool and retention sweep only: the caller holds the fence). */
  async delete(key: string): Promise<void> { await this.ent().delete(key); }
  /** One page of an index query. Without `where` the query lists every record the index holds (records lacking an indexed attribute are not in it). */
  async queryByIndex(index: string, o: { where?: unknown; limit: number; cursor?: string | null; sort?: unknown }): Promise<{ records: Array<{ key: string; value: T }>; nextCursor: string | null }> {
    if (!Number.isInteger(o.limit) || o.limit < 1 || o.limit > 100) throw new Error('ENTITY_QUERY_LIMIT_INVALID');
    let q = this.ent().query().index(index);
    if (o.where !== undefined) q = q.where(o.where);
    if (o.sort !== undefined) q = q.sort(o.sort);
    q = q.limit(o.limit);
    if (o.cursor) q = q.cursor(o.cursor);
    const res = await q.getMany();
    return { records: (res.results as Array<{ key: string; value: T }>).map((r) => ({ key: r.key, value: r.value })), nextCursor: res.nextCursor ?? null };
  }
}

export const JOB_INDEX = 'by-phase';
const CONTROL_ENTITY_KEY: Readonly<Record<string, string>> = Object.freeze({ installation: 'control', flags: 'flags', roles: 'roles', identity: 'identity', auditors: 'auditors', sigkeys: 'sigkeys', auditret: 'auditret', evidret: 'evidret' });
/** Entity routing of a logical key, or null when the key is a plain KVS key. */
export function entityKeyOf(logicalKey: string): { family: 'JOB_ENTITY' | 'CONTROL_RECORD'; entityKey: string } | null {
  const j = KEY_FAMILIES.JOB_ENTITY.prefix, c = KEY_FAMILIES.CONTROL_RECORD.prefix;
  if (logicalKey.startsWith(j) && logicalKey.length > j.length) return { family: 'JOB_ENTITY', entityKey: `job:${logicalKey.slice(j.length)}` };
  if (logicalKey.startsWith(c) && logicalKey.length > c.length) { const k = CONTROL_ENTITY_KEY[logicalKey.slice(c.length)]; return k ? { family: 'CONTROL_RECORD', entityKey: k } : null; }
  return null;
}
export const logicalKeyOfJobEntity = (entityKey: string): string | null => (entityKey.startsWith('job:') ? `${KEY_FAMILIES.JOB_ENTITY.prefix}${entityKey.slice(4)}` : null);
/**
 * R76 ROOT-CAUSE FIX (found while proving that scheduled processing cannot recreate deleted data). The `ftjob` entity holds records under TWO key layouts: the EntityStore layout above (`job:<id>`, `control` / `flags` /
 * `roles`; role store) and the Lane 2 `EntityJobStore` layout, which stores each record under its LOGICAL key (`ft:gov:v1:ejob:<id>`, `ft:gov:v1:ectl:installation`, `ft:gov:v1:ectl:flags`). The deletion tool and the
 * verification only knew the first layout, so after "complete deletion" the collection jobs and the kill-switch / schedule opt-in flags of a real installation SURVIVED (the opt-in stayed ON) while the receipt
 * counted the families as empty. Every entity key a logical key may be stored under; get tries them in order, delete removes all, listing maps both back to the logical key.
 */
export function entityKeysOf(logicalKey: string): string[] { const e = entityKeyOf(logicalKey); return e ? [e.entityKey, logicalKey] : []; }
export function logicalKeyOfEntityKey(entityKey: string): string | null {
  const j = KEY_FAMILIES.JOB_ENTITY.prefix, c = KEY_FAMILIES.CONTROL_RECORD.prefix;
  return logicalKeyOfJobEntity(entityKey) ?? ((entityKey.startsWith(j) && entityKey.length > j.length) || (entityKey.startsWith(c) && entityKey.length > c.length) ? entityKey : null);
}
export const CONTROL_LOGICAL_KEYS: readonly string[] = Object.freeze(Object.keys(CONTROL_ENTITY_KEY).map((n) => `${KEY_FAMILIES.CONTROL_RECORD.prefix}${n}`));
