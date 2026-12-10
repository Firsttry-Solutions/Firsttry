/**
 * GovernanceStore adapter over a Forge Custom Entity (R66 Integration D). `transact` is ONE conditional entity transaction: every record key is written
 * create-only (condition: the version attribute does not exist) and the ledger head is written expecting the exact version that the caller read
 * (condition: version equals). Either every condition holds and every write applies, or nothing changes (Forge transaction semantics; UNVERIFIED hosted).
 *
 * Imports nothing from Forge: the `kvs` object and the `Filter` / `FilterConditions` helpers are injected, so the same code runs against the scale harness.
 * The entity `ftgov` is declared in manifest.yml (R68: attributes version, value, family; index by-family so delete-all can enumerate the cells). The entity name and the
 * attribute names are configurable.
 * Every key must belong to a registered governance key family; its TTL is the family's TTL (storageKeys.ttlOrNull). Nothing is ever deleted here.
 */
import { byteLength } from '../../domain/enterprise/canonical';
import { KVS_VALUE_BUDGET_BYTES, familyForKey, ttlOrNull } from '../../domain/enterprise/storageKeys';
import { PLATFORM_LIMITS } from '../../domain/enterprise/platformLimits';
import type { GovernanceStore, StoredCell, StoreWrite, TransactResult } from '../../domain/enterprise/decisions/ports';

export interface GovernanceEntityConfig { readonly entityName: string; readonly versionAttribute: string; readonly valueAttribute: string; /** Optional indexed attribute holding the key family (enumeration by delete-all). */ readonly familyAttribute?: string }
export const GOVERNANCE_ENTITY: GovernanceEntityConfig = Object.freeze({ entityName: 'ftgov', versionAttribute: 'version', valueAttribute: 'value', familyAttribute: 'family' });

interface FilterLike { and(property: string, condition: unknown): FilterLike }
export interface GovernanceForgePorts {
  readonly kvs: {
    entity(name: string): { get(key: string): Promise<unknown> };
    transact(): { set(key: string, value: unknown, entity?: unknown, options?: unknown): unknown; execute(): Promise<unknown> };
  };
  readonly Filter: new () => FilterLike;
  readonly FilterConditions: { equalTo(v: unknown): unknown; notExists(): unknown };
}

const NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export const isTransactionConditionFailure = (e: unknown): boolean =>
  !!e && typeof e === 'object' && ((e as { code?: unknown }).code === 'TRANSACTION_CONDITION_FAILED' || /condition was not met/i.test(String((e as { message?: unknown }).message ?? '')));

export function createForgeGovernanceStore(ports: GovernanceForgePorts, config: GovernanceEntityConfig = GOVERNANCE_ENTITY): GovernanceStore {
  if (!ports || !ports.kvs || typeof ports.Filter !== 'function' || !ports.FilterConditions) throw new Error('GOVERNANCE_PORTS_INVALID');
  if (![config.entityName, config.versionAttribute, config.valueAttribute].every((n) => typeof n === 'string' && NAME_RE.test(n))) throw new Error('GOVERNANCE_ENTITY_CONFIG_INVALID');
  const { kvs, Filter, FilterConditions } = ports;
  const readCell = async (key: string): Promise<StoredCell | null> => {
    const raw = await kvs.entity(config.entityName).get(key);
    if (raw === undefined || raw === null) return null;
    const o = raw as Record<string, unknown>;
    const v = o[config.versionAttribute], val = o[config.valueAttribute];
    if (typeof o !== 'object' || !Number.isInteger(v) || (v as number) < 1 || typeof val !== 'string') throw new Error('GOVERNANCE_CELL_MALFORMED');
    return { value: val, version: v as number };
  };
  return {
    get: (key) => { checkKey(key); return readCell(key); },
    async transact(writes: readonly StoreWrite[]): Promise<TransactResult> {
      if (!Array.isArray(writes) || writes.length === 0 || writes.length > PLATFORM_LIMITS.kvsTxMaxOps) throw new Error('STORE_TRANSACTION_SIZE_INVALID');
      if (new Set(writes.map((w) => w.key)).size !== writes.length) throw new Error('STORE_TRANSACTION_DUPLICATE_KEY');
      let total = 0;
      for (const w of writes) {
        checkKey(w.key);
        if (typeof w.value !== 'string' || w.value.length === 0 || byteLength(w.value) > KVS_VALUE_BUDGET_BYTES) throw new Error('STORE_VALUE_INVALID');
        if (w.expectVersion !== null && (!Number.isInteger(w.expectVersion) || w.expectVersion < 1)) throw new Error('STORE_EXPECT_VERSION_INVALID');
        total += byteLength(w.value);
      }
      if (total > PLATFORM_LIMITS.kvsTxMaxBytes) throw new Error('STORE_TRANSACTION_TOO_LARGE');
      const tx = kvs.transact();
      for (const w of writes) {
        const cond = new Filter().and(config.versionAttribute, w.expectVersion === null ? FilterConditions.notExists() : FilterConditions.equalTo(w.expectVersion));
        const ttl = ttlOrNull(familyForKey(w.key) as NonNullable<ReturnType<typeof familyForKey>>);
        tx.set(w.key, { [config.versionAttribute]: (w.expectVersion ?? 0) + 1, [config.valueAttribute]: w.value, ...(config.familyAttribute ? { [config.familyAttribute]: familyForKey(w.key) } : {}) }, { entityName: config.entityName, conditions: cond }, ttl ? { ttl } : undefined);
      }
      try {
        await tx.execute();
        return { status: 'COMMITTED' };
      } catch (e) {
        if (!isTransactionConditionFailure(e)) throw e;   // rate limit, kill, malformed: propagate, never reported as a conflict
        // Identify the key whose precondition no longer holds (read only); the head is the fallback for a race that resolved in between.
        for (const w of writes) {
          const cur = await readCell(w.key);
          if (w.expectVersion === null ? cur !== null : cur === null || cur.version !== w.expectVersion) return { status: 'CONFLICT', key: w.key };
        }
        return { status: 'CONFLICT', key: writes[writes.length - 1].key };
      }
    },
  };
}

function checkKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || familyForKey(key) === null) throw new Error('GOVERNANCE_KEY_FAMILY_UNKNOWN');
}
