/**
 * Scope Allowlist
 * Must exactly match the current manifest scope SET (order-independent comparison)
 */

export const SCOPE_ALLOWLIST: string[] = [
  "read:jira-user",
  "read:jira-work",
  "storage:app",
  "report:personal-data"   // R76 PRIV4 CANDIDATE only: the User privacy API (privacy.reportPersonalData); default OFF behind ENTERPRISE_PRIVACY_REPORTING
];
