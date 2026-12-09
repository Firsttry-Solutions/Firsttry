/**
 * Scope Rationale
 * Factual minimum rationale for each required scope
 */

export const SCOPE_RATIONALE: Record<string, string> = {
  "read:jira-user": "Required to identify users and their current permissions context.",
  "read:jira-work": "Required to enumerate issues, track review history, and detect drift.",
  "storage:app": "Required to persist governance state, snapshots, and review metadata.",
  "read:application-role:jira": "Application roles: seat and user counts per product (licence review). Counts only.",
  "read:audit-log:jira": "Jira audit records: who changed configuration, stored as pseudonymous attribution.",
  "read:avatar:jira": "Required together with other read scopes by the documented scope sets of the endpoints used; no avatar is read or stored.",
  "read:custom-field-contextual-configuration:jira": "Custom field contexts (global or scoped) for the configuration inventory.",
  "read:field-configuration:jira": "Required together with notification scheme reads by the documented scope set; field configuration names only.",
  "read:field:jira": "Fields and their contexts for the configuration inventory.",
  "read:group:jira": "Group names and member counts for group hygiene; members are never stored.",
  "read:issue-type-scheme:jira": "Issue type schemes for the configuration inventory.",
  "read:issue-type-screen-scheme:jira": "Screen scheme usage for the configuration inventory.",
  "read:issue-type:jira": "Required together with workflow scheme reads by the documented scope set.",
  "read:notification-scheme:jira": "Notification schemes: event counts only; recipients are not stored.",
  "read:project-category:jira": "Required together with other read scopes by the documented scope sets; not stored.",
  "read:project-role:jira": "Required together with notification scheme reads by the documented scope set.",
  "read:project:jira": "Projects that use schemes and workflows (impact).",
  "read:screen-scheme:jira": "Screen schemes for the configuration inventory.",
  "read:screen:jira": "Screens for the configuration inventory.",
  "read:user:jira": "Required together with group, audit and notification reads by the documented scope sets; account identifiers are pseudonymised or dropped, never stored in the clear.",
  "read:workflow-scheme:jira": "Workflow schemes for the configuration inventory.",
  "read:workflow:jira": "Workflows (names and counts) for the configuration inventory."
};
