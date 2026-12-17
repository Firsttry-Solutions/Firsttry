// Pure, dependency-free validation for the Forge validation request. Used by the workflow BEFORE any secret is exposed and unit-tested in atlassian/forge-app/tests/ci.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const REF = 'refs/heads/forge-validation/run';
const KEYS = ['sha', 'app_dir', 'provenance_environment'];
const OPTIONAL = ['app_identity'];

export function validateRequest(text, githubRef, githubSha) {
  if (githubRef !== REF) return { ok: false, error: 'workflow ran from an unexpected ref' };
  if (!/^[0-9a-f]{40}$/.test(githubSha || '')) return { ok: false, error: 'validation commit sha invalid' };
  let r;
  try { r = JSON.parse(text); } catch { return { ok: false, error: 'request.json is not valid JSON' }; }
  if (typeof r !== 'object' || r === null || Array.isArray(r)) return { ok: false, error: 'request must be an object' };
  const keys = Object.keys(r).sort();
  if (!KEYS.every((k) => keys.includes(k)) || keys.some((k) => !KEYS.includes(k) && !OPTIONAL.includes(k))) return { ok: false, error: 'request must contain: ' + KEYS.join(', ') + ' (optional: ' + OPTIONAL.join(', ') + ')' };
  const app_identity = r.app_identity === undefined ? 'manifest' : r.app_identity;
  if (!['manifest', 'production'].includes(app_identity)) return { ok: false, error: 'app_identity invalid' };
  if (typeof r.sha !== 'string' || !/^[0-9a-f]{40}$/.test(r.sha)) return { ok: false, error: 'sha must be 40 lowercase hex' };
  if (r.sha === githubSha) return { ok: false, error: 'candidate sha must differ from the validation commit (the validation branch is never the candidate)' };
  if (typeof r.app_dir !== 'string' || !/^[A-Za-z0-9._/-]{1,80}$/.test(r.app_dir) || r.app_dir.includes('..') || r.app_dir.startsWith('/')) return { ok: false, error: 'app_dir invalid' };
  if (!['none', 'staging', 'production'].includes(r.provenance_environment)) return { ok: false, error: 'provenance_environment invalid' };
  return { ok: true, value: { sha: r.sha, app_dir: r.app_dir, provenance_environment: r.provenance_environment, app_identity } };
}

export function verifyLock(lockPath, expectedSha256) {
  const got = createHash('sha256').update(readFileSync(lockPath)).digest('hex');
  return got === expectedSha256;
}

if (process.argv[1] && process.argv[1].endsWith('validate_request.mjs')) {
  const [, , requestPath, ref, sha] = process.argv;
  const v = validateRequest(readFileSync(requestPath, 'utf8'), ref, sha);
  if (!v.ok) { console.error('REQUEST REFUSED: ' + v.error); process.exit(1); }
  console.log(JSON.stringify(v.value));
}
