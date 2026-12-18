/**
 * Context correlation (R72): finds a corrective ticket for a finding WITHOUT any marker (customers who never used FirstTry have none). Pure, deterministic, no I/O, no clock,
 * no randomness: the same issues give the same classes and the same order on every run.
 *
 * Every signal is a fact read from an issue the VIEWER can see (`authority: 'VIEWER'`, enforced by the service). Signals are grouped in families; a class above PROBABLE needs
 * independent SPECIFIC families (identifier, resource, relationship, lexical): "same project" and "Task type" are context only and can never carry a match alone.
 *
 *   signal                    weight  family        meaning
 *   LITERAL_FINDING_ID           4    IDENTIFIER    the finding id (>= 6 chars) appears in the summary or a label
 *   RESOURCE_TERM                3    RESOURCE      a whole-phrase match of an affected resource name (group, role, scheme name or id; NOT the project key) in summary, labels or components; at most 2 count
 *   PROJECT_KEY_MENTION          2    PROJECT       the finding's project key appears (case-sensitive, whole word, >= 3 chars) in the summary, labels or components
 *   LINKED_TO_RELATED            3    RELATIONSHIP  the issue is linked (issue link, either direction) to an ANCHOR: another issue that matches by an identifier or resource signal
 *   LEXICAL_STRONG               4    LEXICAL       token overlap >= 0.6 with >= 3 shared tokens (as correlate())
 *   LEXICAL_WEAK                 2    SUPPORT       overlap 0.4 to 0.6 (adds score, never counts as independent evidence)
 *   RISK_INCREASING_WORDING      0    VETO          the summary reads as granting or adding access (starts with grant, or has add, allow, enable, provision, invite, give): intent is unclear, so the match is never STRONG
 *   SAME_PROJECT                 1    CONTEXT       the issue lives in the finding's project
 *   ACTIONABLE_TYPE              1    CONTEXT       issue type Task, Bug, Change, Story, Improvement or Incident
 *   CREATED_AFTER_OBSERVATION    1    TEMPORAL      created at or after the first observation of the finding (unknown time: no signal)
 *
 * Specific families (they identify THIS finding): IDENTIFIER, RESOURCE, RELATIONSHIP, LEXICAL_STRONG. A candidate needs at least one to be considered at all.
 * Classes: STRONG_AUTHORISED needs score >= 8, >= 1 specific family AND >= 2 independent evidence families in total (specific ones plus PROJECT), the TEMPORAL signal, no VETO, and to be
 * the ONLY plausible candidate (plausible = a specific family and score >= 5); PROBABLE: exactly one plausible candidate that is not strong; AMBIGUOUS: several plausible, or only weak
 * ones (score 3 or 4 with a specific family); otherwise NONE. Explicit markers still win first.
 * A ticket status (Done) is never a signal of correction: only fresh comparable evidence resolves a finding (progress.ts).
 */
import { correlate, lexicalScore, STRONG, WEAK, MIN_SHARED, type Candidate, type Correlation } from './correlate';
import { LIMITS, type Confidence, type FindingContext, type FindingRef, type IssueView } from './types';

export const CONTEXT_POLICY = Object.freeze({
  weights: Object.freeze({ LITERAL_FINDING_ID: 4, RESOURCE_TERM: 3, LINKED_TO_RELATED: 3, LEXICAL_STRONG: 4, LEXICAL_WEAK: 2, PROJECT_KEY_MENTION: 2, SAME_PROJECT: 1, ACTIONABLE_TYPE: 1, CREATED_AFTER_OBSERVATION: 1 }),
  maxResourceTermsCounted: 2, strongMinScore: 8, probableMinScore: 5, weakMinScore: 3, minEvidenceFamiliesForStrong: 2, resourceTermMinLength: 4,
  /** Terms too generic to identify anything: ignored (and reported) rather than matched. */
  genericTerms: Object.freeze(['admin', 'admins', 'administrators', 'users', 'user', 'everyone', 'anyone', 'jira', 'default', 'project', 'projects', 'group', 'groups', 'role', 'roles', 'access', 'team', 'test', 'prod', 'production', 'staging', 'scheme', 'permission', 'permissions']),
  actionableTypes: Object.freeze(['task', 'bug', 'change', 'story', 'improvement', 'incident']),
});
type Family = 'IDENTIFIER' | 'RESOURCE' | 'RELATIONSHIP' | 'LEXICAL' | 'SUPPORT' | 'PROJECT' | 'CONTEXT' | 'TEMPORAL' | 'VETO';
const FAMILY: Readonly<Record<string, Family>> = { LITERAL_FINDING_ID: 'IDENTIFIER', RESOURCE_TERM: 'RESOURCE', LINKED_TO_RELATED: 'RELATIONSHIP', LEXICAL_STRONG: 'LEXICAL', LEXICAL_WEAK: 'SUPPORT', PROJECT_KEY_MENTION: 'PROJECT', SAME_PROJECT: 'CONTEXT', ACTIONABLE_TYPE: 'CONTEXT', CREATED_AFTER_OBSERVATION: 'TEMPORAL', RISK_INCREASING_WORDING: 'VETO' };
const SPECIFIC: ReadonlySet<Family> = new Set(['IDENTIFIER', 'RESOURCE', 'RELATIONSHIP', 'LEXICAL']);
const INTENT = /^\s*grant(ing)?\b|\b(add|adding|allow|allowing|enable|enabling|provision|provisioning|invite|inviting|give|giving)\b/i;

/** Usable resource terms: trimmed, lower-cased, long enough, not generic, de-duplicated, sorted. */
export function usableTerms(terms: readonly string[]): { used: string[]; ignored: number } {
  const used = new Set<string>(); let ignored = 0;
  for (const t of terms) {
    const n = String(t ?? '').trim().toLowerCase();
    if (n.length < CONTEXT_POLICY.resourceTermMinLength || n.length > 80 || CONTEXT_POLICY.genericTerms.includes(n)) { ignored++; continue; }
    used.add(n);
  }
  return { used: [...used].sort(), ignored };
}
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasPhrase = (hay: string, term: string): boolean => new RegExp(`(^|[^a-z0-9])${esc(term)}($|[^a-z0-9])`).test(hay);
const hayOf = (i: IssueView): string => [i.summary, ...(i.labels ?? []), ...(i.components ?? [])].join('\n').toLowerCase();

interface Own { readonly issue: IssueView; readonly signals: Map<string, number>; own: number }
function ownSignals(f: FindingRef, ctx: FindingContext, i: IssueView, terms: readonly string[]): Own {
  const w = CONTEXT_POLICY.weights; const signals = new Map<string, number>();
  const hay = hayOf(i);
  if (f.findingId.length >= 6 && hay.includes(f.findingId.toLowerCase())) signals.set('LITERAL_FINDING_ID', w.LITERAL_FINDING_ID);
  const pk = (ctx.projectKey ?? '').toLowerCase();
  const hits = terms.filter(t => t !== pk && hasPhrase(hay, t)).length;
  if (ctx.projectKey && ctx.projectKey.length >= 3 && new RegExp(`(^|[^A-Za-z0-9])${esc(ctx.projectKey)}($|[^A-Za-z0-9])`).test([i.summary, ...(i.labels ?? []), ...(i.components ?? [])].join('\n'))) signals.set('PROJECT_KEY_MENTION', CONTEXT_POLICY.weights.PROJECT_KEY_MENTION);
  if (INTENT.test(i.summary)) signals.set('RISK_INCREASING_WORDING', 0);
  if (hits > 0) signals.set(hits > 1 ? 'RESOURCE_TERM_x2' : 'RESOURCE_TERM', w.RESOURCE_TERM * Math.min(hits, CONTEXT_POLICY.maxResourceTermsCounted));
  const lx = lexicalScore(f, i.summary);
  if (!signals.has('LITERAL_FINDING_ID')) {
    if (lx.score >= STRONG && lx.shared >= MIN_SHARED) signals.set('LEXICAL_STRONG', w.LEXICAL_STRONG);
    else if (lx.score >= WEAK) signals.set('LEXICAL_WEAK', w.LEXICAL_WEAK);
  }
  if (i.projectId === f.projectId) signals.set('SAME_PROJECT', w.SAME_PROJECT);
  if (i.issueType && CONTEXT_POLICY.actionableTypes.includes(i.issueType.toLowerCase())) signals.set('ACTIONABLE_TYPE', w.ACTIONABLE_TYPE);
  if (ctx.observedAtMs !== null && typeof i.createdAtMs === 'number' && i.createdAtMs >= ctx.observedAtMs) signals.set('CREATED_AFTER_OBSERVATION', w.CREATED_AFTER_OBSERVATION);
  return { issue: i, signals, own: [...signals.values()].reduce((a, b) => a + b, 0) };
}
const familiesOf = (s: ReadonlyMap<string, number>): Set<Family> => new Set([...s.keys()].map(k => FAMILY[k.replace(/_x2$/, '')]));
const isAnchor = (o: Own): boolean => o.signals.has('LITERAL_FINDING_ID') || o.signals.has('RESOURCE_TERM') || o.signals.has('RESOURCE_TERM_x2');

export interface ContextCorrelation extends Correlation { readonly termsUsed: number; readonly termsIgnored: number; readonly anchors: number }

/** Ids linked to the anchors of a first-round result (and to `extraAnchors`, e.g. earlier tasks of this finding read as the viewer) that are not in the result yet: the next, bounded, RELATED query. */
export function relatedIds(finding: FindingRef, ctx: FindingContext, issues: readonly IssueView[], extraAnchors: readonly IssueView[] = []): string[] {
  const { used } = usableTerms(ctx.resourceTerms); const known = new Set(issues.map(i => i.issueId));
  const anchors = issues.map(i => ownSignals(finding, ctx, i, used)).filter(isAnchor).map(a => a.issue);
  const out = new Set<string>();
  for (const a of [...anchors, ...extraAnchors]) for (const id of a.linkedIssueIds ?? []) if (/^[0-9]{1,18}$/.test(id) && !known.has(id)) out.add(id);
  return [...out].sort().slice(0, LIMITS.MAX_RELATED_IDS);
}

export function correlateContext(finding: FindingRef, ctx: FindingContext, issues: readonly IssueView[], extraAnchors: readonly IssueView[] = []): ContextCorrelation {
  const base = correlate(finding, issues);   // explicit markers (and the de-duplication) first
  const { used, ignored } = usableTerms(ctx.resourceTerms);
  if (base.confidence === 'LINKED_EXPLICIT' || base.reasons.includes('MULTIPLE_EXPLICIT_MARKERS')) return { ...base, termsUsed: used.length, termsIgnored: ignored, anchors: 0 };
  const seen = new Set<string>(); const uniq: IssueView[] = [];
  for (const i of issues) if (!seen.has(i.issueId)) { seen.add(i.issueId); uniq.push(i); }
  const owns = uniq.map(i => ownSignals(finding, ctx, i, used));
  const anchors = [...owns.filter(isAnchor), ...extraAnchors.map(a => ownSignals(finding, ctx, a, used))].slice().sort((a, b) => b.own - a.own || (a.issue.issueId < b.issue.issueId ? -1 : 1)).slice(0, LIMITS.MAX_ANCHORS);
  const anchorIds = new Set(anchors.map(a => a.issue.issueId));
  const scored: Array<{ o: Own; score: number; families: Set<Family> }> = [];
  for (const o of owns) {
    const sig = new Map(o.signals);
    const linked = (o.issue.linkedIssueIds ?? []).some(id => anchorIds.has(id) && id !== o.issue.issueId) || anchors.some(a => a.issue.issueId !== o.issue.issueId && (a.issue.linkedIssueIds ?? []).includes(o.issue.issueId));
    if (linked) sig.set('LINKED_TO_RELATED', CONTEXT_POLICY.weights.LINKED_TO_RELATED);
    const fam = familiesOf(sig);
    const specific = [...fam].filter(x => SPECIFIC.has(x)).length;
    const score = [...sig.values()].reduce((a, b) => a + b, 0);
    if (specific === 0 || score < CONTEXT_POLICY.weakMinScore) continue;
    scored.push({ o: { ...o, signals: sig }, score, families: fam });
  }
  scored.sort((a, b) => b.score - a.score || (a.o.issue.issueId < b.o.issue.issueId ? -1 : a.o.issue.issueId > b.o.issue.issueId ? 1 : 0));
  const mk = (s: typeof scored[number], confidence: Confidence): Candidate => ({ issue: s.o.issue, confidence, score: s.score, reasons: [...s.o.signals.keys()].sort(), evidenceHashMatches: null });
  const meta = { termsUsed: used.length, termsIgnored: ignored, anchors: anchors.length };
  if (scored.length === 0) return { confidence: 'NONE', candidates: [], reasons: [], ...meta };
  const probable = scored.filter(s => s.score >= CONTEXT_POLICY.probableMinScore);
  const isStrong = (s: typeof scored[number]): boolean => s.score >= CONTEXT_POLICY.strongMinScore && [...s.families].filter(x => SPECIFIC.has(x) || x === 'PROJECT').length >= CONTEXT_POLICY.minEvidenceFamiliesForStrong && s.families.has('TEMPORAL') && !s.families.has('VETO');
  const top = LIMITS.MAX_CANDIDATES_RETURNED;
  if (probable.length === 1) {
    const only = probable[0]; const strong = isStrong(only);
    const rest = scored.filter(s => s !== only).map(s => mk(s, 'AMBIGUOUS'));
    return { confidence: strong ? 'STRONG_AUTHORISED' : 'PROBABLE', candidates: [mk(only, strong ? 'STRONG_AUTHORISED' : 'PROBABLE'), ...rest].slice(0, top), reasons: strong ? [] : ['STRONG_THRESHOLD_NOT_MET'], ...meta };
  }
  return { confidence: 'AMBIGUOUS', candidates: scored.map(s => mk(s, 'AMBIGUOUS')).slice(0, top), reasons: [probable.length > 1 ? 'MULTIPLE_PLAUSIBLE_MATCHES' : 'ONLY_WEAK_MATCHES'], ...meta };
}
