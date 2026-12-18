/**
 * C4 (group administration) member PRE-IMAGE: the isolated privacy contract (R77, owner directive B). Design: docs/enterprise/WRITE_CAPABILITY_C4_PRIVACY_DESIGN_R77.md.
 * DOMAIN CONTRACT ONLY: types, validators and refusal rules behind a default-OFF flag. NO storage, NO Jira adapter, NO port, NO resolver, NO UI, NO scope. Nothing in this module reads or stores a person identifier,
 * and nothing can: every validator REFUSES a record that carries one. The group-administration capability C4 itself is not implemented (it needs write scopes absent from manifest.yml: BLOCKED_BY_PERMISSION_DECISION).
 *
 * Tiers (what a pre-image may hold):
 *   COUNT_ONLY           the number of members of the group at capture and nothing per person.
 *   KEYED_REFERENCE      one per-installation keyed pseudonym per member (the existing `ap1_` ActorRef form: an injected HMAC, the secret never enters the domain layer). One-way: it can recognise "this person was
 *                        among those removed" and be erased with the existing identity-erasure path, but it can NOT be turned back into an account id, so it cannot re-add anyone.
 *   RESTORABLE_IDENTIFIER  actual account ids, which an automated re-add needs. NOT AUTHORISED: refused here unconditionally. Opening it needs a separate owner authorisation, a customer consent record, a storage
 *                        and encryption decision and a deletion-registry entry; none of those exist, so this module has no code path that accepts it.
 * C4 therefore stays NOT reversible by design (design doc section 1, row C4): the plan states it, and the pre-image supports verification and erasure, never an automated re-add.
 * KEYED PSEUDONYMS ARE NOT A COMPLETE MEMBERSHIP-RESTORATION CAPABILITY: they are one-way and can never re-add a member. C4 is NOT permanently narrowed to count-only/pseudonym-only: the isolated design of the future
 * RESTORABLE-IDENTIFIER tier (tenant-specific encryption, restricted access, purpose limitation, retention, deletion, export, erasure, independent approval, recovery limitations, and the privacy/legal/DPA
 * assessment required before activation) is groupMemberRestorableTier.ts. That tier stays refused and unreachable at runtime: its flag cannot open an authorisation gate that is a constant `false`.
 */
import { containsDirectIdentifier, ACTOR_REF_PATTERN } from '../actorRef';
import { scopeDigestOf } from '../auditEvent';
import { isJsonSafe, parseUtcIso, visitStrings } from '../canonical';
import { RETENTION_POLICY } from '../retention';
import { platformWrites } from '../../../shared/writeAdapter';

export const C4_PREIMAGE_FLAG = 'ENTERPRISE_C4_MEMBER_PREIMAGE' as const;
/** Default OFF: absent or any value other than the exact string `true` is OFF. */
export const c4PreimageEnabled = (env: Readonly<Record<string, string | undefined>>): boolean => env[C4_PREIMAGE_FLAG] === 'true';
export const C4_PREIMAGE_SCHEMA = 'ft.c4MemberPreimage@1' as const;
export const C4_AUTHORISED_TIERS = Object.freeze(['COUNT_ONLY', 'KEYED_REFERENCE'] as const);
export const C4_UNAUTHORISED_TIERS = Object.freeze(['RESTORABLE_IDENTIFIER'] as const);
export type C4Tier = typeof C4_AUTHORISED_TIERS[number];
/** Rollback window: a pre-image is deleted after this many days. Short by design (minimisation) and never longer than the governance-record class, which already bounds every pseudonym FirstTry keeps. */
export const C4_PREIMAGE_MAX_RETENTION_DAYS = 30;
export const C4_PREIMAGE_RETENTION_CEILING_DAYS = RETENTION_POLICY.GOVERNANCE_RECORDS.maxDays as number;
export const C4_MAX_MEMBERS_PER_PREIMAGE = 50;
export const C4_MAX_GROUPS_PER_PLAN = 5;
/** A plan may carry at most C4_MAX_GROUPS_PER_PLAN pre-images, at most one per group. */
export function validatePlanPreimageSet(list: readonly MemberPreimage[]): { readonly ok: boolean; readonly code?: string } {
  if (!Array.isArray(list) || list.length > C4_MAX_GROUPS_PER_PLAN) return { ok: false, code: 'TOO_MANY_GROUPS' };
  if (new Set(list.map((p) => p.groupRef)).size !== list.length) return { ok: false, code: 'DUPLICATE_GROUP' };
  return { ok: true };
}

const HEX64 = /^[0-9a-f]{64}$/; const CHANGE_ID = /^wc_[0-9a-f]{32}$/; const GROUP_REF = /^grp_[0-9a-f]{32}$/;
/** Key names that denote a person or contact data: refused anywhere in a record. */
const PERSON_KEY = /account.?id|e-?mail|display.?name|user.?name|user.?key|full.?name|first.?name|last.?name|\bname\b|phone|avatar|member.?id|^(users?|members?|people|persons?)$/i;

export interface MemberPreimage {
  readonly schema: typeof C4_PREIMAGE_SCHEMA; readonly scope: string; readonly changeId: string;
  /** Digest of the group id (a configuration id), never the group name: a group name can itself contain a person's name. */
  readonly groupRef: string;
  readonly tier: C4Tier; readonly memberCount: number;
  /** Keyed pseudonyms, present only for KEYED_REFERENCE and listing exactly `memberCount - erasedCount` members. */
  readonly memberRefs: readonly string[] | null; readonly erasedCount: number;
  readonly capturedAtUtc: string; readonly expiresAtUtc: string;
}
export type PreimageVerdict = { readonly ok: true; readonly value: MemberPreimage } | { readonly ok: false; readonly code: string; readonly detail?: string };
const no = (code: string, detail?: string): PreimageVerdict => (detail === undefined ? { ok: false, code } : { ok: false, code, detail });
const KEYS = ['schema', 'scope', 'changeId', 'groupRef', 'tier', 'memberCount', 'memberRefs', 'erasedCount', 'capturedAtUtc', 'expiresAtUtc'] as const;

export interface PreimageContext { readonly env: Readonly<Record<string, string | undefined>>; readonly tenantId: string; readonly nowMs: number }

/** The one entry point for any future writer: flag, person-data refusal, tier, tenant binding, retention and count consistency, in that order. Never throws, never stores. */
export function validateMemberPreimage(raw: unknown, ctx: PreimageContext): PreimageVerdict {
  if (!c4PreimageEnabled(ctx.env)) return no('C4_PREIMAGE_DISABLED');
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || !isJsonSafe(raw)) return no('PREIMAGE_MALFORMED', 'NOT_A_RECORD');
  let person = false; visitStrings(raw, (s) => { if (containsDirectIdentifier(s) || PERSON_KEY.test(s)) person = true; });
  if (person) return no('PERSON_IDENTIFIER_REFUSED');   // an e-mail address, an account id or a person-named key anywhere: refused, never stored, never echoed
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => !(KEYS as readonly string[]).includes(k)) || KEYS.some((k) => !(k in o))) return no('PREIMAGE_MALFORMED', 'FIELDS');
  if (o.schema !== C4_PREIMAGE_SCHEMA) return no('PREIMAGE_MALFORMED', 'SCHEMA');
  if ((C4_UNAUTHORISED_TIERS as readonly unknown[]).includes(o.tier)) return no('TIER_NOT_AUTHORISED', String(o.tier));
  if (!(C4_AUTHORISED_TIERS as readonly unknown[]).includes(o.tier)) return no('PREIMAGE_MALFORMED', 'TIER');
  if (typeof o.scope !== 'string' || !HEX64.test(o.scope) || typeof o.changeId !== 'string' || !CHANGE_ID.test(o.changeId) || typeof o.groupRef !== 'string' || !GROUP_REF.test(o.groupRef)) return no('PREIMAGE_MALFORMED', 'IDS');
  if (o.scope !== scopeDigestOf(ctx.tenantId)) return no('PREIMAGE_CROSS_TENANT');
  const cap = parseUtcIso(o.capturedAtUtc), exp = parseUtcIso(o.expiresAtUtc);
  if (cap === null || exp === null || exp <= cap) return no('PREIMAGE_MALFORMED', 'TIMES');
  if (exp - cap > C4_PREIMAGE_MAX_RETENTION_DAYS * 86_400_000) return no('RETENTION_EXCEEDED', `MAX_${C4_PREIMAGE_MAX_RETENTION_DAYS}_DAYS`);
  if (cap > ctx.nowMs + 300_000) return no('PREIMAGE_MALFORMED', 'CAPTURED_IN_FUTURE');
  if (ctx.nowMs >= exp) return no('PREIMAGE_EXPIRED');
  if (!Number.isSafeInteger(o.memberCount) || (o.memberCount as number) < 0 || !Number.isSafeInteger(o.erasedCount) || (o.erasedCount as number) < 0 || (o.erasedCount as number) > (o.memberCount as number)) return no('PREIMAGE_MALFORMED', 'COUNTS');
  if ((o.memberCount as number) > C4_MAX_MEMBERS_PER_PREIMAGE) return no('TOO_MANY_MEMBERS', `MAX_${C4_MAX_MEMBERS_PER_PREIMAGE}`);
  if (o.tier === 'COUNT_ONLY') { if (o.memberRefs !== null || o.erasedCount !== 0) return no('PREIMAGE_MALFORMED', 'COUNT_ONLY_CARRIES_REFERENCES'); }
  else {
    const refs = o.memberRefs; if (!Array.isArray(refs) || refs.some((r) => typeof r !== 'string' || !ACTOR_REF_PATTERN.test(r)) || new Set(refs).size !== refs.length) return no('PREIMAGE_MALFORMED', 'MEMBER_REFS');
    if (refs.length !== (o.memberCount as number) - (o.erasedCount as number)) return no('MEMBER_COUNT_MISMATCH');
  }
  return { ok: true, value: Object.freeze({ ...(o as unknown as MemberPreimage) }) };
}

/** Erasure of one person from a stored pre-image (the identity-erasure path would call this per record): the pseudonym is removed, the count is kept, `erasedCount` records that it happened. Pure; returns the new record. */
export function erasePseudonymFromPreimage(p: MemberPreimage, ref: string): { readonly record: MemberPreimage; readonly erased: boolean } {
  if (p.tier !== 'KEYED_REFERENCE' || p.memberRefs === null || !p.memberRefs.includes(ref)) return { record: p, erased: false };
  return { record: Object.freeze({ ...p, memberRefs: p.memberRefs.filter((r) => r !== ref), erasedCount: p.erasedCount + 1 }), erased: true };
}
/** The contract's own self-description, asserted by the tests and mirrored in the design document. */
export const C4_PRIVACY_CONTRACT = Object.freeze({
  flag: C4_PREIMAGE_FLAG, defaultState: 'OFF' as const, authorisedTiers: C4_AUTHORISED_TIERS, unauthorisedTiers: C4_UNAUTHORISED_TIERS, maxRetentionDays: C4_PREIMAGE_MAX_RETENTION_DAYS,
  keyedPseudonymsAreCompleteRestoration: false as const, restorableTier: Object.freeze({ status: 'DESIGN_ONLY_REFUSED' as const, authorised: false as const, design: 'groupMemberRestorableTier.ts', permanentlyNarrowed: false as const }),
  stores: 'NOTHING' as const, personIdentifiersCollected: false as const, reversibleByAutomation: false as const, requiresSeparateAuthorisationFor: Object.freeze(['RESTORABLE_IDENTIFIER tier', 'storage location and encryption', 'deletion-registry entry', 'consent record', platformWrites.notes.platformAdapterAuthorisation] as const),
});
