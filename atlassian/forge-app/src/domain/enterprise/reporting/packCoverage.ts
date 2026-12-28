/**
 * Authenticated pack coverage manifest (R76 C2/C6; pure, no I/O, no clock). Format 6 = format 5 + `coverage-manifest.json` + `coverage-signature.json`.
 *
 * CANONICAL CHAIN ENTRY HASH (chainLink.entryHash, chainSegment[].chainHash; unchanged production formula of src/governance/hashChain.ts):
 *     entryHash = SHA-256( UTF-8( canonicalJson({ previousHash, snapshotPayload }) ) ), lowercase hex
 *     canonicalJson = JSON, object keys sorted recursively, no whitespace; previousHash = 64-hex hash of the predecessor entry (GENESIS = 64 zeros); snapshotHash = SHA-256(canonicalJson(snapshotPayload)).
 *   Domain separation is STRUCTURAL (the payload carries its `kind`, RUN_MANIFEST, and the run content hash); there is no byte prefix because the formula is the stored production one and
 *   changing it would invalidate every stored chain. A pack entry without its payload cannot have its entry hash recomputed (reported ENTRY_HASH_NOT_RECOMPUTABLE), only linked.
 *
 * WHAT THE MANIFEST DECLARES: every section of enterprise.json (and every dataset) as PRESENT | ABSENT | UNKNOWN with reason, count and content digest; the scope declaration; pinned ledger heads;
 * pending counts; and bindings to evidence.json, enterprise.json, the run content hash and the digest of every other file of the pack. It is signed (purpose 'pack-coverage-v1') AFTER filtering/redaction.
 * Removing a section and resealing manifest.json therefore contradicts the signed declaration; replacing the manifest invalidates the signature.
 * A signature never proves that the SOURCE collection was complete (SOURCE_COMPLETENESS: NOT_ESTABLISHED_BY_SIGNATURE).
 */
import { contentHashOf, HEX64 } from '../canonical';
import { signPackCoverage, verifyPackCoverage, type PurposeSignature, type PurposeVerdict } from '../signingPurpose';
import type { SigningEnvironment } from '../signingEnvironment';

export const COVERAGE_SCHEMA = 'ft.pack-coverage/1' as const;
export const COVERAGE_SIGNATURE_SCHEMA = 'ft.pack-coverage-signature/1' as const;
export const PACK_FORMAT_VERSION_6 = 6 as const;
export const COVERAGE_MANIFEST_PATH = 'coverage-manifest.json' as const;
export const COVERAGE_SIGNATURE_PATH = 'coverage-signature.json' as const;
export const GENESIS_PREVIOUS_HASH = '0'.repeat(64);
/** Sections every format 6 manifest MUST declare (datasets.<kind> entries are added per included dataset). */
export const REQUIRED_SECTION_IDS = ['evidence', 'reviewScope', 'policyVersions', 'decisions', 'approvals', 'exceptions', 'remediation', 'verificationOutcomes', 'remediationHistory', 'auditExcerpt', 'chainLink', 'chainSegment'] as const;
/** The sentence a pack carries (coverage manifest reason, README, report) and the screen shows when the comparison with the previous run was chosen but the two runs are too large to compare in one export. */
export const COMPARISON_NOT_INCLUDED = 'Comparison with the previous run: not included. The two runs are too large to compare in one export. This does not mean that nothing changed.' as const;
export const OPTIONAL_SECTION_IDS = ['periodCoverage', 'driftEvidence'] as const;
export const SOURCE_COMPLETENESS = 'NOT_ESTABLISHED_BY_SIGNATURE' as const;

export type SectionStatus = 'PRESENT' | 'ABSENT' | 'UNKNOWN';
export interface SectionDeclaration { id: string; status: SectionStatus; reason: string; count: number; digest: string | null }
export interface ScopeDeclaration { classes: readonly string[]; projectIds: readonly string[] | 'ALL'; campaignIds: readonly string[] | 'ALL'; viewerRestricted: boolean; delegationRef: unknown | null; /** R76H: environment of the signing key (staging | production); inside the signed scope digest. Absent on packs made before R76H. */ signingEnvironment?: SigningEnvironment }
export interface PinnedHead { ledger: string; head: string | null; count: number }
export interface PendingCounts { auditPending: number | null; migrationPending: number | null }
export interface CoverageSnapshot { pinnedHeads: readonly PinnedHead[]; pending: PendingCounts }
export interface SectionOverride { status: 'ABSENT' | 'UNKNOWN'; reason: string }
export interface PackCoverageInput {
  /** Opaque digest of the installation identity (the caller derives it; never an account id or site URL). */
  installationDigest: string;
  scope: ScopeDeclaration;
  snapshot: CoverageSnapshot;
  /** Sections the exporter knows to be absent/unknown for a stated reason (e.g. NOT_AUTHORISED, OUT_OF_SCOPE). Their content is then NOT in enterprise.json. */
  overrides?: Readonly<Record<string, SectionOverride>>;
  /** Signs manifestDigest/scopeDigest (synchronous: the key material is loaded by the caller). null = no signing key: the pack is declared UNSIGNED with a reason. */
  sign: ((manifestDigest: string, scopeDigest: string) => PurposeSignature) | null;
  unsignedReason?: string;
  /** Static reason codes for sections that are PRESENT but PARTIAL in a stated way (for example AUDIT_PERSISTED_FROM_FEATURE_ENABLE_HISTORICAL_GAP). They are inside the signed manifest; the verifier treats the reason as an opaque string. */
  reasons?: Readonly<Record<string, string>>;
}

const HEX = (s: unknown): s is string => typeof s === 'string' && HEX64.test(s);
export const scopeDigestOf = (installationDigest: string, scope: ScopeDeclaration): string => contentHashOf({ kind: 'ft.pack-scope/1', installationDigest, scope: normaliseScope(scope) });
export const manifestDigestOf = (manifest: unknown): string => contentHashOf(manifest);
export const normaliseScope = (s: ScopeDeclaration) => ({ classes: [...s.classes].sort(), projectIds: s.projectIds === 'ALL' ? 'ALL' : [...s.projectIds].sort(), campaignIds: s.campaignIds === 'ALL' ? 'ALL' : [...s.campaignIds].sort(), viewerRestricted: !!s.viewerRestricted, delegationRef: s.delegationRef ?? null, ...(s.signingEnvironment ? { signingEnvironment: s.signingEnvironment } : {}) });
/** The canonical entry hash (see header). */
export const entryHashOf = (previousHash: string, snapshotPayload: unknown): string => contentHashOf({ previousHash, snapshotPayload });

export interface ChainSegmentEntry { chainIndex: number; previousHash: string; snapshotHash: string; chainHash: string; snapshotPayload?: unknown }
export interface ChainSegmentInput { entries: readonly ChainSegmentEntry[]; declaredHeadIndex: number; declaredHeadHash: string; declaredCount: number; startsAtGenesis: boolean }

const countOf = (id: string, v: any): number => {
  if (Array.isArray(v)) return v.length;
  if (id === 'auditExcerpt') return Array.isArray(v?.entries) ? v.entries.length : 0;
  if (id === 'remediationHistory') return Number.isInteger(v?.totals?.items) ? v.totals.items : 0;
  if (id === 'chainSegment') return Array.isArray(v?.entries) ? v.entries.length : 0;
  if (id === 'reviewScope') return Array.isArray(v?.campaignRecordIds) ? v.campaignRecordIds.length : 0;
  return v === null || v === undefined ? 0 : 1;
};

/** Section declarations from the FINAL enterprise section (the same object that is written to enterprise.json). */
export function declareSections(section: any, evidenceHash: string, overrides: PackCoverageInput['overrides'] = {}, reasons: PackCoverageInput['reasons'] = {}): SectionDeclaration[] {
  const out: SectionDeclaration[] = [{ id: 'evidence', status: 'PRESENT', reason: 'PRESENT', count: 1, digest: evidenceHash }];
  const keyOf = (id: string): string => id;
  for (const id of REQUIRED_SECTION_IDS.filter((x) => x !== 'evidence')) {
    const v = section[keyOf(id)]; const ov = overrides[id];
    if (ov) { out.push({ id, status: ov.status, reason: ov.reason, count: 0, digest: null }); continue; }
    if (v === undefined || v === null) out.push({ id, status: 'ABSENT', reason: id === 'remediationHistory' ? 'NOT_INCLUDED_IN_THIS_EXPORT' : 'NOT_RECORDED_FOR_THIS_RUN', count: 0, digest: null });
    else out.push({ id, status: 'PRESENT', reason: /^[A-Z0-9_]{1,80}$/.test(reasons[id] ?? '') ? (reasons[id] as string) : 'PRESENT', count: countOf(id, v), digest: contentHashOf(v) });
  }
  // Sections the owner can CHOOSE (period coverage, drift evidence) are declared when they are in the pack AND when they were chosen but could not be built (ABSENT with the reason): never silently missing
  for (const id of OPTIONAL_SECTION_IDS) {
    const v = section[id]; const ov = overrides[id];
    if (ov) out.push({ id, status: ov.status, reason: ov.reason, count: 0, digest: null });
    else if (v !== undefined && v !== null) out.push({ id, status: 'PRESENT', reason: 'PRESENT', count: countOf(id, v), digest: contentHashOf(v) });
  }
  for (const d of [...(section.datasets ?? [])].sort((a: any, b: any) => (a.kind < b.kind ? -1 : 1))) out.push({ id: `datasets.${d.kind}`, status: 'PRESENT', reason: 'PRESENT', count: d.totalCount, digest: d.datasetHash });
  return out;
}

export const filesDigestOf = (files: ReadonlyArray<{ path: string; bytes: number; sha256: string }>): string =>
  contentHashOf({ kind: 'ft.pack-files/1', files: files.filter((f) => f.path !== COVERAGE_MANIFEST_PATH && f.path !== COVERAGE_SIGNATURE_PATH && f.path !== 'manifest.json').map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256 })).sort((a, b) => (a.path < b.path ? -1 : 1)) });

export function buildCoverageManifest(i: { input: PackCoverageInput; section: any; evidenceHash: string; enterpriseHash: string; runContentHash: string; generatedAtUtc: string; files: ReadonlyArray<{ path: string; bytes: number; sha256: string }> }) {
  const { input } = i;
  const heads = [...input.snapshot.pinnedHeads].map((h) => ({ ledger: h.ledger, head: h.head, count: h.count })).sort((a, b) => (a.ledger < b.ledger ? -1 : 1));
  return {
    schema: COVERAGE_SCHEMA, formatVersion: PACK_FORMAT_VERSION_6, generatedAtUtc: i.generatedAtUtc,
    scope: { installationDigest: input.installationDigest, declaration: normaliseScope(input.scope) }, scopeDigest: scopeDigestOf(input.installationDigest, input.scope),
    bindings: { evidenceCanonicalSha256: i.evidenceHash, enterpriseCanonicalSha256: i.enterpriseHash, runContentSha256: i.runContentHash, filesDigest: filesDigestOf(i.files) },
    sections: declareSections(i.section, i.evidenceHash, input.overrides, input.reasons),
    pending: { auditPending: input.snapshot.pending.auditPending, migrationPending: input.snapshot.pending.migrationPending },
    pinnedHeads: heads,
    sourceCompleteness: SOURCE_COMPLETENESS,
  };
}

export function buildCoverageSignatureFile(manifest: { scopeDigest: string }, input: PackCoverageInput) {
  const manifestDigest = manifestDigestOf(manifest);
  if (!input.sign) return { schema: COVERAGE_SIGNATURE_SCHEMA, status: 'UNSIGNED' as const, reason: input.unsignedReason ?? 'SIGNING_KEY_UNAVAILABLE', formatVersion: PACK_FORMAT_VERSION_6, scopeDigest: manifest.scopeDigest, manifestDigest };
  const signature = input.sign(manifestDigest, manifest.scopeDigest);
  return { schema: COVERAGE_SIGNATURE_SCHEMA, status: 'SIGNED' as const, purpose: 'pack-coverage-v1' as const, formatVersion: PACK_FORMAT_VERSION_6, scopeDigest: manifest.scopeDigest, manifestDigest, signature };
}

export { signPackCoverage, verifyPackCoverage };
export type { PurposeVerdict };

// ---- key history verdicts (C6.4) --------------------------------------------------------------------------------------------------------------------------
export interface KeyHistoryEntry { keyId: string; fingerprint: string; generation: number; activatedAtUtc: string; retiredAtUtc: string | null; revokedAtUtc: string | null; revocationReason: string | null; revocationStrict: boolean; /** R76H: environment label of the key (absent on entries recorded before R76H). */ environment?: SigningEnvironment }
export type KeyStanding = 'KEY_NOT_REVOKED' | 'VERIFIED_BUT_KEY_LATER_REVOKED' | 'KEY_REVOKED' | 'KEY_UNKNOWN_IN_HISTORY';
/** A pack signed at/after the revocation instant fails; before it is VERIFIED_BUT_KEY_LATER_REVOKED (always KEY_REVOKED for a strict/compromise revocation). signedAtUtc is signer-asserted: only strict revocation excludes back-dating. */
export function keyStanding(keyId: string, signedAtUtc: string, history: readonly KeyHistoryEntry[] | null): { standing: KeyStanding; revokedAtUtc: string | null } {
  if (!history) return { standing: 'KEY_NOT_REVOKED', revokedAtUtc: null };
  const e = history.find((h) => h.keyId === keyId);
  if (!e) return { standing: 'KEY_UNKNOWN_IN_HISTORY', revokedAtUtc: null };
  if (!e.revokedAtUtc) return { standing: 'KEY_NOT_REVOKED', revokedAtUtc: null };
  const at = Date.parse(e.revokedAtUtc), s = Date.parse(signedAtUtc);
  if (e.revocationStrict || !Number.isFinite(s) || s >= at) return { standing: 'KEY_REVOKED', revokedAtUtc: e.revokedAtUtc };
  return { standing: 'VERIFIED_BUT_KEY_LATER_REVOKED', revokedAtUtc: e.revokedAtUtc };
}
export const isHex = HEX;
