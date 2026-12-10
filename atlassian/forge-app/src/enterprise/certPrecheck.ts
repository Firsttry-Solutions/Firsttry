/**
 * Certification Pre-Check Gate (Hard Block)
 * 
 * FT_PROOF_CERT_PRECHECK_v1
 * 
 * Before allowing certification, verify:
 * 1. Ledger passes full verification
 * 2. No restore suspicion detected
 * 3. Drift SLA is computable from snapshot blocks
 * 
 * FAIL-CLOSED: No overrides. Block on any check failure.
 */

import { detectPossibleRestore } from "./restoreHeuristic";
import { getVerifyAudit } from "./verifyAudit";

/**
 * R77-CONV-12 certification tiers. OK_VERIFIED alone never authorises full strength: the stored verification must carry
 * guarantee FULL_V2, chainComplete true and coverage COMPLETE (class V2_COMPLETE_CHAIN). Every other OK_VERIFIED class maps to an explicitly
 * labelled lower tier with disclosures. Historical evidence is never upgraded retrospectively (no relabelling of stored blocks or audit records).
 */
export type CertificationTier =
  | "FULL_STRENGTH"
  | "LIMITED_EMPTY_LEDGER"
  | "LIMITED_LEGACY_PAYLOAD_ONLY_GENESIS"
  | "LIMITED_LEGACY_V1"
  | "LIMITED_MIXED_LEGACY_V1_AND_V2"
  | "LIMITED_V2_BOUNDED_WINDOW"
  | "LIMITED_EVIDENCE_NOT_RECORDED"
  | "BLOCKED";

export interface CertPrecheckResult {
  /** True ONLY for the full-strength tier (complete v2 chain). Fail-closed: every lower tier and every block is false. */
  allowed: boolean;
  blockedReason: string | null;
  /** Additive (R77-CONV-12). */
  tier?: CertificationTier;
  /** True when a lower, explicitly labelled limited-assurance tier is available (allowed stays false). */
  limited?: boolean;
  disclosures?: string[];
}

const TIER_BY_CLASS: Record<string, { tier: CertificationTier; disclosure: string }> = {
  EMPTY: { tier: "LIMITED_EMPTY_LEDGER", disclosure: "The ledger has no blocks: nothing was verified, so no integrity statement about stored evidence can be made." },
  LEGACY_PAYLOAD_ONLY_GENESIS: { tier: "LIMITED_LEGACY_PAYLOAD_ONLY_GENESIS", disclosure: "The ledger is a single legacy genesis block stored without a chain hash: only its payload hash was checked; no chain exists to verify." },
  LEGACY_V1_CHAIN: { tier: "LIMITED_LEGACY_V1", disclosure: "Legacy v1 chain: payload and chain hashes were re-verified, but block type, sequence, segment, time and the stored link are not covered by the v1 chain hash and are not authenticated." },
  MIXED_LEGACY_V1_AND_V2_CHAIN: { tier: "LIMITED_MIXED_LEGACY_V1_AND_V2", disclosure: "Mixed chain: v2 blocks verified in full, but the legacy v1 blocks beneath them carry only the weaker v1 guarantee. Legacy blocks are not rewritten or relabelled." },
  V2_BOUNDED_WINDOW: { tier: "LIMITED_V2_BOUNDED_WINDOW", disclosure: "Windowed verification: only the most recent blocks were verified; the chain was not verified back to genesis, so older blocks are not covered." },
};

/**
 * Map the stored verification (status + evidence) to a certification tier. Pure; exported for tests.
 * Full strength requires ALL of: guarantee FULL_V2, chainComplete true, coverage COMPLETE, class V2_COMPLETE_CHAIN.
 */
export function certificationTierForEvidence(
  status: string | null,
  evidence: { guarantee?: string | null; coverage?: string | null; chainComplete?: boolean | null; evidenceClass?: string | null } | null | undefined
): { tier: CertificationTier; disclosures: string[] } {
  if (status !== "OK_VERIFIED") return { tier: "BLOCKED", disclosures: [] };
  if (!evidence || typeof evidence.evidenceClass !== "string") {
    return { tier: "LIMITED_EVIDENCE_NOT_RECORDED", disclosures: ["The stored verification result records only the status OK_VERIFIED, not its guarantee, coverage or chain completeness; full strength cannot be established. Re-run verification to record the evidence."] };
  }
  if (evidence.evidenceClass === "V2_COMPLETE_CHAIN") {
    if (evidence.guarantee === "FULL_V2" && evidence.chainComplete === true && evidence.coverage === "COMPLETE") return { tier: "FULL_STRENGTH", disclosures: [] };
    return { tier: "LIMITED_EVIDENCE_NOT_RECORDED", disclosures: ["The stored evidence is internally inconsistent (class V2_COMPLETE_CHAIN without guarantee FULL_V2, chainComplete true and coverage COMPLETE); treated as not established."] };
  }
  const m = TIER_BY_CLASS[evidence.evidenceClass];
  if (!m) return { tier: "LIMITED_EVIDENCE_NOT_RECORDED", disclosures: [`The stored evidence class '${evidence.evidenceClass}' is not recognised; full strength cannot be established.`] };
  return { tier: m.tier, disclosures: [m.disclosure] };
}

/**
 * Run certification pre-check
 * 
 * FAIL-CLOSED: Returns false + reason if ANY check fails
 */
export async function runCertificationPrecheck(
  tenantKey: string,
  snapshot?: any
): Promise<CertPrecheckResult> {
  // Check 1: Verify audit status must be OK_VERIFIED
  const audit = await getVerifyAudit(tenantKey);

  if (audit.lastWindowStatus !== "OK_VERIFIED") {
    return {
      allowed: false,
      tier: "BLOCKED",
      limited: false,
      blockedReason: `Certification blocked: Ledger verification status is '${audit.lastWindowStatus}', not 'OK_VERIFIED'. Full re-verification required before certification.`,
    };
  }

  // Check 2: Detect possible restore/reset
  const restore = await detectPossibleRestore(tenantKey);

  if (restore.indeterminate) {
    return {
      allowed: false,
      blockedReason: `Certification blocked: ${restore.reason}`,
    };
  }

  if (restore.suspected) {
    return {
      allowed: false,
      blockedReason: `Certification blocked: Possible restore/reset operation detected. ${restore.reason}`,
    };
  }

  // Check 3: Verify drift SLA is computable
  if (snapshot) {
    if (
      !Number.isFinite(snapshot.totalChanges) &&
      !Number.isFinite(snapshot.unresolvedDrifts)
    ) {
      return {
        allowed: false,
        blockedReason: `Certification blocked: Unable to compute drift SLA from snapshot blocks. Missing metrics data.`,
      };
    }
  }

  // Check 4 (R77-CONV-12): evidence strength. OK_VERIFIED alone is not enough for the full-strength tier.
  const { tier, disclosures } = certificationTierForEvidence(audit.lastWindowStatus, audit.lastWindowEvidence);
  if (tier !== "FULL_STRENGTH") {
    return {
      allowed: false,
      limited: true,
      tier,
      disclosures,
      blockedReason: `Full-strength certification not available (tier ${tier}): ${disclosures.join(" ")} Only a complete v2 chain verified to genesis qualifies; historical blocks are not upgraded retrospectively.`,
    };
  }

  // All checks passed
  return {
    allowed: true,
    blockedReason: null,
    tier,
    limited: false,
    disclosures: [],
  };
}
