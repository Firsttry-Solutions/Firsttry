/**
 * C4 RESTORABLE-IDENTIFIER tier: ISOLATED DESIGN CONTRACT (R77, owner decision 4). DESIGN ONLY, REFUSED AT RUNTIME, UNREACHABLE.
 * Why this exists. Keyed pseudonyms (groupMemberPreimage.ts KEYED_REFERENCE) are NOT a complete membership-restoration capability: they are one-way, so they can recognise "this person was removed" but can never re-add
 * anyone. A future capability that re-adds members needs the actual account identifiers, which is a RESTORABLE-IDENTIFIER tier. C4 is NOT permanently narrowed to count-only/pseudonym-only: this module records, as
 * testable data, exactly what that tier would have to satisfy, and a gate that cannot be opened from this repository.
 * What is implemented: (1) `restorableTierAuthorised()` returns the constant `false`; it reads no environment variable, no setting, no argument, so configuration cannot satisfy it; (2) `evaluateRestorableTier` refuses
 * every request whatever the flag says; (3) the requirement list (all `satisfied: false`, evidence null) and the privacy/legal/DPA assessment that must exist BEFORE activation; (4) a SHAPE-only validator for the future
 * encrypted envelope, used by the design tests with synthetic ciphertext, never called by any runtime path and never storing anything.
 * What is NOT implemented (and must not be inferred): no encryption, no key management, no storage, no Jira adapter, no resolver, no UI, no scope. No account identifier is read, held or accepted here: the
 * shape validator refuses plaintext identifiers. Turning this tier on would require changing this file in review, completing the assessment, and an explicit owner authorisation recorded outside the code.
 */
import { containsDirectIdentifier } from '../actorRef';
import { isJsonSafe, parseUtcIso, visitStrings } from '../canonical';
import { C4_PREIMAGE_MAX_RETENTION_DAYS } from './groupMemberPreimage';

export const C4_RESTORABLE_FLAG = 'ENTERPRISE_C4_RESTORABLE_IDENTIFIER' as const;
export const restorableTierFlagOn = (env: Readonly<Record<string, string | undefined>>): boolean => env[C4_RESTORABLE_FLAG] === 'true';
/** The explicit authorisation gate. A constant: no input, no environment, no configuration can make it true. Changing it is a code change that needs review, the assessment below and an owner decision. */
export const restorableTierAuthorised = (): false => false;

export interface TierRequirement { readonly id: string; readonly area: string; readonly statement: string; readonly satisfied: false; readonly evidence: null }
const req = (id: string, area: string, statement: string): TierRequirement => Object.freeze({ id, area, statement, satisfied: false as const, evidence: null });
/** Everything the tier needs before it could be activated. None is satisfied. */
export const RESTORABLE_TIER_REQUIREMENTS: readonly TierRequirement[] = Object.freeze([
  req('TENANT_SPECIFIC_ENCRYPTION', 'confidentiality', 'Identifiers are stored only as ciphertext under a key specific to the installation (envelope encryption, key held outside application storage, rotation and destruction procedure); plaintext never reaches storage or logs.'),
  req('RESTRICTED_ACCESS', 'access control', 'Decryption is possible only inside the single restore operation, by a named administrator capability separate from collection and approval; every decryption is audited as a mandatory event; no export, no UI display, no support access.'),
  req('PURPOSE_LIMITATION', 'privacy', 'The data may be used for exactly one purpose, re-adding members removed by one named FirstTry group change; the purpose is part of the record, checked at use, and no other module can read it.'),
  req('RETENTION', 'privacy', `Retention is the rollback window only (at most ${C4_PREIMAGE_MAX_RETENTION_DAYS} days, expiry in the record, enforced by the storage TTL) and never longer than the governance-record class.`),
  req('DELETION', 'privacy', 'Registered in the deletion registry: installation delete-all, uninstall and expiry remove every copy; deletion is verified by a read-back that finds nothing.'),
  req('PRIVACY_EXPORT', 'data-subject rights', 'Registered in the privacy-export inventory so a data-subject access request can find and export what is held about the person, without exporting other people\'s data.'),
  req('ERASURE', 'data-subject rights', 'An erasure request removes the person from every stored envelope (re-encrypting the remainder) and records that it happened; recovery then states the person can no longer be re-added automatically.'),
  req('INDEPENDENT_APPROVAL', 'governance', 'Capturing identifiers and each use of them need approval by an administrator other than the proposer, bound to the plan hash; an approval for a pseudonym-tier plan never satisfies this tier.'),
  req('VERIFIED_RECOVERY_LIMITATIONS', 'honesty', 'The plan and the report state what a restore can and cannot recover (people deleted or deactivated since, permission changes, group renames, concurrent edits) and the outcome is verified by read-back; no claim of full rollback.'),
  req('PRIVACY_LEGAL_DPA_ASSESSMENT', 'legal', 'A privacy impact assessment, lawful-basis and data-processing-agreement review (sub-processor and international-transfer statements, customer notice, retention disclosure) completed and approved by the owner BEFORE any activation.'),
]);
/** The assessment that must exist before activation. Listed as data so a test can pin it; none of it has been done. */
export const RESTORABLE_TIER_ASSESSMENT = Object.freeze({
  status: 'NOT_STARTED' as const,
  requiredBeforeActivation: Object.freeze(['privacy impact assessment of storing account identifiers', 'lawful-basis and purpose-limitation review', 'data-processing-agreement and sub-processor review', 'customer notice and consent wording', 'encryption and key-management decision', 'retention and deletion verification plan', 'owner authorisation recorded outside the code'] as const),
  doesNotPermanentlyNarrowC4: true as const,
});

export type TierDecision = { readonly ok: false; readonly code: 'RESTORABLE_TIER_DISABLED' | 'RESTORABLE_TIER_NOT_AUTHORISED'; readonly unmet: readonly string[] };
/** Every request is refused. With the flag off the code says so; with the flag on (a configuration the gate cannot honour) the code says the authorisation gate is closed. Never stores, never reads an identifier. */
export function evaluateRestorableTier(env: Readonly<Record<string, string | undefined>>): TierDecision {
  const unmet = RESTORABLE_TIER_REQUIREMENTS.filter((r) => !r.satisfied).map((r) => r.id);
  if (!restorableTierFlagOn(env)) return { ok: false, code: 'RESTORABLE_TIER_DISABLED', unmet };
  return { ok: false, code: 'RESTORABLE_TIER_NOT_AUTHORISED', unmet };   // flag on is not enough: restorableTierAuthorised() is the constant false
}

/** The future encrypted envelope, SHAPE only. Ciphertext is opaque; plaintext identifiers and person-named keys are refused anywhere. Used by the design tests; no runtime path calls it. */
export interface RestorableEnvelopeShape { readonly schema: 'ft.c4RestorableEnvelope@1'; readonly scope: string; readonly changeId: string; readonly groupRef: string; readonly purpose: 'GROUP_MEMBER_RE_ADD'; readonly keyId: string; readonly ciphertext: string; readonly memberCount: number; readonly capturedAtUtc: string; readonly expiresAtUtc: string }
const KEYS = ['schema', 'scope', 'changeId', 'groupRef', 'purpose', 'keyId', 'ciphertext', 'memberCount', 'capturedAtUtc', 'expiresAtUtc'];
const PERSON_KEY = /account.?id|e-?mail|display.?name|user.?name|user.?key|full.?name|first.?name|last.?name|\bname\b|phone|avatar|member.?id|^(users?|members?|people|persons?)$/i;
export function validateRestorableEnvelopeShape(raw: unknown): { ok: true } | { ok: false; code: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw) || !isJsonSafe(raw)) return { ok: false, code: 'ENVELOPE_MALFORMED' };
  let person = false; visitStrings(raw, (s) => { if (containsDirectIdentifier(s) || PERSON_KEY.test(s)) person = true; }); if (person) return { ok: false, code: 'PLAINTEXT_IDENTIFIER_REFUSED' };
  const o = raw as Record<string, unknown>;
  if (Object.keys(o).some((k) => !KEYS.includes(k)) || KEYS.some((k) => !(k in o)) || o.schema !== 'ft.c4RestorableEnvelope@1' || o.purpose !== 'GROUP_MEMBER_RE_ADD') return { ok: false, code: 'ENVELOPE_MALFORMED' };
  if (typeof o.scope !== 'string' || !/^[0-9a-f]{64}$/.test(o.scope) || typeof o.changeId !== 'string' || !/^wc_[0-9a-f]{32}$/.test(o.changeId) || typeof o.groupRef !== 'string' || !/^grp_[0-9a-f]{32}$/.test(o.groupRef) || typeof o.keyId !== 'string' || !/^kid_[0-9a-f]{16}$/.test(o.keyId)) return { ok: false, code: 'ENVELOPE_MALFORMED' };
  if (typeof o.ciphertext !== 'string' || !/^[A-Za-z0-9+/]{16,4096}={0,2}$/.test(o.ciphertext) || !Number.isSafeInteger(o.memberCount) || (o.memberCount as number) < 1) return { ok: false, code: 'ENVELOPE_MALFORMED' };
  const cap = parseUtcIso(o.capturedAtUtc), exp = parseUtcIso(o.expiresAtUtc); if (cap === null || exp === null || exp <= cap || exp - cap > C4_PREIMAGE_MAX_RETENTION_DAYS * 86_400_000) return { ok: false, code: 'ENVELOPE_RETENTION_INVALID' };
  return { ok: true };
}
