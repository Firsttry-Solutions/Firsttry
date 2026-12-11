/**
 * Tenant size classes (owner R64 section 7; volumes from r64_capacity_economics_model.md sections 2.1 and 3.3).
 *
 * Deviations from the spec table, all deliberate and stated here so they are not mistaken for the spec:
 *  - `schemes` counts BASE permission schemes; the three planted variants (public / any-logged-in / direct-user) are added on top when the corresponding
 *    planted count is above zero, so a class with 3 schemes has 6 in Jira. (The spec's 3 schemes for `small` cannot carry both a private scheme and the
 *    three planted variants.)
 *  - The spec lists atlassian/customer/app (41/4/1 for 50) and inactive (3) separately and the figures do not sum to the account count. Here: customer
 *    and app counts are exact, every other account is `atlassian`, and the inactive accounts are taken from the atlassian accounts.
 */
export type SizeClassName = 'small' | 'medium' | 'large' | 'xl';

export interface TenantSpec {
  name: string;
  users: number;
  projects: number;
  groups: number;
  /** Base permission schemes (see the deviation note above). */
  schemes: number;
  /** Role detail calls per project (R): distinct project roles a scheme grants Browse or Administer through. Fractional values are distributed over schemes. */
  roleCallsPerProject: number;
  groupsPerUser: number;
  /** Target group rows per project in the evidence (direct group + group actors of the roles the scheme grants through). */
  groupRowsPerProject: number;
  customerAccounts: number;
  appAccounts: number;
  inactiveAccounts: number;
  globalAdmins: number;
  teamManaged: number;
  hiddenFromApp: number;
  /** `combined` (optional, default 0): projects whose scheme carries all three open grants, so one project yields three finding keys (a project can be in several findings at once). */
  planted: { publicProjects: number; anyLoggedIn: number; directUser: number; combined?: number };
  /** Share of user-search pages that come back shorter than requested without being the last page (the source comment says Jira does this). */
  shortPageRate: number;
}

export const SIZE_CLASSES: Readonly<Record<SizeClassName, TenantSpec>> = {
  small: { name: 'small', users: 50, projects: 30, groups: 15, schemes: 3, roleCallsPerProject: 3, groupsPerUser: 3, groupRowsPerProject: 3, customerAccounts: 4, appAccounts: 1, inactiveAccounts: 3, globalAdmins: 1, teamManaged: 4, hiddenFromApp: 1, planted: { publicProjects: 1, anyLoggedIn: 3, directUser: 2 }, shortPageRate: 0.05 },
  medium: { name: 'medium', users: 1_000, projects: 300, groups: 60, schemes: 10, roleCallsPerProject: 4, groupsPerUser: 5, groupRowsPerProject: 3.5, customerAccounts: 80, appAccounts: 20, inactiveAccounts: 70, globalAdmins: 30, teamManaged: 45, hiddenFromApp: 6, planted: { publicProjects: 3, anyLoggedIn: 30, directUser: 24 }, shortPageRate: 0.05 },
  large: { name: 'large', users: 10_000, projects: 3_000, groups: 400, schemes: 60, roleCallsPerProject: 5, groupsPerUser: 6, groupRowsPerProject: 4, customerAccounts: 800, appAccounts: 200, inactiveAccounts: 700, globalAdmins: 300, teamManaged: 450, hiddenFromApp: 60, planted: { publicProjects: 30, anyLoggedIn: 300, directUser: 240 }, shortPageRate: 0.05 },
  xl: { name: 'xl', users: 50_000, projects: 10_000, groups: 1_500, schemes: 200, roleCallsPerProject: 6, groupsPerUser: 6, groupRowsPerProject: 4, customerAccounts: 4_000, appAccounts: 1_000, inactiveAccounts: 3_500, globalAdmins: 1_500, teamManaged: 1_500, hiddenFromApp: 200, planted: { publicProjects: 100, anyLoggedIn: 1_000, directUser: 800 }, shortPageRate: 0.05 },
};

/**
 * The measured hosted staging site (r53 evidence pack, 2026-12-05): 216 accounts, 25 projects, 368 Jira calls, R = 3.76 (94 role-detail calls over 25
 * projects), 3.04 group rows per project. Reference check: the generator plus the unmodified production collector must reproduce 368 calls.
 */
export const STAGING_REFERENCE_SPEC: Readonly<TenantSpec> = {
  name: 'staging-reference', users: 216, projects: 25, groups: 30, schemes: 25, roleCallsPerProject: 3.76, groupsPerUser: 2, groupRowsPerProject: 3.04,
  customerAccounts: 12, appAccounts: 124, inactiveAccounts: 132, globalAdmins: 20, teamManaged: 5, hiddenFromApp: 0, planted: { publicProjects: 0, anyLoggedIn: 14, directUser: 2 }, shortPageRate: 0,
};

/** A custom tenant derived from a class: any field can be overridden (project sweeps, user-page-limit sweeps). Counts that must not exceed the totals are clamped. */
export function customSpec(base: SizeClassName | TenantSpec, overrides: Partial<TenantSpec> & { name: string }): TenantSpec {
  const b = typeof base === 'string' ? SIZE_CLASSES[base] : base;
  const s: TenantSpec = { ...b, ...overrides, planted: { ...b.planted, ...(overrides.planted ?? {}) } };
  const cap = (n: number, max: number) => Math.max(0, Math.min(n, max));
  s.customerAccounts = cap(s.customerAccounts, s.users);
  s.appAccounts = cap(s.appAccounts, s.users - s.customerAccounts);
  s.inactiveAccounts = cap(s.inactiveAccounts, s.users - s.customerAccounts - s.appAccounts);
  s.globalAdmins = cap(s.globalAdmins, s.users);
  s.hiddenFromApp = cap(s.hiddenFromApp, s.projects);
  s.teamManaged = cap(s.teamManaged, s.projects);
  const visible = s.projects - s.hiddenFromApp;
  const want = { ...b.planted, ...(overrides.planted ?? {}) };
  const combined = cap(want.combined ?? 0, visible);
  const publicProjects = cap(want.publicProjects, visible - combined);
  const anyLoggedIn = cap(want.anyLoggedIn, visible - combined - publicProjects);
  const directUser = cap(want.directUser, visible - combined - publicProjects - anyLoggedIn);
  s.planted = { publicProjects, anyLoggedIn, directUser, combined };
  return s;
}
