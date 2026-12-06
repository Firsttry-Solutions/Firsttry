#!/usr/bin/env node
// FirstTry Evidence Pack offline verifier (format firsttry-evidence-pack/2, /3, /4 and /5). Node 18+, no dependencies.
// Formats 2 and 3 (earlier releases) are verified exactly as before. Format 4 replaces the asserted completeness flags with per-dataset coverage states.
// Usage: node verify.mjs <evidence-pack.zip>      Exit 0 = INTEGRITY_VERIFIED, 1 = verification failed, 2 = usage error.
// Format 5 is additive over format 4 (same files and checks) and adds enterprise.json plus chunked dataset files, verified as described in verifyEnterprise().
// Verifies INTEGRITY and INTERNAL CONSISTENCY only (files present, listed, unmodified, mutually consistent). It does not prove authorship, authenticity or origin, and it is not a regulatory or compliance certification.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

const EXPECTED_V2 = ['README.txt', 'evidence.json', 'manifest.json', 'report.pdf', 'verify.mjs'];
const EXPECTED_V3 = ['README.txt', 'evidence.json', 'findings.csv', 'group_project_access.csv', 'manifest.json', 'project_access.csv', 'report.pdf', 'verify.mjs'];
const EXPECTED_V4 = [...EXPECTED_V3, 'coverage.csv'].sort();
const EXPECTED_V5_BASE = [...EXPECTED_V4, 'enterprise.json'].sort();
const SCHEMA = { 2: 'firsttry-evidence/2', 3: 'firsttry-evidence/3', 4: 'firsttry-evidence/4', 5: 'firsttry-evidence/5' };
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
const MANIFEST_INTEGRITY_NOTE = 'Unsigned. Verifies integrity and internal consistency only; does not prove origin.';
const COLLECTION_CONTEXTS = ['ADMIN_INITIATED', 'SCHEDULED_APP'];
const RECORD_LISTS = { decisions: 'DECISION', approvals: 'APPROVAL', exceptions: 'EXCEPTION', remediation: 'REMEDIATION', verificationOutcomes: 'VERIFICATION' };
const RECORD_PREFIX = { SCHEDULE_RUN: 'run', POLICY_EVAL: 'pev', CAMPAIGN: 'cmp', REVIEW_ITEM: 'rvw', DECISION: 'dec', APPROVAL: 'apr', EXCEPTION: 'exc', REMEDIATION: 'rem', VERIFICATION: 'ver' };
const HEX64 = /^[0-9a-f]{64}$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const isUtc = (v) => typeof v === 'string' && UTC.test(v) && Number.isFinite(Date.parse(v));
const chash = (v) => sha256(canonicalJson(v));
const manifestPath = (k) => `datasets/${k}/manifest.json`;
const chunkPath = (k, i) => `datasets/${k}/chunks/${String(i).padStart(4, '0')}.json`;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sameKeys = (o, keys) => isObj(o) && Object.keys(o).sort().join() === [...keys].sort().join();
// Unreadable or malformed JSON yields null; every caller records an explicit failure for a null (MISSING_FILE, INVALID_ENTERPRISE or a dataset failure).
const parseEntry = (entries, name) => {
  const b = entries.get(name);
  let v = null;
  if (b) { try { v = JSON.parse(b.toString('utf8')); } catch { v = null; } }
  return v;
};
function expectedV5(ent) {
  const names = [...EXPECTED_V5_BASE];
  if (isObj(ent) && Array.isArray(ent.datasets)) for (const d of ent.datasets) if (isObj(d) && COVERAGE_DATASETS.includes(d.kind) && Number.isInteger(d.chunkCount) && d.chunkCount >= 0 && d.chunkCount <= 1000) { names.push(manifestPath(d.kind)); for (let i = 0; i < d.chunkCount; i++) names.push(chunkPath(d.kind, i)); }
  return [...new Set(names)].sort();
}
// Dataset: chunk hashes, counts, dataset hash and manifest hash are recomputed from the files; the manifest must agree with enterprise.json and with the coverage in evidence.json.
function verifyDataset(entries, ev, d, bad) {
  const kind = d.kind, mb = entries.get(manifestPath(kind));
  if (!mb) return null;
  let m = null;
  let unreadable = false;
  try { m = JSON.parse(mb.toString('utf8')); } catch { unreadable = true; }
  if (unreadable) { bad(`dataset ${kind}: manifest is not valid JSON`); return null; }
  const MKEYS = ['schemaVersion', 'dataset', 'jobId', 'collectionContext', 'coverage', 'createdAtUtc', 'chunkCount', 'totalCount', 'totalBytes', 'chunks', 'datasetHash', 'manifestHash'];
  if (!sameKeys(m, MKEYS) || m.schemaVersion !== 1 || !sameKeys(m.dataset, ['datasetId', 'datasetKind', 'schemaVersion']) || !Array.isArray(m.chunks) || !HEX64.test(String(m.datasetHash)) || !HEX64.test(String(m.manifestHash))
    || !COLLECTION_CONTEXTS.includes(m.collectionContext) || !sameKeys(m.coverage, ['state', 'reason', 'basis']) || !COVERAGE_STATES.includes(m.coverage.state) || !isUtc(m.createdAtUtc) || typeof m.jobId !== 'string') { bad(`dataset ${kind}: manifest is malformed`); return null; }
  if (m.dataset.datasetKind !== kind || m.dataset.datasetId !== d.datasetId || !/^ds_[0-9a-f]{32}$/.test(m.dataset.datasetId)) bad(`dataset ${kind}: identity differs from enterprise.json`);
  let ok = true, count = 0, bytes = 0;
  m.chunks.forEach((c, i) => { if (!sameKeys(c, ['index', 'byteLength', 'sha256', 'count']) || c.index !== i || !Number.isInteger(c.byteLength) || c.byteLength < 1 || !Number.isInteger(c.count) || c.count < 1 || !HEX64.test(String(c.sha256))) ok = false; else { count += c.count; bytes += c.byteLength; } });
  if (!ok) { bad(`dataset ${kind}: chunk inventory is malformed or not contiguous`); return null; }
  if (m.chunkCount !== m.chunks.length || m.totalCount !== count || m.totalBytes !== bytes) bad(`dataset ${kind}: counts or sizes differ from the chunk inventory`);
  if (m.chunkCount !== d.chunkCount || m.totalCount !== d.totalCount || m.totalBytes !== d.totalBytes) bad(`dataset ${kind}: counts differ from enterprise.json`);
  const datasetHash = chash({ kind: 'ft.dataset@1', chunkHashes: m.chunks.map(c => c.sha256) });
  if (datasetHash !== m.datasetHash || datasetHash !== d.datasetHash) bad(`dataset ${kind}: dataset hash is not the hash of the chunk hashes`);
  const body = { schemaVersion: m.schemaVersion, dataset: m.dataset, jobId: m.jobId, collectionContext: m.collectionContext, coverage: m.coverage, createdAtUtc: m.createdAtUtc, chunkCount: m.chunkCount, totalCount: m.totalCount, totalBytes: m.totalBytes, chunks: m.chunks, datasetHash: m.datasetHash };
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
function verifyEnterprise(entries, manifest, ev, ent, fail) {
  try { verifyEnterpriseChecks(entries, manifest, ev, ent, fail); } catch (e) { fail('INVALID_ENTERPRISE', 'enterprise section could not be processed (' + (e && e.name ? e.name : 'error') + ')'); }
}
function verifyEnterpriseChecks(entries, manifest, ev, ent, fail) {
  const bad = (m) => fail('INVALID_ENTERPRISE', m);
  if (!isObj(ent) || ent.schema !== ENTERPRISE_SCHEMA) { bad('enterprise.json is missing, malformed or of an unsupported schema'); return; }
  // Every field of the format 5 manifest is bound to something: unknown fields, a different generation time or schema, or a different note fail.
  if (!sameKeys(manifest, ['format', 'formatVersion', 'generatedAtUtc', 'evidenceSchema', 'coverageOverall', 'evidenceCanonicalSha256', 'enterpriseSchema', 'enterpriseCanonicalSha256', 'runContentSha256', 'datasets', 'files', 'integrityNote'])) fail('MALFORMED_MANIFEST', 'format 5 manifest has missing or unexpected fields');
  if (manifest.generatedAtUtc !== ev.generatedAtUtc || manifest.evidenceSchema !== ev.schema) bad('manifest generation time or evidence schema differs from evidence.json');
  if (manifest.integrityNote !== MANIFEST_INTEGRITY_NOTE) bad('manifest integrity note differs');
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
  // chain link: compared with the run content hash only
  if (ent.chainLink !== null && (!sameKeys(ent.chainLink, ['chainIndex', 'entryHash', 'runContentSha256']) || ent.chainLink.runContentSha256 !== runHash || !HEX64.test(String(ent.chainLink.entryHash)))) fail('CHAIN_LINK_MISMATCH', 'chain link does not name this run content hash');
  // coverage limitations: the notices the evidence REQUIRES must be present (a pack cannot omit them)
  const need = new Set(['INTEGRITY_NOT_AUTHENTICITY', 'RECORD_SET_NOT_PROVEN_COMPLETE', 'CHAIN_NOT_RECOMPUTED_IN_PACK']);
  for (const c of coverageStates) if (c.state !== 'COMPLETE') need.add('DATASET_NOT_COMPLETE:' + c.kind);
  if (coverageStates.some(c => c.state !== 'COMPLETE')) need.add('COVERAGE_NOT_COMPLETE');
  for (const k of COVERAGE_DATASETS) if (!kinds.has(k)) need.add('DATASET_NOT_INCLUDED:' + k);
  if (truncated) need.add('AUDIT_EXCERPT_TRUNCATED');
  const have = new Set(Array.isArray(ent.coverageLimitations) ? ent.coverageLimitations.filter(l => isObj(l) && typeof l.text === 'string' && l.text.trim() !== '').map(l => l.id) : []);
  for (const id of need) if (!have.has(id)) fail('COVERAGE_NOTICE_MISSING', id);
  // integrity metadata
  const ig = ent.integrity;
  if (!isObj(ig) || ig.authorship !== 'NOT_ATTESTED' || ig.claims !== 'INTEGRITY_AND_INTERNAL_CONSISTENCY_ONLY' || ig.statement !== INTEGRITY_STATEMENT) bad('integrity metadata is missing or claims more than integrity');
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

export function verifyPack(buf) {
  const { entries, failures } = readZip(buf);
  const fail = (code, detail) => failures.push(detail ? `${code}: ${detail}` : code);
  let manifest = null;
  if (entries.has('manifest.json')) {
    try { manifest = JSON.parse(entries.get('manifest.json').toString('utf8')); } catch { fail('MALFORMED_MANIFEST', 'manifest.json is not valid JSON'); }
  }
  const version = manifest && typeof manifest === 'object' && manifest !== null ? manifest.formatVersion : undefined;
  const entObj = version === 5 ? parseEntry(entries, 'enterprise.json') : null;
  const EXPECTED = version === 2 ? EXPECTED_V2 : version === 4 ? EXPECTED_V4 : version === 5 ? expectedV5(entObj) : EXPECTED_V3;
  for (const name of EXPECTED) if (!entries.has(name)) fail('MISSING_FILE', name);
  for (const name of entries.keys()) if (!EXPECTED.includes(name)) fail('UNEXPECTED_FILE', name);
  if (manifest) {
    if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) { fail('MALFORMED_MANIFEST', 'manifest is not an object'); manifest = null; }
  }
  if (manifest) {
    if (manifest.format !== 'firsttry-evidence-pack' || (manifest.formatVersion !== 2 && manifest.formatVersion !== 3 && manifest.formatVersion !== 4 && manifest.formatVersion !== 5)) { fail('UNSUPPORTED_FORMAT', `${manifest.format} v${manifest.formatVersion}`); manifest = null; }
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
          if (version === 5) verifyEnterprise(entries, manifest, ev, entObj, fail);
        }
      }
    }
  }
  return { ok: failures.length === 0, failures, evidenceSha256: manifest ? manifest.evidenceCanonicalSha256 : null };
}

const isMain = process.argv[1] && import.meta.url === new URL(process.argv[1], 'file://').href || (process.argv[1] && process.argv[1].endsWith('verify.mjs'));
if (isMain && !process.env.FT_VERIFY_NO_MAIN) {
  const path = process.argv[2];
  if (!path) { console.error('Usage: node verify.mjs <evidence-pack.zip>'); process.exit(2); }
  let buf; try { buf = readFileSync(path); } catch (e) { console.error('CANNOT_READ: ' + e.message); process.exit(2); }
  const r = verifyPack(buf);
  if (r.ok) {
    console.log('INTEGRITY_VERIFIED');
    console.log('evidence canonical sha256: ' + r.evidenceSha256);
    console.log('Note: this verifies integrity and internal consistency only (files unmodified and mutually consistent). It does not prove who created the pack, that Jira data is unchanged, or any compliance status.');
    process.exit(0);
  }
  console.log('VERIFICATION_FAILED');
  for (const f of r.failures) console.log(' - ' + f);
  process.exit(1);
}
