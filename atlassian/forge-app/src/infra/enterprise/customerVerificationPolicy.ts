/**
 * R76b INSTALLATION-SCOPED, VERSIONED CUSTOMER VERIFICATION POLICY STORE. Reuses the existing POLICY_VERSION family and PolicyVersion lineage (immutable, hash-linked, create-only keys: the same pattern as the
 * escalation policy); there is no second policy mechanism. Policy id `ft.verification-policy`, one rule `verification.attestation` whose parameters are the VerificationPolicyParams.
 *  - SCOPE: the KvStore is the installation's own storage (Forge storage is per installation); a second installation never sees this one's versions (tested with two stores).
 *  - ACTIVE VERSION = the highest version whose record is valid (hash, id, key, parameters re-validated with the floors, link to the previous version). A change is version N+1 created with failIfExists:
 *    two concurrent activations of the same N+1: one wins, the other is CONFLICT (compare-and-set); the same request replays.
 *  - ATTRIBUTION (POLICY_CHANGE, a MATERIAL action): the accountable person is bound by an erasable ACTOR LINK `vpc_<hash of the version>` written BEFORE the version (kill between the two leaves an unused link, never an
 *    unattributed active policy). No identity is stored in the policy version itself.
 *  - SAFE DEFAULTS: no version stored = the product DEFAULT (disclosed as DEFAULT); an unreadable store, an invalid or hash-broken active version = FALLBACK_STRICTEST (every priority needs an independent person), disclosed with the reason. Never weaker.
 * RETENTION (stated deviation, owner to confirm): the family default TTL is AUDIT_PERIOD_MAX_365D, but a verification policy that expired silently would revert to a possibly weaker default, so these versions are written WITHOUT a TTL
 * (like CONTROL_RECORD). They hold no personal data (the accountable person is only in the erasable actor link) and remain covered by the family prefix for delete-all.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { KEY_FAMILIES, policyVersionKey } from '../../domain/enterprise/storageKeys';
import { createPolicyVersion, validatePolicyVersion, type PolicyVersion } from '../../domain/enterprise/policyVersion';
import { canonicalJson } from '../../domain/enterprise/canonical';
import { isAlreadyExists } from '../../domain/enterprise/publication';
import { parseActorRef, type ActorRef } from '../../domain/enterprise/actorRef';
import { buildActorLink } from '../../domain/enterprise/actorLink';
import { DEFAULT_DECISION_CONFIG, type DecisionConfig } from '../../domain/enterprise/decisions';
import { PRODUCT_DEFAULT_POLICY, STRICTEST_POLICY, VERIFICATION_POLICY_ID, validateVerificationPolicy, type PolicySource, type VerificationPolicyParams, type VerificationPolicyRef } from '../../domain/enterprise/verificationPolicy';
import { createActorLinkStore } from './actorLinkStore';
import { createSlotLinkStore } from './attributionStore';
import { ACT_SLOT } from '../../domain/enterprise/attributionMigration';

export const VERIFICATION_RULE_ID = 'verification.attestation';
const MAX_VERSIONS = 1000;
export interface EffectiveVerificationPolicy {
  readonly source: PolicySource; readonly policyId: string; readonly version: number | null; readonly contentHash: string | null; readonly activatedAtUtc: string | null;
  readonly params: VerificationPolicyParams;
  /** Why a fallback applies (null for DEFAULT with no version stored and for CUSTOMER). */ readonly fallbackReason: string | null;
}
const paramsRule = (p: VerificationPolicyParams) => [{ ruleId: VERIFICATION_RULE_ID, ruleVersion: 1, parameters: { humanRequiredPriorities: [...p.humanRequiredPriorities], independentPriorities: [...p.independentPriorities], independentFindingIds: [...p.independentFindingIds], machineAllowedControlClasses: [...p.machineAllowedControlClasses] } }];
const sameParams = (a: VerificationPolicyParams, b: VerificationPolicyParams): boolean => canonicalJson(paramsRule(a) as never) === canonicalJson(paramsRule(b) as never);
const prefix = (): string => `${KEY_FAMILIES.POLICY_VERSION.prefix}${VERIFICATION_POLICY_ID}:`;
export const changeRecordId = (contentHash: string): string => `vpc_${contentHash.slice(0, 32)}`;

type Latest = { status: 'NONE' } | { status: 'INVALID'; reason: string } | { status: 'OK'; pv: PolicyVersion; params: VerificationPolicyParams };
function paramsOf(pv: PolicyVersion): VerificationPolicyParams | null {
  if (pv.rules.length !== 1 || pv.rules[0].ruleId !== VERIFICATION_RULE_ID || pv.rules[0].ruleVersion !== 1) return null;
  const v = validateVerificationPolicy(pv.rules[0].parameters);
  return v.ok ? v.value : null;
}
/** Reads the highest-version record and re-validates everything. Throws only on storage errors (the caller maps them to the strict fallback). */
async function latest(kv: KvStore): Promise<Latest> {
  let cursor: string | null = null, last: string | null = null, n = 0;
  do { const pg = await kv.list(prefix(), cursor, 50); for (const k of pg.keys) { n++; if (last === null || k > last) last = k; } cursor = pg.nextCursor; } while (cursor !== null && n <= MAX_VERSIONS);
  if (last === null) return { status: 'NONE' };
  const v = validatePolicyVersion(await kv.get(last));
  if (!v.ok) return { status: 'INVALID', reason: 'ACTIVE_VERSION_INVALID' };
  const pv = v.value;
  if (pv.policyId !== VERIFICATION_POLICY_ID || policyVersionKey(pv.policyId, pv.version) !== last) return { status: 'INVALID', reason: 'ACTIVE_VERSION_KEY_MISMATCH' };
  const params = paramsOf(pv); if (!params) return { status: 'INVALID', reason: 'ACTIVE_VERSION_PARAMETERS_INVALID' };
  return { status: 'OK', pv, params };
}
const fallback = (reason: string): EffectiveVerificationPolicy => ({ source: 'FALLBACK_STRICTEST', policyId: VERIFICATION_POLICY_ID, version: null, contentHash: null, activatedAtUtc: null, params: STRICTEST_POLICY, fallbackReason: reason });

/** The policy in force for this installation. NEVER throws and never returns a weaker policy than a valid stored one. */
export async function resolveVerificationPolicy(kv: KvStore): Promise<EffectiveVerificationPolicy> {
  let l: Latest; try { l = await latest(kv); } catch { return fallback('POLICY_STORE_UNREADABLE'); }
  if (l.status === 'NONE') return { source: 'DEFAULT', policyId: VERIFICATION_POLICY_ID, version: null, contentHash: null, activatedAtUtc: null, params: PRODUCT_DEFAULT_POLICY, fallbackReason: null };
  if (l.status === 'INVALID') return fallback(l.reason);
  return { source: 'CUSTOMER', policyId: VERIFICATION_POLICY_ID, version: l.pv.version, contentHash: l.pv.contentHash, activatedAtUtc: l.pv.createdAtUtc, params: l.params, fallbackReason: null };
}
export const policyRefOf = (e: EffectiveVerificationPolicy): VerificationPolicyRef => ({ source: e.source, policyId: e.policyId, version: e.version, contentHash: e.contentHash });
/** The decision configuration the pump, the list and the decision service consume (defaults for every other key). */
export function decisionConfigOf(e: EffectiveVerificationPolicy): DecisionConfig {
  const p = e.params;
  return Object.freeze({ ...DEFAULT_DECISION_CONFIG, verificationAttestation: Object.freeze({ humanRequiredPriorities: p.humanRequiredPriorities, independentReviewFindingIds: p.independentFindingIds, independentPriorities: p.independentPriorities, machineAllowedControlClasses: p.machineAllowedControlClasses, policyRef: policyRefOf(e) }) });
}
/** Whether the accountable-person link of the active version is still present (an erased link is disclosed, not hidden). Presence only: the identity is never returned here. */
export async function changeAttributionOf(kv: KvStore, e: EffectiveVerificationPolicy): Promise<'RECORDED' | 'ERASED_OR_MISSING' | 'NOT_APPLICABLE'> {
  if (e.source !== 'CUSTOMER' || e.contentHash === null) return 'NOT_APPLICABLE';
  const s = await changeAttributionSealingOf(kv, e); return s === 'NONE' || s === 'ERASED' || s === 'UNREADABLE' ? 'ERASED_OR_MISSING' : s === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE' : 'RECORDED';
}
/**
 * How the stored link is protected today (R77 ATTR). LEGACY_UNSEALED = the original unkeyed v1 link. SEALED_AT_MIGRATION = the link was keyed and sealed by the migration: protected from that moment on, NOT proof that the
 * legacy link was authentic when written (SEALING_STATEMENT). ERASED = tombstone. NONE = no link.
 */
export async function changeAttributionSealingOf(kv: KvStore, e: EffectiveVerificationPolicy): Promise<'LEGACY_UNSEALED' | 'SEALED_AT_MIGRATION' | 'ERASED' | 'NONE' | 'NOT_APPLICABLE' | 'UNREADABLE'> {
  if (e.source !== 'CUSTOMER' || e.contentHash === null) return 'NOT_APPLICABLE';
  try {
    const id = changeRecordId(e.contentHash); const b = await createSlotLinkStore(kv).get(id, ACT_SLOT);
    if (b !== null && b !== 'UNREADABLE' && ('erased' in b || b.mac !== null)) return 'erased' in b ? 'ERASED' : 'SEALED_AT_MIGRATION';   // an unsealed bound cell is a migration in flight: the v1 link still stands
    return (await createActorLinkStore(kv).get(id)) !== null ? 'LEGACY_UNSEALED' : 'NONE';
  } catch { return 'UNREADABLE'; }   // a link store that cannot be read is NOT 'no link'
}

export type ProposeOutcome =
  | { status: 'APPLIED' | 'REPLAY'; version: number; contentHash: string; previousVersion: number | null }
  | { status: 'REFUSED'; code: 'POLICY_INVALID' | 'ACTOR_NOT_ATTRIBUTABLE' | 'POLICY_STORE_INVALID' | 'NO_CHANGE' | 'POLICY_CHANGED' | 'EXPECTED_VERSION_INVALID'; reasons: string[] };
export interface ProposeInput { readonly params: unknown; readonly expectedVersion: number; readonly actor: ActorRef; readonly nowIso: string; /** 32 hex characters (the sealed nonce of the actor link). */ readonly linkNonce: string }
/** Creates version N+1 (and becomes active at once). Material POLICY_CHANGE: the caller has already authorised the administrator and checked attribution; this adds the immutable, linked, attributed record. */
export async function proposeVerificationPolicy(kv: KvStore, i: ProposeInput): Promise<ProposeOutcome> {
  const v = validateVerificationPolicy(i.params); if (v.ok === false) return { status: 'REFUSED', code: 'POLICY_INVALID', reasons: v.errors };
  const actor = parseActorRef(i.actor); if (!actor.ok || actor.value.kind !== 'PSEUDONYM') return { status: 'REFUSED', code: 'ACTOR_NOT_ATTRIBUTABLE', reasons: [] };
  if (!Number.isInteger(i.expectedVersion) || i.expectedVersion < 0 || i.expectedVersion > 1_000_000) return { status: 'REFUSED', code: 'EXPECTED_VERSION_INVALID', reasons: [] };
  const cur = await latest(kv);
  if (cur.status === 'INVALID') return { status: 'REFUSED', code: 'POLICY_STORE_INVALID', reasons: [cur.reason] };
  const curVersion = cur.status === 'OK' ? cur.pv.version : 0;
  if (cur.status === 'OK' && curVersion === i.expectedVersion + 1 && sameParams(cur.params, v.value)) return { status: 'REPLAY', version: curVersion, contentHash: cur.pv.contentHash, previousVersion: cur.pv.previous ? cur.pv.previous.version : null };
  if (curVersion !== i.expectedVersion) return { status: 'REFUSED', code: 'POLICY_CHANGED', reasons: [`CURRENT_VERSION:${curVersion}`] };
  if (cur.status === 'OK' && sameParams(cur.params, v.value)) return { status: 'REFUSED', code: 'NO_CHANGE', reasons: [] };
  const built = createPolicyVersion({ policyId: VERIFICATION_POLICY_ID, createdAtUtc: i.nowIso, rules: paramsRule(v.value) }, cur.status === 'OK' ? cur.pv : null);
  if (built.ok === false) return { status: 'REFUSED', code: built.errors.includes('NO_CHANGE') ? 'NO_CHANGE' : 'POLICY_INVALID', reasons: [...built.errors] };
  const pv = built.value; const links = createActorLinkStore(kv); const recordId = changeRecordId(pv.contentHash);
  const link = buildActorLink(recordId, actor.value, i.linkNonce); if (!link) return { status: 'REFUSED', code: 'ACTOR_NOT_ATTRIBUTABLE', reasons: ['LINK_NOT_BUILDABLE'] };
  await links.put(link);   // attribution first: an active version never lacks its accountable person
  try { await kv.set(policyVersionKey(pv.policyId, pv.version), pv, { failIfExists: true } /* no TTL: see RETENTION */); } catch (e) {
    let orphanLinkNotErased = false;
    if (!isAlreadyExists(e)) { try { await links.erase(recordId); } catch { orphanLinkNotErased = true; } if (orphanLinkNotErased && e && typeof e === 'object') (e as { orphanLinkNotErased?: boolean }).orphanLinkNotErased = true; throw e; }
    try { await links.erase(recordId); } catch { orphanLinkNotErased = true; }
    const again = await latest(kv);
    if (again.status === 'OK' && again.pv.version === pv.version && sameParams(again.params, v.value)) return { status: 'REPLAY', version: again.pv.version, contentHash: again.pv.contentHash, previousVersion: again.pv.previous ? again.pv.previous.version : null };
    return { status: 'REFUSED', code: 'POLICY_CHANGED', reasons: orphanLinkNotErased ? ['CONCURRENT_ACTIVATION', 'ORPHAN_LINK_NOT_ERASED'] : ['CONCURRENT_ACTIVATION'] };
  }
  return { status: 'APPLIED', version: pv.version, contentHash: pv.contentHash, previousVersion: pv.previous ? pv.previous.version : null };
}
