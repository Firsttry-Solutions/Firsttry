/**
 * Drift to typed recommendations (R77 OPINTEL). PURE. Turns the output of the EXISTING engines (`diffInventory` over two stored inventory snapshots, `computeDrift` over two committed deep runs) into
 * `Recommendation`s of the shared control engine. No second diff engine: this module only maps what those engines already computed.
 *
 *  - Inventory: removed object -> DRIFT_RESTORE (RESTORE), changed attribute -> DRIFT_REVERT (REVERT), added object -> DRIFT_REVIEW (review only: an addition is not wrong by itself).
 *    A removed TRASHED field was purged from the trash: it cannot be restored, so it is review only.
 *  - Access: a WIDENED item of the existing drift engine -> DRIFT_ACCESS_NARROW (NARROW_ACCESS). NARROWED, NEUTRAL and UNDETERMINED items produce nothing (no claim of risk without a direction).
 *  - A section or run pair that is NOT_COMPARABLE produces NO recommendation; it is listed in `notCompared` with its reason. Missing data is never read as "no drift".
 *  - Bounded: at most MAX_RECOMMENDATIONS per detection; the exact number omitted is returned. Access findings are ranked first.
 * The result is an IDENTIFICATION. It changes nothing in Jira and counts as no remediation.
 */
import type { ActorRef } from '../actorRef';
import { canonicalJson, sha256Hex } from '../canonical';
import type { DriftResult } from '../drift/driftEngine';
import { NOT_HELD, type PlannedSection } from '../inventory/governedChangePlan';
import type { InventoryDiff } from '../inventory/inventory';
import { isFail, buildRecommendation, type Intent, type Recommendation, type RecommendationKind } from './controlEngine';

export const MAX_RECOMMENDATIONS = 25;
export const MAX_REFUSED_LISTED = 10;
export interface NotCompared { readonly scope: string; readonly reason: string }
export interface RefusedCandidate { readonly code: string; readonly subjectId: string }
export interface DriftRecommendations {
  readonly status: 'RECOMMENDED' | 'NOTHING_TO_RECOMMEND' | 'NOT_COMPARABLE';
  readonly recommendations: readonly Recommendation[]; readonly omitted: number;
  readonly refused: readonly RefusedCandidate[]; readonly refusedTotal: number; readonly notCompared: readonly NotCompared[];
  readonly basisHash: string | null; readonly statement: string;
}
export const DRIFT_REC_STATEMENT = 'Recommendations are identifications derived from two stored collections. Nothing was changed, nothing is approved, and no recommendation counts as remediation. Who made a change is not known. A section that could not be compared produced no recommendation and is not reported as unchanged.';
const PLANNED: readonly PlannedSection[] = ['fields', 'trashedFields', 'groupCatalogue', 'issueTypes', 'schemes'];
const GRANT_ENTITIES: ReadonlySet<string> = new Set(['ANYONE_GRANT', 'ANY_LOGGED_IN_GRANT', 'CUSTOMER_PORTAL_GRANT', 'APPLICATION_ROLE_GRANT', 'GROUP_GRANT', 'ROLE_GRANT', 'DYNAMIC_HOLDER', 'DIRECT_USER_GRANTS', 'ROLE_USER_ACTORS', 'ADMIN_GROUP']);
/** 20 hex characters: a 24-hex run would be shaped like a legacy account id and be refused by the person-data guard. */
const subjectIdOf = (prefix: string, raw: string): string => `${prefix}_${sha256Hex(raw).slice(0, 20)}`;
interface Draft { readonly kind: RecommendationKind; readonly intent: Intent; readonly section: string; readonly id: string; readonly name: string | null; readonly source: 'INVENTORY_DRIFT' | 'ACCESS_DRIFT'; readonly rationale: string; readonly evidence: readonly string[]; readonly limitations: readonly string[]; readonly rank: number }

export interface DriftRecInput {
  readonly inventoryDiff: InventoryDiff | null; readonly accessDrift: DriftResult | null;
  readonly proposedBy: ActorRef; readonly nowUtc: string; readonly ttlDays?: number;
}

export function recommendFromDrift(i: DriftRecInput): DriftRecommendations {
  const notCompared: NotCompared[] = []; const drafts: Draft[] = [];
  const d = i.inventoryDiff;
  if (d === null) notCompared.push({ scope: 'inventory', reason: 'TWO_STORED_INVENTORIES_NEEDED' });
  else {
    for (const sec of PLANNED) {
      const s = d[sec];
      if (s.status !== 'COMPARED') { notCompared.push({ scope: sec, reason: s.reason }); continue; }
      const held = NOT_HELD[sec];
      for (const x of s.removed) {
        const purged = sec === 'trashedFields';
        drafts.push({ kind: purged ? 'DRIFT_REVIEW' : 'DRIFT_RESTORE', intent: purged ? 'REVIEW_ONLY' : 'RESTORE', section: sec, id: x.id, name: x.name, source: 'INVENTORY_DRIFT', rank: 2,
          rationale: purged ? `${sec} ${x.id} left the trash between the two collections; a purged object cannot be restored.` : `${sec} ${x.id} was present in the earlier collection and is absent from the later one.`,
          evidence: [`diffHash ${d.diffHash}`, `inventory seq ${d.fromSeq} to ${d.toSeq}`], limitations: [...held, d.statement] });
      }
      for (const x of s.changed) {
        drafts.push({ kind: 'DRIFT_REVERT', intent: 'REVERT', section: sec, id: x.id, name: null, source: 'INVENTORY_DRIFT', rank: 3,
          rationale: `${sec} ${x.id} differs between the two collections in: ${x.changes.join(', ') || 'unspecified attribute'}.`,
          evidence: [`diffHash ${d.diffHash}`, `inventory seq ${d.fromSeq} to ${d.toSeq}`], limitations: [...held, 'Reverting re-applies only the earlier recorded value; whether the change was intended is not known.'] });
      }
      for (const x of s.added) {
        drafts.push({ kind: 'DRIFT_REVIEW', intent: 'REVIEW_ONLY', section: sec, id: x.id, name: x.name, source: 'INVENTORY_DRIFT', rank: 4,
          rationale: `${sec} ${x.id} is present in the later collection and was absent from the earlier one.`, evidence: [`diffHash ${d.diffHash}`], limitations: ['An addition is not an error; a person decides whether it was expected. No write is proposed.'] });
      }
    }
  }
  const a = i.accessDrift;
  if (a === null) notCompared.push({ scope: 'access', reason: 'TWO_COMMITTED_RUNS_NEEDED' });
  else if (a.status !== 'COMPARED') notCompared.push({ scope: 'access', reason: 'ACCESS_RUNS_NOT_COMPARABLE' });
  else {
    for (const it of a.items) {
      if (it.direction !== 'WIDENED' || !GRANT_ENTITIES.has(it.entity)) continue;
      drafts.push({ kind: 'DRIFT_ACCESS_NARROW', intent: 'NARROW_ACCESS', section: 'permissionGrant', id: subjectIdOf('pg', it.id), name: null, source: 'ACCESS_DRIFT', rank: 1,
        rationale: `Access WIDENED between two committed runs: ${it.change} ${it.entity}${it.permission ? ` (${it.permission})` : ''}${it.projectId ? ` in project ${it.projectId}` : ''}${it.subject ? ` for "${it.subject}"` : ''}.`,
        evidence: [`driftHash ${a.driftHash}`, `item ${it.id}`], limitations: [it.limitation ?? 'Individual identities are not stored; counts only.', 'Whether the widening was authorised is not known.'] });
    }
  }
  const basisHash = d === null && a === null ? null : sha256Hex(canonicalJson({ inv: d?.diffHash ?? null, acc: a?.driftHash ?? null }));
  if (basisHash === null || !hasCompared(d, a)) return { status: 'NOT_COMPARABLE', recommendations: [], omitted: 0, refused: [], refusedTotal: 0, notCompared, basisHash, statement: DRIFT_REC_STATEMENT };
  drafts.sort((x, y) => x.rank - y.rank || (x.section < y.section ? -1 : x.section > y.section ? 1 : 0) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  const out: Recommendation[] = []; const refused: RefusedCandidate[] = []; let refusedTotal = 0; let omitted = 0;
  for (const x of drafts) {
    if (out.length >= MAX_RECOMMENDATIONS) { omitted++; continue; }
    const r = buildRecommendation({ kind: x.kind, intent: x.intent, subject: { section: x.section, id: x.id, name: x.name }, basis: { source: x.source, evidenceHash: basisHash, fromRef: d ? `inv:${d.fromSeq}` : null, toRef: d ? `inv:${d.toSeq}` : null },
      rationale: x.rationale, evidence: x.evidence, limitations: x.limitations, proposedBy: i.proposedBy, nowUtc: i.nowUtc, ...(i.ttlDays !== undefined ? { ttlDays: i.ttlDays } : {}) });
    if (isFail(r)) { refusedTotal++; if (refused.length < MAX_REFUSED_LISTED) refused.push({ code: r.code, subjectId: x.id.slice(0, 100) }); } else out.push(r.rec);
  }
  return { status: out.length > 0 ? 'RECOMMENDED' : 'NOTHING_TO_RECOMMEND', recommendations: out, omitted, refused, refusedTotal, notCompared, basisHash, statement: DRIFT_REC_STATEMENT };
}
const hasCompared = (d: InventoryDiff | null, a: DriftResult | null): boolean => (d !== null && PLANNED.some((s) => d[s].status === 'COMPARED')) || (a !== null && a.status === 'COMPARED');
