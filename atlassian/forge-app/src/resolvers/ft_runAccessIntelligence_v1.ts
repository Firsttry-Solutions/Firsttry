/**
 * Phase 1 Access Intelligence Engine - Main Resolver
 * 
 * Purpose: Run access intelligence scan and persist GOVERNANCE snapshot
 * 
 * Invoked from: UI button "Run Access Review (Phase 1)"
 * 
 * Behavior:
 * - Log [FT_ACCESS_SCAN_START]
 * - Call Phase 1 engine to scan Jira access surface
 * - Compute risk model using toxic rules
 * - Persist snapshot with exportEligible=true
 * - Log completion markers for each stage
 * 
 * NON-NEGOTIABLES:
 * - Read-only: No Jira mutation APIs
 * - Fail-closed: Any API error aborts scan, no partial exports
 * - Deterministic: Same data = same snapshot hash
 */

import api from '@forge/api';
import { acquireLock, releaseLock } from '../infra/kvlock';
import { deletionInProgress, revokeDeletionConfirmation } from './ft_deleteSnapshots_v1';
import { commitWithRetention, readLive, liveHistory, purgeExpiredSnapshots } from '../infra/retention';
import { kvs } from '@forge/kvs';
// @ts-ignore route() is exported from @forge/api but TS definitions may lag
const { route } = require('@forge/api') as typeof import('@forge/api');
import { appendToChain } from '../governance/hashChain';
import { SNAPSHOT_SCHEMA_VERSION, RULESET_VERSION } from '../governance/snapshotSchema';
import { fetchAccessGrants } from './accessGrants';
import { isJiraAdmin } from '../security/requireJiraAdmin';
import { findingKeyIndex } from './findingLifecycle';
import { boundHistoryIndex, firstOversize, KVS_VALUE_LIMIT_BYTES } from '../infra/valueLimits';
import { buildCoverage, evaluateAccountCoverage, evaluateProjectCoverage, projectIdentity, projectIdOf, projectPageVerdict, retryAfterSeconds, httpFailureCode, type AdminListing, type Listing } from './coverage';
import * as crypto from 'crypto';
import { failClosed } from '../shared/failClosed';
import { canonicalizeToJSON } from '../canonicalize';
import { BACKEND_GIT_SHA_SHORT, BACKEND_APP_VERSION } from '../build/buildIdentityBackend.gen';

/**
 * Validate that a value is a full 64-character lowercase hex SHA-256.
 * FAIL-CLOSED: throws on any violation.
 */
function assertHex64(name: string, v: unknown): string {
  if (typeof v !== 'string') {
    throw new Error(`FT_CANONICAL_HASH_INVALID:${name} must be a string, got ${typeof v}`);
  }
  if (v.length !== 64) {
    throw new Error(`FT_CANONICAL_HASH_INVALID:${name} must be 64 chars, got ${v.length}`);
  }
  if (!/^[0-9a-f]{64}$/.test(v)) {
    throw new Error(`FT_CANONICAL_HASH_INVALID:${name} must be lowercase hex [0-9a-f]{64}`);
  }
  return v;
}

/**
 * Main entry point invoked by gadget UI
 * 
 * Response:
 * {
 *   ok: boolean,
 *   status: "SUCCESS" | "FAILED",
 *   reason?: string (if FAILED),
 *   snapshotId?: string,
 *   canonicalHash?: string,
 *   riskTier?: string,
 *   counts?: { totalUsers, activeUsers, externalUsers, globalAdmins, projectAdmins }
 * }
 */
const GRANTS_DEADLINE_MS = 18_000;   // permission analysis stops starting new batches 18 s after the scan began (Forge UI limit is 25 s)

export const handler = async (request: any): Promise<any> => {
  const collectStats = { usersPages: 0, projectsPages: 0, adminProjectsPages: 0, groupLookups: 0, jiraCalls: 0, startedMs: Date.now(), adminGroups: new Set<string>() };
  console.log('[FT_PROOF_PHASE1_HANDLER_ENTRY] ft_runAccessIntelligence_v1 handler entered');
  const startTimestamp = new Date().toISOString();
  const correlationId = request?.correlationId || request?.correlation_id || 'unknown';
  
  console.log(JSON.stringify({
    marker: '[FT_ACCESS_SCAN_START]',
    correlationId,
    timestamp: startTimestamp,
  }));

  // Duplicate/concurrent scan guard. The lock is shared with administrator deletion and is acquired with an atomic KVS create-if-absent
  // (see infra/kvlock.ts). A scan that cannot establish the lock is refused rather than run unprotected, and collection is refused while a
  // stored-evidence deletion is open so deleted evidence cannot be re-created halfway through a deletion.
  const lock = await acquireLock('collect');
  if (lock.acquired === false) {
    return lock.reason === 'HELD'
      ? { ok: false, status: 'FAILED', reasonCode: 'SCAN_IN_PROGRESS', reason: 'An evidence collection or deletion is already running. Wait a minute and reload.' }
      : { ok: false, status: 'FAILED', reasonCode: 'SCAN_LOCK_UNAVAILABLE', reason: 'The collection could not be protected against a concurrent operation. Try again shortly.' };
  }
  const lockOwner = lock.owner;
  if (await deletionInProgress()) {
    try { await revokeDeletionConfirmation(); } catch { /* the dataset changed under the lock; the fingerprint check still refuses a stale confirmation */ }
    await releaseLock(lockOwner);
    return { ok: false, status: 'FAILED', reasonCode: 'DELETION_IN_PROGRESS', reason: 'A stored-evidence deletion is in progress. Finish it before collecting new evidence.' };
  }

  try {
    // STEP 1: Fetch all users with pagination (read-only)
    console.log('[FT_ACCESS_FETCH_USERS] Starting user enumeration');
    const { users, anomaly: usersAnomaly } = await fetchAllUsersReadOnly(collectStats);
    if (!users || users.length === 0) {
      const failureMsg = 'User fetch returned empty or null result';
      console.error(`[FT_ACCESS_SCAN_ERROR] ${failureMsg}`);
      return {
        ok: false,
        status: 'FAILED',
        reason: failureMsg,
      };
    }
    console.log(`[FT_ACCESS_FETCH_USERS] Fetched ${users.length} users`);

    // STEP 2: Fetch all projects with pagination (read-only)
    console.log('[FT_ACCESS_FETCH_PROJECTS] Starting project enumeration');
    const appListing = await fetchProjectListing('app', collectStats, 'projectsPages', 'throw');
    const projects = appListing.items;
    if (!projects) {
      // Null/undefined is an error - but empty array is OK
      const failureMsg = 'Project fetch returned null (API error)';
      console.error(`[FT_ACCESS_SCAN_ERROR] ${failureMsg}`);
      return {
        ok: false,
        status: 'FAILED',
        reason: failureMsg,
        reasonCode: 'JIRA_PROJECTS_API_ERROR',
      };
    }
    console.log(`[FT_ACCESS_FETCH_PROJECTS] Fetched ${projects.length} projects`);

    // SPECIAL CASE: Handle 0 projects as valid (tenant may have no projects yet)
    if (projects.length === 0) {
      console.log('[FT_ACCESS_FETCH_PROJECTS] Project count is 0 (empty tenant) - this is OK, continuing scan');
    }

    // STEP 2B: administrator-identity listing of the same endpoint, to establish what the app identity could NOT see. The app user is listed only the
    // projects Jira lets it browse (no error, no count of the omitted ones), so the inventory above is not evidence of completeness by itself. The
    // invoking user is re-confirmed to hold Administer Jira (defence in depth: the action is already administrator-gated) before the listing is taken.
    // A failure here never fails the scan: it is recorded as coverage FAILED/UNKNOWN for projects.
    let adminListing: AdminListing = { attempted: false, listing: null };
    collectStats.jiraCalls++;
    if (await isJiraAdmin()) {
      adminListing = { attempted: true, listing: await fetchProjectListing('user', collectStats, 'adminProjectsPages', 'report') };
      console.log(`[FT_ACCESS_FETCH_PROJECTS_ADMIN] listed=${adminListing.listing?.items.length ?? 0} anomaly=${adminListing.listing?.anomaly ?? 'none'} failure=${adminListing.listing?.failure?.code ?? 'none'}`);
    }
    const projectsCoverage = evaluateProjectCoverage(appListing, adminListing);

    // STEP 3: Detect global admins (read-only)
    console.log('[FT_ACCESS_DETECT_ADMIN_GROUP] Checking for global admins');
    const globalAdmins = await detectGlobalAdminsReadOnly(users, collectStats);
    console.log(`[FT_ACCESS_DETECT_ADMIN_GROUP] Found ${globalAdmins.length} global admins`);

    // STEP 4: Detect external users (read-only)
    console.log('[FT_ACCESS_DETECT_EXTERNAL] Detecting external account instances');
    const externalUsers = detectExternalUsers(users);
    console.log(`[FT_ACCESS_DETECT_EXTERNAL] Detected ${externalUsers.length} external users`);

    // STEP 5: Detect public projects (read-only)
    console.log('[FT_ACCESS_DETECT_PUBLIC_PROJECTS] Scanning project visibility');
    // Access grants (permission schemes, roles, groups) as the invoking administrator; NOT_EVALUATED (with the reason) when not readable.
    const accessGrants = await fetchAccessGrants(projects.map((p: any) => ({ key: p.key, name: p.name, style: p.style })), collectStats, collectStats.startedMs + GRANTS_DEADLINE_MS);
    console.log(`[FT_ACCESS_GRANTS] status=${accessGrants.status} projects=${accessGrants.projectsEvaluated}/${accessGrants.projectsEvaluated + accessGrants.projectsFailed} findings=${accessGrants.findings.length}`);
    const publicProjects = accessGrants.status === 'NOT_EVALUATED' ? detectPublicProjects(projects) : accessGrants.projects.filter(p => p.browse.anyone).map(p => p.key);
    console.log(`[FT_ACCESS_DETECT_PUBLIC_PROJECTS] Found ${publicProjects.length} public projects`);

    const coverage = buildCoverage({ accounts: evaluateAccountCoverage({ pages: collectStats.usersPages, collected: users.length, anomaly: usersAnomaly }), projects: projectsCoverage, grants: accessGrants });
    console.log(`[FT_ACCESS_COVERAGE] overall=${coverage.overall} accounts=${coverage.accounts.state} projects=${coverage.projects.state} mapping=${coverage.projectSchemeMapping.state} roles=${coverage.projectRoles.state} schemes=${coverage.permissionSchemes.state}`);

    // STEP 6: Apply toxic rules (deterministic)
    console.log('[FT_ACCESS_RULES_APPLIED] Computing toxic findings');
    const toxicFindings = applyToxicRules({
      users,
      projects,
      globalAdmins,
      externalUsers,
      publicProjects,
    });
    console.log(`[FT_ACCESS_RULES_APPLIED] Found ${toxicFindings.length} toxic findings`);

    // STEP 7: Compute risk model (deterministic)
    console.log('[FT_ACCESS_RISK_COMPUTED] Computing risk model');
    const riskModel = computeRiskModel({
      totalUsers: users.length,
      globalAdmins: globalAdmins.length,
      externalUsers: externalUsers.length,
      publicProjects: publicProjects.length,
      toxicFindings: toxicFindings.length,
    });
    console.log(`[FT_ACCESS_RISK_COMPUTED] Risk score: ${riskModel.finalRiskScore}`);

    // STEP 8: Build snapshot with canonical hash
    const snapshot = buildAccessSnapshot({
      collectStats,
      adminGroups: collectStats.adminGroups,
      siteId: ((): string => { try { const id = String(request?.context?.cloudId || request?.context?.installContext || ''); return id ? crypto.createHash('sha256').update(id).digest('hex').slice(0, 12) : 'UNAVAILABLE'; } catch { return 'UNAVAILABLE'; } })(),
      users,
      projects,
      globalAdmins,
      externalUsers,
      publicProjects,
      accessGrants,
      coverage,
      toxicFindings,
      riskModel,
    });

    // STEP 9: Persist snapshot to storage (FIX: separate payload vs dashboard-meta)
    // Unique id: a strict read proves no record already holds it (ids are millisecond timestamps; the lock serialises collections, this guards the rest).
    let idMs = Date.now();
    while ((await kvs.get(`ft:snapshot:governance:${idMs}`)) !== undefined) idMs++;
    const snapshotId = `ft:snapshot:governance:${idMs}`;
    const createdAtUtc = new Date().toISOString();


    // 9B) Dashboard meta store (contract pointer — L0-compatible so isValid passes)
    // NOTE: schemaVersion MUST be "L0" for dashboard validator (gadget-resolver isValid check).
    // NOTE: data property MUST be present (truthy object) for ft:snapshot:latest:governance check.
    // v7.50: totals, riskModel, exposure, toxicFindings MUST be at top level so
    //   export handler (which reads ft:snapshot:last:v1) can access them directly.
    //   Previously they were only nested inside data.*, causing EXPORT_PHASE1_STATS_MISSING.
    const dashboardMeta = {
      snapshotId,
      snapshotKind: "GOVERNANCE",
      origin: "ON_DEMAND",
      initiator: "user",
      createdAtUtc,
      exportEligible: true,
      canonicalHash: snapshot?.canonicalHash || null,
      immutabilityStatement: "Timestamp recorded at snapshot creation (UTC) and cannot be modified.",
      exportDeclaration: "This export contains governance evidence collected from a live Jira tenant.",
      schemaVersion: "L0",
      containsText: "Jira governance evidence snapshot (export for full details).",
      // v7.50: Phase1 scan data at top level (required by export handler + dashboard gate)
      totals: snapshot?.totals || null,
      riskModel: snapshot?.riskModel || null,
      exposure: snapshot?.exposure || null,
      toxicFindings: snapshot?.toxicFindings || null,
      // data property required by dashboard isValid check and ft:snapshot:latest:governance guard
      data: {
        phase1AccessScan: true,
        riskModel: snapshot?.riskModel || null,
        totals: snapshot?.totals || null,
        canonicalHash: snapshot?.canonicalHash || null,
      },
    };

    // Snapshot history index (aggregates only, newest first, capped): lets the customer list and re-export previous snapshots.
    const prev = (await readLive('ft:snapshot:index:v1')) as any;
    const entries: any[] = liveHistory(prev?.entries);
    // Identity of the project set (sorted project IDs): two snapshots with the same project COUNT can still cover different projects; the hash makes that visible without storing more.
    const projectSetHash = crypto.createHash('sha256').update(projects.map(projectIdentity).sort().join('|')).digest('hex');
    // Finding keys are capped in the index (a summary, not evidence); the cut is flagged and each project named carries its Jira project ID, so a later recheck
    // matches by identity and never concludes from keys that were cut off. The complete findings stay in the snapshot itself.
    const idByKey = new Map<string, string | null>(projects.map((p: any) => [String(p.key ?? p.id ?? ''), projectIdOf(p)]));
    const keyIndex = findingKeyIndex(snapshot.accessGrants, idByKey);
    entries.unshift({ snapshotId, createdAtUtc, canonicalHash: snapshot.canonicalHash, totalUsers: snapshot.totals?.totalUsers ?? 0, activeUsers: snapshot.totals?.activeUsers ?? 0, customerAccounts: snapshot.userBreakdown?.customer ?? 0, appAccounts: snapshot.userBreakdown?.app ?? 0, projects: projects.length, projectSetHash, coverage: coverage.overall, projectsCoverage: coverage.projects.state, globalAdminCount: snapshot.exposure?.globalAdminCount ?? 0, ...keyIndex, grantsStatus: snapshot.accessGrants?.status ?? 'NOT_EVALUATED' });
    // PRE-FLIGHT (before ANY write, including the hash chain): serialise exactly what the atomic commit will write and refuse what the key-value store would reject.
    // The chain entry is registered before the commit, so a value rejected at commit time would leave a chain entry for a snapshot that was never stored.
    // The history index is only a summary: its oldest entries are dropped to keep it within budget (snapshots are never touched).
    const indexValue = boundHistoryIndex(liveHistory(entries), Number(prev?.entriesDropped) > 0 ? Number(prev.entriesDropped) : 0);
    const oversize = firstOversize([['snapshot', snapshot], ['latest-snapshot pointer', dashboardMeta], ['history index', indexValue]]);
    if (oversize) {
      const kib = (b: number) => (b / 1024).toFixed(1);
      const reason = `The evidence snapshot is too large to store: the ${oversize.value} would be ${kib(oversize.bytes)} KiB, above the ${kib(oversize.limitBytes)} KiB allowed for one stored record (the platform limit is ${kib(KVS_VALUE_LIMIT_BYTES)} KiB). Nothing was stored, earlier evidence is unchanged and no data was lost. This site has ${projects.length} projects visible to the app; a collection with fewer projects can be stored.`;
      console.error(JSON.stringify({ marker: '[FT_ACCESS_SNAPSHOT_TOO_LARGE]', value: oversize.value, bytes: oversize.bytes, limitBytes: oversize.limitBytes, projects: projects.length }));
      return { ok: false, status: 'FAILED', reasonCode: 'SNAPSHOT_TOO_LARGE', reason, error: { code: 'SNAPSHOT_TOO_LARGE', message: reason }, details: { value: oversize.value, bytes: oversize.bytes, limitBytes: oversize.limitBytes, projects: projects.length } };
    }

    // STEP 10 (before persistence): REGISTER the snapshot in the hash chain. The chain entry names the snapshot key, so every snapshot that is
    // ever persisted is already recorded in a strictly enumerable list; a failure here persists nothing.
    // Build a minimal valid SnapshotPayload for the hash chain. No PII, only structural governance metadata.
    const chainAppendedUtc = new Date().toISOString();
    const chainPayload = buildPhase1ChainPayload({
      siteId: snapshot.siteId || 'jira-site-001',
      generatedUtc: createdAtUtc,
      totalUsers: snapshot.totals?.totalUsers ?? 0,
      activeUsers: snapshot.totals?.activeUsers ?? 0,
      externalUsers: snapshot.totals?.externalUsers ?? 0,
      globalAdminCount: snapshot.exposure?.globalAdminCount ?? 0,
      publicProjectCount: snapshot.exposure?.publicProjects?.length ?? 0,
      toxicFindingCount: snapshot.toxicFindings?.length ?? 0,
      riskScore: snapshot.riskModel?.finalRiskScore ?? 0,
      canonicalHash: snapshot.canonicalHash,
    });
    try {
      const chainEntry = await appendToChain(chainPayload, chainAppendedUtc, { snapshotKey: snapshotId });
      console.log(JSON.stringify({
        marker: '[FT_PROOF_PHASE1_CHAIN_APPEND_OK]',
        chainIndex: chainEntry.chainIndex,
        snapshotHash: chainEntry.snapshotHash.slice(0, 12),
      }));
    } catch (chainErr: any) {
      throw failClosed('FT_PROOF_PHASE1_CHAIN_APPEND_FAILED', 'Cannot append snapshot to hash chain', chainErr);
    }

    // 9) ONE atomic commit: the snapshot payload, both latest pointers and the history index are persisted together or not at all, so no
    //    snapshot can exist without the records that make it reachable.
    await commitWithRetention([
      [snapshotId, snapshot],
      ['ft:snapshot:last:v1', dashboardMeta],
      ['ft:snapshot:index:v1', indexValue],
      ['ft:snapshot:latest:governance', dashboardMeta],
    ]);

    // v7.50: Proof marker — snapshot totals persistence
    console.log("[FT_PROOF_BACKEND_SNAPSHOT_PERSIST_TOTALS]", JSON.stringify({
      snapshotId,
      hasTotals: !!snapshot?.totals,
      totalsKeys: snapshot?.totals ? Object.keys(snapshot.totals) : [],
      totalUsers: snapshot?.totals?.totalUsers ?? null,
    }));

    console.log("[FT_PROOF_PHASE1_STORAGE_KEYS_WRITTEN] keys=ft:snapshot:last:v1,ft:snapshot:latest:governance payloadKey=" + snapshotId);
    console.log(JSON.stringify({
      marker: "[FT_PROOF_PHASE1_META_POINTER]",
      snapshotId,
      snapshotKind: "GOVERNANCE",
      exportEligible: true,
      hasCanonicalHash: !!dashboardMeta.canonicalHash
    }));

    console.log(`[FT_ACCESS_SCAN_COMPLETE] Snapshot saved: ${snapshotId}, hash: ${snapshot.canonicalHash}`);

    // Opportunistic retention housekeeping (no scheduled job): remove snapshot payloads written before TTLs existed that are now past retention.
    await purgeExpiredSnapshots();

    // Determine risk tier
    const riskTier = snapshot.riskModel.finalRiskScore > 0.7 ? 'HIGH' : snapshot.riskModel.finalRiskScore > 0.4 ? 'MEDIUM' : 'LOW';

    // Emit success marker (deterministic, no timestamps)
    console.log(JSON.stringify({
      marker: '[PHASE1_ACCESS_SCAN_OK]',
      action: 'RUN_ACCESS_REVIEW',
      snapshotId,
      riskTier,
      totalUsers: users.length,
      projectsCount: projects.length,
    }));

    return {
      ok: true,
      status: 'SUCCESS',
      snapshotId,
      canonicalHash: snapshot.canonicalHash,
      riskTier,
      coverage: coverage.overall,          // COMPLETE only when every dataset is established; a LOW riskTier with a non-COMPLETE coverage is not an all-clear
      historyIndexWritten: true,          // the index is part of the atomic commit above
      counts: {
        totalUsers: users.length,
        activeUsers: users.filter((u: any) => u.active).length,
        externalUsers: externalUsers.length,
        globalAdmins: globalAdmins.length,
        projectAdmins: projects.filter((p: any) => p.projectKey && projects.length > 0).length,
      },
    };
  } catch (error: any) {
    throw failClosed('FT_ACCESS_SCAN_ERROR', 'Access intelligence scan failed', error);
  } finally {
    await releaseLock(lockOwner);
  }
};

/** Upper bound on pages per listing: a runaway or non-terminating pagination fails the scan instead of looping or reporting a partial result as complete. */
const MAX_PAGES = 400;

/**
 * Fetch all users from Jira (read-only, paginated). Pagination ends only on an empty page (Jira's user search reports no total and may return short
 * pages that are not the last). A page that repeats records already read is reported as an anomaly and stops the listing, so duplicates are never counted
 * as accounts and a non-advancing endpoint cannot run to the page limit.
 */
async function fetchAllUsersReadOnly(stats: { usersPages: number; jiraCalls: number }): Promise<{ users: any[]; anomaly: string | null }> {
  const users: any[] = [];
  const seen = new Set<string>();
  let anomaly: string | null = null;
  let startAt = 0;
  const maxResults = 50;

  while (true) {
    try {
      console.log('[FT_ACCESS_ROUTE_PROOF] Fetching users from /rest/api/3/users/search with route template');
      const response = await api.asApp().requestJira(route`/rest/api/3/users/search?startAt=${startAt}&maxResults=${maxResults}`, {
        headers: { 'Content-Type': 'application/json' },
      });
      if (!response.ok) throw failClosed('FT_ACCESS_USERS_HTTP_ERROR', `Jira users endpoint returned HTTP ${response.status}${response.status === 429 ? ` (rate limited, retry after ${retryAfterSeconds(response) ?? 'unspecified'} s)` : ''}`);
      stats.jiraCalls++; stats.usersPages++;
      const data: any[] = await response.json();

      if (!data || (Array.isArray(data) && data.length === 0)) break;
      if (!Array.isArray(data)) { anomaly = 'MALFORMED_PAGE'; break; }
      // Records are checked one by one, in order: a record repeated inside one page, repeated from an earlier page, or without an account identity is
      // an anomaly that stops the listing; it is never counted as an account and never supports COMPLETE.
      const pageSeen = new Set<string>();
      const fresh: any[] = [];
      let repeatedFromEarlier = false, duplicateInPage = false, missingIdentity = false;
      for (const u of data) {
        const id = u && typeof u === 'object' && u.accountId ? String(u.accountId) : null;
        if (id === null) { missingIdentity = true; continue; }
        if (seen.has(id)) { repeatedFromEarlier = true; continue; }
        if (pageSeen.has(id)) { duplicateInPage = true; continue; }
        pageSeen.add(id); fresh.push(u);
      }
      for (const id of pageSeen) seen.add(id);
      users.push(...fresh);
      if (repeatedFromEarlier || duplicateInPage || missingIdentity) { anomaly = repeatedFromEarlier ? 'REPEATED_RECORDS' : duplicateInPage ? 'DUPLICATE_RECORDS' : 'MISSING_IDENTITY'; break; }

      // Jira's user search may return fewer than maxResults on a page that is not the last (it filters after paging), so a short page is NOT
      // the end. Continue until an empty page; advance by the number actually returned.
      startAt += data.length;
      if (stats.usersPages >= MAX_PAGES) throw failClosed('FT_ACCESS_USERS_PAGE_LIMIT', `User listing exceeded ${MAX_PAGES} pages; refusing to report a partial account list as complete`);
    } catch (error) {
      console.error(`[FT_ACCESS_ERROR] User fetch failed at offset ${startAt}: ${error}`);
      throw error;
    }
  }

  return { users, anomaly };
}

/**
 * List projects (GET /rest/api/3/project/search, read-only, paginated) as the app ('app') or as the invoking administrator ('user').
 *
 * What a listing does and does not establish: Jira returns only the projects the calling identity may see (Browse Projects or Administer Projects on
 * the project, or Administer Jira) and omits the rest without error, so reaching the last page proves nothing about projects the identity cannot see.
 * Completeness is decided by comparing the two listings (see coverage.ts), not here. This function only reports what was read and whether the
 * pagination itself was consistent (repeated page, empty page that is not the last, isLast disagreeing with total).
 *
 * 'throw' mode (the app listing, which is the evaluated inventory): any HTTP error aborts the scan, as before. 'report' mode (the administrator
 * listing): the failure is returned and recorded as coverage, because failing the whole scan for it would withdraw a result the app could still give.
 */
async function fetchProjectListing(identity: 'app' | 'user', stats: { jiraCalls: number; projectsPages: number; adminProjectsPages: number }, pageKey: 'projectsPages' | 'adminProjectsPages', mode: 'throw' | 'report'): Promise<Listing> {
  const items: any[] = [];
  const seen = new Set<string>();
  let startAt = 0, pages = 0;
  let anomaly: string | null = null;
  let reportedTotal: number | null = null;
  const maxResults = 50;
  const failed = (code: string, resp?: any): Listing => ({ items, pages, anomaly, reportedTotal, failure: { code, retryAfterSeconds: resp ? retryAfterSeconds(resp) : null } });

  while (true) {
    try {
      const caller: any = identity === 'app' ? api.asApp() : (api as any).asUser();
      const response = await caller.requestJira(route`/rest/api/3/project/search?startAt=${startAt}&maxResults=${maxResults}`, {
        headers: { 'Content-Type': 'application/json' },
      });
      // The Jira Cloud endpoint is /project/search (singular). A non-OK response must fail the scan, never read as "no projects".
      if (!response.ok) {
        if (mode === 'report') return failed(httpFailureCode(response.status), response);
        throw failClosed('FT_ACCESS_PROJECTS_HTTP_ERROR', `Jira projects endpoint returned HTTP ${response.status}${response.status === 429 ? ` (rate limited, retry after ${retryAfterSeconds(response) ?? 'unspecified'} s)` : ''}`);
      }
      stats.jiraCalls++; stats[pageKey]++; pages++;
      const data: any = await response.json();

      if (!data || !Array.isArray(data.values)) { anomaly = 'MALFORMED_PAGE'; break; }
      if (typeof data.total === 'number') reportedTotal = data.total;
      // Project identity is the Jira project ID. A record without one, repeated from an earlier page, or repeated inside the page is an anomaly that
      // stops the listing; such records are never counted and never support COMPLETE.
      const pageSeen = new Set<string>();
      const fresh: any[] = [];
      let repeated = false, duplicate = false, missing = false;
      for (const v of data.values) {
        const id = projectIdOf(v);
        if (id === null) { missing = true; continue; }
        if (seen.has(id)) { repeated = true; continue; }
        if (pageSeen.has(id)) { duplicate = true; continue; }
        pageSeen.add(id); fresh.push(v);
      }
      for (const id of pageSeen) seen.add(id);
      items.push(...fresh);
      if (repeated || duplicate || missing) { anomaly = repeated ? 'REPEATED_PAGE' : duplicate ? 'DUPLICATE_IDENTITY' : 'MISSING_IDENTITY'; break; }

      // project/search reports its own last page; any disagreement between isLast, total and what was collected is an anomaly, not completeness.
      const verdict = projectPageVerdict(items.length, data.values.length, data.isLast, data.total);
      if (verdict.anomaly) anomaly = verdict.anomaly;
      if (verdict.next === 'END') break;
      startAt += data.values.length;
      if (pages >= MAX_PAGES) {
        if (mode === 'report') return failed('PAGE_LIMIT');
        throw failClosed('FT_ACCESS_PROJECTS_PAGE_LIMIT', `Project listing exceeded ${MAX_PAGES} pages; refusing to report a partial inventory as complete`);
      }
    } catch (error) {
      console.error(`[FT_ACCESS_ERROR] Project listing (${identity}) failed at offset ${startAt}: ${error}`);
      if (mode === 'report') return failed('REQUEST_ERROR');
      throw error;
    }
  }

  return { items, pages, anomaly, reportedTotal, failure: null };
}

/**
 * Detect global admins by checking group membership (read-only)
 */
// Group names that carry the Jira administrator role on current sites (legacy 'jira-administrators', 'site-admins', 'jira-admins-<site>').
// Detection is by group NAME: a differently named custom admin group is not recognised, which the snapshot records as evaluation.globalAdmins.
const GLOBAL_ADMIN_GROUP = /^(administrators|system-administrators|jira-administrators|site-admins|jira-admins(-.+)?)$/i;

async function detectGlobalAdminsReadOnly(users: any[], stats: { groupLookups: number; jiraCalls: number; adminGroups: Set<string> }): Promise<string[]> {
  const globalAdmins: string[] = [];
  const BATCH = 10; // bounded concurrency; results keep the input order so the scan stays deterministic

  const isAdmin = async (user: any): Promise<boolean> => {
    // GET /rest/api/3/user/groups requires accountId (the legacy username parameter is rejected with HTTP 400).
    if (!user.accountId) throw failClosed('FT_ACCESS_GLOBAL_ADMIN_CHECK_FAILED', 'User record has no accountId');
    const response = await api.asApp().requestJira(route`/rest/api/3/user/groups?accountId=${user.accountId}`, {
      headers: { 'Content-Type': 'application/json' },
    });
    stats.jiraCalls++; stats.groupLookups++;
    if (!response.ok) throw failClosed('FT_ACCESS_GLOBAL_ADMIN_CHECK_FAILED', `Jira user groups endpoint returned HTTP ${response.status}`);
    const groups: any[] = await response.json();
    const matched = Array.isArray(groups) ? groups.filter((g: any) => GLOBAL_ADMIN_GROUP.test(String(g?.name ?? ''))) : [];
    matched.forEach((g: any) => stats.adminGroups.add(String(g.name)));
    return matched.length > 0;
  };

  for (let i = 0; i < users.length; i += BATCH) {
    const slice = users.slice(i, i + BATCH);
    let flags: boolean[];
    try {
      flags = await Promise.all(slice.map(isAdmin));
    } catch (error) {
      throw failClosed('FT_ACCESS_GLOBAL_ADMIN_CHECK_FAILED', 'Cannot check group membership for users', error);
    }
    slice.forEach((u, j) => { if (flags[j]) globalAdmins.push(u.accountId); });
  }

  return globalAdmins;
}

/**
 * Detect external users (deterministic pattern matching)
 */
function detectExternalUsers(users: any[]): string[] {
  // Jira Cloud marks external (portal/JSM customer) accounts with accountType 'customer'. App/bot accounts are not external people and
  // are not counted; email-domain and display-name guesses were removed because they produced false positives (emails are hidden by
  // privacy settings, and an internal '.com' address is not an external user).
  return users.filter((u: any) => u.accountType === 'customer').map((u: any) => u.accountId);
}

/**
 * Detect public projects (deterministic visibility check)
 */
function detectPublicProjects(_projects: any[]): string[] {
  // NOT EVALUATED. Whether a project is publicly accessible is decided by its permission scheme (a BROWSE_PROJECTS grant to 'anyone'),
  // which needs scopes this app does not hold. 'isPrivate' is a team-managed visibility flag and says nothing about anonymous access,
  // so it is not used. The snapshot records this as evaluation.publicProjects = NOT_EVALUATED.
  return [];
}

/**
 * Apply deterministic toxic rules
 */
function applyToxicRules(context: any): any[] {
  const findings: any[] = [];

  const { users, projects, globalAdmins, externalUsers, publicProjects } = context;

  // RULE 1: External users in global admin group
  const externalAdmins = globalAdmins.filter(admin => externalUsers.includes(admin));
  if (externalAdmins.length > 0) {
    findings.push({
      ruleId: 'R_EXTERNAL_ADMIN',
      severity: 'CRITICAL',
      finding: `${externalAdmins.length} external users have global admin access`,
      affectedCount: externalAdmins.length,
    });
  }

  // RULE 2: Too many global admins (>10% of users)
  const adminRatio = globalAdmins.length / users.length;
  if (adminRatio > 0.1) {
    findings.push({
      ruleId: 'R_ADMIN_DENSITY',
      severity: 'HIGH',
      finding: `${globalAdmins.length} global admins (${(adminRatio * 100).toFixed(1)}% of users)`,
      affectedCount: globalAdmins.length,
    });
  }

  // RULE 3: External users have elevated access in any project
  if (externalUsers.length > 0 && publicProjects.length > 0) {
    findings.push({
      ruleId: 'R_EXTERNAL_ELEVATED',
      severity: 'HIGH',
      finding: `${externalUsers.length} external users detected alongside ${publicProjects.length} public projects`,
      affectedCount: externalUsers.length,
    });
  }

  // RULE 4: Public projects exist
  if (publicProjects.length > 0) {
    findings.push({
      ruleId: 'R_PUBLIC_PROJECTS',
      severity: 'MEDIUM',
      finding: `${publicProjects.length} public projects detected`,
      affected: publicProjects,
    });
  }

  return findings;
}

/**
 * Compute risk model (deterministic scoring)
 */
function computeRiskModel(metrics: any): any {
  const {
    totalUsers,
    globalAdmins,
    externalUsers,
    publicProjects,
    toxicFindings,
  } = metrics;

  // Admin density scoring (0-0.4)
  const adminDensity = globalAdmins / (totalUsers || 1);
  const adminDensityScore = Math.min(0.4, adminDensity);

  // External exposure scoring (0-0.3)
  const externalExposureScore = externalUsers > 0 ? (publicProjects > 0 ? 0.3 : 0.15) : 0;

  // Toxic finding scoring (0-0.3)
  const toxicHitCount = toxicFindings;
  const toxicScore = Math.min(0.3, toxicFindings * 0.05);

  // Final risk score (0-1, deterministic)
  const finalRiskScore = adminDensityScore + externalExposureScore + toxicScore;

  return {
    adminDensity: Math.round(adminDensityScore * 1000) / 1000,
    externalExposureScore: Math.round(externalExposureScore * 1000) / 1000,
    toxicHitCount,
    publicProjectCount: publicProjects,
    finalRiskScore: Math.round(finalRiskScore * 1000) / 1000,
  };
}

/**
 * Build canonical snapshot with deterministic hash
 */
function buildAccessSnapshot(context: any): any {
  const {
    users,
    projects,
    globalAdmins,
    externalUsers,
    publicProjects,
    toxicFindings,
    riskModel,
    adminGroups,
    collectStats,
  } = context;

  const snapshot = {
    schemaVersion: '1.0',
    buildShaShort: BACKEND_GIT_SHA_SHORT,
    buildUtc: new Date().toISOString(),
    siteId: context.siteId,
    privilegeContext: 'read-only',
    ruleSetVersion: '1.0',
    snapshotKind: 'GOVERNANCE',        // Mark as governance snapshot (not SEED)
    exportEligible: true,              // Mark as eligible for export
    totals: {
      totalUsers: users.length,
      activeUsers: users.filter((u: any) => u.active).length,
      externalUsers: externalUsers.length,
    },
    exposure: {
      // Counts only: individual account identifiers are not stored (personal data minimisation). Array fields kept empty for compatibility.
      globalAdmins: [] as string[],
      globalAdminCount: globalAdmins.length,
      projectAdmins: {},
      publicProjects: publicProjects.slice(0, 50),
      externalElevatedUserCount: externalUsers.filter((eu: string) => globalAdmins.includes(eu)).length,
    },
    toxicFindings: toxicFindings,
    riskModel: riskModel,
    // What was and was not evaluated. A zero count in a field listed here as NOT_EVALUATED means 'not assessed', not 'none found'.
    userBreakdown: {
      atlassian: users.filter((u: any) => u.accountType === 'atlassian').length,
      customer: users.filter((u: any) => u.accountType === 'customer').length,
      app: users.filter((u: any) => u.accountType === 'app').length,
      other: users.filter((u: any) => !['atlassian', 'customer', 'app'].includes(u.accountType)).length,
      inactive: users.filter((u: any) => u.active === false).length,
    },
    // Project inventory: project keys, names, types and the team-managed 'isPrivate' flag (not an access-control statement).
    projectInventory: projects.map((p: any) => ({ id: String(p.id ?? ''), key: String(p.key ?? p.id ?? ''), name: String(p.name ?? ''), projectTypeKey: String(p.projectTypeKey ?? ''), style: String(p.style ?? ''), isPrivate: p.isPrivate === true })),
    adminGroupNames: Array.from(adminGroups).sort(),
    accessGrants: context.accessGrants ?? null,
    collection: {
      collectedAtUtc: new Date().toISOString(),
      durationMs: Date.now() - collectStats.startedMs,
      usersPages: collectStats.usersPages,
      projectsPages: collectStats.projectsPages,
      groupLookups: collectStats.groupLookups,
      jiraCalls: collectStats.jiraCalls,
      // Derived from the coverage states below, never asserted. Kept (as booleans) only so a rollback to the previous release still reads this snapshot;
      // coverage is the record. Snapshots collected before coverage existed carry the earlier literals and are reported as legacy, not verified.
      usersComplete: context.coverage.accounts.state === 'COMPLETE',
      projectsComplete: context.coverage.projects.state === 'COMPLETE',
      adminProjectsPages: collectStats.adminProjectsPages,
      coverage: context.coverage,
      appVersion: BACKEND_APP_VERSION,
    },
    evaluation: {
      externalUsers: 'EVALUATED_BY_ACCOUNT_TYPE_CUSTOMER',
      globalAdmins: 'EVALUATED_BY_GROUP_NAME',
      publicProjects: context.accessGrants?.status === 'EVALUATED' && context.coverage.projects.state === 'COMPLETE' ? 'EVALUATED_BY_PERMISSION_SCHEME' : context.accessGrants?.status === 'EVALUATED' ? 'PARTIAL' : context.accessGrants?.status === 'PARTIAL' ? 'PARTIAL' : 'NOT_EVALUATED',
      permissionGrants: context.accessGrants?.status ?? 'NOT_EVALUATED',
      appAccounts: users.filter((u: any) => u.accountType === 'app').length,
    },
    canonicalHash: '', // Computed below over the whole snapshot with this field set to the empty string
  };

  // Compute deterministic hash — FULL 64-char SHA-256 (never truncated)
  // Recursively canonical JSON (sorted keys at every depth). The previous array-replacer form dropped all nested keys from the hash input.
  const canonicalString = canonicalizeToJSON(snapshot);
  const fullHash = crypto.createHash('sha256').update(canonicalString).digest('hex');
  snapshot.canonicalHash = assertHex64('canonicalHash', fullHash);

  console.log(JSON.stringify({ marker: '[FT_PROOF_PHASE1_CANONICAL_HASH_OK]', len: snapshot.canonicalHash.length, isHex64: true }));

  return snapshot;
}

/**
 * Build a minimal valid SnapshotPayload for the enterprise hash chain.
 * Contains NO PII — only structural governance metadata and counts.
 * Exported for testing (pure function, no side effects).
 *
 * @param ctx - Phase-1 scan output summary (counts, canonicalHash, etc.)
 * @returns A valid SnapshotPayload suitable for appendToChain()
 */
export function buildPhase1ChainPayload(ctx: {
  siteId: string;
  generatedUtc: string;
  totalUsers: number;
  activeUsers: number;
  externalUsers: number;
  globalAdminCount: number;
  publicProjectCount: number;
  toxicFindingCount: number;
  riskScore: number;
  canonicalHash: string;
}) {
  return {
    users: [],    // Phase-1 chain entry uses counts, not user records (no PII)
    roles: [],
    permissions: [],
    workflows: [],
    appInstalls: [],
    generatedUtc: ctx.generatedUtc,
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    ruleSetVersion: RULESET_VERSION,
    siteId: ctx.siteId,
    // Phase-1 governance summary (structural — no PII)
    phase1Summary: {
      totalUsers: ctx.totalUsers,
      activeUsers: ctx.activeUsers,
      externalUsers: ctx.externalUsers,
      globalAdminCount: ctx.globalAdminCount,
      publicProjectCount: ctx.publicProjectCount,
      toxicFindingCount: ctx.toxicFindingCount,
      riskScore: ctx.riskScore,
      canonicalHash: ctx.canonicalHash,
    },
  };
}
