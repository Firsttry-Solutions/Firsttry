#!/usr/bin/env node
// FirstTry Evidence Pack offline verifier (format firsttry-evidence-pack/2, /3, /4 and /5). Node 18+, no dependencies.
// Formats 2 and 3 (earlier releases) are verified exactly as before. Format 4 replaces the asserted completeness flags with per-dataset coverage states.
// Usage: node verify.mjs <evidence-pack.zip>      Exit 0 = INTEGRITY_VERIFIED, 1 = verification failed, 2 = usage error.
// Format 5 is additive over format 4 (same files and checks) and adds enterprise.json plus chunked dataset files, verified as described in verifyEnterprise().
// Verifies INTEGRITY and INTERNAL CONSISTENCY only (files present, listed, unmodified, mutually consistent). It does not prove authorship, authenticity or origin, and it is not a regulatory or compliance certification.
import { readFileSync } from 'node:fs';
import { createHash, createPublicKey, verify as edVerify } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

const EXPECTED_V2 = ['README.txt', 'evidence.json', 'manifest.json', 'report.pdf', 'verify.mjs'];
const EXPECTED_V3 = ['README.txt', 'evidence.json', 'findings.csv', 'group_project_access.csv', 'manifest.json', 'project_access.csv', 'report.pdf', 'verify.mjs'];
const EXPECTED_V4 = [...EXPECTED_V3, 'coverage.csv'].sort();
const EXPECTED_V5_BASE = [...EXPECTED_V4, 'enterprise.json'].sort();
const SCHEMA = { 2: 'firsttry-evidence/2', 3: 'firsttry-evidence/3', 4: 'firsttry-evidence/4', 5: 'firsttry-evidence/5', 6: 'firsttry-evidence/5' };
const COVERAGE_STATES = ['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED'];
const COVERAGE_RANK = { COMPLETE: 0, PARTIAL: 1, UNKNOWN: 2, FAILED: 3 };
const COVERAGE_DATASETS = ['accounts', 'projects', 'projectSchemeMapping', 'projectRoles', 'permissionSchemes'];
const GRANT_STATUS = ['EVALUATED', 'PARTIAL', 'NOT_EVALUATED'];
const csvRows = (b) => { const t = b.toString('utf8'); return t.length === 0 ? -1 : t.split('\r\n').filter((x, i, a) => !(i === a.length - 1 && x === '')).length - 1; };
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const canonicalJson = (v) => { const sort = (x) => Array.isArray(x) ? x.map(sort) : x && typeof x === 'object' ? Object.keys(x).sort().reduce((o, k) => { o[k] = sort(x[k]); return o; }, {}) : x; return JSON.stringify(sort(v)); };
const crcTable = (() => { const t = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let j = 0; j < 8; j++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };


// CSV semantics: the three CSV files are regenerated from evidence.json with the documented encoding (RFC 4180, CRLF, line breaks in cells replaced by a space,
// cells starting with = + - @ or tab prefixed by an apostrophe) and compared byte for byte. A CSV that was edited and re-hashed in the manifest is rejected.
const csvCell = (v) => { let t = String(v).replace(/[\r\n]+/g, ' '); if (/^[=+\-@\t]/.test(t)) t = "'" + t; return /[",]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
const csvText = (header, rows) => [header, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
// Row appended to findings.csv (format 4) whenever coverage is not COMPLETE. Identical to coverageNoticeRow() in the producer.
export function coverageNoticeRow(cov) {
  if (cov.overall === 'COMPLETE') return null;
  return [cov.legacy ? 'COVERAGE_LEGACY_ASSERTED' : 'COVERAGE_NOT_COMPLETE', 'NOTICE', 'Coverage is not complete', `Coverage state: ${cov.overall}. ${cov.legacy ? cov.statement : 'See coverage.csv for the datasets that were not read.'}`, '', 'An empty or short findings list is not an all-clear for datasets that were not read.', 'coverage.csv', '', 'Read coverage.csv and the coverage section of report.pdf together with these findings.'];
}
export function expectedCsv(ag, cov) {
  const acc = (a) => [a.anyone, a.anyLoggedIn, Array.from(new Set(a.groups.map(x => x.name))).join('; '), a.roles.join('; '), a.directUserGrants, a.roleUserActors, a.dynamicHolders.join('; ')];
  return {
    'findings.csv': csvText(['finding_id', 'severity', 'title', 'detected', 'applies_to_projects', 'why', 'evidence_sources', 'limitations', 'suggested_investigation'],
      [...ag.findings.map((f) => [f.id, f.severity, f.title, f.detected, f.appliesTo.join('; '), f.why, f.evidence.join('; '), f.limitations.join(' '), f.investigate]), ...((cov && coverageNoticeRow(cov)) ? [coverageNoticeRow(cov)] : [])]),
    'project_access.csv': csvText(['project_key', 'project_name', 'project_style', 'permission_scheme', 'permission', 'anonymous', 'any_logged_in_user', 'groups', 'project_roles', 'direct_user_grants', 'users_in_roles', 'dynamic_holders'],
      ag.projects.flatMap((p) => [['BROWSE_PROJECTS', p.browse], ['ADMINISTER_PROJECTS', p.administer]].map(([perm, a]) => [p.key, p.name, p.style, p.schemeName, perm, ...acc(a)]))),
    'group_project_access.csv': csvText(['group', 'project_key', 'permission', 'granted_via', 'permission_scheme'],
      ag.groupProjectAccess.map((r) => [r.group, r.projectKey, r.permission, r.via, r.schemeName])),
  };
}

// coverage.csv (format 4): one row per dataset and the overall state, regenerated from evidence.json with the same encoding and compared byte for byte.
export function expectedCoverageCsv(cov) {
  return csvText(['dataset', 'state', 'reason', 'summary'], [...COVERAGE_DATASETS.map(k => [k, cov[k].state, cov[k].reason ?? '', cov[k].summary]), ['overall', cov.overall, '', cov.legacy ? cov.statement : '']]);
}
// Coverage consistency (format 4): the overall state is the least favourable dataset; a state other than COMPLETE must be disclosed as an observation and must not be
// reported as an evaluated public-access check. A pack that hides incomplete coverage is rejected even when every hash is consistent.
function coverageProblems(ev, manifest) {
  const cov = ev.collection.coverage, bad = [];
  if (!cov || typeof cov !== 'object' || cov.version !== 1 || !COVERAGE_STATES.includes(cov.overall)) return ['coverage object is missing or malformed'];
  let worst = 'COMPLETE';
  for (const k of COVERAGE_DATASETS) {
    const d = cov[k];
    if (!d || !COVERAGE_STATES.includes(d.state) || typeof d.summary !== 'string' || !(d.reason === null || typeof d.reason === 'string')) { bad.push(`coverage dataset ${k} is malformed`); continue; }
    if (COVERAGE_RANK[d.state] > COVERAGE_RANK[worst]) worst = d.state;
  }
  if (bad.length) return bad;
  if (cov.overall !== worst) bad.push('overall coverage is not the least favourable dataset state');
  if (cov.legacy === true && (cov.overall !== 'UNKNOWN' || typeof cov.statement !== 'string')) bad.push('legacy coverage must be UNKNOWN and carry its statement');
  if (manifest.coverageOverall !== cov.overall) bad.push('manifest coverageOverall differs from evidence.json');
  const ids = Array.isArray(ev.observations) ? ev.observations.map(o => o && o.id) : [];
  if (cov.overall !== 'COMPLETE' && !ids.includes('COVERAGE_NOT_COMPLETE') && !ids.includes('COVERAGE_LEGACY_ASSERTED')) bad.push('incomplete coverage is not disclosed in the observations');
  if (cov.projects.state !== 'COMPLETE' && ev.evaluation && ev.evaluation.publicProjectAccess === 'EVALUATED') bad.push('public project access is reported as evaluated although project coverage is not COMPLETE');
  return bad;
}


// ---- format 5 (enterprise section and chunked datasets) ------------------------------------------------------------------------------------------------
const ENTERPRISE_SCHEMA = 'firsttry-enterprise/1';
const RUN_CONTENT_DOMAIN = 'ft.run-content@1';
const INTEGRITY_STATEMENT = 'Integrity and internal consistency only. This pack is unsigned. It does not prove who produced it, that FirstTry produced it, that Jira data is unchanged since collection, or any regulatory or compliance status.';
const INTEGRITY_STATEMENT_V6 = 'Integrity and internal consistency, plus a signed coverage manifest whose authenticity depends on an independently obtained key fingerprint. A signature does not prove source completeness, Jira data accuracy, or any regulatory or compliance status.';
const INTEGRITY_STATEMENT_V6_UNSIGNED = 'Integrity and internal consistency, with a declared-coverage manifest. This pack is unsigned (coverage-signature.json states the reason): it does not prove who produced it, that FirstTry produced it, source completeness, Jira data accuracy, or any regulatory or compliance status.';
const MANIFEST_NOTE_V6 = 'Signed coverage manifest (see coverage-signature.json). Authenticity requires an independently trusted key fingerprint; completeness of the source collection is not established by the signature.';
const MANIFEST_NOTE_V6_UNSIGNED = 'Declared-coverage manifest, UNSIGNED (see coverage-signature.json). Verifies integrity and internal consistency only; does not prove origin or source completeness.';
const COVERAGE_FILES = ['coverage-manifest.json', 'coverage-signature.json'];
const REQUIRED_SECTION_IDS = ['evidence', 'reviewScope', 'policyVersions', 'decisions', 'approvals', 'exceptions', 'remediation', 'verificationOutcomes', 'remediationHistory', 'auditExcerpt', 'chainLink', 'chainSegment'];
const GENESIS = '0'.repeat(64);
const MANIFEST_INTEGRITY_NOTE = 'Unsigned. Verifies integrity and internal consistency only; does not prove origin.';
const COLLECTION_CONTEXTS = ['ADMIN_INITIATED', 'SCHEDULED_APP'];
const RECORD_LISTS = { decisions: 'DECISION', approvals: 'APPROVAL', exceptions: 'EXCEPTION', remediation: 'REMEDIATION', verificationOutcomes: 'VERIFICATION' };
const RECORD_PREFIX = { SCHEDULE_RUN: 'run', POLICY_EVAL: 'pev', CAMPAIGN: 'cmp', REVIEW_ITEM: 'rvw', DECISION: 'dec', APPROVAL: 'apr', EXCEPTION: 'exc', REMEDIATION: 'rem', VERIFICATION: 'ver' };
const HEX64 = /^[0-9a-f]{64}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const isUtc = (v) => typeof v === 'string' && UTC.test(v) && Number.isFinite(Date.parse(v));
const chash = (v) => sha256(canonicalJson(v));
export { canonicalJson, chash, sha256 };
const manifestPath = (k) => `datasets/${k}/manifest.json`;
const chunkPath = (k, i) => `datasets/${k}/chunks/${String(i).padStart(4, '0')}.json`;
// Exported for the verifier-first manifest @1/@2 compatibility tests (a dataset is verified from its files alone).
export { manifestPath, chunkPath };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sameKeys = (o, keys) => isObj(o) && Object.keys(o).sort().join() === [...keys].sort().join();
// Unreadable or malformed JSON yields null; every caller records an explicit failure for a null (MISSING_FILE, INVALID_ENTERPRISE or a dataset failure).
const parseEntry = (entries, name) => {
  const b = entries.get(name);
  let v = null;
  if (b) { try { v = JSON.parse(b.toString('utf8')); } catch { v = null; } }
  return v;
};
function expectedV5(ent, v6) {
  const names = [...EXPECTED_V5_BASE, ...(v6 ? COVERAGE_FILES : [])];
  if (isObj(ent) && Array.isArray(ent.datasets)) for (const d of ent.datasets) if (isObj(d) && COVERAGE_DATASETS.includes(d.kind) && Number.isInteger(d.chunkCount) && d.chunkCount >= 0 && d.chunkCount <= 1000) { names.push(manifestPath(d.kind)); for (let i = 0; i < d.chunkCount; i++) names.push(chunkPath(d.kind, i)); }
  return [...new Set(names)].sort();
}
function validAttestationShape(a) {
  const bool = (x) => x === true || x === false;
  return isObj(a) && sameKeys(a, ['v', 'principal', 'fallback', 'read', 'gate', 'bind', 'seal']) && a.v === 2 && ['USER', 'APP'].includes(a.principal) && bool(a.fallback)
    && isObj(a.read) && sameKeys(a.read, ['outcome', 'pagesRead', 'totalKnown']) && ['COMPLETE', 'PARTIAL', 'FAILED', 'INACCESSIBLE'].includes(a.read.outcome) && Number.isInteger(a.read.pagesRead) && a.read.pagesRead >= 0 && bool(a.read.totalKnown)
    && isObj(a.gate) && sameKeys(a.gate, ['verified', 'invocationDigest']) && bool(a.gate.verified) && HEX64.test(String(a.gate.invocationDigest))
    && isObj(a.bind) && sameKeys(a.bind, ['installation', 'sealedAtUtc', 'keyId']) && HEX64.test(String(a.bind.installation)) && typeof a.bind.sealedAtUtc === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(String(a.bind.keyId))
    && HEX64.test(String(a.seal));
}
// Dataset: chunk hashes, counts, dataset hash and manifest hash are recomputed from the files; the manifest must agree with enterprise.json and with the coverage in evidence.json.
export function verifyDataset(entries, ev, d, bad) {
  const kind = d.kind, mb = entries.get(manifestPath(kind));
  if (!mb) return null;
  let m = null;
  let unreadable = false;
  try { m = JSON.parse(mb.toString('utf8')); } catch { unreadable = true; }
  if (unreadable) { bad(`dataset ${kind}: manifest is not valid JSON`); return null; }
  const MKEYS1 = ['schemaVersion', 'dataset', 'jobId', 'collectionContext', 'coverage', 'createdAtUtc', 'chunkCount', 'totalCount', 'totalBytes', 'chunks', 'datasetHash', 'manifestHash'];
  // Manifest @2 additionally carries an attestation covered by the manifest hash. Its keyed seal CANNOT be checked offline (no key): this verifier checks structure and hash coverage only and never reports authority.
  const v2 = isObj(m) && m.schemaVersion === 2;
  const MKEYS = v2 ? [...MKEYS1, 'attestation'] : MKEYS1;
  if (v2 && !validAttestationShape(m.attestation)) { bad(`dataset ${kind}: attestation is malformed`); return null; }
  if (!sameKeys(m, MKEYS) || (m.schemaVersion !== 1 && m.schemaVersion !== 2) || !sameKeys(m.dataset, ['datasetId', 'datasetKind', 'schemaVersion']) || !Array.isArray(m.chunks) || !HEX64.test(String(m.datasetHash)) || !HEX64.test(String(m.manifestHash))
    || !COLLECTION_CONTEXTS.includes(m.collectionContext) || !sameKeys(m.coverage, ['state', 'reason', 'basis']) || !COVERAGE_STATES.includes(m.coverage.state) || !isUtc(m.createdAtUtc) || typeof m.jobId !== 'string') { bad(`dataset ${kind}: manifest is malformed`); return null; }
  if (m.dataset.datasetKind !== kind || m.dataset.datasetId !== d.datasetId || !/^ds_[0-9a-f]{32}$/.test(m.dataset.datasetId)) bad(`dataset ${kind}: identity differs from enterprise.json`);
  let ok = true, count = 0, bytes = 0;
  m.chunks.forEach((c, i) => { if (!sameKeys(c, ['index', 'byteLength', 'sha256', 'count']) || c.index !== i || !Number.isInteger(c.byteLength) || c.byteLength < 1 || !Number.isInteger(c.count) || c.count < 1 || !HEX64.test(String(c.sha256))) ok = false; else { count += c.count; bytes += c.byteLength; } });
  if (!ok) { bad(`dataset ${kind}: chunk inventory is malformed or not contiguous`); return null; }
  if (m.chunkCount !== m.chunks.length || m.totalCount !== count || m.totalBytes !== bytes) bad(`dataset ${kind}: counts or sizes differ from the chunk inventory`);
  if (m.chunkCount !== d.chunkCount || m.totalCount !== d.totalCount || m.totalBytes !== d.totalBytes) bad(`dataset ${kind}: counts differ from enterprise.json`);
  const datasetHash = chash({ kind: 'ft.dataset@1', chunkHashes: m.chunks.map(c => c.sha256) });
  if (datasetHash !== m.datasetHash || datasetHash !== d.datasetHash) bad(`dataset ${kind}: dataset hash is not the hash of the chunk hashes`);
  const body = { schemaVersion: m.schemaVersion, dataset: m.dataset, jobId: m.jobId, collectionContext: m.collectionContext, coverage: m.coverage, createdAtUtc: m.createdAtUtc, chunkCount: m.chunkCount, totalCount: m.totalCount, totalBytes: m.totalBytes, chunks: m.chunks, datasetHash: m.datasetHash, ...(v2 ? { attestation: m.attestation } : {}) };
  if (chash(body) !== m.manifestHash || m.manifestHash !== d.manifestHash) bad(`dataset ${kind}: manifest hash differs`);
  if (canonicalJson(m.coverage) !== canonicalJson(d.coverage)) bad(`dataset ${kind}: coverage differs from enterprise.json`);
  const evCov = ev.collection && ev.collection.coverage && ev.collection.coverage[kind];
  if (!evCov || evCov.state !== m.coverage.state) bad(`dataset ${kind}: coverage state differs from evidence.json`);
  for (const c of m.chunks) {
    const f = entries.get(chunkPath(kind, c.index));
    if (!f) continue;
    if (f.length !== c.byteLength || sha256(f) !== c.sha256) { bad(`dataset ${kind}: chunk ${c.index} does not match its recorded hash`); continue; }
    let env = null; try { env = JSON.parse(f.toString('utf8')); } catch { env = null; }
    if (!isObj(env) || env.schemaVersion !== 1 || env.datasetId !== m.dataset.datasetId || env.index !== c.index || !Array.isArray(env.items) || env.items.length !== c.count) bad(`dataset ${kind}: chunk ${c.index} envelope is not bound to its dataset, index and count`);
  }
  return m;
}
// Records: hash, derived id and lineage are recomputed. The actor is not part of the hashed body (pack-local label only).
function verifyRecords(list, kind, name, bad) {
  if (!Array.isArray(list)) { bad(`${name} is not a list`); return; }
  const KEYS = ['schemaVersion', 'kind', 'recordId', 'idempotencyKey', 'createdAtUtc', 'supersedes', 'payload', 'contentHash', 'actorLabel'];
  const byId = new Map(); const superseded = new Map(); let prev = null;
  for (const r of list) {
    if (!sameKeys(r, KEYS) || r.schemaVersion !== 1 || r.kind !== kind || !isUtc(r.createdAtUtc) || !isObj(r.payload) || !(r.actorLabel === null || typeof r.actorLabel === 'string') || typeof r.idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{8,128}$/.test(r.idempotencyKey)) { bad(`${name}: a record is malformed`); continue; }
    if (r.recordId !== `${RECORD_PREFIX[kind]}_${sha256(`${kind}\n${r.idempotencyKey}`).slice(0, 32)}`) bad(`${name}: record id is not derived from its kind and idempotency key`);
    if (r.contentHash !== chash({ schemaVersion: r.schemaVersion, kind: r.kind, recordId: r.recordId, idempotencyKey: r.idempotencyKey, createdAtUtc: r.createdAtUtc, supersedes: r.supersedes, payload: r.payload })) bad(`${name}: record content hash differs`);
    if (byId.has(r.recordId)) bad(`${name}: duplicate record id`); else byId.set(r.recordId, r);
    if (prev && (prev.createdAtUtc > r.createdAtUtc || (prev.createdAtUtc === r.createdAtUtc && prev.recordId > r.recordId))) bad(`${name}: records are not in order`);
    prev = r;
  }
  for (const r of byId.values()) {
    if (r.supersedes === null) continue;
    if (!sameKeys(r.supersedes, ['recordId', 'contentHash'])) { bad(`${name}: supersedes pointer malformed`); continue; }
    const t = byId.get(r.supersedes.recordId);
    if (!t || t.recordId === r.recordId) { bad(`${name}: supersedes target missing in the pack (truncated lineage)`); continue; }
    if (t.contentHash !== r.supersedes.contentHash) bad(`${name}: supersedes hash differs`);
    if (t.createdAtUtc > r.createdAtUtc) bad(`${name}: lineage goes back in time`);
    superseded.set(t.recordId, (superseded.get(t.recordId) ?? 0) + 1);
  }
  for (const n of superseded.values()) if (n > 1) bad(`${name}: lineage forks`);
}
// ---- governance cross-references (format 5) -----------------------------------------------------------------------------------------------------------
// What is recomputed here, from the records that are IN the pack:
//  - sign-off references: every approval names its target {kind, recordId, contentHash}; a DECISION target must be a decision in the pack with the same content
//    hash (and the same review item, not later than the approval); a CAMPAIGN_SIGNOFF target must be named in reviewScope.campaignRecordIds (its content is not in the pack).
//  - exception, remediation and verification references {recordId, contentHash} resolve to records in the pack with the same content hash.
//  - per review item: decision and remediation `sequence` runs 1..k in creation order without gaps or duplicates and each record supersedes the previous one;
//    one root per item and kind; a lineage never crosses review items and never loops.
// Not recomputed: whether the record set is complete, whether an actor was entitled to act, payload fields other than those named here.
const ITEM_ID = /^rvw_[0-9a-f]{32}$/;
const refOf = (v) => (sameKeys(v, ['recordId', 'contentHash']) && typeof v.recordId === 'string' && HEX64.test(String(v.contentHash)) ? v : null);
function verifyGovernanceLinks(ent, fail, out) {
  const rows = (k) => (Array.isArray(ent[k]) ? ent[k].filter((r) => isObj(r) && isObj(r.payload) && typeof r.recordId === 'string' && typeof r.contentHash === 'string') : []);
  const decisions = rows('decisions'), approvals = rows('approvals'), exceptions = rows('exceptions'), remediation = rows('remediation'), verifs = rows('verificationOutcomes');
  const index = (l) => new Map(l.map((r) => [r.recordId, r]));
  const dI = index(decisions), aI = index(approvals), eI = index(exceptions), rI = index(remediation), vI = index(verifs);
  const resolve = (where, ref, map, label) => {
    const r = refOf(ref);
    if (!r) { fail('LEDGER_REF_MALFORMED', `${where}: ${label} reference is missing or malformed`); return null; }
    const t = map.get(r.recordId);
    if (!t) { fail('LEDGER_REF_NOT_IN_PACK', `${where}: ${label} ${r.recordId} is not in the pack`); return null; }
    if (t.contentHash !== r.contentHash) { fail('LEDGER_REF_HASH_MISMATCH', `${where}: ${label} ${r.recordId} has a different content hash than the reference`); return null; }
    return t;
  };
  const campaigns = isObj(ent.reviewScope) && Array.isArray(ent.reviewScope.campaignRecordIds) ? ent.reviewScope.campaignRecordIds : [];
  out.campaignSignoffTargets = 0;
  for (const a of approvals) {
    const t = a.payload.target, p = a.payload;
    if (!sameKeys(t, ['kind', 'recordId', 'contentHash']) || !['DECISION', 'CAMPAIGN_SIGNOFF'].includes(t.kind) || typeof t.recordId !== 'string' || !HEX64.test(String(t.contentHash))) { fail('SIGNOFF_TARGET_MALFORMED', `approval ${a.recordId}: payload.target must be {kind, recordId, contentHash}`); continue; }
    if (p.independentApprovalEstablished !== undefined && p.separation !== undefined && p.independentApprovalEstablished !== (p.outcome === 'APPROVED' && p.separation === 'SEPARATED')) fail('SIGNOFF_FLAGS_INCONSISTENT', `approval ${a.recordId}: independence flag does not follow from outcome and separation`);
    if (t.kind === 'CAMPAIGN_SIGNOFF') {
      if (!campaigns.includes(t.recordId)) fail('SIGNOFF_TARGET_NOT_IN_PACK', `approval ${a.recordId}: campaign ${t.recordId} is not named in the review scope`);
      else out.campaignSignoffTargets++;
      continue;
    }
    const d = dI.get(t.recordId);
    if (!d) { fail('SIGNOFF_TARGET_NOT_IN_PACK', `approval ${a.recordId}: decision ${t.recordId} is not in the pack`); continue; }
    if (d.contentHash !== t.contentHash) fail('SIGNOFF_TARGET_HASH_MISMATCH', `approval ${a.recordId}: decision ${t.recordId} has a different content hash than the one approved`);
    if (p.reviewItemId !== d.payload.reviewItemId) fail('SIGNOFF_ITEM_MISMATCH', `approval ${a.recordId}: review item differs from its decision`);
    if (a.createdAtUtc < d.createdAtUtc) fail('SIGNOFF_BEFORE_TARGET', `approval ${a.recordId}: created before the decision it approves`);
    if (p.independentApprovalEstablished === true && typeof a.actorLabel === 'string' && a.actorLabel === d.actorLabel) fail('SIGNOFF_SEPARATION_CONTRADICTED', `approval ${a.recordId}: claims independent approval but the decision and the approval carry the same pack-local actor label`);
  }
  for (const e of exceptions) {
    const p = e.payload, w = `exception ${e.recordId}`;
    const d = resolve(w, p.decision, dI, 'decision'), a = resolve(w, p.approval, aI, 'approval');
    if (d && p.reviewItemId !== d.payload.reviewItemId) fail('LEDGER_LINEAGE_CROSS_ITEM', `${w}: review item differs from its decision`);
    if (a && a.payload.outcome !== 'APPROVED') fail('EXCEPTION_APPROVAL_NOT_APPROVED', `${w}: the referenced approval record is not an approval`);
    if (a && d && !(isObj(a.payload.target) && a.payload.target.recordId === d.recordId && a.payload.target.contentHash === d.contentHash)) fail('EXCEPTION_APPROVAL_DOES_NOT_COVER_DECISION', `${w}: the referenced approval does not cover the referenced decision`);
    if (p.renewsRecordId !== null && p.renewsRecordId !== undefined && !(e.supersedes && e.supersedes.recordId === p.renewsRecordId && eI.has(p.renewsRecordId))) fail('EXCEPTION_RENEWAL_NOT_SUPERSEDING', `${w}: renewsRecordId is not the exception it supersedes`);
    if (p.revoked === true && !e.supersedes) fail('EXCEPTION_REVOKE_WITHOUT_SUPERSEDES', `${w}: a revocation must supersede the exception it ends`);
  }
  for (const r of remediation) {
    const p = r.payload, w = `remediation ${r.recordId}`;
    const d = resolve(w, p.decision, dI, 'decision');
    if (d && p.reviewItemId !== d.payload.reviewItemId) fail('LEDGER_LINEAGE_CROSS_ITEM', `${w}: review item differs from its decision`);
    if (p.verification !== null && p.verification !== undefined) resolve(w, p.verification, vI, 'verification');
  }
  for (const v of verifs) {
    const p = v.payload, w = `verification ${v.recordId}`;
    if (p.remediation !== null && p.remediation !== undefined) { const r = resolve(w, p.remediation, rI, 'remediation'); if (r && p.reviewItemId !== r.payload.reviewItemId) fail('LEDGER_LINEAGE_CROSS_ITEM', `${w}: review item differs from its remediation`); }
    if (p.priorVerification !== null && p.priorVerification !== undefined) resolve(w, p.priorVerification, vI, 'verification');
  }
  // lineage shape per review item: supersedes pointers stay inside the item, never loop, one root per item and kind
  for (const [name, list] of [['decisions', decisions], ['exceptions', exceptions], ['remediation', remediation], ['verificationOutcomes', verifs]]) {
    const byId = index(list), roots = new Map();
    for (const r of list) {
      const item = r.payload.reviewItemId;
      if (r.supersedes === null || r.supersedes === undefined) roots.set(item, (roots.get(item) ?? 0) + 1);
      else if (isObj(r.supersedes)) {
        const t = byId.get(r.supersedes.recordId);
        if (t && t.payload.reviewItemId !== item) fail('LEDGER_LINEAGE_CROSS_ITEM', `${name}: ${r.recordId} supersedes a record of another review item`);
        let hops = 0, cur = r; const seen = new Set();
        while (cur && isObj(cur.supersedes) && hops <= list.length) { if (seen.has(cur.recordId)) { fail('LEDGER_LINEAGE_CYCLE', `${name}: lineage of ${r.recordId} loops`); break; } seen.add(cur.recordId); cur = byId.get(cur.supersedes.recordId); hops++; }
      }
    }
    for (const [item, n] of roots) if (n > 1) fail('LEDGER_MULTIPLE_ROOTS', `${name}: review item ${String(item)} has ${n} parallel lineages`);
  }
  // sequence continuity (decisions and remediation carry `sequence` per review item)
  for (const [name, list] of [['decisions', decisions], ['remediation', remediation]]) {
    const byItem = new Map();
    for (const r of list) {
      const item = r.payload.reviewItemId, seq = r.payload.sequence;
      if (typeof item !== 'string' || !ITEM_ID.test(item) || !Number.isInteger(seq) || seq < 1) { fail('LEDGER_SEQUENCE_MALFORMED', `${name}: ${r.recordId} has no valid reviewItemId and sequence`); continue; }
      if (!byItem.has(item)) byItem.set(item, []);
      byItem.get(item).push(r);
    }
    for (const [item, recs] of byItem) {
      const seqs = recs.map((r) => r.payload.sequence);
      if (new Set(seqs).size !== seqs.length) { fail('LEDGER_SEQUENCE_DUPLICATE', `${name}: review item ${item} repeats a sequence number`); continue; }
      if (seqs.some((x, i) => i > 0 && x < seqs[i - 1])) fail('LEDGER_SEQUENCE_ORDER', `${name}: review item ${item} sequence numbers do not increase in creation order`);
      const sorted = [...recs].sort((a, b) => a.payload.sequence - b.payload.sequence);
      if (sorted.some((r, i) => r.payload.sequence !== i + 1)) { fail('LEDGER_SEQUENCE_GAP', `${name}: review item ${item} sequence numbers are not contiguous from 1 (records missing from the pack)`); continue; }
      sorted.forEach((r, i) => {
        const prev = i === 0 ? null : sorted[i - 1];
        if (prev === null ? (r.supersedes !== null && r.supersedes !== undefined) : !(isObj(r.supersedes) && r.supersedes.recordId === prev.recordId)) fail('LEDGER_SEQUENCE_LINK', `${name}: ${r.recordId} does not supersede the record with the previous sequence number`);
      });
    }
  }
}

// ---- chain link and drift: disclosed precisely, recomputed only when the pack carries what recomputation needs ---------------------------------------------
// chainLink {chainIndex, entryHash, runContentSha256} is always compared with the run content hash. The chain entry itself is recomputed ONLY when the pack carries an
// anchor chainAnchor {chainIndex, previousHash, snapshotPayload, snapshotHash, chainHash}: snapshotHash = sha256(canonical(snapshotPayload)),
// chainHash = sha256(canonical({previousHash, snapshotPayload})) (the production hash chain formula), chainIndex and chainHash equal the chain link, and
// snapshotPayload.runContentSha256 equals the run content hash. Earlier chain entries are never in a pack: the chain as a whole is not recomputed.
function chainStatus(ent, runHash, fail) {
  const cl = ent.chainLink, an = ent.chainAnchor;
  if (cl === null || cl === undefined) {
    if (an !== undefined) fail('CHAIN_ANCHOR_INVALID', 'a chain anchor is present without a chain link');
    return { status: 'CHAIN_NOT_RECOMPUTED_IN_PACK', reason: 'the pack records no chain link and carries no chain data' };
  }
  if (an === undefined) return { status: 'ANCHOR_NOT_IN_PACK', reason: 'the pack records a chain link (index and entry hash) but not the chain entry it points to; the link is only compared with the run content hash' };
  if (!sameKeys(an, ['chainIndex', 'previousHash', 'snapshotPayload', 'snapshotHash', 'chainHash']) || !Number.isInteger(an.chainIndex) || an.chainIndex < 0 || !HEX64.test(String(an.previousHash)) || !HEX64.test(String(an.snapshotHash)) || !HEX64.test(String(an.chainHash)) || !isObj(an.snapshotPayload)) {
    fail('CHAIN_ANCHOR_INVALID', 'chain anchor is malformed'); return { status: 'ANCHOR_NOT_IN_PACK', reason: 'the chain anchor in the pack is malformed' };
  }
  if (chash(an.snapshotPayload) !== an.snapshotHash) fail('CHAIN_ANCHOR_MISMATCH', 'anchor snapshot hash is not the hash of its payload');
  if (chash({ previousHash: an.previousHash, snapshotPayload: an.snapshotPayload }) !== an.chainHash) fail('CHAIN_ANCHOR_MISMATCH', 'anchor chain hash is not the hash of its previous hash and payload');
  if (an.chainIndex !== cl.chainIndex || an.chainHash !== cl.entryHash) fail('CHAIN_ANCHOR_MISMATCH', 'anchor is not the entry named by the chain link');
  if (an.snapshotPayload.runContentSha256 !== runHash) fail('CHAIN_ANCHOR_MISMATCH', 'anchor payload does not name this run content hash');
  return { status: 'ANCHOR_ENTRY_RECOMPUTED', reason: 'the anchor entry was recomputed and bound to this run; earlier chain entries are not in the pack and the chain as a whole is not recomputed' };
}
// ---- drift recomputation (R77 D05) ---------------------------------------------------------------------------------------------------------------
// A minimal, dependency-free re-statement of the drift comparison for the two COMMITTED evidence descriptors a pack may carry (enterprise.driftEvidence). It validates both descriptors
// itself (shape, reference consistency, sorted/unique subset, subset hash, no identifier-shaped text), applies the same gates and produces the same result as the application engine; a
// parity test (tests/tools/driftRecomputeParityR77.test.ts) runs both on generated pairs. An invalid descriptor is never compared: the answer is DESCRIPTOR_INVALID, not a drift claim.
const DR_DATASETS = ['accounts', 'projects', 'projectSchemeMapping', 'projectRoles', 'permissionSchemes'];
const DR_STATES = ['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED'];
const DR_RANK = { COMPLETE: 0, PARTIAL: 1, UNKNOWN: 2, FAILED: 3 };
const DR_FRESH = ['FRESH', 'CARRIED_FORWARD', 'STALE', 'UNAVAILABLE'];
const DR_MAX_ITEMS = 5000, DR_MAX_NOTICES = 500, DR_MAX_PROJECTS = 30000;
const DR_COUNTS = 'COUNT_CHANGED_NOT_WHO: Jira evidence stores counts for people, not identities.';
const DR_LIMITATIONS = ['Drift is computed between two committed evidence runs of the same collection context, both complete and fresh for every coverage dataset; it describes what changed in what the FirstTry app could read, not who changed it or when between the two collections.', 'People are represented by counts only: a changed count says that the number changed, not which accounts.', 'A project that is not listed in a run is not necessarily deleted: archived and deleted projects are not covered, and listing depends on the collecting identity.'];
const DR_ID_SHAPES = [/(?<![0-9A-Za-z])[0-9a-f]{24}(?![0-9A-Za-z])/, /(?<![0-9A-Za-z])\d{4,8}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9A-Za-z])/i, /[A-Za-z0-9._%+-]@[A-Za-z0-9.-]{1,255}\.[A-Za-z]{2,24}/];
const drStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const drLen = (s) => [...s].length;
const drName = (s) => typeof s === 'string' && drLen(s) >= 1 && drLen(s) <= 256;
const drNullStr = (s) => s === null || (typeof s === 'string' && drLen(s) <= 256);
const drList = (l) => Array.isArray(l) && l.length <= 1000 && l.every(drName);
const drInt = (n) => Number.isInteger(n) && n >= 0;
const drUtc = (v) => { if (typeof v !== 'string') return null; const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?Z$/.exec(v); if (!m) return null; const ms = Date.parse(v); if (!Number.isFinite(ms)) return null; const d = new Date(ms); return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() + 1 === Number(m[2]) && d.getUTCDate() === Number(m[3]) && d.getUTCHours() === Number(m[4]) && d.getUTCMinutes() === Number(m[5]) && d.getUTCSeconds() === Number(m[6]) ? ms : null; };
const drHasIdentifier = (v, depth = 0) => { if (depth > 16) return false; if (typeof v === 'string') return DR_ID_SHAPES.some((re) => re.test(v)); if (Array.isArray(v)) return v.some((x) => drHasIdentifier(x, depth + 1)); if (isObj(v)) return Object.keys(v).some((k) => drHasIdentifier(k, depth + 1) || drHasIdentifier(v[k], depth + 1)); return false; };
const drSorted = (a) => a.every((x, i) => i === 0 || a[i - 1] < x);
function drPermOk(p) {
  if (!sameKeys(p, ['anyone', 'anyLoggedIn', 'customerPortalOnly', 'applicationRoles', 'roles', 'dynamicHolders', 'groups', 'directUserGrants', 'roleUserActors'])) return false;
  if (typeof p.anyone !== 'boolean' || typeof p.anyLoggedIn !== 'boolean' || typeof p.customerPortalOnly !== 'boolean' || !drInt(p.directUserGrants) || !drInt(p.roleUserActors)) return false;
  if (![p.applicationRoles, p.roles, p.dynamicHolders].every((l) => drList(l) && drSorted(l))) return false;
  if (!Array.isArray(p.groups) || p.groups.length > 5000 || !p.groups.every((g) => sameKeys(g, ['name', 'via']) && drName(g.name) && drName(g.via))) return false;
  return p.groups.every((g, i) => i === 0 || `${p.groups[i - 1].name}\u0000${p.groups[i - 1].via}` < `${g.name}\u0000${g.via}`);
}
function drSubsetOk(s) {
  if (!sameKeys(s, ['schemaVersion', 'projects', 'projectAccess', 'adminGroups', 'totals']) || s.schemaVersion !== 1 || !Array.isArray(s.projects) || !Array.isArray(s.projectAccess) || s.projects.length > DR_MAX_PROJECTS || s.projectAccess.length > DR_MAX_PROJECTS) return false;
  const pid = /^[0-9]{1,20}$/;
  for (const p of s.projects) if (!sameKeys(p, ['projectId', 'keyLabel', 'name', 'style', 'isPrivate', 'schemeId']) || !pid.test(p.projectId) || !drNullStr(p.keyLabel) || !drNullStr(p.name) || !drNullStr(p.style) || !(p.isPrivate === null || typeof p.isPrivate === 'boolean') || !(p.schemeId === null || (typeof p.schemeId === 'string' && pid.test(p.schemeId)))) return false;
  for (const a of s.projectAccess) if (!sameKeys(a, ['projectId', 'browse', 'administer']) || !pid.test(a.projectId) || !drPermOk(a.browse) || !drPermOk(a.administer)) return false;
  if (!drList(s.adminGroups) || !drSorted(s.adminGroups)) return false;
  const t = s.totals; if (!sameKeys(t, ['accounts', 'globalAdmins', 'accountsByType']) || !(t.accounts === null || drInt(t.accounts)) || !(t.globalAdmins === null || drInt(t.globalAdmins)) || !isObj(t.accountsByType) || Object.keys(t.accountsByType).length > 16 || !Object.values(t.accountsByType).every(drInt)) return false;
  const ids = s.projects.map((p) => p.projectId), aids = s.projectAccess.map((p) => p.projectId);
  if (!drSorted(ids) || !drSorted(aids)) return false;
  const listed = new Set(ids); if (aids.some((id) => !listed.has(id))) return false;
  return !drHasIdentifier(s);
}
function drRefOk(r) {
  if (!sameKeys(r, ['snapshotId', 'contentHash', 'hashKind', 'evidenceSchemaVersion', 'collectionContext', 'collectedAtUtc', 'coverage'])) return false;
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(r.snapshotId) || !HEX64.test(String(r.contentHash)) || !['CANONICAL_HASH', 'CONTENT_HASH'].includes(r.hashKind) || !/^[A-Za-z0-9._@-]{1,64}$/.test(r.evidenceSchemaVersion) || !COLLECTION_CONTEXTS.includes(r.collectionContext) || drUtc(r.collectedAtUtc) === null) return false;
  const c = r.coverage; if (!sameKeys(c, ['legacy', 'overall', 'datasets', 'projectsBasis', 'historyTruncated', 'projectIdentityPresent']) || typeof c.legacy !== 'boolean' || !DR_STATES.includes(c.overall) || !sameKeys(c.datasets, DR_DATASETS) || !DR_DATASETS.every((d) => DR_STATES.includes(c.datasets[d])) || !/^[A-Z0-9_]{1,100}$/.test(c.projectsBasis) || typeof c.historyTruncated !== 'boolean' || typeof c.projectIdentityPresent !== 'boolean') return false;
  if (DR_DATASETS.map((d) => c.datasets[d]).reduce((w, s) => (DR_RANK[s] > DR_RANK[w] ? s : w), 'COMPLETE') !== c.overall) return false;
  if (c.legacy && DR_DATASETS.some((d) => c.datasets[d] === 'COMPLETE')) return false;
  return !(c.projectsBasis === 'APP_LISTING_ONLY' && c.datasets.projects === 'COMPLETE');
}
function drDescriptorOk(d) {
  if (!sameKeys(d, ['ref', 'commitState', 'datasets', 'subset', 'subsetHash']) || d.commitState !== 'COMMITTED' || !HEX64.test(String(d.subsetHash)) || !drRefOk(d.ref) || !sameKeys(d.datasets, DR_DATASETS)) return false;
  for (const k of DR_DATASETS) { const x = d.datasets[k]; if (!sameKeys(x, ['state', 'freshness', 'readAtUtc']) || !DR_STATES.includes(x.state) || !DR_FRESH.includes(x.freshness) || !(x.readAtUtc === null || drUtc(x.readAtUtc) !== null)) return false; }
  return drSubsetOk(d.subset) && d.subsetHash === chash({ kind: 'ft.comparable@1', subset: d.subset });
}
const drItem = (i) => { const base = { ...i, limitation: i.limitation === undefined ? null : i.limitation }; return { id: `drf_${sha256([base.entity, base.projectId ?? '', base.permission ?? '', base.subject ?? '', base.change].join('|')).slice(0, 32)}`, ...base }; };
const drSet = (out, entity, projectId, permission, before, after) => { const b = new Set(before), a = new Set(after); for (const x of after) if (!b.has(x)) out.push(drItem({ change: 'ADDED', entity, direction: 'WIDENED', projectId, permission, subject: x, before: null, after: x })); for (const x of before) if (!a.has(x)) out.push(drItem({ change: 'REMOVED', entity, direction: 'NARROWED', projectId, permission, subject: x, before: x, after: null })); };
const drFlag = (out, entity, projectId, permission, before, after) => { if (before === after) return; out.push(drItem({ change: after ? 'ADDED' : 'REMOVED', entity, direction: after ? 'WIDENED' : 'NARROWED', projectId, permission, subject: null, before, after })); };
const drCount = (out, entity, projectId, permission, before, after) => { if (before === after) return; out.push(drItem({ change: 'CHANGED', entity, direction: after > before ? 'WIDENED' : 'NARROWED', projectId, permission, subject: null, before, after, limitation: DR_COUNTS })); };
const DR_EMPTY = { anyone: false, anyLoggedIn: false, customerPortalOnly: false, applicationRoles: [], roles: [], dynamicHolders: [], groups: [], directUserGrants: 0, roleUserActors: 0 };
function drPerm(out, projectId, permission, b, a) {
  drFlag(out, 'ANYONE_GRANT', projectId, permission, b.anyone, a.anyone); drFlag(out, 'ANY_LOGGED_IN_GRANT', projectId, permission, b.anyLoggedIn, a.anyLoggedIn);
  if (b.customerPortalOnly !== a.customerPortalOnly) out.push(drItem({ change: a.customerPortalOnly ? 'ADDED' : 'REMOVED', entity: 'CUSTOMER_PORTAL_GRANT', direction: 'UNDETERMINED', projectId, permission, subject: null, before: b.customerPortalOnly, after: a.customerPortalOnly }));
  drSet(out, 'APPLICATION_ROLE_GRANT', projectId, permission, b.applicationRoles, a.applicationRoles); drSet(out, 'ROLE_GRANT', projectId, permission, b.roles, a.roles); drSet(out, 'DYNAMIC_HOLDER', projectId, permission, b.dynamicHolders, a.dynamicHolders);
  drSet(out, 'GROUP_GRANT', projectId, permission, b.groups.map((g) => `${g.name}|${g.via}`), a.groups.map((g) => `${g.name}|${g.via}`));
  drCount(out, 'DIRECT_USER_GRANTS', projectId, permission, b.directUserGrants, a.directUserGrants); drCount(out, 'ROLE_USER_ACTORS', projectId, permission, b.roleUserActors, a.roleUserActors);
}
function drDiff(older, newer, notices) {
  const out = [], os = older.subset, ns = newer.subset;
  const op = new Map(os.projects.map((p) => [p.projectId, p])), np = new Map(ns.projects.map((p) => [p.projectId, p])), oa = new Map(os.projectAccess.map((a) => [a.projectId, a])), na = new Map(ns.projectAccess.map((a) => [a.projectId, a]));
  for (const [id, o] of op) {
    const n = np.get(id);
    if (!n) { out.push(drItem({ change: 'REMOVED', entity: 'PROJECT', direction: 'NEUTRAL', projectId: id, permission: null, subject: o.keyLabel, before: o.keyLabel, after: null, limitation: 'NOT_LISTED_ON_COMPLETE_LISTING: deleted, archived, moved or no longer listed; both listings were complete.' })); continue; }
    if (o.keyLabel !== n.keyLabel) out.push(drItem({ change: 'CHANGED', entity: 'PROJECT_KEY_LABEL', direction: 'NEUTRAL', projectId: id, permission: null, subject: null, before: o.keyLabel, after: n.keyLabel }));
    if (o.name !== n.name) out.push(drItem({ change: 'CHANGED', entity: 'PROJECT_NAME', direction: 'NEUTRAL', projectId: id, permission: null, subject: null, before: o.name, after: n.name }));
    if (o.style !== n.style) out.push(drItem({ change: 'CHANGED', entity: 'PROJECT_STYLE', direction: 'UNDETERMINED', projectId: id, permission: null, subject: null, before: o.style, after: n.style }));
    if (o.isPrivate !== n.isPrivate && o.isPrivate !== null && n.isPrivate !== null) out.push(drItem({ change: 'CHANGED', entity: 'PROJECT_PRIVACY', direction: n.isPrivate ? 'NARROWED' : 'WIDENED', projectId: id, permission: null, subject: null, before: o.isPrivate, after: n.isPrivate }));
    if (o.schemeId !== n.schemeId) out.push(drItem({ change: 'CHANGED', entity: 'SCHEME_ASSIGNMENT', direction: 'UNDETERMINED', projectId: id, permission: null, subject: null, before: o.schemeId, after: n.schemeId }));
  }
  for (const [id, n] of np) if (!op.has(id)) out.push(drItem({ change: 'ADDED', entity: 'PROJECT', direction: 'NEUTRAL', projectId: id, permission: null, subject: n.keyLabel, before: null, after: n.keyLabel }));
  for (const id of [...np.keys()].filter((i) => op.has(i))) {
    const a = oa.get(id), b = na.get(id);
    if (!a || !b) { notices.push({ category: 'INCOMPLETE_EVIDENCE', code: 'PROJECT_ACCESS_NOT_READ_ON_ONE_SIDE', projectId: id, dataset: 'projectSchemeMapping' }); continue; }
    drPerm(out, id, 'BROWSE_PROJECTS', a.browse, b.browse); drPerm(out, id, 'ADMINISTER_PROJECTS', a.administer, b.administer);
  }
  for (const [id, b] of na) { if (op.has(id)) continue; drPerm(out, id, 'BROWSE_PROJECTS', DR_EMPTY, b.browse); drPerm(out, id, 'ADMINISTER_PROJECTS', DR_EMPTY, b.administer); }
  for (const [id] of np) if (!op.has(id) && !na.has(id)) notices.push({ category: 'INCOMPLETE_EVIDENCE', code: 'NEW_PROJECT_ACCESS_NOT_READ', projectId: id, dataset: 'projectSchemeMapping' });
  const og = new Set(os.adminGroups), ng = new Set(ns.adminGroups);
  for (const g of ns.adminGroups) if (!og.has(g)) out.push(drItem({ change: 'ADDED', entity: 'ADMIN_GROUP', direction: 'WIDENED', projectId: null, permission: null, subject: g, before: null, after: g }));
  for (const g of os.adminGroups) if (!ng.has(g)) out.push(drItem({ change: 'REMOVED', entity: 'ADMIN_GROUP', direction: 'NARROWED', projectId: null, permission: null, subject: g, before: g, after: null }));
  const ot = os.totals, nt = ns.totals;
  if (ot.accounts !== null && nt.accounts !== null && ot.accounts !== nt.accounts) out.push(drItem({ change: 'CHANGED', entity: 'ACCOUNT_TOTAL', direction: 'NEUTRAL', projectId: null, permission: null, subject: 'all', before: ot.accounts, after: nt.accounts, limitation: DR_COUNTS }));
  for (const t of [...new Set([...Object.keys(ot.accountsByType), ...Object.keys(nt.accountsByType)])].sort(drStr)) { const b = ot.accountsByType[t] ?? 0, a = nt.accountsByType[t] ?? 0; if (b !== a) out.push(drItem({ change: 'CHANGED', entity: 'ACCOUNT_TOTAL', direction: 'NEUTRAL', projectId: null, permission: null, subject: t, before: b, after: a, limitation: DR_COUNTS })); }
  if (ot.globalAdmins !== null && nt.globalAdmins !== null && ot.globalAdmins !== nt.globalAdmins) out.push(drItem({ change: 'CHANGED', entity: 'GLOBAL_ADMIN_COUNT', direction: nt.globalAdmins > ot.globalAdmins ? 'WIDENED' : 'NARROWED', projectId: null, permission: null, subject: null, before: ot.globalAdmins, after: nt.globalAdmins, limitation: DR_COUNTS }));
  return out;
}
const drDedupe = (n) => { const seen = new Set(); const o = []; for (const x of n) { const k = `${x.category}|${x.code}|${x.projectId ?? ''}|${x.dataset ?? ''}`; if (!seen.has(k)) { seen.add(k); o.push(x); } } return o; };
const drVisibility = (older, newer) => { const o = new Set(older.subset.projects.map((p) => p.projectId)), n = new Set(newer.subset.projects.map((p) => p.projectId)); const lost = [...o].filter((id) => !n.has(id)).sort(drStr); return { view: { olderListedCount: o.size, newerListedCount: n.size, lostCount: lost.length, gainedCount: [...n].filter((id) => !o.has(id)).length }, lost }; };
function drNotComparable(older, newer, notices, visibility) {
  const sorted = [...notices].sort((a, b) => drStr(`${a.category}|${a.code}|${a.projectId ?? ''}|${a.dataset ?? ''}`, `${b.category}|${b.code}|${b.projectId ?? ''}|${b.dataset ?? ''}`)); const kept = sorted.slice(0, DR_MAX_NOTICES);
  const fromHash = older.subsetHash, toHash = newer.subsetHash;
  return { schemaVersion: 1, status: 'NOT_COMPARABLE', fromSnapshotId: older.ref.snapshotId, toSnapshotId: newer.ref.snapshotId, fromHash, toHash, items: [], itemsTruncated: false, omittedItems: 0, notices: kept, noticesTruncated: sorted.length > kept.length, summary: { added: 0, removed: 0, changed: 0, widened: 0, narrowed: 0 }, visibility, limitations: DR_LIMITATIONS, driftHash: chash({ status: 'NOT_COMPARABLE', fromHash, toHash, items: [], notices: kept }) };
}
/** Recompute the drift of two descriptors. Returns null when either descriptor is invalid (no claim is made); otherwise the same result object the application engine produces. */
export function recomputeDrift(olderIn, newerIn) {
  if (!drDescriptorOk(olderIn) || !drDescriptorOk(newerIn)) return null;
  const older = olderIn, newer = newerIn, notices = [], unsupported = (code) => notices.push({ category: 'UNSUPPORTED_COMPARISON', code, projectId: null, dataset: null });
  const o = older.ref, n = newer.ref; let comparable = true;
  const insufficient = (side, r) => { const c = r.coverage; const why = []; if (c.legacy) why.push(['LEGACY_EVIDENCE', null]); if (c.historyTruncated) why.push(['HISTORY_TRUNCATED', null]); if (!c.projectIdentityPresent) why.push(['PROJECT_IDENTITY_MISSING', null]); for (const d of DR_DATASETS) if (c.datasets[d] !== 'COMPLETE') why.push(['DATASET_NOT_COMPLETE', d]); if (why.length > 0) { comparable = false; for (const [code, dataset] of why) notices.push({ category: 'INCOMPLETE_EVIDENCE', code: `${side}_${code}`, projectId: null, dataset }); } };
  insufficient('OLDER', o); insufficient('NEWER', n);
  if (o.collectionContext !== n.collectionContext) { comparable = false; unsupported('CONTEXT_MISMATCH'); }
  if (o.evidenceSchemaVersion !== n.evidenceSchemaVersion) { comparable = false; unsupported('SCHEMA_VERSION_MISMATCH'); }
  if (o.hashKind !== n.hashKind) { comparable = false; unsupported('HASH_KIND_MISMATCH'); }
  if (o.snapshotId === n.snapshotId) { comparable = false; unsupported('SAME_SNAPSHOT'); }
  if (!(drUtc(n.collectedAtUtc) > drUtc(o.collectedAtUtc))) { comparable = false; unsupported('NOT_CHRONOLOGICAL'); }
  for (const [side, d] of [['OLDER', older], ['NEWER', newer]]) {
    if (d.ref.hashKind !== 'CONTENT_HASH') unsupported(`${side}_HASH_KIND_NOT_CONTENT_HASH`); else if (d.ref.contentHash !== d.subsetHash) unsupported(`${side}_CONTENT_HASH_DOES_NOT_MATCH_SUBSET`);
    for (const k of DR_DATASETS) if (d.datasets[k].state !== 'COMPLETE' || d.datasets[k].freshness !== 'FRESH') notices.push({ category: 'INCOMPLETE_EVIDENCE', code: `${side}_DATASET_NOT_COMPLETE_AND_FRESH`, projectId: null, dataset: k });
  }
  if (!(comparable && notices.length === 0)) {
    let visibility = null;
    if (o.collectionContext === n.collectionContext && older.datasets.projects.freshness === 'FRESH' && newer.datasets.projects.freshness === 'FRESH' && newer.datasets.projects.state !== 'FAILED' && older.datasets.projects.state !== 'FAILED') { const v = drVisibility(older, newer); visibility = v.view; for (const id of v.lost) notices.push({ category: 'LOST_VISIBILITY', code: 'PROJECT_NO_LONGER_LISTED', projectId: id, dataset: 'projects' }); }
    return drNotComparable(older, newer, drDedupe(notices), visibility);
  }
  const items = drDiff(older, newer, notices);
  const key = (a) => `${a.entity}|${a.projectId ?? ''}|${a.permission ?? ''}|${a.subject ?? ''}|${a.change}`;
  const sorted = [...items].sort((a, b) => drStr(key(a), key(b))), kept = sorted.slice(0, DR_MAX_ITEMS);
  const summary = { added: sorted.filter((i) => i.change === 'ADDED').length, removed: sorted.filter((i) => i.change === 'REMOVED').length, changed: sorted.filter((i) => i.change === 'CHANGED').length, widened: sorted.filter((i) => i.direction === 'WIDENED').length, narrowed: sorted.filter((i) => i.direction === 'NARROWED').length };
  const dn = drDedupe(notices), nots = dn.slice(0, DR_MAX_NOTICES);
  return { schemaVersion: 1, status: 'COMPARED', fromSnapshotId: o.snapshotId, toSnapshotId: n.snapshotId, fromHash: older.subsetHash, toHash: newer.subsetHash, items: kept, itemsTruncated: sorted.length > kept.length, omittedItems: sorted.length - kept.length, notices: nots, noticesTruncated: dn.length > nots.length, summary, visibility: drVisibility(older, newer).view, limitations: DR_LIMITATIONS, driftHash: chash({ status: 'COMPARED', fromHash: older.subsetHash, toHash: newer.subsetHash, items: kept, notices: nots }) };
}

// Drift: a drift result cites two evidence descriptors by hash. Recomputing it needs BOTH descriptors in the pack and the drift engine; a format 5 pack carries the
// descriptor of its own run only (evidence.json), and this verifier does not embed the drift engine. A drift result is therefore never reported as verified.
// Chain SEGMENT (optional, hash-only except where a payload is carried): predecessor links, contiguous sequence, no duplicates, declared head/count/root, and the chain link must be inside it.
// An entry without its payload is linked but its entry hash is not recomputable (counted, never claimed). Every failure code starts with CHAIN_.
function verifyChainSegment(ent, fail) {
  const seg = ent.chainSegment;
  if (seg === undefined || seg === null) return { status: 'NOT_IN_PACK' };
  const bad = (c, d) => fail(c, d);
  if (!sameKeys(seg, ['entries', 'declaredHeadIndex', 'declaredHeadHash', 'declaredCount', 'startsAtGenesis', 'genesisPreviousHash']) || !Array.isArray(seg.entries) || seg.entries.length === 0 || !Number.isInteger(seg.declaredHeadIndex) || !HEX64.test(String(seg.declaredHeadHash)) || !Number.isInteger(seg.declaredCount) || typeof seg.startsAtGenesis !== 'boolean' || seg.genesisPreviousHash !== GENESIS) { bad('CHAIN_SEGMENT_INVALID', 'chain segment is malformed'); return { status: 'FAILED' }; }
  const E = seg.entries; let recomputed = 0, linkOnly = 0; const idx = new Set(), hashes = new Set();
  for (let i = 0; i < E.length; i++) {
    const e = E[i];
    if (!isObj(e) || !Number.isInteger(e.chainIndex) || e.chainIndex < 0 || !HEX64.test(String(e.previousHash)) || !HEX64.test(String(e.snapshotHash)) || !HEX64.test(String(e.chainHash)) || Object.keys(e).some((k) => !['chainIndex', 'previousHash', 'snapshotHash', 'chainHash', 'snapshotPayload'].includes(k))) { bad('CHAIN_SEGMENT_INVALID', 'entry ' + i + ' is malformed'); return { status: 'FAILED' }; }
    if (idx.has(e.chainIndex) || hashes.has(e.chainHash)) bad('CHAIN_SEGMENT_DUPLICATE', 'entry ' + e.chainIndex + ' appears twice');
    idx.add(e.chainIndex); hashes.add(e.chainHash);
    if (i > 0) {
      if (e.chainIndex !== E[i - 1].chainIndex + 1) bad('CHAIN_SEGMENT_SEQUENCE', 'index ' + e.chainIndex + ' does not follow ' + E[i - 1].chainIndex + ' (gap, reorder or omitted entry)');
      if (e.previousHash !== E[i - 1].chainHash) bad('CHAIN_SEGMENT_LINK_BROKEN', 'entry ' + e.chainIndex + ' does not reference the hash of its predecessor (substituted or modified entry)');
    }
    if (e.snapshotPayload !== undefined) {
      if (chash(e.snapshotPayload) !== e.snapshotHash || chash({ previousHash: e.previousHash, snapshotPayload: e.snapshotPayload }) !== e.chainHash) bad('CHAIN_ENTRY_HASH_MISMATCH', 'entry ' + e.chainIndex + ' hash is not derived from its previous hash and payload');
      else recomputed++;
    } else linkOnly++;
  }
  const first = E[0], last = E[E.length - 1];
  if (last.chainIndex !== seg.declaredHeadIndex || last.chainHash !== seg.declaredHeadHash) bad('CHAIN_SEGMENT_HEAD_MISMATCH', 'segment ends before or differs from the declared head (truncated or substituted tail)');
  if (seg.declaredCount !== E.length) bad('CHAIN_SEGMENT_COUNT_MISMATCH', 'declared count ' + seg.declaredCount + ' differs from ' + E.length + ' entries');
  if (seg.startsAtGenesis && (first.chainIndex !== 0 || first.previousHash !== GENESIS)) bad('CHAIN_SEGMENT_ROOT_MISMATCH', 'segment declares the genesis root but does not start there (truncated head of chain)');
  const cl = ent.chainLink;
  if (cl && !E.some((e) => e.chainIndex === cl.chainIndex && e.chainHash === cl.entryHash)) bad('CHAIN_LINK_NOT_IN_SEGMENT', 'the chain link entry is not an entry of the segment');
  return { status: 'SEGMENT_LINKS_VERIFIED', entries: E.length, entryHashesRecomputed: recomputed, entriesLinkOnly: linkOnly, boundary: seg.startsAtGenesis ? 'FROM_GENESIS' : 'TRUNCATED_BEFORE_FIRST_ENTRY', headIndex: seg.declaredHeadIndex, headHash: seg.declaredHeadHash };
}
export function driftStatus(ent, manifest, fail) {
  // R77 D05: when the pack carries BOTH committed descriptors and the claimed result, the comparison is recomputed here and compared in full with the claim. The descriptors are checked for their own
  // consistency (subset hash, reference rules); that they are the descriptors of runs stored by the application is a separate claim that this check does not make (boundToStoredRuns is always false).
  const de = ent.driftEvidence;
  if (de !== undefined) {
    if (!sameKeys(de, ['older', 'newer', 'result'])) { fail('INVALID_ENTERPRISE', 'driftEvidence is malformed'); return { status: 'NOT_RECOMPUTABLE', reason: 'DRIFT_EVIDENCE_MALFORMED' }; }
    const r = recomputeDrift(de.older, de.newer);
    if (r === null) return { status: 'NOT_RECOMPUTABLE', reason: 'DRIFT_DESCRIPTOR_INVALID' };
    if (chash(r) !== chash(de.result)) { fail('DRIFT_RESULT_MISMATCH', 'the drift result in the pack differs from the comparison recomputed from its two descriptors'); return { status: 'MISMATCH', recomputedDriftHash: r.driftHash }; }
    return { status: 'RECOMPUTED_MATCH', comparison: r.status, driftHash: r.driftHash, items: r.items.length, boundToStoredRuns: false, note: 'The result equals the comparison recomputed from the two descriptors in the pack. It does not show that those descriptors are the stored runs; a NOT_COMPARABLE result is a recomputed non-claim, never "no change".' };
  }
  const d = ent.driftResults;
  if (d === undefined) return { status: 'NOT_RECOMPUTABLE', reason: 'NO_DRIFT_RESULT_IN_PACK' };
  if (!Array.isArray(d) || d.some((x) => !isObj(x) || !HEX64.test(String(x.fromHash)) || !HEX64.test(String(x.toHash)))) { fail('INVALID_ENTERPRISE', 'driftResults is malformed'); return { status: 'NOT_RECOMPUTABLE', reason: 'DRIFT_RESULT_MALFORMED' }; }
  const inPack = new Set([manifest.evidenceCanonicalSha256]);
  if (d.some((x) => !inPack.has(x.fromHash) || !inPack.has(x.toHash))) return { status: 'NOT_RECOMPUTABLE', reason: 'DRIFT_DESCRIPTOR_NOT_IN_PACK' };
  return { status: 'NOT_RECOMPUTABLE', reason: 'DRIFT_ENGINE_NOT_EMBEDDED' };
}

// ---- remediation history subset (R75) -------------------------------------------------------------------------------------------------------------
// The section is OPTIONAL. When present it must declare itself a REDACTED_SUBSET, hash to its own contentSha256, carry the fixed typed gap list, name no restricted field and
// resolve every pack reference. A pack never claims the complete internal history; what is recomputed is the subset and that it says so.
const HISTORY_SCHEMA = 'firsttry-remediation-history/1';
const HISTORY_GAPS = ['DELETED', 'EXPIRED_RETENTION', 'ISSUE_ID_WITHHELD', 'OMITTED_NOT_AUTHORISED', 'OMITTED_PROJECT_NOT_VISIBLE', 'OMITTED_SIZE_LIMIT', 'PENDING_NOT_ANCHORED', 'UNAVAILABLE'];
const HISTORY_FORBIDDEN = /^(issueKey|key|summary|description|title|status|statusName|assignee|reporter|actor|actorRef|recordId|idempotencyKey)$/;
function verifyRemediationHistory(ent, fail, out) {
  const h = ent.remediationHistory;
  if (h === undefined) return;
  const bad = (m) => fail('REMEDIATION_HISTORY_INVALID', m);
  if (!isObj(h) || h.schema !== HISTORY_SCHEMA) { bad('remediation history section is malformed or of an unsupported schema'); return; }
  if (h.completeness !== 'REDACTED_SUBSET' || h.claimsComplete !== false) bad('remediation history does not declare itself a redacted subset');
  const { contentSha256, ...rest } = h;
  if (!HEX64.test(String(contentSha256)) || chash(rest) !== contentSha256) bad('remediation history digest differs');
  if (!isObj(h.authority) || h.authority.capability !== 'EXPORT_EVIDENCE' || !['ALLOW', 'DENIED'].includes(h.authority.decision) || typeof h.authority.issueIdsDisclosed !== 'boolean') bad('remediation history authority declaration is malformed');
  if (!Array.isArray(h.gaps) || h.gaps.length !== HISTORY_GAPS.length || h.gaps.some((g, i) => !isObj(g) || g.code !== HISTORY_GAPS[i] || !(g.items === null || (Number.isInteger(g.items) && g.items >= 0)) || !(g.events === null || (Number.isInteger(g.events) && g.events >= 0)))) bad('remediation history gaps are missing, untyped or not counted');
  if (!Array.isArray(h.items) || !Array.isArray(h.events)) { bad('remediation history items or events are not lists'); return; }
  const disclosed = isObj(h.authority) && h.authority.issueIdsDisclosed === true;
  const packRecs = new Map();
  for (const list of ['decisions', 'remediation', 'verificationOutcomes']) if (Array.isArray(ent[list])) for (const r of ent[list]) if (isObj(r)) packRecs.set(list + ':' + r.recordId, r.contentHash);
  const counts = new Map(), labels = new Set();
  for (const it of h.items) {
    if (!isObj(it) || typeof it.item !== 'string' || labels.has(it.item) || !Array.isArray(it.packRecordRefs) || !Number.isInteger(it.eventCount)) { bad('a remediation history item is malformed or duplicated'); continue; }
    labels.add(it.item); counts.set(it.item, 0);
    for (const r of it.packRecordRefs) if (!isObj(r) || packRecs.get(r.list + ':' + r.recordId) !== r.contentHash) fail('LEDGER_REF_NOT_IN_PACK', `remediation history ${it.item}: reference does not resolve to a record in the pack with the same content hash`);
  }
  if (isObj(h.authority) && !['ADMINISTRATOR', 'PROJECT_SCOPED', 'NONE'].includes(h.authority.audience)) bad('remediation history audience is not a declared class');
  const scoped = isObj(h.authority) && h.authority.audience === 'PROJECT_SCOPED';
  if (scoped) {   // R76: a delegated subset is constant-shape: no countable omission, no source head reference, no observation hash, every event carries the issue the viewer was freshly allowed to read
    if (Array.isArray(h.gaps) && h.gaps.some((g) => isObj(g) && (g.items !== null || g.events !== null))) bad('delegated remediation history reveals an omission count');
    if ((isObj(h.source) && (h.source.sourceItemCount !== null || h.source.setRef !== null)) || h.items.some((it) => isObj(it) && it.sourceHeadRef !== null)) bad('delegated remediation history carries a source reference');
    if (h.events.some((e) => isObj(e) && (e.observationHash !== null || !('issueId' in e)))) bad('delegated remediation history event is not in the delegated shape');
  }
  const last = new Map(); let prev = '';
  for (const e of h.events) {
    if (!isObj(e) || !labels.has(e.item) || Object.keys(e).some(k => HISTORY_FORBIDDEN.test(k)) || !['LINKED', 'LINK_REJECTED', 'RECURRED'].includes(e.type) || !isUtc(e.atUtc) || !isObj(e.evidence) || !HEX64.test(String(e.evidence.contentHash))) { bad('a remediation history event is malformed or carries a restricted field'); continue; }
    if (e.sequence !== (last.get(e.item) || 0) + 1) bad('remediation history sequence numbers are not contiguous per item');
    last.set(e.item, e.sequence); counts.set(e.item, counts.get(e.item) + 1);
    if (!/^(ir1_[0-9a-f]{24}|Issue [1-9][0-9]{0,4})$/.test(String(e.issueRef))) bad('remediation history issue reference is malformed');
    if ('issueId' in e && (!disclosed || !/^[0-9]{1,18}$/.test(String(e.issueId)))) bad('remediation history carries an issue id the declared authority does not cover');
    if (e.atUtc < prev) bad('remediation history events are not in time order'); prev = e.atUtc;
  }
  for (const it of h.items) if (isObj(it) && counts.get(it.item) !== it.eventCount) bad('remediation history event count differs from its items');
  if (!isObj(h.totals) || h.totals.items !== h.items.length || h.totals.events !== h.events.length) bad('remediation history totals differ');
  out.remediationHistory = true;
}
function verifyEnterprise(entries, manifest, ev, ent, fail, out) {
  try { verifyEnterpriseChecks(entries, manifest, ev, ent, fail, out); } catch (e) { fail('INVALID_ENTERPRISE', 'enterprise section could not be processed (' + (e && e.name ? e.name : 'error') + ')'); }
}
function verifyEnterpriseChecks(entries, manifest, ev, ent, fail, out) {
  const bad = (m) => fail('INVALID_ENTERPRISE', m);
  if (!isObj(ent) || ent.schema !== ENTERPRISE_SCHEMA) { bad('enterprise.json is missing, malformed or of an unsupported schema'); return; }
  // Every field of the format 5 manifest is bound to something: unknown fields, a different generation time or schema, or a different note fail.
  if (!sameKeys(manifest, ['format', 'formatVersion', 'generatedAtUtc', 'evidenceSchema', 'coverageOverall', 'evidenceCanonicalSha256', 'enterpriseSchema', 'enterpriseCanonicalSha256', 'runContentSha256', 'datasets', 'files', 'integrityNote'])) fail('MALFORMED_MANIFEST', 'format 5 manifest has missing or unexpected fields');
  if (manifest.generatedAtUtc !== ev.generatedAtUtc || manifest.evidenceSchema !== ev.schema) bad('manifest generation time or evidence schema differs from evidence.json');
  const unsignedV6 = manifest.formatVersion === 6 && (parseJsonEntry(entries, 'coverage-signature.json') || {}).status === 'UNSIGNED';
  if (manifest.integrityNote !== (manifest.formatVersion === 6 ? (unsignedV6 ? MANIFEST_NOTE_V6_UNSIGNED : MANIFEST_NOTE_V6) : MANIFEST_INTEGRITY_NOTE)) bad('manifest integrity note differs');
  if (Array.isArray(manifest.files) && manifest.files.some(f => !sameKeys(f, ['path', 'bytes', 'sha256']))) fail('MALFORMED_MANIFEST', 'file entry has unexpected fields');
  if (!HEX64.test(String(manifest.enterpriseCanonicalSha256)) || sha256(canonicalJson(ent)) !== manifest.enterpriseCanonicalSha256) fail('ENTERPRISE_HASH_MISMATCH', 'canonical hash of enterprise.json differs from the manifest');
  if (manifest.enterpriseSchema !== ENTERPRISE_SCHEMA) bad('manifest enterpriseSchema differs');
  if (ent.evidenceCanonicalSha256 !== manifest.evidenceCanonicalSha256) bad('enterprise.json names a different evidence hash');
  // datasets
  const ds = Array.isArray(ent.datasets) ? ent.datasets : null;
  if (!ds || ds.length === 0) { bad('datasets are missing'); return; }
  const kinds = new Set(), runSet = [], coverageStates = [];
  let jobId = null, ctx = null;
  ds.forEach((d, i) => {
    if (!isObj(d) || !COVERAGE_DATASETS.includes(d.kind) || kinds.has(d.kind)) { bad('dataset entry invalid or duplicated'); return; }
    if (i > 0 && isObj(ds[i - 1]) && ds[i - 1].kind > d.kind) bad('datasets are not in order');
    kinds.add(d.kind);
    if (d.manifestPath !== manifestPath(d.kind)) bad(`dataset ${d.kind}: manifest path differs`);
    const m = verifyDataset(entries, ev, d, (x) => fail('DATASET_INVALID', x));
    if (m) { runSet.push({ kind: d.kind, datasetHash: m.datasetHash }); coverageStates.push({ kind: d.kind, state: m.coverage.state }); if (jobId === null) { jobId = m.jobId; ctx = m.collectionContext; } else if (jobId !== m.jobId || ctx !== m.collectionContext) bad('datasets belong to different jobs or collection contexts'); }
    else coverageStates.push({ kind: d.kind, state: String(d.coverage && d.coverage.state) });
  });
  const runHash = chash({ kind: RUN_CONTENT_DOMAIN, datasets: [...runSet].sort((a, b) => (a.kind < b.kind ? -1 : 1)) });
  if (runSet.length === ds.length && (!isObj(ent.run) || ent.run.contentHash !== runHash || manifest.runContentSha256 !== runHash)) fail('RUN_HASH_MISMATCH', 'run content hash differs from the hash of the dataset hashes');
  if (!isObj(ent.run) || ent.run.jobId !== jobId || ent.run.collectionContext !== ctx || !isUtc(ent.run.committedAtUtc)) bad('run identity differs from the dataset manifests');
  if (!Array.isArray(manifest.datasets) || canonicalJson(manifest.datasets) !== canonicalJson(ds.map(d => ({ kind: d.kind, datasetId: d.datasetId, datasetHash: d.datasetHash, manifestHash: d.manifestHash })))) bad('manifest dataset summary differs from enterprise.json');
  // review scope
  const rs = ent.reviewScope;
  if (!isObj(rs) || !isUtc(rs.periodStartUtc) || !isUtc(rs.periodEndUtc) || rs.periodStartUtc > rs.periodEndUtc || typeof rs.statement !== 'string' || rs.statement.trim() === '' || !Array.isArray(rs.campaignRecordIds) || canonicalJson(rs.datasetKinds) !== canonicalJson([...kinds].sort())) bad('review scope is missing or inconsistent with the included datasets');
  // records, policies
  for (const [name, kind] of Object.entries(RECORD_LISTS)) verifyRecords(ent[name], kind, name, bad);
  verifyGovernanceLinks(ent, fail, out);
  verifyRemediationHistory(ent, fail, out);
  if (!Array.isArray(ent.policyVersions)) bad('policyVersions is not a list');
  else {
    const seen = new Map();
    for (const p of ent.policyVersions) {
      if (!sameKeys(p, ['schemaVersion', 'policyId', 'version', 'previous', 'createdAtUtc', 'rules', 'contentHash']) || !Number.isInteger(p.version) || p.version < 1 || !Array.isArray(p.rules)) { bad('a policy version is malformed'); continue; }
      if (p.contentHash !== chash({ schemaVersion: p.schemaVersion, policyId: p.policyId, version: p.version, previous: p.previous, createdAtUtc: p.createdAtUtc, rules: p.rules })) bad('policy version content hash differs');
      const k = p.policyId + '@' + p.version; if (seen.has(k)) bad('duplicate policy version'); seen.set(k, p);
    }
    for (const p of seen.values()) if (p.previous && seen.has(p.policyId + '@' + p.previous.version) && seen.get(p.policyId + '@' + p.previous.version).contentHash !== p.previous.contentHash) bad('policy version does not link to the recorded previous version');
  }
  // audit excerpt
  const a = ent.auditExcerpt;
  let truncated = false;
  if (!isObj(a) || !Array.isArray(a.entries) || !isUtc(a.periodStartUtc) || !isUtc(a.periodEndUtc) || typeof a.truncated !== 'boolean') bad('audit excerpt is missing or malformed');
  else {
    if (a.includedCount !== a.entries.length || a.entriesSha256 !== chash(a.entries)) bad('audit excerpt count or digest differs');
    const ids = new Set(); let prev = null;
    for (const e of a.entries) {
      if (!isObj(e) || typeof e.eventId !== 'string' || ids.has(e.eventId) || !isUtc(e.occurredAtUtc) || !['ALLOWED', 'DENIED', 'FAILED'].includes(e.outcome)) { bad('an audit entry is malformed or duplicated'); continue; }
      ids.add(e.eventId);
      if (prev && (prev.occurredAtUtc > e.occurredAtUtc || (prev.occurredAtUtc === e.occurredAtUtc && prev.eventId > e.eventId))) bad('audit entries are not in order');
      prev = e;
    }
    truncated = a.truncated === true || (a.totalInPeriod !== null && a.totalInPeriod > a.entries.length);
    if (truncated && a.truncated !== true) bad('audit excerpt is truncated but not marked truncated');
  }
  // chain link: compared with the run content hash; the chain entry is recomputed only when the pack carries its anchor (see chainStatus)
  if (ent.chainLink !== null && (!sameKeys(ent.chainLink, ['chainIndex', 'entryHash', 'runContentSha256']) || ent.chainLink.runContentSha256 !== runHash || !HEX64.test(String(ent.chainLink.entryHash)))) fail('CHAIN_LINK_MISMATCH', 'chain link does not name this run content hash');
  out.chain = chainStatus(ent, runHash, fail);
  out.segment = verifyChainSegment(ent, fail);
  out.drift = driftStatus(ent, manifest, fail);
  // coverage limitations: the notices the evidence REQUIRES must be present (a pack cannot omit them)
  const need = new Set(['INTEGRITY_NOT_AUTHENTICITY', 'RECORD_SET_NOT_PROVEN_COMPLETE', 'CHAIN_NOT_RECOMPUTED_IN_PACK']);
  for (const c of coverageStates) if (c.state !== 'COMPLETE') need.add('DATASET_NOT_COMPLETE:' + c.kind);
  if (coverageStates.some(c => c.state !== 'COMPLETE')) need.add('COVERAGE_NOT_COMPLETE');
  for (const k of COVERAGE_DATASETS) if (!kinds.has(k)) need.add('DATASET_NOT_INCLUDED:' + k);
  if (truncated) need.add('AUDIT_EXCERPT_TRUNCATED');
  if (ent.remediationHistory !== undefined) need.add('REMEDIATION_HISTORY_REDACTED_SUBSET');
  const have = new Set(Array.isArray(ent.coverageLimitations) ? ent.coverageLimitations.filter(l => isObj(l) && typeof l.text === 'string' && l.text.trim() !== '').map(l => l.id) : []);
  for (const id of need) if (!have.has(id)) fail('COVERAGE_NOTICE_MISSING', id);
  // integrity metadata
  const ig = ent.integrity;
  if (!isObj(ig) || ig.authorship !== 'NOT_ATTESTED' || ig.claims !== 'INTEGRITY_AND_INTERNAL_CONSISTENCY_ONLY' || ig.statement !== (manifest.formatVersion === 6 ? (unsignedV6 ? INTEGRITY_STATEMENT_V6_UNSIGNED : INTEGRITY_STATEMENT_V6) : INTEGRITY_STATEMENT)) bad('integrity metadata is missing or claims more than integrity');
  // report binds the enterprise hash
  const pdf = entries.get('report.pdf');
  if (pdf) { const t = pdf.toString('latin1'); if (!t.includes(manifest.enterpriseCanonicalSha256.slice(0, 32)) || !t.includes(manifest.enterpriseCanonicalSha256.slice(32))) fail('REPORT_EVIDENCE_MISMATCH', 'report.pdf does not state the enterprise section hash'); }
}

// ---- ZIP container (hardened; fails closed; the same rules apply to every format) ---------------------------------------------------------------------
// Documented limits. A legitimate format 5 pack holds at most 5 datasets x (1000 chunks + 1 manifest) + 10 base files = 5015 entries and at most 400 export
// pages of 3.4 MB; a pack above these limits is refused, not partially read. Each refusal has a named code (listed in the README of the pack).
//   MAX_ENTRIES      entries in the central directory (TOO_MANY_ENTRIES)
//   MAX_ENTRY_BYTES  declared compressed or uncompressed size of one entry, 256 MiB (ENTRY_TOO_LARGE); inflation is also cut off at the declared size
//   MAX_TOTAL_BYTES  sum of the declared uncompressed sizes, 1.5 GiB (ARCHIVE_TOO_LARGE)
//   MAX_NAME_BYTES   bytes of an entry name (UNSAFE_PATH)
export const ZIP_LIMITS = Object.freeze({ MAX_ENTRIES: 5100, MAX_ENTRY_BYTES: 268435456, MAX_TOTAL_BYTES: 1610612736, MAX_NAME_BYTES: 255 });
const utf8Strict = new TextDecoder('utf-8', { fatal: true });
const show = (n) => JSON.stringify(String(n).replace(/[\u0000-\u001f\u007f-\u009f]/g, '?').slice(0, 80));
// Why an entry name is refused, or null. Applied to the central directory name; the local header name must equal it byte for byte.
function nameProblem(raw) {
  let n;
  try { n = utf8Strict.decode(raw); } catch { return 'name is not valid UTF-8'; }
  if (raw.length === 0) return 'empty name';
  if (raw.length > ZIP_LIMITS.MAX_NAME_BYTES) return 'name is too long';
  if (/[\u0000-\u001f\u007f-\u009f]/.test(n)) return 'name contains a NUL or control character';
  if (n.includes('\\')) return 'name contains a backslash';
  if (n.startsWith('/')) return 'absolute path';
  if (/^[A-Za-z]:/.test(n)) return 'drive letter';
  if (n.endsWith('/')) return 'directory entry';
  if (n.includes('..')) return 'path traversal';
  if (n.split('/').some((x) => x === '' || x === '.')) return 'empty or current-directory path segment';
  return null;
}
function hasZip64Extra(extra) {
  let q = 0;
  while (q + 4 <= extra.length) { const id = extra.readUInt16LE(q), len = extra.readUInt16LE(q + 2); if (id === 0x0001) return true; q += 4 + len; }
  return false;
}
export function readZip(buf) {
  const L = ZIP_LIMITS, entries = new Map(), failures = [];
  const stop = (code, detail) => ({ entries: new Map(), failures: [detail ? `${code}: ${detail}` : code] });
  if (buf.length < 22) return stop('NOT_A_ZIP', 'end-of-central-directory record not found');
  const candidates = [];
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50 && i + 22 + buf.readUInt16LE(i + 20) === buf.length) candidates.push(i);
  if (candidates.length === 0) return stop('NOT_A_ZIP', 'end-of-central-directory record not found');
  if (candidates.length > 1) return stop('ZIP_CORRUPT', 'more than one end-of-central-directory record is consistent with the archive length');
  const eocd = candidates[0];
  const disk = buf.readUInt16LE(eocd + 4), cdDisk = buf.readUInt16LE(eocd + 6), countDisk = buf.readUInt16LE(eocd + 8), count = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdOff = buf.readUInt32LE(eocd + 16);
  if (count === 0xFFFF || cdSize === 0xFFFFFFFF || cdOff === 0xFFFFFFFF || (eocd >= 20 && buf.readUInt32LE(eocd - 20) === 0x07064b50)) return stop('ZIP64_UNSUPPORTED', 'zip64 archives are not supported');
  if (disk !== 0 || cdDisk !== 0 || countDisk !== count) return stop('ZIP_MULTIDISK_UNSUPPORTED', 'multi-disk archives are not supported');
  if (count > L.MAX_ENTRIES) return stop('TOO_MANY_ENTRIES', `${count} entries, limit ${L.MAX_ENTRIES}`);
  if (cdOff + cdSize > eocd) return stop('ZIP_CORRUPT', 'central directory is out of range');
  // pass 1: central directory. Names, flags, method and declared sizes are judged before any data is touched.
  const recs = [], seen = new Set(), seenFold = new Set();
  let p = cdOff, total = 0, structural = false;
  for (let n = 0; n < count; n++) {
    if (p + 46 > cdOff + cdSize || buf.readUInt32LE(p) !== 0x02014b50) { failures.push('ZIP_CORRUPT: bad central directory'); structural = true; break; }
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), lho = buf.readUInt32LE(p + 42);
    if (p + 46 + nlen + xlen + clen > cdOff + cdSize) { failures.push('ZIP_CORRUPT: bad central directory'); structural = true; break; }
    const rawName = buf.subarray(p + 46, p + 46 + nlen), extra = buf.subarray(p + 46 + nlen, p + 46 + nlen + xlen);
    p += 46 + nlen + xlen + clen;
    let name = null; try { name = utf8Strict.decode(rawName); } catch { name = rawName.toString('latin1'); }
    if (seen.has(name)) { failures.push(`DUPLICATE_ENTRY: ${show(name)}`); continue; }
    seen.add(name);
    if (seenFold.has(name.toLowerCase())) { failures.push(`DUPLICATE_ENTRY_CASE_INSENSITIVE: ${show(name)}`); continue; }
    seenFold.add(name.toLowerCase());
    const bad = nameProblem(rawName);
    if (bad) { failures.push(`UNSAFE_PATH: ${show(name)} (${bad})`); continue; }
    if ((flags & 0x2041) !== 0) { failures.push(`ENCRYPTED_ENTRY: ${name}`); continue; }
    if (csize === 0xFFFFFFFF || usize === 0xFFFFFFFF || lho === 0xFFFFFFFF || hasZip64Extra(extra)) { failures.push(`ZIP64_UNSUPPORTED: ${name}`); continue; }
    if (method !== 0 && method !== 8) { failures.push(`UNSUPPORTED_COMPRESSION_METHOD: ${name} (method ${method})`); continue; }
    if (usize > L.MAX_ENTRY_BYTES || csize > L.MAX_ENTRY_BYTES) { failures.push(`ENTRY_TOO_LARGE: ${name}`); continue; }
    total += usize;
    recs.push({ name, method, crc, csize, usize, nlen, lho });
  }
  if (!structural && p !== cdOff + cdSize) failures.push('ZIP_CORRUPT: central directory size differs from the entries it holds');
  if (total > L.MAX_TOTAL_BYTES) return stop('ARCHIVE_TOO_LARGE', `declared uncompressed size ${total} exceeds ${L.MAX_TOTAL_BYTES}`);
  // pass 2: local headers and data ranges. Ranges must lie before the central directory and must not overlap each other.
  const ranges = [];
  for (const r of recs) {
    if (r.lho + 30 > cdOff) { failures.push(`ENTRY_OUT_OF_RANGE: ${r.name}`); continue; }
    const lho = r.lho;
    if (buf.readUInt32LE(lho) !== 0x04034b50) { failures.push(`ZIP_CORRUPT: bad local header for ${r.name}`); continue; }
    if (buf.readUInt16LE(lho + 26) !== r.nlen || lho + 30 + r.nlen > cdOff || buf.subarray(lho + 30, lho + 30 + r.nlen).toString('utf8') !== r.name) { failures.push(`ZIP_CORRUPT: local header name differs from central directory for ${r.name}`); continue; }
    const lflags = buf.readUInt16LE(lho + 6);
    if ((lflags & 0x2041) !== 0) { failures.push(`ENCRYPTED_ENTRY: ${r.name}`); continue; }
    if (buf.readUInt16LE(lho + 8) !== r.method) { failures.push(`ZIP_CORRUPT: local header method differs from central directory for ${r.name}`); continue; }
    // without a data descriptor (bit 3) the local header repeats CRC and sizes; they must agree with the central directory
    if ((lflags & 8) === 0 && (buf.readUInt32LE(lho + 14) !== r.crc || buf.readUInt32LE(lho + 18) !== r.csize || buf.readUInt32LE(lho + 22) !== r.usize)) { failures.push(`ZIP_CORRUPT: local header CRC or sizes differ from central directory for ${r.name}`); continue; }
    r.ds = lho + 30 + r.nlen + buf.readUInt16LE(lho + 28);
    r.end = r.ds + r.csize;
    ranges.push(r);
  }
  ranges.sort((a, b) => a.lho - b.lho || a.end - b.end);
  const refused = new Set();
  for (let i = 0; i < ranges.length; i++) {
    const r = ranges[i];
    if (r.end > cdOff) { failures.push(`ENTRY_OUT_OF_RANGE: ${r.name}`); refused.add(r.name); }
    if (i > 0 && r.lho < ranges[i - 1].end) { failures.push(`ENTRY_OVERLAP: ${ranges[i - 1].name} and ${r.name}`); refused.add(r.name); refused.add(ranges[i - 1].name); }
  }
  // pass 3: data
  for (const r of ranges) {
    if (refused.has(r.name)) continue;
    let data = null, reason = 'ZIP_UNREADABLE';
    try {
      const raw = buf.subarray(r.ds, r.end);
      data = r.method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: Math.max(r.usize, 1) });
    } catch (e) { data = null; if (e && e.code === 'ERR_BUFFER_TOO_LARGE') reason = 'ENTRY_EXPANDS_BEYOND_DECLARED_SIZE'; }
    if (!data) { failures.push(reason === 'ZIP_UNREADABLE' ? `ZIP_UNREADABLE: ${r.name} (method ${r.method})` : `${reason}: ${r.name}`); continue; }
    if (data.length !== r.usize || crc32(data) !== r.crc) { failures.push(`ZIP_CRC_MISMATCH: ${r.name}`); continue; }
    entries.set(r.name, Buffer.from(data));
  }
  return { entries, failures };
}

// ---- verified fields and not verified fields ------------------------------------------------------------------------------------------------------------
// The result and the printed output name exactly which fields this run recomputed (verified) and which it did not (not verified). Nothing outside the verified
// list is claimed. Entries are [id, first format that has the field, text]. Every id is also listed in the pack README and in docs/enterprise/OFFLINE_VERIFIER.md.
export const INTEGRITY_CLAIM = 'This verifies integrity and internal consistency only (files unmodified and mutually consistent). It does not prove who created the pack, that Jira data is unchanged, or any compliance status.';
export const VERIFIED_FIELDS = Object.freeze([
  ['ARCHIVE_STRUCTURE', 2, 'ZIP container: entry names, entry count and size limits, CRC-32 and sizes of every entry, no overlapping, encrypted, zip64 or unsupported-method entries, local header names equal central directory names.'],
  ['FILE_SET_AND_HASHES', 2, 'The file set is exactly the one the format defines, and the size and SHA-256 of every file listed in manifest.json are recomputed.'],
  ['EVIDENCE_SCHEMA_AND_HASH', 2, 'evidence.json matches its documented schema shape, its totals are internally consistent and its canonical SHA-256 equals the manifest value.'],
  ['REPORT_BINDING', 2, 'report.pdf is a PDF that states the evidence hash and the account and project figures of evidence.json (only these statements are checked, not the rest of the report).'],
  ['CSV_REGENERATION', 3, 'findings.csv, project_access.csv and group_project_access.csv are regenerated from evidence.json and equal the files byte for byte.'],
  ['COVERAGE_CONSISTENCY', 4, 'coverage.csv is regenerated from evidence.json; the overall coverage state is the least favourable dataset state; incomplete coverage is disclosed and never reported as an evaluated public-access check.'],
  ['ENTERPRISE_SECTION_HASH', 5, 'enterprise.json canonical SHA-256 equals the manifest value, the manifest has no unexpected fields and the integrity metadata claims integrity only.'],
  ['DATASET_HASHES', 5, 'Every dataset chunk hash, count and size, the dataset hash (from the chunk hashes) and the dataset manifest hash are recomputed from the files and agree with enterprise.json and evidence.json coverage.'],
  ['RUN_CONTENT_HASH', 5, 'The run content hash is recomputed from the dataset hashes and agrees with enterprise.json and the manifest.'],
  ['RECORD_HASHES_AND_LINEAGE', 5, 'For decisions, approvals, exceptions, remediation and verification outcomes: record id derivation, content hash, ordering, supersedes pointers (resolving, hash-matching, no forks, no duplicates, no time regression).'],
  ['SIGNOFF_REFERENCES', 5, 'Every approval target {kind, recordId, contentHash} exists in the decisions of the pack with the same content hash, the same review item and no later creation time; campaign sign-off targets are named in the review scope.'],
  ['LEDGER_REFERENCES', 5, 'Exception decision and approval references, remediation decision and verification references and verification remediation and prior references resolve to records in the pack with matching content hashes.'],
  ['LEDGER_SEQUENCE_CONTINUITY', 5, 'Per review item, decision and remediation sequence numbers run 1..k in creation order without gaps or duplicates, each record supersedes the previous one, each item has one root per record kind and no lineage crosses items or loops.'],
  ['POLICY_VERSION_HASHES', 5, 'Policy version content hashes and previous-version links are recomputed.'],
  ['AUDIT_EXCERPT_DIGEST', 5, 'The audit excerpt count, digest and ordering are recomputed and a truncated excerpt is marked truncated.'],
  ['REQUIRED_LIMITATIONS_PRESENT', 5, 'The coverage limitations that the evidence requires are present with text.'],
  ['REMEDIATION_HISTORY_SUBSET', 5, 'Only when the pack carries remediationHistory: it declares itself a redacted subset, its own digest, typed gap counts, item and event counts, ordering and pack references are recomputed, and no restricted field or undeclared issue id is present.'],
  ['CHAIN_ENTRY_RECOMPUTED', 5, 'The chain entry named by the chain link was recomputed from the anchor recorded in the pack and bound to the run content hash.'],
]);
export const NOT_VERIFIED_FIELDS = Object.freeze([
  ['AUTHORSHIP_AND_ORIGIN', 2, 'Who created the pack, and that FirstTry produced it. The exact statement for this pack depends on its authenticity state (see authenticityStatement).'],
  ['JIRA_STATE', 2, 'That the recorded evidence matches the Jira site at collection time or now, including the coverage states as recorded by the producer.'],
  ['VERIFIER_SELF', 2, 'verify.mjs inside the pack is hash-listed like any file but cannot vouch for itself: use a copy of the verifier obtained independently of the pack.'],
  ['REPORT_AND_README_TEXT', 2, 'The text of report.pdf beyond the hash and figure statements named above, and README.txt, are hash-listed only.'],
  ['REGULATORY_STATUS', 2, 'Any regulatory, compliance or audit status. Verification is not a certification.'],
  ['COMPLETENESS_ASSERTED_BY_PRODUCER', 2, 'Format 2 and 3 packs assert completeness flags that were never verified; this run only checks that they are present and consistent.'],
  ['RECORD_SET_COMPLETENESS', 5, 'That the pack holds every record that exists: records can be missing without any hash disagreeing, except where a sequence gap or a dangling pointer shows it.'],
  ['ACTOR_IDENTITY_AND_ENTITLEMENT', 5, 'Who the actors were and whether they were entitled to act. Actors are pack-local labels; the separation flags are product flags, and only their consistency with the labels is checked.'],
  ['RECORD_PAYLOAD_SEMANTICS', 5, 'Payload fields other than those named under the verified fields: request fingerprints, evidence references (their snapshots are not in the pack), policy references, justification text and outcome validity.'],
  ['POLICY_RULE_EVALUATION', 5, 'Whether the policy rules were applied correctly; only the policy version hashes and links are recomputed.'],
  ['AUDIT_EXCERPT_COMPLETENESS_AND_ORIGIN', 5, 'That the audit excerpt holds every audit event of the period or matches the application audit log; only its own digest, count and order are recomputed.'],
  ['REMEDIATION_HISTORY_COMPLETENESS', 5, 'Only when the pack carries remediationHistory: that it shows every remediation event that exists. It is a subset limited by the exporter authority at export time; omitted, expired, deleted, unavailable and pending records are only counted, and the internal chain is not in the pack.'],
  ['DATASET_CONTENT_ACCURACY', 5, 'That the items inside dataset chunks are what Jira held; only their hashes, counts and sizes are recomputed.'],
]);
// ---- authenticity statement: ONE function states, per authenticity state, what the signature establishes and what it does not. -----------------------------------
// Used by fieldsFor (AUTHORSHIP_AND_ORIGIN, COVERAGE_SIGNATURE) and by the AUTHENTICITY dimension, so the text and JSON output cannot disagree. The word "unsigned" is produced only for
// NOT_SIGNED (historical formats before 6 and an explicitly UNSIGNED format 6 pack); every signed state avoids it.
const SIGNATURE_LIMITS = 'A signature does not establish source accuracy, source completeness, actor identity or entitlement, compliance status, or any real customer outcome.';
const SUPPORTED_FORMATS = Object.freeze([2, 3, 4, 5, 6]);
export function authenticityStatement(version, authenticity) {
  const a = authenticity && typeof authenticity === 'object' ? authenticity : null;
  const st = SUPPORTED_FORMATS.includes(version) ? (version >= 6 ? (a ? String(a.status) : 'NOT_ASSESSED') : 'NOT_SIGNED') : 'NOT_ASSESSED';
  const key = a && a.keyId ? ' (key ' + a.keyId + ')' : '';
  switch (st) {
    case 'NOT_SIGNED': return typeof version === 'number' && version >= 6
      ? 'The pack is unsigned' + (a && a.reason ? ' (reason: ' + a.reason + ')' : '') + ' and nobody is attested. Who created the pack, and that FirstTry produced it, is not established.'
      : 'The pack is unsigned (format ' + version + ' has no signature) and nobody is attested. Who created the pack, and that FirstTry produced it, is not established.';
    case 'UNVERIFIED_KEY_PROVENANCE': return 'The coverage manifest carries a signature that is valid for its embedded key' + key + ', but no trusted key fingerprint was supplied, so nothing is established about who holds that key or that FirstTry produced the pack. Compare the fingerprint with an independently published value. ' + SIGNATURE_LIMITS;
    case 'VERIFIED': return 'The coverage manifest carries a valid signature' + key + ' by a key whose fingerprint is in the trusted set you supplied: the holder of that key signed this exact coverage manifest. The signing time is the signer\'s own claim inside that manifest and is not independently timestamped. ' + SIGNATURE_LIMITS;
    case 'VERIFIED_BUT_KEY_LATER_REVOKED': return 'The coverage manifest carries a valid signature' + key + ' by a trusted key that was revoked' + (a.revokedAtUtc ? ' at ' + a.revokedAtUtc : '') + '. The generation time stated inside the signed manifest is earlier than the revocation, but that time is the signer\'s own claim and is not independently timestamped: this run cannot show that the signing happened before the revocation, so treat it as a lapsed key. The holder of that key signed this exact coverage manifest. ' + SIGNATURE_LIMITS;
    case 'NOT_ASSESSED': return 'Authenticity was NOT assessed' + (SUPPORTED_FORMATS.includes(version) ? '' : ' (the format ' + (typeof version === 'number' ? version : '(unreadable)') + ' is not one this verifier supports, or the manifest could not be read)') + ': nothing is stated about signing, authorship or origin, and no conclusion about them should be drawn from this run. ' + SIGNATURE_LIMITS;
    default: return 'Authenticity is NOT established (' + st + (a && Array.isArray(a.failureCodes) && a.failureCodes.length > 0 ? ': ' + a.failureCodes.join(', ') : '') + '): do not rely on this pack as authentic. ' + SIGNATURE_LIMITS;
  }
}
const fieldsFor = (version, enterpriseOut) => {
  const v = VERIFIED_FIELDS.filter(([id, from]) => from <= version && (id !== 'CHAIN_ENTRY_RECOMPUTED' || (enterpriseOut.chain && enterpriseOut.chain.status === 'ANCHOR_ENTRY_RECOMPUTED')) && (id !== 'REMEDIATION_HISTORY_SUBSET' || enterpriseOut.remediationHistory === true)).map(([id, , text]) => ({ id, text }));
  const auth = version >= 6 ? enterpriseOut.authenticity : null, authText = authenticityStatement(version, auth);
  const nv = NOT_VERIFIED_FIELDS.filter(([id, from]) => from <= version && (id !== 'COMPLETENESS_ASSERTED_BY_PRODUCER' || version <= 3) && (id !== 'REMEDIATION_HISTORY_COMPLETENESS' || enterpriseOut.remediationHistory === true)).map(([id, , text]) => ({ id, text: id === 'AUTHORSHIP_AND_ORIGIN' ? 'Who created the pack, and that FirstTry produced it. ' + authText : text }));
  if (auth && (auth.status === 'VERIFIED' || auth.status === 'VERIFIED_BUT_KEY_LATER_REVOKED' || auth.status === 'UNVERIFIED_KEY_PROVENANCE')) v.push({ id: 'COVERAGE_SIGNATURE', text: 'The Ed25519 signature over the coverage manifest verifies against the embedded public key' + (auth.keyId ? ' (' + auth.keyId + ')' : '') + ' and binds the manifest digest and scope digest. Whether that key is trusted is the authenticity state reported separately (' + auth.status + ').' });
  if (version >= 5) {
    const c = enterpriseOut.chain || { status: 'CHAIN_NOT_RECOMPUTED_IN_PACK', reason: 'no chain data' }, d = enterpriseOut.drift || { status: 'NOT_RECOMPUTABLE', reason: 'NO_DRIFT_RESULT_IN_PACK' };
    if (c.status !== 'ANCHOR_ENTRY_RECOMPUTED') nv.push({ id: 'CHAIN_LINK_ENTRY', code: c.status, text: 'Chain link: ' + c.reason + '.' });
    nv.push({ id: 'CHAIN_HISTORY', code: 'CHAIN_NOT_RECOMPUTED_IN_PACK', text: 'The hash chain as a whole: entries before the linked one are not in the pack and are not recomputed.' });
    nv.push({ id: 'DRIFT', code: d.status, reason: d.reason, text: 'Drift between runs is NOT_RECOMPUTABLE here (' + d.reason + '): recomputation needs both cited evidence descriptors in the pack and the drift engine, and no drift result is reported as verified.' });
    if (enterpriseOut.campaignSignoffTargets > 0) nv.push({ id: 'CAMPAIGN_SIGNOFF_TARGET_CONTENT', text: `${enterpriseOut.campaignSignoffTargets} campaign sign-off target(s) are named in the review scope; the campaign records themselves are not in the pack, so their content hashes are not checked.` });
  }
  return { verified: v, notVerified: nv };
};

// ---- format 6: signed coverage manifest (DECLARED_COVERAGE) and signature (AUTHENTICITY) ---------------------------------------------------------------------
// Failure code families: DECLCOV_* (declared coverage), AUTH_* (signature/key), CHAIN_* (chain). Everything else is FILE_INTEGRITY.
// The signed bytes are 'ft.sign.v1\n' + canonicalJson({purpose, formatVersion, scopeDigest, contentDigest, keyId}) (src/domain/enterprise/signingPurpose.ts).
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const parseJsonEntry = (entries, name) => { try { const v = JSON.parse(entries.get(name).toString('utf8')); return isObj(v) ? v : null; } catch { return null; } };
function verifyCoverage(entries, manifest, ev, ent, out, fail) {
  const cm = parseJsonEntry(entries, 'coverage-manifest.json');
  const bad = (c, d) => fail('DECLCOV_' + c, d);
  out.coverageManifest = cm;
  if (!cm || cm.schema !== 'ft.pack-coverage/1' || cm.formatVersion !== 6 || !sameKeys(cm, ['schema', 'formatVersion', 'generatedAtUtc', 'scope', 'scopeDigest', 'bindings', 'sections', 'pending', 'pinnedHeads', 'sourceCompleteness']) || !isObj(cm.scope) || !isObj(cm.bindings) || !Array.isArray(cm.sections) || !Array.isArray(cm.pinnedHeads) || !isObj(cm.pending)) { bad('MANIFEST_INVALID', 'coverage-manifest.json is missing or malformed'); return; }
  if (cm.sourceCompleteness !== 'NOT_ESTABLISHED_BY_SIGNATURE') bad('MANIFEST_INVALID', 'sourceCompleteness statement differs');
  if (cm.generatedAtUtc !== manifest.generatedAtUtc) bad('BINDING', 'generation instant differs from manifest.json');
  if (!sameKeys(cm.scope, ['installationDigest', 'declaration']) || !HEX64.test(String(cm.scope.installationDigest)) || chash({ kind: 'ft.pack-scope/1', installationDigest: cm.scope.installationDigest, scope: cm.scope.declaration }) !== cm.scopeDigest) bad('SCOPE', 'scope declaration does not match its digest');
  const b = cm.bindings, runHash = ent.run && ent.run.contentHash;
  if (b.evidenceCanonicalSha256 !== manifest.evidenceCanonicalSha256 || b.enterpriseCanonicalSha256 !== manifest.enterpriseCanonicalSha256 || b.runContentSha256 !== runHash) bad('BINDING', 'coverage bindings differ from evidence/enterprise/run hashes');
  const fd = chash({ kind: 'ft.pack-files/1', files: manifest.files.filter((f) => !COVERAGE_FILES.includes(f.path) && f.path !== 'manifest.json').map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256 })).sort((x, y) => (x.path < y.path ? -1 : 1)) });
  if (b.filesDigest !== fd) bad('BINDING', 'a file of the pack differs from the set the signer declared (file replaced, added or removed)');
  const ids = new Set();
  for (const sct of cm.sections) {
    if (!sameKeys(sct, ['id', 'status', 'reason', 'count', 'digest']) || typeof sct.id !== 'string' || !['PRESENT', 'ABSENT', 'UNKNOWN'].includes(sct.status) || typeof sct.reason !== 'string' || !Number.isInteger(sct.count)) { bad('MANIFEST_INVALID', 'a section declaration is malformed'); continue; }
    if (ids.has(sct.id)) bad('MANIFEST_INVALID', 'duplicate section ' + sct.id);
    ids.add(sct.id);
    const ds = sct.id.startsWith('datasets.') ? (ent.datasets || []).find((d) => d.kind === sct.id.slice(9)) : null;
    const actual = sct.id === 'evidence' ? { v: ev, h: manifest.evidenceCanonicalSha256, n: 1 } : ds ? { v: ds, h: ds.datasetHash, n: ds.totalCount } : (() => { const v = ent[sct.id]; return v === undefined || v === null ? { v: null } : { v, h: chash(v), n: Array.isArray(v) ? v.length : sct.id === 'auditExcerpt' || sct.id === 'chainSegment' ? (v.entries || []).length : sct.id === 'remediationHistory' ? (v.totals && v.totals.items) : sct.id === 'reviewScope' ? (v.campaignRecordIds || []).length : 1 }; })();
    if (sct.status === 'PRESENT') {
      if (actual.v === null || actual.v === undefined) bad('SECTION_LOST', 'declared section ' + sct.id + ' is PRESENT in the signed manifest but missing from the pack (removed after signing)');
      else if (actual.h !== sct.digest || actual.n !== sct.count) bad('SECTION_MODIFIED', 'section ' + sct.id + ' differs from its declared digest or count');
    } else if (actual.v !== null && actual.v !== undefined) bad('SECTION_CONTRADICTED', 'section ' + sct.id + ' is declared ' + sct.status + ' but content is present');
  }
  for (const id of REQUIRED_SECTION_IDS) if (!ids.has(id)) bad('SECTION_UNDECLARED', 'required section ' + id + ' is not declared');
  for (const d of ent.datasets || []) if (!ids.has('datasets.' + d.kind)) bad('SECTION_UNDECLARED', 'dataset ' + d.kind + ' is not declared');
  for (const id of ids) if (id.startsWith('datasets.') && !(ent.datasets || []).some((d) => 'datasets.' + d.kind === id)) bad('SECTION_LOST', 'declared dataset ' + id + ' is missing');
  const seg = ent.chainSegment, ch = cm.pinnedHeads.find((h) => h && h.ledger === 'CHAIN');
  if (seg && ch && (ch.head !== seg.declaredHeadHash || ch.count !== seg.declaredHeadIndex + 1)) bad('HEAD_MISMATCH', 'chain segment head differs from the pinned head in the signed manifest');
  if (ch && !seg) bad('SECTION_LOST', 'a pinned chain head is declared but the chain segment is missing');
  for (const h of cm.pinnedHeads) if (!isObj(h) || typeof h.ledger !== 'string' || !(h.head === null || HEX64.test(String(h.head))) || !Number.isInteger(h.count)) bad('MANIFEST_INVALID', 'a pinned head is malformed');
  const pc = cm.pending;
  if (!sameKeys(pc, ['auditPending', 'migrationPending']) || [pc.auditPending, pc.migrationPending].some((x) => !(x === null || (Number.isInteger(x) && x >= 0)))) bad('MANIFEST_INVALID', 'pending counts are malformed');
  if (out.expectInstallation && cm.scope.installationDigest !== out.expectInstallation) bad('WRONG_INSTALLATION', 'the pack was issued for a different installation than expected');
}
const normFp = (x) => String(x).replace(/\s+/g, '').toLowerCase();
// ---- trusted key list (R76H): docs/trust/signing-keys/keys.json, schema ft.signing-key-list/1 ------------------------------------------------------------------
// The list is the source for rotation, revocation and historical verification. It is PUBLIC data (key id, fingerprint, environment, validity, status). It authenticates nothing by itself: the customer must obtain it
// (or the fingerprints in it) over a channel independent of the pack, and should pin the fingerprints in their own records. Entry: { keyId, algorithm: 'Ed25519', fingerprint, environment: staging|production,
// validFromUtc, status: active|retired|revoked|not_yet_published, retiredAtUtc, revokedAtUtc, revocationReason, revocationStrict }. A not_yet_published entry has no fingerprint and trusts nothing.
export const KEY_LIST_SCHEMA = 'ft.signing-key-list/1';
export function parseTrustedKeyList(j) {
  const errors = [], entries = [];
  if (!isObj(j) || j.schema !== KEY_LIST_SCHEMA || !Number.isInteger(j.version) || j.version < 1 || !Array.isArray(j.keys)) return { ok: false, errors: ['KEY_LIST_SHAPE'], entries, version: null };
  const seen = new Set();
  for (const k of j.keys) {
    if (!isObj(k) || !['staging', 'production'].includes(k.environment) || !['active', 'retired', 'revoked', 'not_yet_published'].includes(k.status)) { errors.push('KEY_LIST_ENTRY'); continue; }
    if (k.status === 'not_yet_published') { if (k.fingerprint !== null && k.fingerprint !== undefined) errors.push('KEY_LIST_UNPUBLISHED_HAS_FINGERPRINT'); continue; }
    if (k.algorithm !== 'Ed25519' || !/^rk_[0-9a-f]{16}$/.test(String(k.keyId)) || !HEX64.test(String(k.fingerprint)) || !String(k.fingerprint).startsWith(String(k.keyId).slice(3)) || !isUtc(k.validFromUtc)) { errors.push('KEY_LIST_ENTRY'); continue; }
    if (seen.has(k.keyId)) { errors.push('KEY_LIST_DUPLICATE'); continue; } seen.add(k.keyId);
    if (k.status === 'retired' && !isUtc(k.retiredAtUtc)) { errors.push('KEY_LIST_RETIRED_WITHOUT_INSTANT'); continue; }
    if (k.status === 'revoked' && (!isUtc(k.revokedAtUtc) || typeof k.revocationReason !== 'string' || k.revocationReason.length === 0)) { errors.push('KEY_LIST_REVOKED_WITHOUT_INSTANT_OR_REASON'); continue; }
    entries.push({ keyId: k.keyId, fingerprint: k.fingerprint, environment: k.environment, status: k.status, validFromUtc: k.validFromUtc, retiredAtUtc: k.status === 'retired' ? k.retiredAtUtc : (isUtc(k.retiredAtUtc) ? k.retiredAtUtc : null), revokedAtUtc: k.status === 'revoked' ? k.revokedAtUtc : null, revocationReason: k.status === 'revoked' ? k.revocationReason : null, revocationStrict: k.status === 'revoked' && k.revocationStrict === true });
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)], entries, version: j.version };
}
/** Verifier options derived from a parsed list: trusted fingerprints (every published key, so a revoked key yields a REVOKED verdict and not a vague "not trusted"), key history for revocation, and the list itself. */
export function optionsFromKeyList(parsed) {
  return { keyList: parsed.entries, trustedFingerprints: parsed.entries.map((e) => e.fingerprint), keyHistory: parsed.entries.map((e) => ({ keyId: e.keyId, fingerprint: e.fingerprint, revokedAtUtc: e.revokedAtUtc, revocationStrict: e.revocationStrict })) };
}
/** Environment, validity and retirement checks of a key-list entry against the instant a document was generated and the environment it declares. Returns failure codes (empty = acceptable). */
export function keyListChecks(entry, generatedAtUtc, declaredEnvironment, expectEnvironment) {
  const out = [], t = Date.parse(generatedAtUtc);
  if (expectEnvironment !== undefined && declaredEnvironment !== expectEnvironment) out.push(['AUTH_ENVIRONMENT_MISMATCH', 'the document declares environment ' + (declaredEnvironment === undefined ? '(none: unlabelled)' : declaredEnvironment) + ' but ' + expectEnvironment + ' was expected']);
  if (entry) {
    if (declaredEnvironment !== undefined && entry.environment !== declaredEnvironment) out.push(['AUTH_KEY_ENVIRONMENT_MISMATCH', 'the verifying key is published for ' + entry.environment + ' but the document declares ' + declaredEnvironment + ' (a ' + entry.environment + ' key cannot authenticate a ' + declaredEnvironment + ' document)']);
    if (expectEnvironment !== undefined && entry.environment !== expectEnvironment) out.push(['AUTH_KEY_ENVIRONMENT_MISMATCH', 'the verifying key is published for ' + entry.environment + ' but ' + expectEnvironment + ' was expected']);
    if (Number.isFinite(t) && Date.parse(entry.validFromUtc) > t) out.push(['AUTH_KEY_NOT_YET_VALID', 'the key was valid from ' + entry.validFromUtc + ' but the document claims generation at ' + generatedAtUtc]);
    if (Number.isFinite(t) && entry.status === 'retired' && entry.retiredAtUtc && Date.parse(entry.retiredAtUtc) < t) out.push(['AUTH_KEY_RETIRED', 'the key was retired at ' + entry.retiredAtUtc + ' and the document claims generation after that instant']);
  }
  return out;
}
function verifyAuthenticity(entries, manifest, cm, opts, fail) {
  const sf = parseJsonEntry(entries, 'coverage-signature.json');
  if (!sf || sf.schema !== 'ft.pack-coverage-signature/1') { fail('AUTH_SIGNATURE_FILE_INVALID', 'coverage-signature.json is missing or malformed'); return { status: 'SIGNATURE_INVALID' }; }
  if (sf.status === 'UNSIGNED') return { status: 'NOT_SIGNED', reason: String(sf.reason) };
  const bad = (st, d) => { fail('AUTH_' + st, d); return { status: st }; };
  const sig = sf.signature;
  if (sf.status !== 'SIGNED' || sf.purpose !== 'pack-coverage-v1' || sf.formatVersion !== 6 || !isObj(sig) || sig.purpose !== 'pack-coverage-v1' || sig.alg !== 'Ed25519' || !HEX64.test(String(sig.publicKey)) || !/^[0-9a-f]{128}$/.test(String(sig.value)) || !/^rk_[0-9a-f]{16}$/.test(String(sig.keyId)) || !HEX64.test(String(sig.fingerprint))) return bad('SIGNATURE_INVALID', 'signature record is malformed or for another purpose');
  if (!cm) return bad('SIGNATURE_INVALID', 'no coverage manifest to authenticate');
  if (sf.manifestDigest !== chash(cm)) return bad('SIGNATURE_INVALID', 'the coverage manifest is not the one that was signed (manifest replaced)');
  if (sf.scopeDigest !== cm.scopeDigest) return bad('SIGNATURE_INVALID', 'signature scope digest differs from the manifest');
  const fp = sha256(Buffer.from(sig.publicKey, 'hex'));
  if (fp !== sig.fingerprint || sig.keyId !== 'rk_' + fp.slice(0, 16)) return bad('SIGNATURE_INVALID', 'key id or fingerprint does not derive from the embedded public key');
  let good = false;
  try { good = edVerify(null, Buffer.from('ft.sign.v1\n' + canonicalJson({ purpose: 'pack-coverage-v1', formatVersion: 6, scopeDigest: sf.scopeDigest, contentDigest: sf.manifestDigest, keyId: sig.keyId }), 'utf8'), createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(sig.publicKey, 'hex')]), format: 'der', type: 'spki' }), Buffer.from(sig.value, 'hex')); } catch { good = false; }
  if (!good) return bad('SIGNATURE_INVALID', 'signature does not verify (wrong purpose, substituted key or modified content)');
  const base = { keyId: sig.keyId, fingerprint: fp, signedAtUtc: cm.generatedAtUtc };
  const trusted = opts.trustedFingerprints || [];
  if (trusted.length > 0 && !trusted.some((t) => { const n = normFp(t); return /^[0-9a-f]+$/.test(n) && n.length >= 32 && fp.startsWith(n); })) { fail('AUTH_KEY_NOT_TRUSTED', 'the signing key is not in the trusted fingerprint set'); return { status: 'KEY_NOT_TRUSTED', ...base }; }
  const declaredEnv = cm.scope && cm.scope.declaration ? cm.scope.declaration.signingEnvironment : undefined;
  const listEntry = Array.isArray(opts.keyList) ? opts.keyList.find((e) => fp === e.fingerprint) || null : null;
  const envFails = keyListChecks(listEntry, cm.generatedAtUtc, declaredEnv, opts.expectEnvironment);
  for (const [c, d] of envFails) fail(c, d);
  if (envFails.length > 0) return { status: envFails[0][0].replace(/^AUTH_/, ''), ...base, ...(declaredEnv !== undefined ? { environment: declaredEnv } : {}) };
  const hist = Array.isArray(opts.keyHistory) ? opts.keyHistory : null;
  let standing = 'KEY_NOT_REVOKED', revokedAtUtc = null;
  if (hist) {
    const e = hist.find((h) => h && h.keyId === sig.keyId);
    if (!e) standing = 'KEY_UNKNOWN_IN_HISTORY';
    else if (e.revokedAtUtc) { const at = Date.parse(e.revokedAtUtc), t = Date.parse(cm.generatedAtUtc); revokedAtUtc = e.revokedAtUtc; standing = e.revocationStrict || !Number.isFinite(t) || t >= at ? 'KEY_REVOKED' : 'VERIFIED_BUT_KEY_LATER_REVOKED'; }
  }
  if (standing === 'KEY_REVOKED') { fail('AUTH_KEY_REVOKED', 'the signing key was revoked at ' + revokedAtUtc + ' and the manifest states a generation time at or after that instant (the signer\'s own claim), or the revocation is strict'); return { status: 'KEY_REVOKED', ...base, revokedAtUtc }; }
  if (trusted.length === 0) return { status: 'UNVERIFIED_KEY_PROVENANCE', ...base, ...(declaredEnv !== undefined ? { environment: declaredEnv } : {}), note: 'signature is valid for the embedded key, but that key proves nothing about the issuer until its fingerprint is compared with an independently published value', keyStanding: standing, revokedAtUtc };
  return { status: standing === 'VERIFIED_BUT_KEY_LATER_REVOKED' ? 'VERIFIED_BUT_KEY_LATER_REVOKED' : 'VERIFIED', ...base, keyStanding: standing, revokedAtUtc, ...(declaredEnv !== undefined ? { environment: declaredEnv } : {}) };
}
const DIM_RE = { CHAIN_INTEGRITY: /^CHAIN_/, DECLARED_COVERAGE: /^DECLCOV_/, AUTHENTICITY: /^AUTH_/ };
function dimensionsOf(version, failures, out, opts, manifest) {
  const has = (re) => failures.some((f) => re.test(f));
  const fileFail = failures.some((f) => !Object.values(DIM_RE).some((re) => re.test(f)) && !/^STALE_PACK/.test(f));
  const cm = out.coverageManifest;
  const seg = out.segment || { status: 'NOT_IN_PACK' };
  const chain = out.chain || { status: 'CHAIN_NOT_RECOMPUTED_IN_PACK' };
  const ver = typeof version === 'number' ? version : null;
  const authentic = ver === 6 ? out.authenticity || { status: 'NOT_ASSESSED' } : ver !== null && SUPPORTED_FORMATS.includes(ver) ? { status: 'NOT_SIGNED', reason: 'format ' + ver + ' packs are unsigned' } : { status: 'NOT_ASSESSED', reason: 'format ' + (ver === null ? '(unreadable)' : ver) + ' is not assessed by this verifier' };
  const age = (() => { if (!manifest || !Number.isFinite(Date.parse(manifest.generatedAtUtc))) return { status: 'NOT_ASSESSED' }; const now = opts.now !== undefined ? Date.parse(opts.now) : Date.now(); const d = (now - Date.parse(manifest.generatedAtUtc)) / 86400000; const st = opts.maxAgeDays !== undefined && d > opts.maxAgeDays ? 'STALE' : 'AGE_REPORTED'; return { status: st, generatedAtUtc: manifest.generatedAtUtc, ageDays: Math.floor(d * 100) / 100, pinnedHeads: cm ? cm.pinnedHeads : null }; })();
  const historical = ver !== null && ver < 6 ? 'Format ' + ver + ' pack: no signed coverage manifest; completeness of declared sections and authenticity cannot be checked (weaker guarantee, verified under the rules of its own version).' : null;
  return {
    FILE_INTEGRITY: { status: fileFail ? 'FAILED' : 'VERIFIED' },
    CHAIN_INTEGRITY: { status: has(DIM_RE.CHAIN_INTEGRITY) ? 'FAILED' : seg.status === 'SEGMENT_LINKS_VERIFIED' ? 'SEGMENT_LINKS_VERIFIED' : chain.status, segment: seg, link: chain },
    AUTHENTICITY: (() => { const d = { ...authentic, ...(has(DIM_RE.AUTHENTICITY) && !String(authentic.status).match(/^(KEY_|SIGNATURE_)/) ? { status: 'FAILED' } : {}) }; if (d.status === 'FAILED') d.failureCodes = failures.filter((f) => DIM_RE.AUTHENTICITY.test(f) && (SUPPORTED_FORMATS.includes(ver) || !f.startsWith('AUTH_REQUIRED_BUT_UNSIGNED'))).map((f) => f.split(':')[0]); return { ...d, statement: authenticityStatement(ver, d) }; })(),
    DECLARED_COVERAGE: ver === 6 ? { status: has(DIM_RE.DECLARED_COVERAGE) ? 'FAILED' : 'VERIFIED', pending: cm ? cm.pending : null, scope: cm && cm.scope ? cm.scope.declaration : null } : { status: 'NOT_DECLARED', reason: historical },
    SOURCE_COMPLETENESS: { status: 'NOT_ESTABLISHED_BY_SIGNATURE', note: 'Neither a hash nor a signature shows that every source record was collected.' },
    ATTRIBUTION: { status: 'NOT_ESTABLISHED', note: 'Actors are pack-local labels; identity and entitlement are not attested.' },
    FRESHNESS: age,
    ...(historical ? { WEAKER_GUARANTEE: historical } : {}),
  };
}

export function verifyPack(buf, opts = {}) {
  const { entries, failures } = readZip(buf);
  const fail = (code, detail) => failures.push(detail ? `${code}: ${detail}` : code);
  const enterpriseOut = {};
  let manifest = null;
  if (entries.has('manifest.json')) {
    try { manifest = JSON.parse(entries.get('manifest.json').toString('utf8')); } catch { fail('MALFORMED_MANIFEST', 'manifest.json is not valid JSON'); }
  }
  const version = manifest && typeof manifest === 'object' && manifest !== null ? manifest.formatVersion : undefined;
  const entObj = version >= 5 ? parseEntry(entries, 'enterprise.json') : null;
  const EXPECTED = version === 2 ? EXPECTED_V2 : version === 4 ? EXPECTED_V4 : version >= 5 ? expectedV5(entObj, version === 6) : EXPECTED_V3;
  for (const name of EXPECTED) if (!entries.has(name)) fail('MISSING_FILE', name);
  for (const name of entries.keys()) if (!EXPECTED.includes(name)) fail('UNEXPECTED_FILE', name);
  if (manifest) {
    if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) { fail('MALFORMED_MANIFEST', 'manifest is not an object'); manifest = null; }
  }
  if (manifest) {
    if (manifest.format !== 'firsttry-evidence-pack' || (manifest.formatVersion !== 2 && manifest.formatVersion !== 3 && manifest.formatVersion !== 4 && manifest.formatVersion !== 5 && manifest.formatVersion !== 6)) { fail('UNSUPPORTED_FORMAT', `${manifest.format} v${manifest.formatVersion}`); manifest = null; }
  }
  if (manifest) {
    if (!Array.isArray(manifest.files) || typeof manifest.evidenceCanonicalSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(manifest.evidenceCanonicalSha256)) { fail('MALFORMED_MANIFEST', 'files/evidenceCanonicalSha256 invalid'); manifest = null; }
  }
  if (manifest) {
    const listed = new Map();
    for (const f of manifest.files) {
      if (!f || typeof f.path !== 'string' || !Number.isInteger(f.bytes) || typeof f.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(f.sha256)) { fail('MALFORMED_MANIFEST', 'file entry invalid'); continue; }
      if (listed.has(f.path)) fail('MALFORMED_MANIFEST', `duplicate manifest entry ${f.path}`);
      listed.set(f.path, f);
    }
    for (const name of EXPECTED.filter(n => n !== 'manifest.json')) if (!listed.has(name)) fail('MANIFEST_OMITS_FILE', name);
    for (const name of listed.keys()) if (!EXPECTED.includes(name) || name === 'manifest.json') fail('MANIFEST_LISTS_UNEXPECTED_FILE', name);
    for (const [name, f] of listed) {
      const data = entries.get(name);
      if (!data) continue;
      if (data.length !== f.bytes) fail('SIZE_MISMATCH', name);
      if (sha256(data) !== f.sha256) fail('HASH_MISMATCH', name);
    }
    // evidence.json: parse, schema, canonical hash, report binding
    if (entries.has('evidence.json')) {
      let ev = null;
      try { ev = JSON.parse(entries.get('evidence.json').toString('utf8')); } catch { fail('MALFORMED_EVIDENCE', 'evidence.json is not valid JSON'); }
      if (ev) {
        const completenessOk = version >= 4 ? !!(ev.collection && ev.collection.coverage && typeof ev.collection.coverage === 'object') : !!(ev.collection && ev.collection.pagination && ev.collection.pagination.usersComplete === true && ev.collection.pagination.projectsComplete === true);
        const ok = ev && ev.schema === SCHEMA[version] && ev.collection && typeof ev.collection.collectedAtUtc === 'string' && ev.collection.pagination && completenessOk
          && ev.accounts && Number.isInteger(ev.accounts.total) && ev.projects && Array.isArray(ev.projects.inventory) && ev.evaluation && typeof ev.evaluation === 'object' && Array.isArray(ev.limitations) && Array.isArray(ev.observations);
        if (!ok) fail(ev && ev.schema !== SCHEMA[version] ? 'UNSUPPORTED_SCHEMA' : 'INVALID_EVIDENCE', 'evidence.json fails the documented schema or is incomplete/partial');
        else {
          const h = sha256(canonicalJson(ev));
          if (h !== manifest.evidenceCanonicalSha256) fail('EVIDENCE_HASH_MISMATCH', 'canonical hash of evidence.json differs from the manifest');
          if (ev.accounts.total !== ev.accounts.byType.atlassian + ev.accounts.byType.customer + ev.accounts.byType.app + ev.accounts.byType.other) fail('INVALID_EVIDENCE', 'account totals are inconsistent');
          if (ev.projects.total !== ev.projects.inventory.length) fail('INVALID_EVIDENCE', 'project total does not match the inventory');
          if (version >= 4) {
            for (const problem of coverageProblems(ev, manifest)) fail('INVALID_EVIDENCE', problem);
            if (csvRows(entries.get('coverage.csv') || Buffer.alloc(0)) !== 6) fail('CSV_EVIDENCE_MISMATCH', 'coverage.csv rows differ from evidence.json');
            try { if (entries.has('coverage.csv') && entries.get('coverage.csv').toString('utf8') !== expectedCoverageCsv(ev.collection.coverage)) fail('CSV_EVIDENCE_MISMATCH', 'coverage.csv values differ from evidence.json'); } catch { fail('INVALID_EVIDENCE', 'coverage records are malformed'); }
          }
          if (version >= 3) {
            const ag = ev.accessGrants;
            if (!ag || typeof ag !== 'object' || !GRANT_STATUS.includes(ag.status) || !Array.isArray(ag.findings) || !Array.isArray(ag.projects) || !Array.isArray(ag.groupProjectAccess)) fail('INVALID_EVIDENCE', 'accessGrants section is missing or malformed');
            else {
              if (ag.status === 'NOT_EVALUATED' && (ag.findings.length || ag.projects.length || ag.groupProjectAccess.length)) fail('INVALID_EVIDENCE', 'NOT_EVALUATED access grants must not carry findings');
              if (csvRows(entries.get('findings.csv') || Buffer.alloc(0)) !== ag.findings.length + (version >= 4 && ev.collection.coverage && ev.collection.coverage.overall !== 'COMPLETE' ? 1 : 0)) fail('CSV_EVIDENCE_MISMATCH', 'findings.csv rows differ from evidence.json');
              if (csvRows(entries.get('group_project_access.csv') || Buffer.alloc(0)) !== ag.groupProjectAccess.length) fail('CSV_EVIDENCE_MISMATCH', 'group_project_access.csv rows differ from evidence.json');
              if (csvRows(entries.get('project_access.csv') || Buffer.alloc(0)) !== ag.projects.length * 2) fail('CSV_EVIDENCE_MISMATCH', 'project_access.csv rows differ from evidence.json');
              try {
                const exp = expectedCsv(ag, version >= 4 ? ev.collection.coverage : undefined);
                for (const name of Object.keys(exp)) { const got = entries.get(name); if (got && got.toString('utf8') !== exp[name]) fail('CSV_EVIDENCE_MISMATCH', name + ' values differ from evidence.json'); }
              } catch { fail('INVALID_EVIDENCE', 'accessGrants records are malformed'); }
            }
          }
          const pdf = entries.get('report.pdf');
          if (pdf) {
            const t = pdf.toString('latin1');
            if (!t.startsWith('%PDF-')) fail('REPORT_NOT_PDF', 'report.pdf is not a PDF');
            else if (!t.includes(manifest.evidenceCanonicalSha256.slice(0, 32)) || !t.includes(manifest.evidenceCanonicalSha256.slice(32))) fail('REPORT_EVIDENCE_MISMATCH', 'report.pdf does not state the evidence hash');
            else if (!t.includes(`${ev.accounts.total} accounts`) || !t.includes(`${ev.projects.total} projects.`)) fail('REPORT_EVIDENCE_MISMATCH', 'report.pdf figures differ from evidence.json');
            else if (version >= 4 && !(ev.collection.coverage && t.includes(`Coverage state: ${ev.collection.coverage.overall}`))) fail('REPORT_EVIDENCE_MISMATCH', 'report.pdf does not state the coverage state of evidence.json');
          }
          if (version >= 5) verifyEnterprise(entries, manifest, ev, entObj, fail, enterpriseOut);
          if (version === 6 && isObj(entObj)) { enterpriseOut.expectInstallation = opts.expectInstallation; try { verifyCoverage(entries, manifest, ev, entObj, enterpriseOut, fail); } catch { fail('DECLCOV_MANIFEST_INVALID', 'coverage could not be processed'); } enterpriseOut.authenticity = verifyAuthenticity(entries, manifest, enterpriseOut.coverageManifest, opts, fail); }
        }
      }
    }
  }
  if (opts.requireSigned || (opts.trustedFingerprints || []).length > 0) { const st = version === 6 && enterpriseOut.authenticity ? enterpriseOut.authenticity.status : 'NOT_SIGNED'; if (st === 'NOT_SIGNED') fail('AUTH_REQUIRED_BUT_UNSIGNED', SUPPORTED_FORMATS.includes(version) ? 'a signature or trusted key was demanded but this pack carries no signature (unsigned or historical format)' : 'a signature or trusted key was demanded but authenticity could not be assessed for this input (unsupported format or unreadable manifest)'); }
  if (opts.maxAgeDays !== undefined && manifest && Number.isFinite(Date.parse(manifest.generatedAtUtc)) && ((opts.now !== undefined ? Date.parse(opts.now) : Date.now()) - Date.parse(manifest.generatedAtUtc)) / 86400000 > opts.maxAgeDays) fail('STALE_PACK', 'pack is older than the allowed age');
  const ok = failures.length === 0 && manifest !== null && typeof version === 'number';
  // Fields are reported only for a pack that passed every check: a failed run claims nothing.
  return {
    ok: failures.length === 0, failures, authenticityAssessed: SUPPORTED_FORMATS.includes(version) && (version < 6 || !!enterpriseOut.authenticity), evidenceSha256: manifest ? manifest.evidenceCanonicalSha256 : null, formatVersion: typeof version === 'number' ? version : null, integrityClaim: INTEGRITY_CLAIM,
    dimensions: dimensionsOf(version, failures, enterpriseOut, opts, manifest), fields: ok ? fieldsFor(version, enterpriseOut) : null, statuses: ok && version >= 5 ? { drift: enterpriseOut.drift, chain: enterpriseOut.chain } : null,
  };
}

const isMain = process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href || (process.argv[1] && process.argv[1].endsWith('verify.mjs'));
if (isMain && !process.env.FT_VERIFY_NO_MAIN) {
  const args = process.argv.slice(2), json = args.includes('--json');
  const VALUE = ['--trusted-key-fingerprint', '--trusted-keys', '--key-history', '--expect-installation', '--environment', '--max-age-days', '--now'], FLAGS = ['--json', '--require-signed', '--require-authentic'];
  const opts = { trustedFingerprints: [] }; let path = null; let usage = false; let requireAuthentic = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (VALUE.includes(a)) {
      const v = args[++i]; if (v === undefined) { usage = true; break; }
      try {
        if (a === '--trusted-key-fingerprint') opts.trustedFingerprints.push(v);
        else if (a === '--trusted-keys') { const j = JSON.parse(readFileSync(v, 'utf8')); if (isObj(j) && j.schema === KEY_LIST_SCHEMA) { const pk = parseTrustedKeyList(j); if (!pk.ok) throw new Error('trusted key list invalid: ' + pk.errors.join(',')); const o = optionsFromKeyList(pk); opts.trustedFingerprints.push(...o.trustedFingerprints); opts.keyList = o.keyList; opts.keyHistory = o.keyHistory; continue; } const l = Array.isArray(j) ? j : j && j.fingerprints; if (!Array.isArray(l)) throw new Error('trusted keys file must be a JSON array of fingerprints or {"fingerprints":[...]}'); for (const f of l) opts.trustedFingerprints.push(typeof f === 'string' ? f : f && f.fingerprint); }
        else if (a === '--key-history') { const j = JSON.parse(readFileSync(v, 'utf8')); opts.keyHistory = Array.isArray(j) ? j : j && j.keys; if (!Array.isArray(opts.keyHistory)) throw new Error('key history must be a JSON array or {"keys":[...]}'); }
        else if (a === '--environment') { if (v !== 'staging' && v !== 'production') throw new Error('--environment must be staging or production'); opts.expectEnvironment = v; }
        else if (a === '--expect-installation') opts.expectInstallation = v;
        else if (a === '--max-age-days') { opts.maxAgeDays = Number(v); if (!Number.isFinite(opts.maxAgeDays) || opts.maxAgeDays < 0) throw new Error('bad --max-age-days'); }
        else if (a === '--now') { if (!Number.isFinite(Date.parse(v))) throw new Error('bad --now'); opts.now = v; }
      } catch (e) { console.error('CANNOT_READ_OPTION: ' + a + ': ' + e.message); process.exit(2); }
    } else if (a === '--json') { /* handled above */ } else if (a === '--require-signed') opts.requireSigned = true;
    else if (a === '--require-authentic') { requireAuthentic = true; opts.requireSigned = true; }
    else if (a.startsWith('--') && !FLAGS.includes(a)) { usage = true; break; }
    else if (path === null) path = a; else usage = true;
  }
  if (!path || usage) { console.error('Usage: node verify.mjs [--json] [--trusted-key-fingerprint <hex>]... [--trusted-keys <file>] [--key-history <file>] [--environment staging|production] [--expect-installation <digest>] [--require-signed] [--require-authentic] [--max-age-days <n>] [--now <iso>] <evidence-pack.zip>'); process.exit(2); }
  let buf; try { buf = readFileSync(path); } catch (e) { console.error('CANNOT_READ: ' + e.message); process.exit(2); }
  const r = verifyPack(buf, opts);
  const authOk = !requireAuthentic || (r.dimensions && /^VERIFIED/.test(String(r.dimensions.AUTHENTICITY.status)));
  if (!authOk && r.ok) { r.ok = false; r.failures.push('AUTH_NOT_VERIFIED: --require-authentic was given and AUTHENTICITY is ' + r.dimensions.AUTHENTICITY.status); }
  if (json) { console.log(JSON.stringify({ result: r.ok ? 'INTEGRITY_VERIFIED' : 'VERIFICATION_FAILED', ...r }, null, 2)); process.exit(r.ok ? 0 : 1); }
  if (r.ok) {
    console.log('INTEGRITY_VERIFIED');
    console.log('evidence canonical sha256: ' + r.evidenceSha256);
    console.log('format: firsttry-evidence-pack/' + r.formatVersion);
    console.log('');
    console.log('Verified fields (recomputed by this run):');
    for (const f of r.fields.verified) console.log(' + ' + f.id + ': ' + f.text);
    console.log('');
    console.log('Not verified fields (not recomputed; nothing is claimed for them):');
    for (const f of r.fields.notVerified) console.log(' - ' + f.id + (f.code ? ' [' + f.code + ']' : '') + ': ' + f.text);
    console.log('');
    if (r.dimensions) { console.log('Verification dimensions (reported separately):'); for (const [k, v] of Object.entries(r.dimensions)) { console.log(' * ' + k + ': ' + (typeof v === 'string' ? v : v.status + (v.reason ? ' (' + v.reason + ')' : ''))); if (k === 'AUTHENTICITY' && v.statement) console.log('     ' + v.statement); } console.log(''); }
    console.log('Note: this verifies integrity and internal consistency only (files unmodified and mutually consistent). It does not prove who created the pack, that Jira data is unchanged, or any compliance status.');
    process.exit(0);
  }
  console.log('VERIFICATION_FAILED');
  for (const f of r.failures) console.log(' - ' + f);
  if (r.dimensions) for (const [k, v] of Object.entries(r.dimensions)) { console.log(' * ' + k + ': ' + (typeof v === 'string' ? v : v.status)); if (k === 'AUTHENTICITY' && v.statement) console.log('     ' + v.statement); }
  process.exit(1);
}
