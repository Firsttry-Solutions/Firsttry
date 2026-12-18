// Validates secret_allowlist.json and writes a gitleaks ignore file (fingerprints only).
import fs from 'node:fs';
const [,, src, dst] = process.argv;
const ALLOWED = new Set(['SYNTHETIC_FIXTURE', 'RESOLVER_OR_SYMBOL_NAME_MATCH', 'EXPIRED_TOKEN', 'PUBLIC_EXAMPLE_VALUE', 'UPSTREAM_PUBLIC_CODE', 'STRUCTURALLY_INVALID_NON_CREDENTIAL']);
const B7_CLASSES = ['PUBLIC_EXAMPLE_VALUE', 'UPSTREAM_PUBLIC_CODE', 'STRUCTURALLY_INVALID_NON_CREDENTIAL'];
const doc = JSON.parse(fs.readFileSync(src, 'utf8'));
const errs = [];
// Exact-match only: full 40-hex commit, no wildcards/whitespace/newlines, positive line. Broad (commit-less) forms are refused.
const EXACT = /^[0-9a-f]{40}:[^\s*?\[\]{}\\]+:[A-Za-z0-9._-]+:[1-9][0-9]*$/;
const appr = doc.approval;
const approved = new Set(appr && appr.approvedBy === 'owner' && /^\d{4}-\d{2}-\d{2}$/.test(appr.approvedAt ?? '') && typeof appr.reference === 'string' && appr.reference.length >= 20 && Array.isArray(appr.approvedClassifications) ? appr.approvedClassifications : []);
const seen = new Set();
(doc.entries ?? []).forEach((e, i) => {
  const w = `entries[${i}]`;
  if (typeof e.fingerprint !== 'string' || !EXACT.test(e.fingerprint)) errs.push(`${w}: fingerprint missing/invalid or not exact (full 40-hex commit:file:rule:line, no wildcards)`);
  if (e.classification === 'EXPIRED_TOKEN') { const a = e.attestation; if (!a || a.by !== 'owner' || !/^\d{4}-\d{2}-\d{2}$/.test(a.at ?? '') || typeof a.statement !== 'string' || a.statement.length < 20 || typeof a.issuerEvidence !== 'string' || typeof a.independentlyVerified !== 'boolean') errs.push(`${w}: EXPIRED_TOKEN requires an owner attestation {by:'owner',at,statement,issuerEvidence,independentlyVerified} (policy: owner records the resolution)`); else if (a.independentlyVerified === true && /^(NONE|NONE_RETRIEVED|)$/.test(a.issuerEvidence)) errs.push(`${w}: independentlyVerified=true requires an issuerEvidence reference`); }
  if (B7_CLASSES.includes(e.classification) && !approved.has(e.classification)) errs.push(`${w}: classification ${e.classification} requires recorded owner approval (approval.approvedClassifications)`);
  if (!ALLOWED.has(e.classification)) errs.push(`${w}: classification must be one of ${[...ALLOWED].join(',')} (got ${e.classification})`);
  if (typeof e.justification !== 'string' || e.justification.trim().length < 20) errs.push(`${w}: justification required (>=20 chars)`);
  if (!e.reviewedBy || !e.reviewedAt) errs.push(`${w}: reviewedBy and reviewedAt required`);
  if (e.expires && Number.isNaN(Date.parse(e.expires))) errs.push(`${w}: expires invalid`);
  if (e.expires && Date.parse(e.expires) < Date.now()) errs.push(`${w}: entry expired ${e.expires}; re-review`);
  if (seen.has(e.fingerprint)) errs.push(`${w}: duplicate fingerprint`);
  seen.add(e.fingerprint);
});
if (errs.length) { console.error('ALLOWLIST INVALID:\n' + errs.join('\n')); process.exit(1); }
fs.writeFileSync(dst, [...seen].join('\n') + (seen.size ? '\n' : ''));
console.log(`allowlist ok: ${seen.size} entries`);
