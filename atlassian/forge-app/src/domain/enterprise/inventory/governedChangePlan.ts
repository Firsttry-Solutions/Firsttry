/**
 * Governed change plan (R77, XP13/XP14 family): PURE dry-run plan generation from a stored inventory diff. It PLANS; it cannot execute. There is no write port in this module, no Jira call, no
 * import of any infra, and `execution` is the literal 'NONE'. A plan is information bound to a content hash: a later approval would bind to `planHash` and any change invalidates it. Whether any
 * write capability ever exists is an owner decision (docs/enterprise/WRITE_CAPABILITIES_DESIGN_R77.md); until then this model has no consumer that writes.
 *  - Intent is derived from the diff: a RESTORE intent re-creates what the later inventory no longer has (needs a write scope and cannot be verified to reproduce settings the inventory never held),
 *    a REVERT intent re-applies the `from` value of a changed attribute, a CLEAN_UP intent removes an object the owner nominated.
 *  - Blast radius is counted in objects; above the cap the plan is REFUSED (split it), never silently trimmed.
 *  - Every item states what the inventory does NOT hold, so an item is never described as a faithful restore.
 */
import { canonicalJson, sha256Hex } from '../canonical';
import type { InventoryDiff } from './inventory';

export const PLAN_SCHEMA = 'ft.governedChangePlan@1' as const;
export const MAX_PLAN_ITEMS = 25;                 // blast-radius cap per plan
export const REQUIRED_SCOPE_CLASS = Object.freeze({ RESTORE: 'WRITE_CONFIGURATION', REVERT: 'WRITE_CONFIGURATION', CLEAN_UP: 'WRITE_CONFIGURATION' } as const);
export type PlanIntent = keyof typeof REQUIRED_SCOPE_CLASS;
export type PlannedSection = 'fields' | 'trashedFields' | 'groupCatalogue' | 'issueTypes' | 'schemes';
export interface PlanSelection { readonly section: PlannedSection; readonly id: string; readonly intent: PlanIntent }
export interface GovernedPlanItem {
  readonly seq: number; readonly section: PlannedSection; readonly id: string; readonly name: string; readonly intent: PlanIntent;
  readonly basis: 'REMOVED_BETWEEN_INVENTORIES' | 'CHANGED_BETWEEN_INVENTORIES' | 'ADDED_BETWEEN_INVENTORIES';
  readonly changedAttributes: readonly string[]; readonly idempotencyKey: string; readonly notHeldByInventory: readonly string[]; readonly confirmation: 'EXPLICIT_PER_ACTION_REQUIRED';
}
export type GovernedPlanRefusal = 'NO_DIFF' | 'DIFF_NOT_COMPARABLE_FOR_SECTION' | 'SELECTION_EMPTY' | 'SELECTION_NOT_IN_DIFF' | 'SELECTION_DUPLICATE' | 'BLAST_RADIUS_EXCEEDED' | 'INTENT_NOT_SUPPORTED_BY_DIFF';
export interface GovernedChangePlan {
  readonly schema: typeof PLAN_SCHEMA; readonly mode: 'DRY_RUN'; readonly execution: 'NONE'; readonly writePort: 'ABSENT';
  readonly status: 'PLANNED' | 'REFUSED'; readonly reason: GovernedPlanRefusal | null; readonly detail: string | null;
  readonly basis: { readonly diffHash: string; readonly fromSeq: number; readonly toSeq: number } | null;
  readonly items: readonly GovernedPlanItem[]; readonly blastRadius: { readonly objects: number; readonly cap: number };
  readonly approval: { readonly required: true; readonly independentOfRequester: true; readonly bindsTo: 'planHash'; readonly state: 'NOT_REQUESTED' };
  readonly rollback: string; readonly killSwitch: 'MUST_BE_ENABLED_BEFORE_ANY_EXECUTION'; readonly statement: string; readonly planHash: string;
}
export const PLAN_STATEMENT = 'This is a dry-run plan generated from two stored inventories. Nothing was changed and FirstTry has no way to change anything: it holds no write permission. The plan is not an approval, not an instruction and not a prediction of outcome.';
export const PLAN_ROLLBACK = 'No rollback is provided or verified. A restore re-creates only what the inventory recorded (id, name and a few attributes); workflows, contexts, screens, permissions and issue data tied to the original object are not held and are not recreated.';
export const NOT_HELD: Readonly<Record<PlannedSection, readonly string[]>> = Object.freeze({
  fields: ['Field contexts, options, screen placement and the data stored in issues'], trashedFields: ['Everything except id, name and trashed date'], groupCatalogue: ['Group members and the permissions and roles that referenced the group'],
  issueTypes: ['Issue type scheme and workflow mappings, screens and issues of that type'], schemes: ['The scheme contents (grants, mappings) and the projects using it beyond a count'],
});
const refuse = (reason: GovernedPlanRefusal, detail: string, basis: GovernedChangePlan['basis'] = null): GovernedChangePlan => seal({ status: 'REFUSED', reason, detail, basis, items: [] });
function seal(p: { status: 'PLANNED' | 'REFUSED'; reason: GovernedPlanRefusal | null; detail: string | null; basis: GovernedChangePlan['basis']; items: readonly GovernedPlanItem[] }): GovernedChangePlan {
  const body = { schema: PLAN_SCHEMA, mode: 'DRY_RUN' as const, execution: 'NONE' as const, writePort: 'ABSENT' as const, ...p, blastRadius: { objects: p.items.length, cap: MAX_PLAN_ITEMS },
    approval: { required: true as const, independentOfRequester: true as const, bindsTo: 'planHash' as const, state: 'NOT_REQUESTED' as const }, rollback: PLAN_ROLLBACK, killSwitch: 'MUST_BE_ENABLED_BEFORE_ANY_EXECUTION' as const, statement: PLAN_STATEMENT };
  return { ...body, planHash: sha256Hex(canonicalJson(body)) };
}
const idemKey = (diffHash: string, s: PlanSelection): string => `ik_${sha256Hex(`ft-plan:v1\n${diffHash}\n${s.section}\n${s.id}\n${s.intent}`).slice(0, 32)}`;

export function planFromDiff(diff: InventoryDiff | null, selection: readonly PlanSelection[]): GovernedChangePlan {
  if (!diff) return refuse('NO_DIFF', 'Two stored inventories are needed.');
  const basis = { diffHash: diff.diffHash, fromSeq: diff.fromSeq, toSeq: diff.toSeq };
  if (selection.length === 0) return refuse('SELECTION_EMPTY', 'Name at least one object.', basis);
  if (selection.length > MAX_PLAN_ITEMS) return refuse('BLAST_RADIUS_EXCEEDED', `${selection.length} objects exceed the cap of ${MAX_PLAN_ITEMS}; split the plan.`, basis);
  const seen = new Set<string>(); const items: GovernedPlanItem[] = [];
  for (const s of selection) {
    const k = `${s.section}|${s.id}`; if (seen.has(k)) return refuse('SELECTION_DUPLICATE', 'The same object is selected twice.', basis); seen.add(k);
    const sec = diff[s.section] as InventoryDiff['fields']; if (sec.status !== 'COMPARED') return refuse('DIFF_NOT_COMPARABLE_FOR_SECTION', `${s.section}: ${sec.reason}`, basis);
    const removed = sec.removed.find((x) => x.id === s.id), changed = sec.changed.find((x) => x.id === s.id), added = sec.added.find((x) => x.id === s.id);
    if (!removed && !changed && !added) return refuse('SELECTION_NOT_IN_DIFF', `${s.section} ${s.id} is not in the stored diff.`, basis);
    if (s.intent === 'RESTORE' && !removed || s.intent === 'REVERT' && !changed || s.intent === 'CLEAN_UP' && !added) return refuse('INTENT_NOT_SUPPORTED_BY_DIFF', `${s.intent} does not match what the diff shows for ${s.id}.`, basis);
    items.push({ seq: items.length + 1, section: s.section, id: s.id, name: (removed ?? added ?? { name: '' }).name, intent: s.intent, basis: removed ? 'REMOVED_BETWEEN_INVENTORIES' : changed ? 'CHANGED_BETWEEN_INVENTORIES' : 'ADDED_BETWEEN_INVENTORIES', changedAttributes: changed ? changed.changes : [], idempotencyKey: idemKey(diff.diffHash, s), notHeldByInventory: NOT_HELD[s.section], confirmation: 'EXPLICIT_PER_ACTION_REQUIRED' });
  }
  return seal({ status: 'PLANNED', reason: null, detail: null, basis, items });
}
