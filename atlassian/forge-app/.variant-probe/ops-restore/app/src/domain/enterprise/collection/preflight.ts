/**
 * First-run preflight (R68 objective 4000, UX-002): a pure checklist over facts the server ALREADY has (administrator verification by the central guard, entitlement, collection
 * switches, active jobs, the status view indicators, whether committed evidence exists). No Jira call, no authority decision, no completeness claim. A check is READY, ACTION_REQUIRED
 * (with the concrete next step) or UNKNOWN (cannot be established here; stated, never assumed READY). `canStart` is false only when an ACTION_REQUIRED check blocks starting a job;
 * it never promises that the collection will succeed or be complete (what Jira data the app can read is established by the collection itself and reported as coverage per dataset).
 */
import { buildDatasetReadiness, FIRST_RUN_DISCLOSURE, type DatasetReadiness, type FirstRunDisclosure } from './firstRunDisclosure';
export type PreflightState = 'READY' | 'ACTION_REQUIRED' | 'UNKNOWN';
export interface PreflightCheck { readonly id: string; readonly state: PreflightState; readonly title: string; readonly detail: string; readonly nextStep: string | null; readonly blocksStart: boolean }
export interface PreflightInput {
  readonly adminVerified: boolean | null; readonly entitlement: string | null; readonly collectionEnabled: boolean; readonly scheduleEnabled: boolean;
  readonly activeJobCount: number; readonly indicators: readonly string[]; readonly hasCommittedRun: boolean;
  /** R77 D1: the per-kind rows of the status view the server already computed (untrusted shape; absent = nothing known). */
  readonly datasets?: readonly unknown[] | null;
  /**
   * R77-L5: true only when THIS BUILD has licensing enabled (the manifest-derived build switch, never a request value). Absent or false = the FREE build: the licence row says nothing about paid features, subscriptions or upgrades,
   * because no paid mode exists in that build. The licensed variant keeps the licence wording.
   */
  readonly licensingEnabled?: boolean;
}
export interface Preflight { readonly canStart: boolean; readonly checks: readonly PreflightCheck[]; readonly statement: string; readonly datasets: readonly DatasetReadiness[]; readonly disclosure: FirstRunDisclosure }
export const PREFLIGHT_STATEMENT = 'This checklist covers what can be checked without reading Jira. It does not show that the collection will succeed or that any Jira data will be complete. After a collection, what it covers is shown for each kind of data.';
const c = (id: string, state: PreflightState, title: string, detail: string, nextStep: string | null, blocksStart = false): PreflightCheck => ({ id, state, title, detail, nextStep, blocksStart: blocksStart && state === 'ACTION_REQUIRED' });

export function buildPreflight(i: PreflightInput): Preflight {
  const checks: PreflightCheck[] = [
    i.adminVerified === true ? c('ADMINISTRATOR', 'READY', 'Jira administrator verified', 'Your Jira administrator permission was verified for this request.', null)
      : c('ADMINISTRATOR', 'ACTION_REQUIRED', 'We could not confirm you are a Jira administrator', 'The administrator check did not give a clear answer for this request.', 'Reload the page. If it happens again, ask a Jira administrator to open this page.', true),
    i.collectionEnabled ? c('COLLECTION_SWITCH', 'READY', 'Collection is switched on', 'Collection has not been turned off.', null)
      : c('COLLECTION_SWITCH', 'ACTION_REQUIRED', 'Collection is switched off', 'Collection has been turned off, so no collection can start.', 'An administrator can turn collection on in the collection settings.', true),
    i.entitlement === 'LICENSED' || i.entitlement === 'TRIAL' ? c('LICENCE', 'READY', 'Licence state allows collection', `The licence state is ${i.entitlement}.`, null)
      : i.licensingEnabled !== true ? c('LICENCE', 'READY', 'No licence is needed', 'This app is not licence-gated here. Starting a collection, opening saved evidence, export and deletion all work.', null)
      : i.entitlement === 'UNLICENSED' ? c('LICENCE', 'READY', 'No active licence or trial', 'Starting a collection and opening saved evidence still work without a licence. New paid work, such as campaigns and policies, is refused.', 'Check the app licence in Manage apps if you want paid features.')
      : c('LICENCE', 'UNKNOWN', 'Licence state unknown', 'We could not tell the licence state from this request.', null),
    i.activeJobCount === 0 ? c('NO_ACTIVE_JOB', 'READY', 'No collection is running', 'Nothing is running right now.', null)
      : c('NO_ACTIVE_JOB', 'ACTION_REQUIRED', 'A collection is already running', `${i.activeJobCount} collection(s) running. Starting another is refused.`, 'Open its status instead of starting a new one.', true),
    i.indicators.includes('WAITING_FOR_QUOTA') ? c('API_CAPACITY', 'ACTION_REQUIRED', 'Waiting for Jira rate limits', 'A recent collection paused to respect Jira rate limits and cannot continue yet.', 'Check the collection status for the time it can continue, then continue.', true)
      : c('API_CAPACITY', 'READY', 'No Jira rate-limit wait', 'No rate-limit wait is recorded for this installation.', null),
    i.hasCommittedRun ? c('PRIOR_EVIDENCE', 'READY', 'Earlier evidence exists', 'A saved collection exists. The collection status shows how much it covers. It may be partial or out of date.', null)
      : c('PRIOR_EVIDENCE', 'READY', 'No evidence collected yet', 'This is a first run: nothing has been collected on this installation.', 'Start the first collection.'),
    c('JIRA_DATA_ACCESS', 'UNKNOWN', 'What the app can read in Jira is only known after a collection', 'Which projects and permission schemes the app can see depends on Jira. The collection reports this for each kind of data. Nothing is assumed complete.', 'Run the collection and read what it covers.'),
  ];
  return Object.freeze({ canStart: !checks.some((x) => x.blocksStart), checks: Object.freeze(checks), statement: PREFLIGHT_STATEMENT, datasets: buildDatasetReadiness(i.datasets), disclosure: FIRST_RUN_DISCLOSURE });
}
