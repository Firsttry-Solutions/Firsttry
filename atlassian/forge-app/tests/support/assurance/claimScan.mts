/**
 * Test utility (Lane 5): scans Markdown for AFFIRMATIVE assurance claims. A line that mentions a sensitive term (SOC 2, ISO 27001, penetration test, Enterprise
 * Certified, Cloud Fortified, VPAT, certified, attested, audited, WCAG conformance) must also carry a negation marker, unless it lies inside a
 * "claims not made" section (delimited by HTML comments). The scanner is deliberately strict and line-based: a table row is one line, so a row that
 * lists a status such as NOT_MET or NOT_ASSESSED, or a note that starts "No ...", passes; "The app is SOC 2 certified." does not.
 */
export const CLAIMS_NOT_MADE_START = '<!-- claims-not-made:start -->';
export const CLAIMS_NOT_MADE_END = '<!-- claims-not-made:end -->';

const SENSITIVE = /\bSOC ?2\b|\bISO(?:\/IEC)? ?27001\b|\bpenetration[- ]test(?:ed|ing)?\b|\bpen[- ]test(?:ed|ing)?\b|\bEnterprise Certified\b|\bCloud Fortified\b|\bVPAT\b|\bcertified\b|\bcertification\b|\battest(?:ed|ation)\b|\baudited\b|\bWCAG(?: 2\.\d)?(?: AA)? (?:compliant|conformant|conformance)\b|\bconformant\b|\bcompliant\b/i;
const NEGATION = /\b(?:no|not|none|nothing|nobody|never|without|neither|nor|cannot|prohibited|unclaimed|closed|NOT_MET|NOT_ASSESSED|NOT_APPLICABLE|NOT_REVIEWED|DEFERRED_OWNER_CONNECTIVITY|is not|are not|does not|did not|has not|have not|must not|may not)\b|n't\b/i;

export interface ClaimFinding { line: number; text: string }
export function scanClaims(markdown: string): ClaimFinding[] {
  const findings: ClaimFinding[] = [];
  let inNotMade = false;
  markdown.split('\n').forEach((text, i) => {
    if (text.includes(CLAIMS_NOT_MADE_START)) { inNotMade = true; return; }
    if (text.includes(CLAIMS_NOT_MADE_END)) { inNotMade = false; return; }
    if (inNotMade) return;
    if (SENSITIVE.test(text) && !NEGATION.test(text)) findings.push({ line: i + 1, text: text.slice(0, 160) });
  });
  return findings;
}
