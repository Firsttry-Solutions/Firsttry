/**
 * Phase 1 Access Pack Exporter Resolver
 * 
 * Purpose: Generate deterministic ZIP export of Phase 1 governance snapshot
 * 
 * Invoked from: UI button "Export Access Pack"
 * 
 * Behavior:
 * - Log [FT_ACCESS_EXPORT_START]
 * - Read latest GOVERNANCE snapshot from storage
 * - Generate 7-file deterministic ZIP
 * - Log [FT_ACCESS_EXPORT_COMPLETE]
 * - Return download URL with canonical hash filename
 * 
 * NON-NEGOTIABLES:
 * - Deterministic: Same snapshot = same ZIP hash always
 * - Fail-closed: If snapshot missing/invalid, return FAILED (no silent degradation)
 * - Explicit hash: Filename includes canonical hash for verification
 */

import api from '@forge/api';
import { computeExportEligibilityGate } from '../utils/exportEligibilityGate'; // v7.50: shared gate
import { makeDeterministicZip, ZipInputFile } from '../zip/deterministicZip'; // v7.55: real PK-header ZIP
import { failClosed } from '../shared/failClosed';
import { BACKEND_APP_VERSION, BACKEND_GIT_SHA_SHORT } from '../build/buildIdentityBackend.gen';
import { readLive } from '../infra/retention';
import { errorFields, safeToken } from '../shared/safeLog';

// ============================================================================
// v7.49: Phase1 stats validation — pure, exported for testing
// ============================================================================

export interface Phase1StatsValidation {
  valid: boolean;
  totalUsers: number | null;
  activeUsers: number | null;
  externalUsers: number | null;
  globalAdminsCount: number | null;
  publicProjectsCount: number | null;
  toxicFindingsCount: number | null;
  finalRiskScore: number | null;
  reasonCode?: string;
  message?: string;
}

/**
 * validatePhase1Stats(snapshot)
 *
 * Validates that Phase1 snapshot contains all required data for export.
 * Returns structured failure if any required field is missing/undefined.
 * Pure function — no side effects, no throws.
 */
export function validatePhase1Stats(snapshot: any): Phase1StatsValidation {
  const totals = snapshot?.totals && typeof snapshot.totals === 'object' ? snapshot.totals : null;
  const riskModel = snapshot?.riskModel && typeof snapshot.riskModel === 'object' ? snapshot.riskModel : null;
  const exposure = snapshot?.exposure && typeof snapshot.exposure === 'object' ? snapshot.exposure : null;
  const toxicFindings = Array.isArray(snapshot?.toxicFindings) ? snapshot.toxicFindings : null;

  const totalUsers = typeof totals?.totalUsers === 'number' ? totals.totalUsers : null;
  const activeUsers = typeof totals?.activeUsers === 'number' ? totals.activeUsers : null;
  const externalUsers = typeof totals?.externalUsers === 'number' ? totals.externalUsers : null;
  const globalAdminsCount = Array.isArray(exposure?.globalAdmins) ? exposure.globalAdmins.length : null;
  const publicProjectsCount = Array.isArray(exposure?.publicProjects) ? exposure.publicProjects.length : null;
  const toxicFindingsCount = toxicFindings !== null ? toxicFindings.length : null;
  const finalRiskScore = typeof riskModel?.finalRiskScore === 'number' ? riskModel.finalRiskScore : null;

  // Require minimum fields for export
  if (totalUsers === null) {
    return {
      valid: false,
      totalUsers, activeUsers, externalUsers, globalAdminsCount, publicProjectsCount, toxicFindingsCount, finalRiskScore,
      reasonCode: 'EXPORT_PHASE1_STATS_MISSING',
      message: 'Export requires Phase1 stats (totalUsers) but none were found in snapshot',
    };
  }

  if (finalRiskScore === null) {
    return {
      valid: false,
      totalUsers, activeUsers, externalUsers, globalAdminsCount, publicProjectsCount, toxicFindingsCount, finalRiskScore,
      reasonCode: 'EXPORT_PHASE1_STATS_MISSING',
      message: 'Export requires Phase1 stats (riskModel.finalRiskScore) but none were found in snapshot',
    };
  }

  return {
    valid: true,
    totalUsers, activeUsers, externalUsers, globalAdminsCount, publicProjectsCount, toxicFindingsCount, finalRiskScore,
  };
}

/**
 * Main entry point for export
 * 
 * Response:
 * {
 *   ok: boolean,
 *   status: "SUCCESS" | "FAILED",
 *   reason?: string (if FAILED),
 *   downloadUrl?: string,
 *   canonicalHash?: string,
 *   snapshotId?: string,
 *   size?: number
 * }
 */
export const handler = async (request: any): Promise<any> => {
  const correlationId = request?.correlationId || request?.correlation_id || 'unknown';
  console.log(JSON.stringify({ marker: '[FT_ACCESS_EXPORT_START]', correlationId: safeToken(correlationId, 'none'), timestamp: new Date().toISOString() }));
  try {
    // Which snapshot: an explicit id from the history list (must be a governance snapshot key), otherwise the latest.
    const requested = request?.payload?.snapshotId ?? request?.snapshotId;
    const meta: any = await readLive('ft:snapshot:last:v1');
    const key: string | null = typeof requested === 'string' && /^ft:snapshot:governance:\d+$/.test(requested) ? requested : (typeof meta?.snapshotId === 'string' && /^ft:snapshot:governance:\d+$/.test(meta.snapshotId) ? meta.snapshotId : null);
    if (!key) return { ok: false, status: 'FAILED', reasonCode: 'NO_SNAPSHOT', reason: 'No evidence snapshot exists yet. Select Refresh now to collect evidence first.' };
    const snapshot: any = await readLive(key);
    if (!snapshot) return { ok: false, status: 'FAILED', reasonCode: 'SNAPSHOT_NOT_FOUND', reason: 'The requested snapshot is no longer available.' };
    snapshot.snapshotId = key;
    const { buildPack } = await import('../export/evidencePack');
    let pack;
    try {
      pack = buildPack(snapshot, { generatedAtUtc: new Date().toISOString(), appVersion: BACKEND_APP_VERSION, buildSha: BACKEND_GIT_SHA_SHORT });
    } catch (e: any) {
      const msg = String(e?.message || e);
      const stale = /INCOMPLETE|PARTIAL|MISSING/.test(msg);
      return { ok: false, status: 'FAILED', reasonCode: stale ? 'SNAPSHOT_FORMAT_OUTDATED' : 'PACK_BUILD_FAILED', reason: stale ? 'This snapshot was collected by an earlier version and cannot be exported. Select Refresh now to collect a new snapshot.' : 'The evidence pack could not be built.' };
    }
    const zipSha256 = require('crypto').createHash('sha256').update(pack.zip).digest('hex');
    const createdAtUtc = new Date().toISOString();
    // Sanitised audit trail: hashes and sizes only, so a downloaded pack can be matched to this export. No evidence content is logged.
    console.log(JSON.stringify({ marker: '[FT_EVIDENCE_PACK_GENERATED]', correlationId: safeToken(correlationId, 'none'), snapshotKey: safeToken(key, 'none'), bytes: Number(pack.zip.length), zipSha256: safeToken(zipSha256, 'none'), evidenceSha256: safeToken(pack.evidenceHash, 'none'), files: Array.isArray(pack.manifest.files) ? Number(pack.manifest.files.length) : null, ts: safeToken(createdAtUtc, 'none') }));
    return {
      ok: true,
      status: 'SUCCESS',
      reasonCode: 'OK',
      canonicalHash: pack.evidenceHash,
      snapshotId: key,
      size: pack.zip.length,
      zipBase64: pack.zip.toString('base64'),
      zipHash: zipSha256.substring(0, 16),
      zipSha256,
      filename: `firsttry-evidence-pack-${String(pack.manifest.generatedAtUtc).replace(/[^0-9]/g, '').slice(0, 14)}.zip`,
      fileCount: pack.manifest.files.length + 1,
      createdAtUtc,
    };
  } catch (error: any) {
    const errorMsg = error?.message || String(error);
    console.error(JSON.stringify({ marker: '[FT_ACCESS_EXPORT_ERROR]', error: errorFields(error).errorClass }));
    throw failClosed('FT_RESOLVER_EXPORT_ACCESSPACK_FAILED', `Access pack export failed: ${errorMsg}`, error);
  }
};

/**
 * Build deterministic file collection for export
 * 
 * 7 files:
 * 1. manifest.json - Export metadata
 * 2. snapshot.json - Full canonical snapshot
 * 3. access-report.json - Human-readable findings
 * 4. risk-summary.json - Risk model breakdown
 * 5. report-executive.pdf - 1-page executive summary
 * 6. schema-version.txt - Export schema version
 * 7. verify.js - Offline verification script
 */
function buildExportFiles(snapshot: any, stats: Phase1StatsValidation): { [key: string]: string } {
  const files: { [key: string]: string } = {};

  // File 1: Manifest
  files['manifest.json'] = JSON.stringify({
    export_version: '1.0',
    export_schema: 'access-intelligence-v1.0',
    snapshot_canonical_hash: snapshot.canonicalHash,
    exported_at: new Date().toISOString(),
    site_id: snapshot.siteId,
  }, null, 2);

  // File 2: Canonical Snapshot (deterministic order)
  const canonicalSnapshot = {
    schemaVersion: snapshot.schemaVersion,
    buildShaShort: snapshot.buildShaShort,
    buildUtc: snapshot.buildUtc,
    siteId: snapshot.siteId,
    privilegeContext: snapshot.privilegeContext,
    ruleSetVersion: snapshot.ruleSetVersion,
    totals: snapshot.totals || {},
    exposure: snapshot.exposure || {},
    toxicFindings: snapshot.toxicFindings || [],
    riskModel: snapshot.riskModel || {},
    canonicalHash: snapshot.canonicalHash,
  };
  files['snapshot.json'] = JSON.stringify(canonicalSnapshot, null, 2);

  // File 3: Access Report (human readable) — v7.49: guarded reads from validated stats
  files['access-report.json'] = JSON.stringify({
    title: 'Jira Access Intelligence Report',
    generated: new Date().toISOString(),
    summary: {
      total_users: stats.totalUsers ?? 0,
      active_users: stats.activeUsers ?? 0,
      external_users: stats.externalUsers ?? 0,
    },
    findings: {
      global_admins: stats.globalAdminsCount ?? 0,
      public_projects: stats.publicProjectsCount ?? 0,
      toxic_findings: stats.toxicFindingsCount ?? 0,
    },
    risk_tier: computeRiskTier(stats.finalRiskScore ?? 0),
  }, null, 2);

  // File 4: Risk Summary — v7.49: guarded reads
  const riskModel = snapshot.riskModel && typeof snapshot.riskModel === 'object' ? snapshot.riskModel : {};
  files['risk-summary.json'] = JSON.stringify({
    risk_model_version: '1.0',
    final_risk_score: stats.finalRiskScore ?? 0,
    components: {
      admin_density: {
        value: typeof riskModel.adminDensity === 'number' ? riskModel.adminDensity : 0,
        max_weight: 0.4,
      },
      external_exposure: {
        value: typeof riskModel.externalExposureScore === 'number' ? riskModel.externalExposureScore : 0,
        max_weight: 0.3,
      },
      toxic_findings: {
        count: typeof riskModel.toxicHitCount === 'number' ? riskModel.toxicHitCount : 0,
        max_weight: 0.3,
      },
    },
  }, null, 2);

  // File 5: Executive PDF (placeholder - would call PDF generator)
  files['report-executive.pdf'] = generatePlaceholderPdf(snapshot, stats);

  // File 6: Schema version
  files['schema-version.txt'] = 'access-intelligence-export-v1.0';

  // File 7: Verify script
  files['verify.js'] = generateVerifyScript(snapshot.canonicalHash);

  return files;
}

/**
 * Build standards-compliant deterministic ZIP archive (PK header, STORE method 0, CRC-32).
 * v7.55: Replaces text-concatenation stub with real ZIP via makeDeterministicZip.
 * [FT_PROOF_BACKEND_ZIP_REAL] — real PK-header ZIP writer active
 */
function buildZipArchive(files: { [key: string]: string }): Buffer {
  const encoder = new TextEncoder();
  const zipInputFiles: ZipInputFile[] = Object.keys(files).map(name => ({
    path: name,
    bytes: encoder.encode(files[name]),
  }));
  const zipBytes = makeDeterministicZip(zipInputFiles);
  // Validate PK header before returning
  if (zipBytes.length < 4 || zipBytes[0] !== 0x50 || zipBytes[1] !== 0x4B || zipBytes[2] !== 0x03 || zipBytes[3] !== 0x04) {
    throw new Error('[FT_ZIP_HEADER_INVALID] ZIP output does not start with PK header — aborting export');
  }
  return Buffer.from(zipBytes);
}

/**
 * Generate placeholder PDF content — v7.49: guarded reads
 */
function generatePlaceholderPdf(snapshot: any, stats: Phase1StatsValidation): string {
  const riskTier = computeRiskTier(stats.finalRiskScore ?? 0);
  const totalUsersStr = stats.totalUsers ?? 0;
  const globalAdminsStr = stats.globalAdminsCount ?? 0;
  const publicProjectsStr = stats.publicProjectsCount ?? 0;
  const toxicFindingsStr = stats.toxicFindingsCount ?? 0;
  return `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Count 1 /Kids [3 0 R] >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>
endobj
4 0 obj
<< >>
stream
BT
/F1 24 Tf
50 700 Td
(Jira Access Intelligence - Executive Summary) Tj
0 -40 Td
/F1 12 Tf
(Risk Tier: ${riskTier}) Tj
0 -20 Td
(Total Users: ${totalUsersStr}) Tj
0 -20 Td
(Global Admins: ${globalAdminsStr}) Tj
0 -20 Td
(Public Projects: ${publicProjectsStr}) Tj
0 -20 Td
(Toxic Findings: ${toxicFindingsStr}) Tj
ET
endstream
endobj
xref
0 5
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000214 00000 n 
trailer
<< /Size 5 /Root 1 0 R >>
startxref
500
%%EOF`;
}

/**
 * Generate offline verification script
 */
function generateVerifyScript(snapshotHash: string): string {
  return `/**
 * Offline Verification Script
 * 
 * Usage: node verify.js snapshot.json
 * 
 * Verifies that snapshot.json has expected canonical hash: ${snapshotHash}
 */

const fs = require('fs');
const crypto = require('crypto');

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error('Usage: node verify.js <snapshot.json>');
  process.exit(1);
}

const snapshotFile = args[0];
const snapshotData = JSON.parse(fs.readFileSync(snapshotFile, 'utf8'));

// Compute canonical hash
// recursive key sort (the former array replacer dropped nested keys). NOTE: this generator (buildExportFiles) is NOT called by the live handler; the live pack is built by export/evidencePack.ts (verify.mjs).
const sortKeys = (x) => Array.isArray(x) ? x.map(sortKeys) : x && typeof x === 'object' ? Object.keys(x).sort().reduce((o, k) => { o[k] = sortKeys(x[k]); return o; }, {}) : x;
const canonicalString = JSON.stringify(sortKeys(snapshotData));
const computedHash = crypto.createHash('sha256').update(canonicalString).digest('hex').substring(0, 16);

console.log(\`Expected hash: ${snapshotHash}\`);
console.log(\`Computed hash: \${computedHash}\`);

if (computedHash === '${snapshotHash}') {
  console.log('✓ DIGEST MATCHES: internal consistency check only (not a signature, not independently authenticated)');
  process.exit(0);
} else {
  console.log('✗ FAILED: Snapshot has been modified');
  process.exit(1);
}
`;
}

/**
 * Compute risk tier from score
 */
function computeRiskTier(score: number): string {
  if (score > 0.7) return 'HIGH';
  if (score > 0.4) return 'MEDIUM';
  return 'LOW';
}
