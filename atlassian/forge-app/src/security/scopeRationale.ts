/**
 * Scope Rationale
 * Factual minimum rationale for each required scope
 */

export const SCOPE_RATIONALE: Record<string, string> = {
  "read:jira-user": "Required to identify users and their current permissions context.",
  "read:jira-work": "Required to enumerate issues, track review history, and detect drift.",
  "storage:app": "Required to persist governance state, snapshots, and review metadata.",
  "report:personal-data": "Required by the Atlassian User privacy API to tell the platform which accounts the app holds a pseudonymous reference for, so that closed accounts can be erased. Used only when an administrator has turned identity persistence and privacy reporting on."
};
