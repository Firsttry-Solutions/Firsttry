/**
 * Verify Audit Visibility
 * 
 * FT_PROOF_VERIFY_AUDIT_VISIBILITY_v1
 * 
 * Track verification window results deterministically.
 * No Date. Reads only from stored state.
 */

import { kvs } from "@forge/kvs";
import { sanitizeKey } from "../utils/sanitizeKey";
import { classifyLedgerEvidence, type LedgerEvidenceClass } from "../backbone/ledger";
import { errorFields } from '../shared/safeLog';

export type VerifyWindowStatus = "OK_VERIFIED" | "DEGRADED_STORAGE_READ" | "FAIL_MISMATCH" | null;

/**
 * R77-CONV-12: what the last verification actually examined and how strong it was. OK_VERIFIED alone does not carry this.
 * Absent (null) for audit records written before this field existed: such records are never upgraded retrospectively.
 */
export interface VerifyEvidence {
  guarantee: "FULL_V2" | "LEGACY_V1" | "MIXED_LEGACY_V1_AND_V2" | null;
  coverage: "COMPLETE" | "WINDOW" | null;
  chainComplete: boolean | null;
  evidenceClass: LedgerEvidenceClass;
  blocksVerified: number | null;
}

export interface VerifyAuditState {
  lastFullVerifyAtUtc: string | null;
  lastWindowVerifyAtUtc: string | null;
  lastWindowStatus: VerifyWindowStatus;
  /** Additive (R77-CONV-12). Null when never recorded. */
  lastWindowEvidence?: VerifyEvidence | null;
}

/**
 * Storage key for verify audit
 */
function getVerifyAuditKey(tenantKey: string): string {
  return `ft:verify:v1:${sanitizeKey(tenantKey)}`;
}

function sanitizeEvidence(e: any): VerifyEvidence | null {
  if (!e || typeof e !== "object" || typeof e.evidenceClass !== "string") return null;
  return {
    guarantee: e.guarantee === "FULL_V2" || e.guarantee === "LEGACY_V1" || e.guarantee === "MIXED_LEGACY_V1_AND_V2" ? e.guarantee : null,
    coverage: e.coverage === "COMPLETE" || e.coverage === "WINDOW" ? e.coverage : null,
    chainComplete: typeof e.chainComplete === "boolean" ? e.chainComplete : null,
    evidenceClass: e.evidenceClass,
    blocksVerified: Number.isFinite(e.blocksVerified) ? e.blocksVerified : null,
  };
}

/** Extract the evidence from a ledger verify result (verifyLedgerWindow_v1 / verifyLedgerFull_v1). */
export function evidenceFromLedgerResult(result: { status: string; detail?: any }): VerifyEvidence {
  const evidenceClass = classifyLedgerEvidence(result);
  const d = result && typeof result.detail === "object" && result.detail ? result.detail : {};
  return {
    guarantee: d.guarantee ?? null,
    coverage: d.coverage ?? (evidenceClass === "EMPTY" ? "COMPLETE" : null),
    chainComplete: typeof d.chainComplete === "boolean" ? d.chainComplete : evidenceClass === "EMPTY" ? true : null,
    evidenceClass,
    blocksVerified: Number.isFinite(d.blocksVerified) ? d.blocksVerified : evidenceClass === "EMPTY" ? 0 : null,
  };
}

/** Record a ledger verification result together with the evidence it carries (status + guarantee + coverage + chainComplete). */
export async function recordLedgerVerification(tenantKey: string, observedAtUtc: string, result: { status: string; detail?: any }): Promise<void> {
  await recordWindowVerify(tenantKey, observedAtUtc, result.status as VerifyWindowStatus, evidenceFromLedgerResult(result));
}

/**
 * Get current verify audit state
 */
export async function getVerifyAudit(tenantKey: string): Promise<VerifyAuditState> {
  const key = getVerifyAuditKey(tenantKey);

  try {
    const data = await kvs.get(key);
    if (!data) {
      return {
        lastFullVerifyAtUtc: null,
        lastWindowVerifyAtUtc: null,
        lastWindowStatus: null,
      };
    }

    try {
      const state = typeof data === "string" ? JSON.parse(data) : data;
      return {
        lastFullVerifyAtUtc: state.lastFullVerifyAtUtc || null,
        lastWindowVerifyAtUtc: state.lastWindowVerifyAtUtc || null,
        lastWindowStatus: state.lastWindowStatus || null,
        lastWindowEvidence: sanitizeEvidence(state.lastWindowEvidence),
      };
    } catch (err) {
      console.error(`[verifyAudit] Parse error: ${errorFields(err).errorClass}`);
      return {
        lastFullVerifyAtUtc: null,
        lastWindowVerifyAtUtc: null,
        lastWindowStatus: null,
      };
    }
  } catch (err) {
    console.error(`[verifyAudit] Read error: ${errorFields(err).errorClass}`);
    return {
      lastFullVerifyAtUtc: null,
      lastWindowVerifyAtUtc: null,
      lastWindowStatus: null,
    };
  }
}

/**
 * Record window verification result
 *
 * Called after window verify completes
 * observedAtUtc should be from head block
 */
export async function recordWindowVerify(
  tenantKey: string,
  observedAtUtc: string,
  status: VerifyWindowStatus,
  evidence: VerifyEvidence | null = null
): Promise<void> {
  const key = getVerifyAuditKey(tenantKey);

  try {
    const existing = (await getVerifyAudit(tenantKey)) || {
      lastFullVerifyAtUtc: null,
      lastWindowVerifyAtUtc: null,
      lastWindowStatus: null,
    };

    const updated: VerifyAuditState = {
      lastFullVerifyAtUtc: existing.lastFullVerifyAtUtc || null,
      lastWindowVerifyAtUtc: observedAtUtc,
      lastWindowStatus: status || null,
      // A new status never keeps the previous run's evidence: without evidence the record says "unknown strength", not the old strength.
      lastWindowEvidence: status === "OK_VERIFIED" ? evidence : null,
    };

    await kvs.set(key, JSON.stringify(updated));
  } catch (err) {
    // R77 SILENT: the caller must learn that the verification result was NOT recorded (the stored status would otherwise stay at an older, possibly OK_VERIFIED, value).
    console.error(`[verifyAudit] Record error: ${errorFields(err).errorClass}`);
    throw err;
  }
}

/**
 * Record full verification result
 *
 * Called when full ledger verify succeeds
 */
export async function recordFullVerify(tenantKey: string, observedAtUtc: string): Promise<void> {
  const key = getVerifyAuditKey(tenantKey);

  try {
    const existing = (await getVerifyAudit(tenantKey)) || {
      lastFullVerifyAtUtc: null,
      lastWindowVerifyAtUtc: null,
      lastWindowStatus: null,
    };

    const updated: VerifyAuditState = {
      lastFullVerifyAtUtc: observedAtUtc,
      lastWindowVerifyAtUtc: existing.lastWindowVerifyAtUtc || null,
      lastWindowStatus: existing.lastWindowStatus || null,
      lastWindowEvidence: existing.lastWindowEvidence ?? null,
    };

    await kvs.set(key, JSON.stringify(updated));
  } catch (err) {
    console.error(`[verifyAudit] Record full verify error: ${errorFields(err).errorClass}`);
    throw err;   // R77 SILENT: the caller must learn the result was not recorded
  }
}
