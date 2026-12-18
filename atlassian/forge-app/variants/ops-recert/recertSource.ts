/**
 * VARIANT-ONLY (never imported from src/): the recertification DATA SOURCE of the recert journey (`RecertWiring.recert`), assembled from the EXISTING stored records and functions only:
 * decisions, second-person approvals and presence observations (infra/enterprise/opintelRecert.ts), the evaluator inputs (opintel/recertSource.ts `recertInputs`) and the committed deep run (`committedDeepRun`).
 * No new store, no Jira call, no new engine.
 *
 *  - load(): the evaluator's inputs from stored records, or null (the journey then answers RECERT_DATA_UNAVAILABLE, nothing assumed) when there is no observation or any stored record is invalid or truncated.
 *    Each entitlement carries an EXACT removal change ONLY when (a) the newest stored observation was taken from the SAME committed run whose grant analysis is read here, (b) that run names the permission scheme
 *    of the project and (c) the holder is one the governed removal can address by one grant (a named group, anyone, any logged-in user) for BROWSE_PROJECTS or ADMINISTER_PROJECTS. Anything else stays a review item
 *    (change null): a role member, an application role, an individual, a nested or role-derived group.
 *  - observe(key): the newest STORED observation as the journey's verification expects it. It never collects: a LATER COMPLETE observation exists only after a new committed run has been observed
 *    (ft_recertObserve_v1), and the journey compares its time with the execution time. An incomplete observation answers present null (unevaluated), never absent.
 */
import type { KvStore } from '../../src/domain/enterprise/kvPort';
import type { Entitlement } from '../../src/domain/enterprise/opintel/recertification';
import type { RecertSource } from '../../src/resolvers/enterprise/modules/opsRecert';
import { entitlementKeyOf, presenceIn, recertInputs } from '../../src/domain/enterprise/opintel/recertSource';
import { rowsOfProject, type AccessRow } from '../../src/domain/enterprise/access/accessIntelligence';
import type { ProjectAccess } from '../../src/domain/enterprise/grantAnalysis';
import { committedDeepRun, loadApprovals, loadDecisions, loadObservations, type RunSource } from '../../src/infra/enterprise/opintelRecert';

type Change = Readonly<Record<string, string>>;
const SCHEME_ID = /^[0-9]{1,10}$/;
/** The one exact permission-scheme grant a row stands for, or null. Never a role member, application role or person; a public holder is removal-only (as everywhere in the removal capability). */
export function exactRemovalChange(p: Pick<ProjectAccess, 'schemeId'>, r: Pick<AccessRow, 'permission' | 'holderKind' | 'holder'>): Change | null {
  if (r.permission !== 'ADMINISTER_PROJECTS' && r.permission !== 'BROWSE_PROJECTS') return null;
  if (typeof p.schemeId !== 'string' || !SCHEME_ID.test(p.schemeId)) return null;
  const base = { op: 'REMOVE_GRANT', schemeId: p.schemeId, permission: r.permission };
  if (r.holderKind === 'GROUP_DIRECT') return r.holder !== null && r.holder !== '' ? { ...base, holderType: 'group', holderParameter: r.holder } : null;
  if (r.holderKind === 'ANYONE') return { ...base, holderType: 'anyone', holderParameter: '-' };
  if (r.holderKind === 'ANY_LOGGED_IN') return { ...base, holderType: 'anyLoggedIn', holderParameter: '-' };
  return null;
}

/** Project keys of the run that use `schemeId`; null when the run names no project list (nothing can be said). Not a statement about who holds access. */
export function projectsOnScheme(projects: readonly ProjectAccess[] | undefined, schemeId: string): string[] | null {
  if (!Array.isArray(projects)) return null;
  return [...new Set(projects.filter((p) => p.schemeId === schemeId).map((p) => p.key))].sort();
}

export function createKvRecertSource(kv: KvStore, opts: { readonly runSource?: RunSource } = {}): RecertSource {
  const runSource = opts.runSource ?? committedDeepRun;
  return {
    async load() {
      const d = await loadDecisions(kv); const o = await loadObservations(kv);
      if (o.observations.length === 0 || d.invalid > 0 || o.invalid > 0 || d.truncated || o.truncated) return null;
      const ap = await loadApprovals(kv, d.decisions); const inp = recertInputs(d.decisions, o.observations, ap.approvals);
      const newest = o.observations[o.observations.length - 1]; const changes = new Map<string, Change>();
      const run = await runSource(kv); const projects = run.status === 'OK' && run.run.runId === newest.runId ? run.run.grants?.projects : undefined;
      if (Array.isArray(projects)) for (const p of projects as ProjectAccess[]) for (const r of rowsOfProject(p)) { const k = entitlementKeyOf(r); const c = k === null ? null : exactRemovalChange(p, r); if (k !== null && c !== null) changes.set(k, c); }
      // Blast radius: a scheme grant is shared by EVERY project on the scheme, but the review decided one project's entitlement. Executable only when the run was complete and names exactly one project on the scheme.
      const notExecutable: Record<string, string> = {};
      for (const [k, c] of changes) {
        const users = projectsOnScheme(run.status === 'OK' ? (run.run.grants?.projects as ProjectAccess[] | undefined) : undefined, c.schemeId);
        const reason = !newest.complete || users === null ? 'SCHEME_USE_UNKNOWN' : users.length === 1 ? null : `SCHEME_SHARED_BY_${users.length}_PROJECTS`;
        if (reason !== null) { changes.delete(k); notExecutable[k] = reason; }
      }
      const entitlements: Entitlement[] = inp.entitlements.map((e) => ({ ...e, change: changes.get(e.key) ?? null }));
      return { entitlements, events: inp.events, observations: inp.observations, notExecutable };
    },
    async observe(key) {
      const o = await loadObservations(kv); const n = o.observations[o.observations.length - 1];
      if (!n || o.invalid > 0 || o.truncated) return null;   // a truncated history may omit the newest observation: an older one is never offered as the newest (same fail-closed rule as load)
      return { present: presenceIn(n, key), complete: n.complete, observedAtUtc: n.observedAtUtc };
    },
  };
}
