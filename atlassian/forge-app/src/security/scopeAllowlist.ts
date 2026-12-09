/**
 * Scope Allowlist
 * Must exactly match the current manifest scope SET (order-independent comparison)
 */

export const SCOPE_ALLOWLIST: string[] = [
  "read:jira-user",
  "read:jira-work",
  "storage:app",
  "read:application-role:jira",
  "read:audit-log:jira",
  "read:avatar:jira",
  "read:custom-field-contextual-configuration:jira",
  "read:field-configuration:jira",
  "read:field:jira",
  "read:group:jira",
  "read:issue-type-scheme:jira",
  "read:issue-type-screen-scheme:jira",
  "read:issue-type:jira",
  "read:notification-scheme:jira",
  "read:project-category:jira",
  "read:project-role:jira",
  "read:project:jira",
  "read:screen-scheme:jira",
  "read:screen:jira",
  "read:user:jira",
  "read:workflow-scheme:jira",
  "read:workflow:jira"
];
