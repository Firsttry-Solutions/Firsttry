/**
 * First-run preflight (R68 objective 4000, UX-002): a pure checklist over facts the server ALREADY has (administrator verification by the central guard, entitlement, collection
 * switches, active jobs, the status view indicators, whether committed evidence exists). No Jira call, no authority decision, no completeness claim. A check is READY, ACTION_REQUIRED
 * (with the concrete next step) or UNKNOWN (cannot be established here; stated, never assumed READY). `canStart` is false only when an ACTION_REQUIRED check blocks starting a job;
 * it never promises that the collection will succeed or be complete (what Jira data the app can read is established by the collection itself and reported as coverage per dataset).
 */
export type PreflightState = 'READY' | 'ACTION_REQUIRED' | 'UNKNOWN';
export interface PreflightCheck { readonly id: string; readonly state: PreflightState; readonly title: string; readonly detail: string; readonly nextStep: string | null; readonly blocksStart: boolean }
export interface PreflightInput {
  readonly adminVerified: boolean | null; readonly entitlement: string | null; readonly collectionEnabled: boolean; readonly scheduleEnabled: boolean;
  readonly activeJobCount: number; readonly indicators: readonly string[]; readonly hasCommittedRun: boolean;
}
export interface Preflight { readonly canStart: boolean; readonly checks: readonly PreflightCheck[]; readonly statement: string }
export const PREFLIGHT_STATEMENT = 'This checklist covers what can be established without reading Jira. It does not show that the collection will succeed or that any Jira data will be complete; coverage is reported per dataset after a collection.';
const c = (id: string, state: PreflightState, title: string, detail: string, nextStep: string | null, blocksStart = false): PreflightCheck => ({ id, state, title, detail, nextStep, blocksStart: blocksStart && state === 'ACTION_REQUIRED' });

export function buildPreflight(i: PreflightInput): Preflight {
  const checks: PreflightCheck[] = [
    i.adminVerified === true ? c('ADMINISTRATOR', 'READY', 'Jira administrator verified', 'Your Jira administrator permission was verified for this request.', null)
      : c('ADMINISTRATOR', 'ACTION_REQUIRED', 'Administrator permission not established', 'The administrator check did not give a verified result for this request.', 'Reload the page; if it persists, ask a Jira administrator to open this page.', true),
    i.collectionEnabled ? c('COLLECTION_SWITCH', 'READY', 'Collection is switched on', 'The collection kill switch is not engaged.', null)
      : c('COLLECTION_SWITCH', 'ACTION_REQUIRED', 'Collection is switched off', 'A collection kill switch is engaged, so no job can start.', 'An administrator can switch collection on in the collection settings.', true),
    i.entitlement === 'LICENSED' || i.entitlement === 'TRIAL' ? c('LICENCE', 'READY', 'Licence state allows collection', `The licence state is ${i.entitlement}.`, null)
      : i.entitlement === 'UNLICENSED' ? c('LICENCE', 'ACTION_REQUIRED', 'No active licence or trial', 'The licence state is UNLICENSED, so licensed features are refused.', 'Check the app licence in Manage apps.', true)
      : c('LICENCE', 'UNKNOWN', 'Licence state not established', 'The licence state could not be determined from this request.', null),
    i.activeJobCount === 0 ? c('NO_ACTIVE_JOB', 'READY', 'No collection is running', 'There is no active collection job.', null)
      : c('NO_ACTIVE_JOB', 'ACTION_REQUIRED', 'A collection job is already active', `${i.activeJobCount} active job(s) reported. Starting another is refused.`, 'Open its status instead of starting a new job.', true),
    i.indicators.includes('WAITING_FOR_QUOTA') ? c('API_CAPACITY', 'ACTION_REQUIRED', 'Waiting for Jira API capacity', 'A recent collection stopped to respect API limits and is not yet eligible to resume.', 'Check the collection status for the next eligible time, then continue.', true)
      : c('API_CAPACITY', 'READY', 'No API capacity wait recorded', 'No quota wait is recorded for this installation.', null),
    i.hasCommittedRun ? c('PRIOR_EVIDENCE', 'READY', 'Earlier evidence exists', 'A committed collection exists. Its coverage per dataset is shown in the collection status; it may be partial or stale.', null)
      : c('PRIOR_EVIDENCE', 'READY', 'No evidence collected yet', 'This is a first run: nothing has been collected on this installation.', 'Start the first collection.'),
    c('JIRA_DATA_ACCESS', 'UNKNOWN', 'What the app can read in Jira is established by the collection', 'Project visibility and permission-scheme access depend on Jira and are reported as coverage per dataset after the collection. Nothing is assumed complete.', 'Run the collection and read the coverage per dataset.'),
  ];
  return Object.freeze({ canStart: !checks.some((x) => x.blocksStart), checks: Object.freeze(checks), statement: PREFLIGHT_STATEMENT });
}
