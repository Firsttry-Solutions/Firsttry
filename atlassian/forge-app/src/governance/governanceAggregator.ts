/**
 * Enterprise Governance Aggregator — ECL Enterprise Hardening
 *
 * Backend resolver handler: aggregates all ECL engines into a single
 * governance state payload for the UI.
 *
 * Invoked via: invoke('ft_getEnterpriseGovernanceState_v1')
 *
 * Runs all engines in sequence:
 * 1. Migration guard (halt if legacy keys detected)
 * 2. Read hash chain
 * 3. Read baseline
 * 4. Read attestation ledger
 * 5. Compute drift
 * 6. Compute risk posture
 * 7. Evaluate controls
 * 8. Build export payload
 *
 * If ANY engine throws → propagate error (UI renders fail-closed).
 *
 * // FT_ECL_ENGINE: GOVERNANCE_AGGREGATOR_V1
 */

// FT_ECL_ENGINE: GOVERNANCE_AGGREGATOR_V1

import { runMigrationGuard } from '../governance/migrationGuard';
import { readChain, getLastChainEntry } from '../governance/hashChain';
import { readBaseline } from '../governance/baselineVersion';
import { verifyChainLinks } from '../governance/hashChain';
import { readLedger } from '../review/attestationLedger';
import { evaluateControls, ControlMappingResult } from '../compliance/controlMapping';
import { computeRiskPosture, RiskPostureResult } from '../governance/riskPosture';
import { buildExportPayload, ExportPayload } from '../governance/exportPipeline';
import { BACKEND_GIT_SHA_SHORT, BACKEND_BUILD_TIME_UTC } from '../build/buildIdentityBackend.gen';
import { SNAPSHOT_SCHEMA_VERSION, RULESET_VERSION } from '../governance/snapshotSchema';
import { Clock, SystemClock } from '../shared/clock';

/** Resolved governance state returned to UI */
export interface EnterpriseGovernanceState {
  readonly marker: 'FT_ECL_ENTERPRISE_STATE_V1';
  readonly ok: boolean;
  readonly status?: string;    // 'NOT_AVAILABLE' when no governance data exists yet
  readonly reason?: string;    // 'NO_ENTERPRISE_STATE' for fresh install
  readonly generatedUtc: string;
  readonly available: boolean;
  readonly migrationRequired: boolean;
  readonly ecl: {
    readonly ECL1: { readonly pass: boolean; readonly reason: string; readonly status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    readonly ECL2: { readonly pass: boolean; readonly reason: string; readonly status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    readonly ECL3: { readonly pass: boolean; readonly reason: string; readonly status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    readonly ECL4: { readonly pass: boolean; readonly reason: string; readonly status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    readonly ECL5: { readonly pass: boolean; readonly reason: string; readonly status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    readonly ECL6: { readonly pass: boolean; readonly reason: string; readonly status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    readonly ECL7: { readonly pass: boolean; readonly reason: string; readonly status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
    readonly ECL8: { readonly pass: boolean; readonly reason: string; readonly status?: 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR' };
  };
  readonly proofs: {
    readonly snapshotKind: 'SEED' | 'GOVERNANCE' | 'UNKNOWN';
    readonly exportEligible: boolean;
    readonly exportReasonCode: string;
    readonly chainHeadSha256: string | null;
    readonly chainLength: number | null;
    readonly chainVerified: boolean | null;
    readonly baselineVersion: string | null;
    readonly driftLastScanUtc: string | null;
    readonly driftRiskBand: 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';
    readonly attestationCount: number | null;
    readonly lastAttestedUtc: string | null;
  };
  readonly chainLength: number;
  readonly lastChainIndex: number | null;
  readonly lastSnapshotHash: string | null;
  readonly lastChainHash: string | null;
  readonly baselineVersion: number | null;
  readonly baselineSnapshotHash: string | null;
  readonly ledgerSealed: boolean;
  readonly attestationCount: number;
  readonly sealHash: string | null;
  readonly controlMapping: ControlMappingResult | null;
  readonly riskPosture: RiskPostureResult | null;
  readonly exportPayload: ExportPayload | null;
  readonly schemaVersion: string;
  readonly ruleSetVersion: string;
  readonly resolvedUtc: string;
  readonly buildShaShort: string;
  readonly buildUtc: string;
}

/**
 * Aggregate all ECL enterprise governance engines.
 *
 * @returns EnterpriseGovernanceState — complete governance state for UI rendering
 * @throws {Error} if any engine fails (UI must render fail-closed)
 */
export async function aggregateGovernanceState(clock: Clock = SystemClock): Promise<EnterpriseGovernanceState> {
  const resolvedUtc = clock.nowISO();

  // Step 1: Migration guard — halt if legacy keys detected
  await runMigrationGuard();

  // Step 2: Read hash chain
  const chainState = await readChain();
  const lastEntry = chainState && chainState.chain.length > 0
    ? chainState.chain[chainState.chain.length - 1]
    : null;

  // Step 3: Read baseline
  const baseline = await readBaseline();

  // EDIT 3: If no governance data exists yet (fresh install / no evidence generated),
  // return ok:true + NOT_AVAILABLE instead of propagating ok:false to the UI.
  // Fail-closed ONLY for malformed/corrupt payloads.
  if ((!chainState || chainState.chain.length === 0) && baseline === null) {
    console.log('[FT_PROOF_ENTERPRISE_STATE_NOT_AVAILABLE]');
    return {
      marker: 'FT_ECL_ENTERPRISE_STATE_V1',
      ok: true,
      status: 'NOT_AVAILABLE',
      reason: 'NO_ENTERPRISE_STATE',
      generatedUtc: resolvedUtc,
      available: false,
      migrationRequired: false,
      ecl: {
        ECL1: { pass: false, status: 'NOT_READY', reason: 'NOT_READY:no chain entries' },
        ECL2: { pass: false, status: 'NOT_READY', reason: 'NOT_READY:no baseline' },
        ECL3: { pass: false, status: 'NOT_READY', reason: 'NOT_READY:requires baseline and chain' },
        ECL4: { pass: false, status: 'NOT_READY', reason: 'NOT_READY:requires drift evaluation' },
        ECL5: { pass: false, status: 'NOT_READY', reason: 'NOT_READY:requires drift evaluation' },
        ECL6: { pass: false, status: 'NOT_READY', reason: 'NOT_READY:ledger empty' },
        ECL7: { pass: false, status: 'NOT_READY', reason: 'NOT_READY:requires baseline and chain' },
        ECL8: { pass: false, status: 'NOT_READY', reason: 'NOT_READY:no chain or baseline' },
      },
      proofs: {
        snapshotKind: 'SEED',
        exportEligible: false,
        exportReasonCode: 'NO_ENTERPRISE_STATE',
        chainHeadSha256: null,
        chainLength: 0,
        chainVerified: null,
        baselineVersion: null,
        driftLastScanUtc: null,
        driftRiskBand: 'UNKNOWN',
        attestationCount: 0,
        lastAttestedUtc: null,
      },
      chainLength: 0,
      lastChainIndex: null,
      lastSnapshotHash: null,
      lastChainHash: null,
      baselineVersion: null,
      baselineSnapshotHash: null,
      ledgerSealed: false,
      attestationCount: 0,
      sealHash: null,
      controlMapping: null,
      riskPosture: null,
      exportPayload: null,
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      ruleSetVersion: RULESET_VERSION,
      resolvedUtc,
      buildShaShort: BACKEND_GIT_SHA_SHORT,
      buildUtc: BACKEND_BUILD_TIME_UTC,
    };
  }

  // Step 4: Read attestation ledger
  const ledger = await readLedger();

  // Control mapping, risk posture, and export require drift analysis.
  // Drift analysis requires both a current snapshot and a baseline snapshot.
  // Without live snapshot data available in this resolver, we provide the
  // structural governance state and mark controls as unavailable if no
  // baseline/chain is present.
  const controlMapping: ControlMappingResult | null = null;
  const riskPosture: RiskPostureResult | null = null;
  const exportPayload: ExportPayload | null = null;

  // No drift analysis, control mapping, risk posture or export payload is derived here. Baseline comparison of snapshot payloads is not
  // implemented in this build, so building them from a placeholder 'no drift' result would present an unperformed check as a clean result.
  // They stay null; the controls that depend on them are reported NOT_EVALUATED / NOT_READY.

  const hasDrift = false; // drift evaluation is not performed in this build

  // ================================================================
  // ECL 1→8 Scoreboard — deterministic from available stored data
  // ================================================================
  const chainLength = chainState ? chainState.chain.length : 0;

  const link = verifyChainLinks(chainState as any);
  type EclStatus = 'PASS' | 'FAIL' | 'NOT_READY' | 'NOT_EVALUATED' | 'ERROR';
  const mk = (status: EclStatus, reason: string) => ({ pass: status === 'PASS', status, reason });
  const ecl = {
    ECL1: chainLength > 0
      ? mk('PASS', `Chain has ${chainLength} entr${chainLength === 1 ? 'y' : 'ies'}`)
      : mk('NOT_READY', 'NOT_READY:no chain entries — run an access review to persist the first snapshot'),
    ECL2: baseline !== null
      ? mk('PASS', `Baseline v${baseline.baselineVersion} established`)
      : mk('NOT_READY', 'NOT_READY:baseline not set — a baseline can only be set from a sealed review, and review sealing is not available in this release'),
    ECL3: baseline === null
      ? mk('NOT_READY', 'NOT_READY:drift evaluation needs a baseline, which is not set')
      : mk('NOT_EVALUATED', 'NOT_EVALUATED:baseline comparison of snapshot payloads is not performed in this release'),
    ECL4: mk('NOT_READY', 'NOT_READY:risk posture requires drift evaluation, which has not been performed'),
    ECL5: mk('NOT_READY', 'NOT_READY:control mapping requires drift evaluation, which has not been performed'),
    ECL6: ledger.sealed
      ? mk('PASS', 'Attestation ledger sealed')
      : mk('NOT_READY', 'NOT_READY:ledger not sealed — attestation and sealing are not available in this release'),
    ECL7: mk('NOT_READY', 'NOT_READY:attested export requires drift evaluation and a sealed ledger'),
    ECL8: chainLength === 0
      ? mk('NOT_READY', 'NOT_READY:no chain to verify')
      : link.verified === true
        ? mk('PASS', `Chain links verified (${link.length} entr${link.length === 1 ? 'y' : 'ies'}); payload hashes are not re-derived`)
        : mk('FAIL', `Chain link verification FAILED: ${link.failure}`),
  } as const;

  // ================================================================
  // Core Proofs shape
  // ================================================================
  function mapDriftRiskBand(posture: string | undefined): 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN' {
    if (!posture) return 'UNKNOWN';
    if (posture === 'LOW')  return 'LOW';
    if (posture === 'MEDIUM') return 'MEDIUM';
    if (posture === 'HIGH' || posture === 'CRITICAL') return 'HIGH';
    return 'UNKNOWN';
  }

  const exportEligible = exportPayload !== null && ledger.sealed;
  let exportReasonCode = 'ELIGIBLE';
  if (exportPayload === null && !ledger.sealed) exportReasonCode = 'NO_EXPORT_PAYLOAD,LEDGER_NOT_SEALED';
  else if (exportPayload === null) exportReasonCode = 'NO_EXPORT_PAYLOAD';
  else if (!ledger.sealed) exportReasonCode = 'LEDGER_NOT_SEALED';

  const lastAttestation = ledger.attestations.length > 0
    ? ledger.attestations[ledger.attestations.length - 1]
    : null;

  const proofs = {
    snapshotKind: chainLength > 0 ? ('GOVERNANCE' as const) : ('SEED' as const),
    exportEligible,
    exportReasonCode,
    chainHeadSha256: lastEntry ? lastEntry.snapshotHash : null,
    chainLength,
    chainVerified: chainLength > 0 ? link.verified : null,
    baselineVersion: baseline ? String(baseline.baselineVersion) : null,
    driftLastScanUtc: hasDrift ? resolvedUtc : null,
    driftRiskBand: mapDriftRiskBand(riskPosture?.posture),
    attestationCount: ledger.attestations.length,
    lastAttestedUtc: lastAttestation ? lastAttestation.attestedUtc : null,
  };

  // ok = true means the resolver ran successfully and returned a well-formed state.
  // Individual control pass/fail is in the ecl object — UI renders those as rows.
  // ok = false is reserved for REAL system faults (exceptions, schema corruption).

  return {
    marker: 'FT_ECL_ENTERPRISE_STATE_V1',
    ok: true,
    generatedUtc: resolvedUtc,
    available: true,
    migrationRequired: false,
    ecl,
    proofs,
    chainLength: chainState ? chainState.chain.length : 0,
    lastChainIndex: lastEntry ? lastEntry.chainIndex : null,
    lastSnapshotHash: lastEntry ? lastEntry.snapshotHash : null,
    lastChainHash: lastEntry ? lastEntry.chainHash : null,
    baselineVersion: baseline ? baseline.baselineVersion : null,
    baselineSnapshotHash: baseline ? baseline.snapshotHash : null,
    ledgerSealed: ledger.sealed,
    attestationCount: ledger.attestations.length,
    sealHash: ledger.sealHash,
    controlMapping,
    riskPosture,
    exportPayload,
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    ruleSetVersion: RULESET_VERSION,
    resolvedUtc,
    buildShaShort: BACKEND_GIT_SHA_SHORT,
    buildUtc: BACKEND_BUILD_TIME_UTC,
  };
}

// FT_ECL_ENGINE: GOVERNANCE_AGGREGATOR_V1 END
