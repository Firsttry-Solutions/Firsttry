#!/usr/bin/env node
// FirstTry evidence pack DISPATCHING verifier (Node 18+, no dependencies besides ./verify_evidence_pack.mjs, the unchanged verifier of formats 2 to 6, which must sit next to this file).
// Dispatch on manifest.format and version, explicitly and fail-closed:
//   firsttry-evidence-pack  (formatVersion 2..6)        -> delegated, unchanged, to verifyPack() of verify_evidence_pack.mjs
//   firsttry-neutral-evidence-pack  formatVersion 1     -> verifyNeutral() below (schema firsttry-neutral-evidence/1)
//   anything else (unknown format, unknown neutral version, unreadable manifest) -> UNSUPPORTED_FORMAT, nothing is claimed.
// A neutral pack never verifies as a Jira-shaped pack and the reverse: file sets differ, so a relabelled manifest fails on file-set and hash checks, and the neutral checks bind the platform label,
// scope, schema version and every evidence record hash to the manifest. Integrity and internal consistency ONLY: not authorship, not authenticity, not source completeness, not semantic equivalence.
import { readFileSync } from 'node:fs';
// The unchanged verifier starts its own command line when a file named verify.mjs is the entry point; it is imported here as a library, so that is switched off while it loads.
const NO_MAIN_BEFORE = process.env.FT_VERIFY_NO_MAIN; process.env.FT_VERIFY_NO_MAIN = '1';
const core = await import('./verify_evidence_pack.mjs');
if (NO_MAIN_BEFORE === undefined) delete process.env.FT_VERIFY_NO_MAIN; else process.env.FT_VERIFY_NO_MAIN = NO_MAIN_BEFORE;
const { readZip, verifyPack, sha256, canonicalJson, INTEGRITY_CLAIM } = core;

export const NEUTRAL_FORMAT = 'firsttry-neutral-evidence-pack';
export const NEUTRAL_SCHEMAS = Object.freeze({ 1: 'firsttry-neutral-evidence/1' });
const EXTENSION_SCHEMA = 'firsttry-neutral-extension/1';
const EVIDENCE_RECORD_SCHEMA = 'firsttry-platform-evidence/1';
export const NEUTRAL_PLATFORMS = Object.freeze(['JIRA_CLOUD', 'JIRA_DATA_CENTER', 'AZURE_DEVOPS', 'CONFLUENCE_CLOUD', 'GITHUB', 'ENTRA_ID', 'JSM_CLOUD', 'BITBUCKET_CLOUD', 'M365', 'GITLAB']);
const FILES = ['README.txt', 'manifest.json', 'neutral.json', 'summary.csv', 'verify.mjs', 'verify_evidence_pack.mjs'];
const MANIFEST_KEYS = ['coverageOverall', 'files', 'format', 'formatVersion', 'generatedAtUtc', 'integrityNote', 'neutralCanonicalSha256', 'neutralSchema', 'platform', 'scope'];
const INTEGRITY_NOTE = 'Unsigned. Verifies integrity and internal consistency only; does not prove origin, source completeness or that permission names mean the same on different platforms.';
const STATES = ['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED']; const RANK = { COMPLETE: 0, PARTIAL: 1, UNKNOWN: 2, FAILED: 3 };
const SUBJECTS = ['PRINCIPAL', 'GROUP', 'ROLE', 'DYNAMIC', 'ANYONE', 'AUTHENTICATED_ANY']; const GRANTS = ['DIRECT', 'GROUP', 'ROLE', 'PUBLIC', 'AUTHENTICATED_ANY', 'INHERITED'];
const EVIDENCE_KINDS = ['PERMISSION_FACTS', 'PRINCIPALS', 'RESOURCES', 'MEMBERSHIPS', 'AUDIT_EVENTS'];
const HEX64 = /^[0-9a-f]{64}$/; const SCOPE = /^[A-Za-z0-9._:-]{1,128}$/; const ATTR_KEY = /^[a-z][A-Za-z0-9]{0,39}$/;
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const sameKeys = (o, ks) => isObj(o) && JSON.stringify(Object.keys(o).sort()) === JSON.stringify([...ks].sort());
const csvCell = (v) => { let t = String(v).replace(/[\r\n]+/g, ' '); if (/^[=+\-@\t]/.test(t)) t = "'" + t; return /[",]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
const csvText = (header, rows) => [header, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const SUMMARY_HEADER = ['container_kind', 'container_id', 'container_label', 'permission', 'allow_facts', 'public', 'authenticated_any', 'direct', 'group', 'role', 'inherited', 'dynamic_holders'];
export function expectedSummary(facts) {
  const m = new Map();
  for (const f of facts) {
    if (f.effect !== 'ALLOW') continue; const r = f.resource; const key = `${r.nativeKind}\u0000${r.id ?? ''}\u0000${f.permission}`;
    const e = m.get(key) ?? { kind: r.nativeKind, id: r.id ?? '', label: r.label ?? '', perm: f.permission, n: 0, c: {} }; e.n++;
    const cls = f.subject.type === 'ANYONE' ? 'public' : f.subject.type === 'AUTHENTICATED_ANY' ? 'authenticated_any' : f.subject.type === 'PRINCIPAL' ? 'direct' : f.subject.type === 'GROUP' ? 'group' : f.subject.type === 'ROLE' ? 'role' : 'dynamic_holders';
    e.c[cls] = (e.c[cls] ?? 0) + 1; if (f.grantKind === 'INHERITED') e.c.inherited = (e.c.inherited ?? 0) + 1; m.set(key, e);
  }
  const rows = [...m.values()].sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : a.perm < b.perm ? -1 : a.perm > b.perm ? 1 : 0))
    .map(e => [e.kind, e.id, e.label, e.perm, String(e.n), ...['public', 'authenticated_any', 'direct', 'group', 'role', 'inherited', 'dynamic_holders'].map(k => String(e.c[k] ?? 0))]);
  return csvText(SUMMARY_HEADER, rows);
}
/** Every `platform` and `scope` property anywhere in the document must equal the pack's: a record relabelled from another platform or tenant is refused. */
function labelProblems(x, platform, scope, path, out) {
  if (Array.isArray(x)) { x.forEach((v) => labelProblems(v, platform, scope, path, out)); return; }
  if (!isObj(x)) return;
  for (const [k, v] of Object.entries(x)) {
    if (k === 'platform' && v !== platform) out.push(`PLATFORM_MISMATCH: ${path}.platform`);
    else if (k === 'scope' && v !== scope) out.push(`PLATFORM_MISMATCH: ${path}.scope`);
    else labelProblems(v, platform, scope, `${path}.${k}`, out);
  }
}

export function verifyNeutral(entries, manifest, opts = {}) {
  const failures = []; const fail = (c, d) => failures.push(d ? `${c}: ${d}` : c);
  const version = manifest.formatVersion;
  if (!Number.isInteger(version) || !Object.prototype.hasOwnProperty.call(NEUTRAL_SCHEMAS, version)) { fail('UNSUPPORTED_FORMAT', `${manifest.format} v${String(version)}`); return result(failures, null, null, manifest); }
  if (!sameKeys(manifest, MANIFEST_KEYS)) fail('MALFORMED_MANIFEST', 'unexpected or missing manifest fields');
  if (manifest.neutralSchema !== NEUTRAL_SCHEMAS[version]) fail('SCHEMA_VERSION_MISMATCH', 'manifest schema does not match the format version');
  if (manifest.integrityNote !== INTEGRITY_NOTE) fail('MALFORMED_MANIFEST', 'integrity note differs');
  if (!NEUTRAL_PLATFORMS.includes(manifest.platform)) fail('PLATFORM_UNKNOWN', String(manifest.platform).slice(0, 40));
  if (typeof manifest.scope !== 'string' || !SCOPE.test(manifest.scope)) fail('MALFORMED_MANIFEST', 'scope invalid');
  if (!HEX64.test(String(manifest.neutralCanonicalSha256))) fail('MALFORMED_MANIFEST', 'neutral hash invalid');
  if (!Array.isArray(manifest.files)) { fail('MALFORMED_MANIFEST', 'files invalid'); return result(failures, null, null, manifest); }
  for (const n of FILES) if (!entries.has(n)) fail('MISSING_FILE', n);
  for (const n of entries.keys()) if (!FILES.includes(n)) fail('UNEXPECTED_FILE', n);
  const listed = new Map();
  for (const f of manifest.files) { if (!f || typeof f.path !== 'string' || !Number.isInteger(f.bytes) || typeof f.sha256 !== 'string' || !HEX64.test(f.sha256)) { fail('MALFORMED_MANIFEST', 'file entry invalid'); continue; } if (listed.has(f.path)) fail('MALFORMED_MANIFEST', `duplicate manifest entry ${f.path}`); listed.set(f.path, f); }
  for (const n of FILES.filter(x => x !== 'manifest.json')) if (!listed.has(n)) fail('MANIFEST_OMITS_FILE', n);
  for (const n of listed.keys()) if (!FILES.includes(n) || n === 'manifest.json') fail('MANIFEST_LISTS_UNEXPECTED_FILE', n);
  for (const [n, f] of listed) { const d = entries.get(n); if (!d) continue; if (d.length !== f.bytes) fail('SIZE_MISMATCH', n); if (sha256(d) !== f.sha256) fail('HASH_MISMATCH', n); }
  let nj = null;
  if (entries.has('neutral.json')) { try { nj = JSON.parse(entries.get('neutral.json').toString('utf8')); } catch { fail('MALFORMED_NEUTRAL', 'neutral.json is not valid JSON'); } }
  if (nj) {
    if (!isObj(nj)) fail('MALFORMED_NEUTRAL', 'not an object');
    else {
      if (nj.schema !== NEUTRAL_SCHEMAS[version]) fail(typeof nj.schema === 'string' && /^firsttry-neutral-evidence\//.test(nj.schema) ? 'UNSUPPORTED_SCHEMA' : 'SCHEMA_VERSION_MISMATCH', 'neutral.json schema differs from the manifest');
      if (sha256(canonicalJson(nj)) !== manifest.neutralCanonicalSha256) fail('NEUTRAL_HASH_MISMATCH', 'canonical hash of neutral.json differs from the manifest');
      if (nj.platform !== manifest.platform) fail('PLATFORM_MISMATCH', 'neutral.json platform differs from the manifest');
      if (nj.scope !== manifest.scope) fail('PLATFORM_MISMATCH', 'neutral.json scope differs from the manifest');
      const lp = []; const rest = { ...nj }; delete rest.platform; delete rest.scope; labelProblems(rest, manifest.platform, manifest.scope, '$', lp); lp.forEach(p => fail(...p.split(': ')));
      for (const k of ['resources', 'principals', 'facts', 'evidence', 'diagnostics', 'limitations']) if (!Array.isArray(nj[k])) fail('MALFORMED_NEUTRAL', `${k} is not a list`);
      // coverage
      const cov = nj.coverage;
      if (!isObj(cov) || !isObj(cov.byDataset) || !STATES.includes(cov.overall) || Object.values(cov.byDataset).some(s => !STATES.includes(s))) fail('INVALID_COVERAGE', 'coverage section malformed');
      else {
        const worst = Object.values(cov.byDataset).reduce((w, s) => (RANK[s] > RANK[w] ? s : w), 'COMPLETE');
        if (cov.overall !== worst) fail('INVALID_COVERAGE', 'overall is not the least favourable dataset state');
        if (manifest.coverageOverall !== cov.overall) fail('INVALID_COVERAGE', 'manifest coverage differs from neutral.json');
        const codes = Array.isArray(nj.limitations) ? nj.limitations.map(l => (isObj(l) ? l.code : null)) : [];
        if (!codes.includes('NO_SEMANTIC_FIDELITY_CLAIM')) fail('REQUIRED_LIMITATION_MISSING', 'NO_SEMANTIC_FIDELITY_CLAIM');
        if ((cov.overall !== 'COMPLETE') !== codes.includes('COVERAGE_NOT_COMPLETE')) fail('REQUIRED_LIMITATION_MISSING', 'COVERAGE_NOT_COMPLETE must be present exactly when coverage is not COMPLETE');
        if (Array.isArray(nj.limitations) && nj.limitations.some(l => !isObj(l) || typeof l.code !== 'string' || typeof l.text !== 'string' || l.text.length === 0)) fail('MALFORMED_NEUTRAL', 'limitation without text');
      }
      // evidence records: hash recomputed independently
      for (const r of Array.isArray(nj.evidence) ? nj.evidence : []) {
        if (!isObj(r) || r.schema !== EVIDENCE_RECORD_SCHEMA || !EVIDENCE_KINDS.includes(r.kind) || !Array.isArray(r.payload) || r.count !== r.payload.length || !STATES.includes(r.coverage) || !HEX64.test(String(r.contentHash))) { fail('EVIDENCE_RECORD_INVALID', 'record shape'); continue; }
        const { contentHash, ...body } = r; if (sha256(canonicalJson(body)) !== contentHash) fail('EVIDENCE_RECORD_HASH_MISMATCH', String(r.kind));
        if ((r.coverage === 'COMPLETE') !== (r.coverageReason === null)) fail('EVIDENCE_RECORD_INVALID', 'coverage reason');
      }
      // facts
      for (const f of Array.isArray(nj.facts) ? nj.facts : []) {
        if (!isObj(f) || !isObj(f.subject) || !SUBJECTS.includes(f.subject.type) || !isObj(f.resource) || typeof f.permission !== 'string' || f.permission.length === 0 || !['ALLOW', 'DENY'].includes(f.effect) || !GRANTS.includes(f.grantKind) || !STATES.includes(f.coverage)) { fail('FACT_INVALID', 'fact shape'); break; }
      }
      // typed extension block
      const ex = nj.extension;
      if (!isObj(ex) || ex.schema !== EXTENSION_SCHEMA || ex.platform !== manifest.platform || !Array.isArray(ex.nativeKinds) || !isObj(ex.attributes)) fail('EXTENSION_INVALID', 'extension block malformed or for another platform');
      else {
        const kinds = [...new Set((Array.isArray(nj.resources) ? nj.resources : []).map(r => (isObj(r) ? r.nativeKind : null)))].sort();
        if (JSON.stringify(kinds) !== JSON.stringify(ex.nativeKinds)) fail('EXTENSION_INVALID', 'nativeKinds differ from the resources');
        const keys = Object.keys(ex.attributes); if (keys.length > 20) fail('EXTENSION_INVALID', 'too many attributes');
        for (const k of keys) { const v = ex.attributes[k]; if (!ATTR_KEY.test(k) || !(typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 200))) fail('EXTENSION_INVALID', 'attribute not a typed primitive'); }
      }
      if (entries.has('summary.csv') && Array.isArray(nj.facts)) { try { if (entries.get('summary.csv').toString('utf8') !== expectedSummary(nj.facts)) fail('CSV_EVIDENCE_MISMATCH', 'summary.csv differs from the facts'); } catch { fail('INVALID_EVIDENCE', 'facts are malformed'); } }
    }
  }
  if (opts.maxAgeDays !== undefined && Number.isFinite(Date.parse(manifest.generatedAtUtc)) && ((opts.now !== undefined ? Date.parse(opts.now) : Date.now()) - Date.parse(manifest.generatedAtUtc)) / 86400000 > opts.maxAgeDays) fail('STALE_PACK', 'pack is older than the allowed age');
  if (opts.requireSigned) fail('AUTH_REQUIRED_BUT_UNSIGNED', 'a signature was demanded but the neutral pack format carries none');
  return result(failures, nj, version, manifest);
}
function result(failures, nj, version, manifest) {
  const ok = failures.length === 0;
  return {
    ok, failures, formatVersion: typeof version === 'number' ? version : null, format: NEUTRAL_FORMAT, platform: ok ? manifest.platform : null, evidenceSha256: manifest && typeof manifest.neutralCanonicalSha256 === 'string' ? manifest.neutralCanonicalSha256 : null, integrityClaim: INTEGRITY_CLAIM,
    dimensions: { FILE_INTEGRITY: { status: failures.some(f => /^(MISSING_FILE|UNEXPECTED_FILE|SIZE_MISMATCH|HASH_MISMATCH|MANIFEST_|MALFORMED_MANIFEST|ZIP|UNSUPPORTED_FORMAT)/.test(f)) ? 'FAILED' : 'VERIFIED' },
      AUTHENTICITY: { status: 'NOT_SIGNED', reason: 'the neutral pack format is unsigned', statement: 'The pack is unsigned and nobody is attested. Who created the pack, and that FirstTry produced it, is not established.' },
      SOURCE_COMPLETENESS: { status: 'NOT_ESTABLISHED_BY_SIGNATURE', note: 'Neither a hash nor a signature shows that every source record was collected.' },
      SEMANTIC_FIDELITY: { status: 'NOT_CLAIMED', note: 'Permission names and kinds are the platform\'s own; equivalence between platforms is not established.' } },
    fields: ok ? { verified: [
      { id: 'ARCHIVE_STRUCTURE', text: 'ZIP container limits, CRC-32 and sizes (same hardened reader as formats 2 to 6).' }, { id: 'FILE_SET_AND_HASHES', text: 'The file set is exactly the one the neutral format defines; size and SHA-256 of every listed file recomputed.' },
      { id: 'SCHEMA_VERSION_DISPATCH', text: 'Format and version were dispatched explicitly; manifest and neutral.json carry the same, supported schema version.' }, { id: 'NEUTRAL_HASH', text: 'neutral.json canonical SHA-256 equals the manifest value.' },
      { id: 'PLATFORM_AND_SCOPE_BINDING', text: 'Every platform and scope label in the document equals the manifest label and is a known platform.' }, { id: 'EVIDENCE_RECORD_HASHES', text: 'Every evidence record content hash and count recomputed.' },
      { id: 'COVERAGE_CONSISTENCY', text: 'Overall coverage is the least favourable dataset state; incomplete coverage is disclosed as a limitation.' }, { id: 'SUMMARY_REGENERATION', text: 'summary.csv regenerated from the permission facts and equal byte for byte.' },
      { id: 'EXTENSION_BLOCK_TYPED', text: 'The extension block is for the same platform, lists exactly the resource kinds present and carries only typed primitive attributes.' }], notVerified: [
      { id: 'AUTHORSHIP_AND_ORIGIN', text: 'Who created the pack, and that FirstTry produced it.' }, { id: 'SOURCE_STATE', text: 'That the recorded facts match the platform at collection time or now.' },
      { id: 'SEMANTIC_FIDELITY', code: 'NO_SEMANTIC_FIDELITY_CLAIM', text: 'That permissions of two platforms are equivalent or that platform semantics are represented faithfully.' }, { id: 'VERIFIER_SELF', text: 'verify.mjs inside the pack cannot vouch for itself: use a copy obtained independently of the pack.' },
      { id: 'REGULATORY_STATUS', text: 'Any regulatory, compliance or audit status.' }] } : null, statuses: null,
  };
}

/** Explicit dispatch: unknown or unreadable formats are refused, never guessed. */
export function verifyAnyPack(buf, opts = {}) {
  const { entries, failures } = readZip(buf);
  let manifest = null;
  if (entries.has('manifest.json')) { try { manifest = JSON.parse(entries.get('manifest.json').toString('utf8')); } catch { manifest = null; } }
  if (isObj(manifest) && manifest.format === NEUTRAL_FORMAT) {
    if (failures.length) { const r = result([...failures], null, null, manifest); return { ...r, ok: false, fields: null }; }
    return verifyNeutral(entries, manifest, opts);
  }
  return verifyPack(buf, opts);   // formats 2..6 exactly as before; any other format is UNSUPPORTED_FORMAT there
}

if (!NO_MAIN_BEFORE && process.argv[1] && /verify(_neutral_pack)?\.mjs$/.test(process.argv[1])) {
  const args = process.argv.slice(2); const json = args.includes('--json'); const path = args.find(a => !a.startsWith('--'));
  if (!path) { console.error('Usage: node verify.mjs [--json] <evidence-pack.zip>'); process.exit(2); }
  let buf; try { buf = readFileSync(path); } catch (e) { console.error('CANNOT_READ: ' + e.message); process.exit(2); }
  const r = verifyAnyPack(buf, {});
  if (json) { console.log(JSON.stringify({ result: r.ok ? 'INTEGRITY_VERIFIED' : 'VERIFICATION_FAILED', ...r }, null, 2)); process.exit(r.ok ? 0 : 1); }
  if (r.ok) { console.log('INTEGRITY_VERIFIED'); console.log('format: ' + (r.format ?? 'firsttry-evidence-pack') + '/' + r.formatVersion); for (const f of r.fields.verified) console.log(' + ' + f.id + ': ' + f.text); for (const f of r.fields.notVerified) console.log(' - ' + f.id + ': ' + f.text); console.log('Note: ' + r.integrityClaim); process.exit(0); }
  console.log('VERIFICATION_FAILED'); for (const f of r.failures) console.log(' - ' + f); process.exit(1);
}
