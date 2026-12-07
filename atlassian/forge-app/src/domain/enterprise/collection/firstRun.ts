/**
 * First-run guide (R68 objective 4000, XP18/UX-002): the path from install to the first trustworthy result as ordered steps, derived from facts the server already has (preflight, active job,
 * committed deep evidence, inventory snapshots). Pure; no authority decision and no completeness claim: "trustworthy" means evidence that is committed, hash-verified and labelled with its coverage,
 * not that every Jira object was assessed. One step is NEXT at a time; a blocked step names what blocks it.
 */
import type { Preflight } from './preflight';
export type StepState = 'DONE' | 'NEXT' | 'WAITING' | 'BLOCKED' | 'LOCKED' | 'OPTIONAL' | 'NOT_IN_THIS_BUILD';
export interface GuideStep { readonly id: 'PREFLIGHT' | 'COLLECT' | 'REVIEW' | 'EXPORT' | 'INVENTORY'; readonly state: StepState; readonly title: string; readonly detail: string; readonly action: 'START_COLLECTION' | 'SHOW_REVIEWS' | 'TAKE_SNAPSHOT' | 'EXPORT_EVIDENCE' | null }
export interface FirstRunGuide { readonly currentStep: GuideStep['id'] | null; readonly steps: readonly GuideStep[]; readonly statement: string }
export const FIRST_RUN_STATEMENT = 'These steps lead to a first result that is saved, checked for tampering and labelled with what it covers. That is not a statement that everything in Jira was checked.';

export function buildFirstRunGuide(i: { preflight: Preflight; activeJobCount: number; hasDeepRun: boolean; snapshotCount: number }): FirstRunGuide {
  const blockers = i.preflight.checks.filter((c) => c.blocksStart && c.state === 'ACTION_REQUIRED');
  const pre: GuideStep = i.preflight.canStart ? { id: 'PREFLIGHT', state: 'DONE', title: 'Check prerequisites', detail: 'Nothing blocks starting a collection.', action: null }
    : { id: 'PREFLIGHT', state: 'BLOCKED', title: 'Check prerequisites', detail: `${blockers[0]?.title ?? 'A prerequisite is not met'}. ${blockers[0]?.nextStep ?? ''}`.trim(), action: null };
  const collect: GuideStep = i.hasDeepRun ? { id: 'COLLECT', state: 'DONE', title: 'Run a full collection', detail: 'A saved collection with permission data exists.', action: null }
    : i.activeJobCount > 0 ? { id: 'COLLECT', state: 'WAITING', title: 'Run a full collection', detail: 'A collection is running. Check its status; do not start another.', action: null }
    : pre.state === 'BLOCKED' ? { id: 'COLLECT', state: 'LOCKED', title: 'Run a full collection', detail: 'Resolve the blocked prerequisite first.', action: null }
    : { id: 'COLLECT', state: 'NEXT', title: 'Run a full collection', detail: 'Reads projects, accounts and permission schemes as you. It may take several steps. Keep this page open and press the button again if it pauses.', action: 'START_COLLECTION' };
  const review: GuideStep = i.hasDeepRun ? { id: 'REVIEW', state: 'NEXT', title: 'Review the results', detail: 'Open the administrator reviews: health queue, effective access, dependencies, change, hygiene.', action: 'SHOW_REVIEWS' } : { id: 'REVIEW', state: 'LOCKED', title: 'Review the results', detail: 'Available after a full collection.', action: null };
  const exportStep: GuideStep = i.hasDeepRun ? { id: 'EXPORT', state: 'OPTIONAL', title: 'Export verifiable evidence', detail: 'Downloads the saved collection as an evidence file to your computer. It can be checked offline; it states its coverage and is not a certification.', action: 'EXPORT_EVIDENCE' } : { id: 'EXPORT', state: 'LOCKED', title: 'Export verifiable evidence', detail: 'Available after a full collection.', action: null };
  const inv: GuideStep = { id: 'INVENTORY', state: i.snapshotCount > 0 ? 'DONE' : 'OPTIONAL', title: 'Take a field inventory snapshot', detail: i.snapshotCount > 0 ? `${i.snapshotCount} snapshot(s) stored.` : 'Optional: lists custom fields for duplicate and no-screen candidates.', action: i.snapshotCount > 0 ? null : 'TAKE_SNAPSHOT' };
  const steps = [pre, collect, review, exportStep, inv];
  const current = steps.find((s) => s.state === 'BLOCKED' || s.state === 'NEXT' || s.state === 'WAITING');
  return Object.freeze({ currentStep: current ? current.id : null, steps: Object.freeze(steps), statement: FIRST_RUN_STATEMENT });
}
