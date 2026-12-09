/**
 * R76 PRIV3 (owner directive 2): free-text personal-information risk. Pure.
 *
 *  What this module is and is NOT. Arbitrary free text CANNOT be reliably classified as personal data: a name, a nickname or a description of a person has no pattern. Everything here is
 *  (a) MINIMISATION at the write path (length caps, structured values, refusal of direct-identifier SHAPES), and (b) DISCOVERY by PATTERN that FLAGS likely personal data and never claims completeness.
 *  A field with no flag is NOT_FLAGGED, never "clean" or "verified free of personal data".
 */
import { containsDirectIdentifier } from './actorRef';

export type FreeTextOrigin = 'USER_ENTERED' | 'JIRA_DERIVED';
export type FreeTextRisk = 'HIGH' | 'MEDIUM' | 'LOW';
export interface FreeTextField {
  readonly id: string; readonly family: string; readonly field: string; readonly origin: FreeTextOrigin;
  /** The server-side constraint that exists today (after this slice). */
  readonly constraint: string; readonly risk: FreeTextRisk;
  /** Whether the text is inside a content hash (so a change is a transformation, not an edit). */
  readonly hashed: boolean;
  /** Scanned by freeTextDiscovery (a bounded pattern scan); false = listed but not reachable by the scan. */
  readonly scanned: boolean;
  readonly note: string;
}
const f = (id: string, family: string, field: string, origin: FreeTextOrigin, constraint: string, risk: FreeTextRisk, hashed: boolean, scanned: boolean, note: string): FreeTextField =>
  Object.freeze({ id, family, field, origin, constraint, risk, hashed, scanned, note });

/** Every user-entered or Jira-derived free-text field found by grepping the input schemas and payload validators (R76 PRIV3, 2026-12-08). */
export const FREE_TEXT_FIELDS: readonly FreeTextField[] = Object.freeze([
  f('DECISION_JUSTIFICATION', 'dec (ftgov)', 'payload.justification', 'USER_ENTERED', '10-1000 chars; control chars refused; account-id / e-mail shapes refused; soft shapes (handle, phone, long digits) warn', 'HIGH', true, true, 'people describe a user in the explanation'),
  f('EXCEPTION_JUSTIFICATION', 'exc (ftgov)', 'payload.justification', 'USER_ENTERED', 'same rules as the decision justification', 'HIGH', true, true, 'accepted-risk reasons often name a team member'),
  f('APPROVAL_REJECTION_REASON', 'apr (ftgov)', 'payload.reason (REJECTED only)', 'USER_ENTERED', 'same rules as the decision justification; null for every other outcome', 'HIGH', true, true, ''),
  f('REMEDIATION_OWNER_SLOT', 'rem (ftgov)', 'payload.ownerSlot', 'USER_ENTERED', '^[a-z][a-z0-9_-]{1,40}$ (no @ or dot, so no e-mail); account-id and pseudonym shapes refused (this slice)', 'MEDIUM', true, true, 'a slug can still be a first-last name: not detectable'),
  f('REMEDIATION_INSTRUCTIONS_KEY', 'rem (ftgov)', 'payload.instructionsKey', 'USER_ENTERED', '^[a-z][a-z0-9._-]{2,80}$; direct-identifier shapes refused (this slice)', 'LOW', true, true, 'a key into customer documentation, not instructions text'),
  f('CAMPAIGN_TEMPLATE_NAME', 'tpl (KVS)', 'payload.template.name', 'USER_ENTERED', '1-120 chars; control chars and direct-identifier shapes refused (this slice)', 'MEDIUM', true, true, 'display name of a template'),
  f('CAMPAIGN_KEY', 'cmp (KVS)', 'payload.campaignKey', 'USER_ENTERED', '^[A-Za-z0-9._-]{1,64}$; direct-identifier shapes refused', 'LOW', true, true, 'campaign name slug'),
  f('CAMPAIGN_REQUEST_ID', 'cmp / rvw (KVS)', 'requestId', 'USER_ENTERED', '^[A-Za-z0-9._:-]{8,128}$; direct-identifier shapes refused', 'LOW', false, false, 'client-generated idempotency key, not displayed'),
  f('TEMPLATE_ID', 'tpl (KVS)', 'payload.template.templateId', 'USER_ENTERED', '^[a-z0-9][a-z0-9-]{2,47}$', 'LOW', true, false, 'slug'),
  f('POLICY_AND_RULE_IDS', 'policy (KVS)', 'policyId, ruleId', 'USER_ENTERED', 'identifier patterns (letters, digits, . _ -), bounded', 'LOW', true, false, 'identifier slugs'),
  f('DRIFT_ACK_NOTE', 'policy (_drift-ack, KVS)', 'note', 'USER_ENTERED', '1-200 chars, optional; control chars and direct-identifier shapes refused (refuseLabel); no actor is stored with the entry', 'MEDIUM', false, true, 'R77 A10: OUTSIDE the content hash (redactable in place by ft_privacyFreeText_v1 REDACT, scope FLAGGED or ALL_TEXT, and by person / closure erasure when it names the erased pseudonym); a name of a person cannot be detected; scanned by discovery (family DRIFT_ACK); removed by delete-all, TTL 365 d'),
  f('JIRA_DERIVED_NAMES', 'evidence snapshots', 'project / group / role / scheme display names', 'JIRA_DERIVED', 'collected from Jira (bounded to 256 chars per name); not entered in FirstTry', 'MEDIUM', true, false, 'a Jira group or project name can contain a person name; they belong to the customer Jira data and are covered by the snapshot retention, not by this scan'),
  f('LEGACY_ACCESS_REVIEW_TEXT', 'access-review / attestation (legacy, non-enterprise path)', 'justification, attestation notes', 'USER_ENTERED', 'bounded by the legacy review API; not covered by the enterprise guards', 'HIGH', false, false, 'legacy phase 3 surface: assessed, not scanned (stated limitation)'),
]);

/** Fixed caps for labels this slice constrains (the records stored before the cap are not rewritten). */
export const FREE_TEXT_LIMITS = Object.freeze({ TEMPLATE_NAME_MAX: 120, JUSTIFICATION_MAX: 1000, SCAN_TEXT_MAX: 4000 });

export type PersonalDataPattern = 'EMAIL' | 'ACCOUNT_ID' | 'MENTION' | 'PSEUDONYM_REF' | 'PHONE_LIKE' | 'LONG_DIGITS';
const EMAIL = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}/;
const ACCOUNT_ID = [/(?<![0-9A-Za-z])[0-9a-f]{24}(?![0-9A-Za-z])/, /(?<![0-9A-Za-z])\d{4,8}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9A-Za-z])/i];
const MENTION = /(?<![A-Za-z0-9._%+-])@[A-Za-z0-9_.-]{2,}/;
const PSEUDONYM = /(?<![0-9A-Za-z])ap1_[0-9a-f]{16}(?![0-9A-Za-z])/;
const PHONE = /\+?\d[\d ()-]{7,}\d/;
const DIGITS = /\d{9,}/;
/** Pattern flags only (never the text). Order is stable. A match is a LIKELY personal-data shape; no match proves nothing. */
export function personalDataPatterns(text: unknown): PersonalDataPattern[] {
  if (typeof text !== 'string') return [];
  const t = text.length > FREE_TEXT_LIMITS.SCAN_TEXT_MAX ? text.slice(0, FREE_TEXT_LIMITS.SCAN_TEXT_MAX) : text;
  const out: PersonalDataPattern[] = [];
  if (EMAIL.test(t)) out.push('EMAIL');
  if (ACCOUNT_ID.some((re) => re.test(t))) out.push('ACCOUNT_ID');
  if (MENTION.test(t)) out.push('MENTION');
  if (PSEUDONYM.test(t)) out.push('PSEUDONYM_REF');
  if (PHONE.test(t)) out.push('PHONE_LIKE');
  if (DIGITS.test(t)) out.push('LONG_DIGITS');
  return out;
}
export type LabelRefusal = 'LABEL_NOT_A_STRING' | 'LABEL_EMPTY' | 'LABEL_TOO_LONG' | 'LABEL_CONTROL_CHARACTERS' | 'LABEL_CONTAINS_IDENTIFIER';
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
/**
 * Write-path guard for a short label (template name, owner slot, instructions key, campaign key): refuses direct-identifier SHAPES (account id, e-mail via the existing justification guard, @-mention, a pseudonym
 * reference). It does NOT detect a person's name: that is stated in the UI help text and the docs. Returns a fixed code, never the text.
 */
export function refuseLabel(text: unknown, max: number): LabelRefusal | null {
  if (typeof text !== 'string') return 'LABEL_NOT_A_STRING';
  const t = text.trim(); if (t.length === 0) return 'LABEL_EMPTY'; if (t.length > max) return 'LABEL_TOO_LONG';
  if (CONTROL.test(t)) return 'LABEL_CONTROL_CHARACTERS';
  if (containsDirectIdentifier(t) || MENTION.test(t) || PSEUDONYM.test(t)) return 'LABEL_CONTAINS_IDENTIFIER';
  return null;
}
