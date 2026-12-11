/**
 * Storage of the identity-persistence consent (R76 IDENT): the `ft:gov:v1:ectl:identity` control record of the `ftjob` Custom Entity (never expires: an expiry must not silently change a
 * privacy setting; removed only by delete-all, which returns the installation to the default OFF). Written ONLY with a conditional compare-and-set on `seq`. No Forge import: the
 * EntityStore is injected. The in-memory store is the same contract for tests and the harness.
 */
import { NEVER_SET_CONSENT, effectiveConsent, validateConsentRecord, type IdentityConsentRecord } from '../../domain/enterprise/identityConsent';
import { controlRecordKey } from '../../domain/enterprise/storageKeys';
import { entityKeyOf, type EntityStore, type FtjobValue } from './entityStore';

export interface IdentityConsentStore {
  /** The current record (NEVER_SET_CONSENT when none). Throws when the stored value is corrupt: callers treat a throw as "not consented". */
  read(): Promise<IdentityConsentRecord>;
  compareAndSet(expectedSeq: number, next: IdentityConsentRecord): Promise<{ ok: true } | { ok: false; current: IdentityConsentRecord }>;
}

export function createEntityConsentStore(entities: EntityStore): IdentityConsentStore {
  const route = entityKeyOf(controlRecordKey('identity'));
  if (!route) throw new Error('CONSENT_STORE_ROUTE_MISSING');
  const key = route.entityKey;
  const row = (r: IdentityConsentRecord): FtjobValue => ({ role: 'CONTROL', phase: 'CONTROL', state: 'NONE', contextKind: 'NONE', seq: r.seq, createdAt: 0, updatedAt: 0, leaseExpiresAt: 0, resumeAfter: 0, record: r });
  const parse = (v: FtjobValue | undefined | null): IdentityConsentRecord => {
    if (v === undefined || v === null) return NEVER_SET_CONSENT;
    const ok = validateConsentRecord(v.record);
    if (!ok.ok || ok.value.seq !== v.seq) throw new Error(`STORED_CONSENT_CORRUPT:${ok.ok ? 'SEQ_MISMATCH' : (ok as { error: string }).error}`);
    return ok.value;
  };
  return {
    async read() { return parse(await entities.get(key)); },
    async compareAndSet(expectedSeq, next) {
      const v = validateConsentRecord(next);
      if (!v.ok || next.seq !== expectedSeq + 1) throw new Error('CONSENT_RECORD_REJECTED');
      if (expectedSeq === 0) {
        const r = await entities.createIfAbsent(key, row(next));
        return r.created ? { ok: true } : { ok: false, current: parse((r as { existing: FtjobValue }).existing) };
      }
      const r = await entities.compareAndSet(key, expectedSeq, row(next));
      return r.ok ? { ok: true } : { ok: false, current: parse((r as { current: FtjobValue | null }).current) };
    },
  };
}

export function createInMemoryConsentStore(initial: IdentityConsentRecord = NEVER_SET_CONSENT): IdentityConsentStore & { snapshot(): IdentityConsentRecord; corrupt(): void } {
  let rec: IdentityConsentRecord | 'CORRUPT' = initial;
  return {
    snapshot: () => (rec === 'CORRUPT' ? NEVER_SET_CONSENT : rec),
    corrupt: () => { rec = 'CORRUPT'; },
    async read() { if (rec === 'CORRUPT') throw new Error('STORED_CONSENT_CORRUPT'); return rec; },
    async compareAndSet(expectedSeq, next) {
      const v = validateConsentRecord(next);
      if (!v.ok || next.seq !== expectedSeq + 1) throw new Error('CONSENT_RECORD_REJECTED');
      if (rec === 'CORRUPT') throw new Error('STORED_CONSENT_CORRUPT');
      if (rec.seq !== expectedSeq) return { ok: false, current: rec };
      rec = next; return { ok: true };
    },
  };
}

/** The consent as of THIS call: a failed or corrupt read is OFF (fail closed), reported as RECORD_UNREADABLE. Never throws. */
export async function readConsentSafe(store: Pick<IdentityConsentStore, 'read'> | undefined): Promise<IdentityConsentRecord | null> {
  if (!store) return NEVER_SET_CONSENT;
  try { return await store.read(); } catch { return null; }   // AUDIT-ALLOW: an unreadable consent is reported as RECORD_UNREADABLE (persistence OFF), never as consent
}

/**
 * The last-moment recheck before a person reference is written (R76 IDENT). False only when this deployment has a consent store, the pilot flag is not set and the consent is not ENABLED for the
 * current text RIGHT NOW (a withdrawal that landed after the invocation was authorised). Deployments without a consent store cannot have consent: they are decided at the central guard.
 */
export async function persistenceStillAllowed(d: { readonly identityConsent?: Pick<IdentityConsentStore, 'read'>; readonly actors: { legacyEnabled?(): boolean } }): Promise<boolean> {
  if (!d.identityConsent || d.actors.legacyEnabled?.() === true) return true;
  return effectiveConsent(await readConsentSafe(d.identityConsent)).enabled;
}
