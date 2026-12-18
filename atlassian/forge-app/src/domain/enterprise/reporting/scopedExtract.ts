/**
 * Scoped extract (R76 G20): what a DELEGATED exporter receives. It is NOT an evidence pack v5 (the pack is monolithic and installation-wide, so it can never be filtered per scope);
 * it is a deterministic, hash-planned set of files built ONLY from the in-scope records (exportScope.ts ScopeFilter runs before any count or digest), with a coverage manifest that
 * declares every section as PRESENT / ABSENT / UNKNOWN with a static reason. Pure: no I/O, no clock. Actors are never included (no label, no pseudonym).
 * Statement carried in the extract: filtered to the grant scope; not proof of completeness; no authenticity claim (PACKINTEG's signature, when present, covers the manifest digest).
 */
import { canonicalJson, sha256Hex } from '../canonical';
import { sha256 } from '../../../export/evidencePack';
import type { GovernanceRecord } from '../governanceRecord';
import type { AuditEvent } from '../sharedContracts';
import { buildCoverageManifest, createScopeFilter, type ExportScope, type PinnedHeads, type RecordAttribution, type ScopedCoverageManifest, type SectionDeclaration } from '../exportScope';
import { packPages } from './exportProtocol';
import { EXPORT_NOTICE, EXPORT_PAGE_RAW_BYTES_MAX, EXPORT_PLAN_SCHEMA, EXPORT_MAX_PAGES, packDescriptor, planDescriptor, type ExportFilePlan, type ExportPlan } from './exportPlan';

export const SCOPED_EXTRACT_SCHEMA = 'firsttry-scoped-extract/1';
export const SCOPED_EXTRACT_STATEMENT = 'Scoped extract for delegated access: it contains only the records inside the grant scope declared in coverage-manifest.json. It is not an evidence pack, does not state that every in-scope record exists in it, and does not prove authorship or any compliance status.';
export interface ScopedSources {
  readonly decisions: readonly GovernanceRecord[] | null; readonly approvals: readonly GovernanceRecord[] | null; readonly exceptions: readonly GovernanceRecord[] | null;
  readonly verifications: readonly GovernanceRecord[] | null; readonly remediation: readonly GovernanceRecord[] | null;
  readonly audit: readonly AuditEvent[] | null;
  /** Installation-wide snapshot evidence document (delivered only for a scope without project/campaign restriction), or null when unavailable. */
  readonly snapshotEvidence: unknown | null;
  /** Non-identifying run reference of the exportable run. */
  readonly packInventory: { readonly exportableRunRef: string | null } | null;
  readonly generatedAtUtc: string;
}
const recAttr = (r: GovernanceRecord): RecordAttribution => {
  const p = r.payload as Record<string, unknown>; const c = p.campaignId ?? (p.campaign && typeof p.campaign === 'object' ? (p.campaign as Record<string, unknown>).recordId : null);
  return { projectId: typeof p.projectId === 'string' ? p.projectId : null, campaignId: typeof c === 'string' ? c : null };
};
const evAttr = (_e: AuditEvent): RecordAttribution => ({ projectId: null, campaignId: null });   // an audit event has no verifiable project/campaign attribution: excluded under a restricted scope
const publicRecord = (r: GovernanceRecord) => ({ schemaVersion: r.schemaVersion, kind: r.kind, recordId: r.recordId, createdAtUtc: r.createdAtUtc, supersedes: r.supersedes, payload: r.payload, contentHash: r.contentHash });
const publicEvent = (e: AuditEvent) => ({ eventId: e.eventId, occurredAtUtc: e.occurredAtUtc, kind: e.kind, capability: e.capability, outcome: e.outcome, subjectRef: e.subjectRef, evidenceContentHash: e.evidenceContentHash, reasonCode: e.reasonCode });

export interface ScopedExtract { readonly files: Readonly<Record<string, Buffer>>; readonly manifest: ScopedCoverageManifest }
export function buildScopedExtract(scope: ExportScope, src: ScopedSources): ScopedExtract {
  const f = createScopeFilter(scope); const decl: SectionDeclaration[] = []; const body: Record<string, unknown> = {};
  const recs = (name: string, cls: 'AUDIT_HISTORY' | 'REMEDIATION_HISTORY', list: readonly GovernanceRecord[] | null) => { const s = f.section(name, cls, list, recAttr); decl.push(s.declaration); if (s.declaration.status === 'PRESENT') body[name] = s.records.map(publicRecord); };
  recs('decisions', 'AUDIT_HISTORY', src.decisions); recs('approvals', 'AUDIT_HISTORY', src.approvals); recs('exceptions', 'AUDIT_HISTORY', src.exceptions); recs('verificationOutcomes', 'AUDIT_HISTORY', src.verifications);
  recs('remediation', 'REMEDIATION_HISTORY', src.remediation);
  const a = f.section('auditExcerpt', 'AUDIT_HISTORY', src.audit, evAttr); decl.push(a.declaration); if (a.declaration.status === 'PRESENT') body.auditExcerpt = a.records.map(publicEvent);
  decl.push(f.section('remediationHistory', 'REMEDIATION_HISTORY', null, recAttr, { viewerAuthorisedRequired: true, viewerAuthorisedAvailable: false }).declaration);   // no viewer-authorised Jira access: UNKNOWN, never an empty section
  const snap = f.wholeSection('snapshotEvidence', 'SNAPSHOTS', src.snapshotEvidence); decl.push(snap.declaration); if (snap.declaration.status === 'PRESENT') body.snapshotEvidence = snap.value;
  const inv = f.runLevel('packInventory', 'PACKS', src.packInventory); decl.push(inv.declaration); if (inv.declaration.status === 'PRESENT') body.packInventory = inv.value;
  const heads: Record<string, string | null> = {}; for (const d of decl) heads[d.section] = d.contentDigest;
  const manifest = buildCoverageManifest(scope, decl, { generatedAtUtc: src.generatedAtUtc, heads } as PinnedHeads);
  const main = { schema: SCOPED_EXTRACT_SCHEMA, generatedAtUtc: src.generatedAtUtc, statement: SCOPED_EXTRACT_STATEMENT, scopeDigest: manifest.scopeDigest, manifestDigest: manifest.manifestDigest, sections: body };
  const files: Record<string, Buffer> = {
    'README.txt': Buffer.from(`${SCOPED_EXTRACT_STATEMENT}\nCheck coverage-manifest.json first: a section marked ABSENT or UNKNOWN was not delivered, which says nothing about whether such records exist.\n`, 'utf8'),
    'coverage-manifest.json': Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'),
    'scoped-extract.json': Buffer.from(canonicalJson(main) + '\n', 'utf8'),
  };
  return { files: Object.freeze(files), manifest };
}

export function planScopedExtract(x: ScopedExtract, max: number = EXPORT_PAGE_RAW_BYTES_MAX): { ok: true; plan: ExportPlan } | { ok: false; code: 'EXPORT_TOO_LARGE' } {
  const files: ExportFilePlan[] = Object.keys(x.files).sort().map((path) => ({ path, bytes: x.files[path].length, sha256: sha256(x.files[path]) }));
  const pages = packPages(files, (path, off, len) => sha256(x.files[path].subarray(off, off + len)), max);
  if (pages.length > EXPORT_MAX_PAGES) return { ok: false, code: 'EXPORT_TOO_LARGE' };
  const packFilesHash = sha256Hex(packDescriptor(files));
  const planHash = sha256Hex(planDescriptor(packFilesHash, pages.map((p) => p.pageHash), max));
  return { ok: true, plan: { schema: EXPORT_PLAN_SCHEMA, exportId: planHash.slice(0, 32), packFormat: 'SCOPED_EXTRACT_1', pageMaxRawBytes: max, generatedAtUtc: x.manifest.pinned.generatedAtUtc, runContentSha256: x.manifest.manifestDigest,
    manifest: x.manifest, files, pages, totalBytes: files.reduce((a, f) => a + f.bytes, 0), packFilesHash, planHash, notice: `${EXPORT_NOTICE} ${SCOPED_EXTRACT_STATEMENT}` } };
}
