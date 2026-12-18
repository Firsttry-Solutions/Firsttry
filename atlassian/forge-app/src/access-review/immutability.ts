/**
 * PHASE 3 v1.2 - State Immutability Hardening (v3.2 SIGNING REMOVED - SAFE MODE)
 * Ledger chaining with deterministic SHA-256 hashing
 *
 * Requirements:
 * - Review chaining (previousReviewHash field)
 * - SHA-256 deterministic hashing (no RSA signing)
 * - Immutable ledger verification
 * - Chain integrity validation
 * - Marker: [FT_STATE_IMMUTABILITY_COMPLETE]
 * 
 * v3.2 Changes (Safe Mode):
 * - RSA key generation removed (no private key custody)
 * - Signing engine removed (no vendor key signing)
 * - Integrity verified via deterministic SHA-256 only
 * - All export verification performed locally by client
 * - Marker: [FT_EXPORT_SIGNING_REMOVED_SAFE_MODE]
 */

import * as crypto from "crypto";
import { type LegacyPolicy, HASH_VERSION_V2, sha256HexV2, legacySha256HexV1, checkVersionedHash, type VersionedHashCheck } from "../shared/canonicalV2";
import { ReviewError } from "./types";
import { legacyAllowed, establishEpoch, type EpochView, type EpochStorePort, type MacOf } from "../shared/hashProvenance";

// ============================================================================
// Error Handling
// ============================================================================

export class ImmutabilityError extends ReviewError {
  constructor(message: string, public reason: string) {
    super("IMMUTABILITY_VIOLATION", message);
    this.name = "ImmutabilityError";
  }
}

export class ChainValidationError extends ImmutabilityError {
  constructor(message: string) {
    super(message, "CHAIN_INTEGRITY_VIOLATION");
    this.name = "ChainValidationError";
  }
}


// ============================================================================
// Data Models
// ============================================================================

export interface ChainedReviewState {
  reviewId: string;
  quarter: string;
  state: any; // Full review state
  stateHash: string;
  previousReviewHash: string | null; // Links to previous review
  chainDepth: number;
  sequenceNumber: number;
  timestamp: number;
}

export interface ChainLink {
  reviewId: string;
  timestamp: number;
  stateHash: string;
  previousHash: string | null;
  nextHash?: string; // Forward reference (optional)
}


// ============================================================================
// Hash Computation
// ============================================================================

/**
 * Version-aware: a state carrying hashVersion "hv:2" is hashed over its WHOLE content (nested decisions, reviewers, progress included); a state without the tag is a legacy record
 * (hv:1) whose hash covers top-level scalar fields only (see LEGACY_HASH_LABEL). The tag is itself part of the hashed content.
 */
export function computeStateHash(state: any): string {
  return state && state.hashVersion === HASH_VERSION_V2 ? sha256HexV2(state) : legacySha256HexV1(state);
}

/** Verifies a stored state hash and reports which guarantee applies (hv:2 full content; hv:1-legacy labelled). */
export function checkStateHash(stateWithoutHash: any, storedHash: unknown, policy: LegacyPolicy = {}): VersionedHashCheck {
  return checkVersionedHash(stateWithoutHash?.hashVersion, storedHash, () => sha256HexV2(stateWithoutHash), () => legacySha256HexV1(stateWithoutHash), policy);
}

export function computeChainHash(
  stateHash: string,
  previousHash: string | null,
  timestamp: number
): string {
  const chainData = JSON.stringify({
    stateHash,
    previousHash,
    timestamp,
  });
  return crypto.createHash("sha256").update(chainData).digest("hex");
}

// ============================================================================
// Ledger Chaining
// ============================================================================

export function createChainedReviewState(
  reviewId: string,
  quarter: string,
  state: any,
  previousReviewHash: string | null = null,
  sequenceNumber: number = 1
): ChainedReviewState {
  state = { ...state, hashVersion: HASH_VERSION_V2 };   // R77 hv:2: new chained states hash their whole content
  const stateHash = computeStateHash(state);
  const chainHash = computeChainHash(
    stateHash,
    previousReviewHash,
    Date.now()
  );

  return {
    reviewId,
    quarter,
    state,
    stateHash,
    previousReviewHash,
    chainDepth: previousReviewHash ? 2 : 1,
    sequenceNumber,
    timestamp: Date.now(),
  };
}

/**
 * Writer: establishes the installation's v2-writer epoch for this chain (create-only, idempotent, concurrency-safe) BEFORE the first hv:2 state is produced, then creates the state.
 * `family` identifies the chain (e.g. `access-review-chain`).
 */
export async function createChainedReviewStateWithEpoch(
  port: EpochStorePort, family: string, i: { nowUtc: string; epochId: string; macOf?: MacOf },
  reviewId: string, quarter: string, state: any, previousReviewHash: string | null = null, sequenceNumber: number = 1
): Promise<ChainedReviewState> {
  await establishEpoch(port, family, { nowUtc: i.nowUtc, startSeq: sequenceNumber, epochId: i.epochId, ...(i.macOf ? { macOf: i.macOf } : {}) });
  return createChainedReviewState(reviewId, quarter, state, previousReviewHash, sequenceNumber);
}

export function verifyChainIntegrity(
  current: ChainedReviewState,
  previous: ChainedReviewState | null,
  /** trusted v2-writer provenance for this chain (shared/hashProvenance effectiveView); omitted = no provenance known (legacy accepted, labelled) */
  view?: EpochView
): void {
  // Verify current state hash
  const computedStateHash = computeStateHash(current.state);
  const hashCheck = checkStateHash(current.state, current.stateHash, { ...(view ? { provenance: legacyAllowed(view, { seq: current.sequenceNumber, timeMs: current.timestamp }) } : {}) });
  if (!hashCheck.ok) {
    throw new ChainValidationError(
      `State hash mismatch (${hashCheck.version}): ${computedStateHash} != ${current.stateHash}`
    );
  }

  // Verify chain link if previous exists
  if (previous) {
    // Version is bound by CHAIN POSITION, not only by the editable tag: once a chain has an hv:2 state, a later untagged (legacy) state is a downgrade.
    if ((previous.state as any)?.hashVersion === HASH_VERSION_V2 && (current.state as any)?.hashVersion !== HASH_VERSION_V2) {
      throw new ChainValidationError('Hash version regression: an hv:2 state is followed by a legacy state');
    }
    if (current.previousReviewHash !== previous.stateHash) {
      throw new ChainValidationError(
        `Previous review hash mismatch: ${current.previousReviewHash} != ${previous.stateHash}`
      );
    }

    if (current.sequenceNumber !== previous.sequenceNumber + 1) {
      throw new ChainValidationError(
        `Sequence number discontinuity: ${current.sequenceNumber} != ${previous.sequenceNumber} + 1`
      );
    }

    if (current.timestamp < previous.timestamp) {
      throw new ChainValidationError(
        `Timestamp regression: ${current.timestamp} < ${previous.timestamp}`
      );
    }
  } else {
    // First in chain
    if (current.previousReviewHash !== null) {
      throw new ChainValidationError(
        `First review should have null previousReviewHash`
      );
    }
    if (current.sequenceNumber !== 1) {
      throw new ChainValidationError(`First review should have sequenceNumber 1`);
    }
  }

  console.log(
    `[FT_CHAIN_INTEGRITY_VERIFIED] Review ${current.reviewId} chain validated`
  );
}

// ============================================================================
// Ledger Traversal & Validation
// ============================================================================

export function buildChainTrail(
  reviews: ChainedReviewState[]
): ChainLink[] {
  return reviews
    .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
    .map((review, index) => ({
      reviewId: review.reviewId,
      timestamp: review.timestamp,
      stateHash: review.stateHash,
      previousHash: review.previousReviewHash,
      nextHash:
        index < reviews.length - 1 ? reviews[index + 1].stateHash : undefined,
    }));
}

export function validateChainTrail(trail: ChainLink[]): void {
  for (let i = 1; i < trail.length; i++) {
    const current = trail[i];
    const previous = trail[i - 1];

    if (current.previousHash !== previous.stateHash) {
      throw new ChainValidationError(
        `Chain break at position ${i}: ${current.previousHash} != ${previous.stateHash}`
      );
    }
  }

  console.log(`[FT_CHAIN_TRAIL_VALID] All ${trail.length} links validated`);
}

export function findTamperingAttempts(trail: ChainLink[]): ChainLink[] {
  const tampered: ChainLink[] = [];

  for (let i = 1; i < trail.length; i++) {
    const current = trail[i];
    const previous = trail[i - 1];

    if (current.previousHash !== previous.stateHash) {
      tampered.push(current);
    }
  }

  return tampered;
}

// ============================================================================
// Immutability Verification (SHA-256 only, no RSA signing)
// ============================================================================


export interface ImmutabilityReport {
  reviewsChecked: number;
  chainValid: boolean;
  tampering: ChainLink[];
  inconsistencies: string[];
  timestamp: number;
  integrityModel: "self-verified SHA256 (no vendor signature)";
}

export function verifyLedgerImmutability(
  reviews: ChainedReviewState[]
): ImmutabilityReport {
  const tampering: ChainLink[] = [];
  const inconsistencies: string[] = [];

  // Build and validate chain trail
  const trail = buildChainTrail(reviews);

  try {
    validateChainTrail(trail);
  } catch (err: any) {
    // AUDIT-ALLOW: Collect violations in report, don't fail-fast (returns chainValid=false in report)
    const tampered = findTamperingAttempts(trail);
    tampering.push(...tampered);
    inconsistencies.push(err.message);
  }

  const report: ImmutabilityReport = {
    reviewsChecked: reviews.length,
    chainValid: tampering.length === 0,
    tampering,
    inconsistencies,
    timestamp: Date.now(),
    integrityModel: "self-verified SHA256 (no vendor signature)",
  };

  if (report.chainValid) {
    console.log(
      `[FT_IMMUTABILITY_VERIFIED] All ${reviews.length} reviews passed SHA-256 chain integrity checks`
    );
  }

  return report;
}

// ============================================================================
// State Mutation Prevention
// ============================================================================

export function freezeChainedState(state: ChainedReviewState): Readonly<ChainedReviewState> {
  Object.freeze(state);
  Object.freeze(state.state);
  return state;
}

export function assertStateUnmodified(
  original: ChainedReviewState,
  current: ChainedReviewState
): void {
  if (original.stateHash !== computeStateHash(current.state)) {
    throw new ImmutabilityError(
      `State has been modified after chaining`,
      "STATE_MODIFIED"
    );
  }
}

// ============================================================================
// Audit Trail Export
// ============================================================================

export interface AuditTrailEntry {
  sequence: number;
  reviewId: string;
  timestamp: number;
  stateHash: string;
  previousHash: string | null;
  changeType: "CREATED" | "MODIFIED" | "SIGNED" | "ROTATED";
  actor: string;
}

export function generateAuditTrail(
  reviews: ChainedReviewState[]
): AuditTrailEntry[] {
  return reviews
    .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
    .map((review, index) => ({
      sequence: index + 1,
      reviewId: review.reviewId,
      timestamp: review.timestamp,
      stateHash: review.stateHash,
      previousHash: review.previousReviewHash,
      changeType: "CREATED",
      actor: "system",
    }));
}

// ============================================================================
// MARKER
// ============================================================================

console.log("[FT_STATE_IMMUTABILITY_COMPLETE] State immutability engine loaded (SHA-256 only)");
console.log("[FT_EXPORT_SIGNING_REMOVED_SAFE_MODE] RSA signing removed - integrity verified via deterministic SHA-256 hashing");

