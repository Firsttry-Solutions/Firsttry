/**
 * Dependency intelligence and health assessment (R68 objective 4000, XP04/XP05/XP08): PURE views over what the app has OBSERVED. No score and no rating: a prioritised work queue by fixed rules, every item
 * saying what it rests on (OBSERVED) and what is not known (UNKNOWN). Dependencies cover ONLY the tracked permissions (browse and administer) of the collected projects: workflows, screens, filters,
 * boards, notification schemes, automation and apps are not read, so "not listed here" never means "not used". Savings are never computed (licence and price data are not read).
 */
import { isSeverity } from '../severity';
import type { ProjectAccess } from '../grantAnalysis';
import { campaignPriorityItems, type CampaignPrioritySummary } from './healthPriority';

export const DEPENDENCY_STATEMENT = 'Dependencies cover only the browse and administer permissions of the collected projects, from the permission schemes and project roles that were read. Workflows, screens, filters, boards, notifications, automation and apps are not read: an object that is not listed here may still be in use.';
export const MAX_DEPENDENCY_ROWS = 100;
export const MAX_IMPACT_PROJECTS = 200;
export interface DependencyRow { readonly name: string; readonly projectCount: number; readonly sampleProjectKeys: readonly string[] }
export interface DependencyView { readonly schemes: readonly DependencyRow[]; readonly groups: readonly DependencyRow[]; readonly roles: readonly DependencyRow[]; readonly totals: { readonly schemes: number; readonly groups: number; readonly roles: number; readonly projects: number; readonly projectsNotEvaluated: number }; readonly truncated: boolean; readonly statement: string }
export type ImpactKind = 'SCHEME' | 'GROUP' | 'ROLE';
export const IMPACT_KINDS: readonly ImpactKind[] = Object.freeze(['SCHEME', 'GROUP', 'ROLE']);

function index(projects: readonly ProjectAccess[]): { schemes: Map<string, Set<string>>; groups: Map<string, Set<string>>; roles: Map<string, Set<string>> } {
  const schemes = new Map<string, Set<string>>(), groups = new Map<string, Set<string>>(), roles = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, k: string, p: string) => { if (!m.has(k)) m.set(k, new Set()); m.get(k)!.add(p); };
  for (const p of projects) {
    add(schemes, p.schemeName, p.key);
    for (const perm of [p.browse, p.administer]) { for (const g of perm.groups) add(groups, g.name, p.key); for (const r of perm.roles) add(roles, r, p.key); }
  }
  return { schemes, groups, roles };
}
const rows = (m: Map<string, Set<string>>): DependencyRow[] => [...m.entries()].map(([name, s]) => ({ name, projectCount: s.size, sampleProjectKeys: [...s].sort().slice(0, 5) })).sort((a, b) => b.projectCount - a.projectCount || (a.name < b.name ? -1 : 1));

export function dependencyView(projects: readonly ProjectAccess[], projectsNotEvaluated = 0): DependencyView {
  const ix = index(projects); const s = rows(ix.schemes), g = rows(ix.groups), r = rows(ix.roles);
  return { schemes: s.slice(0, MAX_DEPENDENCY_ROWS), groups: g.slice(0, MAX_DEPENDENCY_ROWS), roles: r.slice(0, MAX_DEPENDENCY_ROWS), totals: { schemes: s.length, groups: g.length, roles: r.length, projects: projects.length, projectsNotEvaluated }, truncated: s.length > MAX_DEPENDENCY_ROWS || g.length > MAX_DEPENDENCY_ROWS || r.length > MAX_DEPENDENCY_ROWS, statement: DEPENDENCY_STATEMENT };
}
export function impactOf(projects: readonly ProjectAccess[], kind: ImpactKind, name: string, projectsNotEvaluated = 0): { found: boolean; projectCount: number; projectKeys: readonly string[]; truncated: boolean; statement: string; projectsNotEvaluated: number } {
  const ix = index(projects); const m = kind === 'SCHEME' ? ix.schemes : kind === 'GROUP' ? ix.groups : ix.roles;
  const s = m.get(name); const keys = s ? [...s].sort() : [];
  return { found: !!s, projectCount: keys.length, projectKeys: keys.slice(0, MAX_IMPACT_PROJECTS), truncated: keys.length > MAX_IMPACT_PROJECTS, statement: DEPENDENCY_STATEMENT, projectsNotEvaluated };
}

export type Priority = 'P1' | 'P2' | 'P3';
export interface HealthItem { readonly priority: Priority; readonly category: 'EVIDENCE' | 'ACCESS' | 'CONFIGURATION' | 'ACCOUNTS' | 'INVENTORY'; readonly basis: 'OBSERVED' | 'UNKNOWN'; readonly title: string; readonly why: string; readonly nextStep: string }
export interface HealthInput {
  readonly nowMs: number; readonly run: { readonly collectedAtMs: number; readonly datasetStates: Readonly<Record<string, string>> } | null;
  readonly findingsBySeverity: Readonly<Record<string, number>> | null; readonly projectsNotEvaluated: number;
  readonly sharedSchemes: ReadonlyArray<{ name: string; projectCount: number }>;
  readonly accounts: { total: number; inactive: number; state?: 'COMPLETE' | 'PARTIAL' | 'UNKNOWN' } | null;
  readonly inventory: { duplicates: number; noScreen: number; fieldsState: string; seq: number; groupsNotInGrants?: number | null; duplicateIssueTypes?: number } | null;
  /** R77 B5: summary of the current campaign's sealed priority index (absent = not read). */
  readonly campaign?: CampaignPrioritySummary | null;
}
export const HEALTH_STATEMENT = 'A prioritised work queue from observed data, by fixed rules. It is not a score, a rating or a compliance result. Items marked UNKNOWN say what could not be established. Estimated savings are not computed: licence and price data are not read.';
export const STALE_DAYS = 7;
export const SHARED_SCHEME_MIN_PROJECTS = 10;
const DAY = 86_400_000;

/** Fixed rule order: evidence gaps first (they limit every other statement), then access findings by severity, then configuration, accounts, inventory. */
export function healthQueue(i: HealthInput): HealthItem[] {
  const q: HealthItem[] = [];
  if (i.run === null) q.push({ priority: 'P1', category: 'EVIDENCE', basis: 'UNKNOWN', title: 'No committed collection with permission data', why: 'Without it no access, dependency or hygiene statement can be made.', nextStep: 'Run a full collection from the collection panel.' });
  else {
    for (const [d, st] of Object.entries(i.run.datasetStates).sort()) if (st !== 'COMPLETE') q.push({ priority: 'P1', category: 'EVIDENCE', basis: 'OBSERVED', title: `Evidence incomplete: ${d} is ${st}`, why: 'Findings below rest on incomplete data; absence of a finding is not absence of risk.', nextStep: 'Review the coverage reason in the collection status and collect again.' });
    if (i.projectsNotEvaluated > 0) q.push({ priority: 'P1', category: 'EVIDENCE', basis: 'OBSERVED', title: `${i.projectsNotEvaluated} project(s) could not be evaluated`, why: 'Their permissions were not read.', nextStep: 'Open the effective access review for the reasons.' });
    const age = Math.floor((i.nowMs - i.run.collectedAtMs) / DAY);
    if (age > STALE_DAYS) q.push({ priority: 'P2', category: 'EVIDENCE', basis: 'OBSERVED', title: `Evidence is ${age} days old`, why: `Older than ${STALE_DAYS} days.`, nextStep: 'Collect again before relying on these views.' });
  }
  const f = i.findingsBySeverity ?? {};
  const sev: Array<[string, Priority]> = [['CRITICAL', 'P1'], ['HIGH', 'P1'], ['MEDIUM', 'P2'], ['LOW', 'P3']];
  for (const [s, p] of sev) if ((f[s] ?? 0) > 0) q.push({ priority: p, category: 'ACCESS', basis: 'OBSERVED', title: `${f[s]} ${s.toLowerCase()}-severity access finding(s)`, why: 'Observed in permission schemes and project roles of the collected projects.', nextStep: 'Open the effective access review; review each finding with its owner.' });
  // R76c: a finding with an UNKNOWN severity is never dropped or read as INFO: it is a data-quality item at the conservative (MEDIUM) priority.
  const unrecognised = Object.entries(f).filter(([s, n]) => !isSeverity(s) && typeof n === 'number' && n > 0).reduce((a, [, n]) => a + n, 0);
  if (unrecognised > 0) q.push({ priority: 'P2', category: 'ACCESS', basis: 'OBSERVED', title: `${unrecognised} access finding(s) with an unrecognised severity`, why: 'The severity value is not one of CRITICAL, HIGH, MEDIUM, LOW, INFO, so it cannot be ranked; it is shown at medium priority and is never treated as informational.', nextStep: 'Collect again; if it persists, report the finding id to support.' });
  q.push(...campaignPriorityItems(i.campaign));
  for (const s of i.sharedSchemes.filter((x) => x.projectCount >= SHARED_SCHEME_MIN_PROJECTS).slice(0, 5)) q.push({ priority: 'P3', category: 'CONFIGURATION', basis: 'OBSERVED', title: `Scheme "${s.name}" is shared by ${s.projectCount} projects`, why: 'A change to this scheme affects all of them.', nextStep: 'Check the impact view before changing it.' });
  if (i.accounts) {
    if (i.accounts.inactive > 0) q.push({ priority: 'P3', category: 'ACCOUNTS', basis: 'OBSERVED', title: `${i.accounts.inactive} of ${i.accounts.total} accounts are inactive (account state)${i.accounts.state && i.accounts.state !== 'COMPLETE' ? ', partial list' : ''}`, why: `Candidates for a licence review. Last activity is not read, and savings are UNKNOWN.${i.accounts.state && i.accounts.state !== 'COMPLETE' ? ' The account list is not complete, so the real numbers may be higher.' : ''}`, nextStep: 'Check these accounts in Jira user management before any action.' });
  } else q.push({ priority: 'P3', category: 'ACCOUNTS', basis: 'UNKNOWN', title: 'Account state not available', why: 'No committed collection with accounts.', nextStep: 'Run a collection.' });
  if (i.inventory === null) q.push({ priority: 'P3', category: 'INVENTORY', basis: 'UNKNOWN', title: 'No field inventory snapshot yet', why: 'Duplicate and no-screen field candidates cannot be listed.', nextStep: 'Take a field inventory snapshot.' });
  else {
    if (i.inventory.fieldsState !== 'COMPLETE') q.push({ priority: 'P2', category: 'INVENTORY', basis: 'OBSERVED', title: `Field inventory version ${i.inventory.seq} is ${i.inventory.fieldsState}`, why: 'Candidates below may be missing fields.', nextStep: 'Take a new snapshot; see the stated reason.' });
    if (i.inventory.duplicates > 0) q.push({ priority: 'P3', category: 'INVENTORY', basis: 'OBSERVED', title: `${i.inventory.duplicates} group(s) of custom fields share name and type`, why: 'Possible duplicates; redundancy is not established.', nextStep: 'Compare their use before any consolidation.' });
    if (i.inventory.noScreen > 0) q.push({ priority: 'P3', category: 'INVENTORY', basis: 'OBSERVED', title: `${i.inventory.noScreen} custom field(s) observed on no screen`, why: 'Use in automation, filters, apps and issues is UNKNOWN.', nextStep: 'Check usage before any clean-up.' });
  }
  if (i.inventory && typeof i.inventory.groupsNotInGrants === 'number' && i.inventory.groupsNotInGrants > 0) q.push({ priority: 'P3', category: 'INVENTORY', basis: 'OBSERVED', title: `${i.inventory.groupsNotInGrants} group(s) not seen in permission grants`, why: 'Membership and use in workflows, filters or notifications are not read, so this is a lead only.', nextStep: 'Check membership and use in Jira user management before any clean-up.' });
  if (i.inventory && (i.inventory.duplicateIssueTypes ?? 0) > 0) q.push({ priority: 'P3', category: 'INVENTORY', basis: 'OBSERVED', title: `${i.inventory.duplicateIssueTypes} issue type name(s) used more than once`, why: 'May be project-scoped types and intended.', nextStep: 'Review them in Jira issue types.' });
  const order = { P1: 0, P2: 1, P3: 2 } as const;
  return q.map((x, k) => ({ x, k })).sort((a, b) => order[a.x.priority] - order[b.x.priority] || a.k - b.k).map((e) => e.x);
}

/** CR-04 "where is this group used": the surfaces FirstTry reads (permission scheme grants of browse and administer) and, by name, the surfaces it does NOT read. Read-only; "not listed" never means "not used". */
export const GROUP_USAGE_NOT_SCANNED: ReadonlyArray<{ readonly surface: string; readonly why: string }> = Object.freeze([
  { surface: 'Project role actors (group membership of roles)', why: 'Role names granted by schemes are read; the actors inside each role are not.' },
  { surface: 'Permissions other than browse and administer', why: 'Only the two tracked permissions are evaluated.' },
  { surface: 'Filters and dashboards shared with the group', why: 'The sharing inventory keeps the kind of sharing (group, project, role), not which group.' },
  { surface: 'Issue security schemes', why: 'Not read: needs a scope the app does not request.' },
  { surface: 'Notification schemes', why: 'Not read.' }, { surface: 'Workflow conditions and validators', why: 'Not read: needs a scope the app does not request.' },
  { surface: 'Automation rules', why: 'Not read.' }, { surface: 'Boards and apps', why: 'Not read.' },
]);
export const MAX_GROUP_USAGE_ITEMS = 100;
export interface GroupUsageItem { readonly permission: 'BROWSE' | 'ADMINISTER'; readonly projectKey: string; readonly schemeName: string; readonly via: string }
export function groupUsage(projects: readonly ProjectAccess[], name: string, projectsNotEvaluated: number) {
  const items: GroupUsageItem[] = [];
  for (const p of projects) for (const [perm, a] of [['BROWSE', p.browse], ['ADMINISTER', p.administer]] as const) for (const g of a.groups) if (g.name === name) items.push({ permission: perm, projectKey: p.key, schemeName: p.schemeName, via: g.via });
  items.sort((x, y) => (x.projectKey < y.projectKey ? -1 : x.projectKey > y.projectKey ? 1 : x.permission < y.permission ? -1 : x.permission > y.permission ? 1 : x.via < y.via ? -1 : x.via > y.via ? 1 : 0));
  const schemes = [...new Set(items.map((i) => i.schemeName))].sort();
  return {
    surfaces: [{ surface: 'Permission scheme grants (browse, administer)', state: projectsNotEvaluated > 0 ? 'INCOMPLETE' as const : 'OBSERVED' as const, count: items.length, projectCount: new Set(items.map((i) => i.projectKey)).size, schemeCount: schemes.length, schemes: schemes.slice(0, MAX_GROUP_USAGE_ITEMS), items: items.slice(0, MAX_GROUP_USAGE_ITEMS), truncated: items.length > MAX_GROUP_USAGE_ITEMS, projectsNotEvaluated }],
    notScanned: GROUP_USAGE_NOT_SCANNED, coverage: { surfacesScanned: 1, surfacesKnown: 1 + GROUP_USAGE_NOT_SCANNED.length },
    statement: 'Read-only. Only the surfaces listed as scanned were read; a group that is not listed may still be used on a surface that is not scanned. Check Jira before renaming or deleting a group.',
  };
}
