#!/usr/bin/env node
// FirstTry Evidence Pack offline verifier (format firsttry-evidence-pack/2, /3 and /4). Node 18+, no dependencies.
// Formats 2 and 3 (earlier releases) are verified exactly as before. Format 4 replaces the asserted completeness flags with per-dataset coverage states.
// Usage: node verify.mjs <evidence-pack.zip>      Exit 0 = INTEGRITY_VERIFIED, 1 = verification failed, 2 = usage error.
// Verifies INTEGRITY only (files present, listed, unmodified, mutually consistent). It does not prove authenticity or origin.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

const EXPECTED_V2 = ['README.txt', 'evidence.json', 'manifest.json', 'report.pdf', 'verify.mjs'];
const EXPECTED_V3 = ['README.txt', 'evidence.json', 'findings.csv', 'group_project_access.csv', 'manifest.json', 'project_access.csv', 'report.pdf', 'verify.mjs'];
const EXPECTED_V4 = [...EXPECTED_V3, 'coverage.csv'].sort();
const SCHEMA = { 2: 'firsttry-evidence/2', 3: 'firsttry-evidence/3', 4: 'firsttry-evidence/4' };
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

export function readZip(buf) {
  const failures = [];
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return { entries: new Map(), failures: ['NOT_A_ZIP: end-of-central-directory record not found'] };
  const count = buf.readUInt16LE(eocd + 10), cdOff = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let p = cdOff;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) { failures.push('ZIP_CORRUPT: bad central directory'); break; }
    const method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), lho = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nlen).toString('utf8');
    p += 46 + nlen + xlen + clen;
    if (entries.has(name)) { failures.push(`DUPLICATE_ENTRY: ${name}`); continue; }
    if (name.includes('..') || name.startsWith('/') || name.includes('\\') || name.endsWith('/')) { failures.push(`UNSAFE_PATH: ${name}`); continue; }
    if (lho + 30 > buf.length || buf.readUInt32LE(lho) !== 0x04034b50) { failures.push(`ZIP_CORRUPT: bad local header for ${name}`); continue; }
    const ds = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    let data;
    try { const raw = buf.slice(ds, ds + csize); data = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null; } catch { data = null; }
    if (!data) { failures.push(`ZIP_UNREADABLE: ${name} (method ${method})`); continue; }
    if (data.length !== usize || crc32(data) !== crc) { failures.push(`ZIP_CRC_MISMATCH: ${name}`); continue; }
    entries.set(name, data);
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
  const EXPECTED = version === 2 ? EXPECTED_V2 : version === 4 ? EXPECTED_V4 : EXPECTED_V3;
  for (const name of EXPECTED) if (!entries.has(name)) fail('MISSING_FILE', name);
  for (const name of entries.keys()) if (!EXPECTED.includes(name)) fail('UNEXPECTED_FILE', name);
  if (manifest) {
    if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) { fail('MALFORMED_MANIFEST', 'manifest is not an object'); manifest = null; }
  }
  if (manifest) {
    if (manifest.format !== 'firsttry-evidence-pack' || (manifest.formatVersion !== 2 && manifest.formatVersion !== 3 && manifest.formatVersion !== 4)) { fail('UNSUPPORTED_FORMAT', `${manifest.format} v${manifest.formatVersion}`); manifest = null; }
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
        const completenessOk = version === 4 ? !!(ev.collection && ev.collection.coverage && typeof ev.collection.coverage === 'object') : !!(ev.collection && ev.collection.pagination && ev.collection.pagination.usersComplete === true && ev.collection.pagination.projectsComplete === true);
        const ok = ev && ev.schema === SCHEMA[version] && ev.collection && typeof ev.collection.collectedAtUtc === 'string' && ev.collection.pagination && completenessOk
          && ev.accounts && Number.isInteger(ev.accounts.total) && ev.projects && Array.isArray(ev.projects.inventory) && ev.evaluation && typeof ev.evaluation === 'object' && Array.isArray(ev.limitations) && Array.isArray(ev.observations);
        if (!ok) fail(ev && ev.schema !== SCHEMA[version] ? 'UNSUPPORTED_SCHEMA' : 'INVALID_EVIDENCE', 'evidence.json fails the documented schema or is incomplete/partial');
        else {
          const h = sha256(canonicalJson(ev));
          if (h !== manifest.evidenceCanonicalSha256) fail('EVIDENCE_HASH_MISMATCH', 'canonical hash of evidence.json differs from the manifest');
          if (ev.accounts.total !== ev.accounts.byType.atlassian + ev.accounts.byType.customer + ev.accounts.byType.app + ev.accounts.byType.other) fail('INVALID_EVIDENCE', 'account totals are inconsistent');
          if (ev.projects.total !== ev.projects.inventory.length) fail('INVALID_EVIDENCE', 'project total does not match the inventory');
          if (version === 4) {
            for (const problem of coverageProblems(ev, manifest)) fail('INVALID_EVIDENCE', problem);
            if (csvRows(entries.get('coverage.csv') || Buffer.alloc(0)) !== 6) fail('CSV_EVIDENCE_MISMATCH', 'coverage.csv rows differ from evidence.json');
            try { if (entries.has('coverage.csv') && entries.get('coverage.csv').toString('utf8') !== expectedCoverageCsv(ev.collection.coverage)) fail('CSV_EVIDENCE_MISMATCH', 'coverage.csv values differ from evidence.json'); } catch { fail('INVALID_EVIDENCE', 'coverage records are malformed'); }
          }
          if (version === 3 || version === 4) {
            const ag = ev.accessGrants;
            if (!ag || typeof ag !== 'object' || !GRANT_STATUS.includes(ag.status) || !Array.isArray(ag.findings) || !Array.isArray(ag.projects) || !Array.isArray(ag.groupProjectAccess)) fail('INVALID_EVIDENCE', 'accessGrants section is missing or malformed');
            else {
              if (ag.status === 'NOT_EVALUATED' && (ag.findings.length || ag.projects.length || ag.groupProjectAccess.length)) fail('INVALID_EVIDENCE', 'NOT_EVALUATED access grants must not carry findings');
              if (csvRows(entries.get('findings.csv') || Buffer.alloc(0)) !== ag.findings.length + (version === 4 && ev.collection.coverage && ev.collection.coverage.overall !== 'COMPLETE' ? 1 : 0)) fail('CSV_EVIDENCE_MISMATCH', 'findings.csv rows differ from evidence.json');
              if (csvRows(entries.get('group_project_access.csv') || Buffer.alloc(0)) !== ag.groupProjectAccess.length) fail('CSV_EVIDENCE_MISMATCH', 'group_project_access.csv rows differ from evidence.json');
              if (csvRows(entries.get('project_access.csv') || Buffer.alloc(0)) !== ag.projects.length * 2) fail('CSV_EVIDENCE_MISMATCH', 'project_access.csv rows differ from evidence.json');
              try {
                const exp = expectedCsv(ag, version === 4 ? ev.collection.coverage : undefined);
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
            else if (version === 4 && !(ev.collection.coverage && t.includes(`Coverage state: ${ev.collection.coverage.overall}`))) fail('REPORT_EVIDENCE_MISMATCH', 'report.pdf does not state the coverage state of evidence.json');
          }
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
    console.log('Note: this verifies integrity only (files unmodified and mutually consistent). It does not prove who created the pack or that Jira data is unchanged.');
    process.exit(0);
  }
  console.log('VERIFICATION_FAILED');
  for (const f of r.failures) console.log(' - ' + f);
  process.exit(1);
}
