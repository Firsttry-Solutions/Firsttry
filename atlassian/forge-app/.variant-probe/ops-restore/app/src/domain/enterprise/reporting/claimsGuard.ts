/**
 * Claims guard (pure): finds statements the product may not make (enterprise assurance matrix 2.3, r63 section 12): certified or compliant status, framework
 * names, "all-clear", "continuous", unqualified "complete", "all projects/accounts/users", "verified remediation" without a qualifier, signed or tamper-proof
 * wording, guarantees. A term is allowed when the SAME CLAUSE negates it ("not a certification", "does not prove ... compliance status"), or, for the two
 * rules that say so, when a qualifier follows ("complete for what the app can read", "verified ... against <evidence>"), or when it is the upper-case state
 * token COMPLETE (a defined coverage state, always shown with its definition). The tests scan this lane's strings, documents and rendered views with it.
 * It is a guard against drift, not a legal review.
 */
export interface ClaimRule { id: string; pattern: RegExp; negatable: boolean; qualifierAfter?: RegExp; allowUpperToken?: boolean; why: string }
export interface ClaimFinding { rule: string; match: string; index: number; clause: string }

export const CLAIM_RULES: readonly ClaimRule[] = Object.freeze([
  { id: 'CERTIFIED', pattern: /\bcertified\b/i, negatable: true, why: 'No certification is claimed.' },
  { id: 'CERTIFICATION', pattern: /\bcertification\b/i, negatable: true, why: 'No certification is claimed.' },
  { id: 'COMPLIANT', pattern: /\bcompliant\b/i, negatable: true, why: 'No compliance status is claimed.' },
  { id: 'COMPLIANCE_STATUS', pattern: /\bcompliance (score|status|rating|level|posture)\b/i, negatable: true, why: 'No compliance status or rating is claimed.' },
  { id: 'FRAMEWORK', pattern: /\b(SOC ?2|ISO ?27001|GDPR|HIPAA)\b/, negatable: true, why: 'No framework alignment is claimed.' },
  { id: 'ALL_CLEAR', pattern: /\ball[- ]clear\b/i, negatable: true, why: 'Absence of findings is never an all-clear.' },
  { id: 'CONTINUOUS', pattern: /\bcontinuous(ly)?\b/i, negatable: true, why: 'Collection is periodic, not continuous.' },
  { id: 'COMPLETE', pattern: /\bcomplete(ly)?\b/i, negatable: true, allowUpperToken: true, qualifierAfter: /^[^.\n]{0,40}\b(for what the app can read|as recorded by the collector)\b/i, why: 'Completeness is claimed only for what the app can read.' },
  { id: 'ALL_SCOPE', pattern: /\b(all|every) (projects|accounts|users|groups)\b/i, negatable: true, why: 'Coverage is bounded to what the app can read.' },
  { id: 'FULLY', pattern: /\bfully (covered|compliant|reviewed|verified|protected)\b/i, negatable: true, why: 'Nothing is fully covered or verified.' },
  { id: 'VERIFIED_REMEDIATION', pattern: /\bverified remediation\b|\bremediation (is |was |has been )?verified\b|\bverified as (resolved|remediated|fixed)\b/i, negatable: true, qualifierAfter: /^[^.\n]{0,80}\b(against|per|based on)\b/i, why: 'A result is resolved only against sufficient evidence, and is said so.' },
  { id: 'SIGNED_OR_PROOF', pattern: /\b(cryptographically signed|digitally signed|signed (pdf|evidence|pack|report)|tamper[- ]?proof|audit[- ]?proof|audit[- ]?ready|enterprise[- ]?grade|immutable)\b/i, negatable: true, why: 'No tamper-proof, immutable or audit-ready claim is made; a pack is signed only when its coverage-signature.json says SIGNED.' },
  { id: 'GUARANTEE', pattern: /\b(guarantee[sd]?|ensures? (independence|compliance|security))\b/i, negatable: true, why: 'No guarantee is given.' },
  { id: 'REALTIME', pattern: /\breal[- ]time\b/i, negatable: true, why: 'Evidence is as of its collection time.' },
  { id: 'PENTEST', pattern: /\bpen[- ]?tested\b|\bindependently audited\b/i, negatable: true, why: 'No penetration test or audit is claimed.' },
  { id: 'NO_PERSONAL_DATA', pattern: /\bno personal data\b|\bhandles no pii\b|\bno account ids? (are |is )?(ever )?stored\b/i, negatable: false, why: 'Personal-data handling is not claimed to be settled.' },
]);

const NEGATORS = /\b(not|no|never|neither|nor|cannot|can't|without|isn't|aren't|doesn't|don't|nothing|nor)\b/i;
const CLAUSE_START = /[.!?\n;](?=[^.!?\n;]*$)/;

/** Returns every prohibited claim found in `text`. An empty list means nothing was found, not that the text is correct. */
export function findProhibitedClaims(text: string): ClaimFinding[] {
  const out: ClaimFinding[] = [];
  if (typeof text !== 'string') return out;
  for (const rule of CLAIM_RULES) {
    const re = new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : rule.pattern.flags + 'g');
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
      const before = text.slice(0, m.index);
      const cut = before.search(CLAUSE_START);
      const clause = (cut >= 0 ? before.slice(cut + 1) : before).slice(-400);
      const after = text.slice(m.index + m[0].length);
      const upperToken = rule.allowUpperToken === true && m[0] === m[0].toUpperCase() && m[0].length >= 8;
      const negated = rule.negatable && NEGATORS.test(clause);
      const qualified = !!rule.qualifierAfter && rule.qualifierAfter.test(after);
      if (!upperToken && !negated && !qualified) out.push({ rule: rule.id, match: m[0], index: m.index, clause: clause.trim() });
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/**
 * R77 assurance-language rules for text that describes an UNSIGNED artifact (unsigned format 5 / format 6 pack, unsigned scoped extract, a v1-only link, a signing-off card). In such text the words below may appear only
 * when the SAME CLAUSE negates them ("this pack is not signed", "does not prove ... authentic") or as the upper-case state tokens (NOT_SIGNED, UNSIGNED, AUTHENTICITY, ATTRIBUTION_UNVERIFIED): an unsigned artifact never
 * "is authentic", "is signed", is "cryptographically verified" or has a "verified" origin / attribution. (The word "unsigned" itself does not match `signed`.)
 */
export const UNSIGNED_CONTEXT_RULES: readonly ClaimRule[] = Object.freeze([
  { id: 'AUTHENTIC', pattern: /\bauthentic(ated|ity)?\b/i, negatable: true, allowUpperToken: true, why: 'An unsigned artifact is never described as authentic or authenticated.' },
  { id: 'SIGNED', pattern: /\bsigned\b|\bsignature (is )?(valid|verified)\b/i, negatable: true, allowUpperToken: true, why: 'An unsigned artifact is never described as signed.' },
  { id: 'CRYPTO', pattern: /\bcryptographic(ally)?\b/i, negatable: true, why: 'No cryptographic assurance is claimed for an unsigned artifact.' },
  { id: 'VERIFIED_ORIGIN', pattern: /\bverified (origin|author(ship)?|attribution|identity|issuer)\b|\b(origin|authorship|attribution) (is |was )?(verified|proven|established)\b/i, negatable: true, why: 'Origin, authorship and attribution are not verified for an unsigned artifact or a v1-only link.' },
  { id: 'TRUSTED', pattern: /\btrusted (source|pack|export|evidence)\b|\btamper[- ]?(evident|resistant)\b/i, negatable: true, why: 'No tamper-evidence or trust claim beyond integrity and internal consistency.' },
]);
export function findUnsignedContextOverclaims(text: string): ClaimFinding[] {
  const out: ClaimFinding[] = [];
  if (typeof text !== 'string') return out;
  for (const rule of UNSIGNED_CONTEXT_RULES) {
    const re = new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : rule.pattern.flags + 'g');
    for (let m = re.exec(text); m !== null; m = re.exec(text)) {
      const before = text.slice(0, m.index); const cut = before.search(CLAUSE_START);
      const clause = (cut >= 0 ? before.slice(cut + 1) : before).slice(-400);
      const upperToken = rule.allowUpperToken === true && m[0] === m[0].toUpperCase() && m[0].length >= 6;
      if (!upperToken && !(rule.negatable && NEGATORS.test(clause))) out.push({ rule: rule.id, match: m[0], index: m.index, clause: clause.trim() });
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return out.sort((a, b) => a.index - b.index);
}
