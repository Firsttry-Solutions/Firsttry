// FT_ECL_PHASE: ECL-8 EXEC_METRICS
/**
 * Executive Governance Score Aggregator
 *
 * Computes deterministic governance metrics from existing dashboard state fields.
 * No network calls. No mock data. Fail-closed: throws if required data unavailable.
 *
 * Data sources (all from L0DashboardState passed in):
 *   - state.status / state.createdAtUtc          → snapshot freshness
 *   - state.driftAcknowledgements                → open drift count
 *   - state.governanceActions                    → review completion, last export
 *   - state.metadata                             → control coverage declaration
 *   - state.enterpriseContract.snapshots         → snapshot integrity hash (proof presence)
 *
 * MARKER: FT_ECL_PHASE: ECL-8 EXEC_METRICS
 */

// ============================================================================
// WEIGHTS (deterministic, fixed in code — no config dependency)
// ============================================================================

const WEIGHT_SNAPSHOT_FRESH    = 25; // snapshot is AVAILABLE and <7 days old
const WEIGHT_DRIFT_CLEAR       = 25; // no unacknowledged open drifts
const WEIGHT_REVIEWS_CLOSED    = 25; // ≥1 CLOSE_REVIEW governance action in log
const WEIGHT_PROOF_PRESENT     = 25; // ≥1 snapshot with integrity hash present

// Max age for "fresh" snapshot: 7 days in milliseconds
const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

// ============================================================================
// TYPES
// ============================================================================

export interface RiskEvent {
  readonly id: string;           // deterministic stable key
  readonly category: string;     // e.g. 'UNACKED_DRIFT', 'NO_REVIEW', 'STALE_SNAPSHOT'
  readonly description: string;
  readonly timestampUtc: string | null;
}

/**
 * Score semantics. governanceScore = points EARNED by components that were evaluated and passed (out of 100). A component that could not
 * be evaluated earns nothing and is reported NOT_EVALUATED (not PASS, and not a failure). evaluatedPoints says how many of the 100 points
 * were assessable at all; assessmentComplete is false whenever any component is NOT_EVALUATED.
 */
export type ComponentState = 'PASS' | 'FAIL' | 'NOT_EVALUATED';

export interface ExecutiveMetrics {
  readonly governanceScore: number;               // points earned, 0–100, integer
  readonly evaluatedPoints: number;               // points that were assessable (sum of weights of evaluated components)
  readonly assessmentComplete: boolean;           // true only when every component was evaluated
  readonly componentStates: Readonly<{
    snapshotFresh: ComponentState;
    driftClear: ComponentState;
    reviewsClosed: ComponentState;
    proofPresent: ComponentState;
  }>;
  readonly componentNotes: Readonly<Record<'snapshotFresh' | 'driftClear' | 'reviewsClosed' | 'proofPresent', string>>;
  readonly scoreComponents: Readonly<{            // true only for PASS
    snapshotFresh: boolean;
    driftClear: boolean;
    reviewsClosed: boolean;
    proofPresent: boolean;
  }>;
  readonly topRiskEvents: readonly RiskEvent[];   // up to 5, deterministic order
  readonly auditReady: boolean;                   // yes only if all 4 components pass
  readonly lastExportHash: string | null;         // hash of the last recorded export event only (null when no export has been recorded)
  readonly snapshotIntegrityHash: string | null; // integrity hash of the latest snapshot (not an export hash)
  readonly snapshotAgeMs: number | null;          // age of snapshot at compute time
  readonly computedAtUtc: string;                 // ISO timestamp of computation
}

// ============================================================================
// MAIN FUNCTION
// ============================================================================

/**
 * Compute executive metrics from existing dashboard state.
 *
 * @param state - L0DashboardState (passed as `any` to avoid circular UI import)
 * @throws Error if required state fields are entirely missing (fail-closed)
 */
export function computeExecutiveMetrics(state: any): ExecutiveMetrics {
  // ── GUARD: state must be a non-null object ───────────────────────────────
  if (!state || typeof state !== 'object') {
    throw new Error('ECL8_FAIL_CLOSED: state is null or non-object');
  }

  // ── 1. SNAPSHOT FRESHNESS ────────────────────────────────────────────────
  const snapshotStatus: string = state.status ?? 'UNKNOWN';
  const createdAtUtc: string | null = state.createdAtUtc ?? null;

  let snapshotFresh = false;
  let snapshotAgeMs: number | null = null;

  if (snapshotStatus === 'AVAILABLE' && createdAtUtc) {
    const snapshotTs = new Date(createdAtUtc).getTime();
    if (isNaN(snapshotTs)) {
      throw new Error(`ECL8_FAIL_CLOSED: createdAtUtc is not a valid ISO date: ${createdAtUtc}`);
    }
    snapshotAgeMs = Date.now() - snapshotTs;
    snapshotFresh = snapshotAgeMs >= 0 && snapshotAgeMs <= SNAPSHOT_MAX_AGE_MS;
  }

  // ── 2. DRIFT CLEAR ───────────────────────────────────────────────────────
  // driftAcknowledgements: Record<string, DriftAckRecord | null>
  // null value = drift exists but NOT acknowledged = open
  const driftAcks: Record<string, any> | null | undefined = state.driftAcknowledgements;
  // Drift is only 'clear' when drift was actually evaluated against a baseline (state.driftEvaluated === true). Absence of drift records
  // while no evaluation has happened is NOT_EVALUATED, never a pass.
  let openDriftIds: string[] = [];
  if (driftAcks && typeof driftAcks === 'object') {
    openDriftIds = Object.entries(driftAcks)
      .filter(([, rec]) => rec === null || rec === undefined)
      .map(([id]) => id)
      .sort(); // deterministic ordering
  }
  const driftEvaluated = state.driftEvaluated === true || openDriftIds.length > 0;
  const driftState: ComponentState = !driftEvaluated ? 'NOT_EVALUATED' : openDriftIds.length === 0 ? 'PASS' : 'FAIL';
  const driftClear = driftState === 'PASS';

  // ── 3. REVIEWS CLOSED ───────────────────────────────────────────────────
  // governanceActions: GovernanceActionRecord[] – last 20 most recent actions
  // "reviews closed" = at least one CLOSE_REVIEW action exists in the log
  const governanceActions: any[] = Array.isArray(state.governanceActions)
    ? state.governanceActions
    : [];

  const closeReviewActions = governanceActions.filter(
    (a) => a && a.actionType === 'close_review'
  );
  const reviewsClosed = closeReviewActions.length > 0;
  const reviewsState: ComponentState = reviewsClosed ? 'PASS' : 'FAIL';

  // Last export hash: from the most recent generate_export action or snapshot integrity
  let lastExportHash: string | null = null;
  const exportActions = governanceActions.filter(
    (a) => a && a.actionType === 'generate_export'
  );
  if (exportActions.length > 0) {
    // Actions are sorted desc by timestamp; first = most recent
    const latestExport = exportActions[0];
    // Use recordSha256 as a deterministic hash of that export event
    lastExportHash = latestExport.recordSha256
      ? `${latestExport.recordSha256.substring(0, 16)} (export event)`
      : null;
  }

  // ── 4. PROOF (VERIFIED INTEGRITY) ────────────────────────────────────────
  // A hash being present is not assurance. Credit requires chain verification (state.chainVerified === true). Hash present with a failed
  // verification is a FAIL; hash present with no verification result is NOT_EVALUATED; no hash at all is a FAIL.
  const snapshots: any[] = state.enterpriseContract?.snapshots ?? [];
  let hashPresent = false;
  let firstIntegrityHash: string | null = null;

  for (const snap of snapshots) {
    const hashVal = snap?.integrity?.value;
    if (typeof hashVal === 'string' && hashVal.length > 0) {
      hashPresent = true;
      firstIntegrityHash = hashVal;
      break; // deterministic: use first found
    }
  }
  const chainVerified: boolean | null = state.chainVerified === true ? true : state.chainVerified === false ? false : null;
  const proofState: ComponentState = !hashPresent ? 'FAIL' : chainVerified === true ? 'PASS' : chainVerified === false ? 'FAIL' : 'NOT_EVALUATED';
  const proofPresent = proofState === 'PASS';

  // Fall back to export hash if no snapshot integrity
  // lastExportHash is ONLY the hash of a recorded export event. A snapshot integrity hash is a different thing and is exposed separately.
  const snapshotIntegrityHash: string | null = firstIntegrityHash;

  // ── GOVERNANCE SCORE ─────────────────────────────────────────────────────
  const freshState: ComponentState = snapshotFresh ? 'PASS' : 'FAIL';
  const states = { snapshotFresh: freshState, driftClear: driftState, reviewsClosed: reviewsState, proofPresent: proofState } as const;
  const weights = { snapshotFresh: WEIGHT_SNAPSHOT_FRESH, driftClear: WEIGHT_DRIFT_CLEAR, reviewsClosed: WEIGHT_REVIEWS_CLOSED, proofPresent: WEIGHT_PROOF_PRESENT } as const;
  let score = 0;
  let evaluatedPoints = 0;
  for (const k of Object.keys(states) as Array<keyof typeof states>) {
    if (states[k] !== 'NOT_EVALUATED') evaluatedPoints += weights[k];
    if (states[k] === 'PASS') score += weights[k];
  }
  const assessmentComplete = evaluatedPoints === 100;
  const componentNotes = {
    snapshotFresh: snapshotFresh ? 'Evidence collected within 7 days' : 'No current evidence (missing or older than 7 days)',
    driftClear: driftState === 'NOT_EVALUATED' ? 'Not evaluated: no baseline comparison has been performed' : driftState === 'PASS' ? 'Drift evaluated; none unacknowledged' : 'Unacknowledged drift present',
    reviewsClosed: reviewsClosed ? 'A review cycle was completed' : 'No completed review cycle recorded',
    proofPresent: proofState === 'PASS' ? 'Integrity chain verified' : proofState === 'NOT_EVALUATED' ? 'Not evaluated: a hash exists but chain verification has not been performed' : hashPresent ? 'Chain verification failed' : 'No integrity hash recorded',
  } as const;

  // ── AUDIT READINESS ──────────────────────────────────────────────────────
  const auditReady = assessmentComplete && snapshotFresh && driftClear && reviewsClosed && proofPresent;

  // ── TOP 5 RISK EVENTS (deterministic sort) ───────────────────────────────
  const riskEvents: RiskEvent[] = [];

  if (!snapshotFresh) {
    riskEvents.push({
      id: 'STALE_SNAPSHOT',
      category: 'STALE_SNAPSHOT',
      description: snapshotStatus !== 'AVAILABLE'
        ? `Snapshot unavailable (status: ${snapshotStatus})`
        : `Snapshot older than 7 days (age: ${snapshotAgeMs !== null ? Math.round(snapshotAgeMs / 86400000) + 'd' : 'unknown'})`,
      timestampUtc: createdAtUtc,
    });
  }

  for (const driftId of openDriftIds.slice(0, 3)) {
    riskEvents.push({
      id: `UNACKED_DRIFT:${driftId}`,
      category: 'UNACKED_DRIFT',
      description: `Drift not acknowledged: ${driftId.substring(0, 20)}`,
      timestampUtc: null,
    });
  }

  if (!reviewsClosed) {
    riskEvents.push({
      id: 'NO_CLOSED_REVIEW',
      category: 'NO_REVIEW',
      description: 'No completed review cycle found in recent governance log',
      timestampUtc: null,
    });
  }

  if (driftState === 'NOT_EVALUATED') {
    riskEvents.push({ id: 'DRIFT_NOT_EVALUATED', category: 'NOT_EVALUATED', description: 'Drift has not been evaluated (no baseline comparison)', timestampUtc: null });
  }

  if (!proofPresent) {
    riskEvents.push({
      id: 'NO_PROOF',
      category: 'NO_PROOF',
      description: proofState === 'NOT_EVALUATED' ? 'Integrity chain has not been verified' : 'Integrity proof absent or failed verification',
      timestampUtc: null,
    });
  }

  // Deterministic: sort risk events by id ascending, then cap at 5
  const topRiskEvents: readonly RiskEvent[] = riskEvents
    .sort((a, b) => a.id.localeCompare(b.id))
    .slice(0, 5);

  return {
    governanceScore:    score,
    evaluatedPoints,
    assessmentComplete,
    componentStates:    Object.freeze({ ...states }),
    componentNotes:     Object.freeze({ ...componentNotes }),
    scoreComponents:    Object.freeze({ snapshotFresh, driftClear, reviewsClosed, proofPresent }),
    topRiskEvents:      Object.freeze(topRiskEvents),
    auditReady,
    lastExportHash,
    snapshotIntegrityHash,
    snapshotAgeMs,
    computedAtUtc:      new Date().toISOString(),
  };
}

// FT_ECL_PHASE: ECL-8 EXEC_METRICS_END
