/**
 * FirstTry Phase 3 — Deterministic Review Export Pack
 * 
 * Generates auditor-replayable ZIP with:
 * - review-manifest.json (metadata)
 * - review-summary.json (workflow state)
 * - access-review.csv (privilege entries)
 * - exceptions.csv (temporary exceptions)
 * - snapshot-hash.txt (locked snapshot identifier)
 * - verify.js (verification script)
 * - schema-version.txt (format version)
 *
 * Properties:
 * - Stable key ordering
 * - UTF-8 only
 * - CSV sorted by entityId
 * - SHA-256 for pack hash
 * - Fail-closed: cannot export if review not closed
 */

import * as crypto from "crypto";
import { ReviewWorkflow, ReviewItem, LegacyReviewDecision as ReviewDecision, LegacyReviewException as ReviewException } from "../access-review/types";
import { ComplianceEvidenceGenerator } from "../compliance/controlMapping";

/**
 * Canonical pack hash input builder — single source of truth.
 * Both computePackHash() and the generated verify.js use this algorithm.
 */
export function buildPackHashInput(files: Record<string, string>, requiredFiles: string[]): string {
  let combined = "";
  // Deterministic order: required files first
  for (const filename of requiredFiles) {
    if (files[filename]) {
      combined += `${filename}:${files[filename]}`;
    }
  }
  // Then any extra files in sorted order
  const extraFiles = Object.keys(files)
    .filter((f) => !requiredFiles.includes(f))
    .sort();
  for (const filename of extraFiles) {
    combined += `${filename}:${files[filename]}`;
  }
  return combined;
}

/**
 * Emit the canonical buildPackHashInput as a JS function string.
 * Embedded in verify.js so the hash algorithm exists in one place only.
 */
function emitBuildPackHashInputFunctionSource(): string {
  return `function buildPackHashInput(files, REQUIRED_FILES) {
  // [FT_VERIFY_PACKHASH_CANONICAL_BUILDER]
  let combined = "";
  for (const filename of REQUIRED_FILES) {
    if (files[filename]) {
      combined += filename + ":" + files[filename];
    }
  }
  const extraFiles = Object.keys(files).filter(f => REQUIRED_FILES.indexOf(f) < 0).sort();
  for (const filename of extraFiles) {
    combined += filename + ":" + files[filename];
  }
  return combined;
}`;
}

/**
 * Review export metadata
 */
export interface ReviewExportMetadata {
  reviewId: string;
  status: "open" | "closed" | "no_reviewers_configured";
  createdAt: string;
  closedAt?: string;
  buildShaShort: string;
  buildUtc?: string;
  schemaVersion: string;
  siteId?: string;
  packHash: string;
  exportedAt?: string;
  privilegeContext?: string;
  ruleSetVersion?: string;
}

/**
 * ReviewExportPack: Deterministic export generator
 */
export class ReviewExportPack {
  static readonly SCHEMA_VERSION = "3.0.0";
  static readonly REQUIRED_FILES = [
    "review-manifest.json",
    "review-summary.json",
    "access-review.csv",
    "exceptions.csv",
    "snapshot-hash.txt",
    "control-mapping.json",
    "verify.js",
    "schema-version.txt",
  ];

  /**
   * Validate workflow is exportable
   * Fail-closed: Must be closed, reviewers must be configured
   */
  private static validateExportable(workflow: ReviewWorkflow): void {
    // Hard-block: no_reviewers_configured status explicitly blocks export
    if (workflow.status === "no_reviewers_configured") {
      console.error("[FT_REVIEW_EXPORT_BLOCKED_NO_REVIEWERS] Cannot export review without configured reviewers");
      throw new Error(
        `FT_REVIEW_EXPORT_BLOCKED_NO_REVIEWERS: Review has no configured reviewers. Status must be 'closed' with reviewers assigned.`
      );
    }

    // Hard-block: only closed reviews can be exported
    if (workflow.status !== "closed") {
      console.error(
        `[FT_REVIEW_EXPORT_BLOCKED] reason=invalid_status status=${workflow.status}`
      );
      throw new Error(
        `FAIL_CLOSED: Cannot export review in '${workflow.status}' state (must be 'closed')`
      );
    }

    if (!workflow.closedAt) {
      console.error("[FT_REVIEW_EXPORT_BLOCKED] reason=missing_closedAt");
      throw new Error("FAIL_CLOSED: Review marked closed but closedAt is null");
    }

    if (!workflow.canonicalHash) {
      console.error("[FT_REVIEW_EXPORT_BLOCKED] reason=missing_canonicalHash");
      throw new Error("FAIL_CLOSED: Workflow missing canonical hash");
    }

    if (!workflow.snapshotHash) {
      console.error("[FT_REVIEW_EXPORT_BLOCKED] reason=missing_snapshotHash");
      throw new Error("FAIL_CLOSED: Workflow missing snapshot hash");
    }
  }

  /**
   * Generate review-manifest.json
   * Deterministic metadata with build/execution context
   */
  private static generateManifest(
    workflow: ReviewWorkflow,
    buildSha: string
  ): ReviewExportMetadata {
    return {
      reviewId: workflow.reviewId,
      status: workflow.status,
      createdAt: workflow.createdAt,
      closedAt: workflow.closedAt,
      buildShaShort: buildSha,
      schemaVersion: this.SCHEMA_VERSION,
      siteId: workflow.siteId,
      packHash: "", // Computed after all files
    };
  }

  /**
   * Generate review-summary.json
   * Complete workflow state (deterministic)
   */
  private static generateSummary(workflow: ReviewWorkflow): Record<string, any> {
    return {
      reviewId: workflow.reviewId,
      snapshotHash: workflow.snapshotHash,
      canonicalHash: workflow.canonicalHash,
      status: workflow.status,
      createdAt: workflow.createdAt,
      closedAt: workflow.closedAt,
      reviewers: [...workflow.reviewers].sort(),
      progress: workflow.progress,
      complianceScore: workflow.complianceScore,
      totalItems: Object.keys(workflow.items).length,
      decidedItems: (Object.values(workflow.decisions) as ReviewDecision[][]).filter((d) => d.length > 0)
        .length,
      exceptionsCount: workflow.exceptions.length,
      buildVersion: workflow.buildVersion,
    };
  }

  /**
   * Generate access-review.csv
   * Sorted by entityId, deterministic
   */
  private static generateAccessReviewCSV(workflow: ReviewWorkflow): string {
    const rows: string[] = [
      "entityId,entityType,privilegeSummary,riskLevel,addedAt,decisionsCount,approved,rejected",
    ];

    // Sort by entityId for determinism
    const sortedEntityIds = Object.keys(workflow.items).sort();

    for (const entityId of sortedEntityIds) {
      const item = workflow.items[entityId];
      const decisions = workflow.decisions[entityId] || [];
      const approvedCount = decisions.filter((d) => d.decision === "approved").length;
      const rejectedCount = decisions.filter((d) => d.decision === "rejected").length;

      // Escape CSV fields
      const fields = [
        this.escapeCSV(entityId),
        this.escapeCSV(item.entityType),
        this.escapeCSV(item.privilegeSummary),
        this.escapeCSV(item.riskLevel),
        this.escapeCSV(item.addedAt),
        decisions.length.toString(),
        approvedCount.toString(),
        rejectedCount.toString(),
      ];

      rows.push(fields.join(","));
    }

    return rows.join("\n");
  }

  /**
   * Generate exceptions.csv
   * Active exceptions with expiration tracking
   */
  private static generateExceptionsCSV(workflow: ReviewWorkflow): string {
    const rows: string[] = [
      "entityId,reason,expirationDate,createdAt,creatorAccountId,reviewed",
    ];

    // Sort by entityId for determinism
    const sorted = [...workflow.exceptions].sort((a, b) =>
      a.entityId.localeCompare(b.entityId)
    );

    for (const exc of sorted) {
      const fields = [
        this.escapeCSV(exc.entityId),
        this.escapeCSV(exc.reason),
        this.escapeCSV(exc.expirationDate),
        this.escapeCSV(exc.createdAt),
        this.escapeCSV(exc.creatorAccountId),
        (exc.reviewed || false).toString(),
      ];

      rows.push(fields.join(","));
    }

    return rows.join("\n");
  }

  /**
   * Generate verify.js
   * Verification script for auditor replay
   */
  private static generateVerifyScript(): string {
    const emittedHelper = emitBuildPackHashInputFunctionSource();
    return `/**
 * Review Pack Verification Script
 * 
 * Usage: node verify.js
 * 
 * Validates:
 * 1. All required files present
 * 2. JSONs are valid
 * 3. CSV integrity
 * 4. SHA-256 hashes match
 * 5. Schema version compatibility
 * 6. packHash integrity (recomputed vs manifest)
 */

const fs = require("fs");
const crypto = require("crypto");
const path = require("path");

const REQUIRED_FILES = [
  "review-manifest.json",
  "review-summary.json",
  "access-review.csv",
  "exceptions.csv",
  "snapshot-hash.txt",
  "control-mapping.json",
  "verify.js",
  "schema-version.txt",
];

${emittedHelper}

function hash(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function verify() {
  console.log("[VERIFY] Starting review pack verification...");
  
  // 1. Check all files exist
  const missingFiles = REQUIRED_FILES.filter(f => !fs.existsSync(f));
  if (missingFiles.length > 0) {
    console.error("FAIL: Missing files:", missingFiles);
    process.exit(1);
  }
  console.log("[VERIFY] ✓ All required files present");
  
  // 2. Validate JSONs
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync("review-manifest.json", "utf8"));
    const summary = JSON.parse(fs.readFileSync("review-summary.json", "utf8"));
    console.log("[VERIFY] ✓ JSON files valid");
  } catch (e) {
    console.error("FAIL: Invalid JSON:", e.message);
    process.exit(1);
  }
  
  // 3. Check CSV structure
  const accessCSV = fs.readFileSync("access-review.csv", "utf8");
  if (!accessCSV.includes("entityId,entityType")) {
    console.error("FAIL: access-review.csv has invalid structure");
    process.exit(1);
  }
  console.log("[VERIFY] ✓ CSV structure valid");
  
  // 4. Verify schema version
  const schemaVersion = fs.readFileSync("schema-version.txt", "utf8").trim();
  if (schemaVersion !== "3.0.0") {
    console.warn("[VERIFY] ⚠ Schema version mismatch (expected 3.0.0, got " + schemaVersion + ")");
  }
  console.log("[VERIFY] ✓ Schema version documented");

  // 5. Verify packHash integrity (fail-closed)
  // packHash recomputation uses the canonical hash input builder
  console.log("[VERIFY] recomputing packHash...");
  const packHash = manifest.packHash;
  if (!packHash || typeof packHash !== "string" || !/^[0-9a-f]{64}$/.test(packHash)) {
    console.error("FAIL: manifest.packHash missing or invalid (expected 64-char lowercase hex)");
    process.exit(1);
  }

  // Recompute: computePackHash was called when manifest.packHash was "" (pre-hash state).
  // We must replicate that: zero packHash, re-serialize manifest, then hash all files in order.
  const preHashManifest = Object.assign({}, manifest, { packHash: "" });
  const preHashManifestJson = JSON.stringify(preHashManifest, null, 2);

  // Build files map from disk, with manifest zeroed for self-reference handling
  const files = {};
  for (const filename of REQUIRED_FILES) {
    if (fs.existsSync(filename)) {
      files[filename] = (filename === "review-manifest.json")
        ? preHashManifestJson
        : fs.readFileSync(filename, "utf8");
    }
  }

  const recomputedInput = buildPackHashInput(files, REQUIRED_FILES);
  const computedHash = crypto.createHash("sha256").update(recomputedInput, "utf8").digest("hex");

  if (computedHash !== packHash) {
    console.error("FAIL: packHash mismatch");
    console.error("  manifest.packHash: " + packHash);
    console.error("  recomputed:        " + computedHash);
    process.exit(1);
  }
  console.log("[VERIFY] ✓ packHash matches manifest (" + computedHash + ")");
  
  console.log("[VERIFY] ✓ PACK VERIFICATION PASS");
  process.exit(0);
}

verify();
`;
  }

  /**
   * Escape CSV field (quote if contains comma/quote/newline)
   */
  private static escapeCSV(field: string): string {
    if (field.includes(",") || field.includes('"') || field.includes("\n")) {
      return '"' + field.replace(/"/g, '""') + '"';
    }
    return field;
  }

  /**
   * Generate complete export pack as object
   * Returns: { files: { filename: content } }
   */
  static generatePackFiles(
    workflow: ReviewWorkflow,
    buildSha: string,
    testTimestamps?: { createdAt?: string; generatedAt?: string }
  ): Record<string, string> {
    // Validate exportable
    this.validateExportable(workflow);

    console.log(`[FT_EXPORT_PACK] Building pack for reviewId=${workflow.reviewId}`);

    const manifest = this.generateManifest(workflow, buildSha);
    const summary = this.generateSummary(workflow);
    const accessCSV = this.generateAccessReviewCSV(workflow);
    const exceptionsCSV = this.generateExceptionsCSV(workflow);
    const snapshotHashFile = workflow.snapshotHash;
    const schemaVersionFile = this.SCHEMA_VERSION;
    const verifyScript = this.generateVerifyScript();
    
    // FAIL-CLOSED: Evidence generator must be available
    if (!ComplianceEvidenceGenerator || typeof ComplianceEvidenceGenerator.generateEvidence !== 'function') {
      throw new Error('FT_REVIEW_EVIDENCE_GENERATOR_MISSING');
    }

    // Generate compliance evidence with optional test timestamp
    const evidence = ComplianceEvidenceGenerator.generateEvidence(workflow, testTimestamps?.generatedAt);
    const controlMappingFile = ComplianceEvidenceGenerator.exportEvidenceJSON(evidence);

    const files: Record<string, string> = {
      "review-manifest.json": JSON.stringify(manifest, null, 2),
      "review-summary.json": JSON.stringify(summary, null, 2),
      "access-review.csv": accessCSV,
      "exceptions.csv": exceptionsCSV,
      "snapshot-hash.txt": snapshotHashFile,
      "control-mapping.json": controlMappingFile,
      "verify.js": verifyScript,
      "schema-version.txt": schemaVersionFile,
    };

    // Compute packHash and write it into the manifest (truthful by construction)
    const packHash = this.computePackHash(files);
    manifest.packHash = packHash;
    files["review-manifest.json"] = JSON.stringify(manifest, null, 2);

    console.log(
      `[FT_EXPORT_PACK] Generated ${Object.keys(files).length} files (deterministic)`
    );

    return files;
  }

  /**
   * Compute pack hash (SHA-256 of all files concatenated in order)
   */
  static computePackHash(files: Record<string, string>): string {
    const input = buildPackHashInput(files, this.REQUIRED_FILES);
    const hash = crypto.createHash("sha256").update(input, "utf8").digest("hex");
    console.log(`[FT_EXPORT_PACK] Pack hash=${hash}`);

    return hash;
  }

  /**
   * Verify two exports have identical hash
   * Used for determinism verification
   */
  static verifyDeterminism(
    hash1: string,
    hash2: string,
    label: string
  ): boolean {
    if (hash1 !== hash2) {
      console.error(`[FT_EXPORT_PACK] DETERMINISM FAIL: ${label}`);
      console.error(`  Expected: ${hash1}`);
      console.error(`  Got:      ${hash2}`);
      return false;
    }
    console.log(`[FT_EXPORT_PACK] ✓ Determinism verified: ${label}`);
    return true;
  }
}
