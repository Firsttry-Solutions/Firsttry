/**
 * R72 recall and precision on a SYNTHETIC corpus with NO markers. The corpus, its scenario mix and the fake search are authored here; the numbers describe how the documented
 * thresholds behave on that mix, NOT how they will behave on a customer site (hosted measurement is still required). Deterministic (seeded generator): same corpus every run.
 */
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { RemediationDiscoveryService, type FindingContext, type IssueDiscoveryPort, type IssueView, type SearchSource } from '../../../../src/domain/enterprise/remediationDiscovery';
import { ctx, item, resolvedObs, VERIFIER, T0, DAY, ACTOR_A } from '../../../__mocks__/decisions-fixtures';

const OBS = Date.parse('2026-11-01T10:00:00.000Z');
let seed = 20261208; const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
const GROUPS = ['contractors-eu', 'vendors-na', 'interns-2026', 'partners-apac', 'auditors-ext', 'temp-staff', 'offshore-dev', 'finance-readonly', 'legal-review', 'sales-emea', 'support-tier1', 'data-science', 'qa-outsourced', 'marketing-agency', 'hr-contractors', 'security-vendor', 'devops-partner', 'research-guests', 'training-cohort', 'platform-temp'];
const VERBS = ['Remove', 'Revoke', 'Drop', 'Clean up', 'Restrict', 'Tighten'];
const NOISE = ['Rotate printer firmware', 'Update onboarding wiki', 'Quarterly license true-up', 'Fix dashboard gadget layout', 'Archive old sprint boards', 'Plan offsite catering', 'Migrate CI runners', 'Review vendor invoices'];

interface Scenario { kind: 'STRONG' | 'GROUP_ONLY' | 'PARAPHRASE' | 'COMPETING' | 'NO_TICKET'; trueId: string | null }
const issues: IssueView[] = []; let nextId = 1;
const add = (o: Partial<IssueView> & { summary: string; projectId: string }): string => {
  const id = String(nextId++); issues.push({ authority: 'VIEWER', issueId: id, key: `K-${id}`, statusCategory: 'TODO', resolved: false, markers: [], issueType: 'Task', components: [], labels: [], createdAtMs: OBS + DAY, linkedIssueIds: [], ...o });
  return id;
};
const findings: Array<{ itemId: string; projectId: string; projectKey: string; group: string; sc: Scenario }> = [];
for (let n = 0; n < 200; n++) add({ summary: pick(NOISE) + ' ' + n, projectId: String(30000 + (n % 40)), issueType: pick(['Task', 'Bug', 'Epic', 'Story']) });   // unrelated background
const N = 120;
for (let n = 0; n < N; n++) {
  const pid = String(10000 + n), key = `PRJ${String.fromCharCode(65 + (n % 26))}${String.fromCharCode(65 + ((n >> 3) % 26))}${n}`, group = `${GROUPS[n % GROUPS.length]}-${n}`;
  const itemId = `rvw_${n.toString(16).padStart(32, '0')}`;
  const r = rnd();
  let sc: Scenario;
  if (r < 0.45) { sc = { kind: 'STRONG', trueId: add({ summary: `${pick(VERBS)} ${group} group from ${key} browse grant`, projectId: pid }) }; if (rnd() < 0.5) add({ summary: `Quarterly review ${key}`, projectId: pid }); }
  else if (r < 0.60) sc = { kind: 'GROUP_ONLY', trueId: add({ summary: `${pick(VERBS)} ${group} access`, projectId: String(40000 + n), createdAtMs: OBS + 2 * DAY }) };
  else if (r < 0.75) { sc = { kind: 'PARAPHRASE', trueId: add({ summary: 'Tighten who can browse the finance area', projectId: pid }) }; }
  else if (r < 0.85) { const a = add({ summary: `${pick(VERBS)} ${group} from ${key}`, projectId: pid }); add({ summary: `${group} cleanup for ${key}`, projectId: String(50000 + n) }); sc = { kind: 'COMPETING', trueId: a }; }
  else { sc = { kind: 'NO_TICKET', trueId: null }; add({ summary: `Old request: ${group} onboarding`, projectId: pid, createdAtMs: OBS - 30 * DAY, issueType: 'Epic' }); add({ summary: `Remove other-group from ${key}`, projectId: pid }); }
  findings.push({ itemId, projectId: pid, projectKey: key, group, sc });
}

const hay = (i: IssueView) => [i.summary, ...(i.labels ?? [])].join(' ').toLowerCase();
const port: IssueDiscoveryPort = {
  async search(q) {
    const src: SearchSource = q.source ?? 'EXPLICIT';
    const hits = src === 'EXPLICIT' ? issues.filter(i => hay(i).includes(q.findingId.toLowerCase())) : src === 'CONTEXT' ? issues.filter(i => q.terms.some(t => hay(i).includes(t.toLowerCase()))) : issues.filter(i => (q.ids ?? []).includes(i.issueId));
    return { outcome: 'OK', issues: hits.slice(0, 50).map(i => ({ ...i })), nextCursor: null };
  },
  async getIssue(id) { const i = issues.find(x => x.issueId === id); return i ? { outcome: 'VISIBLE', issue: { ...i } } : { outcome: 'NOT_VISIBLE_OR_GONE' }; },
};

describe('recall and precision on a synthetic corpus without markers (SYNTHETIC: not a customer measurement)', () => {
  it('auto-links are precise (no wrong auto-link, decoys included); suggestions recover most of what auto-link does not', async () => {
    const store = new InMemoryGovernanceStore(); const byId = new Map(findings.map(f => [f.itemId, f]));
    const svc = new RemediationDiscoveryService({
      store, clock: { nowMs: () => T0 }, auth: VERIFIER, evidence: { observe: async () => resolvedObs() }, issues: port, findingTitle: (id) => id, verificationMaxAgeMs: 14 * DAY,
      reviewItems: { getReviewItem: async (id) => { const f = byId.get(id); return f ? item({ reviewItemId: id, findingId: 'ANYONE_BROWSE', projectId: f.projectId }) : null; } },
      findingContext: async (it): Promise<FindingContext> => { const f = byId.get(it.reviewItemId)!; return { projectKey: f.projectKey, resourceTerms: [f.projectKey, f.group], observedAtMs: OBS }; },
    });
    const who = ctx(ACTOR_A, ['AUDITOR'], { capabilities: ['VIEW_CAMPAIGNS'] });
    const m = { withTrue: 0, auto: 0, autoCorrect: 0, autoWrong: 0, suggestedHit: 0, top1: 0, suggOnly: 0, suggOnlyTrue: 0, noTicketAuto: 0, noTicketSuggested: 0, byKind: {} as Record<string, { n: number; autoCorrect: number; suggested: number; none: number }> };
    for (const f of findings) {
      const d = (await svc.discover(who, { reviewItemId: f.itemId })).data!;
      const k = (m.byKind[f.sc.kind] ??= { n: 0, autoCorrect: 0, suggested: 0, none: 0 }); k.n++;
      const linked = d.task ? issues.find(i => i.key === d.task!.issueKey)?.issueId ?? null : null;
      const sugg = d.candidates.map(c => c.issueId);
      if (f.sc.trueId) {
        m.withTrue++;
        if (linked) { m.auto++; if (linked === f.sc.trueId) { m.autoCorrect++; k.autoCorrect++; } else m.autoWrong++; }
        if (linked === f.sc.trueId || sugg.includes(f.sc.trueId)) { m.suggestedHit++; k.suggested++; } else k.none++;
        if (!linked && sugg[0] === f.sc.trueId) m.top1++;
        if (!linked && sugg.length > 0) { m.suggOnly++; if (sugg.includes(f.sc.trueId)) m.suggOnlyTrue++; }
      } else { if (linked) m.noTicketAuto++; if (sugg.length > 0) { m.noTicketSuggested++; m.suggOnly++; } }
    }
    const rep = { findings: N, withTrueTicket: m.withTrue, autoLinked: m.auto, autoLinkPrecision: m.auto ? m.autoCorrect / m.auto : null, autoLinkRecall: m.autoCorrect / m.withTrue, recallAutoOrSuggested: m.suggestedHit / m.withTrue, falseAutoLinksOnNoTicket: m.noTicketAuto, noTicketFindingsWithAnySuggestion: m.noTicketSuggested, findingsWithSuggestionOnly: m.suggOnly, suggestionOnlyPrecision: m.suggOnly ? m.suggOnlyTrue / m.suggOnly : null, top1SuggestionHits: m.top1, byKind: m.byKind };
    console.log('[R72_SYNTHETIC_RECALL]', JSON.stringify(rep));
    expect(m.autoWrong).toBe(0); expect(m.noTicketAuto).toBe(0);            // precision of automatic links is the hard property
    expect(rep.autoLinkPrecision).toBe(1);
    expect(m.byKind.PARAPHRASE.autoCorrect + m.byKind.PARAPHRASE.suggested).toBe(0);   // a ticket that names nothing is not findable: reported as a miss, never forced
    expect(m.byKind.COMPETING.autoCorrect).toBe(0);                          // two plausible tickets are never resolved by the app
    expect(rep.recallAutoOrSuggested).toBeGreaterThan(0.7);                  // floor on THIS synthetic mix, with margin below the measured value
    expect(rep.autoLinkRecall).toBeGreaterThan(0.4);
  });
});
void [ACTOR_A];
