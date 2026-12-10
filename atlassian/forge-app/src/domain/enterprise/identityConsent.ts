/**
 * Identity-persistence CONSENT (R76 final closure, IDENT). Pure and platform-free. The customer (a Jira administrator) decides whether FirstTry may store a pseudonymous reference of the person
 * who performed a material governance action. It is a versioned, audited installation setting with explicit purpose and consequence text:
 *  - DEFAULT OFF. Nothing but an explicit administrator ENABLE (acknowledging this exact text, by hash) turns it on. A licence, a trial, a build flag or an upgrade never does.
 *  - DISABLE is always allowed (any licence state) and needs no acknowledgement: it is the privacy-preserving direction. New person-attributed material actions are refused from then on;
 *    records already written stay valid technical evidence (their pseudonyms are erasable through the identity-erasure service).
 *  - VERSIONED: the record names the consent text it was given for (version + hash). When the text changes, an older consent no longer counts (TEXT_VERSION_SUPERSEDED) until it is given again.
 *  - The record holds NO identity: no account id, no name, no pseudonym of the administrator. `seq` is the compare-and-set version (the store writes only expecting seq).
 */
import { canonicalJson, sha256Hex } from './canonical';

export const CONSENT_RECORD_VERSION = 1 as const;
export const CONSENT_TEXT_VERSION = 'ic-1' as const;
export const CONSENT_CONFIRM_WORD = 'ENABLE';
/** The text the administrator acknowledges. It is shown verbatim by the UI (served by the server, never composed by the client); changing ANY word changes the hash and supersedes earlier consent. */
export const CONSENT_TEXT = Object.freeze({
  version: CONSENT_TEXT_VERSION,
  purpose: 'Record WHO performed a material governance action (an approval, an independent review or verification, an accepted-risk decision, an exception or a policy change) so that the action is accountable and an independent reviewer can be shown to be a different person.',
  consequences: Object.freeze([
    'FirstTry stores a pseudonymous reference (a keyed hash, never your Jira account id, name or e-mail) of the person on those records. It is personal data in the legal sense while the key exists.',
    'While this is OFF, actions that need an accountable person are refused with an explicit reason; reads, exports and evidence collection keep working.',
    'You can turn this OFF at any time, in any licence state. New attributed actions are then refused; records already written stay as technical evidence.',
    'You can erase stored attribution at any time (Privacy section). After erasure the record stays valid as evidence, but the person is no longer identifiable, so it can no longer show an independent review by an identifiable person.',
    'A person you name inside a signed campaign (an approver, or a named reviewer assignment) is recorded in the signed, hashed campaign payload. That reference cannot be erased without breaking the evidence hash, so erasure counts and reports it but does not remove it. Assign a role slot instead of a named person if you need to avoid this.',
    'Turning this ON never changes or re-attributes earlier records, and a licence purchase or renewal never turns it ON.',
  ]),
  safeguards: Object.freeze([
    'The reference is derived with a per-installation secret that never leaves Atlassian Forge secret storage.',
    'Each reference is linked to its record by an erasable link; erasing the link unattributes the record without breaking its hash.',
    'Identity of the administrator who gives or withdraws this consent is not stored in the consent record.',
  ]),
});
export const CONSENT_TEXT_HASH: string = sha256Hex(`ft-identity-consent-text:v1:${canonicalJson(CONSENT_TEXT)}`);

export type ConsentState = 'ENABLED' | 'DISABLED';
export interface IdentityConsentRecord {
  readonly v: typeof CONSENT_RECORD_VERSION;
  /** Compare-and-set version: 0 = never set. */
  readonly seq: number;
  readonly state: ConsentState;
  /** The text the consent was given for (ENABLED) or last given for; null before the first ENABLE. */
  readonly textVersion: string | null;
  readonly textHash: string | null;
  readonly changedAtMs: number;
  readonly enabledAtMs: number | null;
}
export const NEVER_SET_CONSENT: IdentityConsentRecord = Object.freeze({ v: CONSENT_RECORD_VERSION, seq: 0, state: 'DISABLED', textVersion: null, textHash: null, changedAtMs: 0, enabledAtMs: null });

export const CONSENT_REASONS = ['ENABLED', 'NEVER_ENABLED', 'DISABLED', 'TEXT_VERSION_SUPERSEDED', 'RECORD_UNREADABLE'] as const;
export type ConsentReason = typeof CONSENT_REASONS[number];
export interface EffectiveConsent { readonly enabled: boolean; readonly reason: ConsentReason }

const HASH = /^[0-9a-f]{64}$/;
export function validateConsentRecord(v: unknown): { ok: true; value: IdentityConsentRecord } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (!v || typeof v !== 'object' || Array.isArray(v)) return bad('CONSENT_NOT_AN_OBJECT');
  const o = v as Record<string, unknown>;
  if (Object.keys(o).sort().join(',') !== 'changedAtMs,enabledAtMs,seq,state,textHash,textVersion,v') return bad('CONSENT_FIELDS_INVALID');
  if (o.v !== CONSENT_RECORD_VERSION) return bad('CONSENT_VERSION_UNSUPPORTED');
  if (!Number.isInteger(o.seq) || (o.seq as number) < 0) return bad('CONSENT_SEQ_INVALID');
  if (o.state !== 'ENABLED' && o.state !== 'DISABLED') return bad('CONSENT_STATE_INVALID');
  if (!Number.isInteger(o.changedAtMs) || (o.changedAtMs as number) < 0) return bad('CONSENT_TIME_INVALID');
  const set = o.textVersion !== null || o.textHash !== null;
  if (set && !(typeof o.textVersion === 'string' && /^ic-[0-9]{1,4}$/.test(o.textVersion) && typeof o.textHash === 'string' && HASH.test(o.textHash))) return bad('CONSENT_TEXT_INVALID');
  if (o.state === 'ENABLED' && (!set || !Number.isInteger(o.enabledAtMs))) return bad('CONSENT_ENABLED_INCOMPLETE');
  if (o.enabledAtMs !== null && !Number.isInteger(o.enabledAtMs)) return bad('CONSENT_TIME_INVALID');
  if (o.seq === 0 && (o.state !== 'DISABLED' || set)) return bad('CONSENT_SEQ_ZERO_MUST_BE_EMPTY');
  return { ok: true, value: o as unknown as IdentityConsentRecord };
}

/** Whether persistence of a person-derived reference is consented RIGHT NOW. Only an ENABLED record for the CURRENT text counts; anything else (also an unreadable record: null) is OFF. */
export function effectiveConsent(record: IdentityConsentRecord | null): EffectiveConsent {
  if (record === null) return { enabled: false, reason: 'RECORD_UNREADABLE' };
  if (record.seq === 0 || record.textHash === null) return { enabled: false, reason: 'NEVER_ENABLED' };
  if (record.state === 'DISABLED') return { enabled: false, reason: 'DISABLED' };
  if (record.textVersion !== CONSENT_TEXT_VERSION || record.textHash !== CONSENT_TEXT_HASH) return { enabled: false, reason: 'TEXT_VERSION_SUPERSEDED' };
  return { enabled: true, reason: 'ENABLED' };
}

export interface ConsentRequest {
  readonly action: unknown; readonly acknowledgedTextHash?: unknown; readonly acknowledgePurpose?: unknown; readonly acknowledgeConsequences?: unknown; readonly typedConfirmation?: unknown;
}
export type ConsentPlan =
  | { status: 'APPLIED'; record: IdentityConsentRecord; auditKind: 'IDENTITY_CONSENT_ENABLED' | 'IDENTITY_CONSENT_DISABLED' }
  | { status: 'UNCHANGED'; record: IdentityConsentRecord }
  | { status: 'REFUSED'; code: 'ACTION_INVALID' | 'CONSENT_TEXT_MISMATCH' | 'PURPOSE_NOT_ACKNOWLEDGED' | 'CONSEQUENCES_NOT_ACKNOWLEDGED' | 'CONFIRMATION_REQUIRED' };

/**
 * The only transition function. ENABLE needs: the hash of the CURRENT text (proves this text was shown), explicit purpose and consequence acknowledgements (literal `true`), and the typed word.
 * DISABLE needs nothing else and is never refused. Idempotent: ENABLE of an already effective consent and DISABLE of an already disabled one change nothing (no new seq, no audit event).
 */
export function planConsentChange(current: IdentityConsentRecord, req: ConsentRequest, nowMs: number): ConsentPlan {
  if (req.action === 'DISABLE') {
    if (current.state === 'DISABLED') return { status: 'UNCHANGED', record: current };
    return { status: 'APPLIED', auditKind: 'IDENTITY_CONSENT_DISABLED', record: { ...current, seq: current.seq + 1, state: 'DISABLED', changedAtMs: nowMs } };
  }
  if (req.action !== 'ENABLE') return { status: 'REFUSED', code: 'ACTION_INVALID' };
  if (req.acknowledgedTextHash !== CONSENT_TEXT_HASH) return { status: 'REFUSED', code: 'CONSENT_TEXT_MISMATCH' };
  if (req.acknowledgePurpose !== true) return { status: 'REFUSED', code: 'PURPOSE_NOT_ACKNOWLEDGED' };
  if (req.acknowledgeConsequences !== true) return { status: 'REFUSED', code: 'CONSEQUENCES_NOT_ACKNOWLEDGED' };
  if (req.typedConfirmation !== CONSENT_CONFIRM_WORD) return { status: 'REFUSED', code: 'CONFIRMATION_REQUIRED' };
  if (effectiveConsent(current).enabled) return { status: 'UNCHANGED', record: current };
  return { status: 'APPLIED', auditKind: 'IDENTITY_CONSENT_ENABLED', record: { v: CONSENT_RECORD_VERSION, seq: current.seq + 1, state: 'ENABLED', textVersion: CONSENT_TEXT_VERSION, textHash: CONSENT_TEXT_HASH, changedAtMs: nowMs, enabledAtMs: nowMs } };
}
