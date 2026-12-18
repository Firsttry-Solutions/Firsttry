/**
 * Read-only SOURCE ADAPTER for the three C9 restore datasets (R77): `fields`, `permissionSchemes`, `projectRoleActors`. It implements the collector's `SnapshotSourcePort` and nothing else: no write, no egress of its own, no Forge
 * import (the HTTP transport is the injected `get(path)` of the existing extended read port, a FAKE in every test on this branch), no clock (time comes from the call), no flag of its own (the resolver gates on ENTERPRISE_SNAPSHOT_COLLECTOR).
 *   fields             REUSES the newest saved inventory snapshot (the existing inventory collector, scope read:jira-work that the shipped manifest holds): no second field reader. The snapshot is dated by that inventory's creation time.
 *   permissionSchemes  one GET /rest/api/3/permissionscheme?expand=permissions through the read port.
 *   projectRoleActors  GET /rest/api/3/project/search (paged), then GET /rest/api/3/project/{key}/role and GET /rest/api/3/project/{key}/role/{id} per project, all bounded (projects, roles, requests, time); anything cut is PARTIAL.
 * Coverage is HONEST: 401/403 is NOT_PERMITTED (FORBIDDEN), never an empty list; 429, 5xx, a transport error or a malformed body is UNKNOWN (or PARTIAL when some data was already read); a dataset is COMPLETE only when everything was read
 * and normalised. Whether the shipped manifest scopes allow the permission scheme and project role reads on a real site is UNVERIFIED here (no hosted proof): the adapter attempts the read and the response decides; a site that answers
 * 401/403 yields NOT_PERMITTED coverage and no snapshot object, which can never be restored from.
 * PERSON DATA: user holders and user role actors are counted and dropped by the pure normalisers (snapshotSourceNormalisers.ts); group membership is never read.
 */
import type { HttpResponseLike } from '../../domain/enterprise/collection/quotaGovernor';
import type { SnapshotSourcePort, SourceDataset, SourceObject } from '../../domain/enterprise/writes/snapshotCollector';
import { fieldsDatasetOf, normalisePermissionSchemesBody, normaliseRoleActorsBody, MAX_SOURCE_OBJECTS } from '../../domain/enterprise/writes/snapshotSourceNormalisers';
import type { PortOutcome } from '../../domain/enterprise/writes/writePort';
import type { KvStore } from '../../domain/enterprise/kvPort';
import { listIndex, readSnapshot } from './inventoryStore';
const ROLE_ACTOR_TYPES = { user: 'atlassian-user-role-actor', group: 'atlassian-group-role-actor' } as const;   // wire names of the source platform, kept in the adapter, not the domain

export interface SnapshotReadPort { get(path: string): Promise<HttpResponseLike> }
export const SNAPSHOT_SOURCE_PATHS = Object.freeze({
  permissionSchemes: '/rest/api/3/permissionscheme?expand=permissions',
  projectSearch: (startAt: number) => `/rest/api/3/project/search?startAt=${startAt}&maxResults=50`,
  projectRoles: (key: string) => `/rest/api/3/project/${key}/role`,
  projectRole: (key: string, roleId: string) => `/rest/api/3/project/${key}/role/${roleId}`,
} as const);
/** Path allow-list patterns of exactly these reads (GET only), merged into the extended read port's allow-list. */
export const SNAPSHOT_SOURCE_PATH_PATTERNS: readonly string[] = Object.freeze(['/rest/api/3/permissionscheme', '/rest/api/3/project/search', '/rest/api/3/project/[A-Z][A-Z0-9_]{1,9}/role', '/rest/api/3/project/[A-Z][A-Z0-9_]{1,9}/role/[0-9]{1,10}']);
export const SNAPSHOT_SOURCE_LIMITS = Object.freeze({ maxProjects: 100, maxProjectPages: 2, maxRolesPerProject: 30, maxRequests: 400 });
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,9}$/; const ROLE_URL_ID = /\/role\/([0-9]{1,10})$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const UNREADABLE = Symbol('UNREADABLE');
async function json(r: HttpResponseLike): Promise<unknown> { try { return await r.json(); } catch { return UNREADABLE; } }   // an unreadable body is a symbol, which no normaliser accepts: every caller maps it to UNKNOWN, never to data

export interface JiraSnapshotSourceDeps {
  /** The injected transport (the fake in tests; the extended read port, `asUser`, in production once wired). */
  readonly port: () => SnapshotReadPort;
  readonly kv: KvStore;
  readonly nowMs: () => number;
  /** Latest time this source may keep working (the per-invocation budget); beyond it the dataset is PARTIAL. */
  readonly deadlineMs?: number;
}
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
type Gate = { stop: PortOutcome<SourceDataset> } | null;
const gate = (r: HttpResponseLike): Gate => (r.ok ? null : r.status === 401 || r.status === 403 ? { stop: { status: 'FORBIDDEN' } } : { stop: { status: 'ERROR', transient: r.status === 429 || r.status >= 500 } });

export function createJiraSnapshotSource(d: JiraSnapshotSourceDeps): SnapshotSourcePort {
  const late = (): boolean => d.deadlineMs !== undefined && d.nowMs() > d.deadlineMs;

  async function fields(): Promise<PortOutcome<SourceDataset>> {
    let idx: Awaited<ReturnType<typeof listIndex>>; try { idx = await listIndex(d.kv); } catch { return { status: 'ERROR', transient: true }; }
    const e = idx.entries[idx.entries.length - 1]; if (!e) return { status: 'NOT_FOUND' };   // no inventory has been collected: nothing to adapt (coverage UNKNOWN), never an empty COMPLETE list
    let s: Awaited<ReturnType<typeof readSnapshot>>; try { s = await readSnapshot(d.kv, e); } catch { return { status: 'ERROR', transient: true }; }
    if (!s) return { status: 'ERROR', transient: false };
    return { status: 'OK', value: fieldsDatasetOf(s.fields, s.payload.fields.state, s.listsState, e.createdAtUtc) };
  }

  async function permissionSchemes(): Promise<PortOutcome<SourceDataset>> {
    const t = iso(d.nowMs()); const r = await d.port().get(SNAPSHOT_SOURCE_PATHS.permissionSchemes);
    const g = gate(r); if (g) return g.stop;
    const n = normalisePermissionSchemesBody(await json(r)); if (n === null) return { status: 'ERROR', transient: false };
    const over = n.objects.length > MAX_SOURCE_OBJECTS;
    return { status: 'OK', value: { objects: over ? n.objects.slice(0, MAX_SOURCE_OBJECTS) : n.objects, complete: n.unreadable === 0 && !over, collectedAtUtc: t, personExcluded: n.personExcluded } };
  }

  async function projectRoleActors(): Promise<PortOutcome<SourceDataset>> {
    const t = iso(d.nowMs()); const L = SNAPSHOT_SOURCE_LIMITS; let requests = 0; let partial = false; let personExcluded = 0;
    const keys: string[] = [];
    for (let page = 0; page < L.maxProjectPages && keys.length < L.maxProjects; page += 1) {
      if (late() || requests >= L.maxRequests) { partial = true; break; }
      requests += 1; const r = await d.port().get(SNAPSHOT_SOURCE_PATHS.projectSearch(page * 50)); const g = gate(r);
      if (g) { if (keys.length === 0) return g.stop; partial = true; break; }   // a later page failing keeps what was read, as PARTIAL
      const b = await json(r); if (!isObj(b) || !Array.isArray(b.values)) { if (keys.length === 0) return { status: 'ERROR', transient: false }; partial = true; break; }
      for (const p of b.values) { const k = isObj(p) ? p.key : undefined; if (typeof k === 'string' && PROJECT_KEY.test(k)) keys.push(k); else partial = true; }
      if (b.isLast === true) break;
      if (page === L.maxProjectPages - 1) partial = true;   // more pages exist than this bounded read takes
    }
    if (keys.length > L.maxProjects) { keys.length = L.maxProjects; partial = true; }
    if (keys.length === 0 && partial) return { status: 'ERROR', transient: true };
    const objects: SourceObject[] = []; let unreadable = 0; let anyRoleRead = false;
    outer: for (const key of keys) {
      if (late() || requests >= L.maxRequests) { partial = true; break; }
      requests += 1; const rr = await d.port().get(SNAPSHOT_SOURCE_PATHS.projectRoles(key)); const gg = gate(rr);
      if (gg) { if (gg.stop.status === 'FORBIDDEN' && !anyRoleRead) return gg.stop; partial = true; continue; }   // the first project already refused: the scope is missing, not one project
      const rb = await json(rr); if (!isObj(rb)) { unreadable += 1; continue; }
      anyRoleRead = true;
      const roleIds: string[] = []; for (const url of Object.values(rb)) { const m = typeof url === 'string' ? ROLE_URL_ID.exec(url) : null; if (m) roleIds.push(m[1]); else unreadable += 1; }
      if (roleIds.length > L.maxRolesPerProject) { roleIds.length = L.maxRolesPerProject; partial = true; }
      for (const roleId of roleIds) {
        if (late() || requests >= L.maxRequests) { partial = true; break outer; }
        requests += 1; const ar = await d.port().get(SNAPSHOT_SOURCE_PATHS.projectRole(key, roleId));
        if (!ar.ok) { unreadable += 1; continue; }
        const n = normaliseRoleActorsBody(key, roleId, await json(ar), ROLE_ACTOR_TYPES); if (n === null) { unreadable += 1; continue; }
        objects.push(...n.objects); unreadable += n.unreadable; personExcluded += n.personExcluded;
        if (objects.length > MAX_SOURCE_OBJECTS) { partial = true; break outer; }
      }
    }
    return { status: 'OK', value: { objects: objects.slice(0, MAX_SOURCE_OBJECTS), complete: !partial && unreadable === 0 && objects.length <= MAX_SOURCE_OBJECTS, collectedAtUtc: t, personExcluded } };
  }

  return {
    async readDataset(datasetId) {
      try {
        if (datasetId === 'fields') return await fields();
        if (datasetId === 'permissionSchemes') return await permissionSchemes();
        if (datasetId === 'projectRoleActors') return await projectRoleActors();
        return { status: 'NOT_FOUND' };
      } catch { return { status: 'ERROR', transient: true }; }   // a thrown transport error is UNKNOWN coverage, never data
    },
  };
}

/** Tries each source in order for the dataset: the first that knows it (anything but NOT_FOUND) answers. Lets the restore-dataset adapter and the saved extended results feed one collector without a second subsystem. */
export function composeSources(...sources: readonly SnapshotSourcePort[]): SnapshotSourcePort {
  return { async readDataset(id) { for (const s of sources) { const o = await s.readDataset(id); if (o.status !== 'NOT_FOUND') return o; } return { status: 'NOT_FOUND' }; } };
}
