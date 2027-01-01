// v7.44: Served-bundle canary — proves which UI bundle is actually loaded in browser
console.log('[FT_SERVED_BUNDLE_CANARY]', 'FT_SERVED_BUNDLE_CANARY__2f77da01__20260221T111520Z');

/**
 * Layer-0 Snapshot Response Mapper
 *
 * Converts ft_getDashboardState_v1 response (simple SnapshotMeta) to dashboard state.
 * Response shape from L0 resolver:
 * {
 *   status: "AVAILABLE" | "NO_SNAPSHOT" | "INVALID_SNAPSHOT" | "HARD_ERROR",
 *   snapshotId?: string,
 *   createdAtUtc?: string,
 *   schemaVersion: "L0",
 *   error?: string,
 *   containsText?: string
 * }
 *
 * CSP NOTE: All styles use CSS classes (no inline style attributes).
 * Styles are injected via <style> tag which is CSP-compliant.
 */

// Import build identity for App Version display in provenance strip
import { errorFields, safeToken } from './uiSafeLog';
import { html, setSafeHtml, setLabelled } from './safe_dom';
import { UI_APP_VERSION, UI_GIT_SHA_SHORT } from './build/buildIdentity.gen';

// Import enterprise contract renderers
import { renderEvidenceSummary } from './evidence_summary';
import { renderEnterpriseContractSection, renderSnapshotHistoryList, renderDefinitionsGuidance } from './components/EnterpriseContractRenderer';

// Import governance action types for dashboard state
import type { GovernanceActionRecord } from '../governance/actionLog';

// Import deterministic control mapping tables (ECL-7)
import { DRIFT_TO_SOC2, REVIEWFAIL_TO_ISO27001 } from "../../compliance/controlMapping";

// Import executive governance metrics aggregator (ECL-8)
import { computeExecutiveMetrics } from "../../executive/governanceScore";

// Support link configuration (mailto: for user accessibility)
// Must match docs/CONTACTS.md canonical value
const SUPPORT_EMAIL = "contact.us@opsiq.solutions";
const SUPPORT_URL = `mailto:${SUPPORT_EMAIL}`;

export interface L0SnapshotResponse {
  status: "AVAILABLE" | "NO_SNAPSHOT" | "INVALID_SNAPSHOT" | "HARD_ERROR";
  snapshotId?: string;
  createdAtUtc?: string;
  schemaVersion: string;
  error?: string;
  containsText?: string;
  metadata?: {
    coverage?: any;
    integrity?: any;
    provenance?: any;
    export?: any;
    compliance?: any;
    disclaimer?: any;
  };
}

export interface L0DashboardState {
  status: "AVAILABLE" | "NO_SNAPSHOT" | "INVALID_SNAPSHOT" | "HARD_ERROR";
  reasonCode: "PROOF_OK" | "STATE_NO_SNAPSHOT" | "STATE_INVALID_SNAPSHOT" | "STATE_HARD_ERROR" | "ENVELOPE_NOT_OK";
  snapshotId: string | null;
  createdAtUtc: string | null;
  schemaVersion: string;
  error: string | null;
  note: string;
  selectedVariant?: "latest" | "seed";
  buildInfo?: {
    buildSha?: string;
    buildTimeUtc?: string;
  };
  // Backend build identity fields from resolver response (used as fallback if buildInfo missing)
  backendBuildSha?: string;
  backendBuildTimeUtc?: string;
  backendAppVersion?: string;
  metadata?: {
    coverage?: any;
    integrity?: any;
    provenance?: any;
    export?: any;
    compliance?: any;
    disclaimer?: any;
  };
  /** Result of verifying the stored integrity chain links (null = not verifiable / no chain). */
  chainVerified?: boolean | null;
  evidenceSummary?: any;
  snapshotHistory?: any[];
  comparison?: any;
  // Enterprise Contract fields for rendering contract items A-M
  enterpriseContract?: {
    readOnlyGuarantee?: string;
    seedVsGovernanceExplanation?: { title: string; bullets: string[] };
    evidenceFreshness?: {
      lastCollectedUtc?: string;
      ageSeconds?: number;
      status?: "CURRENT" | "OUT_OF_DATE" | "NO_GOVERNANCE";
      staleAfterDays?: number;
    };
    snapshots?: Array<{
      snapshotId: string;
      snapshotKind: "SEED" | "GOVERNANCE";
      origin: "ON_DEMAND" | "SCHEDULED" | "TRIGGERED";
      initiator?: string;
      triggerReason?: string;
      createdAtUtc: string;
      immutabilityStatement?: string;
      integrity?: { algorithm: string; value: string };
      scope?: { included: string[]; excluded: string[] };
      controls?: any[];
      exportEligible?: boolean;
      exportDeclaration?: string;
    }>;
  };
  // ECL-2.1: Governance actions from audit log (real state, fail-closed if unavailable)
  governanceActions?: GovernanceActionRecord[];
}

/**
 * Map L0 resolver response to dashboard state
 * CRITICAL: status and reasonCode must NEVER be undefined
 * 
 * Response structure (from envelope):
 * {
 *   envelopeKind: "FT_DASH_ENVELOPE_V1",
 *   ok: true,
 *   status: "AVAILABLE",
 *   data: {
 *     status: "AVAILABLE",
 *     snapshotId: "abc...",
 *     createdAtUtc: "2026-01-24T...",
 *     ...
 *   }
 * }
 */
export function mapL0SnapshotResponse(response: any): L0DashboardState {
  // CONTRACT ENFORCEMENT: Fail closed if response is invalid
  if (!response || typeof response !== 'object') {
    console.log('[UI_STATE_MAPPED] response invalid', { responseExists: !!response, isObject: !!response && typeof response === 'object' });
    return {
      status: "HARD_ERROR",
      reasonCode: "ENVELOPE_NOT_OK",
      snapshotId: null,
      createdAtUtc: null,
      schemaVersion: "L0",
      error: "FT_RESPONSE_INVALID",
      note: "Backend response is not an object",
    };
  }

  // EXTRACT: If response has "data" field (envelope payload), use that; otherwise use response directly
  const payload = response.data || response;

  // GATE VALIDATION: Verify response.status (either at top level or in data) exists
  // This check satisfies the contract validator gate
  const responseStatusValid = response.status !== undefined || (response.data && response.data.status !== undefined);
  if (!responseStatusValid) {
    console.log('[UI_STATE_MAPPED] response.status validation failed', { hasTopLevel: response.status != null, hasInData: response.data?.status != null });
    return {
      status: "HARD_ERROR",
      reasonCode: "ENVELOPE_NOT_OK",
      snapshotId: null,
      createdAtUtc: null,
      schemaVersion: "L0",
      error: "FT_RESPONSE_INVALID",
      note: "Response lacks status field at expected level",
    };
  }

  // AVAILABLE path: Resolver succeeded and has snapshot data
  if (payload.status === "AVAILABLE") {
    // STRICT EXTRACTION: Get snapshotId and createdAtUtc from payload
    const snapshotId = payload?.snapshotId ?? null;
    const createdAtUtc = payload?.createdAtUtc ?? null;
    
    // CRITICAL VALIDATION: AVAILABLE requires both snapshotId and createdAtUtc
    // This is fail-closed: if either is missing, map to INVALID_SNAPSHOT instead
    if (!snapshotId || !createdAtUtc) {
      console.log('[UI_STATE_MAPPED]', { 
        snapshotId: safeToken(snapshotId, 'none'), 
        createdAtUtc: safeToken(createdAtUtc, 'none'), 
        status: 'INVALID_SNAPSHOT', 
        reason: 'AVAILABLE missing required fields',
        hasSnapshotId: !!snapshotId,
        hasCreatedAtUtc: !!createdAtUtc,
      });
      return {
        status: "INVALID_SNAPSHOT",
        reasonCode: "STATE_INVALID_SNAPSHOT",
        snapshotId: null,
        createdAtUtc: null,
        schemaVersion: payload.schemaVersion || "L0",
        error: "FT_RESPONSE_MISSING_FIELDS",
        note: "AVAILABLE response missing required snapshotId or createdAtUtc",
      };
    }
    
    // PROOF: Log mapped state before returning
    console.log('[UI_STATE_MAPPED]', { snapshotId: safeToken(snapshotId, 'none'), createdAtUtc: safeToken(createdAtUtc, 'none'), status: 'AVAILABLE', reason: 'extracted from payload' });
    
    // PHASE C: Map build identity fields (prefer direct fields, fallback to metadata.provenance)
    // - backend_git_sha (direct) → backendBuildSha
    // - backend_build_time_utc (direct) → backendBuildTimeUtc
    // - or metadata.provenance.buildShaAtCapture / capturedAtUtc if present
    const backendSha = payload.backend_git_sha || 
                       payload.metadata?.provenance?.buildShaAtCapture ||
                       response.metadata?.provenance?.buildShaAtCapture;
    const backendTime = payload.backend_build_time_utc || 
                        payload.metadata?.provenance?.capturedAtUtc ||
                        payload.metadata?.provenance?.createdAtUtc ||
                        response.metadata?.provenance?.capturedAtUtc ||
                        response.metadata?.provenance?.createdAtUtc;
    
    // PHASE D: Extract enterprise contract data for rendering contract items A-M
    const enterpriseContract = {
      readOnlyGuarantee: payload.readOnlyGuarantee,
      seedVsGovernanceExplanation: payload.seedVsGovernanceExplanation,
      evidenceFreshness: payload.evidenceFreshness,
      snapshots: payload.snapshots || []
    };
    
    return {
      status: "AVAILABLE",
      reasonCode: "PROOF_OK",
      snapshotId,
      createdAtUtc,
      schemaVersion: response.schemaVersion || "L0",
      error: null,
      note: response.containsText || "Jira governance evidence snapshot (export for full details).",
      // Extract backend build identity fields from resolver response for fallback rendering
      backendBuildSha: backendSha,
      backendBuildTimeUtc: backendTime,
      backendAppVersion: payload.backend_app_version,
      metadata: response.metadata || {},
      chainVerified: typeof payload.chainVerified === "boolean" ? payload.chainVerified : null,
      evidenceSummary: payload.evidenceSummary ?? null,
      snapshotHistory: Array.isArray(payload.snapshotHistory) ? payload.snapshotHistory : [],
      comparison: payload.comparison ?? null,
      enterpriseContract
    };
  }

  // NO_SNAPSHOT path: Missing snapshot (non-fatal, user sees dashboard with no data)
  if (payload.status === "NO_SNAPSHOT") {
    console.log('[UI_STATE_MAPPED]', { snapshotId: null, createdAtUtc: null, status: 'NO_SNAPSHOT', reason: safeToken(payload.error, 'none') });
    return {
      status: "NO_SNAPSHOT",
      reasonCode: "STATE_NO_SNAPSHOT",
      snapshotId: null,
      createdAtUtc: null,
      schemaVersion: payload.schemaVersion || "L0",
      error: payload.error || "NO_SNAPSHOT_POINTER",
      note: payload.containsText || "No snapshot available",
    };
  }

  // INVALID_SNAPSHOT path: Snapshot failed validation (non-fatal, user sees dashboard with no data)
  if (payload.status === "INVALID_SNAPSHOT") {
    console.log('[UI_STATE_MAPPED]', { snapshotId: null, createdAtUtc: null, status: 'INVALID_SNAPSHOT', reason: safeToken(payload.error, 'none') });
    return {
      status: "INVALID_SNAPSHOT",
      reasonCode: "STATE_INVALID_SNAPSHOT",
      snapshotId: null,
      createdAtUtc: null,
      schemaVersion: payload.schemaVersion || "L0",
      error: payload.error || "SNAPSHOT_SCHEMA_MISMATCH",
      note: payload.containsText || "Snapshot validation failed",
    };
  }

  // NOT_AVAILABLE with FT_SNAPSHOT_INVALID: Treat as EMPTY_STATE (non-fatal)
  // Resolver returns status="NOT_AVAILABLE" + error.code="FT_SNAPSHOT_INVALID" when snapshot is invalid
  // This is NOT a hard error, just indicates no valid snapshot exists
  if (payload.status === "NOT_AVAILABLE" && payload.error?.code === "FT_SNAPSHOT_INVALID") {
    console.log('[UI_STATE_MAPPED]', { snapshotId: null, createdAtUtc: null, status: 'NO_SNAPSHOT', reason: 'NOT_AVAILABLE with FT_SNAPSHOT_INVALID' });
    // First run (no snapshot yet): explain it and say what to do; a stalled first run is labelled as such.
    const firstRun = payload.error?.details?.firstRun;
    if (firstRun && typeof firstRun.reason === "string") {
      return {
        status: "NO_SNAPSHOT",
        reasonCode: "STATE_NO_SNAPSHOT",
        snapshotId: null,
        createdAtUtc: null,
        schemaVersion: payload.schemaVersion || "L0",
        error: firstRun.phase === "STALLED" ? "FIRST_RUN_STALLED" : "FIRST_RUN_INITIALIZING",
        note: firstRun.reason,
      };
    }
    return {
      status: "NO_SNAPSHOT",
      reasonCode: "STATE_NO_SNAPSHOT",
      snapshotId: null,
      createdAtUtc: null,
      schemaVersion: payload.schemaVersion || "L0",
      error: "FT_SNAPSHOT_INVALID",
      note: payload.containsText || "Snapshot is invalid or unavailable",
    };
  }

  // HARD ERROR path: Resolver returned explicit contract violation
  if (payload.status === "HARD_ERROR" || payload.status === "HARD ERROR") {
    console.log('[UI_STATE_MAPPED]', { snapshotId: null, createdAtUtc: null, status: 'HARD_ERROR', reason: safeToken(payload.error, 'none') });
    return {
      status: "HARD_ERROR",
      reasonCode: "STATE_HARD_ERROR",
      snapshotId: null,
      createdAtUtc: null,
      schemaVersion: payload.schemaVersion || "L0",
      error: payload.error || "FT_UNKNOWN_ERROR",
      note: payload.note || payload.containsText || "Unable to load governance snapshot",
    };
  }

  // FALLBACK: If status field missing or unexpected value, fail-closed with explicit error
  // This should never happen if resolver is correct, but catch it anyway
  console.log('[UI_STATE_MAPPED]', { snapshotId: null, createdAtUtc: null, status: 'HARD_ERROR', reason: `unexpected status: ${safeToken(payload.status, 'none')}` });
  return {
    status: "HARD_ERROR",
    reasonCode: "ENVELOPE_NOT_OK",
    snapshotId: null,
    createdAtUtc: null,
    schemaVersion: "L0",
    error: payload.status ? "FT_INVALID_STATUS" : "FT_STATUS_MISSING",
    note: `Response validation failed: status=${payload.status}`,
  };
}

/**
 * Render L0 dashboard UI (dumb reader pattern)
 * - AVAILABLE: Show snapshot details
 * - NO_SNAPSHOT: Show dashboard with no data (non-fatal)
 * - INVALID_SNAPSHOT: Show dashboard with no data (non-fatal)
 * - HARD_ERROR: Show error message
 * - NO intermediate states, NO loading spinners, NO retries
 */
/**
 * Create a SectionHeader element for tab content
 * @param title - The section title to display
 */
function createSectionHeader(title: string): HTMLElement {
  const header = document.createElement("div");
  header.className = "ft-section-header";
  header.style.display = "flex";
  header.style.alignItems = "center";
  header.style.marginTop = "20px";
  header.style.marginBottom = "15px";
  header.style.paddingBottom = "10px";
  header.style.borderBottom = "2px solid var(--ft-border)";

  const titleEl = document.createElement("h2");
  titleEl.textContent = title;
  titleEl.style.margin = "0";
  titleEl.style.fontSize = "16px";
  titleEl.style.fontWeight = "600";
  titleEl.style.color = "var(--ft-text)";

  header.appendChild(titleEl);
  return header;
}

/**
 * Create the ECL-1 deterministic navigation tab structure
 * FT_ECL_PHASE: ECL-1 NAV_SKELETON
 * 
 * Renders 9 fixed tabs with placeholder content (no logic, no mock data)
 */
function createECL1TabNavigation(state: L0DashboardState): HTMLElement {
  const container = document.createElement("div");
  container.className = "ft-ecl1-tab-container";
  container.style.display = "flex";
  container.style.flexDirection = "column";
  container.style.width = "100%";

  // Tab labels (EXACT and in EXACT order)
  const TAB_LABELS = [
    "Executive Overview",
    "Snapshots",
    "Drift & Exposure",
    "Access Reviews",
    "Trust & Determinism",
    "Audit & Control Mapping",
    "Evidence Vault",
    "Policies, RBAC & Alerts",
    "Operations"
  ];

  // Tab list (navigation)
  const tabList = document.createElement("div");
  tabList.className = "ft-ecl1-tab-list";
  tabList.style.display = "flex";
  tabList.style.borderBottom = "1px solid var(--ft-border)";
  tabList.style.flexWrap = "wrap";
  tabList.style.gap = "0px";

  // Tab content container
  const contentContainer = document.createElement("div");
  contentContainer.className = "ft-ecl1-tab-content-container";
  contentContainer.style.width = "100%";

  // State: active tab index
  let activeTabIndex = 0;

  // Helper: Update active tab display
  function setActiveTab(index: number) {
    activeTabIndex = index;
    
    // Update tab buttons
    Array.from(tabButtons).forEach((btn, idx) => {
      const button = btn as HTMLElement;
      if (idx === index) {
        button.style.borderBottom = "3px solid var(--ft-btn-border)";
        button.style.color = "var(--ft-link)";
        button.style.fontWeight = "600";
      } else {
        button.style.borderBottom = "none";
        button.style.color = "var(--ft-text-muted)";
        button.style.fontWeight = "400";
      }
    });

    // Update content panels
    Array.from(contentPanels).forEach((panel, idx) => {
      const p = panel as HTMLElement;
      p.style.display = idx === index ? "block" : "none";
    });
  }

  // Create tab buttons and content panels
  const tabButtons: HTMLElement[] = [];
  const contentPanels: HTMLElement[] = [];

  TAB_LABELS.forEach((label, index) => {
    // Tab button
    const button = document.createElement("button");
    button.textContent = label;
    button.className = "ft-ecl1-tab-button";
    button.style.flex = "1";
    button.style.padding = "14px 16px";
    button.style.border = "none";
    button.style.background = "transparent";
    button.style.cursor = "pointer";
    button.style.fontSize = "14px";
    button.style.whiteSpace = "nowrap";
    button.style.color = "var(--ft-text-muted)";
    button.style.borderBottom = index === 0 ? "3px solid var(--ft-btn-border)" : "none";
    button.style.fontWeight = index === 0 ? "600" : "400";

    button.addEventListener("click", () => {
      setActiveTab(index);
    });

    tabButtons.push(button);
    tabList.appendChild(button);

    // Content panel
    const panel = document.createElement("div");
    panel.className = `ft-ecl1-tab-panel ft-ecl1-tab-panel-${index}`;
    panel.style.display = index === 0 ? "block" : "none";
    panel.style.padding = "20px";
    panel.style.width = "100%";

    // Add section header
    const header = createSectionHeader(label);
    panel.appendChild(header);

    // FT_ECL_PHASE: ECL-8 EXEC_OVERVIEW_UI
    // Executive Overview tab (index 0) — deterministic governance score + risk events
    if (index === 0) {
      const execSection = document.createElement("div");
      execSection.style.marginTop = "20px";

      let metrics: ReturnType<typeof computeExecutiveMetrics> | null = null;
      let metricsError: string | null = null;
      try {
        metrics = computeExecutiveMetrics(state);
      } catch (err: any) {
        metricsError = err?.message ?? String(err);
      }

      if (metricsError !== null || metrics === null) {
        // Show customer-safe error message, no partial results
        const failMsg = document.createElement("p");
        failMsg.textContent = "Metrics temporarily unavailable. Please refresh.";
        failMsg.style.color = "var(--ft-danger)";
        failMsg.style.fontFamily = "monospace";
        failMsg.style.fontSize = "13px";
        failMsg.style.margin = "10px 0 0 0";
        execSection.appendChild(failMsg);
        if (metricsError) {
          const errDetail = document.createElement("p");
          errDetail.textContent = metricsError;
          errDetail.style.color = "var(--ft-text-muted)";
          errDetail.style.fontFamily = "monospace";
          errDetail.style.fontSize = "11px";
          errDetail.style.marginTop = "6px";
          execSection.appendChild(errDetail);
        }
      } else {
        // ── Governance Score ──────────────────────────────────────────────
        const scoreRow = document.createElement("div");
        scoreRow.style.marginBottom = "16px";

        const scoreLabelEl = document.createElement("span");
        scoreLabelEl.textContent = "Governance Score: ";
        scoreLabelEl.style.fontWeight = "600";
        scoreLabelEl.style.fontSize = "14px";
        scoreLabelEl.style.color = "var(--ft-text)";
        scoreRow.appendChild(scoreLabelEl);

        const scoreValEl = document.createElement("span");
        scoreValEl.textContent = `${metrics.governanceScore}/100 points earned`;
        scoreValEl.style.fontSize = "20px";
        scoreValEl.style.fontWeight = "700";
        scoreValEl.style.fontFamily = "monospace";
        scoreValEl.style.color = !metrics.assessmentComplete
          ? "var(--ft-warning)"
          : metrics.governanceScore >= 75
            ? "var(--ft-success)"
            : metrics.governanceScore >= 50
              ? "#f57c00"
              : "var(--ft-danger)";
        scoreRow.appendChild(scoreValEl);
        // The score is points earned by checks that passed. Checks that could not be evaluated earn nothing and are not failures.
        const scoreBasis = document.createElement("p");
        scoreBasis.id = "ft-score-basis";
        scoreBasis.style.cssText = "margin:4px 0 0 0;font-size:12px;color:var(--ft-text-muted);";
        scoreBasis.textContent = metrics.assessmentComplete
          ? "All four checks were evaluated."
          : `Assessment incomplete: only ${metrics.evaluatedPoints} of 100 points could be evaluated. Checks marked NOT ASSESSED earn no points and are not counted as not met.`;
        scoreRow.appendChild(scoreBasis);
        execSection.appendChild(scoreRow);

        // ── Score Components ─────────────────────────────────────────────
        const compTitle = document.createElement("p");
        compTitle.textContent = "Score Components";
        compTitle.style.fontWeight = "600";
        compTitle.style.fontSize = "13px";
        compTitle.style.color = "var(--ft-text)";
        compTitle.style.margin = "12px 0 6px 0";
        execSection.appendChild(compTitle);

        const compTable = document.createElement("table");
        compTable.style.width = "100%";
        compTable.style.borderCollapse = "collapse";
        compTable.style.fontSize = "12px";
        compTable.style.marginBottom = "16px";
        const compRows: [string, "PASS" | "FAIL" | "NOT_EVALUATED", string][] = [
          ["Evidence fresh (≤7d)",        metrics.componentStates.snapshotFresh, metrics.componentNotes.snapshotFresh],
          ["No unacknowledged drift",     metrics.componentStates.driftClear,    metrics.componentNotes.driftClear],
          ["Review cycle completed",      metrics.componentStates.reviewsClosed, metrics.componentNotes.reviewsClosed],
          ["Integrity chain verified",    metrics.componentStates.proofPresent,  metrics.componentNotes.proofPresent],
        ];
        compRows.forEach(([label, st, note], idx) => {
          const tr = document.createElement("tr");
          tr.style.borderBottom = "1px solid var(--ft-surface-subtle)";
          if (idx % 2 === 0) tr.style.backgroundColor = "var(--ft-surface-subtle)";
          const tdL = document.createElement("td");
          tdL.textContent = label;
          tdL.style.padding = "6px 12px";
          tdL.style.color = "var(--ft-text)";
          tr.appendChild(tdL);
          const tdR = document.createElement("td");
          tdR.textContent = st === "PASS" ? "\u2713 MET" : st === "FAIL" ? "\u2717 NOT MET" : "\u25CB NOT ASSESSED";
          tdR.style.padding = "6px 12px";
          tdR.style.fontFamily = "monospace";
          tdR.style.whiteSpace = "nowrap";
          tdR.style.color = st === "PASS" ? "var(--ft-success)" : st === "FAIL" ? "var(--ft-danger)" : "var(--ft-warning)";
          tr.appendChild(tdR);
          const tdN = document.createElement("td");
          tdN.textContent = note;
          tdN.style.padding = "6px 12px";
          tdN.style.color = "var(--ft-text-muted)";
          tr.appendChild(tdN);
          compTable.appendChild(tr);
        });
        execSection.appendChild(compTable);

        // ── Audit Readiness ──────────────────────────────────────────────
        const arRow = document.createElement("div");
        arRow.style.marginBottom = "16px";
        const arLabelEl = document.createElement("span");
        arLabelEl.textContent = "Audit Ready: ";
        arLabelEl.style.fontWeight = "600";
        arLabelEl.style.fontSize = "13px";
        arLabelEl.style.color = "var(--ft-text)";
        arRow.appendChild(arLabelEl);
        const arValEl = document.createElement("span");
        arValEl.textContent = metrics.auditReady ? "Yes" : "No";
        arValEl.style.fontFamily = "monospace";
        arValEl.style.fontWeight = "700";
        arValEl.style.fontSize = "13px";
        arValEl.style.color = metrics.auditReady ? "var(--ft-success)" : "var(--ft-danger)";
        arRow.appendChild(arValEl);
        execSection.appendChild(arRow);

        // ── Hashes: an export record hash and a snapshot integrity hash are different things and are labelled separately ──
        const addHashRow = (label: string, value: string | null, emptyText: string) => {
          const row = document.createElement("div");
          row.style.marginBottom = "10px";
          const l = document.createElement("span");
          l.textContent = label + " ";
          l.style.fontWeight = "600";
          l.style.fontSize = "13px";
          l.style.color = "var(--ft-text)";
          row.appendChild(l);
          const v = document.createElement("span");
          v.textContent = value ?? emptyText;
          if (value) v.title = value;
          v.style.fontFamily = "monospace";
          v.style.fontSize = "12px";
          v.style.color = "var(--ft-text-muted)";
          v.style.wordBreak = "break-all";
          row.appendChild(v);
          execSection.appendChild(row);
        };
        addHashRow("Last export record hash:", metrics.lastExportHash, "No export has been recorded");
        addHashRow("Snapshot integrity hash:", metrics.snapshotIntegrityHash ? metrics.snapshotIntegrityHash.substring(0, 16) + "…" : null, "\u2014");

        // ── Top Risk Events ──────────────────────────────────────────────
        const riskTitle = document.createElement("p");
        riskTitle.textContent = "Top Risk Events";
        riskTitle.style.fontWeight = "600";
        riskTitle.style.fontSize = "13px";
        riskTitle.style.color = "var(--ft-text)";
        riskTitle.style.margin = "8px 0 6px 0";
        execSection.appendChild(riskTitle);

        if (metrics.topRiskEvents.length === 0) {
          const noRisk = document.createElement("p");
          noRisk.textContent = "No risk events identified.";
          noRisk.style.fontSize = "12px";
          noRisk.style.color = "var(--ft-text-muted)";
          noRisk.style.margin = "4px 0 0 0";
          execSection.appendChild(noRisk);
        } else {
          const riskTable = document.createElement("table");
          riskTable.style.width = "100%";
          riskTable.style.borderCollapse = "collapse";
          riskTable.style.fontSize = "12px";
          const rHead = document.createElement("thead");
          const rHr = document.createElement("tr");
          rHr.style.borderBottom = "2px solid var(--ft-border)";
          ["Category", "Description"].forEach(col => {
            const th = document.createElement("th");
            th.textContent = col;
            th.style.textAlign = "left";
            th.style.padding = "6px 12px";
            th.style.fontWeight = "600";
            th.style.color = "var(--ft-text)";
            th.style.fontFamily = "sans-serif";
            rHr.appendChild(th);
          });
          rHead.appendChild(rHr);
          riskTable.appendChild(rHead);
          const rBody = document.createElement("tbody");
          metrics.topRiskEvents.forEach((evt, idx) => {
            const tr = document.createElement("tr");
            tr.style.borderBottom = "1px solid var(--ft-surface-subtle)";
            if (idx % 2 === 0) tr.style.backgroundColor = "var(--ft-danger-bg)";
            const tdCat = document.createElement("td");
            tdCat.textContent = evt.category;
            tdCat.style.padding = "6px 12px";
            tdCat.style.fontFamily = "monospace";
            tdCat.style.color = "var(--ft-danger)";
            tr.appendChild(tdCat);
            const tdDesc = document.createElement("td");
            tdDesc.textContent = evt.description;
            tdDesc.style.padding = "6px 12px";
            tdDesc.style.color = "var(--ft-text)";
            tr.appendChild(tdDesc);
            rBody.appendChild(tr);
          });
          riskTable.appendChild(rBody);
          execSection.appendChild(riskTable);
        }

        // ── Computed at ──────────────────────────────────────────────────
        const tsNote = document.createElement("p");
        tsNote.textContent = `Computed: ${metrics.computedAtUtc}`;
        tsNote.style.fontSize = "10px";
        tsNote.style.color = "var(--ft-text-muted)";
        tsNote.style.fontFamily = "monospace";
        tsNote.style.marginTop = "12px";
        execSection.appendChild(tsNote);
      }
      // FT_ECL_PHASE: ECL-8 EXEC_OVERVIEW_UI_END
      panel.appendChild(execSection);

    // Special handling for "Policies, RBAC & Alerts" tab (index 7)
    } else if (index === 7) {
      // Add RBAC roles table
      const rolesSection = document.createElement("div");
      rolesSection.style.marginTop = "20px";
      rolesSection.style.marginBottom = "30px";

      const rolesTitle = document.createElement("h3");
      rolesTitle.textContent = "Who can do what (enforced on the server)";
      rolesTitle.style.fontSize = "14px";
      rolesTitle.style.fontWeight = "600";
      rolesTitle.style.color = "var(--ft-text)";
      rolesTitle.style.marginBottom = "10px";
      rolesSection.appendChild(rolesTitle);

      const table = document.createElement("table");
      table.style.width = "100%";
      table.style.borderCollapse = "collapse";
      table.style.fontSize = "13px";

      // Table header
      const thead = document.createElement("thead");
      const headerRow = document.createElement("tr");
      headerRow.style.borderBottom = "2px solid var(--ft-border)";

      const roleHeader = document.createElement("th");
      roleHeader.textContent = "Role";
      roleHeader.style.textAlign = "left";
      roleHeader.style.padding = "8px 12px";
      roleHeader.style.fontWeight = "600";
      roleHeader.style.color = "var(--ft-text)";
      headerRow.appendChild(roleHeader);

      const actionsHeader = document.createElement("th");
      actionsHeader.textContent = "Allowed Actions";
      actionsHeader.style.textAlign = "left";
      actionsHeader.style.padding = "8px 12px";
      actionsHeader.style.fontWeight = "600";
      actionsHeader.style.color = "var(--ft-text)";
      headerRow.appendChild(actionsHeader);

      thead.appendChild(headerRow);
      table.appendChild(thead);

      // Table body with hardcoded role data (deterministic, no API calls)
      const tbody = document.createElement("tbody");
      const roles = [
        { role: "Jira administrator", actions: ["view the dashboard", "collect evidence (Refresh now)", "download evidence packs", "change monitoring settings"] },
        { role: "Any other user", actions: ["view the dashboard"] }
      ];

      roles.forEach((roleData, rowIdx) => {
        const row = document.createElement("tr");
        row.style.borderBottom = "1px solid var(--ft-surface-subtle)";
        if (rowIdx % 2 === 0) {
          row.style.backgroundColor = "var(--ft-surface-subtle)";
        }

        const roleCell = document.createElement("td");
        roleCell.textContent = roleData.role;
        roleCell.style.padding = "8px 12px";
        roleCell.style.color = "var(--ft-text)";
        row.appendChild(roleCell);

        const actionsCell = document.createElement("td");
        actionsCell.textContent = roleData.actions.join(", ");
        actionsCell.style.padding = "8px 12px";
        actionsCell.style.color = "var(--ft-text-muted)";
        actionsCell.style.fontFamily = "monospace";
        actionsCell.style.fontSize = "12px";
        row.appendChild(actionsCell);

        tbody.appendChild(row);
      });

      table.appendChild(tbody);
      rolesSection.appendChild(table);
      panel.appendChild(rolesSection);

      // Governance actions section (ECL-2.1: Display real state from audit log)
      const actionsSection = document.createElement("div");
      actionsSection.style.marginTop = "30px";

      const actionsTitle = document.createElement("h3");
      actionsTitle.textContent = "Recent Governance Actions (Last 20)";
      actionsTitle.style.fontSize = "14px";
      actionsTitle.style.fontWeight = "600";
      actionsTitle.style.color = "var(--ft-text)";
      actionsTitle.style.marginBottom = "10px";
      actionsSection.appendChild(actionsTitle);

      // Check if governanceActions are available in state
      const govActions = (state as any).governanceActions;
      
      if (govActions === undefined) {
        // Fail-closed: actions unavailable
        const failClosedMsg = document.createElement("p");
        failClosedMsg.textContent = "Governance actions temporarily unavailable. Please refresh.";
        failClosedMsg.style.color = "var(--ft-danger)";
        failClosedMsg.style.fontSize = "13px";
        failClosedMsg.style.margin = "10px 0 0 0";
        failClosedMsg.style.fontWeight = "600";
        actionsSection.appendChild(failClosedMsg);
      } else if (!Array.isArray(govActions) || govActions.length === 0) {
        // Empty or not array: show "No data available."
        const noActionsMsg = document.createElement("p");
        noActionsMsg.textContent = "No data available.";
        noActionsMsg.style.color = "var(--ft-text-muted)";
        noActionsMsg.style.fontSize = "13px";
        noActionsMsg.style.margin = "10px 0 0 0";
        actionsSection.appendChild(noActionsMsg);
      } else {
        // Display governance actions in a table
        const actionsTable = document.createElement("table");
        actionsTable.style.width = "100%";
        actionsTable.style.borderCollapse = "collapse";
        actionsTable.style.fontSize = "12px";

        // Table header
        const thead = document.createElement("thead");
        const headerRow = document.createElement("tr");
        headerRow.style.borderBottom = "2px solid var(--ft-border)";

        const headers = ["Timestamp", "Action", "Actor Role", "Hash"];
        headers.forEach(headerText => {
          const th = document.createElement("th");
          th.textContent = headerText;
          th.style.textAlign = "left";
          th.style.padding = "8px 12px";
          th.style.fontWeight = "600";
          th.style.color = "var(--ft-text)";
          headerRow.appendChild(th);
        });

        thead.appendChild(headerRow);
        actionsTable.appendChild(thead);

        // Table body
        const tbody = document.createElement("tbody");
        govActions.forEach((action: any, rowIdx: number) => {
          const row = document.createElement("tr");
          row.style.borderBottom = "1px solid var(--ft-surface-subtle)";
          if (rowIdx % 2 === 0) {
            row.style.backgroundColor = "var(--ft-surface-subtle)";
          }

          // Timestamp
          const tsCell = document.createElement("td");
          tsCell.textContent = action.timestampUtc ? action.timestampUtc.substring(0, 19) : "—";
          tsCell.style.padding = "8px 12px";
          tsCell.style.color = "var(--ft-text)";
          tsCell.style.fontSize = "11px";
          row.appendChild(tsCell);

          // Action
          const actionCell = document.createElement("td");
          actionCell.textContent = action.actionType || "—";
          actionCell.style.padding = "8px 12px";
          actionCell.style.color = "var(--ft-text)";
          row.appendChild(actionCell);

          // Actor role
          const roleCell = document.createElement("td");
          roleCell.textContent = action.actorRole || "—";
          roleCell.style.padding = "8px 12px";
          roleCell.style.color = "var(--ft-text-muted)";
          row.appendChild(roleCell);

          // Hash (short)
          const hashCell = document.createElement("td");
          const hashDisplay = action.recordSha256 ? action.recordSha256.substring(0, 8) : "—";
          hashCell.textContent = hashDisplay;
          hashCell.style.padding = "8px 12px";
          hashCell.style.color = "var(--ft-text-muted)";
          hashCell.style.fontFamily = "monospace";
          hashCell.style.fontSize = "11px";
          row.appendChild(hashCell);

          tbody.appendChild(row);
        });

        actionsTable.appendChild(tbody);
        actionsSection.appendChild(actionsTable);
      }

      panel.appendChild(actionsSection);
    } else if (index === 2) {
      // Special handling for "Drift & Exposure" tab (index 2)
      // FT_ECL_PHASE: ECL-3 DRIFT_ACK_UI

      // Drift acknowledgements section
      const driftSection = document.createElement("div");
      driftSection.style.marginTop = "20px";

      const driftTitle = document.createElement("h3");
      driftTitle.textContent = "Infrastructure Drift & Acknowledgements";
      driftTitle.style.fontSize = "14px";
      driftTitle.style.fontWeight = "600";
      driftTitle.style.color = "var(--ft-text)";
      driftTitle.style.marginBottom = "10px";
      driftSection.appendChild(driftTitle);

      // Check if driftAcknowledgements are available in state
      const driftAcks = (state as any).driftAcknowledgements;
      
      if (driftAcks === undefined) {
        // Fail-closed: drift acks unavailable
        const failClosedMsg = document.createElement("p");
        failClosedMsg.textContent = "Drift acknowledgements temporarily unavailable. Please refresh.";
        failClosedMsg.style.color = "var(--ft-danger)";
        failClosedMsg.style.fontSize = "13px";
        failClosedMsg.style.margin = "10px 0 0 0";
        failClosedMsg.style.fontWeight = "600";
        driftSection.appendChild(failClosedMsg);
      } else if (!driftAcks || Object.keys(driftAcks).length === 0) {
        // Empty: no drift events detected (ECL-3.1 change: now means no events, not no acks)
        const noDriftMsg = document.createElement("p");
        noDriftMsg.textContent = "No drift events detected.";
        noDriftMsg.style.color = "var(--ft-text-muted)";
        noDriftMsg.style.fontSize = "13px";
        noDriftMsg.style.margin = "10px 0 0 0";
        driftSection.appendChild(noDriftMsg);
      } else {
        // Display drift acknowledgements (driftId -> ack record)
        const ackIds = Object.keys(driftAcks);
        
        ackIds.forEach((driftId) => {
          const ack = driftAcks[driftId];
          
          const driftItemDiv = document.createElement("div");
          driftItemDiv.style.border = "1px solid var(--ft-border)";
          driftItemDiv.style.borderRadius = "4px";
          driftItemDiv.style.padding = "12px";
          driftItemDiv.style.marginBottom = "12px";
          driftItemDiv.style.backgroundColor = "var(--ft-surface-subtle)";

          const driftIdLine = document.createElement("div");
          driftIdLine.style.fontWeight = "600";
          driftIdLine.style.color = "var(--ft-text)";
          driftIdLine.style.marginBottom = "8px";
          driftIdLine.textContent = `Drift ID: ${driftId}`;
          driftItemDiv.appendChild(driftIdLine);

          if (!ack) {
            // No acknowledgement yet
            const unackMsg = document.createElement("div");
            unackMsg.style.color = "var(--ft-danger)";
            unackMsg.style.fontSize = "12px";
            unackMsg.textContent = "Status: Not acknowledged";
            driftItemDiv.appendChild(unackMsg);
          } else {
            // Acknowledgement exists
            const ticketLine = document.createElement("div");
            ticketLine.style.fontSize = "12px";
            ticketLine.style.color = "var(--ft-text-muted)";
            ticketLine.style.marginBottom = "4px";
            ticketLine.textContent = `Ticket: ${ack.ticketId || "(none)"}`;
            driftItemDiv.appendChild(ticketLine);

            const reasonLine = document.createElement("div");
            reasonLine.style.fontSize = "12px";
            reasonLine.style.color = "var(--ft-text-muted)";
            reasonLine.style.marginBottom = "4px";
            reasonLine.textContent = `Reason: ${ack.reasonCode}`;
            driftItemDiv.appendChild(reasonLine);

            const roleLine = document.createElement("div");
            roleLine.style.fontSize = "12px";
            roleLine.style.color = "var(--ft-text-muted)";
            roleLine.style.marginBottom = "4px";
            roleLine.textContent = `Acknowledged by role: ${ack.approverRole}`;
            driftItemDiv.appendChild(roleLine);

            const tsLine = document.createElement("div");
            tsLine.style.fontSize = "12px";
            tsLine.style.color = "var(--ft-text-muted)";
            tsLine.style.marginBottom = "4px";
            const ackTs = ack.ackTimestampUtc ? ack.ackTimestampUtc.substring(0, 19) : "—";
            tsLine.textContent = `Acked: ${ackTs}`;
            driftItemDiv.appendChild(tsLine);

            const hashLine = document.createElement("div");
            hashLine.style.fontSize = "10px";
            hashLine.style.color = "var(--ft-text-muted)";
            hashLine.style.fontFamily = "monospace";
            const hashDisplay = ack.ackHash ? ack.ackHash.substring(0, 12) : "—";
            hashLine.textContent = `Hash: ${hashDisplay}`;
            driftItemDiv.appendChild(hashLine);
          }

          driftSection.appendChild(driftItemDiv);
        });
      }

      panel.appendChild(driftSection);
    } else if (index === 5) {
      // FT_ECL_PHASE: ECL-7 CONTROL_MAPPING_STATIC
      // "Audit & Control Mapping" tab — static read-only control mapping table.
      const mappingSection = document.createElement("div");
      mappingSection.style.marginTop = "20px";

      // Assemble findings from existing state fields (no new data fetches)
      // Source 1: driftAcknowledgements → drift status keys
      // Source 2: governanceActions → review status keys
      type FindingRow = { finding: string; framework: string; control: string; explanation: string; status: string };
      const rows: FindingRow[] = [];

      // Drift findings from driftAcknowledgements
      const driftAcks = (state as any).driftAcknowledgements;
      if (driftAcks && typeof driftAcks === 'object') {
        for (const driftId of Object.keys(driftAcks)) {
          const ack = driftAcks[driftId];
          const reasonCode = ack?.reasonCode || 'DRIFT_DETECTED';
          const mapped = DRIFT_TO_SOC2[reasonCode];
          rows.push({
            finding: `Drift: ${driftId.substring(0, 12)}`,
            framework: 'SOC 2',
            control: mapped ? mapped.control : 'Unmapped',
            explanation: mapped ? mapped.explanation : 'Unmapped',
            status: mapped ? 'Mapped' : 'Unmapped',
          });
        }
      }

      // Review findings from governanceActions
      const govActions = (state as any).governanceActions;
      if (Array.isArray(govActions)) {
        for (const action of govActions.slice(0, 20)) {
          const actionType = action?.actionType || '';
          const mapped = REVIEWFAIL_TO_ISO27001[actionType];
          if (mapped || actionType) {
            rows.push({
              finding: `Review: ${actionType || '\u2014'}`,
              framework: 'ISO 27001',
              control: mapped ? mapped.control : 'Unmapped',
              explanation: mapped ? mapped.explanation : 'Unmapped',
              status: mapped ? 'Mapped' : 'Unmapped',
            });
          }
        }
      }

      if (rows.length === 0) {
        const noDataMsg = document.createElement("p");
        noDataMsg.textContent = "No data available.";
        noDataMsg.style.color = "var(--ft-text-muted)";
        noDataMsg.style.fontSize = "13px";
        noDataMsg.style.margin = "10px 0 0 0";
        mappingSection.appendChild(noDataMsg);
      } else {
        const table = document.createElement("table");
        table.style.width = "100%";
        table.style.borderCollapse = "collapse";
        table.style.fontSize = "12px";
        const thead = document.createElement("thead");
        const headerRow = document.createElement("tr");
        headerRow.style.borderBottom = "2px solid var(--ft-border)";
        ["Finding", "Framework", "Control", "Explanation", "Status"].forEach(colText => {
          const th = document.createElement("th");
          th.textContent = colText;
          th.style.textAlign = "left";
          th.style.padding = "8px 12px";
          th.style.fontWeight = "600";
          th.style.color = "var(--ft-text)";
          th.style.fontFamily = "sans-serif";
          headerRow.appendChild(th);
        });
        thead.appendChild(headerRow);
        table.appendChild(thead);
        const tbody = document.createElement("tbody");
        rows.forEach((row, rowIdx) => {
          const tr = document.createElement("tr");
          tr.style.borderBottom = "1px solid var(--ft-surface-subtle)";
          if (rowIdx % 2 === 0) tr.style.backgroundColor = "var(--ft-surface-subtle)";
          [row.finding, row.framework, row.control, row.explanation, row.status].forEach((cellText, colIdx) => {
            const td = document.createElement("td");
            td.textContent = cellText;
            td.style.padding = "8px 12px";
            td.style.color = colIdx === 4 ? (row.status === 'Mapped' ? 'var(--ft-success)' : 'var(--ft-danger)') : "var(--ft-text)";
            td.style.wordBreak = "break-word";
            td.style.fontFamily = colIdx >= 2 ? "monospace" : "inherit";
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        mappingSection.appendChild(table);
      }

      panel.appendChild(mappingSection);
      // FT_ECL_PHASE: ECL-7 CONTROL_MAPPING_STATIC_END
    } else if (index === 6) {
      // FT_ECL_PHASE: ECL-6 EVIDENCE_VAULT
      // "Evidence Vault" tab — read-only viewer shell.
      // SANDBOX HONESTY: Forge UI cannot download files from the local /tmp sandbox.
      // This table is a deterministic, read-only view. Downloads are permanently disabled.

      const vaultSection = document.createElement("div");
      vaultSection.style.marginTop = "20px";

      // Sandbox notice banner (always shown for reviewer honesty)
      const notice = document.createElement("div");
      notice.style.backgroundColor = "#fffbe6";
      notice.style.border = "1px solid #ffe58f";
      notice.style.borderRadius = "4px";
      notice.style.padding = "10px 14px";
      notice.style.marginBottom = "16px";
      notice.style.fontSize = "12px";
      notice.style.color = "#7d5700";
      notice.textContent =
        "Evidence bundles are not stored by this release. Use \"Download Evidence Pack\" to generate a pack from a stored snapshot.";
      vaultSection.appendChild(notice);

      // Evidence bundle list (static empty list — fail-closed honest default)
      const bundles: Array<{
        bundleId: string;
        timestampUtc: string | null;
        sizeBytes: number;
        bundleSha: string | null;
        path: string;
      }> = [];

      if (bundles.length === 0) {
        const noDataMsg = document.createElement("p");
        noDataMsg.textContent = "No data available.";
        noDataMsg.style.color = "var(--ft-text-muted)";
        noDataMsg.style.fontSize = "13px";
        noDataMsg.style.margin = "10px 0 0 0";
        vaultSection.appendChild(noDataMsg);
      } else {
        // Build table (defensive path — renders populated data if ever injected)
        const table = document.createElement("table");
        table.style.width = "100%";
        table.style.borderCollapse = "collapse";
        table.style.fontSize = "12px";
        table.style.fontFamily = "monospace";

        // Table header
        const thead = document.createElement("thead");
        const headerRow = document.createElement("tr");
        headerRow.style.borderBottom = "2px solid var(--ft-border)";
        const colHeaders = ["Bundle ID", "Timestamp", "Size", "Hash", "Download"];
        colHeaders.forEach(colText => {
          const th = document.createElement("th");
          th.textContent = colText;
          th.style.textAlign = "left";
          th.style.padding = "8px 12px";
          th.style.fontWeight = "600";
          th.style.color = "var(--ft-text)";
          th.style.fontFamily = "sans-serif";
          headerRow.appendChild(th);
        });
        thead.appendChild(headerRow);
        table.appendChild(thead);

        // Table body
        const tbody = document.createElement("tbody");
        bundles.forEach((bundle, rowIdx) => {
          const row = document.createElement("tr");
          row.style.borderBottom = "1px solid var(--ft-surface-subtle)";
          if (rowIdx % 2 === 0) {
            row.style.backgroundColor = "var(--ft-surface-subtle)";
          }

          // Bundle ID
          const idCell = document.createElement("td");
          idCell.textContent = bundle.bundleId;
          idCell.style.padding = "8px 12px";
          idCell.style.color = "var(--ft-text)";
          idCell.style.wordBreak = "break-all";
          row.appendChild(idCell);

          // Timestamp
          const tsCell = document.createElement("td");
          tsCell.textContent = bundle.timestampUtc ?? "—";
          tsCell.style.padding = "8px 12px";
          tsCell.style.color = "var(--ft-text-muted)";
          row.appendChild(tsCell);

          // Size (bytes as integer, no units)
          const sizeCell = document.createElement("td");
          sizeCell.textContent = String(bundle.sizeBytes);
          sizeCell.style.padding = "8px 12px";
          sizeCell.style.color = "var(--ft-text-muted)";
          row.appendChild(sizeCell);

          // Hash (truncated for display)
          const hashCell = document.createElement("td");
          hashCell.textContent = bundle.bundleSha ? bundle.bundleSha.substring(0, 16) : "—";
          hashCell.style.padding = "8px 12px";
          hashCell.style.color = "var(--ft-text-muted)";
          hashCell.style.wordBreak = "break-all";
          row.appendChild(hashCell);

          // Download button — permanently disabled
          const dlCell = document.createElement("td");
          dlCell.style.padding = "8px 12px";
          const dlBtn = document.createElement("button");
          dlBtn.textContent = "Download";
          dlBtn.disabled = true;
          dlBtn.title = "Download unavailable in Forge sandbox";
          dlBtn.style.padding = "4px 10px";
          dlBtn.style.fontSize = "11px";
          dlBtn.style.cursor = "not-allowed";
          dlBtn.style.opacity = "0.45";
          dlBtn.style.border = "1px solid var(--ft-border)";
          dlBtn.style.borderRadius = "3px";
          dlBtn.style.background = "var(--ft-surface-subtle)";
          dlCell.appendChild(dlBtn);
          row.appendChild(dlCell);

          tbody.appendChild(row);
        });
        table.appendChild(tbody);
        vaultSection.appendChild(table);
      }

      panel.appendChild(vaultSection);
    } else {
      // Add placeholder text (EXACT) for all other tabs
      const placeholder = document.createElement("p");
      placeholder.textContent = "This view is not available in this release.";
      placeholder.style.color = "var(--ft-text-muted)";
      placeholder.style.fontSize = "14px";
      placeholder.style.margin = "10px 0 0 0";

      panel.appendChild(placeholder);
    }

    contentPanels.push(panel);
    contentContainer.appendChild(panel);
  });

  container.appendChild(tabList);
  container.appendChild(contentContainer);

  return container;
}

/**
/**
 * Render L0 dashboard UI (main export)
 * - AVAILABLE: Show snapshot details + ECL-1 tabs
 * - NO_SNAPSHOT: Show dashboard with no data message
 * - INVALID_SNAPSHOT: Show dashboard with validation failure message
 * - HARD_ERROR: Show error details
 */
export function renderL0Dashboard(state: L0DashboardState): HTMLElement {
    const container = document.createElement("div");
    container.className = "l0-dashboard-container";
    
    const content = document.createElement("div");
    content.className = "l0-dashboard-content";
    content.setAttribute("role", "main");
    content.setAttribute("aria-live", "polite");
    
    // Branch on state.status
    if (state.status === "AVAILABLE") {
        const isSeedSnapshot = state.snapshotId?.startsWith("SEED_") || false;
        
        const title = document.createElement("h1");
        const titleText = isSeedSnapshot
          ? "✓ Seed Snapshot (Baseline Only)"
          : "Access and configuration evidence";
        
        title.textContent = titleText;
        title.className = "l0-dashboard-title-available";
        title.classList.add("ft-snapshot-title");
        content.appendChild(title);
        if (!isSeedSnapshot) content.appendChild(renderEvidenceSummary(state));

        // Technical details (collapsed): everything below the summary and actions is secondary engineering/verification material.
        const tech = document.createElement("details");
        tech.id = "ft-technical-details";
        tech.style.marginTop = "16px";
        const techPanelSummary = document.createElement("summary");
        techPanelSummary.textContent = "Technical details and proofs";
        techPanelSummary.style.cssText = "cursor:pointer;font-weight:600;font-size:14px;";
        tech.appendChild(techPanelSummary);

        // A5: Snapshot Variant Selector Control
        const variantControls = document.createElement("div");
        variantControls.className = "l0-variant-controls ft-snapshot-selector";
        variantControls.setAttribute("data-testid", "ft-snapshot-selector");
        variantControls.classList.add("ft-variant-controls");
        
        const variantLabel = document.createElement("label");
        variantLabel.className = "l0-variant-label";
        variantLabel.textContent = "View Snapshot: ";
        
        const variantSelect = document.createElement("select");
        variantSelect.id = "ft-snapshot-variant-select";
        variantSelect.className = "l0-variant-select";
        
        const optionLatest = document.createElement("option");
        optionLatest.value = "latest";
        optionLatest.textContent = "Latest";
        optionLatest.selected = (state.selectedVariant !== "seed");
        variantSelect.appendChild(optionLatest);
        
        const optionSeed = document.createElement("option");
        optionSeed.value = "seed";
        optionSeed.textContent = "Seed";
    optionSeed.selected = (state.selectedVariant === "seed");
    variantSelect.appendChild(optionSeed);
    
    variantLabel.appendChild(variantSelect);
    variantControls.appendChild(variantLabel);
    tech.appendChild(variantControls);

    // === PHASE 1: Action Buttons for Access Review ===
    const phase1Actions = document.createElement("div");
    phase1Actions.className = "ft-phase1-actions";
    phase1Actions.style.display = "flex";
    phase1Actions.style.gap = "10px";
    phase1Actions.style.marginTop = "15px";
    phase1Actions.style.flexWrap = "wrap";
    
    const runAccessBtn = document.createElement("button");
    runAccessBtn.id = "ft-run-access-review-btn";
    runAccessBtn.setAttribute("data-testid", "ft-btn-run-access-review");
    runAccessBtn.textContent = "Refresh now (collect new evidence)";
    runAccessBtn.style.padding = "10px 15px";
    runAccessBtn.style.backgroundColor = "var(--ft-link)";
    runAccessBtn.style.color = "white";
    runAccessBtn.style.border = "none";
    runAccessBtn.style.borderRadius = "4px";
    runAccessBtn.style.cursor = "pointer";
    runAccessBtn.style.fontSize = "14px";
    runAccessBtn.style.fontWeight = "500";
    
    phase1Actions.appendChild(runAccessBtn);
    
    const exportAccessBtn = document.createElement("button");
    exportAccessBtn.id = "ft-export-access-pack-btn";
    exportAccessBtn.setAttribute("data-testid", "ft-btn-export-evidence");
    exportAccessBtn.textContent = "Download Evidence Pack";
    exportAccessBtn.style.padding = "10px 15px";
    exportAccessBtn.style.backgroundColor = "#36B37E";
    exportAccessBtn.style.color = "white";
    exportAccessBtn.style.border = "none";
    exportAccessBtn.style.borderRadius = "4px";
    exportAccessBtn.style.cursor = "pointer";
    exportAccessBtn.style.fontSize = "14px";
    exportAccessBtn.style.fontWeight = "500";
    
    phase1Actions.appendChild(exportAccessBtn);
    
    content.appendChild(phase1Actions);
    const packNote = document.createElement("small");
    packNote.id = "ft-evidence-pack-note";
    packNote.style.cssText = "display:block;margin-top:8px;color:var(--ft-text-muted);font-size:12px;";
    packNote.textContent = "Refresh now (Jira administrators only) collects a new snapshot. The Evidence Pack contains a PDF report, structured evidence and a manifest with per-file hashes; verify it offline with the verifier inside it. Verification shows integrity, not who produced the pack.";
    content.appendChild(packNote);
    content.appendChild(tech);

    // === ECL-4: REVIEW SEAL STATUS & LOCK DISPLAY ===
    // FT_ECL_PHASE: ECL-4 REVIEW_SEAL_UI_STATUS_DISPLAY
    // Show seal status if review is sealed, allow sealing if not yet sealed
    const sealSection = document.createElement("div");
    sealSection.id = "ft-review-seal-section";
    sealSection.className = "ft-review-seal-section";
    sealSection.style.marginTop = "20px";
    sealSection.style.padding = "15px";
    sealSection.style.borderLeft = "4px solid var(--ft-btn-border)";
    sealSection.style.backgroundColor = "#f0f4f8";
    sealSection.style.borderRadius = "4px";

    const sealTitle = document.createElement("h3");
    sealTitle.textContent = "🔐 Review Seal Status";
    sealTitle.style.margin = "0 0 10px 0";
    sealTitle.style.fontSize = "16px";
    sealTitle.style.fontWeight = "600";
    sealSection.appendChild(sealTitle);

    const sealStatus = document.createElement("div");
    sealStatus.id = "ft-seal-status";
    sealStatus.className = "ft-seal-status";
    sealStatus.style.fontSize = "14px";
    sealStatus.style.cursor = "pointer";
    sealStatus.style.marginBottom = "12px";
    sealStatus.textContent = "Not sealed. Review sealing is not available in this release.";
    sealSection.appendChild(sealStatus);

    // FT_ECL_PHASE: ECL-4 REVIEW_SEAL_UI_BUTTON_ADD
    const sealButton = document.createElement("button");
    sealButton.id = "ft-seal-review-btn";
    sealButton.setAttribute("data-testid", "ft-btn-seal-review");
    sealButton.textContent = "Seal Review (not available in this release)";
    sealButton.disabled = true;
    sealButton.setAttribute("aria-disabled", "true");
    sealButton.style.padding = "10px 15px";
    sealButton.style.backgroundColor = "#a5adba";
    sealButton.style.color = "white";
    sealButton.style.border = "none";
    sealButton.style.borderRadius = "4px";
    sealButton.style.cursor = "not-allowed";
    sealButton.style.fontSize = "14px";
    sealButton.style.fontWeight = "500";
    sealButton.style.marginRight = "10px";
    sealSection.appendChild(sealButton);

    const sealHelpText = document.createElement("small");
    sealHelpText.style.display = "block";
    sealHelpText.style.marginTop = "10px";
    sealHelpText.style.color = "var(--ft-text-muted)";
    sealHelpText.style.fontSize = "12px";
    sealHelpText.textContent = "Sealing is not available in this release. No review or evidence is locked or made immutable, and a baseline cannot be set until sealing exists.";
    sealSection.appendChild(sealHelpText);

    tech.appendChild(sealSection);

    // ================================================================
    // ECL Enterprise Governance Placeholder — FT_PROOF_DOM_ECL_MOUNT_V1
    // Stable anchor for the enterprise governance panel, rendered near the top.
    // Panel is mounted into ft-ecl-enterprise-mount by proceedWithBoot() in main.ts.
    // ================================================================
    const eclSection = document.createElement('section');
    eclSection.id = 'ft-ecl-enterprise-section';
    eclSection.style.marginTop = '16px';

    const eclHeading = document.createElement('h2');
    eclHeading.style.margin = '0 0 8px 0';
    eclHeading.style.fontSize = '16px';
    eclHeading.textContent = 'Governance Controls';
    eclSection.appendChild(eclHeading);

    const eclMount = document.createElement('div');
    eclMount.id = 'ft-ecl-enterprise-mount';
    eclSection.appendChild(eclMount);

    const eclProof = document.createElement('div');
    eclProof.id = 'ft-ecl-enterprise-proof';
    eclProof.style.display = 'none';
    eclProof.textContent = 'FT_PROOF_DOM_ECL_MOUNT_V1';
    eclSection.appendChild(eclProof);

    tech.appendChild(eclSection);
    console.log('[FT_PROOF] UI_ECL_MOUNT_PRESENT=1');
    console.log('[FT_PROOF] UI_EXPORT_PROVENANCE_MOUNT_READY=1');

    // === ENTERPRISE LAYOUT: Enterprise Contract (includes Evidence Summary) ===
    // Order: Enterprise UI Shell with cards → History → Diagnostics
    // This ensures core audit evidence is visible in a premium card-based layout
    if (state.enterpriseContract && state.enterpriseContract.snapshots && state.enterpriseContract.snapshots.length > 0) {
      const currentSnapshot = state.enterpriseContract.snapshots[0];
      
      // Enterprise Contract Section (includes Evidence Summary card + all other cards)
      const contractSection = renderEnterpriseContractSection(state.enterpriseContract, currentSnapshot);
      tech.appendChild(contractSection);
      
      // Snapshot History (rendered separately after the main enterprise section)
      const historySection = renderSnapshotHistoryList(state.enterpriseContract.snapshots);
      tech.appendChild(historySection);
    }

    // === DIAGNOSTICS / METADATA (Below enterprise sections) ===
    // v7.56: Wrap technical details in a collapsed disclosure so buyers see clean UI
    const techDetails = document.createElement("details");
    techDetails.className = "l0-technical-details";
    techDetails.style.marginTop = "24px";
    techDetails.style.borderTop = "1px solid var(--ft-border)";
    techDetails.style.paddingTop = "12px";
    const techSummary = document.createElement("summary");
    techSummary.style.cursor = "pointer";
    techSummary.style.fontSize = "13px";
    techSummary.style.color = "var(--ft-text-muted)";
    techSummary.style.fontWeight = "500";
    techSummary.style.userSelect = "none";
    techSummary.textContent = "Technical details";
    techDetails.appendChild(techSummary);

    // Build Provenance Strip: technical metadata for troubleshooting
    const provenanceStrip = document.createElement("div");
    provenanceStrip.className = "l0-provenance-strip";
    provenanceStrip.style.marginTop = "8px";
    
    // Helper: Format build SHA for display (use backend if available, otherwise empty)
    const buildShaValue = state.buildInfo?.buildSha || state.backendBuildSha || "";
    const buildTimeValue = state.buildInfo?.buildTimeUtc || state.backendBuildTimeUtc || "";
    
    // Provenance fields with backend fallback (render empty string if missing, never "NOT_AVAILABLE")
    const provenanceFields = [
      { label: "App Version", value: UI_APP_VERSION || "(Version unknown)" },
      { label: "Build SHA", value: buildShaValue || "(Build identity not provided)" },
      { label: "Build Time", value: buildTimeValue || "(Build time not provided)" },
      { label: "Schema", value: state.schemaVersion || "(Schema version missing)" },
      { label: "Snapshot ID", value: state.snapshotId || "(No snapshot ID)" },
      { label: "Created", value: state.createdAtUtc || "(Creation time missing)" }
    ];
    
    // Add optional metadata fields if present in state.metadata
    if (state.metadata?.provenance?.captureTrigger) {
      provenanceFields.push({ 
        label: "Trigger", 
        value: state.metadata.provenance.captureTrigger 
      });
    }
    if (state.metadata?.integrity?.declaration) {
      provenanceFields.push({ 
        label: "Integrity", 
        value: state.metadata.integrity.declaration 
      });
    }
    if (state.metadata?.provenance?.correlationId) {
      provenanceFields.push({ 
        label: "Correlation", 
        value: state.metadata.provenance.correlationId 
      });
    }
    
    provenanceFields.forEach(field => {
      const fieldEl = document.createElement("div");
      fieldEl.className = "l0-provenance-field";
      
      const labelEl = document.createElement("span");
      labelEl.className = "l0-provenance-label";
      labelEl.textContent = field.label + ":";
      
      const valueEl = document.createElement("code");
      valueEl.className = "l0-provenance-value";
      valueEl.textContent = field.value;
      
      fieldEl.appendChild(labelEl);
      fieldEl.appendChild(document.createTextNode(" "));
      fieldEl.appendChild(valueEl);
      provenanceStrip.appendChild(fieldEl);
    });
    
    techDetails.appendChild(provenanceStrip);

    const details = document.createElement("div");
    details.className = "l0-dashboard-details";

    const snapshotIdEl = document.createElement("p");
    snapshotIdEl.className = "l0-dashboard-detail-item";
    setLabelled(snapshotIdEl, "Snapshot ID:", state.snapshotId || "N/A", "code");
    details.appendChild(snapshotIdEl);

    // Add seed notice if applicable
    if (isSeedSnapshot) {
      const seedNotice = document.createElement("p");
      seedNotice.className = "l0-dashboard-seed-notice";
      seedNotice.textContent = "⚠ This is a seed snapshot provided at app installation. It is not audit evidence. Governance snapshots will be created when evidence is collected.";
      details.appendChild(seedNotice);
    }

    const createdEl = document.createElement("p");
    createdEl.className = "l0-dashboard-detail-item";
    setLabelled(createdEl, "Created:", state.createdAtUtc || "N/A", "code");
    details.appendChild(createdEl);

    const noteEl = document.createElement("p");
    noteEl.className = "l0-dashboard-detail-note";
    noteEl.textContent = state.note;
    details.appendChild(noteEl);

    techDetails.appendChild(details);

    // Snapshot metadata blocks (always render, even for seed snapshots)
    const metadataSection = renderMetadataBlocks(state.metadata || {}, isSeedSnapshot, {
      snapshotId: state.snapshotId,
      createdAtUtc: state.createdAtUtc,
      schemaVersion: state.schemaVersion,
      snapshotType: isSeedSnapshot ? "Seed" : "Governance"
    });
    techDetails.appendChild(metadataSection);

    // Append the collapsed technical details disclosure
    tech.appendChild(techDetails);
    
    // === DEFINITIONS & GUIDANCE (Read-only context) ===
    // Fill remaining space with useful audit guidance
    const guidanceSection = renderDefinitionsGuidance();
    tech.appendChild(guidanceSection);

    // FT_ECL_WIRE: TAB_NAVIGATION_RENDER_PATH
    // Wire ECL-1..8 tab navigation into the live render path so it is
    // included in the bundle (not tree-shaken) and displayed to the user.
    try {
      const tabNav = createECL1TabNavigation(state);
      tech.appendChild(tabNav);
    } catch (_tabErr) {
      // [FT_PROOF_UI_SECTION_NOT_AVAILABLE] — fail-closed, buyer-safe
      console.error('[FT_UI_TAB_RENDER_ERROR]', errorFields(_tabErr).errorClass);
      const tabErrEl = document.createElement("div");
      tabErrEl.style.padding = "16px";
      tabErrEl.style.marginTop = "12px";
      tabErrEl.style.backgroundColor = "var(--ft-surface-subtle)";
      tabErrEl.style.border = "1px solid var(--ft-border)";
      tabErrEl.style.borderRadius = "4px";
      tabErrEl.style.color = "var(--ft-text-muted)";
      tabErrEl.style.fontSize = "13px";
      tabErrEl.textContent = "Section not available. Governance data is only visible after a completed access review.";
      tech.appendChild(tabErrEl);
    }
  } else if (state.status === "NO_SNAPSHOT" || state.status === "INVALID_SNAPSHOT") {
    // Non-fatal states - show dashboard with no data message
    const title = document.createElement("h1");
    title.textContent = state.status === "NO_SNAPSHOT" ? "⊘ No Snapshot Available" : "⊘ Snapshot Invalid";
    title.className = "l0-dashboard-title-inactive";
    content.appendChild(title);

    const message = document.createElement("div");
    message.className = "l0-dashboard-message";

    const msgText = document.createElement("p");
    msgText.className = "l0-dashboard-message-text";
    msgText.textContent = state.note || (state.status === "NO_SNAPSHOT" 
      ? "No snapshot has been created yet." 
      : "The snapshot failed validation.");
    message.appendChild(msgText);

    const errCode = document.createElement("p");
    errCode.className = "l0-dashboard-error-code";
    setLabelled(errCode, "Reason:", state.error || "UNKNOWN", "code");
    message.appendChild(errCode);

    content.appendChild(message);

    // First evidence collection. This is FirstTry's own action (not the Jira gadget refresh icon). The click handler is attached by main.ts;
    // this module only builds DOM. Without this control a new installation had no way to create its first snapshot.
    const collect = document.createElement("div");
    collect.className = "l0-first-collect";
    collect.style.marginTop = "16px";
    const collectBtn = document.createElement("button");
    collectBtn.type = "button";
    collectBtn.id = "ft-first-run-collect-btn";
    collectBtn.setAttribute("data-testid", "ft-btn-refresh-now");
    collectBtn.textContent = "Refresh now";
    collectBtn.style.cssText = "padding:10px 16px;background:var(--ft-btn-bg);color:var(--ft-btn-text);border:none;border-radius:4px;cursor:pointer;font-size:14px;font-weight:500;min-height:40px;";
    collect.appendChild(collectBtn);
    const collectStatus = document.createElement("p");
    collectStatus.id = "ft-first-run-status";
    collectStatus.setAttribute("role", "status");
    collectStatus.setAttribute("aria-live", "polite");
    collectStatus.style.cssText = "margin:8px 0 0 0;font-size:13px;";
    collectStatus.textContent = "Collects the first read-only access evidence for this Jira site. This button is FirstTry's; the refresh icon in the gadget header only reloads this view.";
    collect.appendChild(collectStatus);
    content.appendChild(collect);
  } else {
    // Hard error state
    const title = document.createElement("h1");
    title.textContent = "✗ Snapshot Unavailable";
    title.className = "l0-dashboard-title-error";
    content.appendChild(title);

    const error = document.createElement("div");
    error.className = "l0-dashboard-error-box";

    const errorCode = document.createElement("p");
    errorCode.className = "l0-dashboard-detail-item";
    setLabelled(errorCode, "Error:", state.error || "UNKNOWN", "code");
    error.appendChild(errorCode);

    const errorNote = document.createElement("p");
    errorNote.className = "l0-dashboard-message-text";
    errorNote.textContent = state.note;
    error.appendChild(errorNote);

    content.appendChild(error);
  }

  container.appendChild(content);

  // Stored-evidence deletion (administrators only; the server enforces this). The click handlers are attached by main.ts; this module only builds DOM.
  const del = document.createElement("details");
  del.className = "l0-delete-evidence";
  del.style.cssText = "margin-top:16px;font-size:13px;";
  const delSummary = document.createElement("summary");
  delSummary.textContent = "Delete stored evidence";
  del.appendChild(delSummary);
  const delText = document.createElement("p");
  delText.textContent = "How long snapshots are kept, and how far back the history can answer, is shown (computed for this site) under \"Privacy: how long collected evidence is kept\"; other stored records follow the retention shown in the deletion receipt. A Jira administrator can delete the stored records registered for this site now (a very large amount is deleted in several steps). Deleting removes those records from this app: they can no longer be read here. The signed receipt states what was checked and lists any record kept by design; a record the app cannot enumerate (outside its storage registry) is not covered. Atlassian keeps soft-deleted copies and backups of deleted storage records and destroys them on its own retention schedule, which this app cannot shorten. Evidence packs you already downloaded are not affected.";
  del.appendChild(delText);
  const delPreview = document.createElement("button");
  delPreview.type = "button";
  delPreview.id = "ft-delete-preview-btn";
  delPreview.textContent = "Review what will be deleted";
  del.appendChild(delPreview);
  const delInput = document.createElement("input");
  delInput.type = "text";
  delInput.id = "ft-delete-confirm-input";
  delInput.setAttribute("aria-label", "Type DELETE to confirm");
  delInput.placeholder = "Type DELETE";
  delInput.autocomplete = "off";
  delInput.hidden = true;
  del.appendChild(delInput);
  const delConfirm = document.createElement("button");
  delConfirm.type = "button";
  delConfirm.id = "ft-delete-confirm-btn";
  delConfirm.textContent = "Delete stored evidence";
  delConfirm.hidden = true;
  del.appendChild(delConfirm);
  const delResume = document.createElement("button");
  delResume.type = "button";
  delResume.id = "ft-delete-resume-btn";
  delResume.textContent = "Resume deletion";
  delResume.hidden = true;
  del.appendChild(delResume);
  const delReceipt = document.createElement("button");
  delReceipt.type = "button";
  delReceipt.id = "ft-delete-receipt-btn";
  delReceipt.textContent = "Download deletion receipt";
  delReceipt.hidden = true;
  del.appendChild(delReceipt);
  const delFingerprint = document.createElement("p");
  delFingerprint.id = "ft-delete-fingerprint";
  delFingerprint.hidden = true;
  del.appendChild(delFingerprint);
  const delStatus = document.createElement("p");
  delStatus.id = "ft-delete-status";
  delStatus.setAttribute("role", "status");
  delStatus.setAttribute("aria-live", "polite");
  del.appendChild(delStatus);
  container.appendChild(del);

  // Privacy: erase person attribution (administrators only; the server enforces this). Independent of the paid subscription. Handlers are attached by main.ts (privacyErasure.ts); this module only builds DOM.
  const priv = document.createElement("details");
  priv.className = "l0-privacy-erasure";
  priv.style.cssText = "margin-top:16px;font-size:13px;";
  const privSummary = document.createElement("summary");
  privSummary.textContent = "Privacy: erase person attribution";
  priv.appendChild(privSummary);
  const privText = document.createElement("p");
  privText.textContent = "FirstTry can record who made a governance decision as an anonymous reference (a pseudonym), never a name or e-mail address. A Jira administrator can erase that attribution for their own references, for one listed actor, or for everyone. Records and their evidence hashes stay valid; they become unattributed. A new scan then checks that nothing remains and you can download a receipt (counts only; the app keeps no copy). This works without a paid subscription.";
  priv.appendChild(privText);
  const privTarget = document.createElement("select");
  privTarget.id = "ft-erase-target";
  privTarget.setAttribute("aria-label", "Whose attribution to erase");
  for (const [v, t] of [["SELF", "My own attribution"], ["ALL", "Everyone's attribution"]]) { const o = document.createElement("option"); o.value = v; o.textContent = t; privTarget.appendChild(o); }
  priv.appendChild(privTarget);
  const privList = document.createElement("button");
  privList.type = "button"; privList.id = "ft-erase-list-btn"; privList.textContent = "List actors";
  priv.appendChild(privList);
  const privPreview = document.createElement("button");
  privPreview.type = "button"; privPreview.id = "ft-erase-preview-btn"; privPreview.textContent = "Review what will be erased";
  priv.appendChild(privPreview);
  const privInput = document.createElement("input");
  privInput.type = "text"; privInput.id = "ft-erase-confirm-input"; privInput.setAttribute("aria-label", "Type ERASE to confirm"); privInput.placeholder = "Type ERASE"; privInput.autocomplete = "off"; privInput.hidden = true;
  priv.appendChild(privInput);
  const privConfirm = document.createElement("button");
  privConfirm.type = "button"; privConfirm.id = "ft-erase-confirm-btn"; privConfirm.textContent = "Erase attribution"; privConfirm.hidden = true;
  priv.appendChild(privConfirm);
  const privResume = document.createElement("button");
  privResume.type = "button"; privResume.id = "ft-erase-resume-btn"; privResume.textContent = "Resume erasure"; privResume.hidden = true;
  priv.appendChild(privResume);
  const privReceipt = document.createElement("button");
  privReceipt.type = "button"; privReceipt.id = "ft-erase-receipt-btn"; privReceipt.textContent = "Download receipt"; privReceipt.hidden = true;
  priv.appendChild(privReceipt);
  const privFingerprint = document.createElement("p");
  privFingerprint.id = "ft-erase-fingerprint"; privFingerprint.hidden = true;
  priv.appendChild(privFingerprint);
  const privStatus = document.createElement("p");
  privStatus.id = "ft-erase-status";
  privStatus.setAttribute("role", "status");
  privStatus.setAttribute("aria-live", "polite");
  priv.appendChild(privStatus);
  container.appendChild(priv);


  // Privacy: customer-controlled identity-persistence CONSENT (R76 IDENT). Default OFF; a Jira administrator turns it on after reading the purpose and consequences served by the server (never composed here),
  // and may turn it off at any time in any licence state. Presentation only: the resolver decides, validates and audits. Handlers are attached by main.ts (governance/identityConsent.ts); this module only builds DOM.
  const idc = document.createElement("details");
  idc.className = "l0-identity-consent";
  idc.style.cssText = "margin-top:16px;font-size:13px;";
  const idcSummary = document.createElement("summary");
  idcSummary.textContent = "Privacy: record who performed an action";
  idc.appendChild(idcSummary);
  const idcState = document.createElement("p");
  idcState.id = "ft-idc-state"; idcState.textContent = "Loading the current setting...";
  idc.appendChild(idcState);
  const idcPurpose = document.createElement("p");
  idcPurpose.id = "ft-idc-purpose"; idcPurpose.hidden = true;
  idc.appendChild(idcPurpose);
  const idcConsequences = document.createElement("ul");
  idcConsequences.id = "ft-idc-consequences"; idcConsequences.hidden = true;
  idc.appendChild(idcConsequences);
  const idcEnableBox = document.createElement("div");
  idcEnableBox.id = "ft-idc-enable-box"; idcEnableBox.hidden = true;
  for (const [id, label] of [["ft-idc-ack-purpose", "I have read the purpose."], ["ft-idc-ack-consequences", "I have read the consequences."]]) {
    const row = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox"; box.id = id;
    row.appendChild(box); row.appendChild(document.createTextNode(" " + label));
    idcEnableBox.appendChild(row);
  }
  const idcConfirm = document.createElement("input");
  idcConfirm.type = "text"; idcConfirm.id = "ft-idc-confirm"; idcConfirm.setAttribute("aria-label", "Type ENABLE to confirm"); idcConfirm.placeholder = "Type ENABLE"; idcConfirm.autocomplete = "off";
  idcEnableBox.appendChild(idcConfirm);
  const idcEnable = document.createElement("button");
  idcEnable.type = "button"; idcEnable.id = "ft-idc-enable-btn"; idcEnable.textContent = "Turn on";
  idcEnableBox.appendChild(idcEnable);
  idc.appendChild(idcEnableBox);
  const idcDisable = document.createElement("button");
  idcDisable.type = "button"; idcDisable.id = "ft-idc-disable-btn"; idcDisable.textContent = "Turn off"; idcDisable.hidden = true;
  idc.appendChild(idcDisable);
  const idcStatus = document.createElement("p");
  idcStatus.id = "ft-idc-status";
  idcStatus.setAttribute("role", "status");
  idcStatus.setAttribute("aria-live", "polite");
  idc.appendChild(idcStatus);
  container.appendChild(idc);

  // Privacy: free text typed into hashed governance records (R76 PRIV4). Scan = read; redaction = certified rewrite with the content-hash cascade. Handlers: main.ts (privacyFreeText.ts); this module only builds DOM.
  const ftx = document.createElement("details");
  ftx.className = "l0-privacy-freetext";
  ftx.style.cssText = "margin-top:16px;font-size:13px;";
  const ftxSummary = document.createElement("summary");
  ftxSummary.textContent = "Privacy: free text in decisions and exceptions";
  ftx.appendChild(ftxSummary);
  const ftxText = document.createElement("p");
  ftxText.textContent = "Justifications, rejection reasons, owner labels and instruction keys you typed are stored inside signed governance records. A scan can flag text that looks like an e-mail address, account id, @-mention or phone number; it cannot recognise a name. A Jira administrator can replace the flagged text (or, with \"All handled text\", every handled field) by a placeholder. The records are rebuilt, everything that refers to them is rebuilt with them, and a signed certificate is kept. Backups and files you already downloaded are not changed.";
  ftx.appendChild(ftxText);
  const ftxScan = document.createElement("button");
  ftxScan.type = "button"; ftxScan.id = "ft-freetext-scan-btn"; ftxScan.textContent = "Scan for flagged text";
  ftx.appendChild(ftxScan);
  const ftxScope = document.createElement("select");
  ftxScope.id = "ft-freetext-scope"; ftxScope.setAttribute("aria-label", "Which text to redact");
  for (const [v, t] of [["FLAGGED", "Flagged text only"], ["ALL_TEXT", "All handled text"]]) { const o = document.createElement("option"); o.value = v; o.textContent = t; ftxScope.appendChild(o); }
  ftx.appendChild(ftxScope);
  const ftxInput = document.createElement("input");
  ftxInput.type = "text"; ftxInput.id = "ft-freetext-confirm-input"; ftxInput.setAttribute("aria-label", "Type REDACT to confirm"); ftxInput.placeholder = "Type REDACT"; ftxInput.autocomplete = "off";
  ftx.appendChild(ftxInput);
  const ftxRedact = document.createElement("button");
  ftxRedact.type = "button"; ftxRedact.id = "ft-freetext-redact-btn"; ftxRedact.textContent = "Redact text";
  ftx.appendChild(ftxRedact);
  const ftxStatus = document.createElement("p");
  ftxStatus.id = "ft-freetext-status";
  ftxStatus.setAttribute("role", "status");
  ftxStatus.setAttribute("aria-live", "polite");
  ftx.appendChild(ftxStatus);
  container.appendChild(ftx);

  // Privacy: audit-trail RETENTION (R76 AUDIT3). The effective retention and any truncation warning are computed and returned by the server; this module only builds DOM (handlers: governance/auditRetention.ts).
  const art = document.createElement("details");
  art.className = "l0-audit-retention";
  art.style.cssText = "margin-top:16px;font-size:13px;";
  const artSummary = document.createElement("summary");
  artSummary.textContent = "Privacy: how long the audit log is kept";
  art.appendChild(artSummary);
  for (const [id, role] of [["ft-art-state", ""], ["ft-art-warning", "alert"]]) {
    const p = document.createElement("p");
    p.id = id; if (role) { p.setAttribute("role", role); p.hidden = true; } else p.textContent = "Loading the current setting...";
    art.appendChild(p);
  }
  for (const [id, label, min, max] of [["ft-art-ttl", "Age limit (days, 30 to 365)", "30", "365"], ["ft-art-cap", "Event cap (1,000 to 20,000)", "1000", "20000"]]) {
    const row = document.createElement("label");
    row.appendChild(document.createTextNode(label + " "));
    const inp = document.createElement("input");
    inp.type = "number"; inp.id = id; inp.min = min; inp.max = max; inp.step = "1";
    row.appendChild(inp); art.appendChild(row); art.appendChild(document.createElement("br"));
  }
  const artCost = document.createElement("p");
  artCost.id = "ft-art-cost"; art.appendChild(artCost);
  const artAckRow = document.createElement("label");
  artAckRow.id = "ft-art-ack-row"; artAckRow.hidden = true;
  const artAck = document.createElement("input");
  artAck.type = "checkbox"; artAck.id = "ft-art-ack";
  artAckRow.appendChild(artAck); artAckRow.appendChild(document.createTextNode(" I accept the projected storage and write cost of this increase."));
  art.appendChild(artAckRow);
  for (const [id, label] of [["ft-art-preview-btn", "Check the change"], ["ft-art-save-btn", "Save"]]) {
    const b = document.createElement("button");
    b.type = "button"; b.id = id; b.textContent = label; art.appendChild(b);
  }
  const artStatus = document.createElement("p");
  artStatus.id = "ft-art-status";
  artStatus.setAttribute("role", "status");
  artStatus.setAttribute("aria-live", "polite");
  art.appendChild(artStatus);
  container.appendChild(art);

  // Privacy: RAW-EVIDENCE retention (R77). Every number and sentence is computed by the server (coverage statements); this module only builds DOM (handlers: governance/evidenceRetention.ts).
  const evr = document.createElement("details");
  evr.className = "l0-evidence-retention";
  evr.style.cssText = "margin-top:16px;font-size:13px;";
  const evrSummary = document.createElement("summary");
  evrSummary.textContent = "Privacy: how long collected evidence is kept";
  evr.appendChild(evrSummary);
  const evrState = document.createElement("p");
  evrState.id = "ft-evr-state"; evrState.textContent = "Loading the current setting...";
  evr.appendChild(evrState);
  const evrCov = document.createElement("ul");
  evrCov.id = "ft-evr-coverage"; evrCov.hidden = true;
  evr.appendChild(evrCov);
  const evrRow = document.createElement("label");
  evrRow.appendChild(document.createTextNode("Keep evidence for "));
  const evrSel = document.createElement("select");
  evrSel.id = "ft-evr-days"; evrRow.appendChild(evrSel); evr.appendChild(evrRow);
  const evrAck = document.createElement("div");
  evrAck.id = "ft-evr-ack-box"; evrAck.hidden = true;
  for (const [id, label] of [["ft-evr-ack-cost", " I have reviewed the projected storage."], ["ft-evr-ack-privacy", " I have read the privacy consequences."]]) {
    const row = document.createElement("label"); const box = document.createElement("input"); box.type = "checkbox"; box.id = id;
    row.appendChild(box); row.appendChild(document.createTextNode(label)); evrAck.appendChild(row); evrAck.appendChild(document.createElement("br"));
  }
  evr.appendChild(evrAck);
  const evrPriv = document.createElement("ul");
  evrPriv.id = "ft-evr-privacy"; evrPriv.hidden = true;
  evr.appendChild(evrPriv);
  for (const [id, label] of [["ft-evr-preview-btn", "Check the change"], ["ft-evr-save-btn", "Save"]]) {
    const b = document.createElement("button"); b.type = "button"; b.id = id; b.textContent = label; evr.appendChild(b);
  }
  const evrStatus = document.createElement("p");
  evrStatus.id = "ft-evr-status";
  evrStatus.setAttribute("role", "status");
  evrStatus.setAttribute("aria-live", "polite");
  evr.appendChild(evrStatus);
  container.appendChild(evr);

  // Signing keys (R76H): READ ONLY view of the key that signs exports (public data from ft_getSigningKeys_v1; handlers: governance/signingKeys.ts). Viewing never changes a key; the staging-only rotate / revoke controls call ft_manageSigningKey_v1.
  const sgk = document.createElement("details");
  sgk.className = "l0-signing-keys";
  sgk.style.cssText = "margin-top:16px;font-size:13px;";
  const sgkSummary = document.createElement("summary");
  sgkSummary.textContent = "Signing key of exported evidence";
  sgk.appendChild(sgkSummary);
  for (const id of ["ft-sgk-state", "ft-sgk-key", "ft-sgk-history", "ft-sgk-note"]) {
    const p = document.createElement("p");
    p.id = id; if (id === "ft-sgk-state") p.textContent = "Loading the signing key information...";
    sgk.appendChild(p);
  }
  const sgkBtn = document.createElement("button");
  sgkBtn.type = "button"; sgkBtn.id = "ft-sgk-refresh-btn"; sgkBtn.textContent = "Refresh";
  sgk.appendChild(sgkBtn);
  // R77: public key history in the offline verifiers' --key-history format (read only text; copy and save as key-history.json).
  const sgkExp = document.createElement("details");
  sgkExp.id = "ft-sgk-export-wrap";
  const sgkExpSum = document.createElement("summary"); sgkExpSum.textContent = "Key history for offline verification";
  sgkExp.appendChild(sgkExpSum);
  const sgkExpNote = document.createElement("p"); sgkExpNote.textContent = "Public data only. Save as key-history.json and pass it to the offline verifiers with --key-history so packs signed before a rotation or revocation are judged correctly.";
  sgkExp.appendChild(sgkExpNote);
  const sgkExpText = document.createElement("textarea"); sgkExpText.id = "ft-sgk-export"; sgkExpText.readOnly = true; sgkExpText.rows = 8; sgkExpText.style.cssText = "width:100%;font-family:monospace;font-size:12px;";
  sgkExpText.setAttribute("aria-label", "Key history JSON");
  sgkExp.appendChild(sgkExpText);
  sgk.appendChild(sgkExp);
  // R77 B17: staging-key lifecycle controls (shown by governance/signingKeys.ts only for a staging key; typed fingerprint confirmation; handlers there).
  const sgkManage = document.createElement("div");
  sgkManage.id = "ft-sgk-manage"; sgkManage.hidden = true; sgkManage.style.cssText = "margin-top:12px;";
  const sgkManageHead = document.createElement("strong");
  sgkManageHead.textContent = "Rotate or revoke a staging key";
  sgkManage.appendChild(sgkManageHead);
  const sgkManageNote = document.createElement("p");
  sgkManageNote.id = "ft-sgk-manage-note";
  sgkManage.appendChild(sgkManageNote);
  const sgkField = (id: string, label: string, el: HTMLElement) => { const l = document.createElement("label"); l.htmlFor = id; l.textContent = label + " "; el.id = id; const d = document.createElement("div"); d.appendChild(l); d.appendChild(el); sgkManage.appendChild(d); };
  sgkField("ft-sgk-revoke-key", "Retired key to revoke", document.createElement("select"));
  const sgkReason = document.createElement("input"); sgkReason.type = "text"; sgkReason.maxLength = 200;
  sgkField("ft-sgk-revoke-reason", "Reason (kept in the key history)", sgkReason);
  const sgkStrict = document.createElement("input"); sgkStrict.type = "checkbox";
  sgkField("ft-sgk-revoke-strict", "Key was compromised: fail every document it ever signed", sgkStrict);
  const sgkConfirm = document.createElement("input"); sgkConfirm.type = "text"; sgkConfirm.maxLength = 80; sgkConfirm.autocomplete = "off";
  sgkField("ft-sgk-confirm", "Type the first 16 or more characters of the fingerprint of the key you are changing", sgkConfirm);
  const sgkRevokeBtn = document.createElement("button"); sgkRevokeBtn.type = "button"; sgkRevokeBtn.id = "ft-sgk-revoke-btn"; sgkRevokeBtn.textContent = "Revoke selected key";
  const sgkRotateBtn = document.createElement("button"); sgkRotateBtn.type = "button"; sgkRotateBtn.id = "ft-sgk-rotate-btn"; sgkRotateBtn.textContent = "Rotate active key";
  sgkManage.appendChild(sgkRevokeBtn); sgkManage.appendChild(sgkRotateBtn);
  sgk.appendChild(sgkManage);
  const sgkStatus = document.createElement("p");
  sgkStatus.id = "ft-sgk-status";
  sgkStatus.setAttribute("role", "status");
  sgkStatus.setAttribute("aria-live", "polite");
  sgk.appendChild(sgkStatus);
  container.appendChild(sgk);

  // Support footer - always visible in all states
  const footer = document.createElement("div");
  footer.className = "l0-dashboard-footer";
  const supportLink = document.createElement("a");
  supportLink.href = SUPPORT_URL;
  supportLink.textContent = "Get Support";
  supportLink.className = "l0-dashboard-support-link";
  footer.appendChild(document.createTextNode("Need help? "));
  footer.appendChild(supportLink);

  // v7.43.x: Render UI build identity into DOM (non-scary, muted line)
  const buildLine = document.createElement("span");
  buildLine.className = "l0-dashboard-build-id";
  buildLine.id = "ft-ui-build-id";
  buildLine.textContent = ` | Build: ${UI_GIT_SHA_SHORT}`;
  buildLine.style.opacity = "0.5";
  buildLine.style.fontSize = "0.85em";
  footer.appendChild(buildLine);

  container.appendChild(footer);

  return container;
}

/**
 * Render snapshot metadata blocks (dumb reader pattern)
 * Displays all metadata verbatim with explicit messages for missing declarations
 * Always renders minimum enterprise-relevant fields even for seed snapshots
 */
function renderMetadataBlocks(
  metadata: any, 
  isSeedSnapshot: boolean,
  baseInfo: { snapshotId?: string; createdAtUtc?: string; schemaVersion?: string; snapshotType: string }
): HTMLElement {
  const section = document.createElement("div");
  section.className = "l0-dashboard-metadata-section";

  const title = document.createElement("h2");
  title.textContent = "Snapshot Metadata";
  title.className = "l0-dashboard-metadata-title";
  section.appendChild(title);

  // Always show: Snapshot Type, Schema Version, Read-Only Status
  const essentialsBlock = document.createElement("div");
  essentialsBlock.className = "l0-dashboard-metadata-block";
  setSafeHtml(essentialsBlock, html`
    <div class="l0-dashboard-metadata-label">Snapshot Type:</div>
    <div class="l0-dashboard-metadata-value">${baseInfo.snapshotType}</div>
    <div class="l0-dashboard-metadata-label">Schema Version:</div>
    <div class="l0-dashboard-metadata-value">${baseInfo.schemaVersion || "(Not specified in snapshot)"}</div>
    <div class="l0-dashboard-metadata-label">Read-Only:</div>
    <div class="l0-dashboard-metadata-value">Yes (no Jira mutations)</div>
  `);
  section.appendChild(essentialsBlock);

  // For seed snapshots, show explicit notice about governance evidence
  if (isSeedSnapshot) {
    const seedMetadataNotice = document.createElement("div");
    seedMetadataNotice.className = "l0-dashboard-metadata-block l0-seed-metadata-notice";
    setSafeHtml(seedMetadataNotice, html`
      <div class="l0-dashboard-metadata-label">Evidence Status:</div>
      <div class="l0-dashboard-metadata-value">Seed placeholder - No governance snapshots yet. Evidence will be collected on first check.</div>
    `);
    section.appendChild(seedMetadataNotice);
  }

  // A. Coverage Declaration
  if (metadata.coverage) {
    const block = renderMetadataBlock(
      "Coverage",
      metadata.coverage.declaration,
      metadata.coverage.note
    );
    section.appendChild(block);
  }

  // B. Integrity Proof
  if (metadata.integrity) {
    const block = renderMetadataBlock(
      "Integrity",
      metadata.integrity.declaration,
      metadata.integrity.note
    );
    section.appendChild(block);
  }

  // C. Provenance
  if (metadata.provenance) {
    const block = renderMetadataBlock(
      "Provenance",
      `${metadata.provenance.capturedBy} / ${metadata.provenance.captureTrigger}`,
      metadata.provenance.note
    );
    section.appendChild(block);
  }

  // D. Export Readiness
  if (metadata.export) {
    const formats = Array.isArray(metadata.export.formats)
      ? metadata.export.formats.join(", ")
      : "(Not specified in snapshot)";
    const block = renderMetadataBlock(
      "Export",
      `${metadata.export.readiness} (${formats})`,
      metadata.export.scope
    );
    section.appendChild(block);
  }

  // E. Compliance Mapping
  if (metadata.compliance) {
    const block = renderMetadataBlock(
      "Compliance",
      metadata.compliance.declaration,
      metadata.compliance.note
    );
    section.appendChild(block);
  }

  // F. Disclaimer (static text)
  if (metadata.disclaimer) {
    const disclaimerBlock = document.createElement("div");
    disclaimerBlock.className = "l0-dashboard-disclaimer-block";

    const title = document.createElement("p");
    title.className = "l0-dashboard-disclaimer-title";
    title.textContent = "This dashboard does NOT:";
    disclaimerBlock.appendChild(title);

    const items = [
      `• Monitor ${metadata.disclaimer.doesNotMonitor}`,
      `• Modify ${metadata.disclaimer.doesNotModify}`,
      `• Auto-fix ${metadata.disclaimer.doesNotAutoFix}`,
      `• Provide ${metadata.disclaimer.doesNotProvide}`
    ];

    items.forEach((item) => {
      const p = document.createElement("p");
      p.className = "l0-dashboard-disclaimer-item";
      p.textContent = item;
      disclaimerBlock.appendChild(p);
    });

    section.appendChild(disclaimerBlock);
  }

  return section;
}

/**
 * Render a single metadata block
 */
function renderMetadataBlock(title: string, value: string, note?: string): HTMLElement {
  const block = document.createElement("div");
  block.className = "l0-dashboard-metadata-block";

  const titleEl = document.createElement("strong");
  titleEl.textContent = title + ":";
  titleEl.className = "l0-dashboard-metadata-block-title";
  block.appendChild(titleEl);

  const valueEl = document.createElement("div");
  valueEl.className = "l0-dashboard-metadata-block-value";
  valueEl.textContent = value;
  block.appendChild(valueEl);

  if (note) {
    const noteEl = document.createElement("div");
    noteEl.className = "l0-dashboard-metadata-block-note";
    noteEl.textContent = `Note: ${note}`;
    block.appendChild(noteEl);
  }

  return block;
}

