/**
 * Read-only change planning (R68 objective 4000, XP13): a DRY RUN over data the app has already observed. It describes what a change would touch according to the collected evidence, what is NOT
 * known, and what a person must do in Jira themselves. It has NO execution path: the app holds no write scope, nothing here calls Jira, and the plan is information, not an instruction, a
 * prediction of outcome or an approval. It never claims a change can be undone: reversibility is stated as not verified and not provided by this app. Pure and deterministic.
 */
import { contentHashOf } from '../canonical';
import type { DependencyView } from './health';

export const PLAN_TARGET_KINDS = ['SCHEME', 'GROUP', 'ROLE', 'FIELD', 'ISSUE_TYPE'] as const;
export const PLAN_ACTIONS = ['MODIFY', 'REMOVE'] as const;
export type PlanTargetKind = typeof PLAN_TARGET_KINDS[number];
export type PlanAction = typeof PLAN_ACTIONS[number];
export interface PlanRequest { readonly kind: PlanTargetKind; readonly name: string; readonly action: PlanAction }
export interface PlanInput {
  readonly request: PlanRequest; readonly nowMs: number;
  readonly permissionImpact: { readonly status: 'OK'; readonly found: boolean; readonly projectCount: number; readonly projectKeys: readonly string[]; readonly truncated: boolean; readonly collectedAtMs: number; readonly projectsNotEvaluated?: number } | { readonly status: 'NOT_AVAILABLE'; readonly reason: string } | null;
  readonly catalogMatches: ReadonlyArray<{ readonly id: string; readonly name: string; readonly detail: string }> | null;   // FIELD / ISSUE_TYPE matches in the newest inventory version
  readonly inventorySeq: number | null;
}
export interface PlanItem { readonly label: string; readonly detail: string }
export interface ChangePlan {
  readonly mode: 'DRY_RUN'; readonly execution: 'NONE'; readonly request: PlanRequest; readonly status: 'PLANNED' | 'TARGET_NOT_FOUND' | 'NOT_AVAILABLE'; readonly reason: string | null;
  readonly affected: readonly PlanItem[]; readonly unknown: readonly PlanItem[]; readonly beforeYouStart: readonly string[]; readonly steps: readonly string[]; readonly reversibility: string; readonly statement: string; readonly planHash: string;
}
export const EXECUTION_STATEMENT = 'This is a dry run. FirstTry holds no write permission and has no way to make, apply or undo this change; nothing was changed. The plan lists what the collected evidence shows and what it does not show. It is information for the person who will make the change in Jira, not an instruction, a prediction or an approval.';
export const REVERSIBILITY: Readonly<Record<PlanAction, string>> = Object.freeze({
  MODIFY: 'Whether this change can be undone is not verified here and is not provided by FirstTry. Record the current configuration first (the evidence file and the inventory file are records of what was observed, not backups) and check in Jira what undo is available.',
  REMOVE: 'Removal is treated as NOT reversible by FirstTry: it cannot restore anything. Whether Jira offers a trash, restore or recovery for this kind of object is not verified here. Do not rely on being able to undo it.',
});
export const UNKNOWN_EVERYWHERE: readonly PlanItem[] = Object.freeze([
  { label: 'Workflows, workflow schemes and screens', detail: 'Not read (needs manage:jira-configuration or manage:jira-project, not granted).' },
  { label: 'Filters, dashboards, boards and saved JQL', detail: 'Not read; they may reference this object by name or id.' },
  { label: 'Automation rules, notification schemes and apps', detail: 'Not read; automation has no documented read route from this app.' },
  { label: 'Issues and their history', detail: 'Not read; the effect on existing issues is unknown.' },
]);
const STALE_DAYS = 7; const DAY = 86_400_000;

export function buildChangePlan(i: PlanInput): ChangePlan {
  const r = i.request; const affected: PlanItem[] = []; const unknown: PlanItem[] = [...UNKNOWN_EVERYWHERE]; const before: string[] = []; let status: ChangePlan['status'] = 'PLANNED'; let reason: string | null = null;
  if (r.kind === 'SCHEME' || r.kind === 'GROUP' || r.kind === 'ROLE') {
    const p = i.permissionImpact;
    if (!p || p.status !== 'OK') { status = 'NOT_AVAILABLE'; reason = p && p.status === 'NOT_AVAILABLE' ? p.reason : 'NO_EVIDENCE'; unknown.unshift({ label: 'Projects affected', detail: 'Cannot be listed: no committed full collection with permission data.' }); before.push('Run a full collection first.'); }
    else if (!p.found) { status = 'TARGET_NOT_FOUND'; reason = 'NOT_SEEN_IN_COLLECTED_PERMISSIONS'; unknown.unshift({ label: 'Projects affected', detail: `A ${r.kind.toLowerCase()} named "${r.name}" does not appear in the collected permissions${(p.projectsNotEvaluated ?? 0) > 0 ? ` of the projects that could be evaluated; ${p.projectsNotEvaluated} project(s) could not be evaluated and may use it` : ''}. It may exist and be used elsewhere.` }); }
    else {
      const ne = p.projectsNotEvaluated ?? 0;
      if (ne > 0) unknown.unshift({ label: 'Projects that could not be evaluated', detail: `${ne} project(s) could not be read, so they may use this ${r.kind.toLowerCase()} too: the list is a minimum, not the full set.` });
      affected.push({ label: `${ne > 0 ? 'At least ' : ''}${p.projectCount} project(s) use this ${r.kind.toLowerCase()} in the collected permissions${ne > 0 ? `; ${ne} could not be evaluated` : ''}`, detail: `${p.projectKeys.join(', ')}${p.truncated ? ' (list cut)' : ''}. Only the browse and administer permissions are covered.` });
      const age = Math.floor((i.nowMs - p.collectedAtMs) / DAY);
      if (age > STALE_DAYS) before.push(`The evidence is ${age} days old: collect again so the list reflects today.`);
    }
  } else {
    const m = i.catalogMatches;
    if (m === null) { status = 'NOT_AVAILABLE'; reason = 'NO_INVENTORY_SNAPSHOT'; unknown.unshift({ label: `${r.kind === 'FIELD' ? 'Field' : 'Issue type'} details`, detail: 'Cannot be listed: no inventory version with its lists.' }); before.push('Take an inventory snapshot first.'); }
    else if (m.length === 0) { status = 'TARGET_NOT_FOUND'; reason = 'NOT_IN_LATEST_INVENTORY'; unknown.unshift({ label: 'Target', detail: `Nothing named or identified "${r.name}" in inventory version ${i.inventorySeq}.` }); }
    else {
      for (const x of m.slice(0, 10)) affected.push({ label: `${x.name} (${x.id})`, detail: x.detail });
      unknown.unshift(r.kind === 'FIELD' ? { label: 'Where the field is used', detail: 'Screens count is observed; use in contexts, workflows, automation, filters, apps and issue data is UNKNOWN.' } : { label: 'Where the issue type is used', detail: 'Use in issue type schemes, workflows, screens and issues is UNKNOWN.' });
      if (m.length > 1) unknown.unshift({ label: 'More than one match', detail: `${m.length} objects match "${r.name}"; name the id to plan for one of them.` });
    }
  }
  before.push('Export the evidence pack and download the inventory file so you have records of what was observed (they are not backups).');
  before.push('Tell the owners of the affected projects and agree a time; FirstTry cannot notify anyone.');
  const steps = ['Review the affected items and the unknowns above with the people who own them.', 'Decide in Jira whether to make the change; FirstTry does not decide and cannot make it.', 'If you make it, do it in Jira administration yourself.', 'Take a new inventory snapshot and a full collection, then open the before/after report to see what changed (it does not say who changed it).'];
  const body = { request: r, status, reason, affected, unknown: unknown.map((u) => u.label), before };
  return Object.freeze({ mode: 'DRY_RUN' as const, execution: 'NONE' as const, request: r, status, reason, affected, unknown, beforeYouStart: before, steps, reversibility: REVERSIBILITY[r.action], statement: EXECUTION_STATEMENT, planHash: contentHashOf({ k: 'ft.plan@1', ...body }) });
}

/** Licence-optimisation candidates over VERIFIED data only: account type and state. No saving, price, seat or usage figure is produced. */
export interface LicenceView { readonly status: 'OK'; readonly byType: ReadonlyArray<{ readonly type: string; readonly total: number }>; readonly totals: { readonly accounts: number; readonly active: number; readonly inactive: number }; readonly estimatedSavings: 'UNKNOWN'; readonly statement: string; readonly unknown: readonly PlanItem[] }
export const LICENCE_STATEMENT = 'Inactive means the account state Jira reports. It does not mean the person does not use Jira, and an active account may be unused: no activity data is read. This lists where a licence review could start. FirstTry cannot deactivate anyone and computes no saving.';
export function licenceCandidates(a: { total: number; active: number; inactive: number; byType: { [t: string]: number }; state?: 'COMPLETE' | 'PARTIAL' | 'UNKNOWN' }): LicenceView {
  const types = Object.entries(a.byType).sort(([x], [y]) => (x < y ? -1 : 1)).map(([type, total]) => ({ type, total }));
  return { status: 'OK', byType: types, totals: { accounts: a.total, active: a.active, inactive: a.inactive }, estimatedSavings: 'UNKNOWN', statement: LICENCE_STATEMENT, unknown: [
    { label: 'Estimated savings', detail: 'UNKNOWN: seat counts, product access and prices are not read (manage:jira-configuration is not granted).' },
    { label: 'Last activity', detail: 'UNKNOWN: not in the Jira users API; the organization API needs a key and egress (not granted).' },
    { label: 'Which accounts', detail: 'Not stored: accounts are counted, not listed, by design.' },
    ...(a.state === 'COMPLETE' ? [] : [{ label: 'Account list coverage', detail: `${a.state ?? 'UNKNOWN'}: these counts cover only the accounts the app could read, so the real totals may be higher.` }])] };
}
export type _DV = DependencyView;
