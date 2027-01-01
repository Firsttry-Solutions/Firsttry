/**
 * FirstTry: Audit Evidence for Jira - Main Entrypoint
 * 
 * This module is bundled by Vite and served in the Forge gadget iframe.
 * @forge/bridge is bundled with the gadget and provides invoke() for resolver calls.
 */

// v7.44: Served-bundle canary — proves which UI bundle is actually loaded in browser
console.log('[FT_SERVED_BUNDLE_CANARY]', 'FT_SERVED_BUNDLE_CANARY__2f77da01__20260221T111520Z');

// ============================================================================
// CSP VIOLATION LISTENER (INIT FIRST - must run before any other code)
// ============================================================================
import { errorFields, safeToken } from './uiSafeLog';
import { mountMigrationReadiness } from './migrationReadiness';
import { bootAuditorEntryIfApplicable } from './governance/auditorEntry';
import { safeHref, safeAssetName } from './safeHref';
import { initCSPViolationListener } from "./cspViolationListener";
initCSPViolationListener();

// ============================================================================
// UI ERROR CAPTURE (INIT SECOND - captures errors early)
// ============================================================================
import { initUIErrorCapture } from "./uiErrorCapture";
initUIErrorCapture();
console.log("[UI_ERROR_CAPTURE_BOOT] ok");

// ============================================================================
// CORRELATION ID SETUP (STABLE PER PAGE-LOAD)
// CRITICAL: This MUST be the single source of truth for triage pack exports.
// window.__FT_CORRELATION_ID is read by DevTools export and backend correlation.
// ============================================================================

/**
 * Ensures window.__FT_CORRELATION_ID is set and returns it deterministically.
 * - Reuses existing ID if already set (non-empty string)
 * - Otherwise generates: correlation_<timestamp>_<random>
 * - Always persists to window global
 * - Returns the persistent ID
 */
function ensureCorrelationId(): string {
  const existing = (window as any).__FT_CORRELATION_ID;
  if (typeof existing === "string" && existing.length > 0) {
    return existing;
  }
  
  const newId = `correlation_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
  (window as any).__FT_CORRELATION_ID = newId;
  console.info("[UI_CORRELATION_ID_SET]", { correlationId: safeToken(newId, 'none') });
  return newId;
}

// Call once at startup to set the initial correlation ID
const FT_CORRELATION_ID_NONCE = ensureCorrelationId();
console.log("[UI_CORRELATION_ID]", "nonce=" + safeToken(FT_CORRELATION_ID_NONCE, 'none'));

// ============================================================================
// L0 DUMB-READER MODE ENFORCEMENT (STRICT SINGLE-INVOKE)
// ============================================================================
const FT_L0_MODE = true;

// ============================================================================
// FORGE BRIDGE RUNTIME CHECK (NO TOP-LEVEL THROW)
// Detects bridge at runtime and renders fail-closed panel if missing
// ============================================================================
import { ensureForgeBridgeOrRenderFatal } from "./_FATAL_MISSING_FORGE_BRIDGE";

// ============================================================================
// BRIDGE INVOKE WRAPPER: Safe invocation of backend resolvers
// ============================================================================
import { forgeInvoke } from "./forgeInvoke";

// ============================================================================
// IDENTITY ANCHOR GENERATION (FOR GATE VERIFICATION)
// ============================================================================
import { createIdentityAnchor } from "./ui_identity";

// ============================================================================
// LEGACY FLOW DETECTOR: Fail-closed validation (PHASE 3)
// ============================================================================
import { validateNonLegacyFlow, validateResponseNoLegacyMode, validateNoUnknownState } from "./legacy_flow_detector";

// ============================================================================
// LAYER-0 SNAPSHOT MAPPER (NEW: Dumb reader pattern for marketplace)
// ============================================================================
import { mapL0SnapshotResponse, renderL0Dashboard, type L0DashboardState } from "./l0_snapshot_mapper";
import { evaluateServeIdentity } from "./serve_identity";

// ============================================================================
// ENTERPRISE DASHBOARD UI V1 (Task 2: Read-only snapshot display)
// ============================================================================
import { renderEnterpriseDashboard, type SnapshotState } from "./components/EnterpriseDashboard";

// ============================================================================
// LAYER-0 STATE MERGE GUARD (INVARIANT: Prevent AVAILABLE→NO_SNAPSHOT downgrade)
// ============================================================================
import { mergeDashboardState } from "./l0_state_merge";

// ============================================================================
// NATIVE RESIZE HANDLER (No iframe-resizer, CSP-safe)
// ============================================================================
import { initResizeHandler } from "./resizeHandler";

// ============================================================================
// DASHBOARD ENVELOPE MAPPING & VALIDATION (SHARED MODULE)

// CRITICAL: Both UI and tests use these real functions (no duplicates allowed)
// ============================================================================
import { mapDashEnvelopeV1, assertNonNullDashboardState, logRawDashboardEnvelope } from "./dashEnvelope";

// ============================================================================
// IDENTITY ANCHOR CONSTANT (FOR GATE VERIFICATION)
// ============================================================================
// Removed: stale static anchor - use dynamically constructed identityAnchor instead

// ============================================================================
// UI INVOKE WIRING PROOF
// ============================================================================
console.log("[UI_INVOKE_WIRING_PROOF] start");

// ============================================================================
// CSP COMPLIANCE MARKER (PHASE 1)
// CSP inline-style probing removed (v2026-01-30)
// App is deployed with strict CSP: no unsafe-inline
// All styles via external stylesheets or CSS classes
// ============================================================================
console.log("[UI_CSP_PROOF] skip-inline-style-probe (no inline style attempted)");

// ============================================================================
// UI BUILD IDENTITY — ALWAYS PRINTED (even if bridge fails)
// This marker runs before bridge check so we know which bundle is executing
// ============================================================================
(() => {
  const ui_git_sha = typeof __FT_BUILD_SHA__ !== 'undefined' ? __FT_BUILD_SHA__ : 'UNSET';
  const ui_bundle_hash = (() => {
    const scripts = Array.from(document.querySelectorAll('script[src]')).map(s => s.src);
    for (const src of scripts) {
      const m = src.match(/\/app\.([a-z0-9]+)\.(js|mjs)/);
      if (m) return m[1];
    }
    return 'UNSET';
  })();
  
  console.log('[UI_BUILD_IDENTITY_EARLY]', {
    marker: 'UI_BUILD_IDENTITY_EARLY',
    ui_git_sha: safeToken(ui_git_sha, 'none'),
    ui_bundle_hash: safeToken(ui_bundle_hash, 'none'),
    ts: safeToken(new Date().toISOString(), 'none'),
  });
})();

// ============================================================================
// FORGE BRIDGE RUNTIME CHECK (FAIL-CLOSED, NO THROW)
// Must run EARLY to detect if bridge is available, render panel if not
// Uses async probeForgeBridge() which pings backend via real invoke call
// ============================================================================
console.log("[UI_BRIDGE_RUNTIME_CHECK] Checking Forge bridge availability...");
const bridgeProbePromise = ensureForgeBridgeOrRenderFatal(document.body);
// We'll await this at the top of onDOMReady() function (see bottom of file)

// ============================================================================
// INSTANT FALLBACK: if bridge is provably missing, render error immediately
// This catches cases where the async probe might hang or crash
// ============================================================================
setTimeout(() => {
  // After 3 seconds, if bridge hasn't been verified, assume it's missing
  const fatalPanel = document.getElementById("forge-bridge-fatal-error-panel");
  if (!fatalPanel && !document.body.classList.contains("ft-bridge-verified")) {
    // CSS styles are already loaded from static ft_styles.css file
    const panel = document.createElement("div");
    panel.id = "forge-bridge-fatal-error-panel-timeout";
    panel.className = "ft-bridge-timeout-panel";
    
    const content = document.createElement("div");
    content.className = "ft-bridge-timeout-content";
    
    const title = document.createElement("h1");
    title.className = "ft-bridge-timeout-title";
    title.textContent = "⚠️ Bridge Timeout";
    content.appendChild(title);
    
    const message = document.createElement("p");
    message.className = "ft-bridge-timeout-message";
    message.textContent = "The Forge bridge did not respond within 3 seconds. Try refreshing the page.";
    content.appendChild(message);
    
    panel.appendChild(content);
    document.body.appendChild(panel);
  }
}, 3000);

// ============================================================================
// DEBUG MODE TOGGLE (URL param or localStorage)
// Enable debug UI visibility: ?ft_debug=1 or localStorage.FT_DEBUG === "1"
// Fail-closed: any error -> debug mode is OFF
// ============================================================================
function ftIsDebugMode(): boolean {
  try {
    const qs = new URLSearchParams(window.location.search);
    if (qs.get("ft_debug") === "1") return true;
    if (window.localStorage?.getItem("FT_DEBUG") === "1") return true;
  } catch {
    // fail-closed
  }
  return false;
}

function ftApplyDebugModeClass(): void {
  const root = document.documentElement;
  if (ftIsDebugMode()) root.classList.add("ft-debug");
  else root.classList.remove("ft-debug");
}

ftApplyDebugModeClass();

// ============================================================================
// L0.C: UI ENTRY RUNTIME PROOF - IIFE (runs immediately before any other code)
// Must run before importing build_meta so we capture globals at their actual load time
// ============================================================================

// We declare these as any to avoid TypeScript errors about injected globals
// The actual values are set by postbuild.mjs or the HTML template
declare const __FT_BUILD_SHA__: string | undefined;
declare const __FT_BUILD_TIME__: string | undefined;

// Immediately capture proof before any other module executes
// This proves the actual entry script filename, not just what was requested
(() => {
  // Get injected git/build metadata (names corrected to distinguish from bundle hash)
  const ui_git_sha =
    typeof __FT_BUILD_SHA__ !== 'undefined'
      ? __FT_BUILD_SHA__
      : 'UNSET';
  const ui_git_time =
    typeof __FT_BUILD_TIME__ !== 'undefined'
      ? __FT_BUILD_TIME__
      : 'UNSET';

  // Capture entry before any bundled code runs
  // This MUST be inline to run before module imports below
  const scripts = Array.from(
    document.querySelectorAll<HTMLScriptElement>('script[src]')
  ).map(s => s.src);

  // Extract entry bundle URL and hash
  // Precedence: document.currentScript -> scan for /app.<HASH>.js pattern
  const currentScript = (document.currentScript as any)?.src || null;
  let ui_entry_bundle_url: string | null = null;
  let ui_entry_bundle_hash: string | null = null;

  // Try current script first
  if (currentScript && /\/app\.[a-z0-9]+\.(js|mjs)/.test(currentScript)) {
    ui_entry_bundle_url = currentScript;
    const match = currentScript.match(/\/app\.([a-z0-9]+)\.(js|mjs)/);
    if (match) ui_entry_bundle_hash = match[1];
  }

  // If not found, scan all scripts
  if (!ui_entry_bundle_hash) {
    for (const src of scripts) {
      const match = src.match(/\/app\.([a-z0-9]+)\.(js|mjs)/);
      if (match) {
        ui_entry_bundle_url = src;
        ui_entry_bundle_hash = match[1];
        break;
      }
    }
  }

  const proof = {
    marker: 'UI_ENTRY_RUNTIME_PROOF',
    ui_git_sha,
    ui_git_time,
    ui_entry_bundle_url: ui_entry_bundle_url ? safeAssetName(ui_entry_bundle_url) : null,
    ui_entry_bundle_hash,
    script_srcs: scripts.map(x => safeAssetName(x)),
    href: safeHref(),
    iso: new Date().toISOString(),
  };

  (window as any).__FT_RUNTIME_ENTRY_PROOF__ = proof;
  console.log('[UI_ENTRY_RUNTIME_PROOF]', JSON.stringify({ marker: 'UI_ENTRY_RUNTIME_PROOF', ui_git_sha: safeToken(proof.ui_git_sha, 'none'), ui_git_time: safeToken(proof.ui_git_time, 'none'), ui_entry_bundle_url: safeToken(proof.ui_entry_bundle_url, 'none'), ui_entry_bundle_hash: safeToken(proof.ui_entry_bundle_hash, 'none'), script_srcs: safeToken(proof.script_srcs, 'none'), href: safeToken(proof.href, 'none'), iso: safeToken(proof.iso, 'none') }));
})();

// Import invoke from @forge/bridge (now bundled, not injected as global)
import { invoke, view as forgeView } from '@forge/bridge';
import { initTheme } from './brand/theme';
import './styles.css';

// Import build info (injected by Vite)
import { getBuildIdentifier } from './buildInfo';

// Import UI identity type (PHASE 2: strict types for build markers)
import { buildUiIdentity, formatUiIdentity, type UiIdentity } from './ui_identity';

// Import UI build markers (auto-generated at build time)
import { UI_GIT_SHA, UI_BUILD_TIME_UTC, UI_BUILD_MARKER } from './ui_build_meta';
import { recordUiProofMarker } from './ui_proof_markers';

// TASK 1D: Import build identity from generated file
import { 
  UI_GIT_SHA as UI_BUILD_ID_SHA, 
  UI_GIT_SHA_SHORT,
  UI_BUILD_TIME_UTC as UI_BUILD_ID_TIME,
  UI_APP_VERSION,
  formatBuildIdentity
} from './build/buildIdentity.gen';

// TASK 1D: Import footer renderer
import { createBuildIdentityFooter, renderBuildIdentityFooterInto } from './build/buildIdentityFooter';

// ============================================================================
// UI IDENTITY FALLBACK (used if backend doesn't populate identity fields)
// This ensures the DOM ALWAYS shows real values, never placeholders
// ============================================================================
const UI_IDENTITY_FALLBACK = {
  ui_build_sha: UI_GIT_SHA,
  ui_build_time_utc: UI_BUILD_TIME_UTC,
};

// ============================================================================
// BACKBONE FIX #1: PREVENT TREE-SHAKING OF UI BUILD IDENTIFIERS
// ============================================================================
// Force Vite to include these constants by using them at module level
// (Cannot be tree-shaken if used at top level outside of a function)
const _FT_BUILD_META_PROOF = {
  sha: UI_GIT_SHA,
  time: UI_BUILD_TIME_UTC,
  marker: UI_BUILD_MARKER,
  // Use typeof to force symbol to be non-dead-code
  shaType: typeof UI_GIT_SHA,
  timeType: typeof UI_BUILD_TIME_UTC,
};
// Ensure the constant is used in a way that can't be tree-shaken
if (typeof _FT_BUILD_META_PROOF === 'object' && _FT_BUILD_META_PROOF.sha.length > 0) {
  // This expression is always true but Vite can't optimize it away
  // because it depends on the module-level constants
}

// Import L0.C entry proof functions for testing and banner display
import { captureRuntimeEntryProof, formatEntryProofForBanner } from './entryProof';

// Import pure modules (testable, deterministic)
import { buildExportPayloadFromStatus, type ExportPayload } from './exportPayload';
import { toSummaryTextFromPayload } from './summaryText';

// Import truth model (single source of truth for all UI state)
import { 
  computeGovernanceViewModel, 
  GovernanceRuntimeState,
  type GovernanceViewModel,
  type RuntimeSignals
} from './truthModel';

// Import snapshot UI renderers (vanilla DOM, accessibility-safe)
import { renderKpiTiles } from './snapshot_ui/renderKpiTiles';
import { renderStatusBanner } from './snapshot_ui/renderStatusBanner';
import { renderTrustSection } from './snapshot_ui/renderTrustSection';
import { applyExportPolicy } from './snapshot_ui/applyExportPolicy';
import './snapshot_ui/snapshot_ui.css';
// ECL-ENTERPRISE-HARDENING: Hard import — forces module into bundle (FT_ECL_UI_RENDER_GUARD_V1)
// Prevents tree-shaker from dropping EnterpriseGovernancePanel and all ECL-1..8 engines
import { renderEnterpriseGovernancePanel as EnterpriseGovernancePanel } from './components/EnterpriseGovernancePanel';
import { renderCollectionGuidance } from './components/CollectionGuidancePanel';
import { renderCollectionPreflight, renderPreflightState } from './components/CollectionPreflightPanel';
import { classifyPreflightAnswer } from './preflightLoad';
import { renderMonitoringSwitches } from './components/MonitoringSwitchesPanel';
import { renderReview } from './components/ReviewPanel';
import { renderUnavailable } from './components/stateExplain';
import { renderReviewToolbar } from './components/ReviewToolbar';
import { renderRemediationSection } from './components/RemediationSection';
import { wirePrivacyErasure } from './privacyErasure';
import { wirePrivacyFreeText } from './privacyFreeText';
import { wireIdentityConsent } from './governance/identityConsent';
import { wireAuditRetention } from './governance/auditRetention';
import { wireEvidenceRetention } from './governance/evidenceRetention';
import { wireSigningKeys } from './governance/signingKeys';
import { wireWriteRestore } from './governance/writeRestore';
import { wireWriteTask } from './governance/writeTask';
import { wireOpsJourney } from './governance/opsJourney';
import { wireOpsBulk } from './governance/opsBulk';
import { wireOpsInbox } from './governance/opsInbox';
import { wireOpsRestoreJourneys, wireOpsDeployJourney } from './governance/opsRestoreJourney';
import { wireOpsBackupJourneys } from './governance/opsBackupJourney';
import { wireOpsRecert } from './governance/opsRecert';
import { wirePolicyEnforce } from './governance/policyEnforce';
import { renderPolicyUpgradePanel } from './components/PolicyUpgradePanel';
import { mountGovernanceSections } from './governanceSections';
import { mountAccessIntelligence } from './accessIntelligence';
import { mountLicenceReview } from './licenceReview';
import { mountGovernanceWorkflows } from './governance/workflows';
import { mountGovernanceAdmin } from './governance';
import { downloadJson, receiptFingerprintText } from './receiptDisplay';
import { renderFirstRun } from './components/FirstRunPanel';
import { runExport, webHasher, omissionNotice } from './components/ExportAction';

// Import shared status schema and normalizer (CRITICAL to prevent UI crashes)
import { normalizeStatusV1, EMPTY_STATUS_V1, GovernanceStatusV1 } from '../../shared/statusSchema';

// Import ping response parser (CRITICAL for production bug fix)
import { parsePingResponse, shouldShowBackendNotResponding, type ParsedPingResponse } from './pingResponseParser';

// ============================================================================
// SNAPSHOT VARIANT ACTION MODEL (v7.47) — EXPORTED PURE FUNCTIONS
// Single source of truth for button rendering across all snapshot variants.
// Pure module: zero browser deps, fully testable in Node.js.
// Re-exported here so that main.ts remains the canonical import path.
// ============================================================================
export {
  normalizeSnapshotKind,
  computeActionModel,
  computeExportEligibilityFromBackend,
  resolveSelectedSnapshotId,
  type SnapshotKind,
  type EffectiveKind,
  type ActionModelInput,
  type ActionModelOutput,
  type ExportEligibilityResult,
} from './snapshotActionModel';
import { normalizeSnapshotKind, computeActionModel, computeExportEligibilityFromBackend, resolveSelectedSnapshotId } from './snapshotActionModel';
import type { EffectiveKind } from './snapshotActionModel';
import { html, safeClass, setSafeHtml, clearElement, EMPTY_HTML, type SafeHtml } from './safe_dom';
import { buildCssFailurePanel } from './render_panels';

// ============================================================================
// BUILD & PROOF MARKERS
// ============================================================================
const UI_BUILD_VERSION = "UI_v2.14.0";
const UI_BUILD_PROOF = "591f91ce__2026-01-04T165752Z";
const UI_RESOURCE_KEY = "govGadget2141";
const BRIDGE_MODE = "BUNDLED";
const INVOKE_AVAILABLE = true;
// UI_DIST_STAMP: Git HEAD SHA + build timestamp. Proves which dist was deployed.
const UI_DIST_STAMP = "cdfa04fba064__20260115T120000Z";
// ECL-5: Trust resolver key — must survive bundling for deterministic dist audit proof
const FT_TRUST_RESOLVER_KEY_V1 = 'ft_getTrustPanelProof_v1';
// ECL-ENTERPRISE: Proof marker constants — hardcoded, non-optimizable, must survive minification
// FT_ECL_UI_RENDER_GUARD_V1
const FT_ECL_UI_PROOF_MARKER = 'FT_ECL_UI_RENDER_GUARD_V1' as const;
const FT_ECL_ENTERPRISE_RESOLVER_KEY = 'ft_getEnterpriseGovernanceState_v1' as const;
// BACKBONE LAYER 0: UI_BUILD_MARKER is imported from ui_build_meta.ts and auto-generated at build time
// It includes current UTC timestamp and SHA for cache-busting verification
// Format: UI_MARKER_<YYYYMMDDTHHMMSSZ>_<SHA>
// UI_REQ_ID: Unique per page load. Used to correlate UI invoke calls with resolver logs.
const FT_UI_REQ_ID = `ui_${Date.now()}_${Math.random().toString(16).slice(2).substring(0, 8)}`;

// ============================================================================
// PHASE 2: UI IDENTITY INITIALIZATION (STRICT TYPES)
// Build identity distinguishing git SHA from bundle hash at runtime
// ============================================================================
let UI_IDENTITY: UiIdentity;
try {
  UI_IDENTITY = buildUiIdentity();
  console.log(`[UI_IDENTITY_RESOLVED] ${safeToken(formatUiIdentity(UI_IDENTITY), 'none')}`);
  
  // NOTE: Identity anchor is now embedded via block comment appended by postbuild.mjs
  // This ensures all anchor verification happens via provenance gates (strip_and_hash.mjs)
  // No inline anchor needed
  
} catch (err) {
  console.error('[FATAL_UI_IDENTITY]', err instanceof Error ? safeToken(err.message, 'none') : String(safeToken(err, 'none')));
  // Fail closed: if identity cannot be built, show error and stop
  // CSS styles are already loaded from static ft_styles.css file
  const errPanel = document.createElement('div');
  errPanel.className = 'ft-error-panel';
  
  const content = document.createElement('div');
  content.className = 'ft-error-panel-content';
  
  const title = document.createElement('h2');
  title.className = 'ft-error-panel-title';
  title.textContent = 'FATAL: UI Identity Error';
  content.appendChild(title);
  
  const message = document.createElement('pre');
  message.className = 'ft-error-panel-text';
  message.textContent = err instanceof Error ? err.message : String(err);
  content.appendChild(message);
  
  const note = document.createElement('p');
  note.className = 'ft-error-panel-text';
  note.textContent = "The UI bundle identity could not be determined. This prevents secure operation. Check that @forge/bridge is installed and the gadget is served from dist.";
  content.appendChild(note);
  
  errPanel.appendChild(content);
  document.body.innerHTML = '';
  document.body.appendChild(errPanel);
  throw err;
}

// ============================================================================
// UI BOOT PROOF LOGGING (CACHE-BUST VISIBILITY)
// ============================================================================
// Log to console immediately on module load to prove:
// 1. Which exact script URL was loaded (for cache-bust verification)
// 2. The UI build SHA and time
// 3. Unique request ID for correlation
(function captureBootProof() {
  try {
    // Collect all script URLs currently loaded in document
    const scriptUrls: string[] = [];
    for (const script of document.scripts) {
      if (script.src) {
        scriptUrls.push(script.src);
      }
    }
    
    // Log single-line proof using DISTINGUISHED labels for git sha vs bundle hash
    // Format: [UI_BOOT_PROOF] UI_GIT_SHA=<git> UI_BUNDLE_HASH=<hash> time=<UTC> scripts=<urls>
    console.log(
      `[UI_BOOT_PROOF] UI_GIT_SHA=${safeToken(UI_IDENTITY.ui_git_sha, 'none')} UI_BUNDLE_HASH=${safeToken(UI_IDENTITY.ui_bundle_hash, 'none')} ` +
      `time=${safeToken(UI_IDENTITY.ui_git_time_iso, 'none')} scripts=[${safeToken(scriptUrls.join('; '), 'none')}] uiReqId=${safeToken(FT_UI_REQ_ID, 'none')}`
    );
    
    // Also log individual script URLs for easy inspection in browser DevTools
    for (let i = 0; i < scriptUrls.length; i++) {
      console.log(`[UI_BOOT_SCRIPT_${i}] ${safeToken(scriptUrls[i], 'none')}`);
    }
  } catch (err) {
    console.error('[UI_BOOT_PROOF] Error capturing boot proof:', errorFields(err).errorClass);
  }
})();

// Track last payload for export functions
let lastPayload: any = null;

// Cache for the last full combined export JSON text (set by handleExportTrustSnapshot)
let lastCombinedExportJson: string | null = null;

// BACKBONE FIX B: Store raw envelope globally for proof panel access
let lastRawEnvelope: any = null;

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

function ftEnsureServeProofEl(): HTMLElement {
    const id = "ft-serve-proof";
    let el = document.getElementById(id);
    if (!el) {
        el = document.createElement("div");
        el.id = id;
        el.className = "proof-element";
    }
    return el as HTMLElement;
}

/**
 * Update the hidden ft-proof DOM node with current dashboard state.
 * This node is always present and accessible to E2E tests for deterministic observation.
 * Format: JSON object with ui_git_sha, ui_build_time_utc, ui_req_id_local, 
 * last_observed_schemaVersion, last_backend_build_sha
 */
let lastObservedSchemaVersion: string = "NOT_AVAILABLE";
let lastBackendBuildSha: string = "NOT_AVAILABLE";

function ftUpdateProofNode(optional?: { schemaVersion?: string; backendBuildSha?: string }) {
    // Update tracking state
    if (optional?.schemaVersion) {
        lastObservedSchemaVersion = optional.schemaVersion;
    }
    if (optional?.backendBuildSha) {
        lastBackendBuildSha = optional.backendBuildSha;
    }

    const id = "ft-proof";
    let el = document.getElementById(id);
    
    // Ensure element exists and is hidden
    if (!el) {
        el = document.createElement("pre");
        el.id = id;
        el.setAttribute("data-ft-proof", "1");
        el.className = "ft-hidden";  // Use CSS class instead of inline style (CSP-safe)
        document.body.appendChild(el);
    }
    
    // Build proof object
    const proofData = {
        ui_git_sha: UI_GIT_SHA,
        ui_build_time_utc: UI_BUILD_TIME_UTC,
        ui_req_id_local: FT_UI_REQ_ID,
        last_observed_schemaVersion: lastObservedSchemaVersion,
        last_backend_build_sha: lastBackendBuildSha,
    };
    
    // Update content as JSON
    el.textContent = JSON.stringify(proofData);
}

/**
 * Placeholder detector: returns true if value is null/undefined/empty/placeholder-like
 * PHASE 2: IMPOSSIBLE TO RENDER PLACEHOLDERS
 */
function isPlaceholder(x: unknown): boolean {
    if (x === null || x === undefined || x === '') return true;
    if (typeof x === 'string') {
        const upper = x.toUpperCase();
        return upper === 'UNSET' || 
               upper === 'NOT_AVAILABLE' || 
               upper === 'NOT_DECLARED_IN_SNAPSHOT' || 
               upper === 'NOT_DECLARED_IN_SNAPSHOTS';
    }
    return false;
}

/**
 * Validates Build SHA is 40-char lowercase hex
 */
function isValidBuildSha(x: unknown): boolean {
    return typeof x === 'string' && /^[0-9a-f]{40}$/.test(x);
}

/**
 * Validates Build Time is RFC 3339 UTC with milliseconds optional, ending in Z
 */
function isValidBuildTime(x: unknown): boolean {
    return typeof x === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(x);
}

/**
 * STEP 3: Render the Identity/Deployment Proof Panel
 * Displays backend proof contract fields to prove deployment identity
 * PHASE 2: Implements fail-closed placeholder elimination
 */
function renderIdentityProofPanel(data: GovernanceStatusV1) {
    // Extract proof fields from backend response
    const envelopeKind = data.envelopeKind || "UNSET";
    const schemaVersion = data.schemaVersion || "UNSET";
    const correlationId = data.correlation_id || "UNSET";
    
    // UI Build SHA: prefer backend, fallback to UI identity, never render placeholder
    let uiBuildSha = data.ui_build_sha || UI_IDENTITY_FALLBACK.ui_build_sha;
    // Ensure we NEVER render a placeholder string - validate format
    if (isPlaceholder(uiBuildSha) || !isValidBuildSha(uiBuildSha)) {
        uiBuildSha = UI_IDENTITY_FALLBACK.ui_build_sha;
    }
    // Final fail-closed: if fallback is invalid, set hidden marker (not visible text)
    if (!isValidBuildSha(uiBuildSha)) {
        uiBuildSha = "INVALID_BUILD_IDENTITY";
        document.documentElement.setAttribute('data-ft-identity-error', 'invalid-sha');
    }
    
    // UI Build Time: prefer backend, fallback to UI identity, never render placeholder
    let uiBuildTime = data.ui_build_time_utc || UI_IDENTITY_FALLBACK.ui_build_time_utc;
    if (isPlaceholder(uiBuildTime) || !isValidBuildTime(uiBuildTime)) {
        uiBuildTime = UI_IDENTITY_FALLBACK.ui_build_time_utc;
    }
    // Final fail-closed: if fallback is invalid, set hidden marker
    if (!isValidBuildTime(uiBuildTime)) {
        uiBuildTime = "INVALID_BUILD_TIME";
        document.documentElement.setAttribute('data-ft-identity-error', 'invalid-time');
    }
    
    // App Version: prefer backend, fallback to UI APP_VERSION (from package.json)
    let appVersion = data.app_version || UI_APP_VERSION;
    if (isPlaceholder(appVersion)) {
        appVersion = UI_APP_VERSION;
    }
    // Validate semver format (e.g., "2.14.0")
    if (!appVersion || !/^\d+\.\d+\.\d+/.test(appVersion)) {
        appVersion = UI_APP_VERSION;
    }
    
    // Backend Build SHA: never render placeholder
    let backendBuildSha = data.backend_build_sha || "";
    if (isPlaceholder(backendBuildSha)) {
        backendBuildSha = "";
    }
    
    // Backend Build Time: never render placeholder
    let backendBuildTime = data.backend_build_time_utc || "";
    if (isPlaceholder(backendBuildTime)) {
        backendBuildTime = "";
    }
    
    // Determine identity source (backend vs fallback)
    const identitySource = (!isPlaceholder(data.ui_build_sha) && isValidBuildSha(data.ui_build_sha)) ? "backend" : "fallback";
    
    // Log the proof panel values for E2E assertion
    console.log(`[UI_IDENTITY_PROOF_PANEL] source=${identitySource} envelopeKind=${envelopeKind} schemaVersion=${schemaVersion} correlationId=${safeToken(correlationId, 'none')} backendSha=${safeToken(backendBuildSha, 'none') || '(not provided)'}`);
    
    // Update each proof field in the DOM
    setText('proof-envelope-kind', envelopeKind);
    setText('proof-schema-version', schemaVersion);
    setText('proof-correlation-id', correlationId);
    setText('proof-identity-source', identitySource);
    setText('proof-app-version', appVersion);
    setText('proof-ui-build-sha', uiBuildSha);
    setText('proof-ui-build-time', uiBuildTime);
    setText('proof-backend-build-sha', backendBuildSha);
    setText('proof-backend-build-time', backendBuildTime);
    
    // Store identity source in window for DevTools inspection
    (window as any).__FT_IDENTITY_SOURCE = identitySource;
}

function setText(id: string, value: string): boolean {
    const el = document.getElementById(id);
    if (!el) return false;
    el.textContent = value;
    return true;
}

function setHTML(id: string, value: SafeHtml): boolean {
    const el = document.getElementById(id);
    if (!el) return false;
    setSafeHtml(el, value);
    return true;
}

function formatTimestampDisplay(utcStr?: string): string {
    if (!utcStr) return 'Not available yet';
    try {
        const date = new Date(utcStr);
        return new Intl.DateTimeFormat('en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            timeZoneName: 'short'
        }).format(date);
    } catch {
        return utcStr;
    }
}

function formatTimestampExport(utcStr?: string): string {
    if (!utcStr) return 'Pending…';
    try {
        const date = new Date(utcStr);
        return new Intl.DateTimeFormat('en-US', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            timeZoneName: 'short'
        }).format(date);
    } catch {
        return utcStr;
    }
}

// ============================================================================
// INVOKE ERROR TRUTH: Safe Error Normalization (Phase C)
// ============================================================================

/**
 * safeJsonStringify: Serialize any value to JSON, handling circular refs and bigints
 * 
 * RULES:
 * 1. Detects circular references using WeakSet (no infinite loops)
 * 2. Converts BigInt to string (JSON.stringify fails on BigInt)
 * 3. Wraps entire operation in try/catch (never crashes UI)
 * 4. Returns readable error message on failure, not empty string
 * 
 * Purpose: Ensure error objects can always be displayed in UI without crashes
 */
function safeJsonStringify(value: any, indent: number = 2): string {
    try {
        const seen = new WeakSet<object>();
        
        const stringified = JSON.stringify(
            value,
            (key, val) => {
                // Handle BigInt
                if (typeof val === 'bigint') {
                    return val.toString();
                }
                
                // Handle circular references
                if (typeof val === 'object' && val !== null) {
                    if (seen.has(val)) {
                        return '[CIRCULAR_REFERENCE]';
                    }
                    seen.add(val);
                }
                
                return val;
            },
            indent
        );
        
        return stringified || '{}';
    } catch (e) {
        // Fallback: at least return something useful
        const errorMsg = e instanceof Error ? e.message : String(e);
        return JSON.stringify({
            _stringify_error: 'Failed to serialize',
            _error_msg: errorMsg,
            _value_type: typeof value,
            _value_class: value?.constructor?.name || 'unknown'
        }, null, indent);
    }
}

/**
 * normalizeInvokeError: Extract and normalize error data from any thrown value
 * 
 * PURPOSE: When invoke() throws, extract real error details (code, message, traceId)
 * and serialize safely without data loss (circulars, bigints, nested errors)
 * 
 * RETURN VALUE: {
 *   kind: string,          // err.name or "UnknownError"
 *   message: string,       // err.message or stringified err
 *   stack: string,         // err.stack or err.cause.stack
 *   code: string,          // extracted from err.code, err.errorCode, err.details.code, etc.
 *   traceId: string,       // extracted from err.traceId, err.details.traceId, etc.
 *   raw: string           // full error serialized via safeJsonStringify
 * }
 */
interface NormalizedError {
    kind: string;
    message: string;
    stack: string;
    code: string;
    traceId: string;
    raw: string;
}

function normalizeInvokeError(err: any): NormalizedError {
    // Extract kind (error type name)
    const kind = err?.name || (err?.constructor?.name) || 'UnknownError';
    
    // Extract message
    let message = 'Unknown error';
    if (err instanceof Error) {
        message = err.message || 'Empty error message';
    } else if (typeof err?.message === 'string') {
        message = err.message;
    } else if (typeof err === 'string') {
        message = err;
    } else if (typeof err?.code === 'string') {
        message = err.code;
    } else {
        message = `Error: ${typeof err}`;
    }
    
    // Extract stack
    let stack = '';
    if (err?.stack && typeof err.stack === 'string') {
        stack = err.stack;
    } else if (err?.cause?.stack && typeof err.cause.stack === 'string') {
        stack = err.cause.stack;
    }
    
    // Extract code from nested paths (probe/ping may nest error details)
    let code = 'UNKNOWN';
    const codeSearchPaths = [
        () => err?.code,
        () => err?.errorCode,
        () => err?.details?.code,
        () => err?.details?.errorCode,
        () => err?.error?.code,
        () => err?.error?.errorCode,
        () => err?.statusCode,
        () => err?.status
    ];
    
    for (const pathFn of codeSearchPaths) {
        try {
            const val = pathFn();
            if (val && (typeof val === 'string' || typeof val === 'number')) {
                code = String(val);
                break;
            }
        } catch {
            // ignore path errors, continue to next path
        }
    }
    
    // Extract traceId from nested paths
    let traceId = 'UNKNOWN';
    const traceSearchPaths = [
        () => err?.traceId,
        () => err?.traceID,
        () => err?.trace_id,
        () => err?.details?.traceId,
        () => err?.details?.traceID,
        () => err?.details?.trace_id,
        () => err?.error?.traceId,
        () => err?.error?.trace_id_stable,
        () => err?.requestId
    ];
    
    for (const pathFn of traceSearchPaths) {
        try {
            const val = pathFn();
            if (val && (typeof val === 'string' || typeof val === 'number')) {
                traceId = String(val);
                break;
            }
        } catch {
            // ignore path errors, continue to next path
        }
    }
    
    // Serialize raw error (safe, handles circulars + bigints)
    const raw = safeJsonStringify(err);
    
    return {
        kind,
        message,
        stack,
        code,
        traceId,
        raw
    };
}

// ============================================================================
// ERROR ENVELOPE EXTRACTION: Structured error details from backend
// ============================================================================

/**
 * extractErrorEnvelopeDetails: Extract error details from ErrorEnvelopeV1 attached to response
 * 
 * PURPOSE: Parse structured error envelope and return formatted error details
 * for display in UI (resolverName, errorCode, traceId, storage state, trace steps)
 * 
 * RETURN: { resolverName, errorCode, message, traceId, storageState, steps[] }
 */
interface ExtractedErrorDetails {
    resolverName?: string;
    errorCode?: string;
    message?: string;
    traceId?: string;
    storageState?: string;
    steps?: string[];
}

function extractErrorEnvelopeDetails(response: any): ExtractedErrorDetails {
    try {
        // Check for error envelope attached to response
        const envelope = response?._errorEnvelopeV1 || response?.errorEnvelope;
        
        if (!envelope || typeof envelope !== 'object') {
            return {};
        }

        const details: ExtractedErrorDetails = {
            resolverName: envelope.resolverName,
            errorCode: envelope.errorCode,
            message: envelope.message,
            traceId: envelope.meta?.traceId || envelope.meta?.requestId,
            storageState: envelope.storage?.state
        };

        // Extract trace steps (for detailed error info)
        if (Array.isArray(envelope.trace)) {
            details.steps = envelope.trace.map((step: any) => {
                const status = step.ok ? '✓' : '✗';
                const msg = step.message || (step.ok ? 'OK' : step.errorCode || 'FAILED');
                return `${status} ${step.stepId || step.resolverName}: ${msg}`;
            });
        }

        return details;
    } catch {
        return {};
    }
}

// ============================================================================
// BACKBONE LAYER 0: UI_REQ_ID CORRELATION WRAPPER
// ============================================================================
/**
 * invokeWithUiReqId: Wrapper that guarantees every resolver invocation includes ui_req_id and correlation_id
 * 
 * RULES (non-bypassable):
 * 1. Always injects ui_req_id into payload
 * 2. Uses FT_UI_REQ_ID as single source of truth (same as displayed in footer)
 * 3. Ensures correlation_id is persistent via ensureCorrelationId()
 * 4. If payload is null/undefined, creates { ui_req_id, correlation_id }
 * 5. Every invoke() call in main.ts must use this wrapper (guarded by CI test)
 * 
 * This is the ONLY entry point to the Forge bridge for gadget resolvers.
 */
async function invokeWithUiReqId<T>(
  resolverName: string,
  payload?: any
): Promise<T> {
  // Ensure correlation ID is persistent
  const persistedCorrelationId = ensureCorrelationId();
  
  // Always inject ui_req_id and correlation_id using persistent values (single source of truth)
  const enrichedPayload = {
    ...(payload || {}),
    ui_req_id: FT_UI_REQ_ID,
    correlation_id: persistedCorrelationId
  };
  
  // Call Forge bridge with enriched payload
  // @ts-ignore - invoke is from @forge/bridge, checked in INVOKE_AVAILABLE
  return await invoke<T>(resolverName, enrichedPayload);
}

// ============================================================================
// SAFE INVOKE: Payload-validated, proof-emitting invoke wrapper
// ============================================================================

/**
 * safeInvoke(resolver, payload, uiReqId)
 * 
 * - Validates payload is a plain object (not null/undefined/array/function)
 * - Emits [FT_PROOF_UI_CLICK] before invoke and [FT_PROOF_UI_CLICK_RESULT] after
 * - On error: returns {ok:false} with customer-safe message, never throws
 */
async function safeInvoke(resolver: string, payload: any, uiReqId: string): Promise<any> {
  // Payload validation: must be a plain object
  const payloadType = payload === null ? 'null'
    : payload === undefined ? 'undefined'
    : Array.isArray(payload) ? 'array'
    : typeof payload;

  if (payload === null || payload === undefined || Array.isArray(payload) || typeof payload !== 'object' || typeof payload === 'function') {
    console.log(`[FT_PROOF_UI_CLICK_INVALID_PAYLOAD] action=${safeToken(resolver, 'none')} uiReqId=${safeToken(uiReqId, 'none')} type=${payloadType}`);
    return { ok: false, status: 'ERROR', reason: 'Service temporarily unavailable. Please refresh.' };
  }

  // Pre-invoke proof marker
  console.log('[FT_PROOF_UI_CLICK]', JSON.stringify({ action: safeToken(resolver, 'none'), uiReqId: safeToken(uiReqId, 'none') }));

  try {
    const result = await invokeWithUiReqId(resolver, payload);
    console.log('[FT_PROOF_UI_CLICK_RESULT]', JSON.stringify({
      action: safeToken(resolver, 'none'),
      uiReqId: safeToken(uiReqId, 'none'),
      ok: !!(result as any)?.ok,
      reason: safeToken((result as any)?.error?.message, 'none') || safeToken((result as any)?.reason, 'none') || ((result as any)?.ok ? 'success' : 'unknown'),
    }));
    return result;
  } catch (err: any) {
    const errMsg = err instanceof Error ? err.message : String(err);
    console.log('[FT_PROOF_UI_INVOKE_THROW]', JSON.stringify({
      action: safeToken(resolver, 'none'),
      uiReqId: safeToken(uiReqId, 'none'),
      error: safeToken(errMsg.slice(0, 200), 'none'),
    }));
    console.log('[FT_PROOF_UI_CLICK_RESULT]', JSON.stringify({
      action: safeToken(resolver, 'none'),
      uiReqId: safeToken(uiReqId, 'none'),
      ok: false,
      reason: safeToken(errMsg.slice(0, 200), 'none'),
    }));
    return { ok: false, status: 'ERROR', reason: 'Service temporarily unavailable. Please refresh.' };
  }
}

// ============================================================================
// CSS CANARY FAIL-FAST CHECK
// ============================================================================

function checkCSSCanary(): boolean {
    const cssCanary = document.getElementById('ui-css-canary');
    if (!cssCanary) return false;

    const s = window.getComputedStyle(cssCanary);

    // Multi-signal test: fail only if MOST signals indicate "unstyled"
    const borderOk = s.borderRadius && s.borderRadius !== '0px';
    const displayOk = (s.display === 'inline-flex' || s.display === 'flex' || s.display === 'inline-block');
    const paddingOk = (parseFloat(s.paddingLeft || '0') > 0) && (parseFloat(s.paddingRight || '0') > 0);
    const bgOk = s.backgroundColor && s.backgroundColor !== 'rgba(0, 0, 0, 0)' && s.backgroundColor !== 'transparent';
    const fontOk = s.fontWeight && parseInt(s.fontWeight, 10) >= 500;

    // Count signals
    const okCount = [borderOk, displayOk, paddingOk, bgOk, fontOk].filter(Boolean).length;

    // PASS if at least 3/5 style signals are present
    return okCount >= 3;
}

// ============================================================================
// MAIN LOAD FUNCTION
// ============================================================================

async function loadStatus() {
    try {
        // Mark JS as running
        setText('ui-js-boot', 'RAN');

        // STEP 0: Report Bridge mode and invoke availability (both always available now)
        setText('ui-selftest-bridge-mode', BRIDGE_MODE);
        setText('ui-selftest-invoke-available', INVOKE_AVAILABLE ? 'YES' : 'NO');

        // STEP 0.5: Report export capability
        setText('ui-selftest-export-mode', EXPORT_MODE);
        setText('ui-selftest-clipboard', CLIPBOARD_API_AVAILABLE ? 'YES' : 'NO');

        // If invoke is not available, show error and stop
        if (!INVOKE_AVAILABLE) {
            const errorHtml = html`
                <div class="error-panel critical">
                    <div class="error-panel-section">CRITICAL: invoke() Not Available</div>
                    <div class="error-panel-details">
                        The @forge/bridge invoke function could not be loaded or is not available.
                        This is a critical issue with the gadget setup.
                    </div>
                </div>
            `;
            setHTML('operational-status', errorHtml);
            setText('ui-selftest-invoke', 'FAIL (invoke not available)');
            return;
        }

        // Step 1: CSS canary check
        if (!checkCSSCanary()) {
            const details = 'CSS canary check failed - CSS not applied or stripped';
            clearElement(document.body);
            document.body.appendChild(buildCssFailurePanel(document, details));
            throw new Error('CSS_NOT_APPLIED: ' + details);
        }

        // Step 2: Run self-tests BEFORE invoke
        setText('ui-selftest-marker', 'FOUND (static HTML marker present)');
        
        // Check if CSS is applied
        const proof = document.getElementById('ui-style-proof');
        let cssOk = false;
        if (proof) {
            const computed = getComputedStyle(proof);
            cssOk = computed.borderRadius !== '0px' && computed.backgroundColor !== '';
        }
        setText('ui-selftest-css', cssOk ? 'OK (CSS applied)' : 'FAIL (CSS missing/stripped)');
        
        // JS is running if we got here
        setText('ui-selftest-js', 'OK (JS executed)');

        // Step 3: Invoke resolver with try/catch for error handling
        let rawData: any = null;
        let invokeError: string | null = null;
        let invokeErrorThrown = false;

        try {
            // Call the new getStatusSnapshot resolver (live dashboard)
            // Uses safeInvoke wrapper — single invoke path, never throws
            rawData = await safeInvoke('getStatusSnapshot', { ui_req_id: FT_UI_REQ_ID }, FT_UI_REQ_ID);
        } catch (e) {
            invokeError = e instanceof Error ? e.message : String(e);
            invokeErrorThrown = true;
            console.error('Bridge.invoke threw exception:', errorFields(invokeError).errorClass);
        }

        // CRITICAL: Normalize data immediately after receiving it
        // This GUARANTEES UI never receives malformed data and prevents crashes
        let data: GovernanceStatusV1;
        if (!rawData || invokeError) {
            const errorMsg = invokeError || 'No data returned from resolver';
            const errorType = invokeErrorThrown ? 'INVOKE_THROW' : 'INVOKE_ERROR';
            
            // PHASE 1: NEVER render fallback UNKNOWN state
            // Show error panel and exit
            const errorHtml = html`
                <div class="error-panel error">
                    <div class="error-panel-section">Resolver Invocation Failed</div>
                    <div class="error-panel-details">
                        <div><strong>Error Type:</strong> ${errorType}</div>
                        <div><strong>Error Message:</strong> ${errorMsg}</div>
                        <div class="gap-top-small">The backend resolver did not respond successfully. Check that the status-resolver-fn is deployed and functioning.</div>
                    </div>
                </div>
            `;
            setHTML('operational-status', errorHtml);
            setText('ui-selftest-invoke', `FAIL (${errorType}: ${errorMsg})`);
            return;  // DO NOT CONTINUE - render error panel only
        }

        // Normalize the payload to GovernanceStatusV1
        // This ensures all arrays, objects, and fields are safe defaults if missing
        data = normalizeStatusV1(rawData, rawData.tenantAri || "UNKNOWN", rawData.backendBuild || "unknown", UI_BUILD_VERSION);
        lastPayload = data;
        setText('ui-selftest-invoke', 'OK (resolver responded)');
        
        // STEP 3: Render the identity/proof panel from backend envelope
        renderIdentityProofPanel(data);
        
        // TASK 1D: Render build identity footer with mismatch detection
        // Extract backend_git_sha_short from the resolver response (new canonical field)
        const backendGitShaShort = data?.backend_git_sha_short || rawData?.backend_git_sha_short;
        if (backendGitShaShort) {
          const footer = createBuildIdentityFooter(backendGitShaShort);
          const footerContainer = document.getElementById('ft-build-identity-footer-container');
          if (footerContainer) {
            footerContainer.innerHTML = '';
            footerContainer.appendChild(footer);
          }
        }

        // PHASE 4: Compute deterministic view model from resolver payload
        // This is the SINGLE SOURCE OF TRUTH for all UI state across all widgets
        // All widgets MUST derive from this model; no local state computations
        let viewModel: GovernanceViewModel;
        try {
            // Build RuntimeSignals from the normalized payload
            // CRITICAL INVARIANT:
            // If scheduleStatus === NOT_CONFIGURED, then expectedScheduleIntervalMinutes MUST be null (never number)
            const scheduleStatus = data.scheduler?.status || 'NOT_CONFIGURED';
            const expectedScheduleIntervalMinutes =
              scheduleStatus === 'NOT_CONFIGURED'
                ? null
                : (typeof data.expectedScheduleIntervalMinutes === 'number'
                    ? data.expectedScheduleIntervalMinutes
                    : null);

            // BACKBONE FIX #1: Map FtResolverResponseV1 correctly to RuntimeSignals
            // The backend response structure (FtResolverResponseV1) has:
            // - status: "BOOTSTRAP" | "OK" | "DEGRADED" | "FAILED"
            // - ledger.scheduler_last_success_at_utc: UTC timestamp or null
            // - ledger.snapshot_count: number >= 0
            // DO NOT use normalizeStatusV1 defaults which mask real backend state!
            
            // Map backend status to UI backendStatus (must be "OK", "UNREACHABLE", or "ERROR")
            let backendStatus: "OK" | "UNREACHABLE" | "ERROR" = "ERROR";
            if (data.status === "OK") {
                backendStatus = "OK";
            } else if (data.status === "DEGRADED" || data.status === "BOOTSTRAP") {
                backendStatus = "UNREACHABLE";  // Not ready yet, but not ERROR
            } else if (data.status === "FAILED") {
                backendStatus = "ERROR";
            }
            
            const signals: RuntimeSignals = {
                tenantIdentityStatus: 'OK',  // If we got here, backend is reachable
                backendStatus,  // FIXED: Use actual backend.status, not missing systemStatus
                scheduleStatus,
                expectedScheduleIntervalMinutes,
                lastSuccessfulRunISO: data.ledger?.scheduler_last_success_at_utc || null,
                lastAttemptISO: data.ledger?.scheduler_last_attempt_at_utc || null,
                snapshot: (data.ledger?.snapshot_count ?? 0) > 0 ? { id: data.ledger.snapshot_id, count: data.ledger.snapshot_count } : null,
                storageStatus: data.storage_state === 'OK' ? 'OK' : 'ERROR',
                snapshotCountRetained: data.ledger?.snapshot_count || 0,
                checksCompletedLifetime: 0,  // Not available in new response
                failures7d: 0,  // Compute from ledger if needed
                skippedChecks7d: 0,  // Not available in new response
                exportSubsystemStatus: 'READY',  // Default to ready; check export flags if needed
                permissionsVisibility: 'OK',
                stalenessThresholdMinutes: 120,
                nowISO: new Date().toISOString()
            };
            
            // Compute the view model (deterministic, invariant-enforced)
            viewModel = computeGovernanceViewModel(signals);
            
            // Log the view model state for diagnostics
            console.log(`[TruthModel] State: ${safeToken(viewModel.runtimeState, 'none')}, isOperational: ${viewModel.isOperational === true}`);
        } catch (vmError) {
            console.error('[TruthModel] Compute failed:', errorFields(vmError).errorClass);
            // Fallback to BROKEN state
            viewModel = {
                runtimeState: GovernanceRuntimeState.BROKEN,
                isOperational: false,
                exportMode: 'EXPORT_BLOCKED_STORAGE',
                overallHealthLabel: 'System Error',
                overallHealthReason: 'Truth model computation failed',
                freshnessLabel: 'Unknown',
                freshnessReason: 'System error',
                schedulerLabel: 'Unknown',
                schedulerReason: 'System error',
                exportReadinessLabel: 'Unavailable',
                exportReadinessReason: 'System error',
                storageCapacityLabel: 'Unknown',
                identityLabel: 'Unknown'
            } as any;
        }

        // ===== SNAPSHOT UI RENDERING (KPI Tiles, Status Banner, Progress Tracker) =====
        // These are vanilla DOM renderers that integrate with existing UI
        // They use viewModel as the single source of truth (not legacy data)
        try {
            // Use the computed view model for all rendering
            const unifiedStatus = data.unifiedStatus || null;
            
            // Render KPI tiles (8-tile grid at the top) - should use viewModel fields
            renderKpiTiles({
                containerId: 'kpi-tiles-section',
                legacyData: data,
                unifiedStatus
            });
            
            // Render status banner (alert only if degraded/error)
            renderStatusBanner({
                containerId: 'status-banner-section',
                legacyData: data
            });
            
            // Render trust & data handling section
            const trustSection = document.getElementById('trust-section');
            if (trustSection) {
                trustSection.appendChild(renderTrustSection());
            }

            // ================================================================
            // ECL-ENTERPRISE-HARDENING: Hard unconditional governance panel wire
            // FT_ECL_UI_RENDER_GUARD_V1
            // Single try/catch — fail-closed if engine errors
            // ================================================================
            console.log('[FT_PROOF] UI_ECL_PANEL_RENDER_INTENT=1');
            // Hardcoded unoptimizable marker div — MUST appear in dist bundle
            const _ftEclMarkerDiv = document.createElement('div');
            _ftEclMarkerDiv.setAttribute('data-ft-proof', FT_ECL_UI_PROOF_MARKER);
            _ftEclMarkerDiv.setAttribute('data-ft-resolver', FT_ECL_ENTERPRISE_RESOLVER_KEY);
            _ftEclMarkerDiv.textContent = FT_ECL_UI_PROOF_MARKER;
            _ftEclMarkerDiv.style.display = 'none';
            document.body.appendChild(_ftEclMarkerDiv);
            // Explicit call to EnterpriseGovernancePanel — prevents tree-shake dead-code elimination
            try {
                const _eclPanelEl = EnterpriseGovernancePanel();
                // Panel is already added via renderTrustSection → renderEnterpriseGovernancePanel
                // This explicit call guarantees the module is referenced and ships in dist
                // Append to body as hidden element to force wiring without duplicate visible render
                _eclPanelEl.style.display = 'none';
                _eclPanelEl.setAttribute('data-ft-ecl-proof-wire', FT_ECL_UI_PROOF_MARKER);
                document.body.appendChild(_eclPanelEl);
            } catch (eclWireErr: any) {
                console.error('[FT_ECL] CRITICAL: Enterprise Governance State Unavailable', errorFields(eclWireErr).errorClass);
                const _eclErrBlock = document.createElement('div');
                _eclErrBlock.className = 'ft-ecl-engine-halted';
                _eclErrBlock.setAttribute('data-ft-proof', FT_ECL_UI_PROOF_MARKER);
                setSafeHtml(_eclErrBlock, html`<strong>Governance data is temporarily unavailable.</strong><br>Please refresh the page.`);
                document.body.appendChild(_eclErrBlock);
            }

            // Apply export policy (gate buttons, show messages)
            applyExportPolicy({
                legacyData: data,
                unifiedStatus
            });
        } catch (snapshotUiError) {
            console.warn('[Snapshot UI] Rendering error:', errorFields(snapshotUiError).errorClass);
            // Non-fatal: continue with legacy UI
        }
        // ===== END SNAPSHOT UI RENDERING =====

        // Step 4: Update SERVE_PROOF banner (hidden; for diagnostics only)
        const banner = document.getElementById('ui-serve-proof-banner');
        if (banner) {
            const match = data.uiExpectedBuild === UI_BUILD_VERSION ? 'MATCH' : 'MISMATCH';
            // Store in data attribute for diagnostics, do not display
            banner.setAttribute('data-serve-proof', `${UI_BUILD_PROOF} | resource:${UI_RESOURCE_KEY} | uiVersion:${UI_BUILD_VERSION} | resolverOK:${match}`);
        }

        // Step 5: Verify version match (CRITICAL)
        if (data.uiExpectedBuild && data.uiExpectedBuild !== UI_BUILD_VERSION) {
            const warning = html`
                <div class="error-panel">
                    <div class="error-header">UI Version Mismatch</div>
                    <div class="error-code">STALE_UI_CACHE</div>
                    <div class="error-message">
                        This dashboard UI (${UI_BUILD_VERSION}) does not match the backend version
                        (${data.uiExpectedBuild}).<br/><br/>
                        Remove and re-add the gadget, or perform a hard refresh.
                    </div>
                </div>
            `;
            setHTML('operational-status', warning);
            return;
        }

        // Step 6: Display UI version (hidden; for diagnostics only)
        const buildMarker = document.getElementById('build-marker');
        if (buildMarker) {
            buildMarker.setAttribute('data-build-info', `UI BUILD: ${UI_BUILD_PROOF} | Version: ${UI_BUILD_VERSION}`);
        }

        // Step 7: Render app identity fields
        setText('app-server-build', data.serverBuildStamp || '—');
        setText('app-id', data.appId || '—');
        setText('app-environment', data.environment || '—');
        setText('app-cloud-id', data.cloudId || '—');
        setText('app-installation-id', data.installationId || '—');
        setText('app-generated-at', formatTimestampDisplay(data.generatedAt) || '—');

        // Step 8: Update KPI strip
        const statusValue = data.systemStatus || 'ERROR';  // Fail-closed
        const pillClass = {
            'INITIALIZING': 'initializing',
            'RUNNING': 'running',
            'DEGRADED': 'degraded',
            'STALLED': 'error',
            'ERROR': 'error'
        }[statusValue] || 'initializing';
        setHTML('kpi-status', html`<span class="status-pill ${safeClass(pillClass)}">${statusValue}</span>`);
        
        setText('kpi-last-success', formatTimestampDisplay(data.lastSuccessAt));
        setText('kpi-last-check', formatTimestampDisplay(data.lastCheckAt));
        setText('kpi-checks-lifetime', data.checksCompletedLifetime !== null ? String(data.checksCompletedLifetime) : '—');
        setText('kpi-snapshot-count', data.snapshotsRetainedCount !== null ? String(data.snapshotsRetainedCount) : '—');
        setText('kpi-days-continuous', data.daysContinuousOperation !== null ? String(data.daysContinuousOperation) : '—');

        // PHASE 1 LOCK-IN: Display 7-day aggregates
        setText('kpi-failures-7d', data.failureCount7d !== undefined ? String(data.failureCount7d) : 'Not available (telemetry missing)');
        
        // Freshness status label
        let freshnessLabel = '—';
        if (data.freshnessStatus === 'FRESH') {
            freshnessLabel = 'Fresh';
        } else if (data.freshnessStatus === 'AGING') {
            freshnessLabel = 'Aging';
        } else if (data.freshnessStatus === 'STALE') {
            freshnessLabel = 'Stale';
        } else if (data.freshnessStatus === 'AGING' || data.freshnessStatus === 'NEVER') {
            freshnessLabel = 'Not available (telemetry missing)';
        } else {
            freshnessLabel = 'Unknown status';  // Fallback for any unrecognized state
        }
        setText('kpi-freshness-status', freshnessLabel);
        
        // Skipped checks
        setText('kpi-skipped-checks-7d', 
            data.skippedChecksCount7d !== undefined 
                ? (data.skippedChecksCount7d === 0 ? '0' : `${data.skippedChecksCount7d} (${data.skippedChecksPrimaryReason7d || 'unknown'})`)
                : 'Not available (telemetry missing)'
        );
        
        // Degraded reason (only show if degraded)
        const degradedReasonEl = document.getElementById('kpi-degraded-reason');
        if ((data.systemStatus === 'DEGRADED' || data.systemStatus === 'INITIALIZING' || data.systemStatus === 'STALLED') && data.degradedReason) {
            setText('kpi-degraded-reason', data.degradedReason);
            if (degradedReasonEl) degradedReasonEl.classList.add('visible');
        } else {
            if (degradedReasonEl) degradedReasonEl.classList.remove('visible');
        }

        setText('kpi-version', `${data.version} / ${data.environment}`);
        setText('kpi-generated-at', formatTimestampDisplay(data.generatedAt) || '—');

        // Step 9: Operational Status Panel
        // FIX L2: Proper formatting of Schedule Interval and Snapshot Age
        const scheduleIntervalDisplay = data.expectedScheduleIntervalMinutes !== null 
            ? data.expectedScheduleIntervalMinutes + ' min'
            : 'N/A (unscheduled)';
        
        const snapshotAgeDisplay = data.snapshotAgeMinutes !== null 
            ? data.snapshotAgeMinutes + ' min'
            : 'N/A';
        
        // FIX L2: Freshness must be UNKNOWN if schedule interval is null
        const freshnessDisplay = data.expectedScheduleIntervalMinutes === null
            ? 'UNKNOWN'
            : (data.isStale === null ? 'UNKNOWN' : data.isStale ? 'STALE' : 'FRESH');
        
        const opStatus = html`
            <div class="metrics-grid">
                <div class="metric-row">
                    <div class="metric-label">Expected Schedule Interval</div>
                    <div class="metric-value">${scheduleIntervalDisplay}</div>
                </div>
                <div class="metric-row">
                    <div class="metric-label">Staleness Threshold Rule</div>
                    <div class="metric-value">${data.staleIfAgeMinutesGreaterThan !== null ? '> ' + data.staleIfAgeMinutesGreaterThan + ' min' : 'Not available'}</div>
                </div>
                <div class="metric-row">
                    <div class="metric-label">Snapshot Age</div>
                    <div class="metric-value">${snapshotAgeDisplay}</div>
                </div>
                <div class="metric-row">
                    <div class="metric-label">Data Freshness</div>
                    <div class="metric-value">${freshnessDisplay}</div>
                </div>
            </div>
            <div class="disclaimer">
                <strong>Freshness Logic:</strong> 
                ${data.expectedScheduleIntervalMinutes === null
                    ? 'Schedule interval is unscheduled; freshness cannot be determined (UNKNOWN).'
                    : `Based on snapshot age (${snapshotAgeDisplay}) vs schedule interval (${scheduleIntervalDisplay}). Data older than ${data.staleIfAgeMinutesGreaterThan} min is marked STALE.`}
            </div>
        `;
        setHTML('operational-status', opStatus);
        
        // Show degraded clarification if status is DEGRADED
        if (data.systemStatus === 'DEGRADED') {
            const clarif = document.getElementById('degraded-clarification');
            if (clarif) clarif.classList.add('visible');
        }

        // Step 9.5: Render Health Status (Minimal)
        if (data.health) {
            const h = data.health;
            setText('health-state', typeof h === 'string' ? h : 'Error');
            // Note: health is now a HealthState string, not an object, so skip nested fields
        } else {
            setText('health-state', 'Error');
        }

        // Step 9.5: Jira Configuration Visibility (Phase 2)
        // This is fetched from scheduled snapshot storage if available
        // If not available yet, show "awaiting first snapshot"
        let configVisibilityHtml: SafeHtml = EMPTY_HTML;
        if (data.configVisibility) {
            const cv = data.configVisibility;
            const metrics = cv.metrics || {};
            
            // Build table rows with metric names and values
            const tableRows = [
                { label: 'Custom fields', value: metrics.customFieldCount },
                { label: 'Workflows', value: metrics.workflowCount },
                { label: 'Workflow schemes', value: metrics.workflowSchemeCount },
                { label: 'Max workflows in a scheme', value: metrics.maxWorkflowsPerScheme },
                { label: 'Screens', value: metrics.screenCount },
                { label: 'Permission schemes', value: metrics.permissionSchemeCount },
                { label: 'Max projects in a permission scheme', value: metrics.maxProjectsPerPermissionScheme },
            ];

            // Build issue map for quick lookup (metric -> reason)
            const issueMap: Record<string, string> = {};
            if (cv.issues && Array.isArray(cv.issues)) {
                for (const issue of cv.issues) {
                    issueMap[issue.metric] = issue.reason;
                }
            }

            let metricsTableHtml: SafeHtml = html`<table class="config-visibility-table">`;
            metricsTableHtml = html`${metricsTableHtml}<thead><tr><th>Metric</th><th>Value</th></tr></thead>`;
            metricsTableHtml = html`${metricsTableHtml}<tbody>`;

            for (const row of tableRows) {
                const displayValue = row.value !== null && row.value !== undefined ? String(row.value) : 'Not available';
                const reason = issueMap[row.label.replace(/ /g, '').toLowerCase().replace(/maxprojectsina/g, 'maxProjectsPerPermissionScheme').replace(/maxworkflows/g, 'maxWorkflowsPerScheme').replace(/customfields/g, 'customFieldCount').replace(/workflows/g, 'workflowCount').replace(/workflowschemes/g, 'workflowSchemeCount').replace(/screens/g, 'screenCount').replace(/permissionschemes/g, 'permissionSchemeCount')] || '';
                
                // Simplified: get issue reason by matching row.label to metric name
                let metricKey = '';
                if (row.label === 'Custom fields') metricKey = 'customFieldCount';
                else if (row.label === 'Workflows') metricKey = 'workflowCount';
                else if (row.label === 'Workflow schemes') metricKey = 'workflowSchemeCount';
                else if (row.label === 'Max workflows in a scheme') metricKey = 'maxWorkflowsPerScheme';
                else if (row.label === 'Screens') metricKey = 'screenCount';
                else if (row.label === 'Permission schemes') metricKey = 'permissionSchemeCount';
                else if (row.label === 'Max projects in a permission scheme') metricKey = 'maxProjectsPerPermissionScheme';
                
                const reasonText = issueMap[metricKey] ? ` (${issueMap[metricKey]})` : '';
                
                metricsTableHtml = html`${metricsTableHtml}<tr>`;
                metricsTableHtml = html`${metricsTableHtml}<td>${row.label}</td>`;
                metricsTableHtml = html`${metricsTableHtml}<td>${displayValue}${reasonText}</td>`;
                metricsTableHtml = html`${metricsTableHtml}</tr>`;
            }

            metricsTableHtml = html`${metricsTableHtml}</tbody></table>`;

            configVisibilityHtml = html`
                <div>
                    ${metricsTableHtml}
                    <div class="metrics-container gap-top-small">
                        <div class="metric-row">
                            <div>
                                <div class="metric-label">Risk Band</div>
                                <div class="metric-value">${cv.riskBand || '—'}</div>
                                <div class="metric-note">Band indicates observed scale only.</div>
                            </div>
                            <div>
                                <div class="metric-label">Completeness</div>
                                <div class="metric-value">${cv.completeness || '—'}</div>
                            </div>
                            <div>
                                <div class="metric-label">Evaluated At</div>
                                <div class="metric-value">${formatTimestampDisplay(cv.evaluatedAtISO)}</div>
                            </div>
                        </div>
                        <div class="metric-divider">
                            <strong>Observational Only:</strong> FirstTry does not modify Jira configuration. This view is observational only.
                        </div>
                    </div>
                </div>
            `;
        } else {
            configVisibilityHtml = html`<div class="awaiting-snapshot">Awaiting first scheduled snapshot. The configuration visibility report will appear here once collected.</div>`;
        }
        setHTML('config-visibility-content', configVisibilityHtml);

        // Step 9.5: Performance & Reliability Signals (Phase 3)
        let perfSignalsHtml: SafeHtml = EMPTY_HTML;
        const ps = data.perfSignals;
        if (ps) {
            // Build metrics table for perf signals
            let perfMetricsTableHtml: SafeHtml = html`<table class="perf-metrics-table"><tbody>`;
            
            // Scheduler section
            const schedulerRows = [
                { label: 'Last Run', value: formatTimestampDisplay(ps.scheduler?.lastRunAtISO) },
                { label: 'Last Success', value: formatTimestampDisplay(ps.scheduler?.lastSuccessAtISO) },
                { label: 'Last Duration (ms)', value: ps.scheduler?.lastDurationMs !== null ? String(ps.scheduler.lastDurationMs) : 'Not available' },
                { label: 'Last Failure Reason', value: ps.scheduler?.lastFailureReason || 'None' },
            ];

            // Jira API section
            const jiraApiRows = [
                { label: 'Requests (24h)', value: ps.jiraApi?.requestCount || 0 },
                { label: 'Errors (24h)', value: ps.jiraApi?.errorCount || 0 },
                { label: 'p50 Latency (ms)', value: ps.jiraApi?.latency?.p50ms !== null ? String(ps.jiraApi.latency.p50ms) : 'Not available' },
                { label: 'p95 Latency (ms)', value: ps.jiraApi?.latency?.p95ms !== null ? String(ps.jiraApi.latency.p95ms) : 'Not available' },
                { label: 'Max Latency (ms)', value: ps.jiraApi?.latency?.maxMs !== null ? String(ps.jiraApi.latency.maxMs) : 'Not available' },
                { label: 'Rate Limit Remaining', value: ps.jiraApi?.rateLimit?.remaining !== null ? String(ps.jiraApi.rateLimit.remaining) : 'Not available' },
                { label: 'Rate Limit Total', value: ps.jiraApi?.rateLimit?.limit !== null ? String(ps.jiraApi.rateLimit.limit) : 'Not available' },
            ];

            const allRows = [...schedulerRows, ...jiraApiRows];
            
            for (const row of allRows) {
                perfMetricsTableHtml = html`${perfMetricsTableHtml}<tr>`;
                perfMetricsTableHtml = html`${perfMetricsTableHtml}<td>${row.label}</td>`;
                perfMetricsTableHtml = html`${perfMetricsTableHtml}<td>${row.value}</td>`;
                perfMetricsTableHtml = html`${perfMetricsTableHtml}</tr>`;
            }

            perfMetricsTableHtml = html`${perfMetricsTableHtml}</tbody></table>`;

            perfSignalsHtml = html`
                <div>
                    ${perfMetricsTableHtml}
                    <div class="perf-signals-container">
                        <div class="perf-signals-row">
                            <div>
                                <div class="metric-label">Completeness</div>
                                <div class="metric-value">${ps.completeness || '—'}</div>
                            </div>
                            <div>
                                <div class="metric-label">Evaluated At</div>
                                <div class="metric-value">${formatTimestampDisplay(ps.evaluatedAtISO)}</div>
                            </div>
                        </div>
                        <div class="perf-signals-footer">
                            <strong>Observational Only:</strong> Signals record latencies, error counts, and rate limits from Jira API interactions. FirstTry does not interpret, recommend, or enforce changes based on these signals.
                        </div>
                    </div>
                </div>
            `;
        } else {
            perfSignalsHtml = html`<div class="awaiting-snapshot">Awaiting first scheduled snapshot. Performance signals will appear here once collected.</div>`;
        }
        setHTML('perf-signals-content', perfSignalsHtml);

        // Step 9.6: Phase 4 Change Awareness Timeline (Read-Only, Append-Only)
        let phase4TimelineHtml: SafeHtml = EMPTY_HTML;
        const phase4 = data.phase4Timeline;
        if (phase4 && phase4.isAvailable && phase4.events && phase4.events.length > 0) {
            // Render chronological timeline (most recent first)
            phase4TimelineHtml = html`<div class="phase4-timeline">`;
            
            phase4.events.slice(0, 50).forEach((event: any, index: number) => {
                phase4TimelineHtml = html`${phase4TimelineHtml}
                    <div class="phase4-event">
                        <div class="phase4-event-content">
                            <div class="phase4-event-title">${event.description || 'Setting changed'}</div>
                            <div class="phase4-event-setting">
                                <strong>Setting:</strong> ${event.settingKey || '—'}
                            </div>
                            <div class="phase4-event-values">
                                <strong>Previous:</strong> <code class="phase4-event-code">${event.previousValue !== null ? String(event.previousValue) : 'null'}</code>
                                <strong class="phase4-event-current">Current:</strong> <code class="phase4-event-code">${event.currentValue !== null ? String(event.currentValue) : 'null'}</code>
                            </div>
                        </div>
                        <div class="phase4-event-timestamp">
                            ${formatTimestampDisplay(event.detectedAt)}
                        </div>
                    </div>
                `;
            });

            if (phase4.totalEventCount > 50) {
                phase4TimelineHtml = html`${phase4TimelineHtml}<div class="timeline-footer">Showing 50 of ${phase4.totalEventCount} events. All events are retained in storage.</div>`;
            }

            phase4TimelineHtml = html`${phase4TimelineHtml}</div>`;
        } else if (phase4 && phase4.isAvailable) {
            phase4TimelineHtml = html`<div class="timeline-empty">No configuration changes detected yet. Timeline will populate once changes are detected by the daily scheduler.</div>`;
        } else {
            phase4TimelineHtml = html`<div class="timeline-empty">Timeline data not yet available. Scheduled detection begins after first daily run.</div>`;
        }
        setHTML('phase4-timeline-content', phase4TimelineHtml);

        // Step 10: Data Quality & Coverage Panel
        // SAFE DEFAULTS: All arrays are guaranteed by normalizeStatusV1
        const coverageList: SafeHtml[] = (data.coverageIncluded ?? []).map((item: string) => html`<li>${item}</li>`);
        const dqStatus = html`
            <div class="metric-row">
                <div class="metric-label">Completeness Status</div>
                <div class="metric-value">${data.completenessStatus || 'Initializing'}</div>
            </div>
            <div class="metric-row">
                <div class="metric-label">Coverage Included</div>
                <details class="gap-top-small">
                    <summary>View coverage details</summary>
                    <ul class="coverage-list">${coverageList}</ul>
                </details>
            </div>
            <div class="metric-row">
                <div class="metric-label">Coverage Excluded</div>
                <ul class="coverage-list coverage-excluded">${(data.coverageExcluded ?? []).map((item: string) => html`<li>${item}</li>`)}</ul>
            </div>
            <div class="metric-row">
                <div class="metric-label">Known Data Gaps</div>
                <div>${((data.knownDataGaps ?? []).length === 0) ? html`<em>None</em>` : html`<ul class="coverage-list">${(data.knownDataGaps ?? []).map((item: string) => html`<li>${item}</li>`)}</ul>`}</div>
            </div>
            <div class="metric-row">
                <div class="metric-label">Retention Policy</div>
                <div class="metric-value">${(data.retentionPolicy?.effectiveRuleText) || 'Not available yet'}</div>
            </div>
        `;
        setHTML('data-quality', dqStatus);

        // Step 11: Checks table
        if (data.checks && data.checks.length > 0) {
            const checksSection = document.getElementById('checks-section');
            let tableHtml: SafeHtml = html`<div class="checks-table"><div class="table-header"><div class="th-name">Check Name</div><div class="th-status">Status</div><div class="th-lastRun">Last Run</div><div class="th-reason">Reason Code</div><div class="th-impact">Impact</div></div>`;
            
            data.checks.slice(0, 20).forEach((check: any) => {
                tableHtml = html`${tableHtml}
                    <div class="table-row">
                        <div class="td-name">${check.name || 'Unknown'}</div>
                        <div class="td-status">${check.status || 'Unknown'}</div>
                        <div class="td-lastRun">${formatTimestampDisplay(check.lastRunAt)}</div>
                        <div class="td-reason">${check.reasonCode || '—'}</div>
                        <div class="td-impact">${check.impact ? check.impact.substring(0, 120) : '—'}</div>
                    </div>
                `;
            });
            
            tableHtml = html`${tableHtml}</div>`;
            if (data.checksTotalCount > 20) {
                tableHtml = html`${tableHtml}<div class="showing-n-of">Showing 20 of ${data.checksTotalCount} checks</div>`;
            }
            setHTML('checks-content', tableHtml);
            if (checksSection) {
                checksSection.classList.add('visible');
            }
        }

        // Step 12: Boundaries & Limitations
        const boundariesHtml = html`
            <div class="boundary-item"><span class="boundary-check">✓</span> No Jira writes are performed</div>
            <div class="boundary-item"><span class="boundary-check">✓</span> No configuration changes are made</div>
            <div class="boundary-item"><span class="boundary-check">✓</span> No enforcement actions are taken</div>
            <div class="boundary-item"><span class="boundary-check">✓</span> No recommendations are generated</div>
            <div class="boundary-item"><span class="boundary-check">✓</span> Data is observational only</div>
            <div class="boundary-item"><span class="boundary-check">✓</span> App fails closed on missing tenant identity</div>
            <div class="boundary-item"><span class="boundary-check">✓</span> Viewer permissions may limit visible data</div>
        `;
        setHTML('boundaries', boundariesHtml);

        // Step 13: Availability Signals (DEFENSIVE: Safe reads with fallbacks)
        // Safe read 1: tenantIdentity.available
        const tenantAvailable = data?.tenantIdentity?.available;
        let tenantBadgeClass: string;
        let tenantLabel: string;
        let tenantImpact: string;
        if (tenantAvailable === true) {
            tenantBadgeClass = 'signal-available';
            tenantLabel = 'AVAILABLE';
            tenantImpact = 'Monitoring operational';
        } else if (tenantAvailable === false) {
            tenantBadgeClass = 'signal-unavailable';
            tenantLabel = 'UNAVAILABLE';
            tenantImpact = 'Monitoring paused';
        } else {
            tenantBadgeClass = 'signal-unknown';
            tenantLabel = 'UNKNOWN';
            tenantImpact = 'Identity status unclear; monitoring may be paused';
        }

        // Safe read 2: permissionVisibility.determined
        const permDetermined = data?.permissionVisibility?.determined;
        let permBadgeClass: string;
        let permLabel: string;
        let permImpact: string;
        if (permDetermined === true) {
            permBadgeClass = 'signal-available';
            permLabel = 'DETERMINED';
            permImpact = 'All visible data accessible';
        } else if (permDetermined === false) {
            permBadgeClass = 'signal-unavailable';
            permLabel = 'NOT_DETERMINED';
            permImpact = 'Some data may be restricted';
        } else {
            permBadgeClass = 'signal-unknown';
            permLabel = 'UNKNOWN';
            permImpact = 'Permission visibility unclear';
        }

        // Safe read 3: isStale (already defensive, but keep it)
        const isStale = data?.isStale;
        let staleBadgeClass: string;
        let staleLabel: string;
        let staleImpact: string;
        if (isStale === false) {
            staleBadgeClass = 'signal-fresh';
            staleLabel = 'FRESH';
            staleImpact = 'Operational visibility is current';
        } else if (isStale === true) {
            staleBadgeClass = 'signal-stale';
            staleLabel = 'STALE';
            staleImpact = 'Operational visibility may be outdated';
        } else {
            staleBadgeClass = 'signal-unknown';
            staleLabel = 'UNKNOWN';
            staleImpact = 'Data freshness unknown; first run pending';
        }

        // Safe read 4: snapshotAgeMinutes
        const snapshotAge = data?.snapshotAgeMinutes;
        let storageBadgeClass: string;
        let storageLabel: string;
        let storageImpact: string;
        if (snapshotAge !== null && snapshotAge !== undefined) {
            storageBadgeClass = 'signal-available';
            storageLabel = 'HAS_DATA';
            storageImpact = 'Full metrics available';
        } else {
            storageBadgeClass = 'signal-unavailable';
            storageLabel = 'EMPTY';
            storageImpact = 'First run pending';
        }

        const signalsHtml = html`
            <div class="signal-item">
                <span class="signal-label">Tenant Identity</span>
                <span class="signal-badge ${tenantBadgeClass}">${tenantLabel}</span>
            </div>
            <div class="signal-impact">Impact: ${tenantImpact}</div>
            <div class="signal-item">
                <span class="signal-label">Viewer Permission Visibility</span>
                <span class="signal-badge ${permBadgeClass}">${permLabel}</span>
            </div>
            <div class="signal-impact">Impact: ${permImpact}</div>
            <div class="signal-item">
                <span class="signal-label">Data Freshness</span>
                <span class="signal-badge ${staleBadgeClass}">${staleLabel}</span>
            </div>
            <div class="signal-impact">Impact: ${staleImpact}</div>
            <div class="signal-item">
                <span class="signal-label">Storage State</span>
                <span class="signal-badge ${storageBadgeClass}">${storageLabel}</span>
            </div>
            <div class="signal-impact">Impact: ${storageImpact}</div>
        `;
        setHTML('availability-signals', signalsHtml);

        // PHASE 2: After initial load, populate snapshot proof panel
        try {
            const debugInfo = await safeInvoke('getSnapshotDebug', {}, FT_UI_REQ_ID);
            if (debugInfo && debugInfo.ok) {
                updateSnapshotProofPanel(debugInfo);
            } else if (debugInfo && debugInfo.error) {
                console.warn('[ProofPanel] getSnapshotDebug error:', safeToken(debugInfo.error.message, 'none'));
            }
        } catch (debugErr) {
            console.warn('[ProofPanel] Failed to load snapshot debug info:', errorFields(debugErr).errorClass);
        }

    } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        showError('Unexpected Error', 'UNEXPECTED_ERROR', errorMsg);
    }
}

function showError(header: string, code: string, message: string) {
    const errorHtml = html`
        <div class="error-panel">
            <div class="error-header">${header}</div>
            <div class="error-code">${code}</div>
            <div class="error-message">${message}</div>
        </div>
    `;
    setHTML('operational-status', errorHtml);
    setHTML('data-quality', EMPTY_HTML);
    setHTML('availability-signals', EMPTY_HTML);
}

// ============================================================================
// EXPORT CAPABILITY DETECTION
// ============================================================================

// Detect clipboard API availability
const CLIPBOARD_API_AVAILABLE = !!(navigator.clipboard && typeof navigator.clipboard.writeText === 'function');

// Detect sandbox restrictions
const frameEl = window.frameElement as HTMLIFrameElement | null;
const sandboxAttr = frameEl?.getAttribute('sandbox') || '';
const DOWNLOAD_LIKELY_BLOCKED = sandboxAttr.length > 0 && !sandboxAttr.includes('allow-downloads');
const EXPORT_MODE = DOWNLOAD_LIKELY_BLOCKED ? 'COPY_ONLY' : 'DOWNLOAD_OK';

// ============================================================================
// EXPORT UTILITIES (DOM-ONLY, SANDBOX-SAFE)
// ============================================================================

/**
 * Show toast with export status
 * kind: 'ok' | 'warn' | 'err'
 */
function showExportToast(kind: 'ok' | 'warn' | 'err', msg: string) {
    try {
        const elem = document.getElementById('copy-success');
        if (!elem) return;
        elem.textContent = msg;
        elem.classList.add('show');
        setTimeout(() => elem.classList.remove('show'), 3000);
    } catch (e) {
        // Silent catch
    }
}

/**
 * PHASE 2: Update snapshot proof panel with values from backend envelope
 * BACKBONE FIX B: Read directly from envelope.meta and envelope.data (single source of truth)
 * Never use legacy constants or cached debug info
 */
function updateSnapshotProofPanel(debugInfo: any) {
    try {
        // UI Request ID - from envelope.meta.ui_req_id (echoed by backend)
        const uiReqIdEl = document.getElementById('proof-ui-req-id');
        if (uiReqIdEl && lastRawEnvelope) {
            const uiReqId = lastRawEnvelope.meta?.ui_req_id || 'UNSET';
            uiReqIdEl.textContent = uiReqId;
            // Mark as mismatch if it's UNSET (contract violation)
            if (uiReqId === 'UNSET') {
                uiReqIdEl.classList.add('text-error');
                uiReqIdEl.title = 'Contract violation: backend did not echo ui_req_id';
            }
        }

        // UI Build SHA (from envelope.meta.ui_build_sha if available, otherwise UI_DIST_STAMP)
        const uiBuildEl = document.getElementById('proof-ui-build-sha');
        if (uiBuildEl) {
            let sha = UI_DIST_STAMP.split('__')[0] || 'unknown';
            if (lastRawEnvelope?.meta?.ui_build_sha) {
                sha = lastRawEnvelope.meta.ui_build_sha;
            }
            uiBuildEl.textContent = sha.substring(0, 12) + (sha.length > 12 ? '…' : '');
            uiBuildEl.title = sha;
        }

        // Backend Build SHA - from envelope.meta.backend_build_sha (REQUIRED from backend)
        const backendBuildEl = document.getElementById('proof-backend-build-sha');
        if (backendBuildEl) {
            const backendSha = lastRawEnvelope?.meta?.backend_build_sha || 'UNKNOWN';
            backendBuildEl.textContent = backendSha.substring(0, 12) + (backendSha.length > 12 ? '…' : '');
            backendBuildEl.title = backendSha;
            if (backendSha === 'UNKNOWN') {
                backendBuildEl.classList.add('text-error');
                backendBuildEl.title = 'Backend did not provide build SHA';
            }
        }

        // Snapshot Count - from envelope.data.ledger.snapshot_count (REQUIRED)
        const countEl = document.getElementById('proof-snapshot-count');
        if (countEl && lastRawEnvelope) {
            const count = lastRawEnvelope.data?.ledger?.snapshot_count ?? 0;
            countEl.textContent = String(count);
            if (count === 0) {
                countEl.classList.add('text-secondary');
            } else {
                countEl.classList.remove('text-secondary');
                countEl.classList.add('text-success');
            }
        }

        // Last Snapshot ID - from envelope.data.ledger.snapshot_id
        const lastIdEl = document.getElementById('proof-last-snapshot-id');
        if (lastIdEl && lastRawEnvelope) {
            const lastId = lastRawEnvelope.data?.ledger?.snapshot_id || '(none yet)';
            lastIdEl.textContent = lastId;
        }

        // Last Snapshot At (UTC) - from envelope.data.ledger.snapshot_last_at_utc
        const lastSnapEl = document.getElementById('proof-last-snapshot-at');
        if (lastSnapEl && lastRawEnvelope) {
            const lastSnapAt = lastRawEnvelope.data?.ledger?.snapshot_last_at_utc;
            lastSnapEl.textContent = lastSnapAt 
                ? formatTimestampDisplay(lastSnapAt) 
                : 'Not available yet';
        }

        // Last Success At (UTC) - from envelope.data.ledger.scheduler_last_success_at_utc
        const lastSuccessEl = document.getElementById('proof-last-success-at');
        if (lastSuccessEl && lastRawEnvelope) {
            const lastSuccessAt = lastRawEnvelope.data?.ledger?.scheduler_last_success_at_utc;
            lastSuccessEl.textContent = lastSuccessAt 
                ? formatTimestampDisplay(lastSuccessAt) 
                : 'Not available yet';
        }

        // Storage State - from envelope.data.storage_state (REQUIRED)
        const storageEl = document.getElementById('proof-storage-state');
        if (storageEl && lastRawEnvelope) {
            const storageState = lastRawEnvelope.data?.storage_state || 'UNKNOWN';
            storageEl.textContent = storageState;
            if (storageState === 'PRESENT') {
                storageEl.classList.add('text-success');
                storageEl.classList.remove('text-secondary');
            } else {
                storageEl.classList.add('text-secondary');
                storageEl.classList.remove('text-success');
            }
        }

        console.log('[ProofPanel] Updated from envelope meta/data');
    } catch (err) {
        console.warn('[ProofPanel] Error updating panel:', errorFields(err).errorClass);
    }
}

/**
 * Download a blob as a file with the given filename
 * Tries standard download mechanism; falls back gracefully on error
 * Returns true if successful, false otherwise
 */
function downloadBlob(filename: string, mime: string, content: string): boolean {
    try {
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');   // declared outside the try: the finally block's timer removes it
        try {
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            return true;
        } finally {
            setTimeout(() => {
                document.body.removeChild(a);
                URL.revokeObjectURL(url);
            }, 100);
        }
    } catch (e) {
        return false;
    }
}

/**
 * Copy text to clipboard with fallback
 * Returns { ok: true } on success
 * Returns { ok: false, reason: string } on failure
 */
async function copyToClipboard(text: string): Promise<{ ok: true } | { ok: false, reason: string }> {
    // Try Clipboard API first
    if (CLIPBOARD_API_AVAILABLE) {
        try {
            await navigator.clipboard.writeText(text);
            return { ok: true };
        } catch (clipboardErr) {
            // Fall through to fallback
        }
    }

    // Fallback: execCommand approach
    try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.className = 'copy-helper';
        document.body.appendChild(textarea);
        textarea.select();
        const success = document.execCommand('copy');
        document.body.removeChild(textarea);
        
        if (success) {
            return { ok: true };
        } else {
            return { ok: false, reason: 'Copy command failed (execCommand returned false)' };
        }
    } catch (fallbackErr) {
        return { ok: false, reason: 'Copy unavailable in this browser' };
    }
}

/**
 * Build export payload from currently visible DOM state
 * All data is derived from rendered values; no backend calls
 */
function buildExportPayload(): ExportPayload | null {
    if (!lastPayload) {
        return null;
    }
    // Delegate to pure module for testable, deterministic payload construction
    return buildExportPayloadFromStatus(lastPayload);
}

/**
 * Build full combined export object for offline offline verification.
 *
 * Returns the parsed {manifest, payload} object from the last exportTrustSnapshot
 * call, or null when no export has been generated yet.
 *
 * Fail-closed: any parsing error returns null and logs a reason code.
 * Marker: FT_PROOF UI_EXPORT_COMBINED_READY/NOT_READY
 */
function buildCombinedExportForVerifier(): { manifest: unknown; payload: unknown } | null {
  if (!lastCombinedExportJson) {
    console.log('[FT_PROOF] UI_EXPORT_COMBINED_NOT_READY=1 reason=NO_EXPORT_GENERATED');
    return null;
  }
  try {
    const parsed = JSON.parse(lastCombinedExportJson);
    if (!parsed || typeof parsed !== 'object' || !parsed.manifest || !parsed.payload) {
      console.log('[FT_PROOF] UI_EXPORT_COMBINED_NOT_READY=1 reason=SCHEMA_MISMATCH');
      return null;
    }
    console.log('[FT_PROOF] UI_EXPORT_COMBINED_READY=1');
    return { manifest: parsed.manifest, payload: parsed.payload };
  } catch (e) {
    console.log('[FT_PROOF] UI_EXPORT_COMBINED_NOT_READY=1 reason=PARSE_ERROR');
    return null;
  }
}

// @ts-ignore - Expose globally for Export Provenance panel and offline verification
window.__ft_buildCombinedExportForVerifier = buildCombinedExportForVerifier;

/**
 * Flatten object to dot-notation for CSV export
 */
function flattenObject(obj: any, prefix = ''): Record<string, any> {
    const result: Record<string, any> = {};

    for (const key in obj) {
        if (obj.hasOwnProperty(key)) {
            const value = obj[key];
            const newKey = prefix ? `${prefix}.${key}` : key;

            if (value === null || value === undefined) {
                result[newKey] = null;
            } else if (Array.isArray(value)) {
                value.forEach((item, idx) => {
                    if (typeof item === 'object' && item !== null) {
                        const flattened = flattenObject(item, `${newKey}[${idx}]`);
                        Object.assign(result, flattened);
                    } else {
                        result[`${newKey}[${idx}]`] = item;
                    }
                });
            } else if (typeof value === 'object') {
                const flattened = flattenObject(value, newKey);
                Object.assign(result, flattened);
            } else {
                result[newKey] = value;
            }
        }
    }

    return result;
}

/**
 * Render export output to the Export Output panel
 * Auto-opens the details element
 */
function renderExportOutput(title: string, text: string) {
    try {
        const titleEl = document.getElementById('export-output-title');
        const textEl = document.getElementById('export-output-text') as HTMLTextAreaElement | null;
        const detailsEl = document.querySelector('details') as HTMLDetailsElement | null;

        if (titleEl) titleEl.textContent = title;
        if (textEl) {
            textEl.value = text;
            // Try to select and focus
            try {
                textEl.select();
                textEl.focus();
            } catch (e) {
                // Silent
            }
        }
        if (detailsEl) detailsEl.open = true;
    } catch (e) {
        // Silent catch
    }
}

// ============================================================================
// EXPORT FUNCTIONS (SANDBOX-SAFE, ALWAYS PRODUCE RESULT)
// ============================================================================

/**
 * Convert payload to formatted summary text
 */
function toSummaryText(payload: any): string {
    return `═════════════════════════════════════════════════════════════
FirstTry: Audit Evidence for Jira — Status Summary
═════════════════════════════════════════════════════════════
Generated: ${payload.timestamp}

SYSTEM STATUS
─────────────────────────────────────────────────────────────
Status: ${payload.systemStatus}
Mode: ${payload.mode}
Data Freshness: ${payload.dataFreshness}

OPERATIONAL METRICS (Lifetime)
─────────────────────────────────────────────────────────────
Checks Completed: ${payload.operationalMetrics.checksCompletedLifetime}
Snapshots Retained: ${payload.operationalMetrics.snapshotCountRetained}
Days Continuous: ${payload.operationalMetrics.daysContinuousOperation}

7-DAY WINDOW
─────────────────────────────────────────────────────────────
Failures: ${payload.operationalMetrics.failureCount7d}
Skipped Checks: ${payload.operationalMetrics.skippedChecksCount7d}

BOUNDARIES (Read-Only)
─────────────────────────────────────────────────────────────
✓ No Jira writes: ${payload.boundaries.noJiraWrites}
✓ No config changes: ${payload.boundaries.noConfigChanges}
✓ No enforcement: ${payload.boundaries.noEnforcement}

DATA QUALITY
─────────────────────────────────────────────────────────────
Completeness: ${payload.completenessStatus}
Retention: ${payload.retentionPolicy}

VERSION
─────────────────────────────────────────────────────────────
App: ${payload.version}
Environment: ${payload.environment}

═════════════════════════════════════════════════════════════
`;
}

/**
 * Convert payload to JSON string (stable formatting)
 */
function toJSONText(payload: any): string {
    return JSON.stringify(payload, null, 2);
}

/**
 * Refresh Now handler: Manually trigger snapshot update
 */
// @ts-ignore - Expose globally for button onclick handlers
window.refreshNow = async function() {
    try {
        const btn = document.getElementById('refresh-now-btn');
        if (btn) {
            btn.disabled = true;
            btn.textContent = 'Refreshing...';
        }

        const newSnapshot = await safeInvoke('refreshNow', {}, FT_UI_REQ_ID);
        
        // Update lastPayload and re-render UI
        lastPayload = newSnapshot;
        
        // Update "Last refreshed" timestamp
        const refreshedEl = document.getElementById('last-refreshed-time');
        if (refreshedEl && newSnapshot.generatedAtIso) {
            refreshedEl.textContent = formatTimestampDisplay(newSnapshot.generatedAtIso);
        }

        showExportToast('ok', '✓ Refreshed successfully');
        
        // Re-render snapshot UI components
        try {
            const unifiedStatus = newSnapshot || null;
            renderKpiTiles({
                containerId: 'kpi-tiles-section',
                legacyData: newSnapshot,
                unifiedStatus
            });
            renderStatusBanner({
                containerId: 'status-banner-section',
                legacyData: newSnapshot
            });
        } catch (renderErr) {
            console.warn('[Refresh] UI re-render error:', errorFields(renderErr).errorClass);
        }

        // PHASE 2: After refresh, call getSnapshotDebug to update proof panel
        try {
            const debugInfo = await safeInvoke('getSnapshotDebug', {}, FT_UI_REQ_ID);
            if (debugInfo && debugInfo.ok) {
                updateSnapshotProofPanel(debugInfo);
            }
        } catch (debugErr) {
            console.warn('[Refresh] getSnapshotDebug error:', errorFields(debugErr).errorClass);
        }
    } catch (err) {
        console.error('[Refresh] Error:', errorFields(err).errorClass);
        showExportToast('err', `Refresh failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
        const btn = document.getElementById('refresh-now-btn');
        if (btn) {
            btn.disabled = false;
            btn.textContent = 'Refresh now';
        }
    }
};

/**
 * Convert payload to CSV string (deterministic, with proper escaping)
 */
function toCSVText(payload: any): string {
    const flat = flattenObject(payload);
    const keys = Object.keys(flat).sort();
    const rows: string[] = [];

    // Header row
    rows.push(keys.map(k => `"${k}"`).join(','));

    // Data row
    const values = keys.map(k => {
        const v = flat[k];
        if (v === null) return '';
        if (typeof v === 'string') return `"${v.replace(/"/g, '""')}"`;
        return String(v);
    });
    rows.push(values.join(','));

    return rows.join('\n');
}

// @ts-ignore - Expose globally for button onclick handlers
window.copySummary = async function() {
    try {
        const payload = buildExportPayload();
        if (!payload) {
            showExportToast('err', 'Export unavailable: no evidence has been collected yet. Select Refresh now to collect it.');
            return;
        }

        const text = toSummaryText(payload);
        const result = await copyToClipboard(text);

        if (result.ok) {
            showExportToast('ok', '✓ Copied to clipboard');
        } else {
            // Show clear error with reason
            showExportToast('err', `Copy failed: ${result.reason}. Use Download JSON instead.`);
            // Also render to export panel as fallback
            renderExportOutput('SUMMARY EXPORT', text);
        }
    } catch (e) {
        showExportToast('err', 'Export error: see panel below.');
    }
};

// @ts-ignore - Expose globally for button onclick handlers
window.downloadJSON = async function() {
    try {
        const payload = buildExportPayload();
        if (!payload) {
            showExportToast('err', 'Export unavailable: no evidence has been collected yet. Select Refresh now to collect it.');
            return;
        }

        // Generate summary text using pure module (shows unknown fields explicitly)
        const summary = toSummaryTextFromPayload(payload);
        console.log('Export Summary:', safeToken(summary, 'none'));

        const json = toJSONText(payload);
        if (!json || json.length === 0) {
            showExportToast('err', 'JSON content empty: cannot export.');
            return;
        }

        // Derive filename from payload timestamp if available
        const dateStr = payload.generatedAt 
            ? new Date(payload.generatedAt).toISOString().split('T')[0]
            : new Date().toISOString().split('T')[0];
        const filename = `governance-status-${dateStr}.json`;

        // Always try download first (deterministic)
        const downloadSuccess = downloadBlob(filename, 'application/json; charset=utf-8', json);

        if (downloadSuccess) {
            showExportToast('ok', `✓ Downloaded ${filename}`);
        } else {
            // Download failed: show error and offer copy
            showExportToast('err', 'Download blocked. Copying to clipboard instead...');
            const copyResult = await copyToClipboard(json);
            if (copyResult.ok) {
                showExportToast('ok', '✓ JSON copied to clipboard');
            } else {
                // Final fallback: show in export panel
                renderExportOutput('JSON EXPORT', json);
                showExportToast('warn', 'JSON ready in panel below (copy/download unavailable).');
            }
        }
    } catch (e) {
        showExportToast('err', 'Export error: see panel below.');
    }
};

// @ts-ignore - Expose globally for button onclick handlers
window.downloadCSV = async function() {
    try {
        const payload = buildExportPayload();
        if (!payload) {
            showExportToast('err', 'Export unavailable: no evidence has been collected yet. Select Refresh now to collect it.');
            return;
        }

        const csv = toCSVText(payload);
        if (!csv || csv.length === 0) {
            showExportToast('err', 'CSV content empty: cannot export.');
            return;
        }

        // Derive filename from payload timestamp if available
        const dateStr = payload.generatedAt 
            ? new Date(payload.generatedAt).toISOString().split('T')[0]
            : new Date().toISOString().split('T')[0];
        const filename = `governance-status-${dateStr}.csv`;

        // Always try download first (deterministic)
        const downloadSuccess = downloadBlob(filename, 'text/csv; charset=utf-8', csv);

        if (downloadSuccess) {
            showExportToast('ok', `✓ Downloaded ${filename}`);
        } else {
            // Download failed: show error and offer copy
            showExportToast('err', 'Download blocked. Copying to clipboard instead...');
            const copyResult = await copyToClipboard(csv);
            if (copyResult.ok) {
                showExportToast('ok', '✓ CSV copied to clipboard');
            } else {
                // Final fallback: show in export panel
                renderExportOutput('CSV EXPORT', csv);
                showExportToast('warn', 'CSV ready in panel below (copy/download unavailable).');
            }
        }
    } catch (e) {
        showExportToast('err', 'Export error: see panel below.');
    }
};

// ============================================================================
// AUDIT SNAPSHOT EXPORT (Phase 5)
// ============================================================================

/**
 * Export Trust Snapshot (Phase 5)
 * 
 * Calls exportTrustSnapshot resolver, downloads JSON + PDF
 */
async function handleExportTrustSnapshot() {
    const statusEl = document.getElementById('export-status');
    if (!statusEl) return;

    try {
        statusEl.textContent = 'Generating...';
        statusEl.classList.add('text-info');
        statusEl.classList.remove('text-error', 'text-success');

        // Call resolver
        const response = await safeInvoke('exportTrustSnapshot', {}, FT_UI_REQ_ID);

        if (!response || !response.snapshotId) {
            statusEl.textContent = 'Export unavailable';
            statusEl.classList.add('text-error');
            statusEl.classList.remove('text-info', 'text-success');
            return;
        }

        // Cache combined export JSON for offline verifier panel
        lastCombinedExportJson = response.jsonCanonicalText;
        console.log('[FT_PROOF] UI_EXPORT_COMBINED_CACHED=1 snapshotId=' + safeToken(response.snapshotId, 'none'));

        // Download JSON
        const jsonBlob = new Blob([response.jsonCanonicalText], { type: 'application/json; charset=utf-8' });
        const jsonUrl = URL.createObjectURL(jsonBlob);
        const jsonLink = document.createElement('a');
        jsonLink.href = jsonUrl;
        jsonLink.download = response.jsonFilename;
        document.body.appendChild(jsonLink);
        jsonLink.click();
        document.body.removeChild(jsonLink);
        URL.revokeObjectURL(jsonUrl);

        // Download PDF
        const pdfBytes = Buffer.from(response.pdfBase64, 'base64');
        const pdfBlob = new Blob([pdfBytes], { type: 'application/pdf' });
        const pdfUrl = URL.createObjectURL(pdfBlob);
        const pdfLink = document.createElement('a');
        pdfLink.href = pdfUrl;
        pdfLink.download = response.pdfFilename;
        document.body.appendChild(pdfLink);
        pdfLink.click();
        document.body.removeChild(pdfLink);
        URL.revokeObjectURL(pdfUrl);

        // Show success
        statusEl.textContent = `Export generated: ${response.snapshotId}`;
        statusEl.classList.add('text-success');
        statusEl.classList.remove('text-info', 'text-error');
    } catch (error) {
        statusEl.textContent = 'Export unavailable';
        statusEl.classList.add('text-error');
        statusEl.classList.remove('text-info', 'text-success');
    }
}

// ============================================================================
// SCOPE SCREEN EXPORT PROVENANCE (Phase 4.1)
// Patches the static "Scope Boundaries & Explicit Non-Goals" section:
//   - Replaces misleading "does NOT export" bullet with truthful text
//   - Adds Export Trust Snapshot button
//   - Appends fail-closed Export Provenance card
// Markers: FT_PROOF UI_SCOPE_SCREEN_RENDERED / UI_EXPORT_PROVENANCE_RENDERED
// ============================================================================
function initScopeScreenExportProvenance(): void {
  try {
    // Find the static scope boundaries section by title text
    let scopeSection: HTMLElement | null = null;
    const allSections = document.querySelectorAll('.section--gray');
    for (const el of Array.from(allSections)) {
      const titleEl = el.querySelector('.section-title');
      if (titleEl && titleEl.textContent && titleEl.textContent.includes('Scope Boundaries')) {
        scopeSection = el as HTMLElement;
        break;
      }
    }
    if (!scopeSection) {
      console.log('[FT_PROOF] UI_SCOPE_SCREEN_RENDERED=1 note=section_not_found');
      return;
    }
    console.log('[FT_PROOF] UI_SCOPE_SCREEN_RENDERED=1');

    // Fix misleading bullet about exports
    const lis = scopeSection.querySelectorAll('ul li');
    for (const li of Array.from(lis)) {
      if (li.textContent && li.textContent.trim() === 'Export trust, audit, or PDF artifacts') {
        li.textContent = 'Exports available after Trust Snapshot generation.';
        break;
      }
    }

    // Add Export Trust Snapshot button
    const exportBtnWrapper = document.createElement('div');
    exportBtnWrapper.style.marginTop = '10px';
    const exportBtn = document.createElement('button');
    exportBtn.id = 'scope-screen-export-snapshot-btn';
    exportBtn.style.cssText = 'padding:6px 14px;font-size:12px;cursor:pointer;border:1px solid var(--ft-info);border-radius:3px;background:var(--ft-info-bg);color:var(--ft-info);';
    exportBtn.textContent = 'Export Trust Snapshot';
    const exportStatus = document.createElement('span');
    exportStatus.id = 'export-status';
    exportStatus.style.cssText = 'font-size:11px;margin-left:8px;font-family:monospace;';
    exportBtn.addEventListener('click', () => { handleExportTrustSnapshot(); });
    exportBtnWrapper.appendChild(exportBtn);
    exportBtnWrapper.appendChild(exportStatus);
    scopeSection.appendChild(exportBtnWrapper);

    // Export Provenance card (same logic as EnterpriseGovernancePanel.ts)
    const provCard = document.createElement('div');
    provCard.style.cssText = 'margin-top:16px;border:1px solid var(--ft-success-bg);border-radius:6px;padding:12px;background:var(--ft-success-bg);font-family:monospace;';
    const provHeader = document.createElement('div');
    provHeader.style.cssText = 'font-weight:bold;font-size:13px;color:var(--ft-text);margin-bottom:8px;';
    provHeader.textContent = 'Export Provenance (Offline Verifiable)';
    provCard.appendChild(provHeader);

    const renderProvCard = () => {
      while (provCard.children.length > 1) provCard.removeChild(provCard.lastChild!);
      provCard.style.border = '1px solid var(--ft-success-bg)';
      provCard.style.background = 'var(--ft-success-bg)';
      try {
        const builderFn = (window as any).__ft_buildCombinedExportForVerifier;
        if (typeof builderFn !== 'function') throw new Error('BUILDER_NOT_AVAILABLE: Click "Export Trust Snapshot" first.');
        const combined = builderFn() as { manifest: unknown; payload: unknown } | null;
        if (!combined) throw new Error('NOT_READY: No export available. Click "Export Trust Snapshot" to generate one.');
        const { manifest, payload } = combined;
        const payloadAny = payload as any;
        const manifestSha = payloadAny?.proofs?.exportManifestSha256 ?? '—';
        const payloadSha = payloadAny?.proofs?.exportPayloadSha256 ?? '—';
        const chainHead = payloadAny?.snapshotChainBlocks?.at?.(-1)?.blockHash ?? '—';
        const ledgerHead = payloadAny?.ledgerBlocks?.at?.(-1)?.entryHash ?? '—';
        const jsonText = JSON.stringify({ manifest, payload }, null, 2);

        const taLabel = document.createElement('div');
        taLabel.style.cssText = 'font-size:11px;color:var(--ft-text-muted);margin-bottom:4px;';
        taLabel.textContent = 'Combined export JSON (copy for offline verification):';
        provCard.appendChild(taLabel);

        const ta = document.createElement('textarea');
        ta.readOnly = true; ta.rows = 6;
        ta.style.cssText = 'width:100%;font-family:monospace;font-size:10px;resize:vertical;box-sizing:border-box;border:1px solid var(--ft-border);border-radius:3px;padding:6px;background:var(--ft-surface-subtle);';
        ta.value = jsonText;
        provCard.appendChild(ta);

        const copyBtn = document.createElement('button');
        copyBtn.style.cssText = 'margin-top:6px;padding:4px 12px;font-size:11px;cursor:pointer;border:1px solid var(--ft-info);border-radius:3px;background:var(--ft-info-bg);color:var(--ft-info);';
        copyBtn.textContent = 'Copy JSON';
        copyBtn.addEventListener('click', () => {
          navigator.clipboard.writeText(jsonText).then(() => {
            copyBtn.textContent = 'Copied!';
            setTimeout(() => { copyBtn.textContent = 'Copy JSON'; }, 2000);
          }).catch(() => {
            ta.select(); document.execCommand('copy');
            copyBtn.textContent = 'Copied!';
            setTimeout(() => { copyBtn.textContent = 'Copy JSON'; }, 2000);
          });
        });
        provCard.appendChild(copyBtn);

        const mkHashRow = (lbl: string, val: string) => {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex;gap:8px;font-size:11px;margin-top:4px;word-break:break-all;';
          const l = document.createElement('span'); l.style.cssText = 'font-weight:bold;color:var(--ft-text-muted);min-width:200px;'; l.textContent = lbl;
          const v = document.createElement('span'); v.style.color = 'var(--ft-info)'; v.textContent = val;
          row.appendChild(l); row.appendChild(v); return row;
        };
        const hashSec = document.createElement('div'); hashSec.style.marginTop = '10px';
        hashSec.appendChild(mkHashRow('exportManifestSha256', manifestSha));
        hashSec.appendChild(mkHashRow('exportPayloadSha256', payloadSha));
        hashSec.appendChild(mkHashRow('snapshotChainHead', chainHead));
        hashSec.appendChild(mkHashRow('ledgerChainHead', ledgerHead));
        provCard.appendChild(hashSec);

        const rbHdr = document.createElement('div');
        rbHdr.style.cssText = 'font-weight:bold;font-size:11px;color:var(--ft-text);margin-top:10px;margin-bottom:4px;';
        rbHdr.textContent = 'Offline verification runbook:';
        provCard.appendChild(rbHdr);
        const rb = document.createElement('pre');
        rb.style.cssText = 'font-size:10px;font-family:monospace;background:var(--ft-surface-subtle);border:1px solid var(--ft-border);border-radius:3px;padding:8px;white-space:pre-wrap;word-break:break-all;';
        rb.textContent = '1. Save the JSON above to export.json\n2. node tools/verify_ecl_state.mjs export.json\n3. Expect: VERIFIER_RESULT=FULL_PASS (exit 0)';
        provCard.appendChild(rb);
        console.log('[FT_PROOF] UI_EXPORT_PROVENANCE_RENDERED=1');
      } catch (err: any) {
        provCard.style.border = '1px solid #ef9a9a';
        provCard.style.background = 'var(--ft-danger-bg)';
        const errMsg = err instanceof Error ? err.message : String(err);
        const errDiv = document.createElement('div');
        errDiv.style.cssText = 'color:var(--ft-danger);font-size:11px;font-family:monospace;';
        errDiv.textContent = `Export provenance not available: ${errMsg}`;
        provCard.appendChild(errDiv);
        console.log(`[FT_PROOF] UI_EXPORT_PROVENANCE_FAIL_CLOSED=1 reason=${safeToken(errMsg.split(':')[0], 'none')}`);
      }
    };

    renderProvCard();
    exportBtn.addEventListener('click', () => { setTimeout(renderProvCard, 500); });
    scopeSection.appendChild(provCard);
  } catch (outerErr: any) {
    console.log('[FT_PROOF] UI_SCOPE_SCREEN_RENDERED=1 error=' + String(safeToken(outerErr, 'none')));
  }
}

// ============================================================================
// BUTTON WIRE-UP (Deterministic event listeners)
// ============================================================================

/**
 * Wire up export buttons deterministically on DOM ready
 * Additive to existing inline onclick handlers
 */
/**
 * Helper: Generate deterministic correlation IDs (matches backend randomHex logic)
 * Input: prefix (e.g., "ui", "probe")
 * Output: ${prefix}_${Date.now()}_${randomHex(8)}
 * 
 * CRITICAL: IDs are generated client-side on button click for immediate UI display
 * This ensures IDs are visible BEFORE backend response (no more "—")
 */
function mkId(prefix: string): string {
  // Generate 8 random hex bytes (16 hex chars)
  const randomBytes = Array.from({ length: 8 })
    .map(() => Math.floor(Math.random() * 256))
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
  return `${prefix}_${Date.now()}_${randomBytes}`;
}

/**
 * FORENSIC_PROBE: Invoke probe resolver to capture correlation proof
 * 
 * PHASE 1: Generate ui_req_id + probe_nonce client-side (deterministic, immediate)
 * PHASE 2: Display IDs immediately in UI (before backend response)
 * PHASE 3: Build payload with generated IDs
 * PHASE 4: Invoke probe resolver (backend may augment correlation data)
 * PHASE 5: Update UI with backend-provided fields (build_sha, env, trace_id)
 * PHASE 6: On error, preserve locally-generated IDs (no loss of correlation)
 */
// @ts-ignore - Expose globally for button onclick handlers
window.runProbe = async function() {
    const statusEl = document.getElementById('probe-status');
    const btnEl = document.getElementById('probe-run-btn');
    const panelEl = document.getElementById('probe-response-panel');
    const metricsEl = document.getElementById('probe-metrics');
    // declared before the try: the error handler reports them, and a block-scoped constant is not visible there
    let localUiReqId = '';
    let localProbeNonce = '';
    
    try {
        if (statusEl) statusEl.textContent = 'Running probe...';
        if (btnEl) btnEl.disabled = true;
        if (panelEl) panelEl.classList.add('visible');
        if (panelEl) panelEl.textContent = 'Invoking probe resolver...';
        
        // ================================================================
        // PHASE 1: Generate deterministic IDs client-side (IMMEDIATELY)
        // ================================================================
        localUiReqId = mkId('ui');         // UI-generated request ID
        localProbeNonce = mkId('probe');   // UI-generated probe nonce
        
        // ================================================================
        // PHASE 2: Display IDs IMMEDIATELY in UI (before backend call)
        // ================================================================
        const uiReqIdEl = document.getElementById('probe-ui-req-id');
        const nonceEl = document.getElementById('probe-nonce');
        const grepUiReqIdEl = document.getElementById('probe-grep-ui-req-id');
        const grepNonceEl = document.getElementById('probe-grep-nonce');
        
        // Set IDs immediately (BEFORE invoke, guarantees visible)
        if (uiReqIdEl) uiReqIdEl.textContent = localUiReqId;
        if (nonceEl) nonceEl.textContent = localProbeNonce;
        
        // Set grep commands immediately
        if (grepUiReqIdEl) grepUiReqIdEl.textContent = `grep "${localUiReqId}" <logs>`;
        if (grepNonceEl) grepNonceEl.textContent = `bash tools/probe_prod.sh --nonce ${localProbeNonce}`;
        
        // ================================================================
        // PHASE 3: Build payload with generated IDs + additional fields
        // ================================================================
        const uiReqIdCompat = `req_compat_${localUiReqId.substring(3)}`; // Compatibility format
        const requestId = `rid_${Date.now()}`; // Legacy field
        
        const payload = {
            // Primary correlation fields (generated client-side)
            ui_req_id: localUiReqId,                  // PRIMARY UI-generated ID
            local_probe_nonce: localProbeNonce,       // UI-generated probe nonce
            
            // Compatibility fields (for extraction testing)
            uiReqId: uiReqIdCompat,                   // Compatibility format (will normalize to ui_*)
            requestId: requestId,                      // Legacy field
            
            // Structured meta
            meta: {
                ui_req_id: localUiReqId,              // Structured format
                local_probe_nonce: localProbeNonce,   // Structured nonce
                uiReqId: uiReqIdCompat
            }
        };
        
        // ================================================================
        // PHASE 4: Log invoke START + Invoke probe resolver
        // ================================================================
        const invokeStartTs = new Date().toISOString();
        console.log(JSON.stringify({
          marker: '[UI_PROBE_INVOKE_START]',
          ui_req_id: safeToken(localUiReqId, 'none'),
          probe_nonce: safeToken(localProbeNonce, 'none'),
          timestamp: safeToken(invokeStartTs, 'none')
        }));
        
        let response;
        try {
          response = await safeInvoke('probe', payload, FT_UI_REQ_ID);
          console.log(JSON.stringify({
            marker: '[UI_PROBE_INVOKE_OK]',
            ui_req_id: safeToken(localUiReqId, 'none'),
            probe_nonce: safeToken(localProbeNonce, 'none'),
            timestamp: safeToken(new Date().toISOString(), 'none'),
            result: response.ok ? 'success' : 'error'
          }));
        } catch (invokeErr) {
          const errDetail = errorFields(invokeErr);
          
          console.error(JSON.stringify({
            marker: '[UI_PROBE_INVOKE_FAILED]',
            ui_req_id: safeToken(localUiReqId, 'none'),
            probe_nonce: safeToken(localProbeNonce, 'none'),
            timestamp: safeToken(new Date().toISOString(), 'none'),
            errType: safeToken(errDetail.errorClass, 'none'),
            errCode: safeToken(errDetail.errorCode, 'none')
          }));
          throw invokeErr;
        }
        
        // ================================================================
        // PHASE 5: Update UI with backend-provided fields (if available)
        // ================================================================
        // Backend may return additional correlation data; update UI with those
        // But PRESERVE locally-generated ui_req_id + probe_nonce (never override)
        const buildShaEl = document.getElementById('probe-backend-build-sha');
        const envEl = document.getElementById('probe-forge-env');
        
        if (response.ok && response.meta) {
            // Update backend-specific fields (only if success response)
            if (buildShaEl && response.meta.backend_build_sha) {
                buildShaEl.textContent = response.meta.backend_build_sha.substring(0, 16);
            }
            if (envEl && response.meta.forge_env) {
                envEl.textContent = response.meta.forge_env;
            }
        }
        
        // ================================================================
        // PHASE 6: Render response panel (preserve local IDs regardless)
        // ================================================================
        // Render response to panel with proper formatting
        if (panelEl) {
            let htmlContent: SafeHtml = EMPTY_HTML;
            
            if (response.ok) {
                // SUCCESS: Show raw JSON with proof lines
                htmlContent = html`
<strong class="text-success">✅ PROBE SUCCESS</strong>

<strong>Correlation Proof (Local + Backend):</strong>
<code class="code-block">
UI_REQ_ID_LOCAL=${localUiReqId}
PROBE_NONCE_LOCAL=${localProbeNonce}
BACKEND_BUILD_SHA=${response.meta?.backend_build_sha || '—'}
FORGE_ENV=${response.meta?.forge_env || '—'}
</code>

<strong>Full Response JSON:</strong>
<pre class="code-block-multi">
${JSON.stringify(response, null, 2)}
</pre>
`;
                panelEl.classList.add('text-success');
                panelEl.classList.remove('text-error');
            } else {
                // ERROR: Show structured error details (BACKBONE #3: never show "unknown")
                const errorCode = response.error?.code || 'UNSPECIFIED';
                const errorMsg = response.error?.message || 'No error message provided';
                const traceId = response.error?.traceId || response.meta?.ts_utc || '—';
                const uiReqIdEchoed = response.meta?.ui_req_id || '—';
                
                // BACKBONE #3: Verify correlation - ui_req_id should match
                const correlationMatch = uiReqIdEchoed === localUiReqId ? '✓ MATCHES' : '✗ MISMATCH';
                
                htmlContent = html`
<strong class="text-error">❌ PROBE ERROR</strong>

<strong>Correlation Proof:</strong>
<code class="code-block">
UI_REQ_ID_LOCAL:  ${localUiReqId}
UI_REQ_ID_ECHOED: ${uiReqIdEchoed} (${correlationMatch})
PROBE_NONCE_LOCAL: ${localProbeNonce}
PROBE_NONCE_ECHOED: ${response.meta?.probe_nonce || 'null'}
</code>

<strong>Structured Error (from backend):</strong>
<code class="code-block">
Code:    ${errorCode}
Message: ${errorMsg}
TraceID: ${traceId}
</code>

<strong>Backend Build Info:</strong>
<code class="code-block">
Build SHA: ${response.meta?.backend_build_sha || '—'}
UI Build SHA: ${response.meta?.ui_build_sha || 'null'}
Response Time: ${response.meta?.ts_utc || '—'}
</code>

<strong>Full Response JSON:</strong>
<pre class="code-block-multi">
${JSON.stringify(response, null, 2)}
</pre>
`;
                panelEl.classList.add('text-error');
                panelEl.classList.remove('text-success');
            }
            
            setSafeHtml(panelEl, htmlContent);
        }
        
        // Update status with local IDs (proof of correlation)
        if (response.ok) {
            if (statusEl) statusEl.textContent = `✅ Probe completed at ${new Date().toLocaleTimeString()} | nonce: ${localProbeNonce}`;
        } else {
            // BACKBONE #3: Never show "unknown" - show actual error code from backend
            const errorCode = response.error?.code || 'UNSPECIFIED';
            if (statusEl) statusEl.textContent = `❌ Probe error: ${errorCode} | nonce: ${localProbeNonce}`;
        }
        
        // Legacy: Extract and display key fields (for backward compatibility - already set above)
        // Note: ui_req_id and probe_nonce are set IMMEDIATELY (lines ~1476-1478)
        // Only backend-specific fields (build_sha, forge_env) are updated here
        // This preserves the local IDs even if backend response is slow or fails

    } catch (err) {
        // CRITICAL: Preserve local IDs even on invoke error (never lose correlation)
        // Use normalizeInvokeError to safely extract and serialize all error details
        const normalized = normalizeInvokeError(err);
        
        // Update backend-specific fields with UNKNOWN (indicates backend wasn't reached)
        const buildShaEl = document.getElementById('probe-backend-build-sha');
        const envEl = document.getElementById('probe-forge-env');
        if (buildShaEl) buildShaEl.textContent = 'UNKNOWN';
        if (envEl) envEl.textContent = 'UNKNOWN';
        
        // Display error but keep local IDs visible in metrics section
        if (panelEl) {
            const localIdsPreserved = html`
<strong class="text-error">❌ INVOKE ERROR</strong>

<strong>Local Correlation IDs (preserved despite error):</strong>
<code class="code-block">
UI_REQ_ID_LOCAL=${localUiReqId}
PROBE_NONCE_LOCAL=${localProbeNonce}
</code>

<strong>Backend Status:</strong>
<code class="code-block">
Build SHA: UNKNOWN
Forge Env: UNKNOWN
</code>

<strong>Error Details:</strong>
<strong>Error Kind:</strong> ${normalized.kind}
<strong>Error Code:</strong> ${normalized.code}
<strong>Error Message:</strong> ${normalized.message}
<strong>Trace ID:</strong> ${normalized.traceId}
${normalized.stack ? html`<strong>Stack:</strong> ${normalized.stack.substring(0, 500)}` : ''}

<strong>Full Error JSON:</strong>
<pre class="code-block-multi">
${normalized.raw}
</pre>

<strong>Recovery:</strong> Check logs for backend execution (nonce grep commands are set above). If backend received the invoke, nonce should be in logs despite frontend error.
`;
            setSafeHtml(panelEl, localIdsPreserved);
            panelEl.classList.add('text-error');
            panelEl.classList.remove('text-success');
            panelEl.classList.add('visible');
        }
        
        // Status message includes local nonce and error code (essential for debugging)
        if (statusEl) statusEl.textContent = `❌ Invoke error: code=${normalized.code} | nonce: ${localProbeNonce}`;
        console.error('[RunProbe_Error]', { normalized: safeToken(normalized, 'none'), localIds: { localUiReqId: safeToken(localUiReqId, 'none'), localProbeNonce: safeToken(localProbeNonce, 'none') }, raw: safeToken(err, 'none') });
    } finally {
        if (btnEl) btnEl.disabled = false;
    }

};

// ============================================================================
// RUNTIME ERROR SURFACING (PHASE 2)
// ============================================================================

function surfaceErrorInUI(errorType: string, errorMsg: string, stack?: string) {
    try {
        const panelEl = document.getElementById('probe-response-panel');
        if (panelEl) {
            panelEl.classList.add('visible');
            const displayMsg = `[${errorType}] ${errorMsg}${stack ? '\n' + stack.substring(0, 200) : ''}`;
            panelEl.textContent = displayMsg;
            panelEl.classList.add('error-panel');
        }
    } catch (e) {
        console.error('[UI] Failed to surface error:', errorFields(e).errorClass);
    }
}

// Global error handler: uncaught exceptions
window.addEventListener('error', (event: ErrorEvent) => {
    console.error('[GLOBAL_ERROR]', errorFields(event.error).errorClass);
    surfaceErrorInUI('RUNTIME_ERROR', event.message, event.error?.stack);
});

// Global error handler: unhandled promise rejections
window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    console.error('[UNHANDLED_REJECTION]', errorFields(event.reason).errorClass);
    const msg = event.reason instanceof Error ? event.reason.message : String(event.reason);
    surfaceErrorInUI('UNHANDLED_REJECTION', msg, event.reason?.stack);
});

// ============================================================================
// EXPORT BUTTONS & UTILITIES
// ============================================================================

function wireExportButtons() {
    try {
        const probeBtn = document.getElementById('probe-run-btn');
        const refreshBtn = document.getElementById('refresh-now-btn');
        const copyBtn = document.getElementById('copy-summary-btn');
        const jsonBtn = document.getElementById('download-json-btn');
        const csvBtn = document.getElementById('download-csv-btn');
        const exportSnapshotBtn = document.getElementById('export-trust-snapshot-btn');

        // PHASE 2: Wire probe button (no inline onclick)
        // Helper: Log button click with markers
        const logButtonClick = (buttonName: string) => {
            const ts = new Date().toISOString();
            const req_id = `btn_req_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`;
            console.log(JSON.stringify({
                marker: '[UI_BTN_CLICK]',
                button: safeToken(buttonName, 'none'),
                ui_req_id: safeToken(req_id, 'none'),
                ts: safeToken(ts, 'none'),
                uiReqId: safeToken(FT_UI_REQ_ID, 'none')
            }));
            return req_id;
        };

        // Helper: Log button completion with result
        const logButtonDone = (buttonName: string, ok: boolean, error?: any) => {
            const msg = ok
                ? { marker: '[UI_BTN_DONE]', button: buttonName, ok: true }
                : {
                    marker: '[UI_BTN_DONE]',
                    button: buttonName,
                    ok: false,
                    error_name: error?.name || 'Unknown',
                    error_message: error?.message || String(error),
                    error_code: error?.code || 'UNKNOWN'
                  };
            console.log(JSON.stringify({ marker: '[UI_BTN_DONE]', button: safeToken(msg.button, 'none'), ok: msg.ok === true, error_name: msg.ok ? undefined : safeToken((msg as any).error_name, 'none'), error_code: msg.ok ? undefined : safeToken((msg as any).error_code, 'none') }));
        };

        if (probeBtn) {
            probeBtn.addEventListener('click', async (e) => {
                e.preventDefault();
                const req_id = logButtonClick('RunProbe');
                try {
                    await window.runProbe();
                    logButtonDone('RunProbe', true);
                } catch (err) {
                    logButtonDone('RunProbe', false, err);
                    console.error('[UI] Probe click handler error:', errorFields(err).errorClass);
                    const panelEl = document.getElementById('probe-response-panel');
                    if (panelEl) {
                        panelEl.classList.add('visible');
                        panelEl.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
                    }
                }
            });
        }

        if (refreshBtn) {
            refreshBtn.addEventListener('click', async () => {
                const req_id = logButtonClick('RefreshNow');
                try {
                    await window.refreshNow();
                    logButtonDone('RefreshNow', true);
                } catch (err) {
                    logButtonDone('RefreshNow', false, err);
                }
            });
        }
        if (copyBtn) {
            copyBtn.addEventListener('click', async () => {
                const req_id = logButtonClick('CopySummary');
                try {
                    await window.copySummary();
                    logButtonDone('CopySummary', true);
                } catch (err) {
                    logButtonDone('CopySummary', false, err);
                }
            });
        }
        if (jsonBtn) {
            jsonBtn.addEventListener('click', async () => {
                const req_id = logButtonClick('DownloadJSON');
                try {
                    await window.downloadJSON();
                    logButtonDone('DownloadJSON', true);
                } catch (err) {
                    logButtonDone('DownloadJSON', false, err);
                }
            });
        }
        if (csvBtn) {
            csvBtn.addEventListener('click', async () => {
                const req_id = logButtonClick('DownloadCSV');
                try {
                    await window.downloadCSV();
                    logButtonDone('DownloadCSV', true);
                } catch (err) {
                    logButtonDone('DownloadCSV', false, err);
                }
            });
        }
        if (exportSnapshotBtn) {
            exportSnapshotBtn.addEventListener('click', async () => {
                const req_id = logButtonClick('ExportSnapshot');
                try {
                    await handleExportTrustSnapshot();
                    logButtonDone('ExportSnapshot', true);
                } catch (err) {
                    logButtonDone('ExportSnapshot', false, err);
                }
            });
        }

        // Verify all buttons are present
        if (!refreshBtn || !copyBtn || !jsonBtn || !csvBtn) {
            showExportToast('err', 'UI misconfigured: missing button element.');
        }
    } catch (e) {
        // Silent catch
        console.error('[UI] wireExportButtons error:', errorFields(e).errorClass);
    }
}

// ============================================================================
// UI SERVE PROOF BANNER (USER-VISIBLE)
// ============================================================================
// Display the UI build SHA, time, and loaded scripts in a visible banner
// This proves which exact code is running in production
(function initializeServeProofBanner() {
  try {
    const banner = document.getElementById('ui-serve-proof-banner');
    if (!banner) return;
    
    // Collect loaded script URLs
    const scriptUrls: string[] = [];
    for (const script of document.scripts) {
      if (script.src) {
        scriptUrls.push(script.src);
      }
    }
    
    // Make banner visible and populate with UI build info
    // CSS styles are already loaded from static ft_styles.css file
    banner.className = 'ft-ui-serve-proof-banner';
    
    const strong = document.createElement('strong');
    strong.textContent = '[UI_SERVE_PROOF]';
    banner.appendChild(strong);
    
    banner.appendChild(document.createTextNode(' UI_GIT_SHA='));
    const code1 = document.createElement('code');
    code1.textContent = UI_GIT_SHA;
    banner.appendChild(code1);
    
    banner.appendChild(document.createTextNode(' UI_BUILD_TIME='));
    const code2 = document.createElement('code');
    code2.textContent = UI_BUILD_TIME_UTC;
    banner.appendChild(code2);
    
    banner.appendChild(document.createTextNode(' SCRIPT_SRC='));
    const code3 = document.createElement('code');
    code3.textContent = scriptUrls.join(' | ');
    banner.appendChild(code3);
    
    banner.appendChild(document.createTextNode(' UI_REQ_ID='));
    const code4 = document.createElement('code');
    code4.textContent = FT_UI_REQ_ID;
    banner.appendChild(code4);
  } catch (err) {
    console.error('[UI_SERVE_PROOF_BANNER] Error:', errorFields(err).errorClass);
  }
})();

// ============================================================================
// SERVE MISMATCH DETECTOR (FILENAME-BASED CACHE-BUST VERIFICATION)
// ============================================================================
/**
 * Detect if UI served from Forge CDN is stale.
 * 
 * Compares:
 * - runtimeSha: __FT_BUILD_SHA__ (from bundled code)
 * - filenameFromLoadedScript: extracted from app.<SHA>.js URL
 * 
 * If they differ: RED banner [UI_SERVE_MISMATCH]
 * If they match: BLUE banner [UI_SERVE_OK]
 * 
 * This makes CDN staleness VISIBLE without DevTools.
 */
(function initializeServeMismatchDetector() {
  // Console-only. Never rendered into the customer interface: the result is not customer information and the raw script URLs contain
  // encoded installation context. Nothing is relayed to the backend (LMR-02).
  try {
    const result = evaluateServeIdentity({
      runtimeSha: UI_GIT_SHA || 'UNKNOWN',
      scriptSrcs: Array.from(document.scripts).map(sc => sc.src || '').filter(Boolean),
    });
    if (result.status === 'MISMATCH') {
      console.error('[UI_SERVE_MISMATCH]', { status: safeToken(result.status, 'none'), filenameCheck: result.filenameCheck, reason: safeToken(result.reason, 'none'), ui_req_id: safeToken(FT_UI_REQ_ID, 'none') });
    } else {
      console.log('[UI_SERVE_IDENTITY]', { status: result.status, filenameCheck: result.filenameCheck, ui_req_id: safeToken(FT_UI_REQ_ID, 'none') });
    }
  } catch (err) {
    console.error('[SERVE_MISMATCH_DETECTOR]', errorFields(err).errorClass);
  }
})();

// ============================================================================
// PHASE 1: BUILD IDENTITY PROOF (CONSOLIDATED)
// ============================================================================
// Proves the UI is running the expected bundle with correct semantics:
// - repo_git_sha_short: from source control (NOT the same as bundle hash)
// - ui_bundle_hash: from the executing script filename
// - identity_consistent: true iff executing script URL includes bundle hash
// DO NOT compare git_sha with bundle_hash; they serve different purposes.
// ============================================================================

function logUiBuildIdentityProof() {
  try {
    const proof = (window as any).__FT_RUNTIME_ENTRY_PROOF__;
    
    const ui_bundle_hash = proof?.ui_entry_bundle_hash ?? null;
    const repo_git_sha_short = proof?.ui_git_sha ?? null;
    const executing_script_url = proof?.ui_entry_bundle_url ?? null;
    const windowHref = safeHref();
    
    // Collect all script srcs
    const allScriptSrcs = Array.from(document.querySelectorAll('script[src]'))
      .map((s: any) => (s.src ? safeAssetName(s.src) : ''))
      .filter((s: string) => s.length > 0);
    
    // Verify consistency: if we have both bundle hash and URL, ensure URL contains hash
    const identity_consistent = (() => {
      if (!ui_bundle_hash || !executing_script_url) return false;
      return executing_script_url.includes(ui_bundle_hash);
    })();
    
    console.log('[UI_BUILD_IDENTITY_PROOF]', {
      repo_git_sha_short: safeToken(repo_git_sha_short, 'none'),
      ui_bundle_hash: safeToken(ui_bundle_hash, 'none'),
      executing_script_url: executing_script_url ? safeToken(safeAssetName(executing_script_url), 'none') : null,
      windowHref: safeToken(windowHref, 'none'),
      allScriptSrcs: safeToken(allScriptSrcs.slice(0, 5), 'none'), // Limit to first 5 for readability
      identity_consistent: safeToken(identity_consistent, 'none'),
      timestamp: safeToken(new Date().toISOString(), 'none'),
    });
  } catch (e) {
    console.error('[UI_BUILD_IDENTITY_PROOF_ERROR]', errorFields(e).errorClass);
  }
}

// ============================================================================
// PHASE 2: SINGLE MAPPING FUNCTION + FAIL-CLOSED GUARDS
// ============================================================================
// Rules:
// - mapDashEnvelopeV1 is the ONLY function allowed to map backend response -> state
// - It enforces schema version v1 and canonical envelope structure
// - On failure, returns explicit ERROR/DEGRADED state (never leaves undefined)
// - assertNonNullDashboardState prevents undefined state from reaching store
// ============================================================================

// NOTE: mapDashEnvelopeV1, assertNonNullDashboardState, and logRawDashboardEnvelope
// are now imported from dashEnvelope.ts (shared with tests).
// DO NOT define them locally here.

// ============================================================================
// INITIALIZATION
// ============================================================================

// Wire buttons on DOM ready
function onDOMReady() {
    // ========================================================================
    // CRITICAL: Await bridge availability check before proceeding
    // NEVER throw uncaught error; gracefully stop if bridge fails
    // ========================================================================
    (async () => {
      try {
        const result = await bridgeProbePromise;
        if (!result.ok) {
          console.error("[UI_BRIDGE_RUNTIME_CHECK] Bridge not available. Fatal panel rendered. Stopping boot.");
          document.body.classList.add("ft-bridge-failed");
          return; // Stop all further initialization - NO THROW
        }
        
        // Bridge is working - mark as verified and proceed
        document.body.classList.add("ft-bridge-verified");
        console.log("[UI_BRIDGE_RUNTIME_CHECK] Bridge verified. Proceeding with full initialization.");
        
        // G20 (non-production auditor-global-page variant only): the auditor page has its own startup path and never runs the administrator dashboard boot.
        if (await bootAuditorEntryIfApplicable(forgeView as any, (k: string, pl: Record<string, unknown>) => safeInvoke(k, pl, FT_UI_REQ_ID))) return;
        proceedWithBoot();
      } catch (err) {
        console.error("[UI_BRIDGE_RUNTIME_CHECK] Error awaiting bridge probe:", errorFields(err).errorClass);
        document.body.classList.add("ft-bridge-error");
        return; // Stop gracefully - NO THROW
      }
    })();
}

// ============================================================================
// GLOBAL STATE STORAGE (for invariant guard)
// ============================================================================
let currentL0DashboardState: L0DashboardState | null = null;

async function proceedWithBoot() {
    // Initialize proof node early (will be updated when envelope arrives)
    ftUpdateProofNode();
    
    wireExportButtons();
    initScopeScreenExportProvenance();

    // ========================================================================
    // NATIVE RESIZE HANDLER (CSP-safe, no iframe-resizer)
    // ========================================================================
    // Theme (light/dark): view.theme.enable() when hosted, browser colour scheme otherwise. Never throws; no timers.
    initTheme({ view: forgeView as any }).catch(() => undefined);

    initResizeHandler().catch((err) => {
      console.warn("[UI_BOOT] Failed to initialize resize handler:", errorFields(err).errorClass);
      // Non-fatal - gadget continues to work
    });
    
    // ========================================================================
    // PHASE 1: Log consolidated build identity proof
    // ========================================================================
    logUiBuildIdentityProof();

    // LMR-02: UI-local marker (no backend relay)
    // ========================================================================
    recordUiProofMarker('UI_ENTRY_RUNTIME_PROOF', {
      ui_git_sha: UI_IDENTITY.ui_git_sha,
      ui_bundle_hash: UI_IDENTITY.ui_bundle_hash,
      ui_git_time: UI_IDENTITY.ui_git_time_iso,
    });
    
    // ========================================================================
    // Layer-0 Marketplace: Load dashboard state at startup (dumb reader pattern)
    // ========================================================================
    (async () => {
      // v7.46: Preserve raw resolver envelope for export eligibility computation.
      // The L0 mapper strips exportGateReasonCodeNormalized — we need the raw envelope
      // so computeExportEligibilityFromBackend() can read backend truth directly.
      let _rawResolverEnvelope: any = null;
      try {
        // STEP 1: Invoke backend resolver (single call only)
        const invokeResult = await forgeInvoke('ft_getDashboardState_v1', {});
        
        // STEP 2: Extract resolver response from invoke wrapper
        // forgeInvoke wraps result as { ok: true, value: {...} } or { ok: false, error: {...} }
        // We need to extract the actual resolver response for the mapper
        let resolverResponse: any;
        if (invokeResult.ok === true) {
          resolverResponse = invokeResult.value;
        } else {
          // Bridge error - treat as hard error
          resolverResponse = {
            status: 'HARD_ERROR',
            schemaVersion: 'v1',
            error: {
              code: invokeResult.error.code,
              message: invokeResult.error.message
            }
          };
        }
        
        // v7.46: Store raw envelope BEFORE mapping (for export eligibility backend truth)
        _rawResolverEnvelope = resolverResponse;
        
        // STEP 3: Map resolver response to dashboard state
        const mappedState = mapL0SnapshotResponse(resolverResponse);
        
        // STEP 3b: Apply invariant guard (merge with previous state)
        // Prevents AVAILABLE→NO_SNAPSHOT downgrade unless explicitly allowed
        const dashState = mergeDashboardState(currentL0DashboardState, mappedState);
        
        // A2-ui / A5: Fetch build provenance info for AVAILABLE snapshots
        if (dashState.status === 'AVAILABLE') {
          try {
            const defaultVariant = 'latest';
            const variantResponse = await safeInvoke('getSnapshotVariant', {
              variant: defaultVariant,
            }, FT_UI_REQ_ID);
            
            if (variantResponse && variantResponse.ok) {
              dashState.selectedVariant = defaultVariant;
              dashState.buildInfo = {
                buildSha: variantResponse.buildSha,
                buildTimeUtc: variantResponse.buildTimeUtc,
              };
            }
          } catch (err) {
            // Fail gracefully - provenance fetch is non-critical
            console.log('[PROVENANCE_FETCH_ERROR]', errorFields(err).errorClass);
          }
        }
        
        // Store current state for next update
        currentL0DashboardState = dashState;
        
        // === BACKBONE FIX: Log deterministic state marker immediately after dash state is fixed ===
        const stateStatus = dashState.status || 'UNKNOWN';
        const stateReason = dashState.reason || dashState.error || 'NONE';
        console.log(JSON.stringify({
          marker: '[FT_STATE]',
          status: stateStatus,
          reason: safeToken(stateReason, 'none'),
          uiReqId: safeToken(FT_UI_REQ_ID, 'none'),
          ts: safeToken(new Date().toISOString(), 'none'),
        }));
        
        // STEP 4: Render dashboard (AVAILABLE, NO_SNAPSHOT, INVALID_SNAPSHOT, or HARD_ERROR only)
        const dashboard = renderL0Dashboard(dashState);
        document.body.innerHTML = '';
        document.body.appendChild(dashboard);

        // First evidence collection ("Refresh now") for NO_SNAPSHOT / INVALID_SNAPSHOT: wired immediately after render so the button works as
        // soon as it is visible. Implementation: collectFirstEvidence() at the end of this module.
        const firstRunBtn = document.getElementById('ft-first-run-collect-btn') as HTMLButtonElement | null;
        if (firstRunBtn) firstRunBtn.addEventListener('click', () => { void collectFirstEvidence(firstRunBtn, document.getElementById('ft-first-run-status')); });
        if (firstRunBtn) void mountFirstRunPreflight(firstRunBtn);
        wireDeleteStoredEvidence();
        wirePrivacyErasure((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R76 B: privacy section next to the deletion UI
        wirePrivacyFreeText((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R76 PRIV4: free-text scan and certified redaction
        wireIdentityConsent((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R76 IDENT: customer-controlled identity-persistence consent card
        wireWriteRestore((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R77 WRITE C2: closed section, requests nothing until opened; off by default, not wired in the shell
        wireWriteTask((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R77 WC-C1: closed section, requests nothing until opened; off by default, not wired in the shell
        wireOpsInbox((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R77 OPS-JOURNEY 2: recommendation inbox (closed section; free-floor list works in the shipped build)
        wireOpsRecert((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R77 OPS-JOURNEY 3: access recertification (closed section; observation, decisions, second-person risk approval)
        wireOpsJourney((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R77 OPS-JOURNEY: closed section, requests nothing until opened; off by default, not wired in the shell
        wireOpsBulk((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R77 OPS-JOURNEY 2: bulk clean-up screens (closed section; execution adapter not wired in the shell)
        wireOpsRestoreJourneys((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R77 OPS-RESTORE / OPS-ACCESS / OPS-RECERT: three closed sections, request nothing until opened; off by default, not wired in the shell
        wireOpsBackupJourneys((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R77 OPS-BACKUP / OPS-LICENCE: two closed sections, request nothing until opened; off by default, not wired in the shell
        wirePolicyEnforce((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R77 item 14: closed section, requests nothing until opened; policies are detect + propose only
        wireOpsDeployJourney((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R77 OPS-DEPLOY: one closed section; request nothing until opened; off by default, not wired in the shell
        wireSigningKeys((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R76H: read-only signing key id / fingerprint / history card (compare with the published list)
        wireEvidenceRetention((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R77: raw-evidence retention card (computed coverage, truncation, acknowledgements)
        wireAuditRetention((k, p) => safeInvoke(k, p, FT_UI_REQ_ID));   // R76 AUDIT3: audit-log retention card (computed effective retention, truncation warning, bounded settings)
        document.querySelectorAll<HTMLButtonElement>('.ft-history-export-btn').forEach(b => b.addEventListener('click', () => { void downloadEvidencePack(b.getAttribute('data-snapshot-id') || '', b, document.getElementById('ft-history-export-status')); }));


        // ================================================================
        // ECL-ENTERPRISE-HARDENING: Mount panel into dedicated visible placeholder
        // FT_ECL_UI_RENDER_GUARD_V1 — ACTIVE boot path (proceedWithBoot)
        // Renders into #ft-ecl-enterprise-mount — never hidden, never body-appended
        // ================================================================
        console.log('[FT_PROOF] UI_ECL_PANEL_RENDER_INTENT=1');
        const _ftEclMount = document.getElementById('ft-ecl-enterprise-mount');
        if (!_ftEclMount && dashState.status !== 'AVAILABLE') {
            // The governance mount exists only in the AVAILABLE layout. NO_SNAPSHOT / INVALID_SNAPSHOT / HARD_ERROR (including a new
            // installation's first run) render without it by design, so there is nothing to mount. Not an error.
            console.info('[FT_PROOF] UI_ECL_MOUNT_NOT_APPLICABLE_FOR_STATUS=' + String(dashState.status));
        } else if (!_ftEclMount) {
            // Phase4.1.1: screen-aware mount guard — scope screen has no ECL mount
            const isScopeScreen = !!(document.body && document.body.innerText &&
                document.body.innerText.includes('Scope Boundaries & Explicit Non-Goals'));
            if (isScopeScreen) {
                // Scope screen does not contain the enterprise mount node — skip init entirely
                console.info('[FT_PROOF] UI_ECL_MOUNT_SKIPPED_SCOPE_SCREEN=1');
            } else {
                // NOT on scope screen — mount is required; keep fail-closed
                console.error('[FT_PROOF] UI_ECL_MOUNT_MISSING=1');
                console.error('[FT_PROOF] UI_ECL_MOUNT_REQUIRED_BUT_MISSING=1');
                throw new Error('ECL mount missing — ft-ecl-enterprise-mount not found in DOM');
            }
        } else {
            console.log('[FT_PROOF] UI_ECL_PANEL_MOUNTED=1');
            try {
                const _eclPanelEl = EnterpriseGovernancePanel();
                _ftEclMount.appendChild(_eclPanelEl);
                // R77 B12/B13/B16: limited migration readiness (two inventory files, names only). Render and call only; the server re-authorises every call and the switch is default OFF.
                try { mountMigrationReadiness(_ftEclMount, (k, p) => safeInvoke(k, p, FT_UI_REQ_ID)); } catch (mrErr: any) { console.error('[FT_MR] panel failed', errorFields(mrErr).errorClass); }
            } catch (eclWireErr: any) {
                console.error('[FT_ECL] CRITICAL: Enterprise Governance Panel instantiation failed', errorFields(eclWireErr).errorClass);
            }
            // Collection guidance (UX-001): the server-built guidance of the newest active collection job. Render only; administrators only (a refusal renders nothing).
            try {
                const _cgHost = document.createElement('div');
                _cgHost.id = 'ft-collection-guidance-mount';
                _ftEclMount.appendChild(_cgHost);
                let _frStatus: HTMLElement | null = null; let _monMsg = '';
                let _showAll: (() => void) | null = null; let _takeSnapshot: (() => void) | null = null;
                const _cgLoad = async (): Promise<void> => {
                    const r = await safeInvoke('ft_getCollectionStatus_v1', {}, FT_UI_REQ_ID);
                    const jobs = r && r.ok && r.data && Array.isArray(r.data.activeJobs) ? r.data.activeJobs : [];
                    let node = jobs.length > 0 ? renderCollectionGuidance(jobs[0].guidance, {
                        onRefresh: () => { void _cgLoad(); },
                        // CORRECTIVE: durable continuation. The server finds the installation's active job; no client request id is needed, so reload, tab close and device change are safe.
                        onContinue: jobs[0].contextKind !== 'ADMIN_INITIATED' ? undefined : () => { void (async () => {
                            for (let n = 0; n < 40; n++) {
                                const rr = await safeInvoke('ft_resumeCollectionJob_v1', {}, FT_UI_REQ_ID);
                                if (!(rr && rr.ok && rr.data) || rr.data.continuation !== 'CALL_RESUME_AGAIN') break;
                            }
                            await _cgLoad();
                        })().catch(() => { void _cgLoad(); }); },
                        onStop: jobs[0].contextKind !== 'ADMIN_INITIATED' ? undefined : () => { void (async () => { await safeInvoke('ft_abandonCollectionJob_v1', { jobId: jobs[0].jobId, confirm: true }, FT_UI_REQ_ID); await _cgLoad(); })().catch(() => { void _cgLoad(); }); },
                    }) : null;
                    if (!node && jobs.length === 0) {
                        // No active job: show the server-built first-run preflight (UX-002). Render only.
                        const pf = await safeInvoke('ft_getCollectionPreflight_v1', {}, FT_UI_REQ_ID);
                        node = pf && pf.ok ? renderCollectionPreflight(pf.data, { onRefresh: () => { void _cgLoad(); } }) : null;
                    }
                    // The guide from install to the first trustworthy result (server-built). It is shown above the collection guidance; its actions call the controls below.
                    const gr = await safeInvoke('ft_getFirstRunGuide_v1', {}, FT_UI_REQ_ID);
                    const _exportRunId: string | null = gr && gr.ok && typeof gr.data.exportRunId === 'string' ? gr.data.exportRunId : null;
                    const guide = gr && gr.ok ? renderFirstRun(gr.data, {
                        START_COLLECTION: () => { void (async () => {
                            const id = `ui-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
                            for (let n = 0; n < 40; n++) {
                                const r = await safeInvoke('ft_startCollectionJob_v1', { clientRequestId: id, collectionKind: 'FULL' }, FT_UI_REQ_ID);
                                if (!(r && r.ok && r.data)) { if (_frStatus) _frStatus.textContent = String((r && (r.nextStep || r.reason)) || 'The collection could not be started.'); return; }
                                if (r.data.continuation === 'CALL_AGAIN_WITH_SAME_CLIENT_REQUEST_ID') { if (_frStatus) _frStatus.textContent = 'Collecting... this continues by itself.'; continue; }
                                break;
                            }
                            await _cgLoad();
                        })().catch(() => { if (_frStatus) _frStatus.textContent = 'The collection could not be started.'; }); },
                        SHOW_REVIEWS: () => { if (_showAll) _showAll(); }, TAKE_SNAPSHOT: () => { if (_takeSnapshot) _takeSnapshot(); },
                        EXPORT_EVIDENCE: () => { void (async () => {
                            const out = await runExport({ invoke: (k, p) => safeInvoke(k, p, FT_UI_REQ_ID), runRef: _exportRunId ?? '', hasher: webHasher(window.crypto.subtle), onProgress: (t) => { if (_frStatus) _frStatus.textContent = t; } });
                            if (!out.ok) { if (_frStatus) _frStatus.textContent = out.message; return; }
                            const url = URL.createObjectURL(new Blob([out.bytes as unknown as BlobPart], { type: 'application/zip' }));
                            const a = document.createElement('a'); a.href = url; a.download = out.filename; document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
                            if (_frStatus) _frStatus.textContent = `Evidence pack downloaded (${out.filename}, ${out.fileCount} files). SHA-256 ${out.sha256.slice(0, 16)}... Verify it offline with the FirstTry verifier.${omissionNotice(out.omitted)}`;
                        })().catch(() => { if (_frStatus) _frStatus.textContent = 'The export could not be completed. Nothing was downloaded.'; }); },
                    }) : null;
                    _frStatus = guide ? guide.status : null;
                    // Monitoring switches (R76): the server's switch catalogue and the pump's failure status; a change goes to the server, which authorises, audits and applies it.
                    const _monVersion = r && r.ok && r.data && r.data.flags ? r.data.flags.version : null;
                    const _mon = r && r.ok && r.data && _monVersion !== null ? renderMonitoringSwitches(r.data.monitoring, { onChange: (patch) => { void (async () => {
                        const res = await safeInvoke('ft_setCollectionFlags_v1', { expectedVersion: _monVersion, ...patch }, FT_UI_REQ_ID);
                        _monMsg = res && res.ok ? 'Saved. The change applies from the next scheduled run.' : String((res && (res.nextStep || res.reason || res.message)) || 'The change could not be saved.');
                        await _cgLoad();
                    })().catch(() => { _monMsg = 'The change could not be saved.'; void _cgLoad(); }); } }) : null;
                    if (_mon && _monMsg) { _mon.status.textContent = _monMsg; _monMsg = ''; }
                    _cgHost.replaceChildren(...(guide ? [guide.root] : []), ...(_mon ? [_mon.root] : []), ...(node ? [node] : []));
                };
                void _cgLoad().catch(() => { _cgHost.replaceChildren(); });
                // Administrator reviews: a view picker, saved views, the inventory file, the before/after report and a file comparison. On request only; every display is server-built.
                const _rvHost = document.createElement('div');
                _rvHost.id = 'ft-admin-reviews-mount';
                const _rvOut = document.createElement('div'); _rvOut.setAttribute('aria-live', 'polite');
                const _rvStatusRef: { el: HTMLElement | null } = { el: null };
                const _say = (t: string) => { if (_rvStatusRef.el) _rvStatusRef.el.textContent = t; };
                const _download = (name: string, text: string, type: string) => { const url = URL.createObjectURL(new Blob([text], { type })); const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url); };
                const _showKeys = async (keys: string[]) => {
                    const nodes: HTMLElement[] = []; let refusal = ''; let refusalNext = ''; let notPermitted = false;
                    for (const key of keys) {
                        const r = await safeInvoke(key, {}, FT_UI_REQ_ID);
                        const n = r && r.ok && r.data ? renderReview(r.data.display) : null;
                        if (n) nodes.push(n); else if (r && !r.ok && typeof r.nextStep === 'string' && !refusal) { refusal = String(r.reason); refusalNext = String(r.nextStep); notPermitted = r.debugCode === 'NOT_ADMINISTRATOR'; }
                    }
                    if (nodes.length === 0) nodes.push(renderUnavailable('Review', notPermitted ? 'NOT_PERMITTED' : 'UNKNOWN', refusal || 'The review could not be shown.', refusalNext || 'Show the review again. If it stays empty, download the support details from the toolbar and send them to support.'));
                    _rvOut.replaceChildren(...nodes);
                    if (nodes[0] instanceof HTMLElement) nodes[0].focus();
                };
                const _loadToolbar = async (): Promise<void> => {
                    const vr = await safeInvoke('ft_getReviewViews_v1', {}, FT_UI_REQ_ID);
                    const tb = vr && vr.ok ? renderReviewToolbar(vr.data, {
                        onShow: (v) => { void _showKeys(v.reviews.map((r) => r.key)).catch(() => _rvOut.replaceChildren()); },
                        onSave: (name, ids, seq) => { void (async () => {
                            const cur = vr.data.saved.map((v: any) => ({ name: v.name, reviews: v.reviews.map((r: any) => r.id) }));
                            const r = await safeInvoke('ft_saveReviewViews_v1', { views: [...cur, { name, reviews: ids }], expectedSeq: seq }, FT_UI_REQ_ID);
                            if (r && r.ok) { _say('View saved.'); await _loadToolbar(); } else _say(String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.reasons && r.reasons[0]) || r.reason)) || 'The view could not be saved.'));
                        })().catch(() => _say('The view could not be saved.')); },
                        onDownloadSnapshot: () => { void (async () => {
                            const r = await safeInvoke('ft_exportInventorySnapshot_v1', {}, FT_UI_REQ_ID);
                            if (!(r && r.ok && r.data)) { _say(String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : r.code)) || 'No inventory version to export. Take a snapshot first.')); return; }
                            _download(String(r.data.filename), JSON.stringify(r.data.document), 'application/json'); _say(`Inventory file downloaded (${String(r.data.filename)}). It is not a backup and cannot be restored by this app.`);
                        })().catch(() => _say('The file could not be prepared.')); },
                        onProject: (key, asText) => { void (async () => {
                            const r = await safeInvoke('ft_getProjectReview_v1', { key }, FT_UI_REQ_ID);
                            if (!(r && r.ok && r.data)) { _say(String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.reasons && r.reasons[0]) || r.code)) || 'The project review could not be shown.')); return; }
                            if (asText) { _download(`project-review-${key}.txt`, String(r.data.text), 'text/plain'); _say('Project review downloaded as text.'); return; }
                            const n = renderReview(r.data.display);
                            if (n) { _rvOut.replaceChildren(n); _say('Project review shown below.'); } else _say('The project review could not be shown.');
                        })().catch(() => _say('The project review could not be shown.')); },
                        onReport: (asJson, projectKeys) => { void (async () => {
                            _say('Preparing the review report. This can take a moment.');
                            const r = await safeInvoke('ft_getReviewReport_v1', projectKeys.length > 0 ? { projectKeys } : {}, FT_UI_REQ_ID);
                            if (!(r && r.ok && r.data && typeof r.data.text === 'string')) { _say(String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.reasons && r.reasons[0]) || r.code)) || 'The review report could not be prepared.')); return; }
                            if (asJson) _download(String(r.data.filename).replace(/\.txt$/, '.json'), JSON.stringify(r.data.document), 'application/json'); else _download(String(r.data.filename), String(r.data.text), 'text/plain');
                            _say('Review report downloaded. It lists what was not read. It is not a certification.');
                        })().catch(() => _say('The review report could not be prepared.')); },
                        onExtended: (collect) => { void (async () => {
                            const r = await safeInvoke(collect ? 'ft_collectExtendedDatasets_v1' : 'ft_getExtendedCoverage_v1', {}, FT_UI_REQ_ID);
                            const disp = r && r.ok && r.data ? (collect && r.data.status === 'DISABLED' ? null : r.data.display) : null;
                            if (collect && r && r.ok && r.data && r.data.status === 'DISABLED') { _say('Reading the extended datasets is switched off for this installation. Nothing was read.'); return; }
                            const n = disp ? renderReview(disp) : null;
                            if (n) { _rvOut.replaceChildren(n); _say('Extended dataset coverage shown below. A dataset that is not complete says what is not known.'); } else _say('The extended dataset coverage could not be shown.');
                        })().catch(() => _say('The extended dataset coverage could not be shown.')); },
                        onAttribution: (collect) => { void (async () => {
                            const r = await safeInvoke('ft_getChangeAttribution_v1', collect ? { collect: true } : {}, FT_UI_REQ_ID);
                            const n = r && r.ok && r.data ? renderReview(r.data.display) : null;
                            if (n) { _rvOut.replaceChildren(n); _say('Change attribution shown below. Absence of a record is not proof that nothing changed.'); } else _say('The change attribution could not be shown.');
                        })().catch(() => _say('The change attribution could not be shown.')); },
                        onSearch: (query) => { void (async () => {
                            const r = await safeInvoke('ft_searchInventory_v1', { query }, FT_UI_REQ_ID);
                            const n = r && r.ok && r.data ? renderReview(r.data.display) : null;
                            if (n) { _rvOut.replaceChildren(n); _say('Search results shown below. A section that is not complete can hide a match.'); } else _say(String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.reasons && r.reasons[0]) || r.code)) || 'The search could not be run. Take a snapshot first.'));
                        })().catch(() => _say('The search could not be run.')); },
                        onDocumentation: (asJson) => { void (async () => {
                            const r = await safeInvoke('ft_getConfigDocumentation_v1', {}, FT_UI_REQ_ID);
                            if (!(r && r.ok && r.data && typeof r.data.text === 'string')) { _say(String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.reasons && r.reasons[0]) || r.code)) || 'No inventory version to document. Take a snapshot first.')); return; }
                            if (asJson) _download(String(r.data.filename).replace(/\.txt$/, '.json'), JSON.stringify(r.data.document), 'application/json'); else _download(String(r.data.filename), String(r.data.text), 'text/plain');
                            _say('Configuration documentation downloaded. It lists what was not read. It is not a backup or a certification.');
                        })().catch(() => _say('The documentation could not be prepared.')); },
                        onSupport: () => { void (async () => {
                            const r = await safeInvoke('ft_getSupportDetails_v1', {}, FT_UI_REQ_ID);
                            if (!(r && r.ok && r.data && typeof r.data.text === 'string')) { _say(String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : r.code)) || 'The support details could not be prepared.')); return; }
                            _download('firsttry-support-details.txt', String(r.data.text), 'text/plain'); _say('Support details downloaded. Attach the file to your support request. It holds no Jira content or personal data.');
                        })().catch(() => _say('The support details could not be prepared.')); },
                        onDownloadReport: () => { void (async () => {
                            const r = await safeInvoke('ft_getBeforeAfter_v1', {}, FT_UI_REQ_ID);
                            if (!(r && r.ok && r.data && r.data.status === 'OK')) { _say('Take at least two field inventory snapshots first.'); return; }
                            _download(String(r.data.filename), String(r.data.reportText), 'text/plain'); _say('Before/after report downloaded.');
                        })().catch(() => _say('The report could not be prepared.')); },
                        onPlan: (kind, name, action) => { void (async () => {
                            const r = await safeInvoke('ft_planChange_v1', { kind, name, action }, FT_UI_REQ_ID);
                            const n = r && r.ok && r.data ? renderReview(r.data.display) : null;
                            if (n) { _rvOut.replaceChildren(n); _say('Plan shown below. It is a dry run: nothing was changed.'); } else _say(String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.reasons && r.reasons[0]) || r.code)) || 'The plan could not be made. Check the name.'));
                        })().catch(() => _say('The plan could not be made.')); },
                        onCompareFile: (text) => { void (async () => {
                            let doc: unknown; try { doc = JSON.parse(text); } catch (e) { _say('That file is not valid JSON.'); return; }
                            const r = await safeInvoke('ft_compareInventoryDocument_v1', { document: doc }, FT_UI_REQ_ID);
                            const n = r && r.ok && r.data ? renderReview(r.data.display) : null;
                            if (n) { _rvOut.replaceChildren(n); _say('Comparison shown below. Names on both sides are candidates only.'); } else _say(String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.reasons && r.reasons[0]) || r.code)) || 'The file could not be compared.'));
                        })().catch(() => _say('The file could not be compared.')); },
                    }) : null;
                    _rvStatusRef.el = tb ? tb.status : null;
                    _rvHost.replaceChildren(...(tb ? [tb.root] : []), _rvOut);
                };
                _rvHost.appendChild(_rvOut);
                _ftEclMount.appendChild(_rvHost);
                // R76d: exceptions view, management briefing reader and verification policy (render only; every call is re-authorised by the server).
                // R77: access intelligence (effective access, access on a date, before/after, utilisation, download). Render and call only; the server re-authorises every call.
                mountAccessIntelligence(_ftEclMount, (k, p) => safeInvoke(k, p, FT_UI_REQ_ID));
                // R77 FEAT-FIN: licence and seat review with an owner-entered price (potential, unverified figures only; the price is never stored).
                mountLicenceReview(_ftEclMount, (k, p) => safeInvoke(k, p, FT_UI_REQ_ID));
                mountGovernanceSections(_ftEclMount, (k, p) => safeInvoke(k, p, FT_UI_REQ_ID));
                // R76f: executable governance workflows (campaign creation, decisions, approvals, exceptions, independent verification). Render and call only; the server re-authorises every call.
                mountGovernanceWorkflows(_ftEclMount, (k, p) => safeInvoke(k, p, FT_UI_REQ_ID));
                // R76 final closure (GOVB): role management, remediation plans, evaluation policy and governance records (render + wiring; the server re-authorises every call).
                mountGovernanceAdmin(_ftEclMount, (k, p) => safeInvoke(k, p, FT_UI_REQ_ID));
                // R76c: evaluation-policy update notice for administrators (render only; the server decides whether a notice exists, what is missing, who may confirm). Hidden when there is nothing to say.
                try {
                    const _puText = (r: any, fallback: string): string => String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.message && r.message !== r.code ? r.message : (r.reasons && r.reasons[0]) || r.code))) || fallback);
                    const _puLoad = async (preview: boolean) => {
                        const n = await safeInvoke('ft_getPolicyUpgradeNotice_v1', {}, FT_UI_REQ_ID);
                        if (!(n && n.ok && n.data)) { _pu.showNotice(null); return; }
                        _pu.showNotice(n.data);
                        if (preview || (n.data as any).noticeState === 'AVAILABLE') { const p = await safeInvoke('ft_getPolicyUpgradePreview_v1', {}, FT_UI_REQ_ID); _pu.showPreview(p && p.ok ? p.data : null); }
                    };
                    const _pu = renderPolicyUpgradePanel({
                        onPreview: () => { void _puLoad(true).catch(() => { _pu.showOutcome('The policy update could not be read.'); }); },
                        onAccept: (expectedSelection, offeredPolicyHash) => {
                            void (async () => {
                                const r = await safeInvoke('ft_acceptPolicyUpgrade_v1', { expectedSelection, offeredPolicyHash }, FT_UI_REQ_ID);
                                if (r && r.ok && r.data) {
                                    const ra = (r.data as any).reassessment; const p = (r.data as any).policy;
                                    const re = ra && ra.status === 'RECORDED' ? ` The stored collection was re-assessed as a new assessment: ${Number(ra.findings) || 0} finding(s).` : ' The next collection is assessed under the new version.';
                                    _pu.showOutcome(`Evaluation policy upgraded to version ${p ? Number(p.version) : ''}. Earlier assessments are unchanged.${re}`);
                                } else _pu.showOutcome(_puText(r, 'The upgrade could not be completed. Nothing was changed.'));
                                await _puLoad(false);
                            })().catch(() => { _pu.showOutcome('The upgrade could not be completed. Nothing was changed.'); });
                        },
                        onDecline: (expectedSelection, offeredPolicyHash) => {
                            void (async () => {
                                const r = await safeInvoke('ft_declinePolicyUpgrade_v1', { expectedSelection, offeredPolicyHash }, FT_UI_REQ_ID);
                                _pu.showOutcome(r && r.ok ? 'Your selected policy is kept. This update is not announced again until a newer FirstTry policy is available.' : _puText(r, 'The decision could not be recorded.'));
                                await _puLoad(false);
                            })().catch(() => { _pu.showOutcome('The decision could not be recorded.'); });
                        },
                    });
                    _ftEclMount.insertBefore(_pu.root, _rvHost);
                    void _puLoad(false).catch(() => { _pu.showNotice(null); });
                } catch (puErr: any) {
                    console.info('[FT_PROOF] UI_POLICY_UPGRADE_NOT_RENDERED=1');
                }
                void _loadToolbar().catch(() => { _rvHost.replaceChildren(_rvOut); });
                // The snapshot control (resumable read): pressing it again continues a paused read.
                const _snBtn = document.createElement('button');
                _snBtn.type = 'button'; _snBtn.textContent = 'Take field inventory snapshot';
                _snBtn.setAttribute('style', 'padding:6px 12px;border:1px solid var(--ft-btn-border);background:var(--ft-surface);color:var(--ft-link);border-radius:3px;cursor:pointer;font-size:13px;min-height:32px;margin:8px 0;');
                const _snOut = document.createElement('p'); _snOut.setAttribute('role', 'status'); _snOut.setAttribute('aria-live', 'polite');
                let _snPendingId: string | null = null;   // kept while a read is paused, so pressing the button again CONTINUES it
                _snBtn.addEventListener('click', () => {
                    _snBtn.disabled = true;
                    void (async () => {
                        const id = _snPendingId ?? `ui-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`; _snPendingId = id;
                        for (let n = 0; n < 40; n++) {
                            const r = await safeInvoke('ft_collectInventory_v1', { clientRequestId: id }, FT_UI_REQ_ID);
                            if (!(r && r.ok && r.data)) { _snPendingId = null; _snOut.textContent = 'The snapshot could not be taken. Nothing was saved.'; return; }
                            if (r.data.status === 'IN_PROGRESS') { _snOut.textContent = `Reading: ${String(r.data.progress.fieldsRead)} fields, ${String(r.data.progress.groupsRead)} groups so far.`; continue; }
                            if (r.data.status === 'WAITING_QUOTA') { _snOut.textContent = `Jira asked to wait. Press the button again in about ${String(r.data.retryAfterSeconds)} seconds to continue; nothing is lost.`; return; }
                            _snPendingId = null; _snOut.textContent = `Snapshot version ${String(r.data.seq)} saved (fields: ${String(r.data.fieldsState)}).`; await _loadToolbar(); return;
                        }
                        _snOut.textContent = 'The read is taking many steps. Press the button again to continue.';
                    })().catch(() => { _snOut.textContent = 'The snapshot could not be taken. Nothing was saved.'; }).finally(() => { _snBtn.disabled = false; });
                });
                // Existing corrective Jira tasks for one finding (read-only; every call is re-authorised and reads Jira as the viewer).
                {
                    const _remRun = async (key: string, payload: Record<string, unknown>, id: string): Promise<void> => {
                        const r = await safeInvoke(key, payload, FT_UI_REQ_ID);
                        if (r && r.ok && r.data && key !== 'ft_remRejectLink_v1' && key !== 'ft_remConfirmLink_v1') { _rem.show(r.data, id); return; }
                        if (r && r.ok) { await _remRun('ft_remDiscover_v1', { reviewItemId: id }, id); return; }
                        _rem.status.textContent = String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.reasons && r.reasons[0]) || r.code)) || 'The request could not be completed.');
                    };
                    const _remList = async (page: string | null): Promise<void> => {
                        const r = await safeInvoke('ft_remDiscover_v1', page ? { list: true, page } : { list: true }, FT_UI_REQ_ID);
                        if (r && r.ok && r.data) { _rem.showList(r.data, page !== null); return; }
                        _rem.status.textContent = String((r && (r.nextStep ? `${r.reason} ${r.nextStep}` : (r.reasons && r.reasons[0]) || r.code)) || 'The findings could not be listed.');
                    };
                    const _remKey = (): string => `ui-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
                    const _rem = renderRemediationSection({
                        onLoad: (page) => { void _remList(page).catch(() => { _rem.status.textContent = 'The findings could not be listed.'; }); },
                        onFind: (id) => { void _remRun('ft_remDiscover_v1', { reviewItemId: id }, id).catch(() => { _rem.status.textContent = 'The corrective tasks could not be read.'; }); },
                        onRefresh: (id) => { void _remRun('ft_remRefresh_v1', { reviewItemId: id }, id).catch(() => { _rem.status.textContent = 'The progress check could not be completed.'; }); },
                        onConfirm: (id, issueId) => { void _remRun('ft_remConfirmLink_v1', { reviewItemId: id, issueId, idempotencyKey: _remKey() }, id).catch(() => { _rem.status.textContent = 'The task could not be confirmed.'; }); },
                        onReject: (id) => { void _remRun('ft_remRejectLink_v1', { reviewItemId: id, idempotencyKey: _remKey() }, id).catch(() => { _rem.status.textContent = 'The link could not be rejected.'; }); },
                    });
                    _rvHost.appendChild(_rem.root);
                    void _remList(null).catch(() => { _rem.status.textContent = 'The findings could not be listed.'; });
                }
                _rvHost.prepend(_snBtn, _snOut);
                _takeSnapshot = () => { _snBtn.click(); };
                _showAll = () => { void _showKeys(['ft_getHealthQueue_v1', 'ft_getEffectiveAccessReview_v1', 'ft_getDependencyImpact_v1', 'ft_getDriftMonitor_v1', 'ft_getHygieneView_v1', 'ft_getLicenceCandidates_v1', 'ft_getSharingInventory_v1', 'ft_getAppDisclosure_v1', 'ft_getInventorySnapshot_v1', 'ft_getBeforeAfter_v1']).catch(() => _rvOut.replaceChildren()); };
            } catch (cgErr: any) {
                console.info('[FT_PROOF] UI_COLLECTION_GUIDANCE_NOT_RENDERED=1');
            }
        }
        // ECL-ENTERPRISE-HARDENING END

        // A5: Attach event listener for snapshot variant selector
        // Define handler as named function to avoid strict-mode arguments.callee
        // v7.45: seed revert logic — if getSnapshotVariant fails, revert to lastGoodVariant
        let _lastGoodVariant: string = dashState.selectedVariant || 'latest';
        const attachVariantSelectHandler = (selectElement: HTMLSelectElement) => {
          selectElement.addEventListener('change', async (e) => {
            const newVariant = (e.target as HTMLSelectElement).value as "latest" | "seed";
            // [FT_PROOF_UI_SNAPSHOT_SELECTED] — proof marker on every variant change
            const _snapshotKind = normalizeSnapshotKind(newVariant);
            console.log('[FT_PROOF_UI_SNAPSHOT_SELECTED]', JSON.stringify({ raw: safeToken(newVariant, 'none'), normalized: _snapshotKind, ts: safeToken(new Date().toISOString(), 'none') }));
            // v7.43.x: Record snapshot selection locally (no backend relay)
            recordUiProofMarker('[FT_PROOF_UI_SNAPSHOT_SELECTED]', { raw: newVariant, normalized: _snapshotKind });
            try {
              // Ensure correlation ID persists through this invoke
              ensureCorrelationId();
              
              // Call getSnapshotVariant resolver to fetch snapshot data for selected variant
              const variantResponse = await safeInvoke('getSnapshotVariant', {
                variant: newVariant,
              }, FT_UI_REQ_ID);
              
              if (variantResponse && variantResponse.ok) {
                // Update dashboard state with new variant data
                dashState.selectedVariant = newVariant;
                dashState.snapshotId = variantResponse.snapshotId || dashState.snapshotId;
                dashState.createdAtUtc = variantResponse.createdAtUtc || dashState.createdAtUtc;
                dashState.schemaVersion = variantResponse.schemaVersion || dashState.schemaVersion;
                dashState.buildInfo = {
                  buildSha: variantResponse.buildSha,
                  buildTimeUtc: variantResponse.buildTimeUtc,
                };
                
                // v7.45: Track last good variant for revert
                _lastGoodVariant = newVariant;
                
                // Re-render dashboard with new data
                const updatedDashboard = renderL0Dashboard(dashState);
                document.body.innerHTML = '';
                document.body.appendChild(updatedDashboard);
                
                // Re-attach event listener for the new select element
                const newVariantSelect = document.getElementById('ft-snapshot-variant-select') as HTMLSelectElement | null;
                if (newVariantSelect) {
                  attachVariantSelectHandler(newVariantSelect);
                }
                
                // v7.46: Relay action model after variant change using effectiveKind + backend eligibility
                {
                  const _varEffectiveKind: EffectiveKind = resolveSnapshotKindForExport(dashState as any);
                  const _varSealedFlag = !!(dashState as any).sealed;
                  const _varEligibility = computeExportEligibilityFromBackend(_rawResolverEnvelope);
                  const _varModel = computeActionModel({
                    status: dashState.status || 'UNKNOWN',
                    selectedVariant: newVariant,
                    effectiveKind: _varEffectiveKind,
                    exportGateOk: _varEligibility.eligibilityOk,
                    exportGateReasonCode: _varEligibility.reasonCode,
                    sealed: _varSealedFlag,
                    buildCoherenceOk: true,
                  });
                  recordUiProofMarker('[FT_PROOF_UI_ACTION_MODEL]', {
                    selected: newVariant,
                    effectiveKind: _varEffectiveKind,
                    backendExportGateReasonCode: _varEligibility.backendReasonCode || null,
                    computedEligibilityOk: _varEligibility.eligibilityOk,
                    computedEligibilityReasonCode: _varEligibility.reasonCode,
                    eligibilitySource: _varEligibility.source,
                    runVisible: _varModel.runVisible,
                    runEnabled: _varModel.runEnabled,
                    exportVisible: _varModel.exportVisible,
                    exportEnabled: _varModel.exportEnabled,
                    sealVisible: _varModel.sealVisible,
                    sealEnabled: _varModel.sealEnabled,
                  });
                }
                console.info("[UI_VARIANT_SELECT_OK]", { value: safeToken(newVariant, 'none') });
              } else {
                // v7.45: Seed revert — revert select to lastGoodVariant, emit proof marker
                console.error('[VARIANT_SELECT_ERROR]', 'Failed to fetch variant snapshot', safeToken(variantResponse, 'none'));
                console.log('[FT_PROOF_UI_SNAPSHOT_REVERTED]', JSON.stringify({
                  attempted: safeToken(newVariant, 'none'),
                  revertedTo: safeToken(_lastGoodVariant, 'none'),
                  reason: 'getSnapshotVariant returned ok:false',
                  ts: safeToken(new Date().toISOString(), 'none'),
                }));
                recordUiProofMarker('[FT_PROOF_UI_SNAPSHOT_REVERTED]', {
                  attempted: newVariant,
                  revertedTo: _lastGoodVariant,
                });
                // Revert the select element to the last known-good variant
                selectElement.value = _lastGoodVariant;
              }
            } catch (err) {
              // v7.45: Seed revert on exception
              console.error('[VARIANT_SELECT_EXCEPTION]', errorFields(err).errorClass);
              console.log('[FT_PROOF_UI_SNAPSHOT_REVERTED]', JSON.stringify({
                attempted: safeToken(newVariant, 'none'),
                revertedTo: safeToken(_lastGoodVariant, 'none'),
                reason: 'exception',
                ts: safeToken(new Date().toISOString(), 'none'),
              }));
              recordUiProofMarker('[FT_PROOF_UI_SNAPSHOT_REVERTED]', {
                attempted: newVariant,
                revertedTo: _lastGoodVariant,
              });
              selectElement.value = _lastGoodVariant;
            }
          });
        };
        
        const variantSelect = document.getElementById('ft-snapshot-variant-select') as HTMLSelectElement | null;
        if (variantSelect && dashState.status === 'AVAILABLE') {
          attachVariantSelectHandler(variantSelect);
        }

        // BUILD COHERENCE CHECK v1: UI/backend build mismatch detection.
        // If UI SHA differs from backend SHA, all action buttons are disabled with a
        // customer-safe banner.
        function computeBuildCoherence(uiShort: string, backendShort?: string): {
          ok: boolean;
          reason?: string;
          messageCustomer?: string;
        } {
          if (!backendShort) {
            console.log('[FT_PROOF_BUILD_COHERENCE]', JSON.stringify({ ok: false, reason: 'NO_BACKEND_SHA', uiShort: safeToken(uiShort, 'none'), backendShort: safeToken(backendShort, 'none') || null }));
            return { ok: false, reason: 'NO_BACKEND_SHA', messageCustomer: 'Update in progress. Please refresh this page.' };
          }
          if (backendShort === 'unknown' || backendShort === 'UNKNOWN') {
            console.log('[FT_PROOF_BUILD_COHERENCE]', JSON.stringify({ ok: false, reason: 'BACKEND_UNKNOWN', uiShort: safeToken(uiShort, 'none'), backendShort: safeToken(backendShort, 'none') }));
            return { ok: false, reason: 'BACKEND_UNKNOWN', messageCustomer: 'Update in progress. Please refresh this page.' };
          }
          const coherent = uiShort === backendShort;
          if (!coherent) {
            console.log('[FT_PROOF_BUILD_COHERENCE]', JSON.stringify({ ok: false, reason: 'MISMATCH', uiShort: safeToken(uiShort, 'none'), backendShort: safeToken(backendShort, 'none') }));
            return { ok: false, reason: 'MISMATCH', messageCustomer: 'Update in progress. Please refresh this page.' };
          }
          console.log('[FT_PROOF_BUILD_COHERENCE]', JSON.stringify({ ok: true, reason: 'OK', uiShort: safeToken(uiShort, 'none'), backendShort: safeToken(backendShort, 'none') }));
          return { ok: true };
        }

        // Resolve backend short SHA from whichever source has it
        // FIX v7.40.x: 'data' and 'rawData' do not exist in the L0 path scope.
        // Use resolverResponse (raw backend envelope) and dashState (mapped state)
        // which ARE in scope. Previous code caused ReferenceError: data is not defined.
        let _backendShortForCoherence: string | undefined =
          (resolverResponse as any)?.backend_git_sha_short ||
          (resolverResponse as any)?.data?.backend_git_sha_short ||
          dashState?.backendBuildSha;

        // SMOKE IDENTITY RETRY: If no backend SHA from dashboard state, call
        // ft_smokeIdentity_v1 up to 3 times with small backoff to get authoritative SHA.
        if (!_backendShortForCoherence || _backendShortForCoherence === 'unknown') {
          for (let _smokeAttempt = 1; _smokeAttempt <= 3; _smokeAttempt++) {
            try {
              const _smokeResult = await safeInvoke('ft_smokeIdentity_v1', {}, FT_UI_REQ_ID);
              if (_smokeResult?.ok && _smokeResult.backendGitShaShort && _smokeResult.backendGitShaShort !== 'unknown') {
                _backendShortForCoherence = _smokeResult.backendGitShaShort;
                console.log('[FT_SMOKE_IDENTITY_OK]', JSON.stringify({ attempt: _smokeAttempt, sha: safeToken(_backendShortForCoherence, 'none') }));
                break;
              }
            } catch (_smokeErr) {
              // safeInvoke never throws, but belt-and-suspenders
            }
            if (_smokeAttempt < 3) {
              await new Promise(r => setTimeout(r, _smokeAttempt * 500));
            }
          }
        }

        const _buildCoherence = computeBuildCoherence(UI_GIT_SHA_SHORT, _backendShortForCoherence);

        if (!_buildCoherence.ok) {
          // Insert customer-safe banner above action buttons
          const _coherenceBanner = document.createElement('div');
          _coherenceBanner.setAttribute('data-testid', 'ft-build-coherence-banner');
          _coherenceBanner.style.cssText = 'background:#FFF3CD;border:1px solid #FFC107;border-radius:4px;padding:10px 14px;margin-bottom:12px;font-size:13px;color:#856404;';
          _coherenceBanner.textContent = _buildCoherence.messageCustomer!;

          const _phase1ActionsParent = document.getElementById('ft-run-access-review-btn')?.parentElement;
          if (_phase1ActionsParent?.parentElement) {
            _phase1ActionsParent.parentElement.insertBefore(_coherenceBanner, _phase1ActionsParent);
          } else {
            document.body.insertBefore(_coherenceBanner, document.body.firstChild);
          }

          // Disable all three action buttons: accessible + visual + belt-and-suspenders
          for (const _btnId of ['ft-run-access-review-btn', 'ft-export-access-pack-btn', 'ft-seal-review-btn']) {
            const _btn = document.getElementById(_btnId) as HTMLButtonElement | null;
            if (_btn) {
              _btn.disabled = true;
              _btn.style.cursor = 'not-allowed';
              _btn.style.opacity = '0.55';
              _btn.setAttribute('aria-disabled', 'true');
              _btn.title = _buildCoherence.messageCustomer!;
              _btn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); });
            }
          }
        }

        // ================================================================
        // [FT_PROOF_UI_ACTION_MODEL] — Emit action model proof on every render
        // Single source of truth: computeActionModel() determines all button states
        // v7.45: uses effectiveKind from backend, NOT variant string
        // [FT_PROOF_UI_ACTION_MODEL_INITIAL] — emitted ONCE on mount (R1, R7)
        // ================================================================
        {
          const _sealedFlag = !!(dashState as any).sealed;
          // v7.45: Derive effectiveKind from backend truth (resolveSnapshotKindForExport)
          // This is the ROOT CAUSE FIX: "latest" is a selector label, NOT a snapshot kind.
          // Backend says GOVERNANCE or SEED — that's what determines export/seal visibility.
          const _effectiveKind: EffectiveKind = resolveSnapshotKindForExport(dashState as any);
          // v7.46: Derive exportGateOk from RAW envelope (backend truth, not mapped dashState)
          const _eligibility = computeExportEligibilityFromBackend(_rawResolverEnvelope);

          // [FT_PROOF_UI_EFFECTIVE_KIND] — v7.46: includes eligibility source + backend reason code
          console.log('[FT_PROOF_UI_EFFECTIVE_KIND]', JSON.stringify({
            effectiveKind: _effectiveKind,
            backendExportGateReasonCode: safeToken(_eligibility.backendReasonCode, 'none') || null,
            computedEligibilityOk: _eligibility.eligibilityOk,
            computedEligibilityReasonCode: safeToken(_eligibility.reasonCode, 'none'),
            eligibilitySource: _eligibility.source,
            selectedVariant: dashState.selectedVariant || 'latest',
            ts: safeToken(new Date().toISOString(), 'none'),
          }));

          const _actionModel = computeActionModel({
            status: dashState.status || 'UNKNOWN',
            selectedVariant: dashState.selectedVariant || 'latest',
            effectiveKind: _effectiveKind,
            exportGateOk: _eligibility.eligibilityOk,
            exportGateReasonCode: _eligibility.reasonCode,
            sealed: _sealedFlag,
            buildCoherenceOk: _buildCoherence.ok,
          });

          const _actionModelPayload = {
            effectiveKind: _effectiveKind,
            backendExportGateReasonCode: _eligibility.backendReasonCode || null,
            computedEligibilityOk: _eligibility.eligibilityOk,
            computedEligibilityReasonCode: _eligibility.reasonCode,
            eligibilitySource: _eligibility.source,
            selectedVariant: dashState.selectedVariant || 'latest',
            runVisible: _actionModel.runVisible,
            runEnabled: _actionModel.runEnabled,
            sealVisible: _actionModel.sealVisible,
            sealEnabled: _actionModel.sealEnabled,
            exportVisible: _actionModel.exportVisible,
            exportEnabled: _actionModel.exportEnabled,
            reasons: _actionModel.reasons,
            status: dashState.status,
            ts: new Date().toISOString(),
          };

          // R7: Emit on every render (including initial)
          console.log('[FT_PROOF_UI_ACTION_MODEL]', JSON.stringify({ effectiveKind: safeToken(_actionModelPayload.effectiveKind, 'none'), backendExportGateReasonCode: safeToken(_actionModelPayload.backendExportGateReasonCode, 'none'), computedEligibilityOk: _actionModelPayload.computedEligibilityOk === true, computedEligibilityReasonCode: safeToken(_actionModelPayload.computedEligibilityReasonCode, 'none'), eligibilitySource: safeToken(_actionModelPayload.eligibilitySource, 'none'), selectedVariant: safeToken(_actionModelPayload.selectedVariant, 'none'), runVisible: _actionModelPayload.runVisible === true, runEnabled: _actionModelPayload.runEnabled === true, sealVisible: _actionModelPayload.sealVisible === true, sealEnabled: _actionModelPayload.sealEnabled === true, exportVisible: _actionModelPayload.exportVisible === true, exportEnabled: _actionModelPayload.exportEnabled === true, reasons: safeToken(_actionModelPayload.reasons, 'none'), status: safeToken(_actionModelPayload.status, 'none'), ts: safeToken(_actionModelPayload.ts, 'none') }));

          // R1 + R7: Emit initial-load marker (fires once on first mount render)
          console.log('[FT_PROOF_UI_ACTION_MODEL_INITIAL]', JSON.stringify({ effectiveKind: safeToken(_actionModelPayload.effectiveKind, 'none'), backendExportGateReasonCode: safeToken(_actionModelPayload.backendExportGateReasonCode, 'none'), computedEligibilityOk: _actionModelPayload.computedEligibilityOk === true, computedEligibilityReasonCode: safeToken(_actionModelPayload.computedEligibilityReasonCode, 'none'), eligibilitySource: safeToken(_actionModelPayload.eligibilitySource, 'none'), selectedVariant: safeToken(_actionModelPayload.selectedVariant, 'none'), runVisible: _actionModelPayload.runVisible === true, runEnabled: _actionModelPayload.runEnabled === true, sealVisible: _actionModelPayload.sealVisible === true, sealEnabled: _actionModelPayload.sealEnabled === true, exportVisible: _actionModelPayload.exportVisible === true, exportEnabled: _actionModelPayload.exportEnabled === true, reasons: safeToken(_actionModelPayload.reasons, 'none'), status: safeToken(_actionModelPayload.status, 'none'), ts: safeToken(_actionModelPayload.ts, 'none') }));

          // v7.43.x: Record initial action model locally (no backend relay) (fires every page load)
          recordUiProofMarker('[FT_PROOF_UI_ACTION_MODEL_INITIAL]', {
            selected: dashState.selectedVariant || 'latest',
            effectiveKind: _effectiveKind,
            backendExportGateReasonCode: _eligibility.backendReasonCode || null,
            computedEligibilityOk: _eligibility.eligibilityOk,
            computedEligibilityReasonCode: _eligibility.reasonCode,
            eligibilitySource: _eligibility.source,
            runVisible: _actionModel.runVisible,
            runEnabled: _actionModel.runEnabled,
            exportVisible: _actionModel.exportVisible,
            exportEnabled: _actionModel.exportEnabled,
            sealVisible: _actionModel.sealVisible,
            sealEnabled: _actionModel.sealEnabled,
          });

          // v7.43.x: Record build identity locally (no backend relay) (fires every page load)
          recordUiProofMarker('[FT_PROOF_UI_BUILD_IDENTITY]', {
            uiShort: UI_GIT_SHA_SHORT,
            uiBuildTimeUtc: UI_BUILD_TIME_UTC,
          });

          // v7.43.x: Record footer state locally (no backend relay)
          // Check if forbidden footer warning text exists in DOM
          // Split detection string to avoid grep false-positive on forbidden literal
          const _ftForbiddenPrefix = 'Tab navigation temporarily';
          const _ftForbiddenSuffix = ' unavailable';
          const _footerWarningPresent = !!(document.body.textContent && document.body.textContent.includes(_ftForbiddenPrefix + _ftForbiddenSuffix));
          recordUiProofMarker('[FT_PROOF_UI_FOOTER_STATE]', {
            footerWarningPresent: _footerWarningPresent,
          });

          // [FT_PROOF_UI_EXPORT_HIDDEN] — emitted whenever action model hides the export button
          if (!_actionModel.exportVisible) {
            console.log('[FT_PROOF_UI_EXPORT_HIDDEN]', JSON.stringify({
              reasons: safeToken(_actionModel.reasons, 'none'),
              effectiveKind: _effectiveKind,
              ts: safeToken(new Date().toISOString(), 'none'),
            }));
          }
        }

        // PHASE 1: Attach event listener for "Run Access Review" button
        const runAccessButton = document.getElementById('ft-run-access-review-btn') as HTMLButtonElement | null;
        if (runAccessButton && !runAccessButton.disabled) {
          runAccessButton.addEventListener('click', async () => {
            runAccessButton.disabled = true;
            runAccessButton.textContent = 'Running...';
            
            try {
              ensureCorrelationId();
              console.log('[PHASE1_ACCESS_SCAN_CLICK] User triggered access review scan');
              
              // === BACKBONE FIX 1: Guard - block RUN_ACCESS_REVIEW if snapshot NOT_AVAILABLE ===
              if (dashState.status !== 'AVAILABLE') {
                const guardReason = dashState.reason || dashState.error || dashState.status;
                const guardMarker = JSON.stringify({
                  marker: '[FT_GUARD]',
                  guard: 'BLOCK_RUN_ACCESS_REVIEW',
                  status: dashState.status,
                  reason: guardReason,
                  uiReqId: FT_UI_REQ_ID,
                  ts: new Date().toISOString(),
                });
                console.log(safeToken(guardMarker, 'none'));
                
                runAccessButton.textContent = 'Snapshot required';
                runAccessButton.style.backgroundColor = '#FFA500';
                runAccessButton.disabled = false;
                return;
              }
              
              console.log('[FT_PROOF_UI_CLICK]', JSON.stringify({ action: 'RUN_ACCESS_REVIEW' }));
              const result = await safeInvoke('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' }, FT_UI_REQ_ID) as any;
              console.log('[FT_PROOF_UI_CLICK_RESULT]', JSON.stringify({ action: 'RUN_ACCESS_REVIEW', ok: !!(result?.ok), reason: safeToken(result?.error?.message, 'none') || safeToken(result?.reason, 'none') || (result?.ok ? 'success' : 'unknown') }));
              
              // Validate envelope schema (FAIL-CLOSED)
              if (!result || result.envelopeKind !== 'FT_ACTION_RESULT_V1') {
                const traceIdForBreach = (result?.traceId || result?.error?.traceId || 'unknown');
                console.error('[PHASE1_CONTRACT_BREACH_KIND]', {
                  got: safeToken(result?.envelopeKind, 'none'),
                  expected: 'FT_ACTION_RESULT_V1',
                  fullResponse: safeToken(result, 'none'),
                });
                runAccessButton.textContent = `Scan Failed: CONTRACT_BREACH wrong envelopeKind (traceId=${traceIdForBreach})`;
                runAccessButton.style.backgroundColor = 'var(--ft-danger)';
                runAccessButton.disabled = false;
                return;
              }

              // Response has correct envelope kind - process action result
              const actionResult = result as any;
              
              if (actionResult && actionResult.ok) {
                // === FAIL-CLOSED: Phase1 success marker MUST be present ===
                if (!actionResult.phase1Proof) {
                  // Marker missing - fail-closed
                  const failMsg = 'PHASE1_MARKER_MISSING: Backend returned ok:true but no phase1Proof marker';
                  console.error('[PHASE1_CONTRACT_BREACH_MARKER]', {
                    got: safeToken(actionResult.phase1Proof, 'none'),
                    expected: '[PHASE1_ACCESS_SCAN_OK] marker object',
                    envelope: safeToken(actionResult.envelopeKind, 'none'),
                    traceId: safeToken(actionResult.traceId, 'none'),
                  });
                  runAccessButton.textContent = `Scan Failed: ${failMsg} (traceId=${actionResult.traceId})`;
                  runAccessButton.style.backgroundColor = 'var(--ft-danger)';
                  runAccessButton.disabled = false;
                  throw new Error(failMsg);
                }

                // === FAIL-CLOSED: Marker field must contain correct text ===
                if (actionResult.phase1Proof.marker !== '[PHASE1_ACCESS_SCAN_OK]') {
                  const failMsg = `PHASE1_MARKER_WRONG: Expected '[PHASE1_ACCESS_SCAN_OK]' but got '${actionResult.phase1Proof.marker}'`;
                  console.error('[PHASE1_CONTRACT_BREACH_MARKER_VALUE]', {
                    got: safeToken(actionResult.phase1Proof.marker, 'none'),
                    expected: '[PHASE1_ACCESS_SCAN_OK]',
                    traceId: safeToken(actionResult.traceId, 'none'),
                  });
                  runAccessButton.textContent = `Scan Failed: ${failMsg}`;
                  runAccessButton.style.backgroundColor = 'var(--ft-danger)';
                  runAccessButton.disabled = false;
                  throw new Error(failMsg);
                }

                // Log the phase1Proof marker verbatim
                console.log('[PHASE1_ACCESS_SCAN_OK]', JSON.stringify(safeToken(actionResult.phase1Proof, 'none')));
                
                console.log('[PHASE1_ACCESS_SCAN_SUCCESS]', safeToken(actionResult, 'none'));
                runAccessButton.textContent = 'Scan Complete!';
                runAccessButton.style.backgroundColor = '#4CAF50';
                
                // Re-fetch dashboard to show new governance snapshot
                setTimeout(() => {
                  location.reload();
                }, 1500);
              } else {
                // === BACKBONE FIX 2: Enhanced error evidence for PHASE1_ACCESS_SCAN_FAILED ===
                const failureMarker = JSON.stringify({
                  marker: '[FT_ACTION_FAIL]',
                  action: 'RUN_ACCESS_REVIEW',
                  ok: false,
                  traceId: actionResult?.traceId || actionResult?.error?.traceId || 'unknown',
                  resolver: 'ft_getDashboardState_v1',
                  errorCode: actionResult?.error?.code || actionResult?.code || null,
                  message: actionResult?.error?.message || actionResult?.reason || null,
                  cause: actionResult?.error?.cause ? String(actionResult.error.cause) : null,
                  uiReqId: FT_UI_REQ_ID,
                  ts: new Date().toISOString(),
                });
                console.error('[PHASE1_ACCESS_SCAN_FAILED]', safeToken(failureMarker, 'none'));
                
                // Legacy error log for backward compatibility
                console.error('[PHASE1_ACCESS_SCAN_FAILED_LEGACY]', safeToken(actionResult, 'none'));
                
                // Sanity check: error/build/reason/traceId fields must exist on failure
                if (!actionResult.error || !actionResult.build || !actionResult.reason || !actionResult.traceId) {
                  console.error('[PHASE1_CONTRACT_BREACH_FIELDS]', 'Missing required fields on ok:false response', {
                    hasError: !!actionResult.error,
                    hasBuild: !!actionResult.build,
                    hasReason: !!actionResult.reason,
                    hasTraceId: !!actionResult.traceId,
                    response: safeToken(actionResult, 'none'),
                  });
                  runAccessButton.textContent = `Scan Failed: CONTRACT_BREACH missing fields (traceId=${actionResult.traceId || 'unknown'})`;
                } else {
                  const errorMsg = actionResult.error.message || actionResult.reason || 'Unknown error';
                  const traceId = actionResult.error.traceId || actionResult.traceId || 'unknown';
                  runAccessButton.textContent = `Scan Failed: ${errorMsg} (traceId=${traceId})`;
                }
                runAccessButton.style.backgroundColor = 'var(--ft-danger)';
              }
            } catch (error: any) {
              console.error('[PHASE1_ACCESS_SCAN_ERROR]', errorFields(error).errorClass);
              runAccessButton.textContent = 'Error: ' + error.message;
              runAccessButton.style.backgroundColor = 'var(--ft-danger)';
            } finally {
              runAccessButton.disabled = false;
            }
          });
        }

        // FT_ECL_PHASE: ECL-4 REVIEW_SEAL_UI_BUTTON_HANDLER
        // Seal Review button handler
        const sealReviewButton = document.getElementById('ft-seal-review-btn') as HTMLButtonElement | null;
        const sealStatusDiv = document.getElementById('ft-seal-status') as HTMLDivElement | null;

        if (sealReviewButton && sealStatusDiv) {
          // Function to update seal status display
          function updateSealStatusDisplay(reviewData: any) {
            if (!reviewData) {
              // [FT_PROOF_UI_SEAL_STATE_RESOLVED] — resolve to NOT_SEALED, never hang in loading
              sealStatusDiv.textContent = "Not sealed";
              sealReviewButton.disabled = true; // sealing is not available in this release; the control stays disabled
              sealReviewButton.style.display = "inline-block";
              sealReviewButton.style.cursor = 'not-allowed';
              sealReviewButton.style.opacity = '0.6';
              console.log('[FT_PROOF_UI_SEAL_STATE_RESOLVED]', JSON.stringify({ state: 'NOT_SEALED', reviewData: null, ts: new Date().toISOString() }));
              return;
            }

            if (reviewData.sealed === true) {
              // Review is sealed - show status with full sealHash
              const role = reviewData.sealedByRole || "Unknown";
              const timestamp = reviewData.sealedTimestampUtc ? new Date(reviewData.sealedTimestampUtc).toLocaleString() : "Unknown time";
              const fullHash = reviewData.sealHash || "No hash available";
              
              setSafeHtml(sealStatusDiv, html`
                <div style="color: var(--ft-link); font-weight: 600;">
                  🔒 SEALED by ${role}
                </div>
                <div style="color: var(--ft-text-muted); margin-top: 5px; font-size: 12px;">
                  Sealed: ${timestamp}<br/>
                  <div style="margin-top: 8px;">
                    <strong>Seal ID (hash):</strong>
                    <div style="background: var(--ft-surface-subtle); padding: 6px 8px; margin-top: 4px; font-family: monospace; font-size: 11px; word-break: break-all; border-radius: 3px; max-height: 60px; overflow-y: auto;">
                      ${fullHash}
                    </div>
                  </div>
                </div>
                <div style="color: var(--ft-danger); margin-top: 5px; font-weight: 600;">
                  Sealed record (the seal is an application record, not a guarantee against change)
                </div>
              `);
              sealReviewButton.style.display = "none";
            } else {
              // Review is not sealed - show button
              sealStatusDiv.textContent = "Not sealed";
              sealReviewButton.style.display = "inline-block";
            }
          }

          // v7.55: Resolve initial seal status from dashState (never leave in loading)
          // [FT_PROOF_UI_SEAL_STATE_RESOLVED] — deterministic: SEALED, NOT_SEALED, or UNAVAILABLE
          const _initialSealData = (dashState as any)?.sealed === true ? {
            sealed: true,
            sealedByRole: (dashState as any)?.sealedByRole || 'Unknown',
            sealedTimestampUtc: (dashState as any)?.sealedTimestampUtc || null,
            sealHash: (dashState as any)?.sealHash || null,
          } : null;
          updateSealStatusDisplay(_initialSealData);

          // Seal button click handler
          sealReviewButton.addEventListener('click', async () => {
            sealReviewButton.disabled = true;
            const originalText = sealReviewButton.textContent;
            sealReviewButton.textContent = 'Sealing...';

            try {
              ensureCorrelationId();
              console.log('[REVIEW_SEAL_CLICK] User triggered review seal');

              // For now, we need to get the current review ID to seal
              // In a real implementation, this would be passed from context
              // For this demo, we'll look for it in localStorage or a global state
              const reviewId = (window as any).__FT_CURRENT_REVIEW_ID || localStorage.getItem('FT_CURRENT_REVIEW_ID');
              const actorRole = (window as any).__FT_ACTOR_ROLE || localStorage.getItem('FT_ACTOR_ROLE') || 'Approver';

              if (!reviewId) {
                sealStatusDiv.textContent = "❌ Error: No review ID available for sealing.";
                sealStatusDiv.style.color = "var(--ft-danger)";
                sealReviewButton.textContent = originalText;
                sealReviewButton.disabled = true; // sealing is not available in this release; the control stays disabled
                return;
              }

              console.log('[FT_PROOF_UI_CLICK]', JSON.stringify({ action: 'SEAL_REVIEW' }));
              const result = await safeInvoke('ar.sealReview', {
                reviewId,
                actorRole,
              }, FT_UI_REQ_ID) as any;

              console.log('[FT_PROOF_UI_CLICK_RESULT]', JSON.stringify({ action: 'SEAL_REVIEW', ok: !!(result?.ok), reason: safeToken(result?.error, 'none') || safeToken(result?.reason, 'none') || (result?.ok ? 'success' : 'unknown') }));
              if (result && result.ok) {
                // Seal successful
                console.log('[REVIEW_SEAL_SUCCESS]', safeToken(result, 'none'));
                
                // Update status display
                const sealedReviewData = {
                  sealed: true,
                  sealedTimestampUtc: result.sealedTimestampUtc,
                  sealedByRole: actorRole,
                  sealHash: result.sealHash,
                };
                updateSealStatusDisplay(sealedReviewData);
                
                // Show success message
                const successMsg =  document.createElement('div');
                successMsg.style.cssText = 'background: #4CAF50; color: white; padding: 12px; margin-top: 12px; border-radius: 4px; font-size: 14px;';
                successMsg.textContent = '✓ Seal recorded. The seal is an application record, not a guarantee against change.';
                sealReviewButton.parentElement?.appendChild(successMsg);
              } else {
                // Seal failed
                const errorMsg = result?.error || result?.reason || 'Unknown error';
                console.error('[REVIEW_SEAL_ERROR]', safeToken(result, 'none'));
                
                sealStatusDiv.textContent = 'Seal unavailable. Review state could not be updated.';
                sealStatusDiv.style.color = "var(--ft-danger)";
                sealReviewButton.textContent = originalText;
                sealReviewButton.disabled = true; // sealing is not available in this release; the control stays disabled
              }
            } catch (error: any) {
              console.error('[REVIEW_SEAL_EXCEPTION]', errorFields(error).errorClass);
              sealStatusDiv.textContent = 'Seal unavailable. Service error during seal operation.';
              sealStatusDiv.style.color = "var(--ft-danger)";
              sealReviewButton.textContent = originalText;
              sealReviewButton.disabled = true; // sealing is not available in this release; the control stays disabled
            }
          });
        }

        // BACKBONE FIX v4.2.2.5: Pure function for deterministic snapshotKind resolution
        // Single source of truth for export kind precedence logic
        // CRITICAL: Never return UNKNOWN if any backend signal exists
        function resolveSnapshotKindForExport(data: any): "SEED" | "GOVERNANCE" | "UNKNOWN" {
          if (!data || typeof data !== 'object') return 'UNKNOWN';
          
          // Priority 1: If snapshotKindNormalized exists and is SEED or GOVERNANCE, use it
          if (data.snapshotKindNormalized && typeof data.snapshotKindNormalized === 'string') {
            const normalized = data.snapshotKindNormalized.toUpperCase();
            if (normalized === 'SEED') return 'SEED';
            if (normalized === 'GOVERNANCE') return 'GOVERNANCE';
          }
          
          // Priority 2: If snapshotId exists and snapshots array has matching snapshot, use that snapshotKind
          const snapshotId = data.snapshotId || data.snapshotIdNormalized;
          if (snapshotId && data.snapshots && Array.isArray(data.snapshots)) {
            const matched = data.snapshots.find((s: any) => s.snapshotId === snapshotId);
            if (matched && matched.snapshotKind && typeof matched.snapshotKind === 'string') {
              const kind = matched.snapshotKind.toUpperCase();
              if (kind === 'SEED') return 'SEED';
              if (kind === 'GOVERNANCE') return 'GOVERNANCE';
            }
          }
          
          // Priority 3: If snapshotId ends with "-seed" suffix, treat as SEED
          if (snapshotId && typeof snapshotId === 'string' && snapshotId.toLowerCase().endsWith('-seed')) {
            return 'SEED';
          }
          
          // Priority 3b: snapshotId starts with governance storage prefix → GOVERNANCE
          if (snapshotId && typeof snapshotId === 'string' && snapshotId.startsWith('ft:snapshot:governance:')) {
            return 'GOVERNANCE';
          }
          
          // Priority 4: Fall back to direct snapshotKind field if available
          if (data.snapshotKind && typeof data.snapshotKind === 'string') {
            const kind = data.snapshotKind.toUpperCase();
            if (kind === 'SEED') return 'SEED';
            if (kind === 'GOVERNANCE') return 'GOVERNANCE';
          }
          
          // Priority 5: Default to UNKNOWN only if no signal exists
          return 'UNKNOWN';
        }

        // EXPORT BUTTON FIX v1: Pure function that uses backend truth as primary gate.
        // exportGateReasonCodeNormalized === 'OK' => exportAllowed=true (no local override).
        // Fallback to local computation only when backend did not provide a canonical code.
        // reasonMessageCustomer MUST NOT contain "phase", "ECL", "fail-closed".
        function computeExportGateFromBackendTruth(data: any): {
          exportAllowed: boolean;
          reasonCode: string;
          reasonMessageCustomer: string;
        } {
          // NO_SNAPSHOT: if no data at all, hide button
          if (!data) {
            return { exportAllowed: false, reasonCode: 'NO_SNAPSHOT', reasonMessageCustomer: '' };
          }
          const _isH64 = (s: any): boolean => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
          const backendCode: string | undefined = data?.exportGateReasonCodeNormalized;

          // PRIMARY: backend provided an authoritative reason code — use it directly
          if (backendCode === 'OK') {
            return { exportAllowed: true, reasonCode: 'OK', reasonMessageCustomer: '' };
          }
          if (backendCode === 'NOT_EXPORT_ELIGIBLE') {
            return {
              exportAllowed: false,
              reasonCode: 'NOT_EXPORT_ELIGIBLE',
              reasonMessageCustomer: 'This snapshot is not available for export.',
            };
          }
          if (backendCode === 'MISSING_CANONICAL_HASH') {
            return {
              exportAllowed: false,
              reasonCode: 'MISSING_CANONICAL_HASH',
              reasonMessageCustomer: 'Export is not yet available. Run an access review to generate evidence.',
            };
          }
          if (backendCode === 'SNAPSHOT_NOT_FOUND') {
            return {
              exportAllowed: false,
              reasonCode: 'SNAPSHOT_NOT_FOUND',
              reasonMessageCustomer: 'No snapshot data is available yet. Run an access review to generate evidence.',
            };
          }

          // FALLBACK: backend did not provide an authoritative code — compute locally
          const snapshotId = data?.snapshotIdNormalized || data?.snapshotId || null;
          const snapshotKind = resolveSnapshotKindForExport(data);
          const snap0 = data?.snapshots?.[0];
          const exportEligible =
            data?.exportEligibleNormalized === true ||
            snap0?.exportEligible === true;
          const canonicalHash = data?.canonicalHashNormalized || null;
          const hasHash = _isH64(canonicalHash) || _isH64(snap0?.integrity?.value);

          if (!snapshotId) {
            return {
              exportAllowed: false,
              reasonCode: 'SNAPSHOT_NOT_FOUND',
              reasonMessageCustomer: 'No snapshot data is available yet. Run an access review to generate evidence.',
            };
          }
          if (snapshotKind === 'SEED') {
            return {
              exportAllowed: false,
              reasonCode: 'NOT_EXPORT_ELIGIBLE',
              reasonMessageCustomer: 'This snapshot is not available for export.',
            };
          }
          if (!exportEligible) {
            return {
              exportAllowed: false,
              reasonCode: 'NOT_EXPORT_ELIGIBLE',
              reasonMessageCustomer: 'This snapshot is not available for export.',
            };
          }
          if (!hasHash) {
            return {
              exportAllowed: false,
              reasonCode: 'MISSING_CANONICAL_HASH',
              reasonMessageCustomer: 'Export is not yet available. Run an access review to generate evidence.',
            };
          }
          return { exportAllowed: true, reasonCode: 'OK', reasonMessageCustomer: '' };
        }
        
        // PHASE 1: Attach event listener for "Export Evidence Pack" button
        // v7.47: SINGLE SOURCE OF TRUTH for button state: ActionModelOutput only.
        // snapshotId resolved from raw envelope (not mapped dashState).
        const exportAccessButton = document.getElementById('ft-export-access-pack-btn') as HTMLButtonElement | null;
        if (exportAccessButton) {
          // v7.47: Resolve snapshotId from RAW envelope (mapper strips it from dashState)
          const _selectedVariant = (dashState.selectedVariant || 'latest') as 'latest' | 'seed';
          const _exportSnapshotId = resolveSelectedSnapshotId(_rawResolverEnvelope, _selectedVariant);

          // v7.47: Eligibility from raw envelope backend truth
          const _exportEligibility = computeExportEligibilityFromBackend(_rawResolverEnvelope);
          const exportAllowed = _exportEligibility.eligibilityOk;
          const reasonCode = _exportEligibility.reasonCode;

          // v7.47: If eligible but snapshotId missing, downgrade to not-enabled
          const _exportEffectiveEnabled = exportAllowed && _exportSnapshotId != null;

          // EMIT [FT_PROOF_UI_EXPORT_GATE_EVALUATED] — v7.47: includes resolved snapshotId
          console.log('[FT_PROOF_UI_EXPORT_GATE_EVALUATED]', JSON.stringify({
            exportAllowed: safeToken(exportAllowed, 'none'),
            reasonCode: safeToken(reasonCode, 'none'),
            backendReasonCode: safeToken(_exportEligibility.backendReasonCode, 'none') || null,
            eligibilitySource: _exportEligibility.source,
            snapshotId: safeToken(_exportSnapshotId, 'none'),
            snapshotIdSource: 'rawEnvelope',
          }));
          // Legacy marker kept for backward compatibility
          console.log('[FT_UI_EXPORT_KIND_CONTRACT_OK]', JSON.stringify({ exportAllowed: safeToken(exportAllowed, 'none'), reasonCode: safeToken(reasonCode, 'none'), snapshotId: safeToken(_exportSnapshotId, 'none') }));

          if (!exportAllowed) {
            if (reasonCode === 'NOT_EXPORT_ELIGIBLE' || reasonCode === 'NO_SNAPSHOT' || reasonCode === 'NO_ENVELOPE') {
              // Hide button entirely — this snapshot type cannot be exported or no data exists
              exportAccessButton.style.display = 'none';
              console.log('[PHASE1_EXPORT_BLOCKED_HIDDEN]', JSON.stringify({ snapshotId: safeToken(_exportSnapshotId, 'none'), reasonCode: safeToken(reasonCode, 'none') }));
            } else {
              // v7.56: Derive customer message from reason code — buyer-safe, no "please try again"
              const reasonMessageCustomer = reasonCode === 'MISSING_CANONICAL_HASH'
                ? 'Export is not yet available. Run an access review to generate evidence.'
                : reasonCode === 'SNAPSHOT_NOT_FOUND'
                  ? 'No snapshot data is available yet. Run an access review to generate evidence.'
                  : 'This snapshot is not available for export.';
              // Show disabled button WITH visible inline customer-safe message (no dead button)
              exportAccessButton.disabled = true;
              exportAccessButton.style.cursor = 'not-allowed';
              exportAccessButton.style.opacity = '0.55';
              exportAccessButton.setAttribute('aria-disabled', 'true');
              exportAccessButton.title = reasonMessageCustomer;
              exportAccessButton.textContent = `Export disabled: ${reasonCode}`;

              // Insert inline reason message below the button so customer always sees why
              const _gateMsg = document.createElement('p');
              _gateMsg.setAttribute('data-testid', 'ft-export-gate-message');
              _gateMsg.style.cssText = 'font-size:12px;color:#505F79;margin:4px 0 0 0;';
              _gateMsg.textContent = reasonMessageCustomer;
              exportAccessButton.parentNode?.insertBefore(_gateMsg, exportAccessButton.nextSibling);

              console.log('[PHASE1_EXPORT_BLOCKED_RENDERED]', JSON.stringify({ snapshotId: safeToken(_exportSnapshotId, 'none'), reasonCode: safeToken(reasonCode, 'none') }));

              // Belt-and-suspenders: prevent any click from reaching resolver
              exportAccessButton.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                console.log('[PHASE1_EXPORT_BLOCKED]', JSON.stringify({ snapshotId: safeToken(_exportSnapshotId, 'none'), reasonCode: safeToken(reasonCode, 'none') }));
              });
            }
          } else if (!_exportEffectiveEnabled) {
            // v7.47: Eligible but snapshotId missing — show disabled with reason
            exportAccessButton.disabled = true;
            exportAccessButton.style.cursor = 'not-allowed';
            exportAccessButton.style.opacity = '0.55';
            exportAccessButton.setAttribute('aria-disabled', 'true');
            exportAccessButton.textContent = 'Export disabled: SNAPSHOT_NOT_FOUND';
            exportAccessButton.title = 'No snapshot data is available yet. Run an access review to generate evidence.';
            console.log('[PHASE1_EXPORT_BLOCKED_NO_SNAPSHOT_ID]', JSON.stringify({ snapshotId: null, eligibilityOk: true }));

            exportAccessButton.addEventListener('click', (e) => {
              e.preventDefault();
              e.stopPropagation();
            });
          } else {
            // GATE PASSED + snapshotId resolved: Attach normal click handler
            // v7.55: Button label buyer-safe, indicates ZIP download
            exportAccessButton.textContent = 'Download Evidence ZIP';
            exportAccessButton.addEventListener('click', async () => {
              exportAccessButton.disabled = true;
              exportAccessButton.textContent = 'Preparing download...';
              
              try {
                // [FT_UI_ACTION_EXPORT_PHASE1_PACK_HANDLER]
                ensureCorrelationId();
                
                // v7.47: resolver key + action type for export dispatch
                const exportResolverKey = 'ft_getDashboardState_v1';
                const exportActionType = 'EXPORT_PHASE1_PACK';
                
                // v7.47: EMIT [FT_PROOF_UI_EXPORT_INVOKE_PAYLOAD] BEFORE invoke
                console.log('[FT_PROOF_UI_EXPORT_INVOKE_PAYLOAD]', JSON.stringify({
                  resolver: safeToken(exportResolverKey, 'none'),
                  action: safeToken(exportActionType, 'none'),
                  snapshotId: safeToken(_exportSnapshotId, 'none'),
                  selectedVariant: safeToken(_selectedVariant, 'none'),
                  ts: safeToken(new Date().toISOString(), 'none'),
                }));
                
                // INVOKE resolver — snapshotId is ALWAYS non-null here (guarded above)
                const result = await safeInvoke(exportResolverKey, {
                  action: exportActionType,
                  snapshotId: _exportSnapshotId,
                }, FT_UI_REQ_ID) as any;

                // Validate envelope schema (FAIL-CLOSED)
                if (!result || result.envelopeKind !== 'FT_ACTION_RESULT_V1') {
                  const traceIdForBreach = (result?.traceId || result?.error?.traceId || 'unknown');
                  console.error('[PHASE1_CONTRACT_BREACH_KIND]', {
                    got: safeToken(result?.envelopeKind, 'none'),
                    expected: 'FT_ACTION_RESULT_V1',
                    fullResponse: safeToken(result, 'none'),
                  });
                  console.log('[FT_PROOF_UI_EXPORT_INVOKE_FAIL]', JSON.stringify({
                    resolver: safeToken(exportResolverKey, 'none'),
                    snapshotId: safeToken(_exportSnapshotId, 'none'),
                    reasonCode: 'CONTRACT_BREACH_ENVELOPE_KIND',
                    message: `Expected FT_ACTION_RESULT_V1, got ${safeToken(result?.envelopeKind, 'none')}`,
                  }));
                  exportAccessButton.textContent = `Export Failed: CONTRACT_BREACH wrong envelopeKind (traceId=${traceIdForBreach})`;
                  exportAccessButton.disabled = false;
                  return;
                }

                // Response has correct envelope kind - process action result
                const actionResult = result as any;
                const exportData = actionResult?.data || actionResult;

                // Early field validation: on ok:false, error/build/reason/traceId must exist
                if (actionResult && !actionResult.ok) {
                  if (!actionResult.error || !actionResult.build || !actionResult.reason || !actionResult.traceId) {
                    console.error('[PHASE1_CONTRACT_BREACH_FIELDS]', 'CONTRACT_BREACH missing fields on export response', {
                      hasError: !!actionResult.error,
                      hasBuild: !!actionResult.build,
                      hasReason: !!actionResult.reason,
                      hasTraceId: !!actionResult.traceId,
                    });
                    const earlyTraceId = actionResult?.traceId || actionResult?.error?.traceId || 'unknown';
                    exportAccessButton.textContent = `Export Failed: CONTRACT_BREACH missing fields (traceId=${earlyTraceId})`;
                    exportAccessButton.disabled = false;
                    return;
                  }
                }

                // Check if response has exportGate field (indicates resolver-side gating)
                if (actionResult?.exportGate && !actionResult.exportGate.allowed) {
                  // v7.48: Render backend reasonCode/message VERBATIM — never replace with SNAPSHOT_NOT_FOUND
                  const backendReasonCode = actionResult.reasonCode || actionResult.exportGate.reasonCode || 'UNKNOWN';
                  const backendMessage = actionResult.exportGate.message || actionResult.reason || actionResult.error?.message || '';
                  console.log('[PHASE1_EXPORT_BLOCKED]', JSON.stringify(safeToken(actionResult.exportGate, 'none')));
                  console.log('[FT_PROOF_UI_EXPORT_INVOKE_FAIL]', JSON.stringify({
                    resolver: safeToken(exportResolverKey, 'none'),
                    snapshotId: safeToken(_exportSnapshotId, 'none'),
                    reasonCode: safeToken(backendReasonCode, 'none'),
                    message: safeToken(backendMessage, 'none'),
                  }));
                  exportAccessButton.textContent = `Export disabled: ${backendReasonCode}`;
                  exportAccessButton.title = backendMessage;
                  exportAccessButton.disabled = false;
                  return;
                }
                
                if (exportData && exportData.ok && exportData.zipBase64) {
                  // v7.54: Success — UI contract passed, zip data present
                  console.log('[FT_PROOF_UI_EXPORT_SUCCESS_V1]', JSON.stringify({
                    snapshotId: safeToken(actionResult?.snapshotId, 'none') || safeToken(exportData?.snapshotId, 'none') || safeToken(_exportSnapshotId, 'none'),
                    exportId: safeToken(actionResult?.snapshotId, 'none') || safeToken(exportData?.snapshotId, 'none') || null,
                    canonicalHash: safeToken(actionResult?.canonicalHash, 'none') || safeToken(exportData?.canonicalHash, 'none') || null,
                    zipHash: safeToken(exportData.zipHash, 'none') || null,
                    fileCount: safeToken(exportData.fileCount, 'none') || null,
                    traceId: safeToken(actionResult?.traceId, 'none') || null,
                  }));
                  console.log('[PHASE1_EXPORT_OK]', { hash: safeToken(exportData.zipHash, 'none'), fileCount: safeToken(exportData.fileCount, 'none') });
                  
                  // Create success marker (for test detection)
                  let successMarker = document.querySelector('[data-testid="ft-export-success"]');
                  if (!successMarker) {
                    successMarker = document.createElement('div');
                    successMarker.setAttribute('data-testid', 'ft-export-success');
                    successMarker.style.display = 'none';
                    successMarker.textContent = actionResult?.traceId || exportData.traceId || 'success';
                    document.body.appendChild(successMarker);
                  }
                  
                  // Trigger download
                  const binaryString = atob(exportData.zipBase64);
                  const bytes = new Uint8Array(binaryString.length);
                  for (let i = 0; i < binaryString.length; i++) {
                    bytes[i] = binaryString.charCodeAt(i);
                  }
                  const blob = new Blob([bytes], { type: 'application/zip' });
                  const url = URL.createObjectURL(blob);
                  const link = document.createElement('a');
                  link.href = url;
                  link.download = exportData.filename || 'firsttry-evidence-pack.zip';
                  document.body.appendChild(link);
                  link.click();
                  document.body.removeChild(link);
                  URL.revokeObjectURL(url);
                  
                  exportAccessButton.textContent = 'Download again';
                  exportAccessButton.style.marginRight = '10px';
                  // Insert non-clickable status chip before the button
                  const _completeChip = document.createElement('span');
                  _completeChip.setAttribute('data-testid', 'ft-export-complete-chip');
                  _completeChip.style.cssText = 'display:inline-block;padding:4px 10px;font-size:12px;color:#1e4620;background:#e3fcef;border:1px solid #abf5d1;border-radius:3px;margin-right:8px;pointer-events:none;user-select:none;';
                  _completeChip.textContent = 'Download complete \u2713';
                  exportAccessButton.parentNode?.insertBefore(_completeChip, exportAccessButton);
                  // [FT_PROOF_UI_DOWNLOAD_TRIGGERED] \u2014 ZIP download initiated
                  console.log('[FT_PROOF_UI_DOWNLOAD_TRIGGERED]', JSON.stringify({ snapshotId: safeToken(_exportSnapshotId, 'none'), ts: safeToken(new Date().toISOString(), 'none') }));
                } else if (actionResult?.ok === true || exportData?.ok === true) {
                  // v7.54: Backend returned ok:true but missing zipBase64 — data delivery failure
                  const missingFields: string[] = [];
                  if (!exportData?.zipBase64) missingFields.push('zipBase64');
                  if (!exportData?.zipHash) missingFields.push('zipHash');
                  if (!exportData?.fileCount) missingFields.push('fileCount');
                  console.error('[FT_PROOF_UI_EXPORT_CONTRACT_FAIL_V1]', JSON.stringify({
                    missingFields: safeToken(missingFields, 'none'),
                    traceId: safeToken(actionResult?.traceId, 'none') || 'unknown',
                    status: 'SUCCESS_BUT_NO_ZIP_DATA',
                    hasData: !!actionResult?.data,
                    dataKeys: actionResult?.data ? safeToken(Object.keys(actionResult.data), 'none') : 'none',
                  }));
                  console.error('[PHASE1_EXPORT_FAIL]', { reason: 'ok:true but zipBase64 missing', missingFields: safeToken(missingFields, 'none') });
                  exportAccessButton.textContent = `Export Failed: missing zip data (${missingFields.join(', ')}) (traceId=${actionResult?.traceId || 'unknown'})`;
                } else {
                  // v7.54: Backend returned ok:false — explicit failure with schema-valid envelope
                  const backendReasonCode = actionResult?.reasonCode || exportData?.reasonCode || actionResult?.exportGate?.reasonCode || 'UNKNOWN';
                  const failReason = actionResult?.reason || actionResult?.error?.message || exportData?.reason || 'Export failed';
                  const traceId = actionResult?.traceId || actionResult?.error?.traceId || 'unknown';

                  // Sanity check: error/build/reason/traceId fields must exist on failure
                  if (!actionResult.error || !actionResult.build || !actionResult.reason || !actionResult.traceId) {
                    console.error('[PHASE1_CONTRACT_BREACH_FIELDS]', 'CONTRACT_BREACH missing fields on ok:false export response', {
                      hasError: !!actionResult.error,
                      hasBuild: !!actionResult.build,
                      hasReason: !!actionResult.reason,
                      hasTraceId: !!actionResult.traceId,
                      response: safeToken(actionResult, 'none'),
                    });
                    exportAccessButton.textContent = `Export Failed: CONTRACT_BREACH missing fields (traceId=${traceId})`;
                  } else {
                    console.error('[PHASE1_EXPORT_FAIL]', {
                      reasonCode: safeToken(backendReasonCode, 'none'),
                      reason: safeToken(failReason, 'none'),
                      traceId: safeToken(traceId, 'none'),
                      hasError: !!actionResult?.error,
                      hasBuild: !!actionResult?.build,
                    });
                    console.log('[FT_PROOF_UI_EXPORT_INVOKE_FAIL]', JSON.stringify({
                      resolver: safeToken(exportResolverKey, 'none'),
                      snapshotId: safeToken(_exportSnapshotId, 'none'),
                      reasonCode: safeToken(backendReasonCode, 'none'),
                      message: safeToken(failReason, 'none'),
                      traceId: safeToken(traceId, 'none'),
                    }));
                    exportAccessButton.textContent = `Export Failed: ${backendReasonCode} — ${failReason} (traceId=${traceId})`;
                  }
                }
              } catch (error: any) {
                console.error('[PHASE1_EXPORT_ERROR]', errorFields(error).errorClass);
                console.log('[FT_PROOF_UI_EXPORT_INVOKE_FAIL]', JSON.stringify({
                  resolver: 'ft_getDashboardState_v1',
                  snapshotId: safeToken(_exportSnapshotId, 'none'),
                  reasonCode: 'INVOKE_EXCEPTION',
                  message: safeToken(error?.message, 'none') || String(safeToken(error, 'none')) || 'unexpected exception (no message)',
                }));
                const exMsg = error?.message || String(error) || 'unexpected exception';
                exportAccessButton.textContent = `Export Error: INVOKE_EXCEPTION — ${exMsg}`;
              } finally {
                exportAccessButton.disabled = false;
              }
            });
          }
        }
        

        // LMR-02: UI-local dashboard rendered marker
        // ========================================================================
        recordUiProofMarker('L0_DASHBOARD_RENDERED', {
          status: dashState.status,
          reasonCode: dashState.reasonCode,
          snapshotId: dashState.snapshotId,
          createdAtUtc: dashState.createdAtUtc,
        });
        
        console.log('[L0_DASHBOARD_RENDERED]', {
          status: dashState.status,
          reasonCode: dashState.reasonCode,
          snapshotId: safeToken(dashState.snapshotId, 'none'),
          createdAtUtc: safeToken(dashState.createdAtUtc, 'none'),
        });
      } catch (err) {
        // Fatal invoke error - backend not responding
        const errorMsg = err instanceof Error ? err.message : String(err);
        // FT_PROOF marker: log the real error for backend tracing (console only, never in DOM)
        console.log(`[FT_PROOF_UI_RENDER_CRASH] uiReqId=${safeToken(FT_UI_REQ_ID, 'none')} error=${safeToken(errorMsg.substring(0, 120), 'none')}`);
        console.error('[L0_DASHBOARD_FATAL]', safeToken(errorMsg, 'none'));
        
        // CUSTOMER-SAFE: Never render raw JS error text to customer.
        // Show a generic, professional message only.
        document.body.innerHTML = '';
        const errorPanel = document.createElement('div');
        errorPanel.className = 'ft-backend-error-panel';
        errorPanel.textContent = 'Service temporarily unavailable. Please refresh this page.';
        document.body.appendChild(errorPanel);
      }
    })();
    
    // L0.C: Entry runtime proof is console-only. It is not rendered into the customer interface: the script URLs it lists contain encoded
    // installation context and the bundle/identity details are support information, not customer content.
    try {
        const proof = (window as any).__FT_RUNTIME_ENTRY_PROOF__;
        console.log('[UI_ENTRY_RUNTIME_PROOF]', JSON.stringify({ ui_entry_bundle_hash: safeToken(proof?.ui_entry_bundle_hash, 'none') || 'UNKNOWN', ui_git_sha: safeToken(proof?.ui_git_sha, 'none') || 'UNSET' }));
    } catch (err) {
        console.error('[UI_ENTRY_PROOF_ERROR]', errorFields(err).errorClass);
    }
    
    // Add build info footer (UI + Backend version proof)
    const buildFooter = document.getElementById('build-footer');
    if (buildFooter) {
        const uiBuild = getBuildIdentifier();
        
        // Build info footer: short build identifier only. No script URLs (they embed encoded installation context) and no request ids.
        const initialMarker = document.createElement('div');
        initialMarker.className = 'proof-marker';
        initialMarker.textContent = `Build ${String(UI_GIT_SHA || '').slice(0, 7)}`;
        buildFooter.appendChild(initialMarker);
        
        // Clear and rebuild footer with fresh marker
        buildFooter.innerHTML = '';
        buildFooter.appendChild(initialMarker);
        
        const uiBuildEl = document.createElement('div');
        uiBuildEl.textContent = uiBuild;
        buildFooter.appendChild(uiBuildEl);
        
        // PHASE 1: Single source of truth - ft_getDashboardState_v1 only
        // No legacy ping fallback, no LEGACY mode, deterministic end-to-end
        (async () => {
            try {
                console.log(`[UI_FT_GETDASHBOARDSTATE_START] uiReqId=${safeToken(FT_UI_REQ_ID, 'none')}`);
                let stateResult: any = null;
                let stateError: string | null = null;
                
                try {
                    // PHASE 3: Validate resolver name
                    validateNonLegacyFlow('ft_getDashboardState_v1');
                    
                    stateResult = await safeInvoke('ft_getDashboardState_v1', { 
                        uiReqId: FT_UI_REQ_ID,
                        uiBundleHash: UI_DIST_STAMP,
                        uiGitSha: UI_BUILD_MARKER,
                    }, FT_UI_REQ_ID);
                    
                    // PHASE 3: Validate response format (must not be legacy)
                    validateResponseNoLegacyMode(stateResult);
                } catch (invokeErr) {
                    stateError = invokeErr instanceof Error ? invokeErr.message : String(invokeErr);
                    console.error(`[UI_FT_GETDASHBOARDSTATE_INVOKE_ERROR] uiReqId=${safeToken(FT_UI_REQ_ID, 'none')} error=${safeToken(stateError, 'none')}`);
                }
                
                // If invoke threw, backend not responding
                if (stateError) {
                    const normalized = normalizeInvokeError(new Error(stateError));
                    const traceId = normalized.traceId;
                    
                    console.error(`[UI_FT_GETDASHBOARDSTATE_INVOKE_FAILED] uiReqId=${safeToken(FT_UI_REQ_ID, 'none')} trace=${safeToken(traceId, 'none')} error=${safeToken(stateError, 'none')}`);
                    
                    const errorInfo = `Backend unreachable | trace: ${traceId}`;
                    const backendDisplay = `(${errorInfo.substring(0, 60)})`;
                    buildFooter.textContent = `UI: ${uiBuild} | Backend: ${backendDisplay}`;
                    buildFooter.classList.add('text-error');
                    buildFooter.classList.remove('text-info');
                    
                    const proofEl = ftEnsureServeProofEl();
                    proofEl.textContent = `SERVE_PROOF: ${UI_DIST_STAMP} | UI_REQ_ID:${FT_UI_REQ_ID} | INVOKE_ERROR | TRACE:${traceId} | trust:${FT_TRUST_RESOLVER_KEY_V1}`;
                    buildFooter.appendChild(proofEl);
                    return;
                }
                
                // BACKBONE D: STRICT contract validation - ONLY accept wrapped responses
                // Response MUST have wrapper marker to be valid
                
                // Check 1: Response must be an object
                if (!stateResult || typeof stateResult !== 'object') {
                    console.error(JSON.stringify({
                      marker: 'UI_DASH_CONTRACT_FAIL_CLOSED',
                      reason: 'not_object',
                      uiReqId: safeToken(FT_UI_REQ_ID, 'none'),
                      received: typeof stateResult
                    }));
                    
                    const errorInfo = `Contract failure: response is not an object`;
                    const backendDisplay = `(${errorInfo})`;
                    buildFooter.textContent = `UI: ${uiBuild} | Backend: ${backendDisplay}`;
                    buildFooter.classList.add('text-error');
                    buildFooter.classList.remove('text-info');
                    
                    const proofEl = ftEnsureServeProofEl();
                    proofEl.textContent = `SERVE_PROOF: ${UI_DIST_STAMP} | UI_REQ_ID:${FT_UI_REQ_ID} | NOT_OBJECT`;
                    buildFooter.appendChild(proofEl);
                    return;
                }

                // Check 2: Wrapper marker MUST be present
                if (stateResult.envelopeKind !== 'FT_DASH_ENVELOPE_V1') {
                    console.error(JSON.stringify({
                      marker: 'UI_DASH_CONTRACT_FAIL_CLOSED',
                      reason: 'missing_envelope_marker',
                      uiReqId: safeToken(FT_UI_REQ_ID, 'none'),
                      expected: 'FT_DASH_ENVELOPE_V1',
                      received: safeToken(stateResult.envelopeKind, 'none') ?? 'NOT_FOUND',
                      topKeys: safeToken(Object.keys(stateResult).slice(0, 50), 'none')
                    }));
                    
                    const errorInfo = `Contract failure: missing envelope marker`;
                    const backendDisplay = `(${errorInfo})`;
                    buildFooter.textContent = `UI: ${uiBuild} | Backend: ${backendDisplay}`;
                    buildFooter.classList.add('text-error');
                    buildFooter.classList.remove('text-info');
                    
                    const proofEl = ftEnsureServeProofEl();
                    proofEl.textContent = `SERVE_PROOF: ${UI_DIST_STAMP} | UI_REQ_ID:${FT_UI_REQ_ID} | NO_MARKER`;
                    buildFooter.appendChild(proofEl);
                    return;
                }

                // Check 3: schemaVersion must be exactly 'v1'
                if (stateResult.schemaVersion !== 'v1') {
                    console.error(JSON.stringify({
                      marker: 'UI_DASH_CONTRACT_FAIL_CLOSED',
                      reason: 'wrong_schema_version',
                      uiReqId: safeToken(FT_UI_REQ_ID, 'none'),
                      expected: 'v1',
                      received: safeToken(stateResult.schemaVersion, 'none') ?? 'NOT_FOUND'
                    }));
                    
                    const errorInfo = `Contract failure: wrong schema version`;
                    const backendDisplay = `(${errorInfo})`;
                    buildFooter.textContent = `UI: ${uiBuild} | Backend: ${backendDisplay}`;
                    buildFooter.classList.add('text-error');
                    buildFooter.classList.remove('text-info');
                    
                    const proofEl = ftEnsureServeProofEl();
                    proofEl.textContent = `SERVE_PROOF: ${UI_DIST_STAMP} | UI_REQ_ID:${FT_UI_REQ_ID} | WRONG_SCHEMA`;
                    buildFooter.appendChild(proofEl);
                    return;
                }

                // Check 4: ok must be a boolean
                if (typeof stateResult.ok !== 'boolean') {
                    console.error(JSON.stringify({
                      marker: 'UI_DASH_CONTRACT_FAIL_CLOSED',
                      reason: 'ok_not_boolean',
                      uiReqId: safeToken(FT_UI_REQ_ID, 'none'),
                      received: typeof stateResult.ok
                    }));
                    
                    const errorInfo = `Contract failure: ok must be boolean`;
                    const backendDisplay = `(${errorInfo})`;
                    buildFooter.textContent = `UI: ${uiBuild} | Backend: ${backendDisplay}`;
                    buildFooter.classList.add('text-error');
                    buildFooter.classList.remove('text-info');
                    
                    const proofEl = ftEnsureServeProofEl();
                    proofEl.textContent = `SERVE_PROOF: ${UI_DIST_STAMP} | UI_REQ_ID:${FT_UI_REQ_ID} | INVALID_OK`;
                    buildFooter.appendChild(proofEl);
                    return;
                }

                // Check 5: if ok=true, must have data; if ok=false, must have error
                const hasData = 'data' in stateResult;
                const hasError = 'error' in stateResult;
                
                if (stateResult.ok === true && !hasData) {
                    console.error(JSON.stringify({
                      marker: 'UI_DASH_CONTRACT_FAIL_CLOSED',
                      reason: 'ok_true_missing_data',
                      uiReqId: safeToken(FT_UI_REQ_ID, 'none')
                    }));
                    
                    const errorInfo = `Contract failure: ok=true but no data`;
                    const backendDisplay = `(${errorInfo})`;
                    buildFooter.textContent = `UI: ${uiBuild} | Backend: ${backendDisplay}`;
                    buildFooter.classList.add('text-error');
                    buildFooter.classList.remove('text-info');
                    
                    const proofEl = ftEnsureServeProofEl();
                    proofEl.textContent = `SERVE_PROOF: ${UI_DIST_STAMP} | UI_REQ_ID:${FT_UI_REQ_ID} | NO_DATA`;
                    buildFooter.appendChild(proofEl);
                    return;
                }

                if (stateResult.ok === false && !hasError) {
                    console.error(JSON.stringify({
                      marker: 'UI_DASH_CONTRACT_FAIL_CLOSED',
                      reason: 'ok_false_missing_error',
                      uiReqId: safeToken(FT_UI_REQ_ID, 'none')
                    }));
                    
                    const errorInfo = `Contract failure: ok=false but no error`;
                    const backendDisplay = `(${errorInfo})`;
                    buildFooter.textContent = `UI: ${uiBuild} | Backend: ${backendDisplay}`;
                    buildFooter.classList.add('text-error');
                    buildFooter.classList.remove('text-info');
                    
                    const proofEl = ftEnsureServeProofEl();
                    proofEl.textContent = `SERVE_PROOF: ${UI_DIST_STAMP} | UI_REQ_ID:${FT_UI_REQ_ID} | NO_ERROR`;
                    buildFooter.appendChild(proofEl);
                    return;
                }

                // Contract validated - extract data and error with deterministic defaults
                const data = stateResult.ok ? stateResult.data : null;
                const error = stateResult.ok ? null : stateResult.error;
                const trace = stateResult.trace;

                // BACKBONE FIX: Guarantee status and reason are never undefined
                // status comes from stateResult.status (ALWAYS present due to enforceDashEnvelopeV1Invariant)
                const status = stateResult.status ?? 'HARD_ERROR';
                
                // reason comes from error.code if error present, otherwise use OK
                const reason = error?.code ?? 'OK';

                if (!data && stateResult.ok === true) {
                    console.error(JSON.stringify({
                      marker: 'UI_DASH_CONTRACT_FAIL_CLOSED',
                      reason: 'ok_true_missing_data',
                      uiReqId: safeToken(FT_UI_REQ_ID, 'none')
                    }));
                    
                    const errorInfo = `Contract failure: ok=true but data is empty`;
                    const backendDisplay = `(${errorInfo})`;
                    buildFooter.textContent = `UI: ${uiBuild} | Backend: ${backendDisplay}`;
                    buildFooter.classList.add('text-error');
                    buildFooter.classList.remove('text-info');
                    
                    const proofEl = ftEnsureServeProofEl();
                    proofEl.textContent = `SERVE_PROOF: ${UI_DIST_STAMP} | UI_REQ_ID:${FT_UI_REQ_ID} | EMPTY_DATA`;
                    buildFooter.appendChild(proofEl);
                    return;
                }

                if (!error && stateResult.ok === false) {
                    console.error(JSON.stringify({
                      marker: 'UI_DASH_CONTRACT_FAIL_CLOSED',
                      reason: 'ok_false_missing_error',
                      uiReqId: safeToken(FT_UI_REQ_ID, 'none')
                    }));
                    
                    const errorInfo = `Contract failure: ok=false but error is empty`;
                    const backendDisplay = `(${errorInfo})`;
                    buildFooter.textContent = `UI: ${uiBuild} | Backend: ${backendDisplay}`;
                    buildFooter.classList.add('text-error');
                    buildFooter.classList.remove('text-info');
                    
                    const proofEl = ftEnsureServeProofEl();
                    proofEl.textContent = `SERVE_PROOF: ${UI_DIST_STAMP} | UI_REQ_ID:${FT_UI_REQ_ID} | EMPTY_ERROR`;
                    buildFooter.appendChild(proofEl);
                    return;
                }
                
                // ✅ Contract validated - log proof envelope marker
                console.log(JSON.stringify({
                  marker: '[UI_DASH_RAW_ENVELOPE]',
                  schemaVersion: safeToken(stateResult.schemaVersion, 'none'),
                  envelopeKind: safeToken(stateResult.envelopeKind, 'none'),
                  ok: safeToken(stateResult.ok, 'none'),
                  status: safeToken(status, 'none'),
                  reason: safeToken(reason, 'none'),
                  hasData: 'data' in stateResult,
                  hasError: 'error' in stateResult,
                  dataKeys: stateResult.data ? safeToken(Object.keys(stateResult.data).slice(0, 50), 'none') : null
                }));
                
                // Success - show backend build SHA and status
                console.log(`[UI_RESP_KEYS] ${safeToken(Object.keys(stateResult), 'none')} hasStatus=${safeToken(Object.prototype.hasOwnProperty.call(stateResult, 'status'), 'none')} status=${safeToken(status, 'none')}`);
                console.log(`[UI_RESP_JSON] ${JSON.stringify(safeToken(stateResult, 'none'))}`);
                // BACKBONE FIX: Log deterministic status and reason (never undefined)
                console.log(`[UI_FT_GETDASHBOARDSTATE_SUCCESS] uiReqId=${safeToken(FT_UI_REQ_ID, 'none')} status=${safeToken(status, 'none')} reason=${safeToken(reason, 'none')}`);
                
                // Extract backend build SHA from response (only available if ok=true)
                const backendBuildSha = data?.ledger?.build_sha_last_seen_backend || data?.build_sha_backend || 'unknown';
                const responseTime = data?.now_utc || new Date().toISOString();
                
                // LOG FINAL IDENTITY MARKER: Identity source is now confirmed to be from resolver
                // BACKBONE FIX: Clarify identity fields - both derived from same source (build_meta.ts)
                // ui_dist_stamp includes git SHA + build timestamp for deterministic identification
                console.log('[FT_UI_IDENTITY_FINAL_CONSISTENT]', {
                  marker: 'UI_BUILD_IDENTITY_FINAL',
                  ui_git_sha: safeToken(UI_BUILD_MARKER, 'none'),
                  ui_dist_stamp: safeToken(UI_DIST_STAMP, 'none'),
                  identity_source: 'ui_build_meta_confirmed',
                  backend_build_sha: safeToken(backendBuildSha, 'none'),
                  correlation_id: safeToken(FT_CORRELATION_ID_NONCE, 'none'),
                  ts: safeToken(new Date().toISOString(), 'none'),
                });
                
                // Update footer with both UI and backend versions
                const backendDisplay = backendBuildSha !== 'unknown' 
                    ? `${backendBuildSha}`
                    : `(no_backend_sha_yet)`;
                buildFooter.textContent = `UI: ${uiBuild} | Backend: ${backendDisplay}`;
                buildFooter.classList.add('text-info');
                buildFooter.classList.remove('text-error');
                
                // Add proof markers
                const resolverOK = Boolean(stateResult?.ok === true && status === 'AVAILABLE');
                const proofEl = ftEnsureServeProofEl();
                proofEl.textContent = `SERVE_PROOF: ${UI_DIST_STAMP} | UI_REQ_ID:${FT_UI_REQ_ID} | STATUS:${status} | REASON:${reason} | BACKEND: ${backendDisplay} | RESOLVER_OK:${resolverOK}`;
                if (trace?.stepId) {
                    proofEl.textContent += ` | TRACE_STEP:${trace.stepId}`;
                }
                buildFooter.appendChild(proofEl);
                
                // BACKBONE FIX: Log deterministic status (never undefined)
                console.log(`[UI_FT_GETDASHBOARDSTATE_FOOTER_UPDATED] status=${safeToken(status, 'none')} reason=${safeToken(reason, 'none')} resolve_ok=${resolverOK}`);
            } catch (err) {
                console.log(`[FT_PROOF_UI_RENDER_CRASH] uiReqId=${safeToken(FT_UI_REQ_ID, 'none')} error=${safeToken(String(err).substring(0, 60), 'none')}`);
                console.error(`[UI_OUTER_ERROR] uiReqId=${safeToken(FT_UI_REQ_ID, 'none')} error=${safeToken(String(err).substring(0, 60), 'none')}`, safeToken(errorFields(err).errorClass, 'none'));
                // Keep UI-only build info if outer error
                buildFooter.textContent = `UI: ${uiBuild}`;
                try {
                    const proofEl = ftEnsureServeProofEl();
                    proofEl.textContent = `SERVE_PROOF: ${UI_DIST_STAMP} | UI_REQ_ID:${FT_UI_REQ_ID} | (outer_error:${String(err).substring(0, 40)})`;
                    buildFooter.appendChild(proofEl);
                } catch (e) {
                    console.error('[UI] Failed to render serve-proof element', errorFields(e).errorClass);
                }
                // FT_UI_ERROR_HANDLER_EXIT_V1
            }
        })();
    }
    
    if (!FT_L0_MODE) {
        // Legacy mode: disabled in L0 strict mode
        try {
            loadStatus();
        } catch (fatalError) {
            // ErrorBoundary: root crash handler — emit proof marker and show customer-safe message
            console.log('[FT_PROOF_UI_RENDER_CRASH]', errorFields(fatalError).errorClass);
            const errorPanel = document.getElementById('operational-status');
            if (errorPanel) {
                setSafeHtml(errorPanel, html`
                    <div class="error-panel error-panel.error">
                        <div class="error-panel-section">Service temporarily unavailable. Please refresh.</div>
                    </div>
                `);
            }
        }
    }
}

// Run on DOMContentLoaded to ensure all DOM elements exist
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', onDOMReady);
} else {
    // DOM already loaded
    onDOMReady();
}


/**
 * First evidence collection for a new installation (state NO_SNAPSHOT / INVALID_SNAPSHOT). Runs the same authenticated resolver action as the
 * access review in the AVAILABLE layout; that action writes the snapshot the dashboard reads. Reloads on success; on failure reports it and re-enables retry.
 */
/** R77 D1: the server-built first-run preflight (what is read, saved and never done; what the last collection could read) above the first-collection button. Render only; no extra click is needed to read it. */
async function mountFirstRunPreflight(anchor: HTMLElement): Promise<void> {
  const place = anchor.parentElement; if (!place) return;
  const host = document.createElement('div'); host.id = 'ft-first-run-preflight-mount'; place.insertAdjacentElement('beforebegin', host);
  const load = async (): Promise<void> => {
    host.replaceChildren(renderPreflightState('LOADING'));
    let node: HTMLElement | null = null;
    try {
      const r = await safeInvoke('ft_getCollectionPreflight_v1', {}, FT_UI_REQ_ID);
      const kind = classifyPreflightAnswer(r);
      node = kind === 'RESULT' ? renderCollectionPreflight((r as { data: unknown }).data, { onRefresh: () => { void load(); } }) : kind === 'UNAUTHORISED' ? renderPreflightState('UNAUTHORISED') : null;
    } catch { node = null; }
    host.replaceChildren(node ?? renderPreflightState('UNAVAILABLE', { onRefresh: () => { void load(); } }));
  };
  await load();
}

async function collectFirstEvidence(btn: HTMLButtonElement, statusEl: HTMLElement | null): Promise<void> {
  if (btn.disabled) return;
  const say = (t: string) => { if (statusEl) statusEl.textContent = t; };
  btn.disabled = true;
  btn.textContent = 'Collecting evidence…';
  say('Collecting read-only access evidence. This can take a minute on a large site.');
  try {
    ensureCorrelationId();
    const result = await safeInvoke('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' }, FT_UI_REQ_ID) as any;
    if (result && result.envelopeKind === 'FT_ACTION_RESULT_V1' && result.ok === true && result.phase1Proof) {
      say('Evidence collected. Loading the dashboard…');
      btn.textContent = 'Done';
      setTimeout(() => { location.reload(); }, 800);
      return;
    }
    if (result?.error?.code === 'FORBIDDEN') {
      say('Only Jira administrators can collect evidence. Ask a Jira administrator to select Refresh now.');
      btn.disabled = false;
      btn.textContent = 'Refresh now';
      return;
    }
    const ref = String(result?.traceId || result?.error?.traceId || '').slice(0, 40);
    console.log('[FT_FIRST_RUN_COLLECT_FAILED]', JSON.stringify({ code: safeToken(result?.error?.code, 'none') || null, ui_req_id: safeToken(FT_UI_REQ_ID, 'none') }));
    say('Evidence collection did not complete. Select Refresh now to try again.' + (ref ? ` (reference ${ref})` : ''));
  } catch (e) {
    console.log('[FT_FIRST_RUN_COLLECT_EXCEPTION]', safeToken(String((e as any)?.message || e).slice(0, 120), 'none'));
    say('Evidence collection did not complete. Select Refresh now to try again.');
  }
  btn.disabled = false;
  btn.textContent = 'Refresh now';
}


/** Download an Evidence Pack for a specific stored snapshot (administrators only; enforced by the backend). */
async function downloadEvidencePack(snapshotId: string, btn: HTMLButtonElement, statusEl: HTMLElement | null): Promise<void> {
  if (btn.disabled) return;
  const say = (t: string) => { if (statusEl) statusEl.textContent = t; };
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Preparing…';
  say('Preparing the evidence pack…');
  try {
    ensureCorrelationId();
    const result = await safeInvoke('ft_getDashboardState_v1', { action: 'EXPORT_PHASE1_PACK', snapshotId }, FT_UI_REQ_ID) as any;
    const data = result?.data || result;
    if (result?.envelopeKind === 'FT_ACTION_RESULT_V1' && result.ok === true && data?.zipBase64) {
      const bin = atob(data.zipBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
      const a = document.createElement('a');
      a.href = url; a.download = data.filename || 'firsttry-evidence-pack.zip';
      document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
      say(`Evidence pack downloaded (${data.filename || 'zip'}). SHA-256 ${String(data.zipSha256 || '').slice(0, 16)}…`);
    } else if (result?.error?.code === 'FORBIDDEN') {
      say('Only Jira administrators can download evidence packs.');
    } else {
      say(String(result?.reason || 'The evidence pack could not be prepared.').slice(0, 200));
    }
  } catch (e) {
    console.log('[FT_PACK_DOWNLOAD_EXCEPTION]', safeToken(String((e as any)?.message || e).slice(0, 120), 'none'));
    say('The evidence pack could not be prepared.');
  }
  btn.disabled = false;
  btn.textContent = label;
}


/**
 * Stored-evidence deletion UI. Presentation only: the resolver decides who may delete, validates the confirmation and performs the
 * deletion in bounded steps. The server keeps an open deletion job until it has verified that nothing is left, so a deletion that was
 * interrupted (page closed or reloaded, connection lost, a partial failure) can always be finished with "Resume deletion". Resuming runs
 * the server's existing CONTINUE operation for the job that was already confirmed; it asks for no second confirmation and cannot widen
 * what was authorised, because the server only continues the open job. Collection stays refused until the job is finished.
 */
function wireDeleteStoredEvidence(): void {
  const previewBtn = document.getElementById('ft-delete-preview-btn') as HTMLButtonElement | null;
  const input = document.getElementById('ft-delete-confirm-input') as HTMLInputElement | null;
  const confirmBtn = document.getElementById('ft-delete-confirm-btn') as HTMLButtonElement | null;
  const resumeBtn = document.getElementById('ft-delete-resume-btn') as HTMLButtonElement | null;
  const statusEl = document.getElementById('ft-delete-status');
  if (!previewBtn || !input || !confirmBtn || !resumeBtn || !statusEl) return;
  let token = '';
  const say = (t: string) => { statusEl.textContent = t.slice(0, 600); };
  const resetConfirm = () => { token = ''; input.value = ''; input.hidden = true; confirmBtn.hidden = true; };
  const REVIEW_AGAIN = ' Select "Review what will be deleted" to start again.';

  /** Keeps asking the server to continue while it reports bounded progress. */
  const settle = async (first: any): Promise<any> => {
    let r = first;
    for (let i = 0; r?.status === 'IN_PROGRESS' && r?.phase !== 'AWAITING_SETTLE' && i < 60; i++) {   // R76: while storage listings settle the server asks the caller to WAIT; looping would only burn the read quota
      say(`Deleting… ${Number(r.deleted) || 0} removed so far.`);
      r = await safeInvoke('ft_deleteSnapshots_v1', { action: 'CONTINUE' }, FT_UI_REQ_ID) as any;
    }
    return r;
  };
  /** Reports the outcome accurately and shows "Resume deletion" whenever a job may still be open. */
  // R76d: a terminal answer carries the signed receipt (counts only); the app keeps no copy, so it is offered for download here together with the signing key fingerprint to compare out of band.
  const receiptBtn = document.getElementById('ft-delete-receipt-btn') as HTMLButtonElement | null; const fpEl = document.getElementById('ft-delete-fingerprint');
  let _delReceipt: unknown = null;
  receiptBtn?.addEventListener('click', () => { if (_delReceipt !== null) downloadJson(document, 'firsttry-deletion-receipt.json', _delReceipt); });
  const show = (r: any, startedHere: boolean) => {
    resumeBtn.hidden = true;
    if (r && typeof r === 'object' && r.receipt && typeof r.receipt === 'object' && receiptBtn && fpEl) { _delReceipt = r.receipt; receiptBtn.hidden = false; fpEl.textContent = receiptFingerprintText(r.receipt); fpEl.hidden = false; }
    if (r?.status === 'DELETED') { say(`${String(r.note || 'The registered stored records were deleted and read back as absent. The signed receipt lists what was checked and any record kept by design.')} Reload this page to refresh the dashboard.`); return; }
    if (r?.status === 'DELETED_IDENTIFIED') { say(`${String(r.reason || 'The identified records were deleted. Completeness could not be proven, so records the app could not enumerate may remain; see the receipt for the limits.')} Reload this page to refresh the dashboard.`); return; }
    if (r?.status === 'TRANCHE_DELETED') { say(String(r.reason || 'The oldest part of the stored evidence was deleted. More remains, and the deletion is not complete.') + REVIEW_AGAIN); return; }
    if (r?.status === 'IN_PROGRESS' && r?.phase === 'AWAITING_SETTLE') { say(String(r.reason || 'Deletion finished; waiting for storage listings to settle before the verification.')); resumeBtn.hidden = false; return; }
    if (r?.status === 'IN_PROGRESS') { say(`Deletion is still in progress (${Number(r.deleted) || 0} removed so far). Select "Resume deletion" to continue.`); resumeBtn.hidden = false; return; }
    if (r?.reasonCode === 'RECORDS_OUTSIDE_AUTHORISATION') { resumeBtn.hidden = true; say(`${String(r.reason || 'Some stored records were not part of what you authorised and were kept.')}${REVIEW_AGAIN}`); return; }
    if (r?.status === 'PARTIAL') { say(`${String(r.reason || 'Some stored evidence could not be deleted.')} Select "Resume deletion" to try again.`); resumeBtn.hidden = false; return; }
    if (r?.reasonCode === 'NO_DELETION_IN_PROGRESS') { say('There is no deletion in progress. If one just finished, reload this page to refresh the dashboard.'); return; }
    if (r?.status === 'ERROR' && startedHere) { say('The connection was interrupted, so it is not known whether the deletion finished. Select "Resume deletion"; it only continues a deletion that was already confirmed.'); resumeBtn.hidden = false; return; }
    say(String(r?.reason || 'The request could not be completed.'));
  };

  previewBtn.addEventListener('click', async () => {
    if (previewBtn.disabled) return;
    previewBtn.disabled = true;
    try {
      const r = await safeInvoke('ft_deleteSnapshots_v1', { action: 'PREVIEW' }, FT_UI_REQ_ID) as any;
      if (r?.status === 'IN_PROGRESS') {
        resetConfirm();
        say(`A deletion is already in progress (${Number(r.deleted) || 0} removed so far). Select "Resume deletion" to finish it. New evidence cannot be collected until it is finished.`);
        resumeBtn.hidden = false;
      } else if (r?.ok && typeof r.confirmationToken === 'string') {
        resumeBtn.hidden = true;
        token = r.confirmationToken;
        const more = r.mode === 'TRANCHE' ? ` This is the oldest part of a large amount of stored evidence; ${Number(r.moreCollections) || 0} more collection(s) will remain and can be deleted by reviewing again.` : '';
        const legacy = r.mode !== 'TRANCHE' && r.completeness === 'IDENTIFIED_ONLY' ? ' It includes records from an earlier version, so it cannot be proven that nothing older remains afterwards.' : '';
        say(`${r.snapshotCount} stored snapshot(s) will be deleted.${more}${legacy} Type DELETE and confirm within ${r.expiresInMinutes} minutes.`);
        input.hidden = false;
        confirmBtn.hidden = false;
      } else {
        resetConfirm();
        say(String(r?.reason || 'Only Jira administrators can delete stored evidence.'));
      }
    } catch { say('The request could not be completed. Try again.'); }
    finally { previewBtn.disabled = false; }
  });

  confirmBtn.addEventListener('click', async () => {
    if (confirmBtn.disabled) return;
    if (token === '') { say(`There is no active confirmation.${REVIEW_AGAIN}`); return; }   // a spent or refused confirmation is never sent again
    confirmBtn.disabled = true;
    try {
      const sent = token;
      const first = await safeInvoke('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: sent, typedConfirmation: input.value.trim() }, FT_UI_REQ_ID) as any;
      resetConfirm();     // the token is spent or refused; a new one needs a new review
      if (first?.reasonCode === 'DELETION_ALREADY_IN_PROGRESS') {
        // A confirmation never resumes a deletion. The administrator is shown the explicit action instead.
        say(String(first.reason || 'A deletion is already in progress. Select "Resume deletion" to finish it.'));
        resumeBtn.hidden = false;
        return;
      }
      // Only a confirmation the server accepted and turned into a deletion job (jobStarted) is followed by CONTINUE calls.
      const r = first?.jobStarted === true ? await settle(first) : first;
      if (r?.status === 'FAILED') { resumeBtn.hidden = true; say(`${String(r.reason || 'The request could not be completed.')}${REVIEW_AGAIN}`); }
      else show(r, true);
    } catch { say('The request could not be completed. If you confirmed a deletion, select "Resume deletion".'); resumeBtn.hidden = false; }
    finally { confirmBtn.disabled = false; }
  });

  resumeBtn.addEventListener('click', async () => {
    if (resumeBtn.disabled) return;
    resumeBtn.disabled = true;
    try {
      say('Resuming deletion…');
      const r = await settle(await safeInvoke('ft_deleteSnapshots_v1', { action: 'CONTINUE' }, FT_UI_REQ_ID) as any);
      show(r, true);
    } catch { say('The connection was interrupted. Select "Resume deletion" to try again.'); resumeBtn.hidden = false; }
    finally { resumeBtn.disabled = false; }
  });
}
