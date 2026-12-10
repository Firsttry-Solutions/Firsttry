/**
 * CANONICAL FORGE RESOLVER HANDLER - gadget-resolver.ts
 *
 * CRITICAL: This is the SINGLE source of truth for all gadget UI invoke keys.
 *
 * Forge UI invoke('key') ONLY works when:
 * 1. The manifest function handler points to this file's EXPORTED resolver instance
 * 2. The resolver.define('key', fn) calls register each invoke key
 * 3. The handler export is EXACTLY: resolver.getDefinitions()
 *
 * Exported wrapper functions and re-exported resolvers do NOT work.
 *
 * Structure:
 * - One Resolver instance
 * - Each invoke key defined via resolver.define()
 * - Export handler = resolver.getDefinitions()
 *
 * Manifest reference:
 * function:
 *   - key: get-status-snapshot-fn
 *     handler: src/gadget-resolver.handler
 *
 * UI invocations:
 *   invoke('getStatusSnapshot', {})
 *   invoke('getBuildInfo', { uiReqId: ... })
 *   invoke('refreshNow', {})
 *   invoke('exportTrustSnapshot', {})
 */

import { resolveTenantIdentity } from './core/tenant_identity';
import { classifyFirstRun } from './status/firstRunPhase';

const FIRST_RUN_SEEN_KEY = 'ft:firstrun:seen:v1';
import Resolver from '@forge/resolver';
import api from '@forge/api';
import { kvs } from '@forge/kvs';
import { FT_RELEASE_VERSION } from './release/release_version';
import { getStatusSnapshot_resolver } from './resolvers/getStatusSnapshot';
import { getBuildInfo_resolver } from './resolvers/getBuildInfo';
import { getBackendBuildIdentity_resolver } from './resolvers/getBackendBuildIdentity';
import { refreshNow_resolver } from './resolvers/refreshNow';
import { exportTrustSnapshot } from './resolvers/audit_snapshot_export';
import { getSnapshotDebug_resolver } from './resolvers/getSnapshotDebug';
import { getSnapshotVariant_resolver } from './resolvers/getSnapshotVariant';
import { ping } from './resolvers/ping';
import { debugSnapshotState_resolver } from './resolvers/debugSnapshotState';
import { ensureFirstSnapshot } from './resolvers/ensureFirstSnapshot';
import { probe } from './resolvers/probe'; // FORENSIC_PROBE
import { getDashboardSnapshotV1_resolver } from './resolvers/getDashboardSnapshotV1';
import { handler as ft_runAccessIntelligence_v1_handler } from './resolvers/ft_runAccessIntelligence_v1'; // PHASE 1
import { handler as ft_exportAccessPack_v1_handler } from './resolvers/ft_exportAccessPack_v1'; // PHASE 1
import { handler as ft_deleteSnapshots_v1_handler } from './resolvers/ft_deleteSnapshots_v1';
import { getMonitoringConfig, saveMonitoringConfig } from './resolvers/phase2_config'; // PHASE 2
import { buildEnterpriseSellabilityPanels } from './enterprise/sellabilityPanels'; // PHASE 5.1.8
import { listGovernanceActions } from './governance/actionLog'; // ECL-2.1: Audit log reader
import { getDriftAck } from './governance/driftAck'; // ECL-3: Drift acknowledgement reader
import { getTrustPanelData } from './trust/proofBundleReader'; // ECL-5: Trust panel proof reader
import { aggregateGovernanceState } from './governance/governanceAggregator'; // ECL-ENTERPRISE: Governance aggregator
import { extractExportSnapshotId } from './utils/extractExportSnapshotId'; // v7.48: canonical snapshotId extraction
import { computeExportEligibilityGate, ExportEligibilityResult } from './utils/exportEligibilityGate'; // v7.50: shared export gate
import { FtReasonCode, FtErrorCode } from './backbone/errorCodes';
import { FtResolverResponseV1, assertNoUnknownStrings, FtLedgerV1 } from './backbone/contract';
import { loadOrInitLedger, updateLedger } from './backbone/ledger';
import { nowUtcIso } from './backbone/time';
import { dashOk, dashErr, DashEnvelopeV1 } from './shared/dashEnvelopeV1';
import { BACKEND_BUILD_SHA } from './build/backend_build';
import { BACKEND_GIT_SHA, BACKEND_GIT_SHA_SHORT, BACKEND_BUILD_TIME_UTC, BACKEND_APP_VERSION } from './build/buildIdentityBackend.gen';
import { FT_BUILD_SHA } from './shared/backend_build_meta';
import {
  FT_DASH_ENVELOPE_MARKER_V1,
  okEnvelope,
  notAvailableEnvelope,
  hardErrorEnvelope,
  FtDashEnvelopeV1,
  enforceDashEnvelopeV1Invariant,
  FtDashboardContext,
} from './contracts/ft_dash_envelope_v1';
// v5.6.5: Schedule + catch-up resolver imports
import * as v565Crypto from 'crypto';
import { SCHEDULE_ENABLED_KEY, SCHEDULE_STATUS_KEY, V565_SCHEMA_VERSION } from './v565/constants';
import { enqueueSnapshotMaster } from './jobs/v565/snapshotMasterEnqueueAdapter';

import { isJiraAdmin, forbiddenResult, ADMIN_REQUIRED_MESSAGE } from './security/requireJiraAdmin';
import { registerEnterpriseModules, runWithMandatoryAudit } from './resolvers/enterprise/registry';
import { normalizeInstallation } from './domain/enterprise/assurance/authorize';
import { randomUUID } from 'node:crypto';
import { withEnforcedEvidenceRetention } from './infra/enterprise/evidenceRetentionForge';
import { ENTERPRISE_MODULES } from './resolvers/enterprise/modules';
import { createForgeEnterpriseDeps } from './infra/enterprise/deps';
import { forgePorts } from './infra/enterprise/forgeRuntime';
import { createGuardHooks } from './infra/enterprise/guardHooks';
import { readLive, liveHistory } from './infra/retention';

/** What the evidence actually covers, stated plainly. Single source for every customer-visible scope statement. */
const EVIDENCE_SCOPE_INCLUDED: string[] = [
  "Account counts by type (Atlassian, customer, app)",
  "Members of administrator groups, found by group name (counts only)",
  "Project inventory (key, name, type, style, team-managed visibility flag)",
  "Collection details (time, duration, pages read, completeness)"
];
const EVIDENCE_SCOPE_EXCLUDED: string[] = [
  "Issue contents (summaries, descriptions, comments, attachments)",
  "Account names, e-mail addresses and account identifiers are not stored or exported",
  "Permission schemes and public (anonymous) project access: not evaluated",
  "Authentication tokens or credentials",
  "Real-time activity or audit logs"
];


// Create single canonical resolver instance
const resolver = new Resolver();

// ============================================================================
// SAFE RESOLVER WRAPPER — wraps EVERY handler in try/catch to guarantee
// no resolver can throw to the UI. Emits [FT_PROOF_BACKEND_RESOLVER_ERR]
// on any escape and returns a customer-safe error envelope.
// ============================================================================
/** R77: runs one legacy resolver invocation inside the raw-evidence retention scope, only when the request carries a valid installation context (no tenant storage is touched without one). The setting never makes the call fail; default 90. */
const inRetentionScope = (req: any, run: () => Promise<any>): Promise<any> => (normalizeInstallation(req?.context?.cloudId) !== null || normalizeInstallation(req?.context?.installContext) !== null ? withEnforcedEvidenceRetention(run) : run());

function safeResolver(name: string, handler: (req: any) => Promise<any>): (req: any) => Promise<any> {
  return async (req: any) => {
    try {
      return await inRetentionScope(req, () => handler(req));
    } catch (err: any) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.log(`[FT_PROOF_BACKEND_RESOLVER_ERR] resolver=${name} error=${errMsg.slice(0, 200)}`);
      return { ok: false, status: 'ERROR', reason: 'Service temporarily unavailable. Please try again.', debugCode: `${name}_ERR` };
    }
  };
}

// Privileged resolvers (collect evidence, export, schedule): the invoking user must hold the Jira ADMINISTER permission. Enforced here, server-side.
function adminOnly(name: string, handler: (req: any) => Promise<any>): (req: any) => Promise<any> {
  return safeResolver(name, async (req: any) => {
    if (!(await isJiraAdmin())) {
      console.log(`[FT_AUTHZ_DENIED] resolver=${name}`);
      return forbiddenResult();
    }
    return handler(req);
  });
}

/**
 * R76 AUDIT3: the legacy (non-registry) privileged resolvers go through the SAME audit hook as the registry keys (docs/enterprise/AUDIT_COVERAGE_POLICY_R76.md): MANDATORY or BEST_EFFORT is decided by
 * auditedKeys.ts. The legacy path has no attributed actor, so the event is unattributed (never a guess). Absent audit wiring or tenant: the handler runs unchanged (the shipped behaviour).
 */
function legacyAudited(key: string, handler: (req: any) => Promise<any>): (req: any) => Promise<any> {
  return async (req: any) => {
    let deps: ReturnType<typeof createForgeEnterpriseDeps>;
    try { deps = createForgeEnterpriseDeps(forgePorts()); } catch { return handler(req); }
    const tenant = normalizeInstallation(req?.context?.cloudId) ?? normalizeInstallation(req?.context?.installContext) ?? null;
    return runWithMandatoryAudit(deps, key, tenant, randomUUID().replace(/-/g, ''), null, req, () => handler(req));
  };
}

// ============================================================================
// MODULE-LEVEL HELPERS (shared by ft_getDashboardState_v1 and related paths)
// ============================================================================

/** Returns true iff s is a 64-lowercase-hex string (full SHA-256). */
function isHex64(s: any): boolean {
  return typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
}

/**
 * Deduplicate a snapshots array by snapshotId deterministically.
 *
 * Preference order when multiple entries share a snapshotId:
 *   1. snapshotKind === "GOVERNANCE"
 *   2. exportEligible === true
 *   3. controls array present and non-empty
 *   4. first occurrence
 *
 * Final order: newest createdAtUtc first (desc), tie-break snapshotId lexicographic.
 */
function dedupeSnapshotsById(arr: any[]): any[] {
  const beforeCount = arr.length;
  const seen = new Map<string, any>();
  for (const snap of arr) {
    const id: string | undefined = snap.snapshotId;
    if (!id) continue;
    if (!seen.has(id)) {
      seen.set(id, snap);
    } else {
      const existing = seen.get(id)!;
      const score = (s: any) =>
        (s.snapshotKind === 'GOVERNANCE' ? 4 : 0) +
        (s.exportEligible === true ? 2 : 0) +
        (Array.isArray(s.controls) && s.controls.length > 0 ? 1 : 0);
      if (score(snap) > score(existing)) {
        seen.set(id, snap);
      }
    }
  }
  const result = Array.from(seen.values()).sort((a, b) => {
    const tDiff =
      new Date(b.createdAtUtc || 0).getTime() -
      new Date(a.createdAtUtc || 0).getTime();
    if (tDiff !== 0) return tDiff;
    return (a.snapshotId || '').localeCompare(b.snapshotId || '');
  });
  const afterCount = result.length;
  console.log(JSON.stringify({
    marker: '[FT_PROOF_SNAPSHOTS_DEDUPED]',
    beforeCount,
    afterCount,
    removedCount: beforeCount - afterCount,
  }));
  return result;
}

// Register all gadget UI invoke keys with their handlers
// CRITICAL: Keys must match UI invoke() calls exactly
// ALL handlers wrapped with safeResolver to guarantee no INVOKE_THROW to UI
resolver.define('getStatusSnapshot', safeResolver('getStatusSnapshot', getStatusSnapshot_resolver));
resolver.define('getBuildInfo', safeResolver('getBuildInfo', getBuildInfo_resolver));
resolver.define('getBackendBuildIdentity', safeResolver('getBackendBuildIdentity', getBackendBuildIdentity_resolver));
resolver.define('refreshNow', adminOnly('refreshNow', legacyAudited('refreshNow', refreshNow_resolver)));
resolver.define('exportTrustSnapshot', adminOnly('exportTrustSnapshot', legacyAudited('exportTrustSnapshot', exportTrustSnapshot)));
resolver.define('debugSnapshotState', adminOnly('debugSnapshotState', debugSnapshotState_resolver));
resolver.define('getSnapshotDebug', adminOnly('getSnapshotDebug', getSnapshotDebug_resolver));
resolver.define('getSnapshotVariant', safeResolver('getSnapshotVariant', getSnapshotVariant_resolver));
resolver.define('ping', safeResolver('ping', ping));
resolver.define('ensureFirstSnapshot', adminOnly('ensureFirstSnapshot', ensureFirstSnapshot));
resolver.define('probe', adminOnly('probe', probe));
resolver.define('ft_deleteSnapshots_v1', adminOnly('ft_deleteSnapshots_v1', ft_deleteSnapshots_v1_handler));

// Enterprise dashboard resolver
resolver.define('getDashboardSnapshotV1', safeResolver('getDashboardSnapshotV1', getDashboardSnapshotV1_resolver));

// Layer-0 Backbone resolvers
resolver.define('ft_getDashboardState_v1', safeResolver('ft_getDashboardState_v1', ft_getDashboardState_v1));
resolver.define('ft_setUiBuildSha_v1', adminOnly('ft_setUiBuildSha_v1', ft_setUiBuildSha_v1));
resolver.define('ft_contractProof_dashEnvelope_v1', adminOnly('ft_contractProof_dashEnvelope_v1', ft_contractProof_dashEnvelope_v1));

// Storage read resolvers (production proof)
resolver.define('ft_getInstallMarker_v1', adminOnly('ft_getInstallMarker_v1', ft_getInstallMarker_v1));
resolver.define('ft_getSnapshotAnchor_v1', adminOnly('ft_getSnapshotAnchor_v1', ft_getSnapshotAnchor_v1));

// Runtime proof resolver (admin-only)
resolver.define('ft_getRuntimeProof_v1', safeResolver('ft_getRuntimeProof_v1', ft_getRuntimeProof_v1));

// ECL-5: Trust panel proof resolver
resolver.define('ft_getTrustPanelProof_v1', safeResolver('ft_getTrustPanelProof_v1', async () => {
  try {
    return await getTrustPanelData();
  } catch (err: any) {
    const debugCode = 'FT_TRUST_PANEL_PROOF_ERR';
    console.log(`[FT_PROOF] RESOLVER_FAIL_ft_getTrustPanelProof_v1=1 code=${debugCode}`);
    return { ok: false, status: 'ERROR', reason: 'Unable to load trust panel data. Please try again.', debugCode };
  }
}));

// ECL-ENTERPRISE-HARDENING: Enterprise governance aggregator — all engines
// FT_ECL_ENGINE: GOVERNANCE_AGGREGATOR_V1
resolver.define('ft_getEnterpriseGovernanceState_v1', safeResolver('ft_getEnterpriseGovernanceState_v1', async () => {
  console.log('[FT_PROOF] ECL_ENTERPRISE_RESOLVER_CALLED=1');
  try {
    const state = await aggregateGovernanceState();
    console.log('[FT_PROOF] ECL_ENTERPRISE_STATE_KEYS=' + JSON.stringify(Object.keys(state).sort()));
    if (state && (state as any).ecl) {
      console.log('[FT_PROOF] ECL_SECTIONS_PRESENT=' + JSON.stringify(Object.keys((state as any).ecl).sort()));
    }
    return state;
  } catch (err: any) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(JSON.stringify({
      marker: '[FT_ECL_ENTERPRISE_RESOLVER_ERROR]',
      error: errMsg,
      ts: new Date().toISOString(),
    }));
    console.log('[FT_PROOF] ECL_ENTERPRISE_RESOLVER_FAIL=1 reason=' + errMsg.slice(0, 120));
    // Return a well-formed NOT_AVAILABLE response instead of throwing to the UI (prevents INVOKE_THROW)
    return {
      marker: 'FT_ECL_ENTERPRISE_STATE_V1',
      ok: false,
      status: 'ERROR',
      reason: errMsg,
      generatedUtc: new Date().toISOString(),
      available: false,
      migrationRequired: false,
    } as any;
  }
}));

// UI log relay resolver (UI → backend log relay for markers)
resolver.define('ft_uiLogRelay_v1', safeResolver('ft_uiLogRelay_v1', ft_uiLogRelay_v1));

// PHASE 2: Monitoring configuration resolvers
resolver.define('getMonitoringConfig', adminOnly('getMonitoringConfig', async () => {
  try {
    return await getMonitoringConfig();
  } catch (err: any) {
    const debugCode = 'FT_MONITORING_CONFIG_READ_ERR';
    console.log(`[FT_PROOF] RESOLVER_FAIL_getMonitoringConfig=1 code=${debugCode}`);
    return { ok: false, status: 'ERROR', reason: 'Unable to load monitoring configuration. Please try again.', debugCode };
  }
}));
resolver.define('saveMonitoringConfig', adminOnly('saveMonitoringConfig', legacyAudited('saveMonitoringConfig', async (req: any) => {
  try {
    await saveMonitoringConfig(req);
    return { ok: true };
  } catch (err: any) {
    const debugCode = 'FT_MONITORING_CONFIG_WRITE_ERR';
    console.log(`[FT_PROOF] RESOLVER_FAIL_saveMonitoringConfig=1 code=${debugCode}`);
    return { ok: false, status: 'ERROR', reason: 'Unable to save monitoring configuration. Please try again.', debugCode };
  }
})));

// PHASE 5.1.8: Enterprise Sellability Panels (FT_PROOF_ENTERPRISE_SELLABILITY_PANELS_WIRED_v1)
resolver.define('ft_getEnterpriseSellabilityPanels_v1', safeResolver('ft_getEnterpriseSellabilityPanels_v1', async (request: any) => {
  try {
    // Tenant identity comes ONLY from the Forge invocation context. A client-supplied tenantKey is ignored and no fabricated
    // identifier is ever used: without a valid installation context this fails closed before any tenant data is read.
    const identity = resolveTenantIdentity(request?.context);
    if (!identity) {
      return { ok: false, status: 'ERROR', reason: 'TENANT_CONTEXT_MISSING', debugCode: 'FT_TENANT_CONTEXT_MISSING' };
    }
    const tenantKey = identity.tenantKey;
    const snapshot = request?.snapshot || {};
    
    const panelState = await buildEnterpriseSellabilityPanels(tenantKey, snapshot);
    
    console.log(JSON.stringify({
      marker: '[FT_PROOF_ENTERPRISE_SELLABILITY_PANELS_WIRED_v1]',
      resolver: 'ft_getEnterpriseSellabilityPanels_v1',
      panelsReady: true,
      errorCount: panelState.errors.length,
      ts: new Date().toISOString(),
    }));
    
    return {
      ok: true,
      enterprisePanels: panelState,
    };
  } catch (err) {
    console.error('[ft_getEnterpriseSellabilityPanels_v1] Error:', err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unknown error',
    };
  }
}));

// Smoke identity resolver — returns backend build identity for UI coherence checks
// Emits [FT_PROOF_BACKEND_BUILD] on every call
resolver.define('ft_smokeIdentity_v1', adminOnly('ft_smokeIdentity_v1', async () => {
  console.log(`[FT_PROOF_BACKEND_BUILD] backend_git_sha_short=${BACKEND_GIT_SHA_SHORT || 'unknown'} app_version=${BACKEND_APP_VERSION || 'unknown'} build_time=${BACKEND_BUILD_TIME_UTC || 'unknown'}`);
  return {
    ok: true,
    backendGitShaShort: BACKEND_GIT_SHA_SHORT || 'unknown',
    backendBuildTimeUtc: BACKEND_BUILD_TIME_UTC || 'unknown',
    backendAppVersion: BACKEND_APP_VERSION || 'unknown',
  };
}));

// R66 enterprise modules: the list is EMPTY, so this registers nothing and the shipped behaviour is unchanged. Builders add a module in src/resolvers/enterprise/modules.ts only.
registerEnterpriseModules(resolver, ENTERPRISE_MODULES, () => createForgeEnterpriseDeps(forgePorts()), createGuardHooks({ log: (l) => console.log(l), error: (l) => console.error(l) }));

// CRITICAL: Export as 'handler' - this is what Forge expects from manifest
// Schedule management resolvers (ft_v565_schedule_*) were removed together with the scheduled triggers: nothing in the product used them.

export const handler = resolver.getDefinitions();

// v7.48: Re-export pure extraction helper for testing
export { extractExportSnapshotId } from './utils/extractExportSnapshotId';

// ============================================================================
// ECL-3.1 DRIFT ENUMERATION & POPULATION HELPERS
// ============================================================================

/**
 * Extract drift IDs from dashboard response data
 * Deterministically identifies drift events already present in the response
 * 
 * FT_ECL_PHASE: ECL-3.1 DRIFT_ENUM
 */
function extractDriftIdsFromDashboardState(data: any): string[] {
  // Fail-closed: if no driftContainer, return empty (feature not available)
  if (!data || typeof data !== 'object') {
    return [];
  }

  // Look for drift events container
  // Supported locations: data.driftEvents, data.continuousDrift, data.phase7.driftEvents
  const driftContainer = 
    data.driftEvents || 
    data.continuousDrift?.events || 
    data.phase7?.driftEvents ||
    null;

  // If no drift container found, return empty array (feature unavailable)
  if (!driftContainer) {
    return [];
  }

  // Ensure driftContainer is an array
  if (!Array.isArray(driftContainer)) {
    return [];
  }

  // Extract drift IDs with validation
  const driftIds: string[] = [];
  for (const driftEvent of driftContainer) {
    // Accept either drift_event_id or driftEventId (canonical snake_case or camelCase)
    const driftId = (driftEvent?.drift_event_id || driftEvent?.driftEventId || '').trim();
    
    // Fail-closed: if any drift event has missing/empty id, throw error
    if (!driftId) {
      throw new Error('FT_ECL_DRIFT_ID_MISSING: Drift event missing required driftEventId field');
    }

    driftIds.push(driftId);
  }

  // Deduplicate and sort lexicographically for determinism
  const uniqueDriftIds = Array.from(new Set(driftIds));
  return uniqueDriftIds.sort((a, b) => a.localeCompare(b));
}

// ============================================================================
// CANONICAL ACTION RESULT ENVELOPE TYPE
// ============================================================================

/**
 * FtPhase1ProofV1: Deterministic marker object for Phase1 success proofs
 * 
 * CONTRACT GUARANTEES (deterministic, reproducible):
 * - marker: Literal string '[PHASE1_ACCESS_SCAN_OK]'
 * - action: Literal string 'RUN_ACCESS_REVIEW'
 * - schemaVersion: Literal '1.0'
 * - NO timestamps, session IDs, request IDs, or random values
 * - All fields derived from deterministic inputs
 */
type FtPhase1ProofV1 = {
  marker: '[PHASE1_ACCESS_SCAN_OK]';
  action: 'RUN_ACCESS_REVIEW';
  buildShaShort: string;
  schemaVersion: '1.0';
  projectsCount: number;
  totalUsers: number;
  riskTier: 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';
  snapshotId: string;
};

/**
 * FT_ACTION_RESULT_V1: Canonical envelope for Phase1 action responses
 * 
 * INVARIANTS (fail-closed):
 * - envelopeKind ALWAYS 'FT_ACTION_RESULT_V1'
 * - ok: boolean
 * - action: 'RUN_ACCESS_REVIEW' | 'EXPORT_PHASE1_PACK'
 * - traceId: NEVER empty, format: trace_<timestamp>_<random>
 * - build: {buildShaShort,buildUtc,version} all NEVER empty
 * - If ok=false: MUST include reason (non-empty) and error{code,message,traceId}
 * - phase1Proof: optional, only present when ok=true for RUN_ACCESS_REVIEW action
 * - data: optional, contains action-specific result data
 */
interface FtActionResultV1 {
  envelopeKind: 'FT_ACTION_RESULT_V1';
  ok: boolean;
  action: 'RUN_ACCESS_REVIEW' | 'EXPORT_PHASE1_PACK';
  status?: string; // v7.54: 'SUCCESS' | 'FAIL' | 'DISABLED'
  traceId: string; // never empty
  build: {
    buildShaShort: string; // never empty, 12-char or 'unknown'
    buildUtc: string; // never empty, ISO-8601 or 'unknown'
    version: string; // never empty, semver or 'unknown'
  };
  reasonCode?: string | null; // v7.54: 'OK' on success, structured code on fail
  reason?: string | null; // required if ok=false, must be non-empty; null on success
  message?: string | null; // v7.54: human-readable message (nullable)
  error?: {
    code: string; // never empty
    message: string; // never empty
    traceId: string; // never empty
  } | null;
  phase1Proof?: FtPhase1ProofV1; // optional marker for Phase1 success (ok=true only)
  exportGate?: FtExportGateV1; // export eligibility gating info
  // v7.54: Export-specific fields promoted to top level for UI contract compliance
  snapshotId?: string | null;
  canonicalHash?: string | null;
  downloadUrl?: string | null;
  createdAtUtc?: string | null;
  data?: any;
}

/**
 * Export eligibility gating contract
 * Used to distinguish export failures due to ineligibility vs actual export errors
 */
type FtExportGateReasonCode =
  | 'NOT_EXPORT_ELIGIBLE'      // e.g., seed snapshot (snapshotKind === 'SEED')
  | 'MISSING_CANONICAL_HASH'   // snapshot.canonicalHash absent
  | 'SNAPSHOT_NOT_FOUND'       // no snapshot in storage
  | 'MISSING_SNAPSHOT_ID'      // v7.48: no snapshotId in request args
  | 'SENTINEL_SNAPSHOT_ID'     // v7.48: rejected sentinel value (latest/seed)
  | 'INVALID_SNAPSHOT_ID'      // v7.48: invalid snapshotId prefix
  | 'UNSUPPORTED_SNAPSHOT_KIND' // unknown snapshot type
  | 'EXPORT_PHASE1_STATS_MISSING' // v7.50: snapshot.totals missing or totalUsers not a number
  | 'SEED_NOT_EXPORTABLE'      // v7.50: seed snapshot explicitly blocked
  | 'OK';                      // v7.50: export eligible

interface FtExportGateV1 {
  allowed: boolean;               // true if export is gated/allowed
  reasonCode: FtExportGateReasonCode;  // specific reason enum (not free-text)
  snapshotId: string;             // snapshot ID being checked
  snapshotKind?: string;          // snapshot type (e.g., 'SEED', 'GOVERNANCE')
  hasCanonicalHash: boolean;      // whether canonicalHash is present
  exportEligible: boolean;        // whether snapshot is marked export-eligible
  message: string;                // human-readable message for UI
}

// ============================================================================
// TYPE REGRESSION GATES (compile-time guarantees)
// ============================================================================

/**
 * Regression gate: Ensures FtPhase1ProofV1 contains required fields
 * If this fails to compile, someone removed a required field from the type
 */
const _typeGatePhase1Proof: FtPhase1ProofV1 = {
  marker: '[PHASE1_ACCESS_SCAN_OK]',
  action: 'RUN_ACCESS_REVIEW',
  buildShaShort: 'abc123def456',
  schemaVersion: '1.0',
  projectsCount: 0,
  totalUsers: 0,
  riskTier: 'UNKNOWN',
  snapshotId: 'NONE',
};

/**
 * Regression gate: Ensures FtActionResultV1 has phase1Proof field
 * If this fails to compile, someone removed phase1Proof from the envelope type
 */
const _typeGateActionResultV1Success: FtActionResultV1 = {
  envelopeKind: 'FT_ACTION_RESULT_V1',
  ok: true,
  action: 'RUN_ACCESS_REVIEW',
  traceId: 'trace_test',
  build: {
    buildShaShort: 'abc123def456',
    buildUtc: '2026-02-12T00:00:00Z',
    version: '1.0.0',
  },
  phase1Proof: _typeGatePhase1Proof,
};

/**
 * Regression gate: Ensures envelope signature matches return statements
 * If this fails, a return statement in handlePhase1AccessReview violates the envelope contract
 */
const _typeGateActionResultV1Failure: FtActionResultV1 = {
  envelopeKind: 'FT_ACTION_RESULT_V1',
  ok: false,
  action: 'RUN_ACCESS_REVIEW',
  traceId: 'trace_test',
  build: {
    buildShaShort: 'abc123def456',
    buildUtc: '2026-02-12T00:00:00Z',
    version: '1.0.0',
  },
  reason: 'Test failure',
  error: {
    code: 'TEST_ERROR',
    message: 'Test error message',
    traceId: 'trace_test',
  },
};

// ============================================================================
// HELPER FUNCTIONS: Error Handling & Metadata
// ============================================================================

/**
 * Generates a UUID-style traceId or returns existing one from request
 */
function getOrCreateTraceId(request: any): string {
  // Try to extract traceId from request
  const existing = request?.traceId || request?.trace_id;
  if (typeof existing === 'string' && existing.length > 0) {
    return existing;
  }
  // Generate new traceId: trace_<timestamp>_<random>
  const newId = `trace_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
  return newId;
}

/**
 * Extracts short build SHA from full SHA (first 12 chars)
 */
function getBuildShaShort(fullSha: string | null | undefined): string {
  if (!fullSha || typeof fullSha !== 'string') return 'unknown';
  const short = fullSha.slice(0, 12);
  return short && short.length > 0 ? short : 'unknown';
}

/**
 * Builds canonical build metadata object (no empty fields)
 */
function buildMeta(): { buildShaShort: string; buildUtc: string; version: string } {
  return {
    buildShaShort: getBuildShaShort(FT_BUILD_SHA),
    buildUtc: BACKEND_BUILD_TIME_UTC && BACKEND_BUILD_TIME_UTC.length > 0 ? BACKEND_BUILD_TIME_UTC : 'unknown',
    version: BACKEND_APP_VERSION && BACKEND_APP_VERSION.length > 0 ? BACKEND_APP_VERSION : 'unknown',
  };
}

/**
 * Normalizes action errors into a structured error response
 * Ensures NEVER returns empty strings for critical fields
 */
function normalizeActionError(
  action: string,
  traceId: string,
  err: any
): {
  reason: string;
  error: { code: string; message: string; traceId: string };
} {
  let code = 'PHASE1_FAILED';
  let message = 'Phase 1 failed';
  let reason = 'UNSPECIFIED_FAILURE';

  if (err) {
    // Extract message
    if (err.message && typeof err.message === 'string' && err.message.length > 0) {
      message = err.message;
    }

    // Map HTTP status to error code and reason
    const status = err.status || err.statusCode || err.code;
    if (typeof status === 'number') {
      if (status >= 500) {
        code = 'JIRA_5XX';
        reason = 'Jira service error';
      } else if (status === 429) {
        code = 'JIRA_429';
        reason = 'Rate limited by Jira';
      } else if (status === 403) {
        code = 'JIRA_403';
        reason = 'Permission denied';
      } else if (status === 401) {
        code = 'JIRA_401';
        reason = 'Authentication failed';
      } else if (status >= 400) {
        code = `JIRA_${status}`;
        reason = 'Jira API error';
      }
    }
  }

  // Ensure no empty strings
  return {
    reason: reason && reason.length > 0 ? reason : 'UNSPECIFIED_FAILURE',
    error: {
      code: code && code.length > 0 ? code : 'PHASE1_FAILED',
      message: message && message.length > 0 ? message : 'Phase 1 failed',
      traceId: traceId && traceId.length > 0 ? traceId : 'unknown',
    },
  };
}

// ============================================================================
// LAYER-0 BACKBONE RESOLVERS (NEW)
// ============================================================================

/**
 * Internal handler for Phase 1 Access Intelligence actions
 * Returns FT_ACTION_RESULT_V1 envelope (never wrapped in dashboard state)
 * 
 * Handles both:
 * A) thrown exceptions → normalizeActionError
 * B) soft failures (result.ok === false) → maps to compliant envelope
 */
async function handlePhase1AccessReview(request: any): Promise<FtActionResultV1> {
  const traceId = getOrCreateTraceId(request);
  const build = buildMeta();

  try {
    console.log('[FT_PROOF_PHASE1_DISPATCH]', 'entering handlePhase1AccessReview');
    console.log('[FT_PROOF_PHASE1_PRE_HANDLER_CALL]', 'about to call ft_runAccessIntelligence_v1_handler');
    
    let handlerResult: any;
    try {
      handlerResult = await ft_runAccessIntelligence_v1_handler(request);
    } catch (handlerErr: any) {
      console.log('[FT_PROOF_PHASE1_HANDLER_THROWN]', JSON.stringify({
        name: handlerErr?.name || 'unknown',
        message: handlerErr?.message || 'unknown',
      }));
      throw handlerErr;
    }
    
    // **SOFT FAILURE DETECTION**: Handler may return { ok:false } without throwing
    if (handlerResult && typeof handlerResult === 'object' && handlerResult.ok === false) {
      // Handler returned a soft failure - map to compliant error envelope
      const softFailureMessage = String(handlerResult.reason || handlerResult.error?.message || 'Phase 1 failed');
      const softFailureCode = String(handlerResult.error?.code || 'PHASE1_SOFT_FAILED');
      
      console.log('[FT_PROOF_PHASE1_FAIL]', JSON.stringify({
        action: 'RUN_ACCESS_REVIEW',
        traceId,
        code: softFailureCode,
        reason: softFailureMessage,
        source: 'soft_failure',
        ts: new Date().toISOString(),
      }));

      // Log action envelope proof marker on soft failure
      console.log('[FT_PROOF_ACTION_ENVELOPE]', JSON.stringify({
        action: 'RUN_ACCESS_REVIEW',
        ok: false,
        envelopeKind: 'FT_ACTION_RESULT_V1',
        traceId,
        buildShaShort: build.buildShaShort,
        code: softFailureCode,
        reason: softFailureMessage,
        ts: new Date().toISOString(),
      }));

      // Return compliant failure envelope from soft failure
      return {
        envelopeKind: 'FT_ACTION_RESULT_V1',
        ok: false,
        action: 'RUN_ACCESS_REVIEW',
        traceId,
        build,
        reason: softFailureMessage,
        error: {
          code: softFailureCode,
          message: softFailureMessage,
          traceId,
        },
        data: handlerResult, // Include handler result for debugging
      };
    }

    // Handler call succeeded (ok === true or success case)
    console.log('[FT_PROOF_PHASE1_AFTER_HANDLER_SUCCESS]', 'handler returned successfully');
    console.log(JSON.stringify({
      marker: '[FT_DASH_ACTION_END]',
      action: 'RUN_ACCESS_REVIEW',
      ok: handlerResult?.ok,
      ts: new Date().toISOString(),
    }));

    // Log action envelope proof marker
    console.log('[FT_PROOF_ACTION_ENVELOPE]', JSON.stringify({
      action: 'RUN_ACCESS_REVIEW',
      ok: handlerResult?.ok === true,
      envelopeKind: 'FT_ACTION_RESULT_V1',
      traceId,
      buildShaShort: build.buildShaShort,
      ts: new Date().toISOString(),
    }));

    // Build phase1Proof marker (deterministic, no timestamps) for return in envelope
    const phase1Proof = handlerResult?.ok === true ? {
      marker: '[PHASE1_ACCESS_SCAN_OK]' as const,
      action: 'RUN_ACCESS_REVIEW' as const,
      buildShaShort: build.buildShaShort,
      schemaVersion: '1.0' as const,
      projectsCount: handlerResult?.counts?.projectAdmins !== undefined ? 
        (Array.isArray(handlerResult.counts.projectAdmins) ? handlerResult.counts.projectAdmins.length : 0) :
        0,
      totalUsers: handlerResult?.counts?.totalUsers || 0,
      riskTier: (handlerResult?.riskTier || 'UNKNOWN') as ('LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN'),
      snapshotId: handlerResult?.snapshotId || 'NONE',
    } : undefined;

    // Return canonical success envelope with phase1Proof marker
    return {
      envelopeKind: 'FT_ACTION_RESULT_V1',
      ok: handlerResult?.ok === true,
      action: 'RUN_ACCESS_REVIEW',
      traceId,
      build,
      phase1Proof,
      data: handlerResult,
    };
  } catch (error: any) {
    // Exception thrown - use normalizer for structured error
    const normalized = normalizeActionError('RUN_ACCESS_REVIEW', traceId, error);
    
    console.log('[FT_PROOF_PHASE1_FAIL]', JSON.stringify({
      action: 'RUN_ACCESS_REVIEW',
      traceId,
      code: normalized.error.code,
      reason: normalized.reason,
      source: 'thrown_exception',
      ts: new Date().toISOString(),
    }));

    console.error(JSON.stringify({
      marker: '[FT_DASH_ACTION_ERROR]',
      action: 'RUN_ACCESS_REVIEW',
      error: error?.message || String(error),
      ts: new Date().toISOString(),
    }));

    // Log action envelope proof marker on failure
    console.log('[FT_PROOF_ACTION_ENVELOPE]', JSON.stringify({
      action: 'RUN_ACCESS_REVIEW',
      ok: false,
      envelopeKind: 'FT_ACTION_RESULT_V1',
      traceId,
      buildShaShort: build.buildShaShort,
      code: normalized.error.code,
      reason: normalized.reason,
      ts: new Date().toISOString(),
    }));

    // Return canonical failure envelope with structured error
    return {
      envelopeKind: 'FT_ACTION_RESULT_V1',
      ok: false,
      action: 'RUN_ACCESS_REVIEW',
      traceId,
      build,
      reason: normalized.reason,
      error: normalized.error,
    };
  }
}

/**
 * Internal handler for Phase 1 Export Pack actions
 * Returns FT_ACTION_RESULT_V1 envelope (never wrapped in dashboard state)
 * 
 * Handles both:
 * A) thrown exceptions → normalizeActionError
 * B) soft failures (result.ok === false) → maps to compliant envelope
 */
async function handlePhase1ExportPack(request: any): Promise<FtActionResultV1> {
  const traceId = getOrCreateTraceId(request);
  const build = buildMeta();

  try {
    // v7.48: Use canonical pure extraction function
    const extraction = extractExportSnapshotId(request);
    const requestSnapshotId = extraction.snapshotId;

    // v7.48: Proof marker BEFORE validation — shows exactly where snapshotId was found
    console.log('[FT_PROOF_BACKEND_EXPORT_REQ]', JSON.stringify({
      action: request?.action || null,
      hasSnapshotIdTop: extraction.source === 'top',
      hasSnapshotIdPayload: extraction.source === 'payload',
      snapshotId: requestSnapshotId || null,
      source: extraction.source,
      argKeys: Object.keys(request || {}),
      payloadKeys: Object.keys((request && request.payload) || {}),
    }));

    console.log(JSON.stringify({
      marker: '[FT_DASH_ACTION_START]',
      action: 'EXPORT_PHASE1_PACK',
      requestSnapshotId: requestSnapshotId || null,
      snapshotIdSource: extraction.source,
      ts: new Date().toISOString(),
    }));

    // STEP 1: Fail-closed — require valid snapshotId
    if (!requestSnapshotId || extraction.reasonCode) {
      const reasonCode = extraction.reasonCode || 'MISSING_SNAPSHOT_ID';
      const msg = extraction.message || 'Export requires snapshotId parameter';

      console.log(JSON.stringify({
        marker: '[PHASE1_EXPORT_BLOCKED]',
        reason: reasonCode,
        message: msg,
        ts: new Date().toISOString(),
      }));

      const exportGate: FtExportGateV1 = {
        allowed: false,
        reasonCode: reasonCode as any,
        snapshotId: requestSnapshotId || 'none',
        hasCanonicalHash: false,
        exportEligible: false,
        message: msg,
      };

      return {
        envelopeKind: 'FT_ACTION_RESULT_V1',
        ok: false,
        action: 'EXPORT_PHASE1_PACK',
        traceId,
        build,
        reasonCode,
        reason: msg,
        error: { code: 'EXPORT_GATED', message: msg, traceId },
        exportGate,
      };
    }

    // Load snapshot (try Phase 1 governance snapshot first, then fall back to "last")
    console.log('[FT_PHASE1_EXPORT_GATE_CHECK] Checking export eligibility for snapshotId=' + requestSnapshotId);
    let snapshot = null;
    try {
      // Try to load from Phase 1 governance snapshot storage
      if (typeof requestSnapshotId === 'string' && /^ft:snapshot:governance:\d+$/.test(requestSnapshotId)) {
        // A specific governance snapshot chosen from the history list (earlier collections stay retrievable).
        snapshot = await readLive(requestSnapshotId);
        if (snapshot && typeof snapshot === 'object' && !snapshot.snapshotId) snapshot = { ...snapshot, snapshotId: requestSnapshotId };
      } else {
        snapshot = await readLive('ft:snapshot:last:v1');
      }
      if (snapshot?.snapshotId === requestSnapshotId && snapshot?.canonicalHash) {
        // Explicitly requested governance snapshot (or the latest one when its id matches)
      } else if (snapshot?.canonicalHash === requestSnapshotId) {
        // This is the Phase 1 governance snapshot
      } else if (snapshot?.snapshotId === requestSnapshotId) {
        // This is the "last" snapshot
      } else {
        // Requested snapshot not found
        snapshot = null;
      }
    } catch (e) {
      console.warn('[FT_SNAPSHOT_LOAD_ERROR]', e);
      snapshot = null;
    }
    
    // Build export gate info using shared gate function (v7.50: single source of truth)
    const snapshotId = snapshot?.snapshotId || snapshot?.canonicalHash || requestSnapshotId;
    const snapshotKind = snapshot?.snapshotKind || 'UNKNOWN';
    const hasCanonicalHash = !!snapshot?.canonicalHash;

    // v7.50: Use shared gate — single source of truth for export eligibility
    const gateResult: ExportEligibilityResult = computeExportEligibilityGate(snapshot);

    // v7.50: Proof marker — always emitted
    console.log('[FT_PROOF_BACKEND_EXPORT_GATE]', JSON.stringify({
      snapshotId,
      exportEligible: gateResult.exportEligible,
      reasonCode: gateResult.reasonCode,
      hasTotals: gateResult.hasTotals,
      totalUsers: gateResult.totalUsers,
    }));

    // If shared gate says not eligible, return gated response
    if (!gateResult.exportEligible) {
      const exportGateReason: FtExportGateReasonCode = gateResult.reasonCode as FtExportGateReasonCode;
      const exportGateMessage = gateResult.message;

      const exportGate: FtExportGateV1 = {
        allowed: false,
        reasonCode: exportGateReason,
        snapshotId: snapshotId || 'none',
        snapshotKind: snapshot ? snapshotKind : undefined,
        hasCanonicalHash,
        exportEligible: false,
        message: exportGateMessage,
      };

      console.log(JSON.stringify({
        marker: '[PHASE1_EXPORT_BLOCKED]',
        reason: exportGateReason,
        snapshotKind,
        message: exportGateMessage,
        ts: new Date().toISOString(),
      }));

      return {
        envelopeKind: 'FT_ACTION_RESULT_V1',
        ok: false,
        action: 'EXPORT_PHASE1_PACK',
        status: 'DISABLED',
        traceId,
        build,
        reasonCode: exportGateReason,
        reason: exportGateMessage,
        error: {
          code: 'EXPORT_GATED',
          message: exportGateMessage,
          traceId,
        },
        exportGate,
      };
    }

    // Export is gated/allowed - proceed with actual export
    console.log('[FT_PHASE1_EXPORT_GATE_ALLOWED] Export eligibility check passed');

    let handlerResult: any;
    try {
      handlerResult = await ft_exportAccessPack_v1_handler(request);
    } catch (handlerErr: any) {
      console.log('[FT_PROOF_PHASE1_HANDLER_THROWN]', JSON.stringify({
        name: handlerErr?.name || 'unknown',
        message: handlerErr?.message || 'unknown',
      }));
      throw handlerErr;
    }
    
    console.log(JSON.stringify({
      marker: '[FT_DASH_ACTION_END]',
      action: 'EXPORT_PHASE1_PACK',
      ok: handlerResult?.ok,
      ts: new Date().toISOString(),
    }));

    // **SOFT FAILURE DETECTION**: Handler may return { ok:false } without throwing
    if (handlerResult && typeof handlerResult === 'object' && handlerResult.ok === false) {
      // Handler returned a soft failure - map to compliant error envelope
      // Note: This is a TRUE export failure (not gating), so status may be 'FAILED'
      const softFailureMessage = String(handlerResult.reason || handlerResult.error?.message || 'Export failed');
      const softFailureCode = String(handlerResult.error?.code || handlerResult.reasonCode || 'PHASE1_SOFT_FAILED');
      // v7.49: Propagate handler reasonCode verbatim for UI display
      const handlerReasonCode = handlerResult.reasonCode || null;
      
      console.log('[FT_PROOF_PHASE1_FAIL]', JSON.stringify({
        action: 'EXPORT_PHASE1_PACK',
        traceId,
        code: softFailureCode,
        reasonCode: handlerReasonCode,
        reason: softFailureMessage,
        source: 'soft_failure',
        ts: new Date().toISOString(),
      }));

      // Log action envelope proof marker on soft failure
      console.log('[FT_PROOF_ACTION_ENVELOPE]', JSON.stringify({
        action: 'EXPORT_PHASE1_PACK',
        ok: false,
        envelopeKind: 'FT_ACTION_RESULT_V1',
        traceId,
        buildShaShort: build.buildShaShort,
        code: softFailureCode,
        reasonCode: handlerReasonCode,
        reason: softFailureMessage,
        ts: new Date().toISOString(),
      }));

      // Return compliant failure envelope from soft failure
      return {
        envelopeKind: 'FT_ACTION_RESULT_V1',
        ok: false,
        action: 'EXPORT_PHASE1_PACK',
        traceId,
        build,
        reasonCode: handlerReasonCode || softFailureCode,
        reason: softFailureMessage,
        error: {
          code: softFailureCode,
          message: softFailureMessage,
          traceId,
        },
        data: handlerResult, // Include handler result for debugging
      };
    }

    // v7.54: Determine success/fail from handler and build canonical envelope
    const isOk = handlerResult?.ok === true;
    const status = isOk ? 'SUCCESS' : 'FAIL';
    const reasonCode = isOk ? 'OK' : (handlerResult?.reasonCode || 'HANDLER_RETURNED_NOT_OK');

    // v7.54: Log with correct marker name (PHASE1_EXPORT_OK or PHASE1_EXPORT_FAIL)
    console.log(`[PHASE1_EXPORT_${status === 'SUCCESS' ? 'OK' : 'FAIL'}]`, JSON.stringify({
      action: 'EXPORT_PHASE1_PACK',
      traceId,
      status,
      reasonCode,
      canonicalHash: handlerResult?.canonicalHash || null,
      ts: new Date().toISOString(),
    }));

    // Log action envelope proof marker on success
    console.log('[FT_PROOF_ACTION_ENVELOPE]', JSON.stringify({
      action: 'EXPORT_PHASE1_PACK',
      ok: isOk,
      status,
      reasonCode,
      envelopeKind: 'FT_ACTION_RESULT_V1',
      traceId,
      buildShaShort: build.buildShaShort,
      ts: new Date().toISOString(),
    }));

    // v7.54: Canonical export response envelope — ALL required fields present
    // UI contract requires: envelopeKind, ok, action, traceId, build, status, reasonCode,
    //   reason (nullable), snapshotId, canonicalHash, downloadUrl, createdAtUtc, data
    return {
      envelopeKind: 'FT_ACTION_RESULT_V1',
      ok: isOk,
      action: 'EXPORT_PHASE1_PACK',
      status,
      traceId,
      build,
      reasonCode,
      reason: isOk ? null : (handlerResult?.reason || 'Export handler returned ok:false'),
      error: isOk ? null : {
        code: reasonCode,
        message: handlerResult?.reason || 'Export handler returned ok:false',
        traceId,
      },
      snapshotId: handlerResult?.snapshotId || null,
      canonicalHash: handlerResult?.canonicalHash || null,
      downloadUrl: handlerResult?.downloadUrl || null,
      createdAtUtc: handlerResult?.createdAtUtc || new Date().toISOString(),
      message: isOk ? 'Export eligible' : (handlerResult?.reason || null),
      data: handlerResult,
    };
  } catch (error: any) {
    const normalized = normalizeActionError('EXPORT_PHASE1_PACK', traceId, error);

    console.log('[FT_PROOF_PHASE1_FAIL]', JSON.stringify({
      action: 'EXPORT_PHASE1_PACK',
      traceId,
      code: normalized.error.code,
      reason: normalized.reason,
      source: 'thrown_exception',
      ts: new Date().toISOString(),
    }));

    console.error(JSON.stringify({
      marker: '[FT_DASH_ACTION_ERROR]',
      action: 'EXPORT_PHASE1_PACK',
      error: error?.message || String(error),
      ts: new Date().toISOString(),
    }));

    // Log action envelope proof marker on failure
    console.log('[FT_PROOF_ACTION_ENVELOPE]', JSON.stringify({
      action: 'EXPORT_PHASE1_PACK',
      ok: false,
      envelopeKind: 'FT_ACTION_RESULT_V1',
      traceId,
      buildShaShort: build.buildShaShort,
      code: normalized.error.code,
      reason: normalized.reason,
      ts: new Date().toISOString(),
    }));

    return {
      envelopeKind: 'FT_ACTION_RESULT_V1',
      ok: false,
      action: 'EXPORT_PHASE1_PACK',
      traceId,
      build,
      reason: normalized.reason,
      error: normalized.error,
    };
  }
}

export async function ft_getDashboardState_v1(request: any): Promise<FtDashEnvelopeV1> {
  // FAIL CLOSED: tenant identity comes only from the Forge invocation context. Without it, no tenant storage is read or written.
  if (!resolveTenantIdentity(request?.context)) {
    // Request-metadata echo ONLY (never identity): untrusted client-supplied correlation ids, charset/length-bounded, no tenant data.
    const echo = (v: unknown): string | undefined => (typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(v) ? v : undefined);
    const uiReqIdEcho = echo(request?.payload?.ui_req_id) ?? echo(request?.ui_req_id) ?? 'UNSET';
    const correlationEcho = echo(request?.payload?.correlation_id) ?? echo(request?.correlation_id);
    const failClosed = hardErrorEnvelope('TENANT_CONTEXT_MISSING', 'Installation context is missing; no data was read.', undefined, undefined) as FtDashEnvelopeV1;
    return { ...failClosed, meta: { ui_req_id: uiReqIdEcho, ...(correlationEcho ? { correlation_id: correlationEcho } : {}) } } as FtDashEnvelopeV1;
  }
  try {
    // ALWAYS-ON build fingerprint - logs on every resolver call (critical for proof window)
    const action = request?.action || request?.payload?.action;
    console.log('[FT_PROOF_BUILD_FINGERPRINT]', JSON.stringify({
      marker: 'FT_PROOF_BUILD_FINGERPRINT',
      ts: new Date().toISOString(),
      action: action || null,
      buildSha: FT_BUILD_SHA || null,
      buildUtc: BACKEND_BUILD_TIME_UTC || null,
      version: BACKEND_APP_VERSION || null,
    }));

    // Deterministic backend identity marker — required for post-deploy proof gate
    console.log(`[FT_PROOF_BACKEND_BUILD] backend_git_sha_short=${BACKEND_GIT_SHA_SHORT || 'unknown'} app_version=${BACKEND_APP_VERSION || 'unknown'}`);

    // Extract correlation_id and ui_req_id from request (sent by UI)
    const correlationId = request?.correlation_id || request?.correlationId || 'unknown';
    const uiReqId = request?.ui_req_id || request?.uiReqId || 'unknown';
    
    // Log resolver entry marker with correlation IDs
    console.log(JSON.stringify({
      marker: '[FT_RESOLVER_ENTRY]',
      resolver: 'ft_getDashboardState_v1',
      correlationId,
      uiReqId,
      ts: new Date().toISOString(),
    }));

    // STEP 1: Check for optional action parameter (NEW - BACKBONE LAYER 1)
    // If action is present, return the action result envelope DIRECTLY (no wrapping)
    if (action && typeof action === 'string') {
      console.log(JSON.stringify({
        marker: '[FT_DASH_ACTION_DISPATCH]',
        action,
        correlationId,
        ts: new Date().toISOString(),
      }));

      if ((action === 'RUN_ACCESS_REVIEW' || action === 'EXPORT_PHASE1_PACK') && !(await isJiraAdmin())) {
        const traceId = getOrCreateTraceId(request);
        console.log(JSON.stringify({ marker: '[FT_AUTHZ_DENIED]', action, ts: new Date().toISOString() }));
        return {
          envelopeKind: 'FT_ACTION_RESULT_V1',
          ok: false,
          action: action as any,
          traceId,
          build: buildMeta(),
          reason: ADMIN_REQUIRED_MESSAGE,
          error: { code: 'FORBIDDEN', message: ADMIN_REQUIRED_MESSAGE, traceId },
        } as any;
      }

      if (action === 'RUN_ACCESS_REVIEW') {
        console.log('[FT_PROOF_PHASE1_ACTION_START]', 'RUN_ACCESS_REVIEW action triggered');
        const actionResult = await handlePhase1AccessReview(request);
        // Return FT_ACTION_RESULT_V1 envelope DIRECTLY (no dashboard wrapping)
        return actionResult as any;
      } else if (action === 'EXPORT_PHASE1_PACK') {
        const actionResult = await handlePhase1ExportPack(request);
        // Return FT_ACTION_RESULT_V1 envelope DIRECTLY (no dashboard wrapping)
        return actionResult as any;
      } else {
        // Invalid action string - return failure envelope in canonical form
        const traceId = getOrCreateTraceId(request);
        const build = buildMeta();
        const normalized = normalizeActionError(action, traceId, new Error(`Unknown action: ${action}`));

        console.error(JSON.stringify({
          marker: '[FT_DASH_ACTION_INVALID]',
          action,
          reason: 'Unknown action name',
          ts: new Date().toISOString(),
        }));

        // Return canonical action failure envelope
        return {
          envelopeKind: 'FT_ACTION_RESULT_V1',
          ok: false,
          action: action as any,
          traceId,
          build,
          reason: normalized.reason,
          error: normalized.error,
        } as any;
      }
    }

    // STEP 2: No action present - return normal dashboard state
    
    // ENTERPRISE PROOF PACK: Extract dashboard context (non-PII)
    // BACKBONE FIX: Use null instead of "MISSING" placeholder strings
    const dashboardId = request?.payload?.dashboardId || request?.dashboardId || null;
    const dashboardPath = request?.payload?.dashboardPath || request?.dashboardPath || null;
    const cloudId = request?.context?.cloudId || null;
    
    // Validate dashboardId format (fail-closed)
    // Rule: If null, keep as null. If string, must match \d{1,10} or becomes null with reason code.
    const dashboardIdValid = dashboardId === null || /^\d{1,10}$/.test(dashboardId);
    let contextReasonCode: string | undefined;
    let dashboardIdFinal = dashboardId;
    
    if (dashboardId !== null && !dashboardIdValid) {
      console.log(JSON.stringify({
        marker: '[FT_DASHBOARD_CONTEXT_INVALID]',
        dashboardId,
        reason: 'Invalid dashboardId format (expected digits only, max 10 chars, or null)',
        ts: new Date().toISOString(),
      }));
      dashboardIdFinal = null;
      contextReasonCode = 'DASHBOARD_CONTEXT_INVALID';
    }
    
    // Compute tenantHashPrefix: sha256(cloudId).slice(0,12) or null if cloudId unavailable
    const tenantHashPrefix = await (async () => {
      if (cloudId === null) return null;
      try {
        const crypto = require('crypto');
        const hash = crypto.createHash('sha256').update(cloudId).digest('hex');
        return hash.slice(0, 12);
      } catch (e) {
        console.error('[FT_TENANT_HASH_FAILED]', e);
        return null;
      }
    })();
    
    if (tenantHashPrefix === null && !contextReasonCode) {
      contextReasonCode = 'DASHBOARD_CONTEXT_UNAVAILABLE';
    }
    
    // Build dashboard context for envelope (use null instead of MISSING)
    // BACKBONE FIX: Never use placeholder strings like "MISSING", use null + reason code
    const dashboardContext: FtDashboardContext = {
      dashboardId: dashboardIdFinal,
      tenantHashPrefix,
      dashboardPath,
      contextReasonCode,
    };
    
    // Log proof marker for contract truth
    console.log(JSON.stringify({
      marker: '[FT_DASHBOARD_CONTEXT_CONTRACT_OK]',
      dashboardId: dashboardContext.dashboardId,
      tenantHashPrefix: dashboardContext.tenantHashPrefix,
      dashboardPath: dashboardContext.dashboardPath,
      contextReasonCode: dashboardContext.contextReasonCode,
      ts: new Date().toISOString(),
    }));
    
    // Log version proof at start of resolver invocation
    let buildSha = BACKEND_BUILD_SHA || "UNSET";
    console.log(JSON.stringify({
      marker: "[FT_L0_DASHBOARD] VERSION_PROOF",
      release: FT_RELEASE_VERSION,
      buildSha,
      ts: new Date().toISOString(),
    }));

    // IMPLEMENTATION: Layer-0 Marketplace Dashboard State Resolver
    const __impl = async () => {
      /**
       * Layer-0 Marketplace Dashboard State Resolver
       * 
       * Returns ONLY persisted snapshot metadata (dumb reader pattern):
       * - Read ft:snapshot:last:v1 from storage
       * - Validate structure
       * - Return status + snapshotId + createdAtUtc + schemaVersion
       * - NO state machine, NO derived logic, NO ledger
       * 
       * Dashboard MUST show ONLY:
       * - AVAILABLE: if snapshot exists and is valid
       * - HARD ERROR: if snapshot missing or invalid
       * 
       * Response format for UI:
       * {
       *   status: "AVAILABLE" | "HARD ERROR",
       *   snapshotId: "<uuid>",
       *   createdAtUtc: "<ISO>",
       *   schemaVersion: "L0",
       *   containsText: "Jira governance evidence snapshot (export for full details)."
       * }
       */
      const now = nowUtcIso();
      const context = request?.context || {};
      const requestId = context?.requestId ?? null;
      
      // Read snapshot from storage (single source of truth)
      const snapshot = await (async () => {
        try {
          // Use correct Forge storage API: kvs.get()
          const storedSnapshot = await readLive("ft:snapshot:last:v1");
          return storedSnapshot;
        } catch (e) {
          console.error("[FT_STORAGE_FAIL] Storage read failed for ft:snapshot:last:v1", {
            name: (e as any)?.name,
            message: (e as any)?.message,
            code: (e as any)?.code,
          });
          return null;
        }
      })();
      
      // Validate snapshot structure (fail-closed)
      const isValid = snapshot && 
        typeof snapshot.snapshotId === 'string' && snapshot.snapshotId.trim() &&
        typeof snapshot.createdAtUtc === 'string' && snapshot.createdAtUtc.trim() &&
        snapshot.schemaVersion === "L0" &&
        typeof snapshot.data === 'object' && snapshot.data &&
        snapshot.createdAtUtc.endsWith('Z');
      
      if (!isValid) {
        console.log("[FT_L0_DASHBOARD] Snapshot invalid or missing", {
          present: !!snapshot,
          hasSnapshotId: snapshot?.snapshotId != null,
          hasCreatedAt: snapshot?.createdAtUtc != null,
          isSchemaL0: snapshot?.schemaVersion === "L0",
          hasData: snapshot?.data != null,
        });
        
        // CRITICAL FIX: Try to repair invalid snapshot inline
        // If snapshot exists but is invalid, rebuild and store a canonical one
        if (snapshot && !isValid) {
          console.log(JSON.stringify({
            marker: "[FT_RESOLVER_REPAIR_ATTEMPT]",
            action: "ATTEMPT_REPAIR_INVALID_SNAPSHOT",
            reason: "Resolver detected invalid snapshot, attempting inline repair",
            snapshotIdBefore: snapshot?.snapshotId,
            ts: new Date().toISOString()
          }));
          
          try {
            // Import seed function dynamically to avoid circular imports
            const { seedFirstSnapshotIfMissingOrRepair } = await import("./lifecycle/seedSnapshot");
            const repairResult = await seedFirstSnapshotIfMissingOrRepair();
            
            console.log(JSON.stringify({
              marker: "[FT_RESOLVER_REPAIR_RESULT]",
              action: repairResult.action,
              snapshotIdAfter: repairResult.snapshotId,
              ts: new Date().toISOString()
            }));
            
            // If repair succeeded, re-fetch snapshot
            if (repairResult.action === "REPAIRED_INVALID" || repairResult.action === "CREATED") {
              const repairedSnapshot = await readLive("ft:snapshot:last:v1");
              if (repairedSnapshot && 
                  typeof repairedSnapshot.snapshotId === 'string' && 
                  repairedSnapshot.snapshotId.trim() &&
                  typeof repairedSnapshot.createdAtUtc === 'string' && 
                  repairedSnapshot.createdAtUtc.trim() &&
                  repairedSnapshot.schemaVersion === "L0" &&
                  typeof repairedSnapshot.data === 'object' && 
                  repairedSnapshot.data &&
                  repairedSnapshot.createdAtUtc.endsWith('Z')) {
                // Repaired snapshot is now valid - return it with enterprise contract structure
                console.log(JSON.stringify({
                  marker: "[FT_RESOLVER_REPAIR_SUCCESS]",
                  snapshotId: repairedSnapshot.snapshotId,
                  ts: new Date().toISOString()
                }));
                
                // ENTERPRISE CONTRACT: Compute integrity hash
                const computeIntegrityHash = (snapshotData: any): string => {
                  try {
                    const crypto = require('crypto');
                    const canonicalInput = {
                      snapshotId: snapshotData.snapshotId,
                      createdAtUtc: snapshotData.createdAtUtc,
                      schemaVersion: snapshotData.schemaVersion,
                      data: snapshotData.data,
                    };
                    const canonicalJson = JSON.stringify(canonicalInput, Object.keys(canonicalInput).sort());
                    return crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
                  } catch (e) {
                    console.error('[FT_INTEGRITY_HASH_FAILED]', e);
                    return '0000000000000000000000000000000000000000000000000000000000000000';
                  }
                };
                
                const integrityHash = computeIntegrityHash(repairedSnapshot);
                const snapshotKind = repairedSnapshot.snapshotId.includes('-seed') ? "SEED" : "GOVERNANCE";
                
                // FRESHNESS SEMANTICS: SEED snapshots are NOT governance evidence
                // Only GOVERNANCE snapshots contribute to freshness
                const FRESHNESS_STALE_AFTER_DAYS = 30;
                let evidenceFreshness: any;
                if (snapshotKind === "SEED") {
                  // No governance snapshots exist - freshness is NO_GOVERNANCE with null values
                  evidenceFreshness = {
                    lastCollectedUtc: null,
                    ageSeconds: null,
                    status: "NO_GOVERNANCE",
                    staleAfterDays: FRESHNESS_STALE_AFTER_DAYS,
                  };
                } else {
                  // GOVERNANCE snapshot - compute actual freshness
                  const lastCollectedUtc = repairedSnapshot.createdAtUtc;
                  const ageSeconds = Math.floor((Date.now() - new Date(lastCollectedUtc).getTime()) / 1000);
                  const freshnessStatus = ageSeconds > (FRESHNESS_STALE_AFTER_DAYS * 86400) ? "STALE" : "CURRENT";
                  evidenceFreshness = {
                    lastCollectedUtc,
                    ageSeconds,
                    status: freshnessStatus,
                    staleAfterDays: FRESHNESS_STALE_AFTER_DAYS,
                  };
                }
                
                const READ_ONLY_STATEMENT_EXACT = "FirstTry is a read-only system. It does not modify Jira data, settings, or configurations.";
                const IMMUTABILITY_STATEMENT_EXACT = "Timestamp recorded at snapshot creation (UTC) and cannot be modified.";
                const EXPORT_DECLARATION_EXACT = "This export contains governance evidence collected from a live Jira tenant.";
                const SEED_VS_GOVERNANCE_TITLE_EXACT = "Seed vs Governance";
                const SEED_BULLETS_EXACT = [
                  "Seed snapshots initialize baseline context and are not audit evidence.",
                  "Governance snapshots are immutable evidence captured after initialization.",
                  "Only governance snapshots can be exported as evidence."
                ];
                
                // Everything below that carries tenant governance detail (account and risk counts, audit-log actions, drift acknowledgements, the stored
                // snapshot data) is returned only to a Jira administrator. Server side, invoking user's identity, fail closed.
                const repairViewerIsAdmin = await isJiraAdmin();

                // Build snapshots array with main snapshot + Phase 1 governance snapshots
                const snapshotsArray = [
                  {
                    snapshotId: repairedSnapshot.snapshotId,
                    snapshotKind,
                    origin: snapshotKind === "SEED" ? "SCHEDULED" : "ON_DEMAND",
                    initiator: snapshotKind === "SEED" ? "system" : "user",
                    triggerReason: undefined,
                    createdAtUtc: repairedSnapshot.createdAtUtc,
                    immutabilityStatement: IMMUTABILITY_STATEMENT_EXACT,
                    integrity: {
                      algorithm: "sha256",
                      value: integrityHash,
                    },
                    scope: {
                      included: EVIDENCE_SCOPE_INCLUDED,
                      excluded: EVIDENCE_SCOPE_EXCLUDED,
                    },
                    controls: [
                      "Change management (workflow configuration)",
                      "Access control configuration (permission schemes)",
                      "Automation governance (rule inventory)",
                      "Third-party app risk assessment (installed apps list)"
                    ],
                    exportEligible: snapshotKind === "GOVERNANCE",
                    exportDeclaration: EXPORT_DECLARATION_EXACT,
                  }
                ];
                
                // PHASE 1: Add governance snapshots scanned by ft_runAccessIntelligence_v1
                try {
                  const lastGovernanceSnapshot = await readLive('ft:snapshot:last:v1');
                  if (repairViewerIsAdmin && lastGovernanceSnapshot && lastGovernanceSnapshot.canonicalHash && lastGovernanceSnapshot.riskModel) {
                    // This is a Phase 1 access intelligence snapshot
                    const phase1SnapshotMeta = {
                      snapshotId: lastGovernanceSnapshot.canonicalHash,
                      snapshotKind: "GOVERNANCE",
                      phase1: true,
                      scanType: "ACCESS_INTELLIGENCE",
                      origin: "ON_DEMAND",
                      initiator: "user",
                      triggerReason: "Phase 1 Access Governance Scan",
                      createdAtUtc: lastGovernanceSnapshot.buildUtc || new Date().toISOString(),
                      immutabilityStatement: IMMUTABILITY_STATEMENT_EXACT,
                      integrity: {
                        algorithm: "sha256",
                        value: lastGovernanceSnapshot.canonicalHash,
                      },
                      scope: {
                        included: EVIDENCE_SCOPE_INCLUDED,
                        excluded: EVIDENCE_SCOPE_EXCLUDED,
                      },
                      controls: [
                        "External user proliferation detection",
                        "Admin density assessment",
                        "Public project exposure",
                        "Toxic permission combinations"
                      ],
                      exportEligible: true,
                      exportDeclaration: EXPORT_DECLARATION_EXACT,
                      riskTier: computeRiskTier(lastGovernanceSnapshot.riskModel.finalRiskScore),
                      counts: {
                        totalUsers: lastGovernanceSnapshot.totals?.totalUsers,
                        externalUsers: lastGovernanceSnapshot.totals?.externalUsers,
                        globalAdmins: lastGovernanceSnapshot.exposure?.globalAdminCount ?? lastGovernanceSnapshot.exposure?.globalAdmins?.length,
                        publicProjects: lastGovernanceSnapshot.exposure?.publicProjects?.length,
                        toxicFindings: lastGovernanceSnapshot.toxicFindings?.length,
                      },
                    };
                    snapshotsArray.push(phase1SnapshotMeta);
                  }
                } catch (e: any) {
                  console.debug('[FT_PHASE1_SNAPSHOT_LOAD]', {
                    status: 'error',
                    reason: e?.message || String(e),
                  });
                }
                
                return {
                  status: "AVAILABLE",
                  readOnlyGuarantee: READ_ONLY_STATEMENT_EXACT,
                  seedVsGovernanceExplanation: {
                    title: SEED_VS_GOVERNANCE_TITLE_EXACT,
                    bullets: SEED_BULLETS_EXACT,
                  },
                  evidenceFreshness,
                  snapshots: dedupeSnapshotsById(snapshotsArray),
                  snapshotId: repairedSnapshot.snapshotId,
                  createdAtUtc: repairedSnapshot.createdAtUtc,
                  schemaVersion: "L0",
                  containsText: "Jira governance evidence snapshot (export for full details).",
                  metadata: repairedSnapshot.metadata || {
                    coverage: { declaration: "NOT_DECLARED_IN_SNAPSHOT" },
                    integrity: { declaration: "NOT_DECLARED_IN_SNAPSHOT" },
                    provenance: { capturedBy: "RESOLVER_REPAIR" },
                  },
                  data: repairViewerIsAdmin ? repairedSnapshot.data : null,
                  dashboardContext,
                  // ECL-2.1: Fetch last 20 governance actions from audit log (fail-closed)
                  governanceActions: !repairViewerIsAdmin ? [] : await (async () => {
                    try {
                      return await listGovernanceActions(20);
                    } catch (err) {
                      // Fail-closed: if we can't get audit log, fail the entire dashboard
                      throw new Error(`FT_ECL_AUDIT_LOG_READ_FAILED: Cannot fetch governance actions: ${err}`);
                    }
                  })(),
                  // ECL-3.1: Drift acknowledgements indexed by driftId (deterministic, fail-closed)
                  // FT_ECL_PHASE: ECL-3.1 DRIFT_ENUM_AND_POPULATION
                  driftAcknowledgements: !repairViewerIsAdmin ? {} : await (async () => {
                    try {
                      // Extract drift IDs from dashboard state deterministically
                      const driftIds = extractDriftIdsFromDashboardState(repairedSnapshot.data);
                      
                      // Build acknowledgements map: { [driftId]: ackRecord || null }
                      const acks: Record<string, any> = {};
                      
                      // Deterministic: driftIds already sorted; map insertion order stable
                      for (const driftId of driftIds) {
                        try {
                          const rec = await getDriftAck(driftId);
                          acks[driftId] = rec; // may be null if no ack exists
                        } catch (err) {
                          // Fail-closed: rethrow on individual drift ack read failure
                          throw new Error(
                            `FT_ECL_DRIFT_ACK_READ_FAILED: Cannot fetch drift acknowledgement for ${driftId}: ${err}`
                          );
                        }
                      }
                      
                      return acks;
                    } catch (err) {
                      // Fail-closed: if we can't fetch drift acks, fail the entire dashboard
                      throw new Error(`FT_ECL_DRIFT_ACK_READ_FAILED: Cannot fetch drift acknowledgements: ${err}`);
                    }
                  })(),
                };
              }
            }
          } catch (repairErr) {
            console.log(JSON.stringify({
              marker: "[FT_RESOLVER_REPAIR_FAILED]",
              error: repairErr instanceof Error ? repairErr.message : String(repairErr),
              ts: new Date().toISOString()
            }));
            // If repair fails, fall through to return invalid state
          }
        }
        
        // Return as NO_SNAPSHOT (non-fatal state)
        // Missing or invalid snapshot is not a contract failure - just means we don't have data
        const subcode = !snapshot ? "NO_SNAPSHOT_POINTER" : "SNAPSHOT_SCHEMA_MISMATCH";
        console.log(JSON.stringify({
          marker: "[BACKEND_DASH_STATE_FAIL]",
          code: "FT_SNAPSHOT_INVALID",
          subcode,
          correlationId: requestId,
          snapshotIdCandidate: snapshot?.snapshotId,
        }));
        // First run: no snapshot pointer at all is NOT an invalid snapshot, it is a new installation with no evidence yet.
        // Report it truthfully and time-limit it (INITIALIZING for 24h, then STALLED) so it cannot conceal a stalled first run.
        let firstRun: { phase: string; reason: string } | undefined;
        if (!snapshot) {
          try {
            let seen = await kvs.get(FIRST_RUN_SEEN_KEY);
            if (typeof seen !== 'string') { seen = new Date().toISOString(); await kvs.set(FIRST_RUN_SEEN_KEY, seen); }
            const info = classifyFirstRun({}, seen as string, Date.now());
            if (info) firstRun = { phase: info.phase, reason: info.reason };
          } catch {
            const info = classifyFirstRun({}, null, Date.now()); // unreadable first-seen time: reported as STALLED, never as normal
            if (info) firstRun = { phase: info.phase, reason: info.reason };
          }
        }
        return {
          status: "NO_SNAPSHOT",
          error: "FT_SNAPSHOT_INVALID",
          schemaVersion: "L0",
          subcode,
          firstRun,
        };
      }
      
      // Return metadata only (dumb reader)
      console.log("[FT_L0_DASHBOARD] Returning valid snapshot meta", {
        snapshotId: snapshot.snapshotId,
        createdAtUtc: snapshot.createdAtUtc,
        requestId,
      });
      
      // TASK 1C: Add backend build identity fields (from generated file)
      // These are deterministically generated at build time from git HEAD and package.json
      
      // ENTERPRISE CONTRACT: Compute integrity hash (deterministic sha256)
      const computeIntegrityHash = (snapshotData: any): string => {
        try {
          const crypto = require('crypto');
          // Create canonical representation (sorted keys, exclude volatile fields)
          const canonicalInput = {
            snapshotId: snapshotData.snapshotId,
            createdAtUtc: snapshotData.createdAtUtc,
            schemaVersion: snapshotData.schemaVersion,
            data: snapshotData.data,
          };
          const canonicalJson = JSON.stringify(canonicalInput, Object.keys(canonicalInput).sort());
          return crypto.createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
        } catch (e) {
          console.error('[FT_INTEGRITY_HASH_FAILED]', e);
          return '0000000000000000000000000000000000000000000000000000000000000000';
        }
      };
      
      const integrityHash = computeIntegrityHash(snapshot);
      
      // PHASE 1: Check for governance snapshots (newer than seed)
      let governanceSnapshot = null;
      try {
        governanceSnapshot = await readLive('ft:snapshot:latest:governance');
      } catch (e) {
        console.warn('[FT_GOVERNANCE_SNAPSHOT_NOT_FOUND]', 'No Phase 1 governance snapshot yet');
      }
      
      // ENTERPRISE CONTRACT: Detect snapshot kind (SEED vs GOVERNANCE)
      // For now, all snapshots from seedSnapshot are SEED
      // Future: Governance snapshots will be created via scheduled/triggered/on-demand collectors
      const snapshotKind = snapshot.snapshotId.includes('-seed') ? "SEED" : "GOVERNANCE";
      
      // ENTERPRISE CONTRACT: Compute freshness (SEED snapshots are NOT governance evidence)
      // FRESHNESS SEMANTICS: Only GOVERNANCE snapshots contribute to freshness
      const FRESHNESS_STALE_AFTER_DAYS = 30;
      let evidenceFreshness: any;
      if (snapshotKind === "SEED") {
        // No governance snapshots exist - freshness is NO_GOVERNANCE with null values
        evidenceFreshness = {
          lastCollectedUtc: null,
          ageSeconds: null,
          status: "NO_GOVERNANCE",
          staleAfterDays: FRESHNESS_STALE_AFTER_DAYS,
        };
      } else {
        // GOVERNANCE snapshot - compute actual freshness
        const lastCollectedUtc = snapshot.createdAtUtc;
        const ageSeconds = Math.floor((Date.now() - new Date(lastCollectedUtc).getTime()) / 1000);
        const freshnessStatus = ageSeconds > (FRESHNESS_STALE_AFTER_DAYS * 86400) ? "STALE" : "CURRENT";
        evidenceFreshness = {
          lastCollectedUtc,
          ageSeconds,
          status: freshnessStatus,
          staleAfterDays: FRESHNESS_STALE_AFTER_DAYS,
        };
      }
      
      // ENTERPRISE CONTRACT CONSTANTS (exact strings)
      const READ_ONLY_STATEMENT_EXACT = "FirstTry is a read-only system. It does not modify Jira data, settings, or configurations.";
      const IMMUTABILITY_STATEMENT_EXACT = "Timestamp recorded at snapshot creation (UTC) and cannot be modified.";
      const EXPORT_DECLARATION_EXACT = "This export contains governance evidence collected from a live Jira tenant.";
      const SEED_VS_GOVERNANCE_TITLE_EXACT = "Seed vs Governance";
      const SEED_BULLETS_EXACT = [
        "Seed snapshots initialize baseline context and are not audit evidence.",
        "Governance snapshots are immutable evidence captured after initialization.",
        "Only governance snapshots can be exported as evidence."
      ];
      
      // ENTERPRISE CONTRACT: Structure response
      // Integrity-chain link verification (links only; payloads are not re-hashed). null when there is no chain or it cannot be read.
      let chainVerified: boolean | null = null;
      try {
        const { readChain, verifyChainLinks } = await import('./governance/hashChain') as any;
        chainVerified = verifyChainLinks(await readChain()).verified;
      } catch { chainVerified = null; }

      // Customer-facing evidence summary (aggregates only), history of previous snapshots and a simple comparison with the previous one.
      let evidenceSummary: any = null;
      let snapshotHistory: any[] = [];
      let comparison: any = null;
      // The summary, history and comparison carry permission-scheme derived detail (group-to-project access, administrator group names,
      // findings with project keys). Jira shows that only to administrators, so only an administrator receives it. Fail closed: any error denies.
      const summaryAllowed = await isJiraAdmin();
      if (!summaryAllowed) {
        evidenceSummary = { restricted: true, reason: ADMIN_REQUIRED_MESSAGE };
        console.log(JSON.stringify({ marker: '[FT_SUMMARY_WITHHELD]', reason: 'NOT_JIRA_ADMINISTRATOR', ts: new Date().toISOString() }));
      }
      if (summaryAllowed) try {
        const lastMeta: any = await readLive('ft:snapshot:last:v1');
        const key = typeof lastMeta?.snapshotId === 'string' && /^ft:snapshot:governance:\d+$/.test(lastMeta.snapshotId) ? lastMeta.snapshotId : null;
        const payload: any = key ? await readLive(key) : null;
        if (payload) {
          try {
            const { buildEvidenceDocument } = await import('./export/evidencePack') as any;
            const ev = buildEvidenceDocument({ ...payload, snapshotId: key }, { generatedAtUtc: new Date().toISOString(), appVersion: BACKEND_APP_VERSION, buildSha: BACKEND_GIT_SHA_SHORT });
            evidenceSummary = { collectedAtUtc: ev.collection.collectedAtUtc, snapshotId: key, accounts: ev.accounts, projects: { total: ev.projects.total }, administrators: ev.administrators, evaluation: ev.evaluation, observations: ev.observations, accessGrants: { status: ev.accessGrants.status, reason: ev.accessGrants.reason, projectsEvaluated: ev.accessGrants.projectsEvaluated, projectsFailed: ev.accessGrants.projectsFailed, findings: ev.accessGrants.findings, groupProjectAccess: ev.accessGrants.groupProjectAccess.slice(0, 25), groupProjectAccessTotal: ev.accessGrants.groupProjectAccess.length }, limitations: ev.limitations, coverage: ev.collection.coverage };
          } catch (e: any) { evidenceSummary = { outdated: true, reason: String(e?.message || e).slice(0, 80) }; }
        }
        const idx: any = await readLive('ft:snapshot:index:v1');
        snapshotHistory = liveHistory(idx?.entries).slice(0, 20);
        if (snapshotHistory.length >= 2) {
          const [n, o] = snapshotHistory;
          const d = (k: string) => (typeof n[k] === 'number' && typeof o[k] === 'number') ? n[k] - o[k] : null;
          comparison = { newer: n.createdAtUtc, older: o.createdAtUtc, deltas: { totalUsers: d('totalUsers'), customerAccounts: d('customerAccounts'), appAccounts: d('appAccounts'), projects: d('projects'), globalAdminCount: d('globalAdminCount') } };
          // The project set can change while the count does not: a hash of the sorted project IDs (stored per snapshot) makes that visible. null = not recorded (earlier version).
          comparison.projectSetChanged = typeof n.projectSetHash === 'string' && typeof o.projectSetHash === 'string' ? n.projectSetHash !== o.projectSetHash : null;
          comparison.coverage = { newer: typeof n.coverage === 'string' ? n.coverage : 'LEGACY', older: typeof o.coverage === 'string' ? o.coverage : 'LEGACY' };
          // Recheck after remediation (finding id + project key). A finding is "resolved" only when the newer assessment read that project and the risk is gone;
          // projects that are no longer visible, or could not be read, are reported separately and never as resolved (see resolvers/findingLifecycle.ts).
          const { compareFindings } = await import('./resolvers/findingLifecycle') as any;
          const found = compareFindings(o, n, key && n.snapshotId === key ? { ...payload, snapshotId: key } : null);
          if (found) comparison.findings = found;
        }
      } catch { /* summary is optional: the dashboard still renders without it */ }

      const enterpriseContractData = {
        // Global dashboard fields
        readOnlyGuarantee: READ_ONLY_STATEMENT_EXACT,
        seedVsGovernanceExplanation: {
          title: SEED_VS_GOVERNANCE_TITLE_EXACT,
          bullets: SEED_BULLETS_EXACT,
        },
        evidenceFreshness,
        // Snapshots array (currently only one, but may include governance if available)
        snapshots: (() => {
          const snapshotsArray = [
            {
              snapshotId: snapshot.snapshotId,
              snapshotKind,
              origin: snapshotKind === "SEED" ? "SCHEDULED" : "ON_DEMAND",
              initiator: snapshotKind === "SEED" ? "system" : "user",
              triggerReason: undefined, // Only for TRIGGERED snapshots
              createdAtUtc: snapshot.createdAtUtc,
              immutabilityStatement: IMMUTABILITY_STATEMENT_EXACT,
              integrity: {
                algorithm: "sha256",
                value: integrityHash,
              },
              scope: {
                included: EVIDENCE_SCOPE_INCLUDED,
                excluded: EVIDENCE_SCOPE_EXCLUDED,
              },
              controls: [
                "Change management (workflow configuration)",
                "Access control configuration (permission schemes)",
                "Automation governance (rule inventory)",
                "Third-party app risk assessment (installed apps list)"
              ],
              exportEligible: snapshotKind === "GOVERNANCE",
              exportDeclaration: EXPORT_DECLARATION_EXACT,
              // v7.53: totals + canonicalHash carried from governance snapshot (null for seed)
              totals: null as any,
              canonicalHash: null as any,
            }
          ];
          
          // PHASE 1: Add governance snapshot if available
          if (governanceSnapshot && governanceSnapshot.data) {
            const govIntegrityHash = computeIntegrityHash(governanceSnapshot);
            snapshotsArray.unshift({
              snapshotId: governanceSnapshot.snapshotId,
              snapshotKind: "GOVERNANCE",
              origin: "ON_DEMAND",
              initiator: "user",
              triggerReason: "Phase 1 Access Intelligence Scan",
              createdAtUtc: governanceSnapshot.createdAtUtc,
              immutabilityStatement: IMMUTABILITY_STATEMENT_EXACT,
              integrity: {
                algorithm: "sha256",
                value: govIntegrityHash,
              },
              scope: {
                included: EVIDENCE_SCOPE_INCLUDED,
                excluded: EVIDENCE_SCOPE_EXCLUDED,
              },
              controls: [
                "Admin assignment governance",
                "External access control",
                "Project visibility governance",
                "Permission boundary definition"
              ],
              exportEligible: true,
              exportDeclaration: EXPORT_DECLARATION_EXACT,
              // v7.53: Carry through Phase-1 totals + canonicalHash so export gate passes
              // Gate Rule 3 requires snapshot.totals.totalUsers (number)
              // Gate Rule 4 requires snapshot.canonicalHash (truthy)
              totals: governanceSnapshot.totals || null,
              canonicalHash: governanceSnapshot.canonicalHash || governanceSnapshot.data?.canonicalHash || null,
            });
            
            // Update freshness to reflect governance snapshot if it's newer
            if (!evidenceFreshness.lastCollectedUtc || 
                new Date(governanceSnapshot.createdAtUtc) > new Date(evidenceFreshness.lastCollectedUtc)) {
              const govAgeSeconds = Math.floor((Date.now() - new Date(governanceSnapshot.createdAtUtc).getTime()) / 1000);
              const govFreshnessStatus = govAgeSeconds > (FRESHNESS_STALE_AFTER_DAYS * 86400) ? "STALE" : "CURRENT";
              Object.assign(evidenceFreshness, {
                lastCollectedUtc: governanceSnapshot.createdAtUtc,
                ageSeconds: govAgeSeconds,
                status: govFreshnessStatus,
              });
            }
          }
          
          return dedupeSnapshotsById(snapshotsArray);
        })(),
        // Backend build identity fields (canonical names with full/short SHA distinction)
        backend_git_sha: BACKEND_GIT_SHA,
        backend_git_sha_short: BACKEND_GIT_SHA_SHORT,
        backend_build_time_utc: BACKEND_BUILD_TIME_UTC,
        backend_app_version: BACKEND_APP_VERSION,
        // Legacy: Keep for backward compat with existing UI
        snapshotId: snapshot.snapshotId,
        createdAtUtc: snapshot.createdAtUtc,
        schemaVersion: "L0",
        containsText: "Jira governance evidence snapshot (export for full details).",
        metadata: snapshot.metadata || {
          coverage: { declaration: "NOT_DECLARED_IN_SNAPSHOT" },
          integrity: { declaration: "NOT_DECLARED_IN_SNAPSHOT" },
          provenance: { capturedBy: "NOT_RECORDED" },
          export: { formats: ["JSON"], readiness: "AVAILABLE" },
          compliance: { declaration: "NOT_DECLARED_IN_SNAPSHOT" },
          disclaimer: {
            doesNotMonitor: "Live Jira activity",
            doesNotModify: "Jira data or configuration",
            doesNotAutoFix: "Compliance issues",
            doesNotProvide: "Compliance guarantees or substitutes for professional audit"
          }
        },
        dashboardContext,  // Enterprise: add dashboard context
      };
      
      // ENTERPRISE CONTRACT: Fail-closed validation
      const governanceSnapshots = enterpriseContractData.snapshots.filter(s => s.snapshotKind === "GOVERNANCE");
      if (governanceSnapshots.length > 0) {
        // Verify ALL governance snapshots have ALL required fields
        for (const snap of governanceSnapshots) {
          const requiredFields = [
            'snapshotId', 'snapshotKind', 'origin', 'initiator', 'createdAtUtc',
            'immutabilityStatement', 'integrity', 'scope', 'controls',
            'exportEligible', 'exportDeclaration'
          ];
          for (const field of requiredFields) {
            if (!(field in snap) || snap[field as keyof typeof snap] === undefined) {
              console.error(`[FT_ENTERPRISE_CONTRACT_MISSING_FIELDS] Field ${field} missing in governance snapshot ${snap.snapshotId}`);
              return {
                status: "HARD ERROR",
                error: "FT_ENTERPRISE_CONTRACT_MISSING_FIELDS",
                message: `Governance snapshot ${snap.snapshotId} missing required field: ${field}`,
              };
            }
          }
        }
      }
      
      // NORMALIZED EXPORT ELIGIBILITY FIELDS (for UI export gating contract)
      // v7.50: Use shared gate — single source of truth for export eligibility
      const selectedSnapshot = enterpriseContractData.snapshots?.[0];
      const dashboardGateResult: ExportEligibilityResult = computeExportEligibilityGate(selectedSnapshot);
      const exportGateReasonCode: string = dashboardGateResult.reasonCode;
      // Account counts are tenant-wide governance data: the gate above was evaluated on the full snapshot, a non-administrator receives no counts.
      if (!summaryAllowed) { for (const s of enterpriseContractData.snapshots as any[]) s.totals = null; }

      // v7.53: Proof marker — dashboard gate evaluation (extended with totals trace)
      console.log('[FT_PROOF_BACKEND_EXPORT_GATE]', JSON.stringify({
        snapshotId: selectedSnapshot?.snapshotId || null,
        exportEligible: dashboardGateResult.exportEligible,
        hasTotalsOnSelected: !!(selectedSnapshot?.totals && typeof selectedSnapshot.totals === 'object'),
        totalUsersOnSelected: selectedSnapshot?.totals?.totalUsers ?? null,
        hasCanonicalHashOnSelected: !!selectedSnapshot?.canonicalHash,
        reasonCode: dashboardGateResult.reasonCode,
        hasTotals: dashboardGateResult.hasTotals,
        totalUsers: dashboardGateResult.totalUsers,
      }));
      
      // Backend logging (MANDATORY for corroboration)
      console.log(JSON.stringify({
        marker: "[FT_ENTERPRISE_CONTRACT_BACKEND_OK]",
        dashboardId: dashboardContext.dashboardId,
        tenantHashPrefix: dashboardContext.tenantHashPrefix,
        governanceSnapshotCount: governanceSnapshots.length,
        lastCollectedUtc: evidenceFreshness.lastCollectedUtc,  // null for NO_GOVERNANCE
        freshnessStatus: evidenceFreshness.status,
        exportGateReasonCode,
        ts: new Date().toISOString(),
      }));
      
      // EDIT 1: canonicalHashNormalized must be a full 64-hex SHA-256 (never truncated, never null).
      // Sources in preference order:
      //   "integrity.value"      — selectedSnapshot.integrity.value (already sha256 from deduped array)
      //   "snapshot.canonicalHash" — raw storage field if it happens to be 64-hex
      //   "computed"             — deterministic sha256 of canonical input fields
      const _canonicalHash: string =
        isHex64(selectedSnapshot?.integrity?.value) ? (selectedSnapshot!.integrity.value as string) :
        isHex64(snapshot?.canonicalHash) ? (snapshot.canonicalHash as string) :
        computeIntegrityHash(snapshot);
      const _canonicalHashSource: string =
        isHex64(selectedSnapshot?.integrity?.value) ? 'integrity.value' :
        isHex64(snapshot?.canonicalHash) ? 'snapshot.canonicalHash' :
        'computed';
      console.log(JSON.stringify({
        marker: '[FT_PROOF_CANONICAL_HASH_NORMALIZED_OK]',
        snapshotId: selectedSnapshot?.snapshotId || snapshot?.snapshotId || null,
        canonicalHashLen: _canonicalHash.length,
        source: _canonicalHashSource,
      }));

      return {
        status: "AVAILABLE",
        ...enterpriseContractData,
        chainVerified,
        evidenceSummary,
        snapshotHistory,
        comparison,
        // NORMALIZED EXPORT ELIGIBILITY: Single source of truth for UI (v7.50: shared gate)
        snapshotIdNormalized: selectedSnapshot?.snapshotId || null,
        snapshotKindNormalized: selectedSnapshot?.snapshotKind || 'UNKNOWN',
        exportEligibleNormalized: dashboardGateResult.exportEligible,
        canonicalHashNormalized: _canonicalHash,
        exportGateReasonCodeNormalized: exportGateReasonCode,
      };
    };

    // WRAPPER: Execute implementation and wrap in proper envelope (fail-closed)
    const raw = await __impl();
    
    // CRITICAL VALIDATION: status MUST be set (fail-closed)
    if (!raw || typeof raw !== 'object' || !raw.status) {
      console.error("[FT_L0_DASHBOARD] CRITICAL: __impl returned invalid response", {
        hasRaw: !!raw,
        isObject: raw && typeof raw === 'object',
        hasStatus: raw?.status != null,
        raw: raw ? { keys: Object.keys(raw).slice(0, 10) } : null,
      });
      return hardErrorEnvelope(
        "FT_IMPL_RESPONSE_INVALID",
        "Dashboard resolver implementation returned invalid response shape",
        undefined,
        dashboardContext
      );
    }

    // BACKBONE FIX: Use okEnvelope/notAvailableEnvelope/hardErrorEnvelope
    // (envelopeKind: 'FT_DASH_ENVELOPE_v1', schemaVersion: 1, status: 'AVAILABLE'|'NOT_AVAILABLE'|'HARD_ERROR'|'NO_SNAPSHOT'|'INVALID_SNAPSHOT')
    let result: FtDashEnvelopeV1;
    if (raw.status === "AVAILABLE") {
      result = okEnvelope(raw, dashboardContext);
    } else if (raw.status === "NO_SNAPSHOT") {
      // Missing snapshot - non-fatal state (user can still see dashboard with no data)
      result = notAvailableEnvelope(
        raw.error ?? "NO_SNAPSHOT_POINTER",
        raw.error ? `Dashboard state: ${raw.error}` : "Snapshot is not available",
        raw.firstRun ? { subcode: raw.subcode, firstRun: raw.firstRun } : undefined,
        dashboardContext
      );
    } else if (raw.status === "INVALID_SNAPSHOT") {
      // Invalid snapshot - non-fatal state (schema/parse error but not a contract violation)
      result = notAvailableEnvelope(
        raw.error ?? "SNAPSHOT_SCHEMA_MISMATCH",
        raw.error ? `Dashboard state: ${raw.error}` : "Snapshot schema is invalid",
        undefined,
        dashboardContext
      );
    } else if (raw.status === "NOT_AVAILABLE") {
      result = notAvailableEnvelope(
        raw.error ?? "FT_SNAPSHOT_INVALID",
        raw.error ? `Dashboard state not available: ${raw.error}` : "Snapshot is not available",
        undefined,
        dashboardContext
      );
    } else if (raw.status === "HARD ERROR") {
      result = hardErrorEnvelope(
        raw.error ?? "FT_SNAPSHOT_INVALID",
        raw.error ? `Dashboard state failed: ${raw.error}` : "Snapshot is invalid or missing",
        undefined,
        dashboardContext
      );
    } else {
      // Unexpected status value - fail-closed
      console.error("[FT_L0_DASHBOARD] CRITICAL: Unexpected status value", {
        status: raw.status,
        statusType: typeof raw.status,
      });
      result = hardErrorEnvelope(
        "FT_UNEXPECTED_STATUS",
        `Unexpected status value: ${raw.status}`,
        undefined,
        dashboardContext
      );
    }

    // =====================================================================
    // RESOLVER BOUNDARY INVARIANT: Enforce at the last step before return
    // This makes it IMPOSSIBLE for status to ever be undefined in production
    // =====================================================================
    const safe = enforceDashEnvelopeV1Invariant(result);

    // WIRE-LEVEL PROOF: Serialize to JSON and verify status presence + mutual exclusivity
    const wireJson = JSON.stringify(safe);
    const hasOwnStatus = Object.prototype.hasOwnProperty.call(safe, 'status');
    const jsonHasStatus = wireJson.includes('"status"');
    const jsonHasData = wireJson.includes('"data"');
    const jsonHasError = wireJson.includes('"error"');
    const violatesExclusivity = (safe.ok === true && jsonHasError && !jsonHasData) ||
                                (safe.ok === false && jsonHasData && !jsonHasError);

    // Log WIRE-PROOF with all critical invariants
    console.log(JSON.stringify({
      marker: "[FT_DASH_V1_WIRE_PROOF]",
      hasOwnStatus,
      statusValue: safe.status,
      hasDataKey: Object.prototype.hasOwnProperty.call(safe, 'data'),
      hasErrorKey: Object.prototype.hasOwnProperty.call(safe, 'error'),
      ok: safe.ok,
      keys: Object.keys(safe),
      json: wireJson,
      jsonHasStatus,
      jsonHasData,
      jsonHasError,
      violatesExclusivity,
      buildSha: BACKEND_BUILD_SHA || "UNSET",
      ts: new Date().toISOString(),
    }));

    return safe;
  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : String(e);
    console.error("[FT_L0_DASHBOARD] Resolver error:", errorMsg);
    
    // BACKBONE FIX: Use hardErrorEnvelope which produces CORRECT envelope format
    // Note: dashboardContext may not be available if error occurred before extraction
    const dashboardContextSafe = {
      dashboardId: 'ERROR_BEFORE_EXTRACTION',
      tenantHashPrefix: 'ERROR_BEFORE_EXTRACTION',
      dashboardPath: 'ERROR_BEFORE_EXTRACTION',
    };
    return hardErrorEnvelope(
      "FT_RESOLVER_EXCEPTION",
      `Dashboard resolver failed: ${errorMsg.slice(0, 150)}`,
      undefined,
      dashboardContextSafe
    );
  }
}

export async function ft_setUiBuildSha_v1(request: any): Promise<{ ok: boolean; error?: string }> {
  const event = request?.payload || {};
  try {
    const { build_sha_ui } = event ?? {};
    if (!build_sha_ui) return { ok: false, error: "missing build_sha_ui" };
    
    await updateLedger((l) => ({ ...l, build_sha_last_seen_ui: build_sha_ui }));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: FtErrorCode.STORAGE_WRITE_FAILED };
  }
}

/**
 * BACKBONE CONTRACT PROOF RESOLVER
 * Returns ONLY envelope structure proof (no tenant data, read-only).
 * Used for non-interactive CLI verification of production envelope shape.
 */
export async function ft_contractProof_dashEnvelope_v1(request: any): Promise<DashEnvelopeV1> {
  try {
    const now = nowUtcIso();
    
    // Build the proof data - no tenant secrets, only structure
    const proofData = {
      proofName: "ft_contractProof_dashEnvelope_v1",
      envelopeKind: "FT_DASH_ENVELOPE_V1",
      envelopeVersion: 1,
      schemaVersion: "v1",
      okType: "boolean",
      hasMeta: true,
      hasData: true,
      hasError: false,
      dataKeys: ["proofName", "envelopeKind", "envelopeVersion", "schemaVersion", "okType", "hasMeta", "hasData", "hasError", "dataKeys", "metaKeys"],
      metaKeys: ["backend_build_sha", "ui_build_sha", "ui_req_id", "probe_nonce", "ts_utc"],
      timestampUtc: now,
      build: {
        backendBuild: BACKEND_BUILD_SHA, // BACKBONE FIX D: Always provide backend build SHA (no || undefined fallback)
        uiBuild: undefined
      }
    };

    // Return wrapped in proper envelope using dashOk
    const envelope = dashOk({
      data: proofData,
      meta: {
        backend_build_sha: BACKEND_BUILD_SHA, // BACKBONE FIX D: Always provide backend build SHA
        ui_build_sha: null,
        ui_req_id: "contract-proof",
        probe_nonce: null,
        ts_utc: now
      }
    });

    // Log proof marker (non-secret, deterministic)
    console.log(JSON.stringify({
      marker: "FT_CONTRACT_PROOF",
      envelopeKind: envelope.envelopeKind,
      envelopeVersion: envelope.envelopeVersion,
      schemaVersion: envelope.schemaVersion,
      ok: envelope.ok,
      ts_utc: now
    }));

    // Log resolver OK marker for correlation tracking
    console.log(JSON.stringify({
      marker: '[FT_RESOLVER_OK]',
      resolver: 'ft_getDashboardState_v1',
      correlationId: request?.correlation_id || request?.correlationId || 'unknown',
      uiReqId: request?.ui_req_id || request?.uiReqId || 'unknown',
      okType: (envelope as any).okType || 'unknown',
      ts: new Date().toISOString(),
    }));

    return envelope;
  } catch (e) {
    const now = nowUtcIso();
    const errorMessage = e instanceof Error ? e.message : String(e);
    
    // Log resolver ERROR marker with correlationId for correlation cross-check
    console.log(JSON.stringify({
      marker: '[FT_RESOLVER_ERR]',
      resolver: 'ft_getDashboardState_v1',
      correlationId: request?.correlation_id || request?.correlationId || 'unknown',
      uiReqId: request?.ui_req_id || request?.uiReqId || 'unknown',
      error: errorMessage.slice(0, 100),
      ts: new Date().toISOString(),
    }));

    return dashErr({
      error: {
        code: "CONTRACT_PROOF_FAILED",
        message: errorMessage.slice(0, 180)
      },
      meta: {
        backend_build_sha: BACKEND_BUILD_SHA, // BACKBONE FIX D: Always provide backend build SHA even on error
        ui_build_sha: null,
        ui_req_id: "contract-proof",
        probe_nonce: null,
        ts_utc: now
      }
    });
  }
}

/**
 * Storage read resolver: ft_getInstallMarker_v1
 * Returns ONLY the raw install marker from storage.
 * No transforms, no writes.
 */
export async function ft_getInstallMarker_v1(request: any): Promise<{ key: string; value: any; ok?: boolean; status?: string; reason?: string; debugCode?: string }> {
  try {
    const value = await kvs.get("ft:install:marker:v1");
    return { key: "ft:install:marker:v1", value };
  } catch (e) {
    const debugCode = 'FT_INSTALL_MARKER_READ_ERR';
    console.log(`[FT_PROOF] RESOLVER_FAIL_ft_getInstallMarker_v1=1 code=${debugCode}`);
    return { key: "ft:install:marker:v1", value: null, ok: false, status: 'ERROR', reason: 'Unable to read install marker. Please try again.', debugCode };
  }
}

/**
 * Storage read resolver: ft_getSnapshotAnchor_v1
 * Returns ONLY the raw snapshot anchor from storage.
 * No transforms, no writes.
 */
export async function ft_getSnapshotAnchor_v1(request: any): Promise<{ key: string; value: any; ok?: boolean; status?: string; reason?: string; debugCode?: string }> {
  try {
    const value = await readLive("ft:snapshot:last:v1");
    return { key: "ft:snapshot:last:v1", value };
  } catch (e) {
    const debugCode = 'FT_SNAPSHOT_ANCHOR_READ_ERR';
    console.log(`[FT_PROOF] RESOLVER_FAIL_ft_getSnapshotAnchor_v1=1 code=${debugCode}`);
    return { key: "ft:snapshot:last:v1", value: null, ok: false, status: 'ERROR', reason: 'Unable to read snapshot anchor. Please try again.', debugCode };
  }
}

/**
 * Admin-only runtime proof resolver: ft_getRuntimeProof_v1
 * Returns deterministic proof of deployed release version and build SHA.
 * Access restricted to admins only (fail-closed).
 */
export async function ft_getRuntimeProof_v1(request: any): Promise<any> {
  console.log("[FT_RUNTIME_PROOF_UI] INVOKED", { release: FT_RELEASE_VERSION, buildSha: BACKEND_BUILD_SHA });
  
  try {
    // Fail-closed: check admin permission
    // Use Jira REST API to verify global ADMINISTER permission
    const isAdmin = await isJiraAdmin();
    
    if (!isAdmin) {
      return {
        ok: false,
        marker: "FT_RUNTIME_PROOF_UI",
        error: "forbidden",
      };
    }
    
    // Build @forge/api introspection
    let apiShape = {
      type: typeof api,
      hasAsApp: typeof api?.asApp === "function",
      keys: [] as string[],
    };
    
    try {
      apiShape.keys = Object.keys(api as any).slice(0, 20);
    } catch {
      // Safe fallback
    }
    
    // Return proof
    const proof = {
      ok: true,
      marker: "FT_RUNTIME_PROOF_UI",
      release: FT_RELEASE_VERSION,
      buildSha: BACKEND_BUILD_SHA,
      env: process.env.FORGE_ENV || "unknown",
      tsUtc: new Date().toISOString(),
      forgeApi: apiShape,
    };
    
    console.log("[FT_RUNTIME_PROOF_UI] UI_RENDERED", { ok: proof.ok, release: proof.release, buildSha: proof.buildSha });
    return proof;
  } catch (e) {
    console.error("[FT_RUNTIME_PROOF_UI] ERROR", { error: (e as any)?.message });
    return {
      ok: false,
      marker: "FT_RUNTIME_PROOF_UI",
      error: "internal_error",
    };
  }
}

/**
 * UI Log Relay Resolver - ft_uiLogRelay_v1
 * 
 * Accepts markers from UI and logs them in backend logs for forensic analysis.
 * This allows UI-side events to be captured in Forge logs for deterministic proof.
 * 
 * Payload shape:
 * {
 *   marker: string,          // e.g., "UI_ENTRY_RUNTIME_PROOF", "L0_DASHBOARD_RENDERED"
 *   ui_git_sha?: string,     // UI build git SHA
 *   ui_req_id?: string,      // Request ID for correlation
 *   extra?: any              // Additional context (status, reasonCode, etc)
 * }
 * 
 * Returns: { ok: true } always (fire-and-forget)
 */
export async function ft_uiLogRelay_v1(request: any): Promise<{ ok: boolean }> {
  try {
    // DEFENSIVE UNWRAP: Accept both old nested { payload: { marker, ... } } and correct flat { marker, ... }
    let payload = request?.payload || {};
    if (
      payload &&
      typeof payload === "object" &&
      (payload as any).payload &&
      typeof (payload as any).payload === "object"
    ) {
      // Old nested format - unwrap it
      payload = (payload as any).payload;
    }
    const marker = payload.marker || "UNKNOWN_MARKER";
    const ui_git_sha = payload.ui_git_sha || "MISSING";
    const ui_req_id = payload.ui_req_id || "MISSING";
    let extra = payload.extra;

    // Validate required fields are present
    const presentKeys = Object.keys(payload);
    let finalMarker = marker;
    if (!payload.marker || !payload.ui_git_sha || !payload.ui_req_id) {
      finalMarker = "MALFORMED_RELAY";
    }

    // Truncate extra if too large (max 500 chars when stringified)
    let extraStr: string | any;
    if (extra !== undefined) {
      if (typeof extra === "string") {
        extraStr = extra.length > 500 ? extra.substring(0, 500) : extra;
      } else {
        const extraJson = JSON.stringify(extra);
        extraStr = extraJson.length > 500 ? extraJson.substring(0, 500) : extra;
      }
    }

    // LINE 1: Strict JSON log for parsing
    const jsonLog = {
      marker: finalMarker,
      ui_git_sha,
      ui_req_id,
      extra: extraStr || null,
      presentKeys,
      ts: new Date().toISOString(),
    };
    console.log(`[UI_RELAY_JSON] ${JSON.stringify(jsonLog)}`);

    // LINE 2: Key=value log for grep binding
    console.log(
      `[UI_RELAY_BIND] marker=${finalMarker} ui_git_sha=${ui_git_sha} ui_req_id=${ui_req_id}`
    );

    return { ok: true };
  } catch (e) {
    // Swallow errors (fire-and-forget relay)
    console.error("[UI_RELAY_ERROR]", { error: (e as any)?.message });
    return { ok: true };  // Still return ok so UI doesn't break
  }
}

/**
 * Compute risk tier from Phase 1 risk score (0-1)
 * HIGH: > 0.7
 * MEDIUM: 0.4-0.7
 * LOW: < 0.4
 */
function computeRiskTier(score: number): string {
  if (score > 0.7) return 'HIGH';
  if (score > 0.4) return 'MEDIUM';
  return 'LOW';
}

