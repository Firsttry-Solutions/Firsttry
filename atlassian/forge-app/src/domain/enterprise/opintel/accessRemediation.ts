/**
 * Effective-access remediation proposals (R77 OPINTEL, XP07/G17). PURE. Consumes the evaluated `ProjectAccess` list of ONE committed deep run (the same input as the existing effective-access view;
 * `rowsOfProject` is reused, no second analysis) and proposes typed recommendations for grants that widen exposure.
 *
 * Rules (fixed, deterministic, listed in ACCESS_RULES):
 *   AR-ANYONE-ADMINISTER, AR-ANYONE-BROWSE, AR-ANY-LOGGED-IN-ADMINISTER   -> NARROW_ACCESS (executable request: remove that one grant)
 *   AR-ANY-LOGGED-IN-BROWSE, AR-GROUP-ADMINISTER, AR-USER-GRANTS          -> REVIEW_ONLY (often intended; a person decides)
 * Dynamic holders, application-role members, portal-only customers and project-role members are not proposed: they depend on data that is not stored.
 *
 * Honesty: the stored evidence has no group membership, no nested groups and no issue-level security. Every result therefore carries `effectiveAccessComplete: false` and the fixed NOT_EVALUATED list;
 * "no proposal" is `NO_PROPOSAL_IN_READ_DATA`, never "no exposure". Individual users are counted, never named. The proposal asks a governed lane to plan removing ONE grant; the lane re-reads live
 * state, may refuse (for example a last holder or an unsupported holder type) and needs independent approval. Nothing is changed here and nothing counts as remediation.
 */
import type { ActorRef } from '../actorRef';
import { canonicalJson, sha256Hex } from '../canonical';
import { NOT_EVALUATED, rowsOfProject, type AccessRow } from '../access/accessIntelligence';
import type { ProjectAccess } from '../grantAnalysis';
import { isFail, buildRecommendation, type Intent, type Recommendation } from './controlEngine';

export const MAX_ACCESS_PROPOSALS = 25;
export const ACCESS_RULES: ReadonlyArray<{ readonly id: string; readonly intent: Intent; readonly title: string }> = Object.freeze([
  { id: 'AR-ANYONE-ADMINISTER', intent: 'NARROW_ACCESS', title: 'Administer projects granted to anyone (including people not logged in)' },
  { id: 'AR-ANYONE-BROWSE', intent: 'NARROW_ACCESS', title: 'Browse projects granted to anyone (public project)' },
  { id: 'AR-ANY-LOGGED-IN-ADMINISTER', intent: 'NARROW_ACCESS', title: 'Administer projects granted to any logged-in user' },
  { id: 'AR-ANY-LOGGED-IN-BROWSE', intent: 'REVIEW_ONLY', title: 'Browse projects granted to any logged-in user' },
  { id: 'AR-GROUP-ADMINISTER', intent: 'REVIEW_ONLY', title: 'Administer projects granted to a group' },
  { id: 'AR-USER-GRANTS', intent: 'REVIEW_ONLY', title: 'Permission granted to individual users (counted, not named)' },
]);
export const ACCESS_PROPOSAL_STATEMENT = 'Proposals come from the stored grant analysis of one committed run. Group membership, nested groups and issue-level security are not stored, so effective access of any person is NOT established and an empty result is not an all-clear. Individuals are counted, never named. Nothing was changed.';
export interface AccessProposalInput { readonly projects: readonly ProjectAccess[] | null; readonly runContentHash: string | null; readonly projectsNotEvaluated: number; readonly proposedBy: ActorRef; readonly nowUtc: string; readonly ttlDays?: number }
export interface AccessProposals {
  readonly status: 'PROPOSED' | 'NO_PROPOSAL_IN_READ_DATA' | 'NOT_AVAILABLE';
  readonly effectiveAccessComplete: false; readonly recommendations: readonly Recommendation[]; readonly omitted: number;
  readonly refused: ReadonlyArray<{ readonly code: string; readonly ruleId: string }>; readonly projectsEvaluated: number; readonly projectsNotEvaluated: number;
  readonly notEvaluated: ReadonlyArray<{ readonly layer: string; readonly reason: string }>; readonly statement: string;
}
interface Hit { readonly rule: string; readonly intent: Intent; readonly p: ProjectAccess; readonly row: AccessRow }
function ruleOf(r: AccessRow): string | null {
  const admin = r.permission === 'ADMINISTER_PROJECTS';
  switch (r.holderKind) {
    case 'ANYONE': return admin ? 'AR-ANYONE-ADMINISTER' : 'AR-ANYONE-BROWSE';
    case 'ANY_LOGGED_IN': return admin ? 'AR-ANY-LOGGED-IN-ADMINISTER' : 'AR-ANY-LOGGED-IN-BROWSE';
    case 'GROUP_DIRECT': case 'GROUP_VIA_ROLE': return admin ? 'AR-GROUP-ADMINISTER' : null;
    case 'USER_GRANTS_COUNT': return 'AR-USER-GRANTS';
    default: return null;
  }
}
const intentOf = (rule: string): Intent => ACCESS_RULES.find((x) => x.id === rule)?.intent ?? 'REVIEW_ONLY';

export function proposeAccessRemediation(i: AccessProposalInput): AccessProposals {
  const base = { effectiveAccessComplete: false as const, notEvaluated: NOT_EVALUATED, statement: ACCESS_PROPOSAL_STATEMENT, projectsNotEvaluated: i.projectsNotEvaluated };
  if (i.projects === null || i.runContentHash === null) return { ...base, status: 'NOT_AVAILABLE', recommendations: [], omitted: 0, refused: [], projectsEvaluated: 0 };
  const hits: Hit[] = [];
  for (const p of i.projects) for (const row of rowsOfProject(p)) { const rule = ruleOf(row); if (rule) hits.push({ rule, intent: intentOf(rule), p, row }); }
  const rank = (h: Hit): number => (h.rule === 'AR-ANYONE-ADMINISTER' ? 0 : h.rule === 'AR-ANY-LOGGED-IN-ADMINISTER' ? 1 : h.rule === 'AR-ANYONE-BROWSE' ? 2 : h.intent === 'NARROW_ACCESS' ? 3 : 4);
  hits.sort((a, b) => rank(a) - rank(b) || (a.p.key < b.p.key ? -1 : a.p.key > b.p.key ? 1 : 0) || (a.row.path < b.row.path ? -1 : a.row.path > b.row.path ? 1 : 0));
  const recs: Recommendation[] = []; const refused: Array<{ code: string; ruleId: string }> = []; let omitted = 0;
  for (const h of hits) {
    if (recs.length >= MAX_ACCESS_PROPOSALS) { omitted++; continue; }
    const grantId = `pg_${sha256Hex(canonicalJson([h.p.key, h.row.permission, h.row.holderKind, h.row.holder])).slice(0, 20)}`;
    const holderType = h.row.holderKind === 'GROUP_DIRECT' || h.row.holderKind === 'GROUP_VIA_ROLE' ? 'group' : h.row.holderKind === 'ANY_LOGGED_IN' ? 'applicationRole' : h.row.holderKind === 'ANYONE' ? 'anyone' : null;
    const change = h.intent === 'NARROW_ACCESS' ? { op: 'REMOVE_GRANT', schemeId: h.p.schemeId, permission: h.row.permission === 'ADMINISTER_PROJECTS' ? 'ADMINISTER_PROJECTS' : 'BROWSE_PROJECTS', holderType, holderParameter: h.row.holder } : null;
    const r = buildRecommendation({ kind: 'ACCESS_NARROW', intent: h.intent, subject: { section: 'permissionGrant', id: grantId, name: null }, basis: { source: 'EFFECTIVE_ACCESS', evidenceHash: i.runContentHash, fromRef: null, toRef: `project:${h.p.key}` },
      rationale: `${ACCESS_RULES.find((x) => x.id === h.rule)?.title ?? h.rule} in project ${h.p.key}: ${h.row.path}.`, evidence: [`rule ${h.rule}`, `run ${i.runContentHash}`, `scheme "${h.p.schemeName}" applies to ${h.p.key}`],
      limitations: [h.intent === 'NARROW_ACCESS' ? 'The governed lane supports removing group, project-role and application-role grants and refuses removal of the last holder; an anyone grant may be refused there.' : 'Review only: no change is requested.', ...NOT_EVALUATED.slice(0, 3).map((n) => `${n.layer}: ${n.reason}`)],
      ...(change ? { change } : {}), proposedBy: i.proposedBy, nowUtc: i.nowUtc, ...(i.ttlDays !== undefined ? { ttlDays: i.ttlDays } : {}) });
    if (isFail(r)) refused.push({ code: r.code, ruleId: h.rule }); else recs.push(r.rec);
  }
  return { ...base, status: recs.length > 0 ? 'PROPOSED' : 'NO_PROPOSAL_IN_READ_DATA', recommendations: recs, omitted, refused: refused.slice(0, 10), projectsEvaluated: i.projects.length };
}
