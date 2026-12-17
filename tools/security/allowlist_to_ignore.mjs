// Validates secret_allowlist.json and writes a gitleaks ignore file (fingerprints only).
import fs from 'node:fs';
const [,, src, dst] = process.argv;
const ALLOWED = new Set(['SYNTHETIC_FIXTURE', 'RESOLVER_OR_SYMBOL_NAME_MATCH', 'EXPIRED_TOKEN', 'PUBLIC_EXAMPLE_VALUE', 'UPSTREAM_PUBLIC_CODE', 'STRUCTURALLY_INVALID_NON_CREDENTIAL']);
const doc = JSON.parse(fs.readFileSync(src, 'utf8'));
const errs = [];
const seen = new Set();
(doc.entries ?? []).forEach((e, i) => {
  const w = `entries[${i}]`;
  if (!e.fingerprint || !/^[0-9a-f]{7,40}:.+:.+:\d+$/.test(e.fingerprint) && !/^.+:.+:\d+$/.test(e.fingerprint)) errs.push(`${w}: fingerprint missing/invalid (commit:file:rule:line)`);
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
