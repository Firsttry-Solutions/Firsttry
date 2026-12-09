/**
 * App disclosure (R68, pain point P13): what the app asks for, reads, stores and never does, in plain words, shown inside the app so an administrator can evaluate it without reading the manifest.
 * The permission list is checked against manifest.yml by a test, so it cannot drift. Pure.
 */
import { SHARING_STATEMENT } from './sharing';
import type { ReviewDisplay, ReviewRow } from './display';

export const DISCLOSED_SCOPES: ReadonlyArray<{ readonly scope: string; readonly plain: string }> = Object.freeze([
  { scope: 'read:jira-user', plain: 'Read user and account data. The reviews count accounts by type and state; account names and email addresses are not stored by them.' },
  { scope: 'read:jira-work', plain: 'Read projects, permission schemes, project roles, fields, groups, issue types, filters and dashboards. Read only.' },
  { scope: 'storage:app', plain: "Keep results in the app's own storage inside Atlassian. Nothing is sent anywhere else." },
  { scope: 'report:personal-data', plain: 'Tell Atlassian which accounts the app holds a pseudonymous reference for, so that Atlassian can say when an account is closed and the app can erase it. Used only when an administrator has turned on identity recording and privacy reporting; otherwise it is never called.' },
]);
const row = (state: ReviewRow['state'], label: string, detail: string): ReviewRow => ({ state, label, detail });
export function disclosureDisplay(): ReviewDisplay {
  return { id: 'disclosure', title: 'What this app reads, stores and never does', statement: 'Read this before you collect anything. It is checked against the permission file of the app by an automated test.', sections: [
    { heading: 'Permissions the app asks for', rows: DISCLOSED_SCOPES.map((s) => row('OBSERVED', s.scope, s.plain)) },
    { heading: 'What the app never does', rows: [
      row('OBSERVED', 'It does not change Jira', 'There is no write permission. Plans are dry runs and say so.'),
      row('OBSERVED', 'It does not call outside services', 'The app has no outbound network access.'),
      row('OBSERVED', 'It does not decide for you', 'Leads and candidates are labelled as leads. Nothing is called unused or saved without data to show it.'),
    ] },
    { heading: 'What is stored', rows: [
      row('OBSERVED', 'Counts, ids and names of configuration items', 'For example projects, schemes, fields and groups, so results can be compared over time.'),
      row('OBSERVED', 'Saved results can be exported and deleted', 'Evidence and inventory files download to your computer and can be checked offline. The app can delete what it stored.'),
    ] },
    { heading: 'What it can not see', rows: [row('UNKNOWN', 'Anything Jira hides from the person or the app that reads', SHARING_STATEMENT)] },
  ] };
}
