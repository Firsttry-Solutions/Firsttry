/**
 * Storage of the role-assignment ledger (R67): the `ft:gov:v1:ectl:roles` control record of the `ftjob` Custom Entity (never expires; removed only by delete-all), written ONLY
 * with a conditional compare-and-set on `seq` (= the ledger version): two concurrent administrators cannot both win, a lost response is resolved by reading back.
 * No Forge import: the EntityStore is injected. The in-memory store is the same contract for tests and the harness.
 */
import { validateRoleLedger, EMPTY_ROLE_LEDGER, type RoleLedger } from '../../domain/enterprise/roleAssignments';
import { controlRecordKey } from '../../domain/enterprise/storageKeys';
import { entityKeyOf, type EntityStore, type FtjobValue } from './entityStore';

export type RoleCas = { ok: true } | { ok: false; current: RoleLedger };
export interface RoleAssignmentStore {
  /** Always a fresh read: authority is never served from a cache. A stored ledger that fails validation THROWS (fail closed: the caller turns it into PERMISSION_CHECK_FAILED). */
  read(): Promise<RoleLedger>;
  /** Writes `next` only while the stored version equals `expectedVersion` (next.version must be expectedVersion + 1). */
  compareAndSet(expectedVersion: number, next: RoleLedger): Promise<RoleCas>;
}

export function createEntityRoleStore(entities: EntityStore): RoleAssignmentStore {
  const route = entityKeyOf(controlRecordKey('roles'));
  if (!route) throw new Error('ROLE_STORE_ROUTE_MISSING');
  const key = route.entityKey;
  const row = (ledger: RoleLedger): FtjobValue => ({ role: 'CONTROL', phase: 'CONTROL', state: 'NONE', contextKind: 'NONE', seq: ledger.version, createdAt: 0, updatedAt: 0, leaseExpiresAt: 0, resumeAfter: 0, record: ledger });
  const parse = (v: FtjobValue | undefined | null): RoleLedger => {
    if (v === undefined || v === null) return EMPTY_ROLE_LEDGER;
    const ok = validateRoleLedger(v.record);
    if (!ok.ok || ok.value.version !== v.seq) throw new Error(`STORED_ROLE_LEDGER_CORRUPT:${ok.ok ? 'VERSION_MISMATCH' : (ok as { errors: string[] }).errors[0]}`);
    return ok.value;
  };
  const read = async () => parse(await entities.get(key));
  return {
    read,
    async compareAndSet(expectedVersion, next) {
      const v = validateRoleLedger(next);
      if (!v.ok || next.version !== expectedVersion + 1) throw new Error('ROLE_LEDGER_REJECTED');
      if (expectedVersion === 0) {
        const r = await entities.createIfAbsent(key, row(next));
        return r.created ? { ok: true } : { ok: false, current: parse((r as { existing: FtjobValue }).existing) };
      }
      const r = await entities.compareAndSet(key, expectedVersion, row(next));
      return r.ok ? { ok: true } : { ok: false, current: parse((r as { current: FtjobValue | null }).current) };
    },
  };
}

export function createInMemoryRoleStore(): RoleAssignmentStore & { snapshot(): RoleLedger } {
  let ledger: RoleLedger = EMPTY_ROLE_LEDGER;
  return {
    snapshot: () => ledger,
    async read() { return ledger; },
    async compareAndSet(expectedVersion, next) {
      const v = validateRoleLedger(next);
      if (!v.ok || next.version !== expectedVersion + 1) throw new Error('ROLE_LEDGER_REJECTED');
      if (ledger.version !== expectedVersion) return { ok: false, current: ledger };
      ledger = next;
      return { ok: true };
    },
  };
}

import { activeSlots } from '../../domain/enterprise/roleAssignments';
import { DEFAULT_SOD_CONFIG, type SodConfig } from '../../domain/enterprise/policyDefaults';
import type { Clock } from '../../domain/enterprise/sharedContracts';
import type { EnterpriseDeps } from '../../resolvers/enterprise/registry';

/** `EnterpriseDeps.roleSlots` over the ledger: a fresh read per call; an unreadable or corrupt ledger throws (the authoriser reports PERMISSION_CHECK_FAILED, never an allow). */
export function createRoleSlotsProvider(store: RoleAssignmentStore, clock: Clock, sod: SodConfig = DEFAULT_SOD_CONFIG): NonNullable<EnterpriseDeps['roleSlots']> {
  return async ({ actor }) => activeSlots(await store.read(), actor, clock.nowMs(), sod).slots;
}
