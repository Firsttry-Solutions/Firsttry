/**
 * Deterministic correlator: finding -> candidate issues. Explicit evidence-backed markers first, then conservative lexical matching.
 * No I/O, no clock, no randomness. PROBABLE and AMBIGUOUS are never an accepted link: a human confirmation is required (service.confirmLink).
 */
import { LIMITS, type Confidence, type FindingRef, type IssueView } from './types';

const STOP = new Set(['the', 'and', 'for', 'are', 'with', 'from', 'that', 'this', 'fix', 'issue', 'task', 'jira', 'project', 'projects', 'access']);
export const tokens = (s: string): string[] => [...new Set(String(s).toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 3 && !STOP.has(t)))].sort();

export const STRONG = 0.6, WEAK = 0.4, MIN_SHARED = 3;
export interface Candidate { readonly issue: IssueView; readonly confidence: Confidence; readonly score: number; readonly reasons: readonly string[]; readonly evidenceHashMatches: boolean | null }
export interface Correlation { readonly confidence: Confidence; readonly candidates: readonly Candidate[]; readonly reasons: readonly string[] }
const order = (a: Candidate, b: Candidate): number => b.score - a.score || (a.issue.issueId < b.issue.issueId ? -1 : a.issue.issueId > b.issue.issueId ? 1 : 0);

export function lexicalScore(f: FindingRef, summary: string): { score: number; shared: number; literal: boolean } {
  const ft = tokens(`${f.findingId} ${f.title}`);
  const literal = f.findingId.length >= 6 && String(summary).toLowerCase().includes(f.findingId.toLowerCase());
  const st = new Set(tokens(summary));
  const shared = ft.filter(t => st.has(t)).length;
  const score = literal ? 1 : ft.length === 0 ? 0 : shared / ft.length;
  return { score, shared, literal };
}

export function correlate(finding: FindingRef, issues: readonly IssueView[]): Correlation {
  const seen = new Set<string>(); const uniq: IssueView[] = [];
  for (const i of issues) if (!seen.has(i.issueId)) { seen.add(i.issueId); uniq.push(i); }
  const explicit: Candidate[] = [];
  for (const i of uniq) {
    const m = i.markers.filter(x => x.findingId === finding.findingId);
    if (m.length === 0) continue;
    const hashes = m.map(x => x.evidenceHash).filter((h): h is string => h !== null);
    explicit.push({ issue: i, confidence: 'LINKED_EXPLICIT', score: 2, reasons: [...new Set(m.map(x => `MARKER_${x.source}`))].sort(), evidenceHashMatches: hashes.length === 0 ? null : hashes.includes(finding.evidenceHash) });
  }
  if (explicit.length === 1) return { confidence: 'LINKED_EXPLICIT', candidates: explicit, reasons: [] };
  if (explicit.length > 1) return { confidence: 'AMBIGUOUS', candidates: explicit.map(c => ({ ...c, confidence: 'AMBIGUOUS' as const })).sort(order).slice(0, LIMITS.MAX_CANDIDATES_RETURNED), reasons: ['MULTIPLE_EXPLICIT_MARKERS'] };

  const scored: Candidate[] = [];
  for (const i of uniq) {
    const { score, shared, literal } = lexicalScore(finding, i.summary);
    const strong = score >= STRONG && (literal || shared >= MIN_SHARED);
    if (!strong && score < WEAK) continue;
    scored.push({ issue: i, confidence: strong ? 'PROBABLE' : 'AMBIGUOUS', score, reasons: [literal ? 'LITERAL_FINDING_ID' : 'LEXICAL_OVERLAP'], evidenceHashMatches: null });
  }
  scored.sort(order);
  const strongN = scored.filter(c => c.confidence === 'PROBABLE').length;
  if (scored.length === 0) return { confidence: 'NONE', candidates: [], reasons: [] };
  if (strongN === 1) return { confidence: 'PROBABLE', candidates: scored.slice(0, LIMITS.MAX_CANDIDATES_RETURNED), reasons: [] };
  const all = scored.map(c => ({ ...c, confidence: 'AMBIGUOUS' as const })).slice(0, LIMITS.MAX_CANDIDATES_RETURNED);
  return { confidence: 'AMBIGUOUS', candidates: all, reasons: [strongN > 1 ? 'MULTIPLE_STRONG_MATCHES' : 'ONLY_WEAK_MATCHES'] };
}
