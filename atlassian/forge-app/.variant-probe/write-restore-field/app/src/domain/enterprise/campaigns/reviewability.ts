/**
 * What CAN be reviewed, given the supported data model.
 *
 * Every item type is derived from evidence the collector already produces (accessGrants.ts per-project grants, AccessFinding, administrator-group
 * detection) and from nothing else. For each type this catalogue states what the evidence supports and what it does NOT. The product never claims
 * effective per-user access: the evidence is permission-scheme and project-role grants by holder, not a resolved list of people.
 */
import type { ReviewItemType } from './types';
import type { DatasetName } from '../evidenceRef';

export interface ReviewItemCatalogEntry {
  readonly type: ReviewItemType;
  readonly subject: string;
  readonly supports: readonly string[];
  readonly doesNotSupport: readonly string[];
  /** Datasets whose coverage the item depends on (informational; reviewability is decided on the whole BASELINE_FOR_DECISION sufficiency). */
  readonly dependsOn: readonly DatasetName[];
}

const GRANTS: readonly DatasetName[] = ['projects', 'projectSchemeMapping', 'permissionSchemes'];
const WITH_ROLES: readonly DatasetName[] = [...GRANTS, 'projectRoles'];

export const REVIEW_ITEM_CATALOG: Readonly<Record<ReviewItemType, ReviewItemCatalogEntry>> = Object.freeze({
  PROJECT_PUBLIC_BROWSE: {
    type: 'PROJECT_PUBLIC_BROWSE', subject: 'one project',
    supports: ['The permission scheme assigned to the project contains a Browse Projects grant with holder type "anyone".'],
    doesNotSupport: ['That anonymous users can in fact browse the project (the site-level anonymous-access setting is not read).', 'Who accessed anything.'],
    dependsOn: GRANTS,
  },
  PROJECT_ANY_LOGGED_IN_BROWSE: {
    type: 'PROJECT_ANY_LOGGED_IN_BROWSE', subject: 'one project',
    supports: ['The permission scheme contains a Browse Projects grant for an application role with no specific role key ("any logged in user").'],
    doesNotSupport: ['The number or identity of the users covered by that grant.', 'Customer and portal accounts.'],
    dependsOn: GRANTS,
  },
  PROJECT_GROUP_GRANT: {
    type: 'PROJECT_GROUP_GRANT', subject: 'one group holding Browse or Administer Projects on one project (directly or through a project role)',
    supports: ['The named group is a holder of the permission on the project, directly or as an actor of a holding project role.'],
    doesNotSupport: ['Who is a member of the group (membership is not expanded).', 'Nested groups.', 'Effective access of any individual user.'],
    dependsOn: WITH_ROLES,
  },
  PROJECT_ROLE_GRANT: {
    type: 'PROJECT_ROLE_GRANT', subject: 'one project role holding Browse or Administer Projects on one project',
    supports: ['The named project role holds the permission in the project\'s permission scheme; the groups acting in that role are listed by name.'],
    doesNotSupport: ['The individual users in the role (only an aggregate count of user actors on the permission is recorded, not who).', 'Role membership changes after collection.'],
    dependsOn: WITH_ROLES,
  },
  PROJECT_DIRECT_USER_GRANTS: {
    type: 'PROJECT_DIRECT_USER_GRANTS', subject: 'one project',
    supports: ['The number of permission-scheme grants made directly to individual users for Browse and Administer Projects.'],
    doesNotSupport: ['Which users hold the grants (individuals are counted, never stored), so a reviewer cannot confirm any single person from this evidence.'],
    dependsOn: GRANTS,
  },
  SITE_ADMIN_GROUPS: {
    type: 'SITE_ADMIN_GROUPS', subject: 'the site (not a project)',
    supports: ['Members counted in groups whose names match the administrator-group name rule (jira-administrators, site-admins, jira-admins-*), and those group names.'],
    doesNotSupport: ['Administrators in differently named groups.', 'Which people are administrators (count and group names only).', 'Global permissions other than through those group names.'],
    dependsOn: ['accounts'],
  },
  FINDING_ON_PROJECT: {
    type: 'FINDING_ON_PROJECT', subject: 'one finding (type) on one project, identified by finding id and Jira project ID',
    supports: ['The rule-based finding was derived from the grants read for that project in the bound evidence.'],
    doesNotSupport: ['That the finding is still present now (only a later comparable collection can show that: Lane 3B verification).', 'Risk of projects the app could not read.'],
    dependsOn: WITH_ROLES,
  },
});

/** Semantics that NO review item may assert, whatever the scope. Shown wherever campaign evidence is shown. */
export const UNSUPPORTED_REVIEW_SEMANTICS: readonly string[] = Object.freeze([
  'Effective per-user access (who can actually reach what).',
  'Group membership expansion and nested groups.',
  'Dynamic holders (assignee, reporter, project lead, custom-field holders) resolved to people.',
  'Issue-level security levels, customer-portal access and organisation-level sharing.',
  'Last-active or inactive-user information.',
  'Projects the FirstTry app could not read, archived projects and deleted projects.',
  'Team-managed project permissions are indicative only (not documented by Atlassian).',
  'Anything about a time after the bound evidence was collected.',
]);
